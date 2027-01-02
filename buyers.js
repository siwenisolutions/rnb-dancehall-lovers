'use strict';
// Website accounts for ticket buyers and shop customers.
//
// Buying a ticket or ordering merch used to mean typing the same name, phone
// and address every time. With an account those details are saved once and
// come back on every device: the account page shows them, checkout fills them
// in, and the buyer's orders are listed in one place. The login is email and
// password, hashed with scrypt (auth.js), and the cookie is signed with
// SESSION_SECRET just like the admin one.

const { readSigned, mediaKey } = require('./shared');
const crypto = require('crypto');
const express = require('express');
const auth = require('./auth');
const { cleanLinks } = require('./sociallinks');
const security = require('./security');
const audit = require('./audit');
const mail = require('./mail');
const twofactor = require('./twofactor');
const analytics = require('./analytics');
const ops = require('./ops');
const { later } = require('./db');
const { CONSENT_TEXT } = require('./contacts');
const { likeOfficial } = require('./people');

const SESSION_SECRET = process.env.SESSION_SECRET || '';
const IS_PROD = process.env.NODE_ENV === 'production';
const COOKIE = 'rnb_buyer_id';
const DAYS = 120;
const FIELDS = 'id, email, name, phone, city, address, handle, category, bio, link, links, photo, is_public, session_version, password_changed_at, last_login_at, created_at, totp_enabled, recovery_codes, known_devices, email_ok_at, guardian_name, guardian_email, guardian_ok_at';

// The same wording the "Get event updates" prompt uses.
const NEWS_TEXT = CONSENT_TEXT;

// ---------- extra sign-in methods ----------
// Email + password is always on. Google, Apple and phone sign-in switch on
// when their settings are added in the Cloudflare dashboard (Worker →
// Settings → Variables and Secrets); until then their buttons are hidden and
// their routes answer 404, so the page keeps working exactly as before.
function cfg(name) { return String(process.env[name] || '').trim(); }
const googleOn = () => !!(cfg('GOOGLE_CLIENT_ID') && cfg('GOOGLE_CLIENT_SECRET'));
const appleOn = () => !!(cfg('APPLE_CLIENT_ID') && cfg('APPLE_TEAM_ID') && cfg('APPLE_KEY_ID') && cfg('APPLE_PRIVATE_KEY'));
function smsConfig() {
  const provider = cfg('SMS_PROVIDER').toLowerCase();
  if (provider === 'twilio' && cfg('TWILIO_ACCOUNT_SID') && cfg('TWILIO_AUTH_TOKEN') && (cfg('TWILIO_FROM') || cfg('TWILIO_MESSAGING_SERVICE_SID'))) {
    return { provider, sid: cfg('TWILIO_ACCOUNT_SID'), token: cfg('TWILIO_AUTH_TOKEN'), from: cfg('TWILIO_FROM'), service: cfg('TWILIO_MESSAGING_SERVICE_SID') };
  }
  if (provider === 'africastalking' && cfg('AT_USERNAME') && cfg('AT_API_KEY')) {
    return { provider, username: cfg('AT_USERNAME'), key: cfg('AT_API_KEY'), from: cfg('AT_SENDER_ID') };
  }
  return null;
}
const phoneOn = () => !!smsConfig();
// The site's public address, for OAuth redirect URIs. Must match exactly what
// is registered with Google / Apple.
function siteBase() {
  const host = cfg('CANONICAL_HOST') || 'rnbdancehalllovers.co.zw';
  return (cfg('SITE_URL') || `https://${host}`).replace(/\/+$/, '');
}

// Phone numbers are stored the same way contacts.js stores them, so an account
// shows up as one person in the admin Contacts list (never two rows).
function normalisePhone(v) {
  let p = String(v || '').replace(/[\s()-]/g, '');
  if (!p) return '';
  if (/^\+?263/.test(p)) p = '0' + p.replace(/^\+?263/, '');
  return p.slice(0, 30);
}

// A signed, self-contained OAuth handshake value: proves the callback belongs
// to a sign-in we started, and carries where to send the buyer afterwards.
// Nothing is stored server-side, so it works across Worker instances.
function signState(obj) {
  const payload = Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${payload}.${sign('state.' + payload)}`;
}
function readState(value) {
  if (typeof value !== 'string') return null;
  const i = value.lastIndexOf('.');
  if (i < 0) return null;
  const payload = value.slice(0, i);
  const expected = Buffer.from(sign('state.' + payload));
  const given = Buffer.from(value.slice(i + 1));
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const obj = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return Number(obj.exp) > Date.now() ? obj : null;
  } catch {
    return null;
  }
}
// Where a sign-in sends the buyer afterwards: a path on this site only (never
// a full address), so a link can't be used to bounce people to another site.
function safeNext(value) {
  const v = String(value || '');
  return /^\/(?!\/)[\w\-./?=&%]*$/.test(v) ? v.slice(0, 300) : '/account';
}
// Twilio wants E.164 (+263…) while accounts store the local 0… form.
function e164(phone) {
  const p = normalisePhone(phone);
  if (/^0\d{9}$/.test(p)) return '+263' + p.slice(1);
  return /^\+\d{8,15}$/.test(p) ? p : '';
}

function sign(payload) {
  return crypto.createHmac('sha256', SESSION_SECRET).update('buyer.' + payload).digest('base64url');
}
function makeToken(buyer) {
  const payload = `b1.${buyer.id}.${buyer.session_version}.${Date.now() + DAYS * 86400000}`;
  return `${payload}.${sign(payload)}`;
}
// Returns { id, version } for a well-formed, unexpired, correctly signed token.
function readToken(token) {
  return SESSION_SECRET.length < 32 ? null : readSigned(token, 'b1', sign);
}
function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) { try { return decodeURIComponent(rest.join('=')); } catch { return undefined; } }
  }
  return undefined;
}
function setCookie(res, token, maxAge) {
  const parts = [`${COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (IS_PROD) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}
function accountView(b) {
  return {
    id: b.id, email: b.email, name: b.name, phone: b.phone, city: b.city, address: b.address,
    handle: b.handle || '', category: b.category || '', bio: b.bio || '',
    link: b.link || '', photo: b.photo || '', is_public: b.is_public !== false, created_at: b.created_at,
    email_ok: !b.email || !!b.email_ok_at || !mail.on(), two_step: twofactor.status(b),
  };
}

module.exports = function buyers(app, d) {
  const { pool, httpError, wrap, cleanText, clientIp, notice } = d;

  async function currentBuyer(req) {
    const sess = readToken(readCookie(req, COOKIE));
    if (!sess) return null;
    const { rows } = await pool.query(`SELECT ${FIELDS} FROM buyers WHERE id = $1`, [sess.id]);
    const b = rows[0];
    return b && b.session_version === sess.version ? b : null;
  }
  // The app sends the same signed token as "Authorization: Bearer ..." instead
  // of the website cookie, so one account works on both.
  async function currentAppBuyer(req) {
    const sess = readToken(readBearer(req));
    if (!sess) return null;
    const { rows } = await pool.query(`SELECT ${FIELDS} FROM buyers WHERE id = $1`, [sess.id]);
    const b = rows[0];
    return b && b.session_version === sess.version ? b : null;
  }
  // True when this browser gave its details before: either through the legacy
  // "known" cookie (contacts.js) or by being logged in.
  function knownBrowser(req) {
    return /(?:^|;\s*)rnb_buyer=1(?:;|$)/.test(req.headers.cookie || '');
  }

  // One row per app event for Admin → App (the dev feed: sign-ups, log-ins,
  // rate limits, failures). Fire-and-forget; a lost row never breaks a request.
  function appEvent(kind, detail = '') {
    pool.query('INSERT INTO app_events (kind, detail) VALUES ($1, $2)', [kind, String(detail).slice(0, 200)])
      .catch(() => {});
  }

  // ---------- sign in / out ----------
  const body = express.json({ limit: '10kb' });
  // Apple posts its sign-in answer as a form, not as JSON.
  const form = express.urlencoded({ extended: false, limit: '10kb' });
  const failed = new Map(); // ip -> { count, reset }
  function tooMany(ip) {
    const e = failed.get(ip);
    return !!e && e.reset > Date.now() && e.count >= 12;
  }
  function recordFailure(ip) {
    const now = Date.now();
    const e = failed.get(ip);
    if (!e || e.reset < now) failed.set(ip, { count: 1, reset: now + 15 * 60 * 1000 });
    else e.count += 1;
    if (failed.size > 5000) failed.clear(); // keep memory bounded under load
  }
  async function guard(req, action) {
    const ip = clientIp(req);
    if (security.crossSite(req)) throw httpError(403, 'Request blocked.');
    if (tooMany(ip) || await security.limited('account', ip)) {
      security.log('buyer_login_rate_limited', { ip });
      throw httpError(429, 'Too many attempts. Please try again in a few minutes.');
    }
    if (!await security.turnstile(req, action, { ip, failOpen: true })) throw httpError(403, security.TURNSTILE_MESSAGE);
    return ip;
  }

  // Keep the admin Contacts list in step with accounts: a sign-up (and later a
  // saved detail change) updates the same row a ticket buyer or shop order
  // would have made, matched on phone or email. Consent is only recorded when
  // the person ticked the box, exactly like the other forms.
  async function logContact({ name, phone, email, consent }) {
    const p = normalisePhone(phone);
    const e = String(email || '').trim().toLowerCase();
    if (!p && !e) return;
    try {
      const found = await pool.query(
        `SELECT id FROM contacts WHERE (phone <> '' AND phone = $1) OR (email <> '' AND email = $2) LIMIT 1`, [p, e]);
      if (found.rowCount) {
        await pool.query(
          `UPDATE contacts SET name = CASE WHEN $2 <> '' THEN $2 ELSE name END,
             phone = COALESCE(NULLIF($3, ''), phone), email = COALESCE(NULLIF($4, ''), email),
             source = CASE WHEN source = 'signup' THEN 'account' ELSE source END,
             consent = consent OR $5,
             consent_text = CASE WHEN $5 THEN $6 ELSE consent_text END,
             consent_at = CASE WHEN $5 THEN now() ELSE consent_at END,
             seen = CASE WHEN $5 THEN false ELSE seen END
           WHERE id = $1`, [found.rows[0].id, name, p, e, consent === true, NEWS_TEXT]);
      } else {
        await pool.query(
          `INSERT INTO contacts (name, phone, email, source, interests, consent, consent_text, consent_at)
           VALUES ($1, $2, $3, 'account', ARRAY[]::text[], $4, CASE WHEN $4 THEN $5 ELSE '' END, CASE WHEN $4 THEN now() END)`,
          [name, p, e, consent === true, NEWS_TEXT]);
      }
    } catch (err) {
      // The account is what the buyer asked for; Contacts is a bonus.
      security.log('account_contact_failed', { message: String(err && err.message).slice(0, 120) });
    }
  }

  // The website and the app share one sign-up check and one password check.
  function signupDetails(b) {
    const email = auth.normaliseEmail(b.email);
    if (!auth.validEmail(email)) throw httpError(400, 'Please enter a valid email address.');
    const password = String(b.password || '').slice(0, 1000);
    const problem = auth.passwordProblem(password, email);
    if (problem) throw httpError(400, problem);
    return { email, password, name: cleanText(b.name, 120, 'Your name'), phone: cleanText(b.phone, 30, 'Phone'), guardian: guardianOf(b, email) };
  }
  // Under 16 a parent or guardian has to agree first (Cyber and Data Protection Act). They get an
  // email with a page to read and decide on; until they say yes the account cannot be used.
  function guardianOf(b, email) {
    if (b.under16 !== true) return { name: '', email: '' };
    if (!mail.on()) throw httpError(400, 'If you are under 16, please ask your parent or guardian to make the account.');
    const g = { name: cleanText(b.guardian_name, 100, 'Your parent’s name'), email: auth.normaliseEmail(b.guardian_email) };
    if (!g.name || !auth.validEmail(g.email)) throw httpError(400, 'Please add the name and email of your parent or guardian.');
    if (g.email === email) throw httpError(400, 'Your parent’s email must be different from yours.');
    return g;
  }
  const waitsForParent = (b) => !!b.guardian_email && !b.guardian_ok_at;
  const PARENT_WAIT = 'We are waiting for your parent or guardian to say yes. Ask them to open our email.';
  // Links in our emails: which account, until when, and signed together with the address it was sent to.
  const mailToken = (kind, b, address, days) => { const p = `${kind}.${b.id}.0.${Date.now() + days * 86400000}`; return `${p}.${sign(`${kind}.${address}.${p}`)}`; };
  async function fromMail(kind, token, addressOf) {
    const id = Number(String(token || '').split('.')[1]);
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) return null;
    const { rows } = await pool.query(`SELECT ${FIELDS} FROM buyers WHERE id = $1`, [id]);
    return rows[0] && readSigned(String(token), kind, (p) => sign(`${kind}.${addressOf(rows[0])}.${p}`)) ? rows[0] : null;
  }
  const report = (what) => (err) => ops.reportInBackground({ source: 'api', message: `${what} failed: ${err.message}`, page: 'email' });
  // The emails a new account needs. `Confirm` never blocks anyone: it only shows a reminder until done.
  function welcome(b) {
    if (!mail.on() || !b.email) return;
    const site = siteBase();
    if (waitsForParent(b)) {
      later(mail.sendGuardian({ to: b.guardian_email, guardian: b.guardian_name, child: b.name || 'Your child', site, link: `${site}/parent?t=${mailToken('g1', b, b.guardian_email, 30)}` }).catch(report('Parent email')));
    } else later(sendConfirm(b).catch(report('Confirm email')));
  }
  async function sendConfirm(b) {
    const r = await pool.query("UPDATE buyers SET confirm_sent_at = now() WHERE id = $1 AND email_ok_at IS NULL AND (confirm_sent_at IS NULL OR confirm_sent_at < now() - interval '2 minutes')", [b.id]);
    if (r.rowCount) await mail.sendConfirm({ to: b.email, site: siteBase(), link: `${siteBase()}/confirm-email?t=${mailToken('e1', b, b.email, 7)}` });
    return !!r.rowCount;
  }
  async function checkLogin(email, typed, ip, log) {
    const { rows } = await pool.query('SELECT * FROM buyers WHERE email = $1', [email]);
    const buyer = rows[0];
    if (buyer && buyer.locked_until && new Date(buyer.locked_until) > new Date()) {
      log.locked(buyer);
      throw httpError(429, 'Too many wrong passwords. Please try again in a few minutes.');
    }
    // An unknown email takes the same time as a wrong password.
    const ok = await auth.verifyPassword(String(typed || '').slice(0, 1000), buyer && buyer.password_hash);
    if (buyer && ok) return buyer;
    recordFailure(ip);
    if (buyer) await auth.countWrong(pool, 'buyers', buyer.id);
    log.failed(buyer);
    throw httpError(401, log.wrong || 'Wrong email or password.');
  }

  // After the right password: a parent's yes when one is needed, then the second step when it is on.
  async function finishCheck(buyer, b, ip, log) {
    if (waitsForParent(buyer)) throw httpError(403, PARENT_WAIT);
    await twofactor.gate('buyers', buyer, b, async () => {
      recordFailure(ip);
      await auth.countWrong(pool, 'buyers', buyer.id);
      log.failed(buyer);
    });
  }

  app.post('/api/buyer/register', body, wrap(async (req, res) => {
    const ip = await guard(req, 'buyer_register');
    const b = req.body || {};
    if (typeof b.website === 'string' && b.website !== '') return res.json({ ok: true }); // honeypot
    const { email, password, name, phone, guardian } = signupDetails(b);
    // The handle of the member whose invite link brought them here (optional).
    const ref = String(b.ref || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40);
    const taken = await pool.query('SELECT 1 FROM buyers WHERE email = $1', [email]);
    if (taken.rowCount) throw httpError(400, 'An account already uses that email. Please log in instead.');
    let buyer;
    try {
      const ins = await pool.query(
        `INSERT INTO buyers (email, name, phone, password_hash, last_login_at, channel, referred_by, guardian_name, guardian_email, is_public, consent_at) VALUES ($1, $2, $3, $4, now(), 'web', $5, $6, $7, $7 = '', now())
         RETURNING ${FIELDS}`, [email, name, phone, await auth.hashPassword(password), ref, guardian.name, guardian.email]);
      buyer = ins.rows[0];
    } catch (err) {
      if (/duplicate key/i.test(err.message)) throw httpError(400, 'An account already uses that email. Please log in instead.');
      throw err;
    }
    welcome(buyer);
    analytics.signedUp(buyer, 'website');
    if (waitsForParent(buyer)) return res.status(202).json({ waiting: true, message: PARENT_WAIT });
    twofactor.noteLogin('buyers', buyer, req, siteBase());
    setCookie(res, makeToken(buyer), DAYS * 86400);
    await logContact({ name, phone, email, consent: b.news === true });
    if (ref) appEvent('referred', 'New account invited by ' + ref);
    security.log('buyer_register', { ip, buyer: buyer.id, news: b.news === true });
    audit.log('web', 'register', email, name || 'New account');
    res.status(201).json({ ok: true, account: accountView(buyer) });
  }));

  app.post('/api/buyer/login', body, wrap(async (req, res) => {
    const ip = await guard(req, 'buyer_login');
    const b = req.body || {};
    if (typeof b.website === 'string' && b.website !== '') return res.json({ ok: true });
    const email = auth.normaliseEmail(b.email);
    const who = {
      locked: (who) => security.log('buyer_login_locked', { ip, buyer: who.id }),
      failed: (who) => { security.log('buyer_login_failed', { ip, known: !!who }); audit.log('web', 'login_failed', email || 'unknown', 'Website sign-in'); }};
    const buyer = await checkLogin(email, b.password, ip, who);
    await finishCheck(buyer, b, ip, who);
    twofactor.noteLogin('buyers', buyer, req, siteBase());
    failed.delete(ip);
    await pool.query('UPDATE buyers SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [buyer.id]);
    setCookie(res, makeToken(buyer), DAYS * 86400);
    security.log('buyer_login_ok', { ip, buyer: buyer.id });
    audit.log('web', 'login', buyer.email || email, 'Website sign-in');
    res.json({ ok: true, account: accountView(buyer) });
  }));

  // ---------- forgot password ----------
  // The emailed link carries a signed value good for one hour. It names the account's
  // session_version, which goes up when the password changes, so a link works once.
  const signReset = (payload) => sign('reset.' + payload);
  app.post('/api/buyer/forgot', body, wrap(async (req, res) => {
    if (!mail.on()) throw httpError(404, 'Not found');
    const ip = await guard(req, 'buyer_login');
    const email = auth.normaliseEmail((req.body || {}).email);
    if (!auth.validEmail(email)) throw httpError(400, 'Please enter a valid email address.');
    // At most one email every 5 minutes per account. The answer never says whether the account exists.
    later(pool.query(
      `UPDATE buyers SET reset_sent_at = now() WHERE email = $1 AND (reset_sent_at IS NULL OR reset_sent_at < now() - interval '5 minutes')
       RETURNING id, session_version`, [email]).then(({ rows }) => {
      if (!rows[0]) return null;
      const payload = `r1.${rows[0].id}.${rows[0].session_version}.${Date.now() + 3600000}`;
      security.log('buyer_reset_sent', { ip, buyer: rows[0].id });
      return mail.sendReset({ to: email, site: siteBase(), link: `${siteBase()}/account#reset=${payload}.${signReset(payload)}` });
    }).catch((err) => ops.reportInBackground({ source: 'api', message: `Password email failed: ${err.message}`, page: 'POST /api/buyer/forgot' })));
    res.json({ ok: true });
  }));
  app.post('/api/buyer/reset', body, wrap(async (req, res) => {
    const ip = await guard(req, 'buyer_login');
    const b = req.body || {};
    const link = SESSION_SECRET.length < 32 ? null : readSigned(b.token, 'r1', signReset);
    const old = 'That link has expired or was already used. Please ask for a new one.';
    if (!link) { recordFailure(ip); throw httpError(400, old); }
    const { rows } = await pool.query('SELECT email FROM buyers WHERE id = $1 AND session_version = $2', [link.id, link.version]);
    if (!rows[0]) throw httpError(400, old);
    const password = String(b.password || '').slice(0, 1000);
    const problem = auth.passwordProblem(password, rows[0].email);
    if (problem) throw httpError(400, problem);
    const r = await pool.query(
      `UPDATE buyers SET password_hash = $3, session_version = session_version + 1, password_changed_at = now(), email_ok_at = COALESCE(email_ok_at, now()), failed_logins = 0, locked_until = NULL, last_login_at = now()
       WHERE id = $1 AND session_version = $2 RETURNING ${FIELDS}`, [link.id, link.version, await auth.hashPassword(password)]);
    if (!r.rows[0]) throw httpError(400, old);
    if (needsPassword(r.rows[0])) return res.json({ ok: true, login: true }); // the second step still counts
    setCookie(res, makeToken(r.rows[0]), DAYS * 86400);
    security.log('buyer_reset_done', { ip, buyer: link.id });
    audit.log('web', 'password', rows[0].email, 'New password from the emailed link');
    res.json({ ok: true, account: accountView(r.rows[0]) });
  }));

  app.post('/api/buyer/logout', (req, res) => {
    if (security.crossSite(req)) return res.status(403).json({ error: 'Request blocked.' });
    currentBuyer(req).then(function (b) {
      if (b) audit.log('web', 'logout', b.email || b.name || 'member', 'Website sign-out');
    }).catch(function () {});
    setCookie(res, '', 0);
    res.json({ ok: true });
  });

  // The one call the pages make: is this browser known, is it logged in, and
  // who is it? (Also tells the ticket step to skip asking for details again.)
  app.get('/api/buyer', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const buyer = await currentBuyer(req);
    res.json({ known: knownBrowser(req) || !!buyer, loggedIn: !!buyer, account: buyer ? accountView(buyer) : null });
  }));

  // The gallery's Explore view shows a row of real member profiles, like the
  // stories row. Every buyers row is a completed sign-up (there is no pending
  // or approval state), so this lists accounts that actually exist. Only the
  // profile fields the row needs are returned, never email, phone or address.
  // Photos are data URLs kept small by the 256px resize at upload; oversized
  // ones fall back to initials.
  app.get('/api/members', wrap(async (req, res) => {
    res.set('Cache-Control', 'public, max-age=60');
    const { rows } = await pool.query(
      `SELECT id, name, handle, category,
              CASE WHEN length(photo) <= 120000 THEN photo ELSE '' END AS photo
         FROM buyers
        WHERE is_public AND NOT official AND (name <> '' OR photo <> '')
        ORDER BY last_login_at DESC NULLS LAST, created_at DESC
        LIMIT 20`);
    res.json({ members: rows.map(publicMember) });
  }));

  // One member's public profile page (/u/:id): the profile fields, their
  // follow counts, whether the visitor is signed in and already follows them,
  // and a few other members to suggest. Only public fields are returned -
  // never email, phone or address. Members cannot post photos yet, so posts
  // is an empty list the page already knows how to show.
  function publicMember(b) {
    return {
      id: b.id, name: b.name || 'Member', handle: b.handle || '', category: b.category || '',
      bio: b.bio || '', link: b.link || '',
      photo: (b.photo && b.photo.length <= 120000) ? b.photo : '',
      created_at: b.created_at || null,
    };
  }
  app.get('/api/members/:id', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store'); // viewer state (self/following) is per-person
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) throw httpError(404, 'That profile does not exist.');
    const { rows } = await pool.query(
      `SELECT id, name, handle, category, bio, link, photo, is_public, created_at FROM buyers WHERE id = $1`, [id]);
    const b = rows[0];
    if (!b) throw httpError(404, 'That profile does not exist.');
    const viewer = await currentBuyer(req).catch(() => null);
    // A private profile is invisible to everyone but its owner.
    if (b.is_public === false && !(viewer && viewer.id === id)) {
      throw httpError(404, 'That profile does not exist.');
    }
    const [counts, following, suggested, shared] = await Promise.all([
      pool.query(
        `SELECT (SELECT count(*)::int FROM buyer_follows WHERE followee_id = $1) AS followers,
                (SELECT count(*)::int FROM buyer_follows WHERE follower_id = $1) AS following`, [id]),
      pool.query('SELECT 1 FROM buyer_follows WHERE follower_id = $1 AND followee_id = $2', [viewer ? viewer.id : -1, id]),
      pool.query(
        `SELECT id, name, handle, category,
                CASE WHEN length(photo) <= 120000 THEN photo ELSE '' END AS photo
           FROM buyers WHERE id <> $1 AND is_public AND NOT official AND (name <> '' OR photo <> '')
          ORDER BY last_login_at DESC NULLS LAST, created_at DESC LIMIT 6`, [id]),
      // What they shared in the app: the first photo of each post (appfeed.js).
      pool.query(
        `SELECT p.caption, count(*) OVER ()::int AS total,
                (SELECT m.id FROM app_post_media pm JOIN media m ON m.id = pm.media_id WHERE pm.post_id = p.id AND m.mime LIKE 'image/%' ORDER BY pm.sort LIMIT 1) AS id
           FROM app_posts p WHERE p.buyer_id = $1 AND p.hidden_at IS NULL ORDER BY p.id DESC LIMIT 60`, [id]),
    ]);
    res.json({
      member: publicMember(b),
      stats: { posts: shared.rows.length ? shared.rows[0].total : 0, followers: counts.rows[0].followers, following: counts.rows[0].following },
      viewer: { loggedIn: !!viewer, self: !!viewer && viewer.id === id, following: following.rowCount > 0 },
      suggested: suggested.rows.map(publicMember),
      posts: shared.rows.filter((p) => p.id).map((p) => ({ id: p.id, k: mediaKey(p.id), caption: p.caption })),
    });
  }));

  // Follow / unfollow a member. Signed-in buyers only; one row per pair, so
  // posting again simply removes the follow (Instagram's toggle behaviour).
  app.post('/api/members/:id/follow', wrap(async (req, res) => {
    if (security.crossSite(req)) throw httpError(403, 'Request blocked.');
    const me = await currentBuyer(req);
    if (!me) throw httpError(401, 'Please log in to follow people.');
    const id = parseInt(req.params.id, 10);
    const target = Number.isInteger(id) && id > 0
      ? await pool.query('SELECT id, is_public FROM buyers WHERE id = $1', [id]) : { rowCount: 0 };
    if (!target.rowCount || target.rows[0].is_public === false) throw httpError(404, 'That profile does not exist.');
    if (id === me.id) throw httpError(400, 'You cannot follow yourself.');
    const removed = await pool.query(
      'DELETE FROM buyer_follows WHERE follower_id = $1 AND followee_id = $2 RETURNING followee_id', [me.id, id]);
    const following = removed.rowCount === 0;
    if (following) {
      await pool.query(
        'INSERT INTO buyer_follows (follower_id, followee_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [me.id, id]);
    }
    audit.log('web', following ? 'follow' : 'unfollow', me.email || me.name || 'member', 'Member #' + id);
    const counts = await pool.query(
      'SELECT count(*)::int AS n FROM buyer_follows WHERE followee_id = $1', [id]);
    res.json({ ok: true, following, followers: counts.rows[0].n });
  }));

  async function requireBuyer(req, res, next) {
    try {
      const buyer = await currentBuyer(req);
      if (!buyer) throw httpError(401, 'Please log in.');
      req.buyer = buyer;
      next();
    } catch (err) { next(err); }
  }

  app.put('/api/buyer/account', body, requireBuyer, wrap(async (req, res) => {
    if (security.crossSite(req)) throw httpError(403, 'Request blocked.');
    const b = req.body || {};
    const name = cleanText(b.name, 120, 'Your name');
    const phone = cleanText(b.phone, 30, 'Phone');
    const city = cleanText(b.city, 100, 'City');
    const address = cleanText(b.address, 500, 'Delivery address');
    let email = req.buyer.email;
    if (b.email !== undefined) {
      email = auth.normaliseEmail(b.email);
      if (!auth.validEmail(email)) throw httpError(400, 'Please enter a valid email address.');
      if (email !== req.buyer.email) {
        const { rows } = await pool.query('SELECT password_hash FROM buyers WHERE id = $1', [req.buyer.id]);
        if (!(await auth.verifyPassword(String(b.current_password || ''), rows[0].password_hash))) {
          throw httpError(400, 'Your current password is not right.');
        }
        const taken = await pool.query('SELECT 1 FROM buyers WHERE email = $1 AND id <> $2', [email, req.buyer.id]);
        if (taken.rowCount) throw httpError(400, 'Another account already uses that email.');
      }
    }
    const r = await pool.query(
      `UPDATE buyers SET name = $2, phone = $3, city = $4, address = $5, email_ok_at = CASE WHEN email = $6 THEN email_ok_at END, confirm_sent_at = CASE WHEN email = $6 THEN confirm_sent_at END, email = $6 WHERE id = $1
       RETURNING ${FIELDS}`, [req.buyer.id, name, phone, city, address, email]);
    // Keep the stored contact in step (name and number, never the marketing
    // choice, that only changes when someone ticks the box).
    await logContact({ name, phone, email, consent: false });
    if (email !== req.buyer.email) welcome(r.rows[0]);
    audit.log('web', 'details', email || req.buyer.email, 'Delivery details updated');
    res.json({ ok: true, account: accountView(r.rows[0]) });
  }));

  app.post('/api/buyer/password', body, requireBuyer, wrap(async (req, res) => {
    if (security.crossSite(req)) throw httpError(403, 'Request blocked.');
    const b = req.body || {};
    const { rows } = await pool.query('SELECT password_hash FROM buyers WHERE id = $1', [req.buyer.id]);
    if (!(await auth.verifyPassword(String(b.current_password || ''), rows[0].password_hash))) {
      throw httpError(400, 'Your current password is not right.');
    }
    const next = String(b.new_password || '').slice(0, 1000);
    const problem = auth.passwordProblem(next, req.buyer.email);
    if (problem) throw httpError(400, problem);
    // Raising session_version ends every other device; this one gets a fresh cookie.
    const r = await pool.query(
      `UPDATE buyers SET password_hash = $2, session_version = session_version + 1, password_changed_at = now()
       WHERE id = $1 RETURNING ${FIELDS}`, [req.buyer.id, await auth.hashPassword(next)]);
    setCookie(res, makeToken(r.rows[0]), DAYS * 86400);
    audit.log('web', 'password', req.buyer.email, 'Password changed');
    res.json({ ok: true });
  }));

  // ---------- two-step login ----------
  const ownPassword = async (req) => {
    const { rows } = await pool.query('SELECT password_hash FROM buyers WHERE id = $1', [req.buyer.id]);
    if (!(await auth.verifyPassword(String((req.body || {}).password || '').slice(0, 1000), rows[0].password_hash))) throw httpError(400, 'Your password is not right.');
  };
  const sameSite = (req, res, next) => next(security.crossSite(req) ? httpError(403, 'Request blocked.') : undefined);
  const careful = wrap(async (req, res, next) => { if (await security.limited('login', '2fa:b' + req.buyer.id)) throw httpError(429, 'Too many attempts. Please wait a minute.'); next(); });
  app.post('/api/buyer/two-step/:what', body, sameSite, requireBuyer, careful, wrap(async (req, res) => {
    const id = req.buyer.id, what = req.params.what;
    if (what === 'start') { await ownPassword(req); return res.json(await twofactor.setup('buyers', id)); }
    if (what === 'on') {
      const { user, codes } = await twofactor.enable('buyers', id, (req.body || {}).code);
      setCookie(res, makeToken(user), DAYS * 86400);
      security.log('buyer_2fa_on', { buyer: id });
      return res.json({ ok: true, codes });
    }
    if (what === 'codes') { await ownPassword(req); return res.json({ codes: await twofactor.renewCodes('buyers', id) }); }
    if (what === 'off') { await ownPassword(req); await twofactor.disable('buyers', id); security.log('buyer_2fa_off', { buyer: id }); return res.json({ ok: true }); }
    throw httpError(404, 'Not found.');
  }));

  // ---------- confirming an email, and a parent's yes ----------
  app.post('/api/buyer/confirm', body, sameSite, requireBuyer, wrap(async (req, res) => {
    if (!mail.on() || !req.buyer.email) throw httpError(400, 'Email is not available right now.');
    if (!await sendConfirm(req.buyer)) throw httpError(429, 'We just sent it. Please check your email, or wait two minutes.');
    res.json({ ok: true });
  }));
  app.get('/confirm-email', wrap(async (req, res) => {
    const b = await fromMail('e1', req.query.t, (x) => x.email);
    if (!b) return notice(res, { title: 'That link has expired', text: 'Log in and ask for a new one from your account.', link: ['/account', 'My account'] }, 400);
    await pool.query('UPDATE buyers SET email_ok_at = COALESCE(email_ok_at, now()) WHERE id = $1', [b.id]);
    notice(res, { title: 'Email confirmed', text: 'Thank you. Your tickets and receipts will come here.', link: ['/account', 'My account'] });
  }));
  const parentOf = (req) => fromMail('g1', req.query.t, (x) => x.guardian_email);
  const OLD_PARENT = { title: 'That link does not work any more', text: 'The account may have been decided on already, or the link is older than 30 days.' };
  app.get('/parent', wrap(async (req, res) => {
    const b = await parentOf(req);
    if (!b || b.guardian_ok_at) return notice(res, OLD_PARENT, 400);
    notice(res, { title: `Let ${b.name || 'your child'} have an account?`, action: req.originalUrl, button: 'Yes, I agree', no: 'No, delete it',
      text: `${b.name || 'Your child'} is under 16. With an account they can buy tickets and merch, share photos and comment. We keep their name, email and phone number, never sell them, and delete them when you ask. Their profile starts as private. By agreeing you confirm you are their parent or guardian.`, link: ['/privacy', 'Read our privacy policy'] });
  }));
  app.post('/parent', express.urlencoded({ extended: false, limit: '4kb' }), wrap(async (req, res) => {
    const b = await parentOf(req);
    if (!b || b.guardian_ok_at) return notice(res, OLD_PARENT, 400);
    if ((req.body || {}).no) {
      await pool.query('DELETE FROM buyers WHERE id = $1 AND guardian_ok_at IS NULL', [b.id]);
      security.log('guardian_no', { buyer: b.id });
      return notice(res, { title: 'Deleted', text: 'The account and its details are gone.' });
    }
    await pool.query('UPDATE buyers SET guardian_ok_at = now() WHERE id = $1', [b.id]);
    security.log('guardian_yes', { buyer: b.id });
    notice(res, { title: 'Thank you', text: `${b.name || 'Your child'} can log in now. To change your mind, reply to our email and we will delete the account.` });
  }));

  // ---------- everything we hold about you, as a file ----------
  app.get('/api/buyer/my-data', requireBuyer, careful, wrap(async (req, res) => {
    const id = req.buyer.id, all = (sql, a = [id]) => pool.query(sql, a).then((r) => r.rows);
    const [me, orders, tickets, posts, organiser, comments, likes, following, saved, blocked, tagged, credit, contact] = await Promise.all([
      all('SELECT name, email, phone, city, address, handle, category, bio, link, links, is_public, allow_tags, channel, created_at, last_login_at, email_ok_at, consent_at, guardian_name, guardian_email, guardian_ok_at, credit_cents FROM buyers WHERE id = $1'),
      all('SELECT ref, kind, status, items, total_cents, pay_method, name, phone, email, city, address, note, created_at, paid_at FROM orders WHERE buyer_id = $1 ORDER BY id'),
      all('SELECT t.code, t.tier_name, t.status, t.price_cents, t.sold_at, t.used_at, e.title AS event FROM tickets t JOIN orders o ON o.id = t.order_id LEFT JOIN events e ON e.id = t.event_id WHERE o.buyer_id = $1 ORDER BY t.id'),
      all('SELECT id, kind, caption, place, created_at FROM app_posts WHERE buyer_id = $1 ORDER BY id'),
      all('SELECT o.name, o.category, o.bio, o.status, o.created_at, (SELECT json_agg(json_build_object($$kind$$, i.kind, $$details$$, i.data, $$status$$, i.status) ORDER BY i.id) FROM organiser_items i WHERE i.buyer_id = o.buyer_id) AS sent FROM organisers o WHERE o.buyer_id = $1'),
      all('SELECT post, body, created_at FROM app_comments WHERE buyer_id = $1 ORDER BY id'),
      all('SELECT post, created_at FROM app_likes WHERE buyer_id = $1 ORDER BY created_at'),
      all('SELECT b.name, f.created_at FROM buyer_follows f JOIN buyers b ON b.id = f.followee_id WHERE f.follower_id = $1'),
      all('SELECT post, created_at FROM app_saves WHERE buyer_id = $1 ORDER BY created_at'),
      all('SELECT b.name, x.created_at FROM app_blocks x JOIN buyers b ON b.id = x.blocked_id WHERE x.buyer_id = $1'),
      all('SELECT t.post, t.created_at, b.name AS by FROM app_mentions t JOIN buyers b ON b.id = t.by_id WHERE t.buyer_id = $1 ORDER BY t.id'),
      all('SELECT cents, kind, created_at FROM credit_log WHERE buyer_id = $1 ORDER BY id').catch(() => []),
      all("SELECT name, phone, email, interests, consent, consent_text, consent_at, source, created_at FROM contacts WHERE email <> '' AND lower(email) = $1", [String(req.buyer.email || '-').toLowerCase()]),
    ]);
    res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', 'Content-Disposition': 'attachment; filename="my-rnb-dancehall-lovers-data.json"' });
    res.send(JSON.stringify({ made: new Date().toISOString(), account: me[0], orders, tickets, posts, organiser: organiser[0], comments, likes, following, saved, blocked, tagged, credit, event_news: contact }, null, 2));
  }));

  // ---------- profile (Instagram-style, for the account page and the app) ----------
  // Kept apart from "Your details" so the profile can be edited without
  // touching the delivery details. The account is the same one the RNB app
  // signs in to, so a profile set here shows in the app too.
  const profileBody = express.json({ limit: '600kb' }); // room for a small square photo
  function cleanHandle(v) {
    return String(v || '').replace(/^@+/, '').replace(/[^a-zA-Z0-9._]/g, '').slice(0, 30).toLowerCase();
  }
  function cleanProfileLink(v) {
    let s = String(v || '').trim().slice(0, 200);
    if (!s) return '';
    if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s.replace(/^\/+/, '');
    let u;
    try { u = new URL(s); } catch { throw httpError(400, 'That link does not look right.'); }
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname.includes('.')) throw httpError(400, 'That link does not look right.');
    return s;
  }
  function cleanPhoto(v) {
    const s = String(v || '');
    if (!s) return '';
    if (s.length > 400000) throw httpError(400, 'That profile photo is too large. Please pick a smaller one.');
    if (!/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(s)) throw httpError(400, 'That profile photo could not be used. Please pick a JPEG or PNG image.');
    return s;
  }

  app.put('/api/buyer/profile', profileBody, requireBuyer, wrap(async (req, res) => {
    if (security.crossSite(req)) throw httpError(403, 'Request blocked.');
    const account = await saveProfile(req.buyer, req.body || {});
    audit.log('web', 'profile', req.buyer.email, 'Profile updated');
    res.json({ ok: true, account: accountView(account) });
  }));
  // The website's account page and the app (people.js) both save a profile here. What is not sent stays as it was.
  async function saveProfile(buyer, b) {
    const has = (k) => b[k] !== undefined;
    const name = has('name') ? cleanText(b.name, 120, 'Your name') : buyer.name;
    if (buyer.owner_id && name.length < 2) throw httpError(400, 'Add the name of your business.');
    const handle = has('handle') ? cleanHandle(b.handle) : buyer.handle;
    const category = has('category') ? cleanText(b.category, 60, 'Category') : buyer.category;
    const bio = has('bio') ? cleanText(b.bio, 300, 'Bio') : buyer.bio;
    const link = has('link') ? cleanProfileLink(b.link) : buyer.link;
    const links = has('links') ? cleanLinks(b.links, { child: !!buyer.guardian_email }) : buyer.links || {};
    const photo = has('photo') ? cleanPhoto(b.photo) : buyer.photo;
    if (!buyer.official && handle !== buyer.handle && likeOfficial(handle)) throw httpError(400, 'That username is not available.');
    if (handle && handle !== buyer.handle && (await pool.query('SELECT 1 FROM buyers WHERE lower(handle) = $1 AND id <> $2', [handle, buyer.id])).rowCount) throw httpError(400, 'That username is taken. Please choose another one.');
    // Public/private is optional in the payload: the app may not send it, and
    // an absent value must leave the current setting alone.
    const isPublic = typeof b.is_public === 'boolean' && !buyer.owner_id ? b.is_public : null; // a business is shown once the team approves it
    const r = await pool.query(
      `UPDATE buyers SET name = $2, handle = $3, category = $4, bio = $5, link = $6, photo = $7,
         is_public = COALESCE($8::boolean, is_public), links = $9
       WHERE id = $1 RETURNING ${FIELDS}`, [buyer.id, name, handle, category, bio, link, photo, isPublic, JSON.stringify(links)]);
    if (buyer.owner_id) await pool.query('UPDATE organisers SET name = $2, category = $3, bio = $4 WHERE buyer_id = $1', [buyer.owner_id, name, category, bio]);
    else if (!buyer.official) await logContact({ name, phone: buyer.phone, email: buyer.email, consent: false });
    return r.rows[0];
  }

  // The buyer's own orders, newest first, in the same shape the shop page uses.
  app.get('/api/buyer/orders', requireBuyer, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { rows } = await pool.query(
      `SELECT ref, kind, event_id, status, total_cents, items, pay_method, created_at, paid_at
         FROM orders WHERE buyer_id = $1 AND pay_method <> 'test' ORDER BY created_at DESC LIMIT 50`, [req.buyer.id]);
    const tickets = await pool.query(
      `SELECT t.code, t.tier_name, t.status, t.price_cents, o.ref, e.id AS event_id, e.title, e.venue, e.starts_at, e.starts_at > now() - interval '12 hours' AS coming
         FROM tickets t JOIN orders o ON o.id = t.order_id JOIN events e ON e.id = t.event_id
        WHERE o.buyer_id = $1 AND o.pay_method <> 'test' AND t.status IN ('sold', 'used') ORDER BY e.starts_at, t.id LIMIT 100`, [req.buyer.id]);
    res.json({ orders: rows, tickets: tickets.rows });
  }));

  // ---------- other ways to sign in ----------
  // Email + password is always available. Google, Apple and phone sign-in
  // switch on when their settings are added (Cloudflare dashboard → Worker →
  // Settings → Variables and Secrets) and are hidden and answer 404 until
  // then, so the page is unchanged without them.

  // Which buttons the login page should show.
  app.get('/api/buyer/providers', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ password: true, google: googleOn(), apple: appleOn(), phone: phoneOn(), reset: mail.on() });
  });

  // Find the account behind a provider account, or make one. The same email
  // always lands on the same buyer, whichever way they signed in.
  async function upsertIdentity({ provider, subject, email, name, phone }) {
    const link = await pool.query(
      'SELECT buyer_id FROM buyer_identities WHERE provider = $1 AND subject = $2', [provider, subject]);
    if (link.rowCount) {
      const { rows } = await pool.query(`SELECT ${FIELDS} FROM buyers WHERE id = $1`, [link.rows[0].buyer_id]);
      if (rows[0]) return rows[0];
    }
    let buyer = null;
    if (email) {
      const found = await pool.query(`SELECT ${FIELDS} FROM buyers WHERE email = $1`, [email]);
      buyer = found.rows[0] || null;
      // Google and Apple have checked this address. If nobody had, whoever typed it at sign-up may not
      // own it: their password and logins end here, and the real owner keeps the account.
      if (buyer && !buyer.email_ok_at) {
        buyer = (await pool.query(`UPDATE buyers SET email_ok_at = now(), password_hash = NULL, session_version = session_version + 1 WHERE id = $1 RETURNING ${FIELDS}`, [buyer.id])).rows[0];
      }
    }
    if (!buyer) {
      const ins = await pool.query(
        `INSERT INTO buyers (email, name, phone, last_login_at, channel, email_ok_at, consent_at) VALUES ($1, $2, $3, now(), 'web', CASE WHEN $1::text IS NULL THEN NULL ELSE now() END, now())
         RETURNING ${FIELDS}`, [email || null, name || '', phone || '']);
      buyer = ins.rows[0];
    }
    await pool.query(
      `INSERT INTO buyer_identities (buyer_id, provider, subject, email) VALUES ($1, $2, $3, $4)
       ON CONFLICT (provider, subject) DO NOTHING`, [buyer.id, provider, subject, email || '']);
    return buyer;
  }

  // Only an address Google or Apple has checked itself may open the account that uses it.
  const checkedEmail = (who) => (String(who.email_verified) === 'true' ? auth.normaliseEmail(who.email) : '');

  // A fetch that answers null (instead of throwing) so a provider outage is a
  // tidy "try again", never a 500.
  async function fetchJson(url, init) {
    try {
      const r = await fetch(url, init);
      const j = await r.json().catch(() => null);
      return r.ok ? j : null;
    } catch (err) {
      security.log('buyer_oauth_failed', { message: String(err && err.message).slice(0, 120) });
      return null;
    }
  }
  function decodeJwt(token) {
    try {
      return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString());
    } catch {
      return null;
    }
  }
  // Apple's client secret is a short-lived JWT signed with the team's key.
  // WebCrypto signs in the raw R||S form a JWT needs (ES256).
  async function appleClientSecret() {
    const now = Math.floor(Date.now() / 1000);
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const data = `${b64({ alg: 'ES256', kid: cfg('APPLE_KEY_ID') })}.${b64({
      iss: cfg('APPLE_TEAM_ID'), iat: now, exp: now + 300,
      aud: 'https://appleid.apple.com', sub: cfg('APPLE_CLIENT_ID'),
    })}`;
    const pem = cfg('APPLE_PRIVATE_KEY').replace(/\\n/g, '\n');
    const der = Buffer.from(pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, ''), 'base64');
    const key = await globalThis.crypto.subtle.importKey(
      'pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const sig = await globalThis.crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(data));
    return `${data}.${Buffer.from(sig).toString('base64url')}`;
  }

  // A sign-in only finishes in the browser that started it. Otherwise a link could log someone in to a stranger's account.
  const OAUTH_COOKIE = 'rnb_oauth';
  function startedHere(req, res, value) {
    const state = readState(value), mine = readCookie(req, OAUTH_COOKIE);
    res.append('Set-Cookie', `${OAUTH_COOKIE}=; Path=/api/buyer/oauth/; HttpOnly; Max-Age=0${IS_PROD ? '; SameSite=None; Secure' : ''}`);
    return state && mine && mine === state.n ? state : null;
  }

  // Send the buyer off to the provider, remembering where to bring them back.
  function oauthStart(provider, on) {
    return wrap(async (req, res) => {
      if (!on()) throw httpError(404, 'Not found');
      const n = crypto.randomBytes(16).toString('hex');
      // Apple answers with a form sent from its own site, so this one cookie must be allowed from there.
      res.append('Set-Cookie', `${OAUTH_COOKIE}=${n}; Path=/api/buyer/oauth/; HttpOnly; Max-Age=600; ${IS_PROD ? 'SameSite=None; Secure' : 'SameSite=Lax'}`);
      const state = signState({
        n,
        exp: Date.now() + 10 * 60 * 1000,
        next: safeNext(req.query.next),
      });
      const redirect = `${siteBase()}/api/buyer/oauth/${provider}/callback`;
      let url;
      if (provider === 'google') {
        url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
          client_id: cfg('GOOGLE_CLIENT_ID'), redirect_uri: redirect, response_type: 'code',
          scope: 'openid email profile', state, prompt: 'select_account',
        }).toString();
      } else {
        url = 'https://appleid.apple.com/auth/authorize?' + new URLSearchParams({
          client_id: cfg('APPLE_CLIENT_ID'), redirect_uri: redirect, response_type: 'code',
          scope: 'name email', response_mode: 'form_post', state,
        }).toString();
      }
      res.set('Cache-Control', 'no-store');
      res.redirect(302, url);
    });
  }
  app.get('/api/buyer/oauth/google/start', oauthStart('google', googleOn));
  app.get('/api/buyer/oauth/apple/start', oauthStart('apple', appleOn));

  // These sign-ins have no second step of their own, so an account that has one uses its password.
  const needsPassword = (b) => b.totp_enabled || waitsForParent(b);
  async function finishSignIn(res, buyer, provider, ip) {
    await pool.query('UPDATE buyers SET last_login_at = now() WHERE id = $1', [buyer.id]);
    await logContact({ name: buyer.name, phone: buyer.phone, email: buyer.email, consent: false });
    setCookie(res, makeToken(buyer), DAYS * 86400);
    security.log('buyer_signin', { provider, ip, buyer: buyer.id });
    audit.log('web', 'login', buyer.email || buyer.phone || 'member', provider + ' sign-in');
  }

  app.get('/api/buyer/oauth/google/callback', wrap(async (req, res) => {
    if (!googleOn()) throw httpError(404, 'Not found');
    const state = startedHere(req, res, req.query.state);
    if (!state) return res.redirect(302, '/account?error=expired');
    const code = String(req.query.code || '');
    if (!code) return res.redirect(302, '/account?error=cancelled');
    const redirect = `${siteBase()}/api/buyer/oauth/google/callback`;
    const tok = await fetchJson('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: cfg('GOOGLE_CLIENT_ID'), client_secret: cfg('GOOGLE_CLIENT_SECRET'),
        redirect_uri: redirect, grant_type: 'authorization_code',
      }).toString(),
    });
    if (!tok || !tok.access_token) return res.redirect(302, '/account?error=google');
    const info = await fetchJson('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tok.access_token}` },
    });
    if (!info || !info.sub) return res.redirect(302, '/account?error=google');
    const buyer = await upsertIdentity({
      provider: 'google', subject: String(info.sub),
      email: checkedEmail(info), name: cleanText(info.name, 120, 'Your name'), phone: '',
    });
    if (needsPassword(buyer)) return res.redirect(302, '/account?error=password');
    await finishSignIn(res, buyer, 'google', clientIp(req));
    res.redirect(302, state.next);
  }));

  const appleCallback = wrap(async (req, res) => {
    if (!appleOn()) throw httpError(404, 'Not found');
    const src = Object.assign({}, req.query, req.body);
    const state = startedHere(req, res, src.state);
    if (!state) return res.redirect(302, '/account?error=expired');
    const code = String(src.code || '');
    if (!code) return res.redirect(302, '/account?error=cancelled');
    const redirect = `${siteBase()}/api/buyer/oauth/apple/callback`;
    const tok = await fetchJson('https://appleid.apple.com/auth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: cfg('APPLE_CLIENT_ID'), client_secret: await appleClientSecret(),
        redirect_uri: redirect, grant_type: 'authorization_code',
      }).toString(),
    });
    const claims = tok && tok.id_token ? decodeJwt(tok.id_token) : null;
    if (!claims || !claims.sub) return res.redirect(302, '/account?error=apple');
    // Apple only sends the name on the very first sign-in, as JSON in "user".
    let name = '';
    if (typeof src.user === 'string') {
      try {
        const u = JSON.parse(src.user);
        if (u && u.name) name = cleanText(`${u.name.firstName || ''} ${u.name.lastName || ''}`.trim(), 120, 'Your name');
      } catch { /* older browsers */ }
    }
    const buyer = await upsertIdentity({
      provider: 'apple', subject: String(claims.sub),
      email: checkedEmail(claims), name, phone: '',
    });
    if (needsPassword(buyer)) return res.redirect(302, '/account?error=password');
    await finishSignIn(res, buyer, 'apple', clientIp(req));
    res.redirect(302, state.next);
  });
  app.post('/api/buyer/oauth/apple/callback', form, appleCallback);
  app.get('/api/buyer/oauth/apple/callback', appleCallback);

  // ---------- phone sign-in (one-time code by SMS) ----------
  const OTP_MINUTES = 10;
  const OTP_MAX_TRIES = 5;
  function otpHash(phone, code) {
    return crypto.createHmac('sha256', SESSION_SECRET).update(`otp.${phone}.${code}`).digest('hex');
  }
  function sameHash(a, b) {
    const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  }
  async function sendSms(sms, to, text) {
    try {
      if (sms.provider === 'twilio') {
        const payload = new URLSearchParams({ To: to, Body: text });
        if (sms.service) payload.set('MessagingServiceSid', sms.service); else payload.set('From', sms.from);
        const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sms.sid)}/Messages.json`, {
          method: 'POST',
          headers: {
            Authorization: 'Basic ' + Buffer.from(`${sms.sid}:${sms.token}`).toString('base64'),
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: payload.toString(),
        });
        return r.ok;
      }
      const payload = new URLSearchParams({ username: sms.username, to, message: text });
      if (sms.from) payload.set('from', sms.from);
      const r = await fetch('https://api.africastalking.com/version1/messaging', {
        method: 'POST',
        headers: { apiKey: sms.key, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: payload.toString(),
      });
      return r.ok;
    } catch (err) {
      security.log('buyer_sms_failed', { message: String(err && err.message).slice(0, 120) });
      return false;
    }
  }

  app.post('/api/buyer/phone/start', body, wrap(async (req, res) => {
    const sms = smsConfig();
    if (!sms) throw httpError(404, 'Not found');
    const ip = await guard(req, 'buyer_login');
    const b = req.body || {};
    if (typeof b.website === 'string' && b.website !== '') return res.json({ ok: true }); // honeypot
    const phone = normalisePhone(b.phone);
    if (!/^0\d{8,14}$/.test(phone)) throw httpError(400, 'Please enter a valid mobile number.');
    const recent = await pool.query(
      "SELECT count(*)::int AS n FROM buyer_otp WHERE phone = $1 AND created_at > now() - interval '10 minutes'", [phone]);
    if (recent.rows[0].n >= 5) throw httpError(429, 'Too many codes sent. Please wait a few minutes and try again.');
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await pool.query(
      'INSERT INTO buyer_otp (phone, code_hash, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3))',
      [phone, otpHash(phone, code), OTP_MINUTES]);
    const sent = await sendSms(sms, e164(phone), `Your RnB Dancehall Lovers code is ${code}. It expires in ${OTP_MINUTES} minutes.`);
    if (!sent) throw httpError(502, 'We could not send the code just now. Please try again.');
    security.log('buyer_otp_sent', { ip, phone: phone.slice(0, 5) + '****' });
    res.json({ ok: true, phone });
  }));

  app.post('/api/buyer/phone/verify', body, wrap(async (req, res) => {
    if (!phoneOn()) throw httpError(404, 'Not found');
    const ip = await guard(req, 'buyer_login');
    const b = req.body || {};
    const phone = normalisePhone(b.phone);
    const code = String(b.code || '').replace(/\D/g, '').slice(0, 6);
    if (!phone || code.length !== 6) throw httpError(400, 'Please enter the 6-digit code.');
    const { rows } = await pool.query(
      'SELECT id, code_hash, attempts, expires_at FROM buyer_otp WHERE phone = $1 ORDER BY created_at DESC LIMIT 1', [phone]);
    const row = rows[0];
    if (!row || new Date(row.expires_at) < new Date()) throw httpError(400, 'That code has expired. Please ask for a new one.');
    // Counted before it is compared, so many tries at once cannot pass the limit.
    const t = await pool.query('UPDATE buyer_otp SET attempts = attempts + 1 WHERE id = $1 AND attempts < $2', [row.id, OTP_MAX_TRIES]);
    if (!t.rowCount) throw httpError(429, 'Too many wrong codes. Please ask for a new one.');
    if (!sameHash(otpHash(phone, code), row.code_hash)) throw httpError(400, 'That code is not right.');
    await pool.query('DELETE FROM buyer_otp WHERE phone = $1', [phone]);
    const buyer = await upsertIdentity({ provider: 'phone', subject: phone, email: '', name: '', phone });
    if (needsPassword(buyer)) throw httpError(403, 'Please log in with your email and password.');
    await finishSignIn(res, buyer, 'phone', ip);
    res.json({ ok: true, account: accountView(buyer) });
  }));

  // ---------- the app (RNB-App) ----------
  // The mobile app is a separate site, so it can never rely on the cookie set
  // above (a cookie from one site is not sent by another). It signs in with the
  // SAME email and password and is handed a signed token instead, which it
  // sends back as "Authorization: Bearer ...". Nothing is read from a cookie, so
  // (like GET /api/app) any site may call this, controlled through CORS. This is
  // what makes an account the same one on the website and in the app, and keeps
  // every account in Postgres so it scales past one device's storage.
  function appCors(req, res, next) {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  }
  function readBearer(req) {
    const m = /^Bearer\s+(.+)$/i.exec(String(req.get('authorization') || ''));
    return m ? m[1].trim() : '';
  }
  // The app cannot show a Turnstile widget, so these routes lean on the shared
  // account rate limit and the per-account password lockout (below) instead.
  async function appLimited(ip) {
    if (tooMany(ip) || await security.limited('account', ip)) {
      security.log('app_account_rate_limited', { ip });
      appEvent('rate_limited', ip);
      throw httpError(429, 'Too many attempts. Please try again in a few minutes.');
    }
  }
  for (const p of ['/api/app/register', '/api/app/login', '/api/app/me', '/api/app/contact', '/api/app/orders']) {
    app.options(p, appCors);
  }

  // The app takes a username where an email is asked for. An unknown one is checked like any wrong login.
  async function emailFrom(typed) {
    const v = String(typed || '').trim().replace(/^@+/, '');
    if (!v || v.includes('@')) return auth.normaliseEmail(v);
    const { rows } = await pool.query("SELECT email FROM buyers WHERE handle <> '' AND lower(handle) = $1 AND email IS NOT NULL ORDER BY id LIMIT 1", [cleanHandle(v)]);
    return rows.length ? rows[0].email : auth.normaliseEmail(v);
  }
  // A username chosen at sign-up; empty when none was given (people.js makes one from the name then).
  async function newHandle(typed) {
    if (!String(typed || '').trim()) return '';
    const h = cleanHandle(typed);
    if (h.length < 3) throw httpError(400, 'Use at least 3 letters or numbers for your username.');
    if (likeOfficial(h)) throw httpError(400, 'That username is not available.');
    if ((await pool.query('SELECT 1 FROM buyers WHERE lower(handle) = $1', [h])).rowCount) throw httpError(400, 'That username is taken. Please choose another.');
    return h;
  }

  app.post('/api/app/register', appCors, body, wrap(async (req, res) => {
    const b = req.body || {};
    if (typeof b.website === 'string' && b.website !== '') return res.json({ ok: true }); // honeypot
    const ip = clientIp(req);
    await appLimited(ip);
    const { email, password, name, phone, guardian } = signupDetails(b);
    const taken = await pool.query('SELECT 1 FROM buyers WHERE email = $1', [email]);
    if (taken.rowCount) throw httpError(400, 'An account already uses that email. Please log in instead.');
    const handle = await newHandle(b.username);
    let buyer;
    try {
      const ins = await pool.query(
        `INSERT INTO buyers (email, name, phone, password_hash, last_login_at, channel, guardian_name, guardian_email, is_public, consent_at, handle) VALUES ($1, $2, $3, $4, now(), 'app', $5, $6, $6 = '', now(), $7)
         RETURNING ${FIELDS}`, [email, name, phone, await auth.hashPassword(password), guardian.name, guardian.email, handle]);
      buyer = ins.rows[0];
    } catch (err) {
      if (/duplicate key/i.test(err.message)) throw httpError(400, 'An account already uses that email. Please log in instead.');
      throw err;
    }
    welcome(buyer);
    analytics.signedUp(buyer, 'app');
    if (waitsForParent(buyer)) return res.status(202).json({ waiting: true, message: PARENT_WAIT });
    twofactor.noteLogin('buyers', buyer, req, siteBase());
    await logContact({ name, phone, email, consent: b.news === true });
    security.log('app_register', { ip, buyer: buyer.id, news: b.news === true });
    appEvent('register', name || email);
    res.status(201).json({ ok: true, token: makeToken(buyer), account: accountView(buyer) });
  }));

  app.post('/api/app/login', appCors, body, wrap(async (req, res) => {
    const b = req.body || {};
    if (typeof b.website === 'string' && b.website !== '') return res.json({ ok: true });
    const ip = clientIp(req);
    await appLimited(ip);
    const email = await emailFrom(b.email);
    const who = {
      wrong: 'Wrong username, email or password.',
      locked: (who) => { security.log('app_login_locked', { ip, buyer: who.id }); appEvent('login_locked', who.name || email); },
      failed: (who) => { security.log('app_login_failed', { ip, known: !!who }); appEvent('login_failed', who ? (who.name || email) : 'unknown account'); }};
    const buyer = await checkLogin(email, b.password, ip, who);
    await finishCheck(buyer, b, ip, who);
    twofactor.noteLogin('buyers', buyer, req, siteBase());
    failed.delete(ip);
    await pool.query('UPDATE buyers SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [buyer.id]);
    await logContact({ name: buyer.name, phone: buyer.phone, email: buyer.email, consent: false });
    security.log('app_login_ok', { ip, buyer: buyer.id });
    appEvent('login', buyer.name || email);
    res.json({ ok: true, token: makeToken(buyer), account: accountView(buyer) });
  }));

  // Is this token still good? Used when the app opens, the way the website asks
  // GET /api/buyer.
  app.get('/api/app/me', appCors, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const sess = readToken(readBearer(req));
    if (!sess) return res.json({ loggedIn: false, account: null });
    const { rows } = await pool.query(`SELECT ${FIELDS} FROM buyers WHERE id = $1`, [sess.id]);
    const buyer = rows[0];
    if (!buyer || buyer.session_version !== sess.version) return res.json({ loggedIn: false, account: null });
    res.json({ loggedIn: true, account: accountView(buyer) });
  }));

  // The app's "My tickets" and order history: the same orders the website
  // account page shows, with ticket codes once they are the buyer's to use.
  app.get('/api/app/orders', appCors, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const buyer = await currentAppBuyer(req);
    if (!buyer) throw httpError(401, 'Please log in.');
    const { rows } = await pool.query(
      `SELECT o.ref, o.kind, o.status, o.total_cents, o.pay_method, o.created_at, o.paid_at, o.event_id, o.items,
              e.title AS event_title
         FROM orders o LEFT JOIN events e ON e.id = o.event_id
        WHERE o.buyer_id = $1 ORDER BY o.created_at DESC LIMIT 50`, [buyer.id]);
    const orders = await Promise.all(rows.map(async (o) => {
      const showCodes = (o.status === 'paid' || o.pay_method === 'cash') && o.status !== 'failed' && o.status !== 'cancelled';
      let tickets = [];
      if (o.kind === 'ticket') {
        const { rows: tix } = await pool.query(
          `SELECT code, status FROM tickets WHERE order_id = (SELECT id FROM orders WHERE ref = $1) ORDER BY id`, [o.ref]);
        tickets = showCodes ? tix : [];
      }
      return {
        ref: o.ref, kind: o.kind, status: o.status, total_cents: o.total_cents, pay_method: o.pay_method,
        created_at: o.created_at, paid_at: o.paid_at, event_id: o.event_id, event_title: o.event_title,
        items: o.items, tickets, ticket_codes: tickets.map((t) => t.code),
      };
    }));
    res.json({ orders });
  }));

  // Phone and social sign-ins have no password to check, but their details still
  // belong in the same Contacts list the website writes to.
  app.post('/api/app/contact', appCors, body, wrap(async (req, res) => {
    const b = req.body || {};
    if (typeof b.website === 'string' && b.website !== '') return res.json({ ok: true });
    const ip = clientIp(req);
    if (await security.limited('forms', ip)) throw httpError(429, 'Thanks! You have already signed up from this device.');
    const name = cleanText(b.name, 120, 'Your name');
    if (!name) throw httpError(400, 'Please add your name.');
    const phone = cleanText(b.phone, 30, 'Phone');
    const email = auth.normaliseEmail(b.email);
    if (!phone && !email) return res.json({ ok: true });
    await logContact({ name, phone, email, consent: b.news === true });
    security.log('app_contact', { ip, news: b.news === true });
    appEvent('contact', name);
    res.json({ ok: true });
  }));

  return { currentBuyer, currentAppBuyer, knownBrowser, saveProfile };
};
