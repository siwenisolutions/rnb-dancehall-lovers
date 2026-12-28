'use strict';
// Security helpers for the website (see SECURITY.md):
// - response headers (Content Security Policy and friends)
// - rate limits (Cloudflare's rate limiter, with an in-memory fallback)
// - cleaning of hidden characters from text people type
// - cross-site request checks
// - encryption of secrets kept in the database (the Paynow key)
// - removing hidden photo details (GPS location) from JPEG and PNG files
// - security event logs (Cloudflare Workers Logs; never passwords or keys)
const crypto = require('crypto');

const IS_PROD = process.env.NODE_ENV === 'production';

// ---------- headers ----------

// Scripts only from this website, Cloudflare Turnstile and Cloudflare Web
// Analytics: no inline scripts.
// Styles allow inline style attributes (used across the pages) and Google
// Fonts. Photos and videos come from this site; the admin panel previews
// chosen files as blob: addresses and imported posters as data: addresses.
// The admin panel shows the website inside a same-site frame (Website text),
// so framing is allowed for this site only.
const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';
// Cloudflare Web Analytics (turned on for the zone) adds its beacon script to
// every page and sends visit timings to cloudflareinsights.com.
const ANALYTICS_SCRIPT = 'https://static.cloudflareinsights.com';
const ANALYTICS_CONNECT = 'https://cloudflareinsights.com';
const CSP = [
  "default-src 'self'",
  // Outside scripts: only Cloudflare Turnstile (the bot check on forms) and
  // Cloudflare Web Analytics.
  `script-src 'self' ${TURNSTILE_ORIGIN} ${ANALYTICS_SCRIPT}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  // OpenFreeMap (the map's vector tiles and fonts) and the OSRM routing
  // service, both used by the event page's "show directions" map.
  `connect-src 'self' ${ANALYTICS_CONNECT} https://tiles.openfreemap.org https://router.project-osrm.org`,
  // The ticket window shows the ticket site (Megaticket and others) inside the
  // page, and that site then moves on to its payment pages (EcoCash, card
  // checks by the buyer's bank…), which can't be listed in advance.
  `frame-src 'self' ${TURNSTILE_ORIGIN} https:`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  'upgrade-insecure-requests',
  'report-uri /api/csp-report',
].join('; ');

// Camera, microphone, payment request API etc. are not used by the site.
// Location is allowed for this site itself (self): the event page's "show
// directions" map offers to route from where the visitor is, only if they agree.
const PERMISSIONS = 'camera=(), microphone=(), geolocation=(self), payment=(), usb=(), serial=(), hid=(), midi=(), browsing-topics=(), interest-cohort=()';

// HSTS for this host only (no includeSubDomains, no preload): the mail and
// cPanel addresses on the domain still run on the old host.
const HSTS = 'max-age=31536000';

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': PERMISSIONS,
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Permitted-Cross-Domain-Policies': 'none',
};

function headers(req, res, next) {
  res.set(BASE_HEADERS);
  res.set('Content-Security-Policy', CSP);
  if (process.env.STAGING) res.set('X-Robots-Tag', 'noindex'); // the test copy stays out of Google
  // The CRM scans ticket codes at the door with the phone's camera.
  if (/^\/admin(\/|$)/.test(req.path)) res.set('Permissions-Policy', PERMISSIONS.replace('camera=()', 'camera=(self)'));
  // Pages and API answers are for this site only.
  res.set('Cross-Origin-Resource-Policy', 'same-origin');
  // Strict-Transport-Security is added in worker.js, which sees whether the
  // request came over HTTPS.
  next();
}

// ---------- rate limits ----------
// Cloudflare's rate limiter (wrangler.jsonc "ratelimits") counts across all
// copies of the Worker in a Cloudflare location. Without it (local testing),
// each copy counts on its own in memory.
const RULES = {
  login: { binding: 'RL_LOGIN', max: 10, ms: 60000 },
  // Customer sign-up and log-in. Many phones share one address on mobile
  // networks, so this starts higher than the admin log-in; the per-account
  // lockout in buyers.js is what actually stops password guessing.
  account: { binding: 'RL_ACCOUNT', max: 60, ms: 60000 },
  orders: { binding: 'RL_ORDERS', max: 5, ms: 60000 },
  lookup: { binding: 'RL_LOOKUP', max: 60, ms: 60000 },
  forms: { binding: 'RL_FORMS', max: 30, ms: 60000 },
  beacon: { binding: 'RL_BEACON', max: 120, ms: 60000 },
};
const memory = new Map(); // `${rule}|${key}` -> [times]

function memoryLimited(id, max, ms) {
  const now = Date.now();
  const list = (memory.get(id) || []).filter((t) => now - t < ms);
  list.push(now);
  memory.set(id, list);
  if (memory.size > 10000) memory.clear();
  return list.length > max;
}

// Resolves true when this request goes over the limit.
async function limited(rule, key) {
  const r = RULES[rule];
  if (!r) throw new Error(`unknown rate limit ${rule}`);
  const env = globalThis.__env || {};
  const binding = env[r.binding];
  if (binding && typeof binding.limit === 'function') {
    try {
      const { success } = await binding.limit({ key: `${rule}:${key}` });
      return !success;
    } catch (err) {
      console.warn(`[security] rate limiter ${r.binding} failed:`, err.message);
    }
  }
  return memoryLimited(`${rule}|${key}`, r.max, r.ms);
}

// ---------- text ----------
// Control characters, right-to-left overrides and invisible characters are
// used to disguise names and links ("evil‮gnp.exe") and to slip past
// filters. They are removed from everything people type. New lines and
// tabs stay; the zero-width joiner stays (it holds emoji like 👨‍👩‍👧 together).
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]/g;
function stripHidden(value) {
  return String(value).replace(HIDDEN, '');
}

// ---------- cross-site checks ----------
// True when a browser says the request comes from another website. Servers
// (Paynow's status updates) send neither header and are not affected.
function crossSite(req) {
  const site = req.get('sec-fetch-site');
  if (site) return site !== 'same-origin' && site !== 'none';
  const origin = req.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.get('host');
  } catch {
    return true;
  }
}

// ---------- security logs ----------
// One JSON line per event in Cloudflare Workers Logs (Worker → Observability).
// Never pass passwords, keys, cookies or card details here.
function log(event, details = {}) {
  console.log(JSON.stringify({ security: event, at: new Date().toISOString(), ...details }));
}

// ---------- Cloudflare Turnstile (bot check on forms) ----------
// The page gets a token from Turnstile (public/js/turnstile.js) and sends it
// with the form as "turnstile"; the server confirms it with Cloudflare.
// Checking starts once both TURNSTILE_SITE_KEY (a variable) and
// TURNSTILE_SECRET_KEY (a Worker secret) are set; until then forms work as
// before. When Cloudflare can't be reached, `failOpen` forms (orders and
// sign-ups) go through and are logged; the admin login is refused.
const TURNSTILE_VERIFY = `${TURNSTILE_ORIGIN}/turnstile/v0/siteverify`;

function turnstileOn() {
  return !!(process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY);
}

async function turnstile(req, action, { ip = '', failOpen = false } = {}) {
  if (!turnstileOn()) return true;
  const body = req.body || {};
  const token = typeof body.turnstile === 'string' ? body.turnstile.slice(0, 2048) : '';
  if (!token) {
    log('turnstile_missing', { action, ip });
    return false;
  }
  let out;
  try {
    const r = await fetch(TURNSTILE_VERIFY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: process.env.TURNSTILE_SECRET_KEY, response: token, remoteip: ip || undefined }),
      signal: AbortSignal.timeout(5000),
    });
    out = await r.json();
  } catch (err) {
    log('turnstile_unreachable', { action, ip, allowed: failOpen, error: String(err && err.message || err).slice(0, 120) });
    return failOpen;
  }
  if (!out || out.success !== true) {
    log('turnstile_failed', { action, ip, codes: (out && out['error-codes']) || [] });
    return false;
  }
  // A token made for another form, or on another website, doesn't count.
  const host = String(req.hostname || '').toLowerCase();
  if ((out.action && out.action !== action) || (out.hostname && host && out.hostname.toLowerCase() !== host)) {
    log('turnstile_mismatch', { action, ip, got: out.action || '', host: out.hostname || '' });
    return false;
  }
  return true;
}

const TURNSTILE_MESSAGE = 'The security check didn’t finish. Please wait a moment and try again, or refresh the page.';

// ---------- secrets kept in the database ----------
// AES-256-GCM with a key derived from SESSION_SECRET, so a copy of the
// database alone doesn't reveal the Paynow integration key.
const ENC_PREFIX = 'enc:v1:';
const subtle = () => globalThis.crypto && globalThis.crypto.subtle;

async function aesKey() {
  const secret = process.env.SESSION_SECRET || '';
  if (secret.length < 32 || !subtle()) return null;
  const raw = crypto.createHmac('sha256', secret).update('rnb-settings-encryption-v1').digest();
  return subtle().importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptSecret(plain) {
  const key = await aesKey();
  if (!key) throw Object.assign(new Error('The website is missing SESSION_SECRET, so it can’t store payment keys safely.'), { status: 503 });
  const iv = crypto.randomBytes(12);
  const ct = Buffer.from(await subtle().encrypt({ name: 'AES-GCM', iv }, key, Buffer.from(String(plain), 'utf8')));
  return `${ENC_PREFIX}${iv.toString('base64url')}:${ct.toString('base64url')}`;
}

// Returns the plain value, '' when it can't be read (wrong or changed
// SESSION_SECRET), or the value itself if it was saved before encryption.
async function decryptSecret(stored) {
  const v = String(stored || '');
  if (!v.startsWith(ENC_PREFIX)) return v;
  const [ivB64, ctB64] = v.slice(ENC_PREFIX.length).split(':');
  try {
    const key = await aesKey();
    if (!key) return '';
    const out = await subtle().decrypt({ name: 'AES-GCM', iv: Buffer.from(ivB64, 'base64url') }, key, Buffer.from(ctB64 || '', 'base64url'));
    return Buffer.from(out).toString('utf8');
  } catch {
    log('secret_unreadable', { hint: 'SESSION_SECRET changed? Enter the Paynow key again in Admin → Shop.' });
    return '';
  }
}

// ---------- photo details ----------
// Phone photos carry hidden details (EXIF), often the GPS location where
// they were taken. Photos shrunk in the admin's browser or by Cloudflare
// Images lose them; this removes them from files kept as uploaded.
// Which way up the photo is (EXIF orientation 1–8), read from an APP1 segment.
function exifOrientation(b, start, end) {
  try {
    if (b.toString('ascii', start, start + 4) !== 'Exif') return 0;
    const t = start + 6;
    const le = b.toString('ascii', t, t + 2) === 'II';
    const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
    const u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
    const ifd = t + u32(t + 4);
    if (ifd + 2 > end) return 0;
    const n = u16(ifd);
    for (let k = 0; k < n; k += 1) {
      const e = ifd + 2 + k * 12;
      if (e + 12 > end) return 0;
      if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 0; }
    }
  } catch { /* unreadable: treat as no orientation */ }
  return 0;
}
// A tiny EXIF block holding only the orientation, so a sideways phone photo
// still shows the right way up once everything else is taken out.
function orientationOnly(o) {
  const seg = Buffer.alloc(36);
  seg.writeUInt16BE(0xffe1, 0);
  seg.writeUInt16BE(34, 2);
  seg.write('Exif\0\0', 4, 'binary');
  Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0]).copy(seg, 10);
  return seg;
}

function stripJpegMetadata(b) {
  if (!b || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return b;
  const parts = [b.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return b; // not a marker where one should be: leave the file alone
    const marker = b[i + 1];
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0xff) { parts.push(b.subarray(i, i + 2)); i += 2; continue; }
    if (marker === 0xda) { parts.push(b.subarray(i)); return Buffer.concat(parts); } // image data follows: keep the rest
    const len = b.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > b.length) return b;
    // APP1 (EXIF, XMP), APP12, APP13 (IPTC) and comments go; APP0 (JFIF),
    // APP2 (colour profile) and APP14 (Adobe colour) stay.
    const drop = marker === 0xe1 || marker === 0xec || marker === 0xed || marker === 0xfe;
    if (!drop) parts.push(b.subarray(i, i + 2 + len));
    else if (marker === 0xe1) {
      const o = exifOrientation(b, i + 4, i + 2 + len);
      if (o > 1) parts.push(orientationOnly(o));
    }
    i += 2 + len;
  }
  return b;
}

const PNG_DROP = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME']);
function stripPngMetadata(b) {
  if (!b || b.length < 8 || b[0] !== 0x89 || b.toString('ascii', 1, 4) !== 'PNG') return b;
  const parts = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const len = b.readUInt32BE(i);
    const type = b.toString('ascii', i + 4, i + 8);
    const end = i + 12 + len;
    if (end > b.length) return b;
    if (!PNG_DROP.has(type)) parts.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') return Buffer.concat(parts);
  }
  return b;
}

function stripMetadata(buffer) {
  try {
    return stripPngMetadata(stripJpegMetadata(buffer));
  } catch {
    return buffer;
  }
}

// ---------- security.txt ----------
function securityTxt(siteUrl, contactEmail) {
  const expires = new Date(Date.now() + 365 * 86400 * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
  return [
    `Contact: mailto:${contactEmail}`,
    `Expires: ${expires}`,
    'Preferred-Languages: en',
    `Canonical: ${siteUrl}/.well-known/security.txt`,
    `Policy: ${siteUrl}/privacy`,
    '',
  ].join('\n');
}

// Paths that only scanners and bots ask for (there is no WordPress, PHP or
// .env file here). They get a plain 404 and a log line.
const PROBE = /^\/(?:\.env|\.git|\.svn|\.hg|\.DS_Store|\.aws|\.ssh|wp-(?:admin|login|content|includes|config)|xmlrpc\.php|phpmyadmin|pma|cgi-bin|vendor\/phpunit|server-status|actuator|config\.(?:json|php|yml)|backup|.*\.(?:php|asp|aspx|jsp|bak|sql|sqlite)$)/i;

module.exports = {
  CSP, HSTS, BASE_HEADERS, PERMISSIONS, headers, limited, RULES, stripHidden, crossSite, log,
  turnstile, turnstileOn, TURNSTILE_MESSAGE,
  encryptSecret, decryptSecret, stripJpegMetadata, stripPngMetadata, stripMetadata, securityTxt, PROBE,
  _memory: memory,
};
