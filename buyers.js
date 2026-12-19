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

const SESSION_SECRET = process.env.SESSION_SECRET || '';
const IS_PROD = process.env.NODE_ENV === 'production';
const COOKIE = 'rnb_buyer_id';
const DAYS = 120;
const FIELDS = 'id, email, name, phone, city, address, session_version, password_changed_at, last_login_at, created_at';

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
  // True when this browser gave its details before: either through the legacy
  // "known" cookie (contacts.js) or by being logged in.
  function knownBrowser(req) {
    return /(?:^|;\s*)rnb_buyer=1(?:;|$)/.test(req.headers.cookie || '');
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
  }
  async function guard(req, action) {
    const ip = clientIp(req);
    if (security.crossSite(req)) throw httpError(403, 'Request blocked.');
    if (tooMany(ip) || await security.limited('login', ip)) {
      security.log('buyer_login_rate_limited', { ip });
      throw httpError(429, 'Too many attempts. Please try again in a few minutes.');
    }
    if (!await security.turnstile(req, action, { ip, failOpen: true })) throw httpError(403, security.TURNSTILE_MESSAGE);
    return ip;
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
        `INSERT INTO buyers (email, name, phone, password_hash, last_login_at) VALUES ($1, $2, $3, $4, now())
         RETURNING ${FIELDS}`, [email, name, phone, await auth.hashPassword(password)]);
      buyer = ins.rows[0];
    } catch (err) {
      if (/duplicate key/i.test(err.message)) throw httpError(400, 'An account already uses that email. Please log in instead.');
      throw err;
    }
    setCookie(res, makeToken(buyer), DAYS * 86400);
    security.log('buyer_register', { ip, buyer: buyer.id });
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

  return { currentBuyer, knownBrowser };
};
