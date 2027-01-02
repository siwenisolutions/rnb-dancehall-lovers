'use strict';
// The website and admin panel as an Express app, run on Cloudflare Workers
// (worker.js hands requests to it; photos and videos at /media/ and the
// scheduled jobs are handled in worker.js itself).
const { readSigned } = require('./shared');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { findDuplicateEvent } = require('./duplicates');
const { pool, insertMedia, forgetMediaFiles, later, SETTING_DEFAULTS, SLOTS, SLOT_MAX } = require('./db');
const storage = require('./storage');
const jobs = require('./jobs');
const pages = require('./generated/pages');
const drive = require('./drive');
const visits = require('./visits');
const { processImage, detectVideo } = require('./images');
const { importPost } = require('./social');
const megaticket = require('./megaticket');
const auth = require('./auth');
const twofactor = require('./twofactor');
const content = require('./content');
const security = require('./security');
const ops = require('./ops');
const opsAccess = require('./opsaccess');
const audit = require('./audit');

const SESSION_SECRET = process.env.SESSION_SECRET || '';
const IS_PROD = process.env.NODE_ENV === 'production';
const SESSION_HOURS = 12;
// "__Host-" cookies can only be set by this exact address over HTTPS, so no
// other address on the domain (app., api., the old mail host) can plant or
// overwrite an admin login. Local testing runs on http, so it uses the plain name.
const OLD_COOKIE = 'rnb_admin';
const COOKIE = IS_PROD ? '__Host-rnb_admin' : OLD_COOKIE;
// *_image settings are media ids, changed only through the thumbnail upload endpoint.
const EDITABLE_SETTINGS = Object.keys(SETTING_DEFAULTS).filter((k) => !k.endsWith('_image'));
// Uploads through /photos are event photos; website sections use /slots.
const CATEGORIES = ['event'];
// Photos shown per gallery post (the gallery groups an event's photos into
// posts of this size); used for the site-wide Posts total.
const POST_PHOTOS = 15;
// Event times are entered and shown in Zimbabwe time (CAT, UTC+2, no DST).
const ZW_OFFSET = '+02:00';
// Storage cap shown to the client. With Neon Object Storage, photos and videos
// have 5 GB (free plan) and the gauge counts their real file sizes. Without it,
// files sit in the database, whose limit is 1 GiB, and the gauge measures that.
const STORAGE_LIMIT_BYTES = storage.enabled
  ? Number(process.env.MEDIA_LIMIT_MB || 5120) * 1024 * 1024
  : Number(process.env.STORAGE_LIMIT_MB || 1024) * 1024 * 1024;
const STORAGE_USED_SQL = storage.enabled
  ? '(SELECT COALESCE(sum(COALESCE(bytes, 0) + COALESCE(thumb_bytes, 0)), 0) FROM media)'
  : '(SELECT sum(pg_database_size(datname)) FROM pg_database WHERE NOT datistemplate)';

if (SESSION_SECRET.length < 32) {
  console.error('SESSION_SECRET (32+ chars) must be set: admin logins are refused until it is.');
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Security headers on every page and API answer (security.js).
app.use(security.headers);

// Paths only scanners ask for (WordPress, PHP, .env, .git …): a plain 404 and a log line.
app.use((req, res, next) => {
  if (!security.PROBE.test(req.path)) return next();
  security.log('probe', { ip: clientIp(req), method: req.method, path: req.path.slice(0, 120), ua: (req.get('user-agent') || '').slice(0, 120) });
  res.status(404).type('text').set('Cache-Control', 'no-store').send('Not found');
});

// Visitors' real addresses come from Cloudflare's CF-Connecting-IP header.
const VIDEO_BASE = '';
function clientIp(req) {
  return req.get('cf-connecting-ip') || req.ip;
}

// The workers.dev address and www. both forward to the main domain once it is set.
const CANONICAL_HOST = process.env.CANONICAL_HOST || '';
// The site's public address, for links Google and Paynow use.
const SITE_URL = (process.env.SITE_URL || `https://${CANONICAL_HOST || 'rnbdancehalllovers.co.zw'}`).replace(/\/+$/, '');
app.use((req, res, next) => {
  if (CANONICAL_HOST && req.hostname !== CANONICAL_HOST && req.path !== '/healthz' && req.path !== '/ping') {
    return res.redirect(301, `https://${CANONICAL_HOST}${req.originalUrl}`);
  }
  next();
});

// Answers without touching the database (for uptime checks).
app.get('/ping', (req, res) => res.type('text').send('ok'));

app.get('/healthz', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});

// ---------- helpers ----------

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function cleanText(value, max, field) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw httpError(400, `${field} must be text.`);
  const v = security.stripHidden(value).trim().replace(/ *\u2014 */g, ' - '); // the site never shows long dashes
  if (v.length > max) throw httpError(400, `${field} is too long. Please shorten it to ${max} letters or fewer.`);
  return v;
}

// Accepts links however people paste them ("megaticket.africa/...",
// "www.instagram.com/...", or a full address) and stores a full web address.
function cleanUrl(value, field) {
  let v = cleanText(value, 1000, field);
  if (!v) return '';
  if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) v = `https://${v.replace(/^\/+/, '')}`;
  const bad = httpError(400, `${field}: that doesn't look like a website address. Open the page in your browser, copy the address from the top bar and paste it here.`);
  let u;
  try {
    u = new URL(v);
  } catch {
    throw bad;
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname.includes('.')) throw bad;
  return u.toString();
}

function cleanEmail(value) {
  const v = cleanText(value, 200, 'Email');
  if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw httpError(400, 'Email address looks wrong.');
  return v;
}

function parseEventTime(value) {
  const v = cleanText(value, 40, 'Date and time');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) throw httpError(400, 'Pick a date and time.');
  const d = new Date(`${v}:00${ZW_OFFSET}`);
  if (Number.isNaN(d.getTime())) throw httpError(400, 'Pick a valid date and time.');
  return d.toISOString();
}

function parseId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw httpError(404, 'Not found.');
  return n;
}

// ---------- admin sessions ----------
// The cookie holds the admin's id, their session version and an expiry,
// signed with SESSION_SECRET. Changing the password (or "sign out
// everywhere") raises the version in the database, which ends older sessions.
const REMEMBER_DAYS = 30;

function sign(payload) {
  if (SESSION_SECRET.length < 32) throw httpError(503, 'The admin panel is not set up yet (SESSION_SECRET).');
  return crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
}

function makeSession(admin, remember) {
  const ms = remember ? REMEMBER_DAYS * 86400 * 1000 : SESSION_HOURS * 3600 * 1000;
  const payload = `v2.${admin.id}.${admin.session_version}.${Date.now() + ms}`;
  return { value: `${payload}.${sign(payload)}`, maxAge: Math.floor(ms / 1000) };
}

// Returns { id, version } for a well-formed, unexpired, correctly signed cookie.
function readSession(token) { return readSigned(token, 'v2', sign); }

async function currentAdmin(req) {
  const sess = readSession(readCookie(req, COOKIE));
  if (!sess) return null;
  const { rows } = await pool.query(
    'SELECT id, email, name, must_change, session_version, password_changed_at, last_login_at, expires_at, totp_enabled, recovery_codes FROM admins WHERE id = $1', [sess.id]);
  const a = rows[0];
  if (a && a.expires_at && new Date(a.expires_at) < new Date()) return null;
  return a && a.session_version === sess.version ? a : null;
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) { try { return decodeURIComponent(rest.join('=')); } catch { return undefined; } }
  }
  return undefined;
}

function setSessionCookie(res, value, maxAgeSeconds) {
  const parts = [
    `${COOKIE}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (IS_PROD) parts.push('Secure');
  const cookies = [parts.join('; ')];
  // Clear the login cookie under its old name (before "__Host-").
  if (COOKIE !== OLD_COOKIE) cookies.push(`${OLD_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${IS_PROD ? '; Secure' : ''}`);
  res.set('Set-Cookie', cookies);
}

// Brute-force guards: 10 failed logins per IP per 15 minutes, and an account
// locks for 15 minutes after 5 wrong passwords in a row.
const failedLogins = new Map();
function tooManyAttempts(ip) {
  const now = Date.now();
  const entry = failedLogins.get(ip);
  if (!entry || entry.reset < now) return false;
  return entry.count >= 10;
}
function recordFailure(ip) {
  const now = Date.now();
  const entry = failedLogins.get(ip);
  if (!entry || entry.reset < now) failedLogins.set(ip, { count: 1, reset: now + 15 * 60 * 1000 });
  else entry.count += 1;
  if (failedLogins.size > 5000) failedLogins.clear(); // keep memory bounded under attack
}

// Paths an admin may use before choosing their own password.
const BEFORE_PASSWORD_CHANGE = new Set(['/account', '/account/password']);
// From this moment every staff login needs two-step login (just after the 31 December event).
const STAFF_2FA_FROM = Date.parse('2027-01-02T00:00:00+02:00');
const BEFORE_2FA = /^\/account(\/(password|two-step\/(start|on)|sign-out-everywhere))?$/;

function requireAdmin(req, res, next) {
  // Writes must come from our own admin page (custom header can't be sent cross-site
  // without a CORS preflight, which we never allow). SameSite=Strict covers the rest.
  if (req.method !== 'GET' && (req.get('X-RNB-Admin') !== '1' || security.crossSite(req))) {
    security.log('admin_blocked', { ip: clientIp(req), method: req.method, path: req.path });
    return next(httpError(403, 'Request blocked.'));
  }
  currentAdmin(req).then((a) => {
    if (!a) return next(httpError(401, 'Please log in again.'));
    req.admin = a;
    if (req.method !== 'GET') {
      res.on('finish', clearPublicCache);
      // Who changed what, and when (Cloudflare Workers Logs).
      res.on('finish', () => security.log('admin_change', { admin: a.id, method: req.method, path: req.path, status: res.statusCode, ip: clientIp(req) }));
    }
    if (a.must_change && !BEFORE_PASSWORD_CHANGE.has(req.path)) {
      return next(Object.assign(httpError(403, 'Please choose your own password first.'), { code: 'must_change' }));
    }
    if (!a.totp_enabled && Date.now() >= STAFF_2FA_FROM && !BEFORE_2FA.test(req.path)) {
      return next(Object.assign(httpError(403, 'Please turn on two-step login first.'), { code: 'must_2fa' }));
    }
    next();
  }, next);
}

// ---------- Operations access ----------
// The Operations Centre is locked behind its own sign-in (opsaccess.js): at
// most three people, kept apart from the website admins. The cookie is
// separate from the admin's and signed with a different prefix, so being
// logged into the panel still leaves Operations locked.
const OPS_COOKIE = IS_PROD ? '__Host-rnb_ops' : 'rnb_ops';

function makeOpsSession(user, remember) {
  const ms = remember ? REMEMBER_DAYS * 86400 * 1000 : SESSION_HOURS * 3600 * 1000;
  const payload = `ops1.${user.id}.${user.session_version}.${Date.now() + ms}`;
  return { value: `${payload}.${sign('ops.' + payload)}`, maxAge: Math.floor(ms / 1000) };
}
function readOpsSession(token) {
  if (typeof token !== 'string') return null;
  const i = token.lastIndexOf('.');
  if (i < 0) return null;
  const payload = token.slice(0, i);
  const expected = Buffer.from(sign('ops.' + payload));
  const given = Buffer.from(token.slice(i + 1));
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  const [v, id, version, exp] = payload.split('.');
  if (v !== 'ops1' || !(Number(exp) > Date.now())) return null;
  return { id: Number(id), version: Number(version) };
}
function setOpsCookie(res, value, maxAgeSeconds) {
  const parts = [`${OPS_COOKIE}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSeconds}`];
  if (IS_PROD) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}
async function currentOpsUser(req) {
  const sess = readOpsSession(readCookie(req, OPS_COOKIE));
  if (!sess) return null;
  const user = await opsAccess.find(sess.id);
  return user && user.session_version === sess.version ? user : null;
}
// Runs after requireAdmin (so only a logged-in admin reaches it): the panel is
// open, but Operations stays locked until one of the three signs in.
function requireOps(req, res, next) {
  currentOpsUser(req).then((u) => {
    if (!u) return next(Object.assign(httpError(403, 'Operations is locked. Sign in to continue.'), { code: 'ops_locked' }));
    req.opsUser = u;
    next();
  }, next);
}

// ---------- public API ----------

// photo_ids: up to 5 of the event's photos (cover first) for its slideshow card.
// Flyers (category 'flyer', slot 'tickets' or 'tables') belong to an event
// but are not among its photos. Posters are event media with slot 'poster'
// (the Poster box in the admin panel, or Megaticket's flyer): the current one
// (the cover) leads the card, older ones that were replaced are left out.
const eventColumns = `e.id, e.title, e.venue, e.starts_at, e.description, e.ticket_url, e.tables_url, e.cover_media_id,
  e.megaticket_slug, e.ends_at, e.ticket_price_cents, e.door_options,
  (SELECT m.id FROM media m WHERE m.event_id = e.id AND m.category = 'flyer' AND m.slot = 'tickets' ORDER BY m.id DESC LIMIT 1) AS tickets_flyer_id,
  (SELECT m.id FROM media m WHERE m.event_id = e.id AND m.category = 'flyer' AND m.slot = 'tables' ORDER BY m.id DESC LIMIT 1) AS tables_flyer_id,
  (SELECT count(*)::int FROM media m WHERE m.event_id = e.id AND m.category <> 'flyer' AND m.slot IS DISTINCT FROM 'poster') AS photo_count,
  ARRAY(SELECT m.id FROM media m WHERE m.event_id = e.id AND m.category <> 'flyer'
          AND (m.slot IS DISTINCT FROM 'poster' OR m.id = e.cover_media_id)
        ORDER BY (m.id = e.cover_media_id) DESC, m.created_at, m.id LIMIT ${SLOT_MAX}) AS photo_ids`;
// An event is shown until it ends: its end time, or 6 hours after it starts
// when no end time is set. Once over it is taken off the website (home page,
// tickets and the Events page); its photos stay in the gallery and the event
// stays in the admin panel. Checked on every page load, so nothing has to run.
const EVENT_LENGTH_HOURS = 6;
const UPCOMING = `COALESCE(e.ends_at, e.starts_at + interval '${EVENT_LENGTH_HOURS} hours') > now()`;
// How long a past event stays in the home page's Recent events.
const RECENT_DAYS = 30;

async function getSettings() {
  const { rows } = await pool.query("SELECT key, value FROM settings WHERE key NOT LIKE '\\_%'");
  const out = { ...SETTING_DEFAULTS };
  for (const r of rows) if (r.key in out) out[r.key] = r.value;
  return out;
}

// Google finding the site: robots.txt, sitemap.xml and page tags (seo.js).
const { TIER_LEFT, PHASE_NOW } = require('./tierstock');
const seo = require('./seo')({ pool, siteUrl: () => SITE_URL, getSettings, eventColumns, UPCOMING });
const seoCache = new Map();
app.get('/robots.txt', (req, res) => res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(seo.robots()));
app.get('/sitemap.xml', wrap(async (req, res) => {
  res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(await seo.sitemap());
}));
// The workers.dev address shows the same pages: keep it out of Google.
app.use((req, res, next) => {
  if (/\.workers\.dev$/i.test(req.hostname)) res.set('X-Robots-Tag', 'noindex');
  next();
});

app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// "Tickets on sale": every upcoming event with a ticket link (from the Events
// page), plus the two ticket cards from Website details while their event
// date hasn't passed. Soonest first; at most 4. Past tickets never show.
const TICKETS_MAX = 4;

// Where a ticket is for, worked out from the event's words, so the footer can
// say "Zimbabwe" or "South Africa" next to each ticket button.
const PLACES = [
  ['Zimbabwe', 'ZW', ['Harare', 'Bulawayo', 'Gweru', 'Mutare', 'Masvingo', 'Victoria Falls', 'Kwekwe', 'Kadoma', 'Chitungwiza', 'Marondera', 'Chinhoyi']],
  ['South Africa', 'ZA', ['Johannesburg', 'Joburg', 'Jozi', 'JHB', 'Sandton', 'Pretoria', 'Cape Town', 'Durban', 'Soweto', 'Midrand', 'Centurion', 'Randburg', 'Rosebank', 'Gauteng', 'Polokwane']],
  ['Botswana', 'BW', ['Gaborone', 'Francistown']],
  ['Zambia', 'ZM', ['Lusaka', 'Livingstone']],
  ['Mozambique', 'MZ', ['Maputo']],
  ['United Kingdom', 'GB', ['London', 'Manchester', 'Birmingham', 'Leeds']],
];
const CITY_NAMES = { JHB: 'Johannesburg', Joburg: 'Johannesburg', Jozi: 'Johannesburg' };
function placeOf(...texts) {
  const words = texts.filter(Boolean).join(' \n ');
  let best = null;
  for (const [country, flag, cities] of PLACES) {
    for (const name of [...cities, country]) {
      const m = new RegExp(`\\b${name.replace(/ /g, '\\s+')}\\b`, 'i').exec(words);
      if (m && (!best || m.index < best.index)) best = { index: m.index, country, flag, city: cities.includes(name) ? (CITY_NAMES[name] || name) : '' };
    }
  }
  if (!best) return {};
  return { country: best.country, flag: best.flag, place: best.city ? `${best.city}, ${best.country}` : best.country };
}
async function ticketsOnSale(settings) {
  const { rows } = await pool.query(
    `SELECT ${eventColumns} FROM events e WHERE ${UPCOMING} AND (e.ticket_url <> '' OR e.ticket_price_cents > 0) ORDER BY e.starts_at ASC LIMIT ${TICKETS_MAX}`);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Harare' }).format(new Date()); // YYYY-MM-DD
  const out = rows.map((e) => ({
    kind: 'event', event_id: e.id, title: e.title, venue: e.venue, starts_at: e.starts_at, url: e.ticket_url, tables_url: e.tables_url,
    photo_ids: e.photo_ids, sort: new Date(e.starts_at).getTime(), onsite: e.ticket_price_cents > 0, ...placeOf(e.venue, e.title, e.description),
  }));
  // The same ticket page added twice (by hand and from Megaticket) shows once: the copy with photos.
  // Events sold only on this site have no outside link, so they never clash.
  for (let i = out.length - 1; i >= 0; i--) {
    if (!out[i].url) continue;
    const j = out.findIndex((t) => t.url === out[i].url);
    if (j === i) continue;
    if ((out[i].photo_ids || []).length > (out[j].photo_ids || []).length) out[j] = out[i];
    out.splice(i, 1);
  }
  const eventUrls = new Set(out.map((t) => t.url));
  for (const n of [1, 2]) {
    const url = settings[`ticket${n}_url`];
    const date = settings[`ticket${n}_date`];
    if (!url || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today || eventUrls.has(url)) continue;
    out.push({
      kind: 'card', card: n, title: settings[`ticket${n}_title`], subtitle: settings[`ticket${n}_subtitle`],
      label: settings[`ticket${n}_label`], date, url, sort: new Date(`${date}T23:59:00+02:00`).getTime(),
      ...placeOf(settings[`ticket${n}_subtitle`], settings[`ticket${n}_title`]),
    });
  }
  // Ticket types for the events on sale, so the "Pay" checkout shows a real
  // amount (the same Megaticket pages the app reads; cached for 20 minutes).
  await Promise.all(out.filter((t) => t.kind === 'event' && /megaticket\.africa/i.test(t.url)).slice(0, TICKETS_MAX).map(async (t) => {
    t.tiers = await megaticket.ticketTiers(t.url);
  }));
  return out.sort((a, b) => a.sort - b.sort).slice(0, TICKETS_MAX).map(({ sort, ...t }) => t);
}

// ---------- caching for busy times ----------
// Public answers are kept in memory for 2 minutes (in each Worker instance),
// so a crowd of visitors costs a handful of database queries instead of one
// per visitor, which keeps the free database (100 compute hours a month)
// alive. Photos and videos are cached by Cloudflare (worker.js). Anything the
// admin changes clears this instance's memory straight away; other instances
// catch up within 2 minutes.
const API_TTL = 60 * 1000;
const apiCache = new Map();
let heroCache = null;
function clearPublicCache() {
  apiCache.clear();
  if (typeof seoCache !== 'undefined') seoCache.clear();
  heroCache = null;
  contentCache = null;
}
function cachedApi(req, res, next) {
  if (req.method !== 'GET') return next();
  const key = req.originalUrl;
  const hit = apiCache.get(key);
  if (hit && hit.exp > Date.now()) return res.json(hit.body);
  const send = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode === 200) {
      apiCache.set(key, { body, exp: Date.now() + API_TTL });
      if (apiCache.size > 500) apiCache.delete(apiCache.keys().next().value);
    }
    return send(body);
  };
  next();
}
app.use(['/api/home', '/api/settings', '/api/events', '/api/photos', '/api/shop'], cachedApi);

// A page view, sent by the visitor's browser (see common.js). Admins are not counted.
// (Checks run before answering: on Workers, work after the answer can be stopped.)
app.post('/api/hit', express.text({ type: '*/*', limit: '2kb' }), wrap(async (req, res) => {
  const skip = readCookie(req, COOKIE) || security.crossSite(req) || await security.limited('beacon', clientIp(req));
  res.status(204).end();
  if (skip) return;
  let body = {};
  try { body = JSON.parse(req.body || '{}'); } catch { return; }
  visits.record({ ip: clientIp(req), ua: req.get('user-agent') || '', path: body.p, ref: body.r, host: req.hostname });
  // Signed-in members also land in Operations → Logs, so the team can see when
  // each account was last on the site and which pages they opened. Anonymous
  // visitors stay anonymous (the visit counters above are the only record).
  const path = String(body.p || '/').slice(0, 120);
  later(buyers.currentBuyer(req).then(function (b) {
    if (b) audit.log('web', 'page', b.email || b.name || 'member', path);
  }).catch(function () {}));
}));

// Content Security Policy violation reports from browsers: logged, so a
// blocked script (an attack, or a page we broke) shows up in Workers Logs.
app.post('/api/csp-report', express.json({ type: ['application/csp-report', 'application/reports+json', 'application/json'], limit: '8kb' }), wrap(async (req, res) => {
  const skip = await security.limited('beacon', `csp:${clientIp(req)}`);
  res.status(204).end();
  if (skip) return;
  const r = (req.body && (req.body['csp-report'] || (Array.isArray(req.body) && req.body[0] && req.body[0].body))) || {};
  const pick = (v) => String(v || '').slice(0, 200);
  security.log('csp_violation', {
    page: pick(r['document-uri'] || r.documentURL), blocked: pick(r['blocked-uri'] || r.blockedURL),
    directive: pick(r['effective-directive'] || r['violated-directive'] || r.effectiveDirective), ip: clientIp(req),
  });
}));

// Errors from the visitor's browser (public/js/common.js) and the app: a
// window error, a failed request, or a promise that was not handled. They go
// to the Operations Centre (Admin → Operations). Nothing personal is kept.
app.post('/api/report', express.text({ type: '*/*', limit: '8kb' }), wrap(async (req, res) => {
  const skip = security.crossSite(req) || await security.limited('beacon', `report:${clientIp(req)}`);
  res.status(204).end();
  // Search engines and other robots skip files and break pages on their own.
  if (skip || visits.BOT.test(req.get('user-agent') || '')) return;
  let body = {};
  try { body = JSON.parse(req.body || '{}'); } catch { return; }
  ops.reportInBackground({
    source: 'web', level: body.level, message: body.message, page: body.page,
    detail: body.detail, ua: req.get('user-agent') || '', country: req.get('cf-ipcountry') || '',
  });
}));

// How to report a security problem (https://securitytxt.org).
// The public Turnstile site key for the bot check on forms ('' when not set).
// Pages run the check once the site key is set; the server starts refusing
// forms without a good token once TURNSTILE_SECRET_KEY is set too.
app.get('/api/turnstile', (req, res) => {
  res.json({ siteKey: process.env.TURNSTILE_SITE_KEY || '' });
});

app.get('/.well-known/security.txt', wrap(async (req, res) => {
  const settings = await getSettings().catch(() => SETTING_DEFAULTS);
  res.type('text/plain').set('Cache-Control', 'public, max-age=86400')
    .send(security.securityTxt(SITE_URL, settings.contact_email || SETTING_DEFAULTS.contact_email));
}));

app.get('/api/home', wrap(async (req, res) => {
  const [settings, upcoming, past, slots] = await Promise.all([
    getSettings(),
    pool.query(`SELECT ${eventColumns} FROM events e WHERE ${UPCOMING} ORDER BY e.starts_at ASC LIMIT 3`),
    // Home page "Recent events": past events from the last 30 days only. Older ones
    // stay on the Events page (event history), photos and all.
    pool.query(`SELECT ${eventColumns} FROM events e
      WHERE NOT (${UPCOMING}) AND e.starts_at >= now() - interval '${RECENT_DAYS} days'
      ORDER BY e.starts_at DESC LIMIT 3`),
    getSlots(),
  ]);
  const tickets = await ticketsOnSale(settings);
  res.json({ settings, upcoming: upcoming.rows, past: past.rows, slots, tickets, video_base: VIDEO_BASE });
}));

// Photos (or a header video) for each picture spot on the website, in slideshow order.
async function getSlots(withDetails = false) {
  const { rows } = await pool.query(
    `SELECT id, slot, mime, caption, width, height FROM media
      WHERE category = 'site' AND slot IS NOT NULL ORDER BY created_at, id`
  );
  const out = {};
  for (const key of Object.keys(SLOTS)) out[key] = [];
  for (const r of rows) {
    if (!out[r.slot]) continue;
    out[r.slot].push(withDetails ? r : { id: r.id, mime: r.mime });
  }
  if (!withDetails) await fillFromLatestEvent(out);
  return out;
}

// The picture spots on the home page follow the most recent event that has
// photos, so the site always shows the latest night without anyone swapping
// pictures by hand. The header keeps whatever was uploaded for it (the video).
// Ticket cards only borrow event photos when nobody uploaded their own.
const AUTO_SLOTS = {
  exp1: 'portrait', exp2: 'portrait', exp3: 'portrait',
  join1: 'portrait', join2: 'portrait', promo: 'landscape',
  ticket1: 'landscape', ticket2: 'landscape',
  intro1: 'landscape', intro2: 'landscape',
};
const AUTO_PER_SLOT = 3;
async function fillFromLatestEvent(out) {
  // Real photos of the night, not posters or an event's cover picture (often a poster):
  // from the latest event that has a proper set of photos (6 or more), else the latest with any.
  const { rows } = await pool.query(
    `SELECT m.id, m.mime, m.width, m.height FROM media m
      WHERE m.event_id = (
        SELECT e.id FROM events e
         WHERE e.starts_at <= now()
           AND EXISTS (SELECT 1 FROM media x WHERE x.event_id = e.id AND x.mime LIKE 'image/%' AND x.category <> 'flyer' AND x.slot IS DISTINCT FROM 'poster')
         ORDER BY (SELECT count(*) FROM media x WHERE x.event_id = e.id AND x.mime LIKE 'image/%' AND x.category <> 'flyer' AND x.slot IS DISTINCT FROM 'poster' AND x.id IS DISTINCT FROM e.cover_media_id) >= 6 DESC,
                  e.starts_at DESC LIMIT 1)
        AND m.mime LIKE 'image/%' AND m.category <> 'flyer' AND m.slot IS DISTINCT FROM 'poster'
        AND m.id IS DISTINCT FROM (SELECT e2.cover_media_id FROM events e2 WHERE e2.id = m.event_id)
      ORDER BY m.id`);
  if (!rows.length) return;
  const pools = { portrait: [], landscape: [] };
  for (const r of rows) (r.height > r.width ? pools.portrait : pools.landscape).push(r);
  // Spread the picks across the whole event (not just the first photos
  // imported), and never show the same photo in two spots.
  const used = new Set();
  const spread = (list, n) => {
    const free = list.filter((r) => !used.has(r.id));
    if (!free.length) return [];
    const step = free.length / n;
    const picks = [];
    for (let i = 0; i < n && i < free.length; i += 1) picks.push(free[Math.floor(i * step + step / 2) % free.length]);
    return [...new Set(picks)];
  };
  const entries = Object.entries(AUTO_SLOTS);
  const need = { portrait: 0, landscape: 0 };
  for (const [, shape] of entries) need[shape] += AUTO_PER_SLOT;
  const chosen = {
    portrait: spread(pools.portrait.length >= AUTO_PER_SLOT ? pools.portrait : rows, need.portrait),
    landscape: spread(pools.landscape.length >= AUTO_PER_SLOT ? pools.landscape : rows, need.landscape),
  };
  const next = { portrait: 0, landscape: 0 };
  for (const [slot, shape] of entries) {
    if ((slot.startsWith('ticket') || slot.startsWith('intro')) && out[slot].length) continue;
    const list = chosen[shape];
    const picks = [];
    while (picks.length < AUTO_PER_SLOT && next[shape] < list.length) {
      const r = list[next[shape]++];
      if (used.has(r.id)) continue;
      used.add(r.id);
      picks.push({ id: r.id, mime: r.mime });
    }
    // Not enough photos of the right shape left: any unused photo will do.
    for (const r of rows) {
      if (picks.length) break;
      if (used.has(r.id)) continue;
      used.add(r.id);
      picks.push({ id: r.id, mime: r.mime });
    }
    // Few photos at the latest event: the intro cards may repeat one rather than stay empty.
    if (!picks.length && slot.startsWith('intro')) picks.push({ id: rows[slot === 'intro1' ? 0 : rows.length - 1].id, mime: 'image/webp' });
    if (picks.length) out[slot] = picks;
  }
}

// ---------- the RnB Dancehall Lovers app ----------
// Everything the app shows about the real events, in one answer: upcoming
// events with their tickets (ticket types and prices read from Megaticket),
// past events with their flyers and photos, the gallery, merch and contact
// details. Public data only; the app (a separate site) reads it, so any site
// may (no cookies are involved). Kept 2 minutes like the other public answers.
const APP_PHOTOS = 40; // photos per event (the app links to the website for the rest)
function appCors(req, res, next) {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' });
  next();
}
// One line of the Reels box: a link, then the words to show under the video.
function reelOf(line) {
  const m = /^(\S+)\s*[|,-]?\s*(.*)$/.exec(String(line || '').trim());
  if (!m) return null;
  let u;
  try { u = new URL(/^https?:/i.test(m[1]) ? m[1] : `https://${m[1]}`); } catch (e) { return null; }
  const h = u.hostname.replace(/^(www|m)\./, ''), p = u.pathname;
  let x, k = '';
  if (h === 'tiktok.com' && (x = /\/video\/(\d{8,})/.exec(p))) k = `tt:${x[1]}`;
  else if (h === 'instagram.com' && (x = /\/(?:reels?|p|tv)\/([\w-]{5,})/.exec(p))) k = `ig:${x[1]}`;
  else if (h === 'youtu.be' && (x = /^\/([\w-]{11})/.exec(p))) k = `yt:${x[1]}`;
  else if (h === 'youtube.com' && (x = /\/(?:shorts|embed)\/([\w-]{11})/.exec(p) || /[?&]v=([\w-]{11})/.exec(u.search))) k = `yt:${x[1]}`;
  return k ? { key: k, text: m[2].slice(0, 220) } : null;
}
app.get('/api/app', appCors, cachedApi, wrap(async (req, res) => {
  const [settings, events, gallery, products, slots, appTiers] = await Promise.all([
    getSettings(),
    pool.query(`SELECT e.id, e.title, e.venue, e.starts_at, e.ends_at, e.description, e.ticket_url, e.tables_url, e.ticket_price_cents,
        (${UPCOMING}) AS upcoming,
        (SELECT count(*)::int FROM tickets t WHERE t.event_id = e.id AND t.status = 'available') AS ticket_left,
        ARRAY(SELECT m.id FROM media m WHERE m.event_id = e.id AND m.category = 'flyer' AND m.mime LIKE 'image/%' ORDER BY m.id) AS flyer_ids,
        ARRAY(SELECT m.id FROM media m WHERE m.event_id = e.id AND m.category <> 'flyer' AND m.mime LIKE 'image/%' AND m.in_bucket
              ORDER BY (m.id = e.cover_media_id) DESC, m.created_at, m.id LIMIT ${APP_PHOTOS}) AS photo_ids,
        (SELECT count(*)::int FROM media m WHERE m.event_id = e.id AND m.category <> 'flyer' AND m.mime LIKE 'image/%') AS photo_count,
        (SELECT min(m.created_at) FROM media m WHERE m.event_id = e.id AND m.category = 'flyer') AS flyers_at,
        (SELECT min(m.created_at) FROM media m WHERE m.event_id = e.id AND m.category <> 'flyer') AS photos_at
       FROM events e ORDER BY e.starts_at`),
    pool.query(`SELECT id, created_at FROM media WHERE event_id IS NULL AND category = 'gallery' AND mime LIKE 'image/%' AND in_bucket ORDER BY created_at, id LIMIT 60`),
    pool.query(`SELECT p.id, p.name, p.description, p.price_cents, p.sizes, p.category, p.in_stock,
        ARRAY(SELECT m.id FROM media m WHERE m.product_id = p.id ORDER BY m.created_at, m.id) AS photo_ids
       FROM products p WHERE p.active ORDER BY p.sort, p.id`),
    getSlots(),
    // Ticket types for on-site events, with live stock per type.
    pool.query(`SELECT t.event_id, t.name, t.note, t.price_cents, t.qty, t.phase, ${PHASE_NOW} AS ticket_phase,
          ${TIER_LEFT} AS left, t.audience,
          (SELECT count(*)::int FROM tickets k WHERE k.tier_id = t.id AND k.status IN ('reserved', 'sold', 'used')) AS sold
         FROM ticket_tiers t JOIN events e ON e.id = t.event_id
        WHERE t.active AND (${UPCOMING}) ORDER BY t.event_id, t.sort, t.id`).catch(() => ({ rows: [] })),
  ]);
  const out = events.rows.map((e) => ({
    id: e.id, title: e.title, venue: e.venue, starts_at: e.starts_at, ends_at: e.ends_at, upcoming: e.upcoming,
    description: String(e.description || '').slice(0, 1500), ticket_url: e.upcoming ? e.ticket_url : '', tables_url: e.upcoming ? e.tables_url : '',
    ticket_price_cents: e.upcoming ? e.ticket_price_cents : 0, ticket_left: e.ticket_left || 0,
    own_tiers: [],
    flyer_ids: e.flyer_ids, photo_ids: e.photo_ids, photo_count: e.photo_count, flyers_at: e.flyers_at, photos_at: e.photos_at,
    ...placeOf(e.venue, e.title, e.description),
  }));
  // Ticket types for the events on sale (at most 4 Megaticket pages are read).
  await Promise.all(out.filter((e) => e.upcoming && /megaticket\.africa/i.test(e.ticket_url)).slice(0, 4).map(async (e) => {
    e.tiers = await megaticket.ticketTiers(e.ticket_url);
  }));
  // Our own ticket types (VIP, packages, general) with live stock per type;
  // events without types keep the single-price fallback.
  const tiersByEvent = {};
  for (const t of appTiers.rows) if (t.audience !== 'vendor') (tiersByEvent[t.event_id] = tiersByEvent[t.event_id] || []).push(t);
  for (const e of out) {
    const all = tiersByEvent[e.id], tl = all && all.filter((t) => !t.phase || t.phase === t.ticket_phase);
    // Every phase with its prices, so the app can show what is coming; own_tiers is what sells now.
    e.phase = all && all.length ? all[0].ticket_phase : 0;
    e.phases = (all || []).map((t) => ({ name: t.name, note: t.note, price_cents: t.price_cents, qty: t.qty, phase: t.phase, open: !t.phase || t.phase === t.ticket_phase }));
    e.own_tiers = e.upcoming && tl && tl.length
      ? tl.map((t) => ({ name: t.name, note: t.note, price_cents: t.price_cents, qty: t.qty, left: t.left >= 100000 ? null : t.left, sold_out: t.left < t.qty }))
      : (e.upcoming && e.ticket_price_cents > 0 ? [{ name: 'R&B Dancehall Lovers ticket', price_cents: e.ticket_price_cents, left: e.ticket_left || 0, sold_out: !(e.ticket_left > 0) }] : []);
    // No codes left to sell: buyers can still reserve on the event page, as on the website.
    e.reserve = e.own_tiers.length > 0 && e.own_tiers.every((t) => t.sold_out);
    if (e.reserve) e.own_tiers.forEach((t) => { t.sold_out = false; t.left = null; });
  }
  // Vendors with stall packages on sale for a night: the cheapest one, for the app's Tickets page.
  for (const e of out) {
    const stalls = appTiers.rows.filter((t) => t.event_id === e.id && t.audience === 'vendor' && t.left >= t.qty);
    e.stall_from_cents = e.upcoming && stalls.length ? Math.min(...stalls.map((t) => t.price_cents)) : null;
  }
  const vendors = await require('./vendors').publicVendors(pool, out.filter((e) => e.upcoming).map((e) => e.id))
    .catch((err) => { console.warn('[vendors]', err.message); return []; });
  const paySet = await shopApi.shopSettings();
  res.json({
    pay_ready: paySet.online,
    site: {
      season: settings.season, name: 'RnB Dancehall Lovers', url: SITE_URL, hero_text: settings.hero_text, about_text: settings.about_text,
      phone: settings.phone, email: settings.contact_email, address: settings.address,
      instagram_url: settings.instagram_url, whatsapp_url: settings.whatsapp_url, facebook_url: settings.facebook_url, tiktok_url: settings.tiktok_url,
    },
    events: out,
    reels: String(settings.reel_links || '').split(/\r?\n/).map(reelOf).filter(Boolean),
    gallery: gallery.rows.map((r) => ({ id: r.id, at: r.created_at })),
    slots,
    products: products.rows.map((p) => ({
      id: p.id, name: p.name, description: p.description, price_cents: p.price_cents, category: p.category, in_stock: p.in_stock !== false,
      sizes: String(p.sizes || '').split(/\n|,/).map((x) => x.trim()).filter(Boolean), photo_ids: p.photo_ids,
    })),
    vendors,
    generated_at: new Date().toISOString(),
  });
}));
// Every photo of every night that has happened, by event, and the gallery: ids only, for the app's posts.
app.get('/api/app/photos', appCors, cachedApi, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT m.event_id, array_agg(m.id ORDER BY (m.id = e.cover_media_id) DESC NULLS LAST, m.created_at, m.id) AS ids
       FROM media m LEFT JOIN events e ON e.id = m.event_id
      WHERE m.mime LIKE 'image/%' AND m.in_bucket AND m.slot IS DISTINCT FROM 'poster'
        AND ((m.event_id IS NULL AND m.category = 'gallery') OR (m.category = 'event' AND e.starts_at <= now()))
      GROUP BY m.event_id`);
  const events = {};
  for (const r of rows) if (r.event_id) events[r.event_id] = r.ids;
  res.json({ events, gallery: (rows.find((r) => !r.event_id) || { ids: [] }).ids });
}));
app.options('/api/app', appCors, (req, res) => {
  res.set({ 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Max-Age': '86400' }).status(204).end();
});

// ---------- ticket window ----------
// Ticket buttons open the ticket site inside a window on this site, so people
// pick tickets and pay without leaving. Only for these ticket sites, and only
// when the ticket site allows being shown on other sites: some forbid it
// (X-Frame-Options, or frame-ancestors in their Content-Security-Policy),
// and then the button opens it in a new tab as before. Checked once per site
// every 6 hours.
const TICKET_SITES = /(^|\.)(megaticket\.africa|sahwigate\.com|quicket\.co\.za|computicket\.com|webtickets\.co\.za|tixafrica\.com|howler\.co\.za|ticketpro\.co\.za|eventbrite\.(com|co\.za|co\.uk))$/i;
const frameChecks = new Map(); // host -> { frame, until }
function frameAllowed(h) {
  const fa = /(?:^|;)\s*frame-ancestors\s+([^;]*)/i.exec(h.get('content-security-policy') || '');
  if (fa) return fa[1].trim().split(/\s+/).some((s) => s === '*' || s.toLowerCase() === 'https:');
  return !/^\s*(deny|sameorigin|allow-from)/i.test(h.get('x-frame-options') || '');
}
async function ticketFrame(url) {
  const host = url.hostname.toLowerCase();
  const known = frameChecks.get(host);
  if (known && known.until > Date.now()) return known.frame;
  let frame = false;
  let keepMs = 5 * 60 * 1000; // the site didn't answer: try again in 5 minutes
  try {
    const r = await fetch(url.href, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RnBDancehallLoversWebsite/1.0)', Accept: 'text/html' },
      redirect: 'follow', signal: AbortSignal.timeout(6000),
    });
    const end = new URL(r.url || url.href);
    frame = r.ok && end.protocol === 'https:' && TICKET_SITES.test(end.hostname) && frameAllowed(r.headers);
    keepMs = r.ok ? 6 * 3600 * 1000 : keepMs;
    if (r.body) r.body.cancel().catch(() => {});
  } catch (err) {
    console.warn('[tickets] frame check failed for', host, err.message);
  }
  if (frameChecks.size > 200) frameChecks.clear();
  frameChecks.set(host, { frame, until: Date.now() + keepMs });
  return frame;
}
app.get('/api/ticket-frame', wrap(async (req, res) => {
  let url;
  try { url = new URL(String(req.query.url || '')); } catch (e) { return res.json({ frame: false }); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !TICKET_SITES.test(url.hostname)) return res.json({ frame: false });
  if (await security.limited('lookup', `frame:${clientIp(req)}`)) return res.json({ frame: false });
  res.json({ frame: await ticketFrame(url) });
}));

app.get('/api/settings', wrap(async (req, res) => {
  res.json(await getSettings());
}));

app.get('/api/events', wrap(async (req, res) => {
  const [upcoming, past] = await Promise.all([
    pool.query(`SELECT ${eventColumns} FROM events e WHERE ${UPCOMING} ORDER BY e.starts_at ASC`),
    // finished events are no longer listed publicly; the admin panel asks for
    // them with ?past=all so every old event stays on record there.
    req.query.past === 'all'
      ? pool.query(`SELECT ${eventColumns} FROM events e WHERE NOT (${UPCOMING}) ORDER BY e.starts_at DESC LIMIT 500`)
      : Promise.resolve({ rows: [] }),
  ]);
  res.json({ upcoming: upcoming.rows, past: past.rows });
}));

app.get('/api/events/:id', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const ev = await pool.query(`SELECT ${eventColumns}, (${UPCOMING}) AS is_upcoming FROM events e WHERE e.id = $1`, [id]);
  if (ev.rowCount === 0 || !ev.rows[0].is_upcoming) throw httpError(404, 'This event has finished.');
  const photos = await pool.query(
    "SELECT id, caption, width, height FROM media WHERE event_id = $1 AND category <> 'flyer' AND slot IS DISTINCT FROM 'poster' ORDER BY created_at DESC, id DESC",
    [id]
  );
  res.json({ event: ev.rows[0], photos: photos.rows, tiers: ev.rows[0].ticket_url ? await megaticket.ticketTiers(ev.rows[0].ticket_url) : null });
}));

// The events table has no coordinates, so the event page asks here with the
// venue as free text and gets { lat, lng } back for its map. Nominatim
// (OpenStreetMap) is called server-side with a descriptive User-Agent, as its
// usage policy asks. Successful matches are kept in the FLAGS KV namespace
// (a week) and in this Worker instance's memory, so a busy event page does not
// call Nominatim every time.
const geocodeCache = new Map();
async function geocodePlace(term) {
  const q = String(term || '').trim().slice(0, 200);
  if (!q) return null;
  const key = 'geocode:' + q.toLowerCase();
  if (geocodeCache.has(key)) return geocodeCache.get(key);
  const kv = (globalThis.__env || {}).FLAGS;
  if (kv) {
    try {
      const hit = await kv.get(key, 'json');
      if (hit && typeof hit.lat === 'number' && typeof hit.lng === 'number') { geocodeCache.set(key, hit); return hit; }
    } catch (err) { console.warn('[geocode] cache read:', err.message); }
  }
  let out = null;
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`, {
      headers: { 'User-Agent': 'rnbdancehalllovers.co.zw', Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    const j = await r.json();
    const b = Array.isArray(j) && j[0];
    if (b && b.lat && b.lon) {
      const lat = Number(b.lat), lng = Number(b.lon);
      if (Number.isFinite(lat) && Number.isFinite(lng)) out = { lat, lng };
    }
  } catch (err) { return null; }
  if (!out) return null;
  geocodeCache.set(key, out);
  if (geocodeCache.size > 500) geocodeCache.delete(geocodeCache.keys().next().value);
  if (kv) { try { await kv.put(key, JSON.stringify(out), { expirationTtl: 604800 }); } catch (err) { console.warn('[geocode] cache write:', err.message); } }
  return out;
}

app.get('/api/geocode', wrap(async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  if (!q.trim()) return res.json({ error: 'Missing q.' });
  if (await security.limited('lookup', clientIp(req))) return res.status(429).json({ error: 'Too many requests.' });
  const hit = await geocodePlace(q);
  if (!hit) return res.json({ error: 'No match found.' });
  res.json(hit);
}));

app.get('/api/photos', wrap(async (req, res) => {
  const category = typeof req.query.category === 'string' ? req.query.category : '';
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 60, 1), 200);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const params = [limit + 1, offset];
  // Gallery: every photo on the site (videos are not shown in the gallery).
  // Never posters or flyers, and an event's photos only once the night has
  // happened (before that, anything on it is promotion, not photos of the night).
  const NOT_PROMO = "m.slot IS DISTINCT FROM 'poster' AND (m.event_id IS NULL OR e.starts_at <= now())";
  const filters = {
    '': `m.mime LIKE 'image/%' AND m.category NOT IN ('flyer', 'product', 'app') AND ${NOT_PROMO}`,
    event: `m.category = 'event' AND m.mime LIKE 'image/%' AND ${NOT_PROMO}`,
    experience: "m.category = 'site' AND m.slot IN ('exp1', 'exp2', 'exp3')",
    gallery: "m.mime LIKE 'image/%' AND m.category NOT IN ('event', 'flyer', 'product', 'app') AND (m.slot IS NULL OR m.slot NOT IN ('exp1', 'exp2', 'exp3'))",
  };
  if (!(category in filters)) throw httpError(400, 'Unknown category.');
  const where = `WHERE ${filters[category]}`;
  const { rows } = await pool.query(
    // taken_at: the event's date for event photos, otherwise when it was added.
    // The gallery groups photos by that day, newest first, like a phone.
    `SELECT m.id, m.category, m.slot, m.caption, m.width, m.height, m.event_id, e.title AS event_title,
            COALESCE(e.starts_at, m.created_at) AS taken_at
       FROM media m LEFT JOIN events e ON e.id = m.event_id
       ${where}
       ORDER BY COALESCE(e.starts_at, m.created_at) DESC, m.event_id NULLS LAST, m.created_at, m.id
       LIMIT $1 OFFSET $2`,
    params
  );
  // Site-wide totals for the rail (Posts, Photos, Events): the whole set that
  // matches the filter, not just the page of photos that was sent back.
  const { rows: [totals] } = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM media m LEFT JOIN events e ON e.id = m.event_id ${where})::int AS photos,
       (SELECT COUNT(DISTINCT m.event_id) FROM media m LEFT JOIN events e ON e.id = m.event_id ${where})::int AS events,
       (SELECT COALESCE(SUM(CEIL(cnt::numeric / $1)), 0) FROM (
          SELECT COUNT(*) AS cnt FROM media m LEFT JOIN events e ON e.id = m.event_id ${where} GROUP BY m.event_id
        ) g)::int AS posts`,
    [POST_PHOTOS]
  );
  // Every event that has photos under this filter, with its total, the Vibes
  // event tags need the whole list up front, not just the events whose photos
  // happen to be on the pages loaded so far.
  const { rows: evRows } = await pool.query(
    `SELECT m.event_id AS id, e.title, COUNT(*)::int AS n,
            MAX(COALESCE(e.starts_at, m.created_at)) AS latest
       FROM media m JOIN events e ON e.id = m.event_id
       ${where} AND m.event_id IS NOT NULL
       GROUP BY m.event_id, e.title
       ORDER BY latest DESC`
  );
  res.json({ photos: rows.slice(0, limit), more: rows.length > limit, totals, events: evRows });
}));

// ---------- admin API ----------

app.post('/api/admin/login', express.json({ limit: '10kb' }), wrap(async (req, res) => {
  const ip = clientIp(req);
  if (req.get('X-RNB-Admin') !== '1' || security.crossSite(req)) throw httpError(403, 'Request blocked.');
  if (tooManyAttempts(ip) || await security.limited('login', ip)) {
    security.log('login_rate_limited', { ip });
    throw httpError(429, 'Too many attempts. Try again in 15 minutes.');
  }
  if (!await security.turnstile(req, 'admin_login', { ip })) throw httpError(403, security.TURNSTILE_MESSAGE);
  const body = req.body || {};
  const email = auth.normaliseEmail(body.email);
  const password = typeof body.password === 'string' ? body.password.slice(0, 1000) : '';
  // Hidden "website" box on the login form: people never see it, bots fill it in.
  const bot = typeof body.website === 'string' && body.website !== '';
  const { rows } = bot ? { rows: [] } : await pool.query('SELECT * FROM admins WHERE email = $1', [email]);
  const a = rows[0];
  if (a && a.locked_until && new Date(a.locked_until) > new Date()) {
    security.log('login_locked', { ip, admin: a.id });
    throw httpError(429, 'Too many wrong passwords. For your safety this login is paused for a few minutes. Please try again later.');
  }
  const ok = await auth.verifyPassword(password, a && a.password_hash);
  if (a && ok && a.expires_at && new Date(a.expires_at) < new Date()) {
    security.log('login_expired', { ip, admin: a.id });
    throw httpError(401, 'This temporary login has expired. Ask Siweni Innovative Solutions for a new one.');
  }
  // A wrong password or a wrong login code: both count towards the lock.
  const countFailure = async () => {
    recordFailure(ip);
    if (a) {
      const { fails, locked } = await auth.countWrong(pool, 'admins', a.id);
      if (locked) security.log('login_lockout', { ip, admin: a.id, fails });
    }
  };
  if (!a || !ok) {
    await countFailure();
    security.log('login_failed', { ip, known: !!a, bot });
    audit.log('admin', 'login_failed', email || 'unknown', 'Website admin sign-in');
    throw httpError(401, 'Wrong email or password.');
  }
  await twofactor.gate('admins', a, body, async () => {
    await countFailure();
    audit.log('admin', 'login_failed', a.email, 'Wrong login code');
  });
  twofactor.noteLogin('admins', a, req, SITE_URL);
  failedLogins.delete(ip);
  await pool.query('UPDATE admins SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [a.id]);
  security.log('login_ok', { ip, admin: a.id, previous_failures: a.failed_logins || 0 });
  audit.log('admin', 'login', a.email || email, 'Website admin sign-in');
  const sess = makeSession(a, body.remember === true);
  setSessionCookie(res, sess.value, sess.maxAge);
  res.json({ ok: true, mustChange: a.must_change, email: a.email, name: a.name, temporary: !!a.expires_at, expiresAt: a.expires_at });
}));

app.post('/api/admin/logout', (req, res) => {
  // Same header requirement as every other admin write: a cross-site page
  // cannot send it without a CORS preflight, which is never allowed, so this
  // stops another site from silently logging the admin out.
  if (req.get('X-RNB-Admin') !== '1' || security.crossSite(req)) return res.status(403).json({ error: 'Request blocked.' });
  setSessionCookie(res, '', 0);
  res.json({ ok: true });
});

app.get('/api/admin/session', wrap(async (req, res) => {
  const a = await currentAdmin(req);
  res.json(a ? { loggedIn: true, email: a.email, name: a.name, mustChange: a.must_change, temporary: !!a.expires_at, expiresAt: a.expires_at } : { loggedIn: false });
}));

const admin = express.Router();
admin.use(requireAdmin);
admin.use(express.json({ limit: '100kb' }));

// ---------- your account ----------

admin.get('/account', (req, res) => {
  const a = req.admin;
  res.json({ email: a.email, name: a.name, mustChange: a.must_change, passwordChangedAt: a.password_changed_at, lastLoginAt: a.last_login_at,
    twoStep: { ...twofactor.status(a), required: Date.now() >= STAFF_2FA_FROM } });
});

// Two-step login for this staff member (twofactor.js).
admin.post('/account/two-step/:what', wrap(async (req, res) => {
  const id = req.admin.id, what = req.params.what, b = req.body || {};
  if (await security.limited('login', '2fa:a' + id)) throw httpError(429, 'Too many attempts. Please wait a minute.');
  if (what === 'on') {
    const { user, codes } = await twofactor.enable('admins', id, b.code);
    const sess = makeSession(user, false);
    setSessionCookie(res, sess.value, sess.maxAge);
    audit.log('admin', 'two_step', req.admin.email, 'Two-step login turned on');
    return res.json({ ok: true, codes });
  }
  const { rows } = await pool.query('SELECT password_hash FROM admins WHERE id = $1', [id]);
  if (!(await auth.verifyPassword(String(b.password || '').slice(0, 1000), rows[0].password_hash))) throw httpError(400, 'Your password is not right.');
  if (what === 'start') return res.json(await twofactor.setup('admins', id));
  if (what === 'codes') return res.json({ codes: await twofactor.renewCodes('admins', id) });
  if (what === 'off') {
    // Allowed for moving to a new phone. Once two-step login is required, the next page asks to set it up again.
    await twofactor.disable('admins', id);
    audit.log('admin', 'two_step', req.admin.email, 'Two-step login turned off');
    return res.json({ ok: true });
  }
  throw httpError(404, 'Not found.');
}));

// Change name and/or login email. Changing the email needs the current password.
admin.put('/account', wrap(async (req, res) => {
  const body = req.body || {};
  const name = cleanText(body.name === undefined ? req.admin.name : body.name, 100, 'Your name');
  const email = body.email === undefined ? req.admin.email : auth.normaliseEmail(body.email);
  if (!auth.validEmail(email)) throw httpError(400, 'Please enter a valid email address.');
  if (email !== req.admin.email) {
    const { rows } = await pool.query('SELECT password_hash FROM admins WHERE id = $1', [req.admin.id]);
    if (!(await auth.verifyPassword(String(body.current_password || ''), rows[0].password_hash))) {
      throw httpError(400, 'Your current password is not right.');
    }
    const taken = await pool.query('SELECT 1 FROM admins WHERE email = $1 AND id <> $2', [email, req.admin.id]);
    if (taken.rowCount) throw httpError(400, 'Another login already uses that email.');
  }
  await pool.query('UPDATE admins SET name = $2, email = $3 WHERE id = $1', [req.admin.id, name, email]);
  res.json({ ok: true, email, name });
}));

// Choose a new password. Signs out every other device; this one stays signed in.
admin.post('/account/password', wrap(async (req, res) => {
  const body = req.body || {};
  const { rows } = await pool.query('SELECT password_hash FROM admins WHERE id = $1', [req.admin.id]);
  if (!(await auth.verifyPassword(String(body.current_password || ''), rows[0].password_hash))) {
    throw httpError(400, 'Your current password is not right.');
  }
  // A temporary login also gets its owner's own email (and name) here.
  let email = req.admin.email;
  let name = req.admin.name;
  if (body.email !== undefined || req.admin.expires_at) {
    email = auth.normaliseEmail(body.email);
    if (!auth.validEmail(email)) throw httpError(400, 'Please enter your own email address. You will log in with it.');
    const taken = await pool.query('SELECT 1 FROM admins WHERE email = $1 AND id <> $2', [email, req.admin.id]);
    if (taken.rowCount) throw httpError(400, 'Another login already uses that email.');
  }
  if (body.name !== undefined) name = cleanText(body.name, 100, 'Your name');
  const next = String(body.new_password || '');
  const problem = auth.passwordProblem(next, email);
  if (problem) throw httpError(400, problem);
  if (await auth.verifyPassword(next, rows[0].password_hash)) throw httpError(400, 'Choose a password different from the one you have now.');
  const u = await pool.query(
    `UPDATE admins SET password_hash = $2, must_change = false, password_changed_at = now(), expires_at = NULL,
            email = $3, name = $4, session_version = session_version + 1 WHERE id = $1 RETURNING id, session_version`,
    [req.admin.id, await auth.hashPassword(next), email, name]);
  const sess = makeSession(u.rows[0], body.remember === true);
  setSessionCookie(res, sess.value, sess.maxAge);
  res.json({ ok: true, email, name });
}));

// Sign out on every phone and computer, including this one.
admin.post('/account/sign-out-everywhere', wrap(async (req, res) => {
  await pool.query('UPDATE admins SET session_version = session_version + 1 WHERE id = $1', [req.admin.id]);
  setSessionCookie(res, '', 0);
  res.json({ ok: true });
}));

// ---------- website text ----------

var contentCache = null;
async function savedContent() {
  if (contentCache && contentCache.exp > Date.now()) return contentCache.value;
  const { rows } = await pool.query("SELECT key, value FROM settings WHERE key LIKE 'c:%'");
  const out = {};
  for (const r of rows) out[r.key.slice(2)] = r.value;
  contentCache = { value: out, exp: Date.now() + API_TTL };
  return out;
}

admin.get('/content', wrap(async (req, res) => {
  const saved = await savedContent();
  // "One event" previews the newest event that has photos (else any event).
  const ev = await pool.query('SELECT e.id FROM events e ORDER BY (SELECT count(*) FROM media m WHERE m.event_id = e.id) > 0 DESC, e.starts_at DESC LIMIT 1');
  const eventId = ev.rows[0] && ev.rows[0].id;
  res.json({
    sections: content.SECTIONS.map((sec) => ({
      ...sec, url: sec.url && sec.url.includes(':event') ? (eventId ? sec.url.replace(':event', eventId) : null) : sec.url,
    })),
    fields: content.FIELDS.map((f) => ({
      key: f.key, page: f.page, section: f.section, label: f.label, type: f.type, hint: f.hint || '', accent: f.accent || '', client: !!f.client,
      default: f.def, value: saved[f.key] === undefined ? '' : saved[f.key],
    })),
  });
}));

// Save some fields: { key: text }. An empty text goes back to the original words.
admin.put('/content', wrap(async (req, res) => {
  const body = req.body || {};
  const updates = [];
  for (const [key, value] of Object.entries(body)) {
    const f = content.BY_KEY.get(key);
    if (!f) throw httpError(400, 'Unknown text field.');
    updates.push([key, content.clean(f, value)]);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of updates) {
      const f = content.BY_KEY.get(key);
      if (value === '' || value === f.def) await client.query('DELETE FROM settings WHERE key = $1', [`c:${key}`]);
      else {
        await client.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
          [`c:${key}`, value]);
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    contentCache = null;
  }
  res.json({ ok: true, saved: updates.length });
}));

// Visitor numbers for the admin overview page.
admin.get('/visits', wrap(async (req, res) => {
  res.json(await visits.summary());
}));

// Numbers for the admin overview page.
admin.get('/stats', wrap(async (req, res) => {
  const { rows } = await pool.query(`
    SELECT
      (SELECT count(*)::int FROM events e WHERE ${UPCOMING}) AS upcoming,
      (SELECT count(*)::int FROM events e WHERE NOT (${UPCOMING})) AS past,
      (SELECT count(*)::int FROM media WHERE mime LIKE 'image/%') AS photos,
      (SELECT count(*)::int FROM media WHERE mime LIKE 'video/%') AS videos,
      (SELECT count(*)::int FROM media WHERE category = 'site' AND mime LIKE 'image/%') AS site_photos,
      (SELECT count(*)::int FROM media WHERE category = 'event') AS event_photos,
      (SELECT count(*)::int FROM media WHERE mime LIKE 'image/%' AND created_at > now() - interval '30 days') AS photos_30d,
      (SELECT COALESCE(avg(COALESCE(bytes, 0) + COALESCE(thumb_bytes, 0)), 400000)::bigint FROM media WHERE mime LIKE 'image/%') AS avg_photo_bytes,
      ${STORAGE_USED_SQL}::bigint AS db_bytes,
      (SELECT count(*)::int FROM media WHERE video_state = 'pending') AS videos_compressing`);
  const s = rows[0];
  const used = Number(s.db_bytes);
  res.json({
    ...s,
    db_bytes: used,
    avg_photo_bytes: Number(s.avg_photo_bytes),
    storage_limit_bytes: STORAGE_LIMIT_BYTES,
    photos_left: Math.max(0, Math.floor((STORAGE_LIMIT_BYTES - used) / Number(s.avg_photo_bytes))),
  });
}));

// ---------- Operations Centre (Admin → Operations) ----------
// The Operations Centre is locked: everything below needs its own sign-in
// (one of three accounts, opsaccess.js) on top of the admin login. The gate
// routes come first so they are reachable while Operations is still locked.
admin.get('/ops/session', wrap(async (req, res) => {
  const u = await currentOpsUser(req);
  res.json(u ? { unlocked: true, user: opsAccess.publicUser(u) } : { unlocked: false });
}));

admin.post('/ops/session/login', wrap(async (req, res) => {
  const ip = clientIp(req);
  if (tooManyAttempts(ip) || await security.limited('login', ip)) {
    security.log('ops_login_rate_limited', { ip });
    throw httpError(429, 'Too many attempts. Try again in 15 minutes.');
  }
  const body = req.body || {};
  const email = auth.normaliseEmail(body.email);
  let user;
  try {
    // First time in: the person logged in to the CRM may use that same email and password.
    // It takes one of the three places, the same as Create an account does.
    if (req.admin && email === auth.normaliseEmail(req.admin.email) && !(await opsAccess.findByEmail(email))) {
      const typed = typeof body.password === 'string' ? body.password.slice(0, 1000) : '';
      const { rows } = await pool.query('SELECT password_hash FROM admins WHERE id = $1', [req.admin.id]);
      if (rows[0] && await auth.verifyPassword(typed, rows[0].password_hash)) {
        await opsAccess.create({ name: req.admin.name || '', email, password: typed });
        audit.log('admin', 'ops_signup', email, 'Operations opened with the CRM login');
      }
    }
    user = await opsAccess.authenticate(
      email,
      typeof body.password === 'string' ? body.password.slice(0, 1000) : '',
      body.token);
  } catch (err) {
    audit.log('admin', 'ops_login_failed', email || 'unknown', 'Operations sign-in');
    throw err;
  }
  failedLogins.delete(ip);
  const sess = makeOpsSession(user, true);
  setOpsCookie(res, sess.value, sess.maxAge);
  audit.log('admin', 'ops_login', user.email, 'Operations sign-in');
  res.json({ ok: true, user: opsAccess.publicUser(user) });
}));

// Create an Operations account straight from the gate, for the first person
// in, or a spare slot. Still behind the website admin login and still capped
// at three people (opsaccess.create enforces both). Signs the new account in.
admin.post('/ops/session/signup', wrap(async (req, res) => {
  const ip = clientIp(req);
  if (tooManyAttempts(ip) || await security.limited('login', ip)) {
    security.log('ops_signup_rate_limited', { ip });
    throw httpError(429, 'Too many attempts. Try again in 15 minutes.');
  }
  const b = req.body || {};
  const made = await opsAccess.create({ name: cleanText(b.name, 100, 'Name'), email: b.email, password: b.password });
  const full = await opsAccess.find(made.id);
  const sess = makeOpsSession(full, true);
  setOpsCookie(res, sess.value, sess.maxAge);
  security.log('ops_user_added', { by: 'gate', ops: made.id });
  audit.log('admin', 'ops_signup', made.email, 'Operations account created');
  res.json({ ok: true, user: opsAccess.publicUser(full) });
}));

admin.post('/ops/session/logout', (req, res) => {
  setOpsCookie(res, '', 0);
  res.json({ ok: true });
});

// Everything past here is locked until one of the three signs in.
admin.use('/ops', requireOps);

// Who can unlock Operations (never more than three); the current sign-in's own
// two-factor setting is stated so the panel can show it.
admin.get('/ops/access', wrap(async (req, res) => {
  const data = await opsAccess.list();
  res.json({ users: data.users, max: data.max, current: opsAccess.publicUser(req.opsUser) });
}));

admin.post('/ops/access/users', wrap(async (req, res) => {
  const b = req.body || {};
  const user = await opsAccess.create({ name: cleanText(b.name, 100, 'Name'), email: b.email, password: b.password });
  security.log('ops_user_added', { by: req.opsUser.id, ops: user.id });
  audit.log('admin', 'ops_user_added', req.opsUser.email, 'Added ' + user.email + ' to Operations');
  res.json({ user });
}));

admin.delete('/ops/access/users/:id', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === req.opsUser.id) throw httpError(400, 'You cannot remove the sign-in you are using.');
  const gone = await opsAccess.find(id);
  await opsAccess.remove(id);
  security.log('ops_user_removed', { by: req.opsUser.id, ops: id });
  audit.log('admin', 'ops_user_removed', req.opsUser.email, 'Removed ' + (gone ? gone.email : '#' + id) + ' from Operations');
  res.json({ ok: true });
}));

// A person may change only their own password. Doing so signs out their other
// browsers (the session version goes up); this browser is signed back in.
admin.put('/ops/access/password', wrap(async (req, res) => {
  const b = req.body || {};
  if (await security.limited('login', 'ops:' + req.opsUser.id)) throw httpError(429, 'Too many attempts. Please wait a minute.');
  await opsAccess.setPassword(req.opsUser.id, b.password, b.current);
  const fresh = await opsAccess.find(req.opsUser.id);
  const sess = makeOpsSession(fresh, true);
  setOpsCookie(res, sess.value, sess.maxAge);
  security.log('ops_password_changed', { ops: req.opsUser.id });
  audit.log('admin', 'ops_password', req.opsUser.email, 'Operations password changed');
  res.json({ ok: true });
}));

admin.post('/ops/access/2fa/setup', wrap(async (req, res) => {
  res.json(await opsAccess.twoFactorSetup(req.opsUser.id));
}));
admin.post('/ops/access/2fa/enable', wrap(async (req, res) => {
  await opsAccess.twoFactorEnable(req.opsUser.id, (req.body || {}).token);
  security.log('ops_2fa_enabled', { ops: req.opsUser.id });
  audit.log('admin', 'ops_2fa', req.opsUser.email, 'Two-factor turned on');
  res.json({ ok: true });
}));
admin.post('/ops/access/2fa/disable', wrap(async (req, res) => {
  await opsAccess.twoFactorDisable(req.opsUser.id, (req.body || {}).password);
  security.log('ops_2fa_disabled', { ops: req.opsUser.id });
  audit.log('admin', 'ops_2fa', req.opsUser.email, 'Two-factor turned off');
  res.json({ ok: true });
}));

// One snapshot per view: errors in range, app activity, sign-ins, the Worker's
// own checks (uptime) and the outside services' honest connection status.
admin.get('/ops', wrap(async (req, res) => {
  res.json(await ops.overview(String(req.query.range || '24h')));
}));

// The activity feed for Operations → Logs: website + app events and system
// errors in the chosen range, newest first.
admin.get('/ops/logs', wrap(async (req, res) => {
  res.json(await ops.logs(String(req.query.range || '24h')));
}));

// Run the Worker's checks now (database, storage, home API) and return them.
admin.post('/ops/checks', wrap(async (req, res) => {
  res.json({ checks: await ops.runChecks() });
}));

// The outside services and what has been saved for each (secrets never leave).
admin.get('/ops/integrations', wrap(async (req, res) => {
  res.json({ items: await ops.integrations() });
}));

admin.put('/ops/integrations/:key', wrap(async (req, res) => {
  res.json({ item: await ops.saveIntegration(req.params.key, req.body || {}) });
}));

admin.post('/ops/integrations/:key/test', wrap(async (req, res) => {
  res.json(await ops.testIntegration(req.params.key));
}));

// ---------- App (inside Operations) ----------
// The RNB app shares the website's buyers, orders and activity tables, so
// everything here is measured from real records: who signed up (and whether
// through the app or the website), what the app did, what was bought through
// it, and whether the deep-link files the app needs are actually deployed.
// This sits behind the Operations sign-in like the rest of /ops.
admin.get('/ops/app', wrap(async (req, res) => {
  const q = (sql, args) => pool.query(sql, args).then((r) => r.rows);
  const [acct, recentAcc, kinds, recentEv, orders, recentOrders, push] = await Promise.all([
    q(`SELECT
         count(*)::int AS total,
         count(*) FILTER (WHERE channel = 'app')::int AS app,
         count(*) FILTER (WHERE channel = 'web')::int AS web,
         count(*) FILTER (WHERE channel IS NULL)::int AS unknown,
         count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS new_24h,
         count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS new_7d,
         count(*) FILTER (WHERE created_at > now() - interval '30 days')::int AS new_30d,
         count(*) FILTER (WHERE last_login_at > now() - interval '7 days')::int AS active_7d
       FROM buyers WHERE NOT official AND owner_id IS NULL`),
    q(`SELECT id, name, email, phone, handle, channel, created_at, last_login_at
         FROM buyers WHERE channel = 'app'
        ORDER BY created_at DESC LIMIT 15`),
    q(`SELECT kind, count(*)::int AS n, max(created_at) AS last_at
         FROM app_events WHERE created_at > now() - interval '30 days'
        GROUP BY 1 ORDER BY n DESC`),
    q(`SELECT kind, detail, created_at FROM app_events ORDER BY id DESC LIMIT 25`),
    q(`SELECT
         COALESCE(sum(total_cents) FILTER (WHERE channel = 'app'), 0)::bigint AS app_cents,
         count(*) FILTER (WHERE channel = 'app')::int AS app_orders,
         COALESCE(sum(total_cents) FILTER (WHERE channel = 'web'), 0)::bigint AS web_cents,
         count(*) FILTER (WHERE channel = 'web')::int AS web_orders
       FROM orders WHERE status IN ('paid', 'sent', 'delivered') AND pay_method <> 'test'`),
    q(`SELECT id, ref, kind, name, total_cents, status, created_at
         FROM orders WHERE channel = 'app' ORDER BY created_at DESC LIMIT 10`),
    q(`SELECT status, checked_at FROM ops_integrations WHERE key = 'push'`),
  ]);

  // Deep-link files the app needs so a shared link opens inside it. Checked
  // live against the real website, "Not set up" when the file is not there.
  async function wellKnown(path) {
    try {
      const r = await fetch(SITE_URL + path, { signal: AbortSignal.timeout(5000) });
      const type = r.headers.get('content-type') || '';
      if (r.ok && type.indexOf('json') >= 0) return { state: 'ok', detail: 'In place' };
      if (r.status === 404) return { state: 'missing', detail: 'Not set up yet' };
      return { state: 'missing', detail: 'Not set up yet (HTTP ' + r.status + ')' };
    } catch (err) {
      return { state: 'unknown', detail: 'Could not check' };
    }
  }
  const [assetlinks, aasa] = await Promise.all([
    wellKnown('/.well-known/assetlinks.json'),
    wellKnown('/.well-known/apple-app-site-association'),
  ]);

  res.json({
    generatedAt: new Date().toISOString(),
    site: SITE_URL,
    accounts: acct[0],
    recentAccounts: recentAcc,
    activity: { kinds, recent: recentEv },
    orders: orders[0],
    recentOrders,
    links: {
      android: { file: '/.well-known/assetlinks.json', state: assetlinks.state, detail: assetlinks.detail },
      ios: { file: '/.well-known/apple-app-site-association', state: aasa.state, detail: aasa.detail },
    },
    push: push[0] ? { status: push[0].status, checkedAt: push[0].checked_at } : { status: 'not_configured', checkedAt: null },
  });
}));

// Member account management for Operations: find any website or app account
// (search by name, email, phone or handle) and remove it, e.g. a test
// account. Orders keep their records (buyer_id goes NULL); follows cascade.
admin.get('/ops/accounts', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80);
  const like = '%' + q.replace(/[%_\\]/g, (c) => '\\' + c) + '%';
  const { rows } = await pool.query(
    `SELECT b.id, b.name, b.email, b.phone, b.handle, b.channel, b.created_at, b.last_login_at,
            (SELECT count(*)::int FROM orders o WHERE o.buyer_id = b.id) AS orders
       FROM buyers b
      WHERE NOT b.official AND b.owner_id IS NULL AND ($1 = '' OR b.name ILIKE $2 OR b.email ILIKE $2 OR b.phone ILIKE $2 OR b.handle ILIKE $2)
      ORDER BY b.last_login_at DESC NULLS LAST, b.created_at DESC
      LIMIT 50`, [q, like]);
  res.json({ accounts: rows });
}));
admin.delete('/ops/accounts/:id', wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id < 1) throw httpError(400, 'Bad account.');
  if ((await pool.query('SELECT 1 FROM buyers WHERE id = $1 AND official', [id])).rowCount) throw httpError(400, 'This is the R&B Dancehall Lovers account. It cannot be removed.');
  await appFeed.removeMember(id);
  const gone = await pool.query('DELETE FROM buyers WHERE id = $1 RETURNING name, email', [id]);
  if (!gone.rowCount) throw httpError(404, 'That account does not exist.');
  const who = gone.rows[0].name || gone.rows[0].email || ('#' + id);
  audit.log('admin', 'account_removed', req.opsUser ? req.opsUser.email : 'admin', 'Removed account ' + who);
  res.json({ ok: true });
}));

// ---------- Finance (sales, inventory and payments) ----------
// Read-only numbers for the admin Finance page: money taken, money still
// waiting, the best sellers and how each order was paid. Every figure is
// summed from the real orders and products tables, nothing is estimated.
// Credit being loaded is not a sale; it becomes one when it is spent.
const PAID_SQL = "status IN ('paid', 'sent', 'delivered') AND kind <> 'credit' AND pay_method <> 'test'";
const PAID_SQL_O = "o.status IN ('paid', 'sent', 'delivered') AND o.kind <> 'credit' AND o.pay_method <> 'test'";
admin.get('/finance', wrap(async (req, res) => {
  const totals = (await pool.query(
    `SELECT
       count(*)::int AS orders,
       count(*) FILTER (WHERE ${PAID_SQL})::int AS paid_orders,
       COALESCE(sum(total_cents) FILTER (WHERE ${PAID_SQL}), 0)::bigint AS paid_cents,
       count(*) FILTER (WHERE status = 'pending')::int AS pending_orders,
       COALESCE(sum(total_cents) FILTER (WHERE status = 'pending'), 0)::bigint AS pending_cents,
       count(*) FILTER (WHERE status = 'failed')::int AS failed_orders,
       count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_orders,
       COALESCE(sum(total_cents) FILTER (WHERE ${PAID_SQL} AND created_at >= date_trunc('month', now())), 0)::bigint AS month_cents,
       count(*) FILTER (WHERE ${PAID_SQL} AND created_at >= date_trunc('month', now()))::int AS month_orders
     FROM orders`)).rows[0];
  // Revenue per month for the last 12 months (empty months come back as 0).
  const months = (await pool.query(
    `SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, kind,
            COALESCE(sum(total_cents) FILTER (WHERE ${PAID_SQL}), 0)::bigint AS cents,
            count(*) FILTER (WHERE ${PAID_SQL})::int AS orders
       FROM orders
      WHERE created_at >= date_trunc('month', now()) - interval '11 months'
      GROUP BY 1, 2 ORDER BY 1`)).rows;
  // Best sellers: units and money per item, read out of the saved order lines.
  const top = (await pool.query(
    `SELECT it->>'name' AS name,
            COALESCE(sum((it->>'qty')::int), 0)::int AS qty,
            COALESCE(sum((it->>'qty')::int * COALESCE((it->>'price_cents')::int, 0)), 0)::bigint AS cents
       FROM orders o, jsonb_array_elements(o.items) it
      WHERE ${PAID_SQL_O}
      GROUP BY 1 ORDER BY qty DESC NULLS LAST LIMIT 8`)).rows;
  const byMethod = (await pool.query(
    `SELECT pay_method, count(*)::int AS n, COALESCE(sum(total_cents), 0)::bigint AS cents
       FROM orders GROUP BY 1 ORDER BY n DESC`)).rows;
  // Inventory: every item with its price, stock flag and how many have sold.
  const inventory = (await pool.query(
    `SELECT p.id, p.name, p.price_cents, p.active, p.in_stock, p.category,
            COALESCE(sold.qty, 0)::int AS sold_qty,
            COALESCE(sold.cents, 0)::bigint AS sold_cents
       FROM products p
       LEFT JOIN (
         SELECT (it->>'product_id')::int AS pid,
                sum((it->>'qty')::int)::int AS qty,
                sum((it->>'qty')::int * COALESCE((it->>'price_cents')::int, 0))::bigint AS cents
           FROM orders o, jsonb_array_elements(o.items) it
          WHERE ${PAID_SQL_O}
          GROUP BY 1
       ) sold ON sold.pid = p.id
      ORDER BY sold_qty DESC, p.sort, p.id`)).rows;
  const recent = (await pool.query(
    `SELECT id, ref, kind, name, total_cents, pay_method, paynow_ref, status, channel, created_at, paid_at
       FROM orders ORDER BY created_at DESC LIMIT 12`)).rows;
  // Tickets vs merch: paid money per kind, per day (for the Chart.js graphs)
  // and per month, plus the ticket-code counts.
  const byKind = (await pool.query(
    `SELECT kind, count(*)::int AS orders, COALESCE(sum(total_cents), 0)::bigint AS cents
       FROM orders WHERE ${PAID_SQL} GROUP BY kind`)).rows;
  const monthKind = (await pool.query(
    `SELECT kind, COALESCE(sum(total_cents), 0)::bigint AS cents, count(*)::int AS orders
       FROM orders WHERE ${PAID_SQL}
         AND COALESCE(paid_at, created_at) >= date_trunc('month', now() AT TIME ZONE 'Africa/Harare') AT TIME ZONE 'Africa/Harare'
       GROUP BY kind`)).rows;
  const daily = (await pool.query(
    `SELECT kind, to_char(date_trunc('day', COALESCE(paid_at, created_at)) AT TIME ZONE 'Africa/Harare', 'YYYY-MM-DD') AS day,
            count(*)::int AS orders, COALESCE(sum(total_cents), 0)::bigint AS cents
       FROM orders WHERE ${PAID_SQL}
         AND COALESCE(paid_at, created_at) > now() - interval '35 days'
       GROUP BY 1, 2 ORDER BY 2`)).rows;
  const ticketStats = (await pool.query(
    `SELECT count(*)::int AS issued,
            count(*) FILTER (WHERE status IN ('reserved', 'sold'))::int AS sold,
            count(*) FILTER (WHERE status = 'used')::int AS used,
            COALESCE(sum(price_cents) FILTER (WHERE status IN ('reserved', 'sold', 'used')), 0)::bigint AS cents
       FROM tickets`)).rows[0];
  const payments = (await pool.query(
    `SELECT ref, kind, name, total_cents, pay_method, paynow_ref, status, channel, paid_at, created_at
       FROM orders WHERE ${PAID_SQL} ORDER BY COALESCE(paid_at, created_at) DESC LIMIT 40`)).rows;
  // The Paynow merchant as the shop sees it, never the key, only whether it
  // is set and which methods it collects.
  const ss = await shopApi.shopSettings();
  const paynow = {
    online: ss.online, company: { pesepay: 'Pesepay', paynow: 'Paynow' }[ss.gateway] || '',
    methods: (ss.methods || []).map((m) => (shopApi.METHODS && shopApi.METHODS[m]) || m),
    manual: !!ss.manual,
  };
  res.json({ totals, months, top, by_method: byMethod, inventory, recent, by_kind: byKind, month_kind: monthKind, daily, tickets: ticketStats, payments, paynow, methods: shopApi.METHODS });
}));

// ---------- Accounts (registered buyers) ----------
// The business side of buyer accounts: who signed up and what they bought.
// Only fields a shop legitimately needs for orders and support are exposed -
// no password hashes, no session internals, no tracking data.
admin.get('/accounts', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT b.id, b.name, b.email, b.phone, b.city, b.address, b.created_at, b.last_login_at, b.credit_cents,
            (SELECT count(*)::int FROM orders o WHERE o.buyer_id = b.id) AS orders,
            (SELECT COALESCE(sum(o.total_cents), 0)::bigint FROM orders o
              WHERE o.buyer_id = b.id AND o.status IN ('paid', 'sent', 'delivered') AND o.pay_method <> 'test') AS spent_cents,
            (SELECT max(o.created_at) FROM orders o WHERE o.buyer_id = b.id) AS last_order_at
       FROM buyers b WHERE NOT b.official AND b.owner_id IS NULL ORDER BY b.created_at DESC LIMIT 500`);
  res.json({
    accounts: rows.map((r) => ({
      ...r, spent_cents: Number(r.spent_cents),
    })),
  });
}));

// ---------- Database (real QR codes and barcodes) ----------
// The admin Database page turns each merch order and each event ticket link
// into a scannable QR code and a Code 128 barcode, drawn in the browser.
// This endpoint only supplies the rows to draw from; nothing is stored.
admin.get('/database', wrap(async (req, res) => {
  const orders = (await pool.query(
    `SELECT id, ref, kind, name, total_cents, status, created_at
       FROM orders WHERE kind = 'merch'
      ORDER BY created_at DESC LIMIT 200`)).rows;
  const tickets = (await pool.query(
    `SELECT id, title, starts_at, ticket_url, megaticket_slug
       FROM events
      WHERE ticket_url <> '' OR megaticket_slug IS NOT NULL
      ORDER BY starts_at DESC LIMIT 200`)).rows;
  // On-site ticket codes (Admin → Tickets batches) and the events they can be
  // printed for, so the Database page can show and create them too.
  const codes = (await pool.query(
    `SELECT t.code, t.status, t.buyer_name, t.price_cents, t.created_at,
            e.id AS event_id, e.title AS event_title, o.ref AS order_ref
       FROM tickets t JOIN events e ON e.id = t.event_id
       LEFT JOIN orders o ON o.id = t.order_id
      ORDER BY t.id DESC LIMIT 500`)).rows;
  const codeEvents = (await pool.query(
    `SELECT e.id, e.title, e.starts_at,
            (SELECT count(*)::int FROM tickets t WHERE t.event_id = e.id AND t.status = 'available') AS available
       FROM events e
      WHERE COALESCE(e.ends_at, e.starts_at + interval '6 hours') > now()
      ORDER BY e.starts_at ASC LIMIT 50`)).rows;
  res.json({
    orders, tickets, site: SITE_URL, codes, code_events: codeEvents,
    ticket_words: { available: 'Available', reserved: 'Held', sold: 'Sold', used: 'Checked in', void: 'Void' },
  });
}));

// ---------- Legal & compliance ----------
// The owner's own record of registrations, licences, permits and policies
// (admin panel → Governance → Legal & Compliance). Kept as one JSON list under
// a single settings key so it survives restarts and deploys with no schema
// change. This is a filing cabinet, not a regulator: saving a document here is
// not regulatory approval and is not checked with anyone.
const LEGAL_KEY = 'legal_documents';
const LEGAL_CATEGORIES = ['Registration', 'Licence', 'Permit', 'Compliance', 'Insurance', 'Policy', 'Other'];

async function readLegal() {
  const { rows } = await pool.query('SELECT value FROM settings WHERE key = $1', [LEGAL_KEY]);
  if (!rows.length) return [];
  try {
    const list = JSON.parse(rows[0].value);
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}
async function writeLegal(list) {
  await pool.query(
    'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
    [LEGAL_KEY, JSON.stringify(list)]
  );
}
function cleanLegalDate(value, label) {
  const v = String(value || '').trim();
  if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw httpError(400, `${label}: please pick a date.`);
  return v;
}
function cleanLegalDoc(b) {
  const name = cleanText(b.name, 160, 'Document name');
  if (!name) throw httpError(400, 'Please give the document a name.');
  return {
    name,
    category: LEGAL_CATEGORIES.includes(b.category) ? b.category : 'Other',
    reference: cleanText(b.reference, 120, 'Reference'),
    authority: cleanText(b.authority, 160, 'Issuing authority'),
    issue_date: cleanLegalDate(b.issue_date, 'Issue date'),
    expiry_date: cleanLegalDate(b.expiry_date, 'Expiry date'),
    owner: cleanText(b.owner, 120, 'Responsible person'),
    link: b.link ? cleanUrl(b.link, 'Link') : '',
    file_id: Number.isInteger(Number(b.file_id)) && Number(b.file_id) > 0 ? Number(b.file_id) : null,
  };
}

admin.get('/legal', wrap(async (req, res) => {
  res.json({ documents: await readLegal(), categories: LEGAL_CATEGORIES });
}));

admin.post('/legal', wrap(async (req, res) => {
  const doc = cleanLegalDoc(req.body || {});
  const list = await readLegal();
  doc.id = crypto.randomUUID();
  doc.saved_at = new Date().toISOString();
  list.push(doc);
  await writeLegal(list);
  res.status(201).json({ documents: list });
}));

admin.put('/legal/:id', wrap(async (req, res) => {
  const id = String(req.params.id || '');
  const list = await readLegal();
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) throw httpError(404, 'That document is no longer in your list.');
  const doc = cleanLegalDoc(req.body || {});
  doc.id = id;
  doc.saved_at = new Date().toISOString();
  list[i] = doc;
  await writeLegal(list);
  res.json({ documents: list });
}));

admin.delete('/legal/:id', wrap(async (req, res) => {
  const id = String(req.params.id || '');
  const all = await readLegal(), gone = all.find((x) => x.id === id), list = all.filter((x) => x.id !== id);
  await writeLegal(list);
  // The file goes with it.
  if (gone && gone.file_id) {
    await pool.query("DELETE FROM media WHERE id = $1 AND category = 'document'", [gone.file_id]);
    forgetMediaFiles(gone.file_id);
  }
  res.json({ documents: list });
}));

// The document file itself (PDF, Word, Excel, image, text), stored like media
// and read back through /api/admin/legal/file/<id>. Kept out of the
// photo libraries by its 'document' category.
const DOC_MIMES = new Set([
  'application/pdf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain', 'image/png', 'image/jpeg', 'image/webp',
]);
// Company papers are only for people logged in to the CRM, never on a public address.
admin.get('/legal/file/:id', wrap(async (req, res) => {
  const { rows } = await pool.query("SELECT id, mime, data, in_bucket FROM media WHERE id = $1 AND category = 'document'", [parseId(req.params.id)]);
  if (!rows.length) throw httpError(404, 'That file is no longer here.');
  const data = rows[0].in_bucket ? await storage.getMediaBuffer(rows[0].id) : rows[0].data;
  res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" });
  res.send(Buffer.from(data));
}));

const oneDocument = (req, res, next) => {
  const [receive, pair] = uploadMedia.single('file');
  receive(req, res, (err) => (err ? next(err) : pair(req, res, next)));
};
admin.post('/legal/upload', oneDocument, wrap(async (req, res) => {
  const file = req.file;
  if (!file) throw httpError(400, 'Choose a file.');
  if (file.size > 15 * 1024 * 1024) throw httpError(400, 'That file is over 15 MB.');
  const mime = DOC_MIMES.has(file.mimetype) ? file.mimetype : 'application/octet-stream';
  await assertRoomFor(file.size);
  const id = await insertMedia({ category: 'document', caption: '', eventId: null, img: { data: file.buffer, thumb: Buffer.alloc(0), mime, width: 0, height: 0 } });
  res.status(201).json({ id });
}));

// Names used in error messages, matching the labels in the admin panel.
const SETTING_LABELS = {
  season: 'Seasonal theme', hero_text: 'Home page tagline', about_text: 'About us', contact_email: 'Email', phone: 'Phone', address: 'Address',
  instagram_url: 'Instagram', facebook_url: 'Facebook', tiktok_url: 'TikTok', whatsapp_url: 'WhatsApp channel', google_verification: 'Google verification code', reel_links: 'Reels in the app', youtube_url: 'YouTube',
  ticket1_title: 'Ticket card 1 event name', ticket1_subtitle: 'Ticket card 1 where', ticket1_label: 'Ticket card 1 button text', ticket1_url: 'Ticket card 1 ticket website',
  exp1_label: 'Experience card 1 word', exp2_label: 'Experience card 2 word', exp3_label: 'Experience card 3 word',
  ticket1_date: 'Ticket card 1 event date', ticket2_date: 'Ticket card 2 event date',
  ticket2_title: 'Ticket card 2 event name', ticket2_subtitle: 'Ticket card 2 where', ticket2_label: 'Ticket card 2 button text', ticket2_url: 'Ticket card 2 ticket website',
};

admin.put('/settings', wrap(async (req, res) => {
  const body = req.body || {};
  const updates = {};
  for (const key of EDITABLE_SETTINGS) {
    if (!(key in body)) continue;
    const label = SETTING_LABELS[key] || key;
    if (key.endsWith('_url')) updates[key] = cleanUrl(body[key], label);
    else if (key.endsWith('_date')) {
      const v = String(body[key] || '').trim();
      if (v && !(/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)))) throw httpError(400, `${label}: please pick a date.`);
      updates[key] = v;
    }
    else if (key === 'google_verification') {
      // Accepts the code or the whole <meta name="google-site-verification" content="…"> tag.
      const raw = String(body[key] || '').trim();
      const v = (/content=["']([^"']+)["']/i.exec(raw) || [null, raw])[1].trim();
      if (v && !/^[A-Za-z0-9_-]{10,100}$/.test(v)) throw httpError(400, 'Google verification: paste the code (or the whole meta tag) from Google Search Console.');
      updates[key] = v;
    }
    else if (key === 'reel_links') {
      const raw = cleanText(body[key], 6000, label), lines = raw.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      const bad = lines.find((l) => !reelOf(l));
      if (bad) throw httpError(400, `Reels: this link could not be read: ${bad.slice(0, 80)}. Open the video, press Share, choose Copy link, and use the full link (not a short one).`);
      updates[key] = lines.slice(0, 60).join('\n');
    }
    else if (key === 'season') updates[key] = ['auto', 'off', 'christmas', 'valentines', 'easter', 'independence', 'halloween'].includes(body[key]) ? body[key] : 'auto';
    else if (key === 'contact_email') updates[key] = cleanEmail(body[key]);
    else updates[key] = cleanText(body[key], 2000, label);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of Object.entries(updates)) {
      await client.query(
        'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [key, value]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  res.json(await getSettings());
}));

function eventFromBody(body) {
  const title = cleanText(body.title, 200, 'Title');
  if (!title) throw httpError(400, 'Give the event a title.');
  return {
    title,
    venue: cleanText(body.venue, 200, 'Venue'),
    startsAt: parseEventTime(body.starts_at),
    endsAt: body.ends_at ? parseEventTime(body.ends_at) : null,
    description: cleanText(body.description, 5000, 'Description'),
    ticketUrl: cleanUrl(body.ticket_url, 'Where to buy tickets'),
    tablesUrl: cleanUrl(body.tables_url, 'Where to book tables'),
    doorOptions: cleanText(body.door_options, 2000, 'Physical tickets'),
  };
}
function checkEnd(e) {
  if (e.endsAt && new Date(e.endsAt) <= new Date(e.startsAt)) throw httpError(400, 'The end time must be after the start time.');
  return e;
}

admin.post('/events', wrap(async (req, res) => {
  const e = checkEnd(eventFromBody(req.body || {}));
  // Probably the same night as an event that already exists: ask first (the admin
  // can update that event instead, or confirm with force: true).
  if (!(req.body || {}).force) {
    const dup = await findDuplicateEvent(pool, { title: e.title, venue: e.venue, startsAt: e.startsAt });
    if (dup) {
      throw Object.assign(httpError(409, `"${dup.title}" is already on the website for that day.`), {
        code: 'duplicate_event',
        duplicate: { id: dup.id, title: dup.title, venue: dup.venue, starts_at: dup.starts_at },
      });
    }
  }
  const { rows } = await pool.query(
    `INSERT INTO events (title, venue, starts_at, description, ticket_url, tables_url, ends_at, door_options)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [e.title, e.venue, e.startsAt, e.description, e.ticketUrl, e.tablesUrl, e.endsAt, e.doorOptions]
  );
  res.status(201).json({ id: rows[0].id });
}));

// ---------- Google Drive ----------

// Looks inside a shared folder: its photos and the folders in it (with their
// photo counts), so the admin can choose what to bring in.
admin.post('/drive/look', wrap(async (req, res) => {
  const { id, resourceKey } = drive.parseFolderLink((req.body || {}).url);
  const top = await drive.listFolder(id, resourceKey);
  const subs = top.folders.slice(0, 30);
  const counted = [];
  for (let i = 0; i < subs.length; i += 4) {
    counted.push(...await Promise.all(subs.slice(i, i + 4).map(async (f) => {
      try {
        const l = await drive.listFolder(f.id, '');
        return { id: f.id, name: f.name || l.name, images: l.images.length, folders: l.folders.length, date: drive.dateFromName(f.name || l.name) };
      } catch {
        return { id: f.id, name: f.name, images: 0, folders: 0, date: drive.dateFromName(f.name), error: true };
      }
    })));
  }
  const linked = await pool.query('SELECT id, title FROM events WHERE drive_folder = ANY($1::text[])', [[id, ...subs.map((f) => f.id)]]);
  res.json({
    folder: { id, resourceKey, name: top.name, images: top.images.length, date: drive.dateFromName(top.name) },
    folders: counted,
    more_folders: Math.max(0, top.folders.length - subs.length),
    linked: linked.rows,
  });
}));

async function linkFolder(eventId, folderId, resourceKey, name, db = pool) {
  await db.query('UPDATE events SET drive_folder = $2, drive_resource_key = $3, drive_name = $4 WHERE id = $1',
    [eventId, folderId, resourceKey || '', String(name || '').slice(0, 200)]);
}
function cleanFolderId(v) {
  const s = String(v || '');
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(s)) throw httpError(400, 'That folder is not valid. Look at the folder again.');
  return s;
}

// Bring photos in: either into one existing event, or as new events (one per folder).
admin.post('/drive/import', wrap(async (req, res) => {
  const body = req.body || {};
  if (body.mode === 'existing') {
    const eventId = parseId(body.event_id);
    const ev = await pool.query('SELECT 1 FROM events WHERE id = $1', [eventId]);
    if (!ev.rowCount) throw httpError(400, 'That event no longer exists.');
    await linkFolder(eventId, cleanFolderId(body.folder_id), body.resource_key, cleanText(body.name, 200, 'Folder'));
    const jobId = await jobs.queueDriveImport(eventId);
    return res.status(201).json({ events: [eventId], jobs: [jobId] });
  }
  const list = Array.isArray(body.events) ? body.events : [];
  if (!list.length) throw httpError(400, 'Choose at least one folder.');
  if (list.length > 30) throw httpError(400, 'Bring in at most 30 folders at a time.');
  const created = [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const item of list) {
      const date = String(item.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw httpError(400, `Pick a date for "${String(item.title || item.name || 'an event').slice(0, 60)}".`);
      const e = eventFromBody({ title: item.title, venue: item.venue, starts_at: `${date}T${/^\d{2}:\d{2}$/.test(item.time || '') ? item.time : '20:00'}`, description: '', ticket_url: '' });
      // An event for that night already exists: put the photos there instead of making a copy.
      const dup = await findDuplicateEvent(client, { title: e.title, venue: e.venue, startsAt: e.startsAt });
      const eventId = dup ? dup.id
        : (await client.query('INSERT INTO events (title, venue, starts_at) VALUES ($1, $2, $3) RETURNING id', [e.title, e.venue, e.startsAt])).rows[0].id;
      await linkFolder(eventId, cleanFolderId(item.folder_id), item.resource_key, cleanText(item.name, 200, 'Folder'), client);
      created.push(eventId);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  const jobIds = [];
  for (const id of created) jobIds.push(await jobs.queueDriveImport(id));
  res.status(201).json({ events: created, jobs: jobIds });
}));

// Progress of recent imports, newest first.
admin.get('/drive/imports', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT d.id, d.event_id, e.title, d.status, d.total, d.added, d.skipped, d.failed, d.error, d.automatic, d.created_at, d.finished_at
       FROM drive_imports d JOIN events e ON e.id = d.event_id
      WHERE NOT d.automatic OR d.added > 0 OR d.status IN ('pending', 'running', 'failed')
      ORDER BY d.id DESC LIMIT 15`);
  // The panel asks every few seconds while an import runs: each ask moves it one step on.
  if (rows.some((r) => r.status === 'pending' || r.status === 'running') && await jobs.needsWork()) jobs.kick();
  res.json({ imports: rows });
}));

admin.get('/events/:id/drive', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const { rows } = await pool.query('SELECT drive_folder, drive_resource_key, drive_name, drive_synced_at FROM events WHERE id = $1', [id]);
  if (!rows.length) throw httpError(404, 'Event not found.');
  const r = rows[0];
  res.json(r.drive_folder ? {
    linked: true, name: r.drive_name, synced_at: r.drive_synced_at,
    url: `https://drive.google.com/drive/folders/${r.drive_folder}${r.drive_resource_key ? `?resourcekey=${r.drive_resource_key}` : ''}`,
  } : { linked: false });
}));

admin.post('/events/:id/drive/sync', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const jobId = await jobs.queueDriveImport(id);
  if (!jobId) throw httpError(400, 'This event is not linked to a Google Drive folder.');
  res.json({ job: jobId });
}));

admin.delete('/events/:id/drive', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  await pool.query("UPDATE events SET drive_folder = NULL, drive_resource_key = '', drive_name = '' WHERE id = $1", [id]);
  res.json({ ok: true });
}));

admin.put('/events/:id', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const e = checkEnd(eventFromBody(req.body || {}));
  const r = await pool.query(
    `UPDATE events SET title = $1, venue = $2, starts_at = $3, description = $4, ticket_url = $5, tables_url = $6, ends_at = $8, door_options = $9
     WHERE id = $7`,
    [e.title, e.venue, e.startsAt, e.description, e.ticketUrl, e.tablesUrl, id, e.endsAt, e.doorOptions]
  );
  if (r.rowCount === 0) throw httpError(404, 'Event not found.');
  res.json({ ok: true });
}));

// Megaticket: events found there are added by themselves (megaticket.js).
admin.get('/megaticket', wrap(async (req, res) => {
  const { next } = megaticket.slots();
  res.json({ last: await megaticket.lastResult(), next });
}));
admin.post('/megaticket/check', wrap(async (req, res) => {
  const result = await megaticket.check('admin');
  res.json({ last: result, next: megaticket.slots().next });
}));

// Quick add: read a public social media post (caption + picture) from its link.
admin.post('/import-post', wrap(async (req, res) => {
  res.json(await importPost((req.body || {}).url));
}));

// ---------- per-event workspace (Admin → Events → Open) ----------
// One place for everything already known about a single event: its details,
// ticket types, printed codes, who bought them and who is in, the photos, the
// money and the Google Drive imports. Every value is read from real rows -
// empty parts say so instead of showing an invented figure.
admin.get('/events/:id/workspace', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const q = (sql, args) => pool.query(sql, args).then((r) => r.rows);
  const { rows: evRows } = await pool.query(
    `SELECT e.id, e.title, e.venue, e.starts_at, e.ends_at, e.description, e.ticket_url, e.tables_url,
            e.ticket_price_cents, e.cover_media_id, e.megaticket_slug, e.created_at,
            e.drive_folder, e.drive_name, e.drive_synced_at,
            (SELECT count(*)::int FROM media m WHERE m.event_id = e.id AND m.category <> 'flyer' AND m.slot IS DISTINCT FROM 'poster') AS photo_count,
            (SELECT count(*)::int FROM media m WHERE m.event_id = e.id AND m.category = 'flyer') AS flyer_count,
            ${UPCOMING} AS upcoming
       FROM events e WHERE e.id = $1`, [id]);
  const ev = evRows[0];
  if (!ev) throw httpError(404, 'Event not found.');

  const [stock, tiers, tickets, money, media, drive] = await Promise.all([
    q(`SELECT count(*) FILTER (WHERE status = 'available')::int AS available,
              count(*) FILTER (WHERE status = 'reserved')::int AS reserved,
              count(*) FILTER (WHERE status = 'sold')::int AS sold,
              count(*) FILTER (WHERE status = 'used')::int AS used,
              count(*) FILTER (WHERE status = 'void')::int AS void
         FROM tickets WHERE event_id = $1`, [id]),
    // Ticket types may not exist yet on a fresh database (migration runs in
    // slices), so treat "no table" as "no types" instead of failing.
    q(`SELECT t.id, t.name, t.note, t.price_cents, t.qty, t.sort, t.active,
              ${TIER_LEFT} AS left,
              (SELECT count(*)::int FROM tickets k WHERE k.tier_id = t.id AND k.status IN ('reserved','sold','used')) AS sold
         FROM ticket_tiers t WHERE t.event_id = $1 ORDER BY t.sort, t.id`, [id])
      .catch((err) => { if (/ticket_tiers|tier_id|tier_name/.test(String(err && err.message))) return []; throw err; }),
    q(`SELECT t.id, t.code, t.status, t.buyer_name, t.buyer_phone, t.buyer_email, t.price_cents,
              t.tier_name, t.sold_at, t.used_at, t.used_by, o.ref AS order_ref, o.channel
         FROM tickets t LEFT JOIN orders o ON o.id = t.order_id
        WHERE t.event_id = $1 ORDER BY t.id DESC LIMIT 400`, [id]),
    q(`SELECT COALESCE(sum(t.price_cents) FILTER (WHERE t.status IN ('sold','used')), 0)::bigint AS sales_cents,
              COALESCE(sum(t.price_cents) FILTER (WHERE t.status = 'used'), 0)::bigint AS checked_cents,
              count(DISTINCT t.order_id) FILTER (WHERE t.order_id IS NOT NULL)::int AS orders,
              COALESCE(sum(t.price_cents) FILTER (WHERE t.status IN ('sold','used') AND o.channel = 'app'), 0)::bigint AS app_cents,
              COALESCE(sum(t.price_cents) FILTER (WHERE t.status IN ('sold','used') AND o.channel = 'web'), 0)::bigint AS web_cents
         FROM tickets t LEFT JOIN orders o ON o.id = t.order_id
        WHERE t.event_id = $1`, [id]),
    q(`SELECT m.id, m.caption, m.created_at FROM media m
        WHERE m.event_id = $1 AND m.category <> 'flyer' AND m.slot IS DISTINCT FROM 'poster' AND m.mime LIKE 'image/%'
        ORDER BY m.created_at DESC, m.id DESC LIMIT 18`, [id]),
    q(`SELECT d.id, d.status, d.total, d.added, d.skipped, d.failed, d.error, d.automatic, d.created_at, d.finished_at
         FROM drive_imports d WHERE d.event_id = $1 ORDER BY d.id DESC LIMIT 5`, [id]),
  ]);

  res.json({
    generatedAt: new Date().toISOString(),
    site: SITE_URL,
    event: ev,
    stock: stock[0],
    tiers,
    tickets,
    money: money[0],
    media,
    drive,
    words: { available: 'Available', reserved: 'Held', sold: 'Sold', used: 'Checked in', void: 'Void' },
  });
}));

admin.delete('/events/:id', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  // Event photos are removed with the event (ON DELETE CASCADE).
  const r = await pool.query('DELETE FROM events WHERE id = $1', [id]);
  if (r.rowCount === 0) throw httpError(404, 'Event not found.');
  // Their files in object storage are cleared by the scheduled job.
  res.json({ ok: true });
}));

// Uploads. The admin panel sends each photo already shrunk, with its
// thumbnail in a second field named "<field>_thumb" (same order). These
// helpers accept both and hang each thumbnail on its photo (file.thumb).
function makeUpload(limits) {
  const m = multer({ storage: multer.memoryStorage(), limits: { ...limits, files: limits.files * 2 } });
  const pair = (req, name) => {
    const files = (req.files && req.files[name]) || [];
    const thumbs = (req.files && req.files[`${name}_thumb`]) || [];
    files.forEach((f, i) => { f.thumb = thumbs[i] || null; });
    return files;
  };
  return {
    array: (name, max) => [m.fields([{ name, maxCount: max }, { name: `${name}_thumb`, maxCount: max }]),
      (req, res, next) => { req.files = pair(req, name); next(); }],
    single: (name) => [m.fields([{ name, maxCount: 1 }, { name: `${name}_thumb`, maxCount: 1 }]),
      (req, res, next) => { req.file = pair(req, name)[0]; req.files = undefined; next(); }],
  };
}
const upload = makeUpload({ fileSize: 15 * 1024 * 1024, files: 20 });

// Website accounts for ticket buyers and shop customers (buyers.js).
const buyers = require('./buyers')(app, { pool, httpError, wrap, cleanText, clientIp, notice });
require('./news')(app, admin, { httpError, wrap, cleanText, siteUrl: () => SITE_URL, notice });

// Merchandise shop and its payments (shop.js).
const shopApi = require('./shop')(app, admin, {
  pool, insertMedia, forgetMediaFiles, processImage, assertRoomFor: (n) => assertRoomFor(n), httpError, wrap, cleanText, parseId,
  upload, clientIp, clearPublicCache, siteUrl: () => SITE_URL, currentBuyer: buyers.currentBuyer, currentAppBuyer: buyers.currentAppBuyer, currentAdmin,
});

// The R&B app's posts, likes, comments and reports (appfeed.js).
const appFeed = require('./appfeed')(app, admin, {
  pool, httpError, wrap, cleanText, parseId, currentAppBuyer: buyers.currentAppBuyer, saveProfile: buyers.saveProfile, upload: makeUpload, processImage, insertMedia, forgetMediaFiles,
  assertRoomFor: (n) => assertRoomFor(n), later,
});
// Business accounts in the app (organisers.js).
require('./organisers')(app, admin, {
  pool, httpError, wrap, cleanText, parseId, parseEventTime, forgetMediaFiles, later,
  cors: appFeed.cors, member: appFeed.member, clearPublicCache, siteUrl: () => SITE_URL,
});

// How the checkout takes a card right now: the payment company, the staff practice card, or not yet.
app.get('/api/pay/mode', wrap(async (req, res) => {
  const s = await shopApi.shopSettings();
  res.set('Cache-Control', 'no-store');
  res.json({ mode: s.online ? 'card' : (await currentAdmin(req)) ? 'test' : 'none' });
}));

// Tickets sold on this site: codes, QR/barcode, door check, finance (tickets.js).
require('./tickets')(app, admin, {
  pool, httpError, wrap, cleanText, parseId, clientIp, clearPublicCache, currentBuyer: buyers.currentBuyer, currentAppBuyer: buyers.currentAppBuyer, currentAdmin, shop: shopApi,
});

// Visitor contacts: "Get event updates" signups and shop customers (contacts.js).
require('./vendorportal')(app, admin, { pool, httpError, wrap, cleanText, parseId, clientIp, siteUrl: () => SITE_URL });
require('./vendors')(admin, { pool, httpError, wrap, cleanText, parseId });
require('./contacts')(app, admin, { pool, httpError, wrap, cleanText, parseId, clientIp });

// Upload one or more photos. category=event requires event_id.
// cover=1 (event only, the Poster box) makes the first uploaded photo the
// event's poster/cover and marks it slot 'poster', so it is never shown in the
// gallery or among the event's photos.
admin.post('/photos', upload.array('photos', 20), wrap(async (req, res) => {
  const files = req.files || [];
  if (files.length === 0) throw httpError(400, 'Choose at least one photo.');
  const category = req.body.category;
  if (!CATEGORIES.includes(category)) throw httpError(400, 'Choose where the photos go.');
  let eventId = null;
  if (category === 'event') {
    eventId = parseId(req.body.event_id);
    const ev = await pool.query('SELECT 1 FROM events WHERE id = $1', [eventId]);
    if (ev.rowCount === 0) throw httpError(400, 'That event no longer exists.');
  }
  const caption = cleanText(req.body.caption, 200, 'Caption');
  await assertRoomFor(files.reduce((n, f) => n + f.size, 0));
  const poster = !!eventId && req.body.cover === '1';
  const ids = [];
  for (const file of files) {
    const img = await processImage(file.buffer, file.thumb && file.thumb.buffer);
    ids.push(await insertMedia({ category, caption, eventId, img, slot: poster && ids.length === 0 ? 'poster' : null }));
  }
  if (poster) {
    await pool.query('UPDATE events SET cover_media_id = $1 WHERE id = $2', [ids[0], eventId]);
  } else if (eventId) {
    // First photo of an event without a cover becomes its cover automatically.
    await pool.query('UPDATE events SET cover_media_id = $1 WHERE id = $2 AND cover_media_id IS NULL', [ids[0], eventId]);
  }
  res.status(201).json({ ids });
}));

// ---------- picture sections (slots) ----------

// Videos for the header can be bigger than photos. (A Worker has 128 MB of
// memory, so videos stay under 40 MB; they are kept as uploaded.)
const VIDEO_MAX_MB = Number(process.env.VIDEO_MAX_MB || 40);
const uploadMedia = makeUpload({ fileSize: VIDEO_MAX_MB * 1024 * 1024, files: SLOT_MAX });

async function storageUsed(db = pool) {
  const { rows } = await db.query(`SELECT ${STORAGE_USED_SQL}::bigint AS b`);
  return Number(rows[0].b);
}
// Flyers for tickets and table bookings: one of each per event. A new one
// replaces the old one.
const FLYER_KINDS = ['tickets', 'tables'];
admin.post('/events/:id/flyers/:kind', upload.single('photo'), wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const kind = req.params.kind;
  if (!FLYER_KINDS.includes(kind)) throw httpError(404, 'Not found.');
  if (!req.file) throw httpError(400, 'Choose a flyer.');
  const ev = await pool.query('SELECT 1 FROM events WHERE id = $1', [id]);
  if (!ev.rowCount) throw httpError(400, 'That event no longer exists.');
  await assertRoomFor(req.file.size);
  const img = await processImage(req.file.buffer, req.file.thumb && req.file.thumb.buffer);
  const newId = await insertMedia({ category: 'flyer', caption: '', eventId: id, img, slot: kind });
  const old = await pool.query("DELETE FROM media WHERE event_id = $1 AND category = 'flyer' AND slot = $2 AND id <> $3 RETURNING id", [id, kind, newId]);
  old.rows.forEach((r) => forgetMediaFiles(r.id));
  res.status(201).json({ id: newId });
}));
admin.delete('/events/:id/flyers/:kind', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  if (!FLYER_KINDS.includes(req.params.kind)) throw httpError(404, 'Not found.');
  const old = await pool.query("DELETE FROM media WHERE event_id = $1 AND category = 'flyer' AND slot = $2 RETURNING id", [id, req.params.kind]);
  old.rows.forEach((r) => forgetMediaFiles(r.id));
  res.json({ ok: true });
}));

async function assertRoomFor(bytes, db = pool) {
  if ((await storageUsed(db)) + bytes > STORAGE_LIMIT_BYTES * 0.98) {
    throw httpError(400, 'Your storage is full. Delete some old photos or videos first, or ask Siweni to upgrade your storage.');
  }
}

// Turns an uploaded file into something we can store: a resized photo, or a
// header video exactly as uploaded.
async function prepareUpload(file, allowVideo) {
  const video = detectVideo(file.buffer);
  if (video) {
    if (!allowVideo) throw httpError(400, 'Videos can only be used for the header background. Please choose a photo here.');
    return { mime: video, width: 0, height: 0, data: file.buffer, thumb: Buffer.alloc(0), videoState: 'done' };
  }
  if (file.size > 15 * 1024 * 1024) throw httpError(400, 'Each photo must be under 15 MB.');
  return processImage(file.buffer, file.thumb && file.thumb.buffer);
}

admin.get('/slots', wrap(async (req, res) => {
  const slots = await getSlots(true);
  res.json({
    max: SLOT_MAX,
    slots: Object.entries(SLOTS).map(([key, def]) => ({
      key, label: def.label, where: def.where, video: !!def.video, items: slots[key],
    })),
  });
}));

// Add photos (or one header video) to a picture section. Max 5 per section.
admin.post('/slots/:slot', uploadMedia.array('files', SLOT_MAX), wrap(async (req, res) => {
  const slot = req.params.slot;
  const def = SLOTS[slot];
  if (!def) throw httpError(404, 'Not found.');
  const files = req.files || [];
  if (files.length === 0) throw httpError(400, 'Choose at least one photo.');
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM media WHERE slot = $1', [slot]);
  const room = SLOT_MAX - rows[0].n;
  if (room <= 0) throw httpError(400, `${def.label} already has ${SLOT_MAX} photos. Replace or delete one first.`);
  if (files.length > room) throw httpError(400, `${def.label} only has room for ${room} more photo${room === 1 ? '' : 's'} (${SLOT_MAX} at most).`);
  await assertRoomFor(files.reduce((n, f) => n + f.size, 0));
  const prepared = [];
  for (const file of files) prepared.push(await prepareUpload(file, def.video));
  const ids = [];
  for (const img of prepared) ids.push(await insertMedia({ category: 'site', caption: '', eventId: null, img, slot }));
  res.status(201).json({ ids, compressing: false });
}));

// Replace a photo with a new one, keeping its place (section, event, order, cover).
admin.post('/photos/:id/replace', uploadMedia.single('file'), wrap(async (req, res) => {
  const id = parseId(req.params.id);
  if (!req.file) throw httpError(400, 'Choose a photo.');
  const old = await pool.query('SELECT category, slot, event_id, caption, created_at FROM media WHERE id = $1', [id]);
  if (old.rowCount === 0) throw httpError(404, 'Photo not found.');
  const o = old.rows[0];
  const allowVideo = !!(o.slot && SLOTS[o.slot] && SLOTS[o.slot].video);
  await assertRoomFor(req.file.size);
  const img = await prepareUpload(req.file, allowVideo);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const newId = await insertMedia({ category: o.category, caption: o.caption, eventId: o.event_id, img, slot: o.slot, createdAt: o.created_at }, client);
    await client.query('UPDATE events SET cover_media_id = $1 WHERE cover_media_id = $2', [newId, id]);
    await rememberRemoved(id, client);
    await client.query('DELETE FROM media WHERE id = $1', [id]);
    await client.query('COMMIT');
    forgetMediaFiles(id);
    res.status(201).json({ id: newId, compressing: false });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

admin.put('/photos/:id', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const caption = cleanText((req.body || {}).caption, 200, 'Caption');
  const r = await pool.query('UPDATE media SET caption = $1 WHERE id = $2', [caption, id]);
  if (r.rowCount === 0) throw httpError(404, 'Photo not found.');
  res.json({ ok: true });
}));

admin.post('/events/:id/cover', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const mediaId = parseId((req.body || {}).media_id);
  const r = await pool.query(
    'UPDATE events SET cover_media_id = $1 WHERE id = $2 AND EXISTS (SELECT 1 FROM media WHERE id = $1 AND event_id = $2)',
    [mediaId, id]
  );
  if (r.rowCount === 0) throw httpError(400, 'That photo does not belong to this event.');
  res.json({ ok: true });
}));

// A Drive photo removed from the website is remembered, so the folder sync
// doesn't bring it back.
async function rememberRemoved(id, db = pool) {
  await db.query(
    `INSERT INTO drive_removed (event_id, source)
     SELECT event_id, source FROM media WHERE id = $1 AND source IS NOT NULL AND event_id IS NOT NULL
     ON CONFLICT DO NOTHING`, [id]);
}

admin.delete('/photos/:id', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  await rememberRemoved(id);
  const r = await pool.query('DELETE FROM media WHERE id = $1', [id]);
  if (r.rowCount === 0) throw httpError(404, 'Photo not found.');
  forgetMediaFiles(id);
  res.json({ ok: true });
}));

// ---------- photo albums (an event's collection of photos) ----------
// Every event gets a section in "All photos", even before it has pictures.
// Unlike the public event list, finished events are included too: their
// photos are still here to manage. Photos in an
// album live in the database but the pictures themselves sit in storage; the
// album list only needs the cover, the count and the date.
const ALBUM_COLS = `e.id, e.title, e.starts_at,
  COALESCE(e.cover_media_id, (SELECT m.id FROM media m WHERE m.event_id = e.id AND m.category <> 'flyer' AND m.slot IS DISTINCT FROM 'poster' ORDER BY m.created_at DESC, m.id DESC LIMIT 1)) AS cover_media_id,
  (SELECT count(*)::int FROM media m WHERE m.event_id = e.id AND m.category <> 'flyer' AND m.slot IS DISTINCT FROM 'poster') AS photo_count`;
admin.get('/albums', wrap(async (req, res) => {
  // Every event gets a section in "All photos", coming-up events first
  // (soonest first), then past events (most recent first). Empty events show
  // an empty grid so it's obvious where the next uploads will land.
  const { rows } = await pool.query(
    `SELECT ${ALBUM_COLS},
       (SELECT array_agg(t.id ORDER BY t.ord DESC, t.id DESC) FROM (
          SELECT m.id, m.created_at AS ord FROM media m
          WHERE m.event_id = e.id AND m.category <> 'flyer' AND m.slot IS DISTINCT FROM 'poster' AND m.mime LIKE 'image/%'
          ORDER BY m.created_at DESC, m.id DESC LIMIT 14
        ) t) AS thumb_ids
     FROM events e
     ORDER BY (e.starts_at IS NOT NULL AND e.starts_at >= now()) DESC,
              CASE WHEN e.starts_at >= now() THEN e.starts_at END ASC NULLS LAST,
              CASE WHEN e.starts_at IS NULL OR e.starts_at < now() THEN e.starts_at END DESC NULLS LAST,
              e.id DESC`
  );
  res.json({ albums: rows });
}));

// Mass photos: every picture that isn't part of an event album or a product -
// website picture spots, gallery uploads and anything else uploaded in bulk.
admin.get('/photos/mass', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT m.id, m.caption, m.category, m.slot, m.width, m.height, m.created_at
       FROM media m
      WHERE m.event_id IS NULL AND m.product_id IS NULL AND m.category NOT IN ('flyer', 'app') AND m.mime LIKE 'image/%'
      ORDER BY m.created_at DESC, m.id DESC LIMIT 300`);
  res.json({ photos: rows });
}));

admin.get('/albums/:id', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const ev = await pool.query(`SELECT ${ALBUM_COLS} FROM events e WHERE e.id = $1`, [id]);
  if (ev.rowCount === 0) throw httpError(404, 'That album no longer exists.');
  const { rows } = await pool.query(
    "SELECT id, caption, width, height FROM media WHERE event_id = $1 AND category <> 'flyer' AND slot IS DISTINCT FROM 'poster' ORDER BY (id = $2) DESC, created_at DESC, id DESC",
    [id, ev.rows[0].cover_media_id]
  );
  res.json({ album: ev.rows[0], photos: rows });
}));

// Move photos into another album (the bulk "Move to…" action).
admin.post('/photos/move', wrap(async (req, res) => {
  const body = req.body || {};
  const eventId = parseId(body.event_id);
  const ids = (Array.isArray(body.ids) ? body.ids : []).map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n > 0);
  if (!ids.length) throw httpError(400, 'Choose at least one photo first.');
  const ev = await pool.query('SELECT id FROM events WHERE id = $1', [eventId]);
  if (ev.rowCount === 0) throw httpError(400, 'That album no longer exists.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const moved = await client.query(
      "UPDATE media SET event_id = $1 WHERE id = ANY($2::int[]) AND category <> 'flyer' AND slot IS DISTINCT FROM 'poster'",
      [eventId, ids]
    );
    // An album that just lost (or never had) a cover gets a fresh one.
    await client.query('UPDATE events SET cover_media_id = NULL WHERE cover_media_id = ANY($1::int[])', [ids]);
    await client.query(
      `UPDATE events SET cover_media_id = (
          SELECT id FROM media WHERE event_id = $1 AND category <> 'flyer' AND slot IS DISTINCT FROM 'poster' ORDER BY created_at, id LIMIT 1
        ) WHERE id = $1 AND cover_media_id IS NULL`, [eventId]);
    await client.query('COMMIT');
    res.json({ ok: true, moved: moved.rowCount });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

// ---------- exporting photos as a downloadable ZIP ----------
// A plain "stored" ZIP, written by hand: the free plan has no compression
// library and photos are already JPEG/WebP, so re-compressing them would only
// slow things down. Each photo is streamed as it is fetched, so a big export
// never has to sit in memory all at once.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zipTime(d) {
  return {
    time: ((d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1)) & 0xffff,
    date: (((Math.max(1980, d.getUTCFullYear()) - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate()) & 0xffff,
  };
}
const ZIP_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
function zipSlug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'photos';
}
// Writes one entry (its header, its name and its bytes) and returns the new
// running offset, so the central directory knows where each file begins.
function writeZipEntry(res, name, data, dt, offset, entries) {
  const nameBuf = Buffer.from(name, 'utf8');
  const crc = crc32(data);
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0);
  h.writeUInt16LE(20, 4);     // version needed to extract
  h.writeUInt16LE(0x0800, 6); // names are UTF-8
  h.writeUInt16LE(0, 8);      // stored (no compression)
  h.writeUInt16LE(dt.time, 10);
  h.writeUInt16LE(dt.date, 12);
  h.writeUInt32LE(crc, 14);
  h.writeUInt32LE(data.length, 18);
  h.writeUInt32LE(data.length, 22);
  h.writeUInt16LE(nameBuf.length, 26);
  h.writeUInt16LE(0, 28);
  res.write(h); res.write(nameBuf); res.write(data);
  entries.push({ nameBuf, crc, size: data.length, time: dt.time, date: dt.date, offset });
  return offset + 30 + nameBuf.length + data.length;
}
function finishZip(res, entries) {
  const parts = [];
  let size = 0;
  for (const e of entries) {
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(0, 10);
    c.writeUInt16LE(e.time, 12);
    c.writeUInt16LE(e.date, 14);
    c.writeUInt32LE(e.crc, 16);
    c.writeUInt32LE(e.size, 20);
    c.writeUInt32LE(e.size, 24);
    c.writeUInt16LE(e.nameBuf.length, 28);
    c.writeUInt16LE(0, 30);
    c.writeUInt16LE(0, 32);
    c.writeUInt16LE(0, 34);
    c.writeUInt16LE(0, 36);
    c.writeUInt32LE(0, 38);
    c.writeUInt32LE(e.offset, 42);
    parts.push(c, e.nameBuf);
    size += 46 + e.nameBuf.length;
  }
  const centralOffset = entries.reduce((n, e) => n + 30 + e.nameBuf.length + e.size, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(centralOffset, 16);
  end.writeUInt16LE(0, 20);
  for (const p of parts) res.write(p);
  res.write(end);
  res.end();
}

// scope=all | event&event_id=… | selection&ids=1,2,3
admin.get('/export', wrap(async (req, res) => {
  const scope = String(req.query.scope || 'all');
  const params = [];
  let where = "m.in_bucket AND m.mime LIKE 'image/%' AND m.category NOT IN ('flyer', 'app') AND m.slot IS DISTINCT FROM 'poster'";
  let label = 'all-photos';
  if (scope === 'event' || scope === 'album') {
    params.push(parseId(req.query.event_id));
    where += ` AND m.event_id = $${params.length}`;
    label = 'album';
  } else if (scope === 'selection') {
    const ids = String(req.query.ids || '').split(',').map((s) => parseInt(s, 10)).filter((n) => Number.isFinite(n) && n > 0);
    if (!ids.length) throw httpError(400, 'Choose at least one photo to export.');
    params.push(ids);
    where += ` AND m.id = ANY($${params.length}::int[])`;
    label = 'selected-photos';
  }
  const { rows } = await pool.query(
    `SELECT m.id, m.mime, m.caption, e.title AS event_title
       FROM media m LEFT JOIN events e ON e.id = m.event_id
      WHERE ${where}
      ORDER BY m.event_id NULLS LAST, m.created_at, m.id`,
    params
  );
  if (!rows.length) throw httpError(404, 'There are no photos to export.');
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="RnB-${label}-${stamp}.zip"`);
  res.setHeader('Cache-Control', 'no-store');
  const dt = zipTime(new Date());
  const entries = [];
  const used = new Set();
  let offset = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    let data;
    try { data = await storage.getMediaBuffer(r.id); }
    catch (err) { if (err.notFound) continue; throw err; } // a missing file is skipped, not fatal
    const ext = ZIP_EXT[r.mime] || 'bin';
    let name = zipSlug(r.event_title || r.caption) + '-' + String(i + 1).padStart(3, '0') + '.' + ext;
    if (used.has(name)) name = zipSlug(r.event_title || r.caption) + '-' + r.id + '.' + ext;
    used.add(name);
    offset = writeZipEntry(res, name, data, dt, offset, entries);
  }
  finishZip(res, entries);
}));

// Send photos to Google Drive. Writing to Drive needs a Google account with
// upload access, which the website does not have yet, so this is the single
// integration point: it says plainly what is missing rather than pretending.
admin.post('/drive/send', wrap(async (req, res) => {
  if (!drive.writeEnabled()) {
    throw httpError(501, 'Sending to Google Drive is not set up yet. Ask Siweni to connect a Google account with upload access. Exporting a ZIP works today without any setup.');
  }
  await drive.sendToDrive((req.body && req.body.ids) || []);
  res.json({ ok: true });
}));

app.use('/api/admin', admin);

// ---------- pages ----------
// Page files are built into generated/pages.js at deploy time (npm run build),
// with "?v=<content hash>" on their CSS/JS links, so a browser never pairs a
// new page with an old cached stylesheet or script. CSS, JS, images and the
// welcome video are served by Cloudflare straight from public/ (static assets).
function assetVersion(urlPath) {
  return pages.versions[urlPath] || '0';
}
// A small page for links from our emails: one message, and at most one decision.
function notice(res, { title, text, button, no, action, link }, status = 200) {
  const e = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  res.status(status).set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${e(title)}</title><link rel="stylesheet" href="/css/site.css?v=${assetVersion('/css/site.css')}"></head><body><main class="account-auth solo notice"><div class="auth-panel"><img src="/img/logo.png" alt="RnB Dancehall Lovers" width="84" height="84"><h1 class="auth-h">${e(title)}</h1><p>${e(text)}</p>${button ? `<form method="post" action="${e(action)}"><button class="btn btn-primary btn-block" type="submit">${e(button)}</button>${no ? `<button class="btn btn-ghost btn-block" type="submit" name="no" value="1">${e(no)}</button>` : ''}</form>` : ''}${link ? `<p class="auth-alt"><a class="auth-link" href="${e(link[0])}">${e(link[1])}</a></p>` : ''}</div></main></body></html>`);
}
function sendPage(res, file, status = 200) {
  const html = pages.html[file];
  if (!html) return res.status(404).type('text').send('Not found');
  if (file === 'admin.html' || file === 'vendor.html') return res.status(status).set('Cache-Control', 'no-cache').type('html').send(html);
  // Public pages: fill in the website text and hand the scripts their words.
  // The home page also gets its header video (or first photo) in the HTML,
  // so it starts loading at once instead of after the page's scripts run.
  // ?rnbedit=1 is the admin panel's Website text preview: every piece of text
  // can be tapped to edit it (public/js/edit-mode.js). It only adds markers;
  // saving still needs an admin login. &hero=0 leaves out the header video.
  const q = (res.req && res.req.query) || {};
  const edit = q.rnbedit === '1';
  const heroMedia = file !== 'index.html' || (edit && q.hero === '0') ? Promise.resolve('')
    : heroCache && heroCache.exp > Date.now() ? Promise.resolve(heroCache.html)
    : pool.query("SELECT id, mime FROM media WHERE category = 'site' AND slot = 'hero' ORDER BY created_at, id")
      .then(({ rows }) => {
        const video = rows.find((r) => r.mime.startsWith('video/'));
        if (video) {
          return `<div class="slides" aria-hidden="true" data-ssr-video="${video.id}"><video class="slide on" autoplay muted loop playsinline preload="auto" disablepictureinpicture><source src="/video/home-desktop.mp4" type="video/mp4" media="(min-width:1025px)"><source src="/media/${video.id}"></video></div>`;
        }
        return rows[0] ? `<div class="slides" aria-hidden="true"><div class="slide on" style="background-image:url('/media/${rows[0].id}.webp')"></div></div>` : '';
      }).then((html) => { heroCache = { html, exp: Date.now() + API_TTL }; return html; }).catch(() => '');
  const req = res.req;
  const seoKey = `${file}|${req.path}`;
  const seoHead = edit ? Promise.resolve(null)
    : seoCache.has(seoKey) && seoCache.get(seoKey).exp > Date.now() ? Promise.resolve(seoCache.get(seoKey).head)
    : savedContent().then((saved) => seo.head(file, req, saved)).then((head) => {
      if (seoCache.size > 300) seoCache.clear();
      seoCache.set(seoKey, { head, exp: Date.now() + API_TTL });
      return head;
    }).catch((err) => { console.warn('[seo]', err.message); return null; });
  Promise.all([savedContent().catch(() => ({})), heroMedia, seoHead, getSettings().catch(() => null)]).then(([saved, hero, head, now]) => {
    const settings = now ? `<script id="rnb-settings" type="application/json">${JSON.stringify(now).replace(/</g, '\\u003c')}</script>\n` : '';
    const json = JSON.stringify(content.clientText(saved)).replace(/</g, '\\u003c');
    let out = content.fillPage(html, saved, { edit })
      .replace('<section class="hero"><!--HERO_MEDIA-->', hero ? `<section class="hero has-slides">${hero}` : '<section class="hero">')
      .replace('<script src="/js/common.js', `${settings}<script id="rnb-text" type="application/json">${json}</script>\n<script src="/js/common.js`);
    if (now && now.hero_text) out = out.replace(/(<p id="heroText">)[^<]*/, (m, a) => a + seo.esc(now.hero_text));
    if (head) {
      const e = seo.esc;
      let extra = head.tags.join('\n');
      if (head.title) {
        out = out.replace(/<title>[^<]*<\/title>/, `<title>${e(head.title)}</title>`);
        extra += `\n<meta property="og:title" content="${e(head.title)}">`;
      }
      if (head.description) {
        out = out.replace(/<meta name="description"[^>]*>\n?/, '');
        extra += `\n<meta name="description" content="${e(head.description)}">\n<meta property="og:description" content="${e(head.description)}">`;
      }
      if (head.image) extra += `\n<meta property="og:image" content="${e(head.image)}">\n<meta name="twitter:card" content="summary_large_image">`;
      out = out.replace('</head>', `${extra}\n</head>`);
      // Event lists and event details as plain HTML (scripts redraw them).
      for (const [id, html] of Object.entries(head.lists || {})) {
        if (html) out = out.replace(new RegExp(`(<div[^>]*id="${id}"[^>]*>)[\\s\\S]*?(</div>)`), `$1${html}$2`);
      }
    }
    if (edit) {
      out = out.replace('</body>', `<script src="/js/edit-mode.js?v=${assetVersion('/js/edit-mode.js')}"></script>\n</body>`)
        .replace('<head>', '<head>\n<meta name="robots" content="noindex">\n<meta name="rnb-edit" content="1">');
    }
    res.status(status).set('Cache-Control', 'no-cache').type('html').send(out);
  });
}

const PAGES = {
  '/': 'index.html', '/index.html': 'index.html',
  '/admin': 'admin.html', '/vendor': 'vendor.html', '/events': 'events.html', '/gallery': 'gallery.html', '/shop': 'shop.html', '/account': 'account.html',
  // Explore and Reels are the gallery's other views as their own pages; the
  // rail menu on the gallery links to them.
  '/explore': 'gallery.html', '/reels': 'gallery.html', '/settings': 'account.html',
  '/terms': 'terms.html', '/privacy': 'privacy.html', '/returns': 'returns.html',
  '/events.html': 'events.html', '/gallery.html': 'gallery.html', '/admin.html': 'admin.html', '/event.html': 'event.html',
  '/ticket.html': 'ticket.html', '/tickets': 'tickets.html', '/tickets.html': 'tickets.html',
};
for (const [route, file] of Object.entries(PAGES)) app.get(route, (req, res) => sendPage(res, file));
app.get('/events/:id', (req, res) => sendPage(res, 'event.html'));
// A member's public profile, Instagram-style (/u/123).
app.get('/u/:id', (req, res) => sendPage(res, 'member.html'));
// Scanning a ticket's QR opens /ticket/CODE, a status page for that code.
app.get('/ticket/:code', (req, res) => sendPage(res, 'ticket.html'));
// Pages are only sent through sendPage (which fills in their text).
app.use((req, res, next) => (/\.html$/i.test(req.path) ? next(httpError(404, 'Not found.')) : next()));

app.use((req, res, next) => next(httpError(404, 'Not found.')));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  let status = err.status || 500;
  let message = err.message;
  if (err instanceof multer.MulterError) {
    status = 400;
    message = err.code === 'LIMIT_FILE_SIZE'
      ? (/^\/api\/admin\/(slots|photos\/\d+\/replace)/.test(req.path) ? `Each file must be under 15 MB (videos: ${VIDEO_MAX_MB} MB).` : 'Each photo must be under 15 MB.')
      : 'Upload failed: too many files.';
  }
  if (status >= 500) {
    console.error(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}`, err);
    message = 'Something went wrong on our side. Please try again.';
    // Show real server failures in Admin → Operations (grouped by message+path).
    ops.reportInBackground({
      source: 'api', level: 'error', message: String((err && err.message) || err),
      page: `${req.method} ${req.path}`, detail: (err && err.stack) || '',
      ua: req.get('user-agent') || '', country: req.get('cf-ipcountry') || '',
    });
  }
  if (req.path.startsWith('/api/') || req.path.startsWith('/media/')) {
    if (err.code === 'duplicate_event') return res.status(status).json({ error: message, code: err.code, duplicate: err.duplicate });
    return res.status(status).json(['must_change', 'must_2fa', 'need_2fa', 'not_team'].includes(err.code) ? { error: message, code: err.code } : { error: message });
  }
  sendPage(res, '404.html', status);
});

jobs.configure({ assertRoom: assertRoomFor, changed: clearPublicCache });
megaticket.configure({ assertRoom: assertRoomFor, changed: clearPublicCache });

module.exports = { app, clearPublicCache };
