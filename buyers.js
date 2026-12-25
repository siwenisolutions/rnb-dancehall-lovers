'use strict';
// Website accounts for ticket buyers and shop customers.
//
// Buying a ticket or ordering merch used to mean typing the same name, phone
// and address every time. With an account those details are saved once and
// come back on every device: the account page shows them, checkout fills them
// in, and the buyer's orders are listed in one place. The login is email and
// password, hashed with scrypt (auth.js), and the cookie is signed with
// SESSION_SECRET just like the admin one.

const crypto = require('crypto');
const express = require('express');
const auth = require('./auth');
const security = require('./security');
const { CONSENT_TEXT } = require('./contacts');

const SESSION_SECRET = process.env.SESSION_SECRET || '';
const IS_PROD = process.env.NODE_ENV === 'production';
const COOKIE = 'rnb_buyer_id';
const DAYS = 120;
const FIELDS = 'id, email, name, phone, city, address, session_version, password_changed_at, last_login_at, created_at';

// The same wording the "Get event updates" prompt uses.
const NEWS_TEXT = CONSENT_TEXT;

// Phone numbers are stored the same way contacts.js stores them, so an account
// shows up as one person in the admin Contacts list (never two rows).
function normalisePhone(v) {
  let p = String(v || '').replace(/[\s()-]/g, '');
  if (!p) return '';
  if (/^\+?263/.test(p)) p = '0' + p.replace(/^\+?263/, '');
  return p.slice(0, 30);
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
  if (typeof token !== 'string' || SESSION_SECRET.length < 32) return null;
  const i = token.lastIndexOf('.');
  if (i < 0) return null;
  const payload = token.slice(0, i);
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(token.slice(i + 1));
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  const [v, id, version, exp] = payload.split('.');
  if (v !== 'b1' || !(Number(exp) > Date.now())) return null;
  return { id: Number(id), version: Number(version) };
}
function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}
function setCookie(res, token, maxAge) {
  const parts = [`${COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (IS_PROD) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}
function accountView(b) {
  return { email: b.email, name: b.name, phone: b.phone, city: b.city, address: b.address };
}

module.exports = function buyers(app, d) {
  const { pool, httpError, wrap, cleanText, clientIp } = d;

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

  app.post('/api/buyer/register', body, wrap(async (req, res) => {
    const ip = await guard(req, 'buyer_register');
    const b = req.body || {};
    if (typeof b.website === 'string' && b.website !== '') return res.json({ ok: true }); // honeypot
    const email = auth.normaliseEmail(b.email);
    if (!auth.validEmail(email)) throw httpError(400, 'Please enter a valid email address.');
    const password = String(b.password || '').slice(0, 1000);
    const problem = auth.passwordProblem(password, email);
    if (problem) throw httpError(400, problem);
    const name = cleanText(b.name, 120, 'Your name');
    const phone = cleanText(b.phone, 30, 'Phone');
    const taken = await pool.query('SELECT 1 FROM buyers WHERE email = $1', [email]);
    if (taken.rowCount) throw httpError(400, 'An account already uses that email. Please log in instead.');
    let buyer;
    try {
      const ins = await pool.query(
        `INSERT INTO buyers (email, name, phone, password_hash, last_login_at, channel) VALUES ($1, $2, $3, $4, now(), 'web')
         RETURNING ${FIELDS}`, [email, name, phone, await auth.hashPassword(password)]);
      buyer = ins.rows[0];
    } catch (err) {
      if (/duplicate key/i.test(err.message)) throw httpError(400, 'An account already uses that email. Please log in instead.');
      throw err;
    }
    setCookie(res, makeToken(buyer), DAYS * 86400);
    await logContact({ name, phone, email, consent: b.news === true });
    security.log('buyer_register', { ip, buyer: buyer.id, news: b.news === true });
    res.status(201).json({ ok: true, account: accountView(buyer) });
  }));

  app.post('/api/buyer/login', body, wrap(async (req, res) => {
    const ip = await guard(req, 'buyer_login');
    const b = req.body || {};
    if (typeof b.website === 'string' && b.website !== '') return res.json({ ok: true });
    const email = auth.normaliseEmail(b.email);
    const password = String(b.password || '').slice(0, 1000);
    const { rows } = await pool.query('SELECT * FROM buyers WHERE email = $1', [email]);
    const buyer = rows[0];
    if (buyer && buyer.locked_until && new Date(buyer.locked_until) > new Date()) {
      security.log('buyer_login_locked', { ip, buyer: buyer.id });
      throw httpError(429, 'Too many wrong passwords. Please try again in a few minutes.');
    }
    const ok = await auth.verifyPassword(password, buyer && buyer.password_hash);
    if (!buyer || !ok) {
      recordFailure(ip);
      if (buyer) {
        const fails = (buyer.failed_logins || 0) + 1;
        const lock = fails % 5 === 0 ? Math.min(60, 15 * 2 ** (Math.floor(fails / 5) - 1)) : 0;
        await pool.query(
          `UPDATE buyers SET failed_logins = failed_logins + 1,
             locked_until = CASE WHEN $2 > 0 THEN now() + make_interval(mins => $2) ELSE locked_until END
           WHERE id = $1`, [buyer.id, lock]);
      }
      security.log('buyer_login_failed', { ip, known: !!buyer });
      throw httpError(401, 'Wrong email or password.');
    }
    failed.delete(ip);
    await pool.query('UPDATE buyers SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [buyer.id]);
    setCookie(res, makeToken(buyer), DAYS * 86400);
    security.log('buyer_login_ok', { ip, buyer: buyer.id });
    res.json({ ok: true, account: accountView(buyer) });
  }));

  app.post('/api/buyer/logout', (req, res) => {
    if (security.crossSite(req)) return res.status(403).json({ error: 'Request blocked.' });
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
      `UPDATE buyers SET name = $2, phone = $3, city = $4, address = $5, email = $6 WHERE id = $1
       RETURNING ${FIELDS}`, [req.buyer.id, name, phone, city, address, email]);
    // Keep the stored contact in step (name and number, never the marketing
    // choice — that only changes when someone ticks the box).
    await logContact({ name, phone, email, consent: false });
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
    res.json({ ok: true });
  }));

  // The buyer's own orders, newest first, in the same shape the shop page uses.
  app.get('/api/buyer/orders', requireBuyer, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { rows } = await pool.query(
      `SELECT ref, status, total_cents, items, pay_method, created_at, paid_at
         FROM orders WHERE buyer_id = $1 ORDER BY created_at DESC LIMIT 50`, [req.buyer.id]);
    res.json({ orders: rows });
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

  app.post('/api/app/register', appCors, body, wrap(async (req, res) => {
    const b = req.body || {};
    if (typeof b.website === 'string' && b.website !== '') return res.json({ ok: true }); // honeypot
    const ip = clientIp(req);
    await appLimited(ip);
    const email = auth.normaliseEmail(b.email);
    if (!auth.validEmail(email)) throw httpError(400, 'Please enter a valid email address.');
    const password = String(b.password || '').slice(0, 1000);
    const problem = auth.passwordProblem(password, email);
    if (problem) throw httpError(400, problem);
    const name = cleanText(b.name, 120, 'Your name');
    const phone = cleanText(b.phone, 30, 'Phone');
    const taken = await pool.query('SELECT 1 FROM buyers WHERE email = $1', [email]);
    if (taken.rowCount) throw httpError(400, 'An account already uses that email. Please log in instead.');
    let buyer;
    try {
      const ins = await pool.query(
        `INSERT INTO buyers (email, name, phone, password_hash, last_login_at, channel) VALUES ($1, $2, $3, $4, now(), 'app')
         RETURNING ${FIELDS}`, [email, name, phone, await auth.hashPassword(password)]);
      buyer = ins.rows[0];
    } catch (err) {
      if (/duplicate key/i.test(err.message)) throw httpError(400, 'An account already uses that email. Please log in instead.');
      throw err;
    }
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
    const email = auth.normaliseEmail(b.email);
    const password = String(b.password || '').slice(0, 1000);
    const { rows } = await pool.query('SELECT * FROM buyers WHERE email = $1', [email]);
    const buyer = rows[0];
    if (buyer && buyer.locked_until && new Date(buyer.locked_until) > new Date()) {
      security.log('app_login_locked', { ip, buyer: buyer.id });
      appEvent('login_locked', buyer.name || email);
      throw httpError(429, 'Too many wrong passwords. Please try again in a few minutes.');
    }
    const ok = await auth.verifyPassword(password, buyer && buyer.password_hash);
    if (!buyer || !ok) {
      recordFailure(ip);
      if (buyer) {
        const fails = (buyer.failed_logins || 0) + 1;
        const lock = fails % 5 === 0 ? Math.min(60, 15 * 2 ** (Math.floor(fails / 5) - 1)) : 0;
        await pool.query(
          `UPDATE buyers SET failed_logins = failed_logins + 1,
             locked_until = CASE WHEN $2 > 0 THEN now() + make_interval(mins => $2) ELSE locked_until END
           WHERE id = $1`, [buyer.id, lock]);
      }
      security.log('app_login_failed', { ip, known: !!buyer });
      appEvent('login_failed', buyer ? (buyer.name || email) : 'unknown account');
      throw httpError(401, 'Wrong email or password.');
    }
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

  return { currentBuyer, currentAppBuyer, knownBrowser };
};
