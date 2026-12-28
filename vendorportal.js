'use strict';

// The vendor portal (/vendor): every vendor has a workspace of their own.
//
// A vendor gets in with an email and a password, set either by signing up here
// (the team then approves them) or from a one-time invite link made in the CRM.
// The session says which vendor it is, and every query below asks only for that
// vendor's rows, so one vendor can never open another's workspace.

const crypto = require('crypto');
const express = require('express');
const auth = require('./auth');
const security = require('./security');
const audit = require('./audit');
const { KINDS } = require('./vendors');

const COOKIE = 'rnb_vendor';
const DAYS = 14;
const INVITE_DAYS = 7;
const SECRET = process.env.SESSION_SECRET || '';
const FIELDS = 'id, name, kind, money, contact_name, phone, email, city, about, status, session_version, created_at';

const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const sign = (p) => crypto.createHmac('sha256', SECRET).update('vendor.' + p).digest('base64url');
function makeToken(v) {
  const p = `v1.${v.id}.${v.session_version}.${Date.now() + DAYS * 86400000}`;
  return `${p}.${sign(p)}`;
}
function readToken(token) {
  if (typeof token !== 'string' || SECRET.length < 32) return null;
  const i = token.lastIndexOf('.');
  if (i < 0) return null;
  const want = Buffer.from(sign(token.slice(0, i))); const got = Buffer.from(token.slice(i + 1));
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  const [v, id, version, exp] = token.slice(0, i).split('.');
  return v === 'v1' && Number(exp) > Date.now() ? { id: Number(id), version: Number(version) } : null;
}

module.exports = function vendorPortal(app, admin, d) {
  const { pool, httpError, wrap, cleanText, parseId, clientIp, siteUrl } = d;
  const portal = express.Router();
  portal.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // A page on another website can't send this header, so it can't act as the vendor.
    if (req.method !== 'GET' && (req.get('X-RNB-Vendor') !== '1' || security.crossSite(req))) return next(httpError(403, 'Request blocked.'));
    next();
  });
  portal.use(express.json({ limit: '40kb' }));

  function cookie(res, value, age) {
    const parts = [`${COOKIE}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${age}`];
    if (process.env.NODE_ENV === 'production') parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  }
  function readCookie(req) {
    for (const part of (req.headers.cookie || '').split(';')) {
      const [k, ...rest] = part.trim().split('=');
      if (k === COOKIE) { try { return decodeURIComponent(rest.join('=')); } catch { return ''; } }
    }
    return '';
  }
  async function current(req) {
    const s = readToken(readCookie(req));
    if (!s) return null;
    const { rows } = await pool.query(`SELECT ${FIELDS} FROM vendors WHERE id = $1 AND password_hash <> '' AND status <> 'blocked'`, [s.id]);
    return rows[0] && rows[0].session_version === s.version ? rows[0] : null;
  }
  async function guard(req, action) {
    const ip = clientIp(req);
    if (await security.limited('login', ip)) { security.log('vendor_rate_limited', { ip }); throw httpError(429, 'Too many attempts. Please try again in a few minutes.'); }
    if (!await security.turnstile(req, action, { ip })) throw httpError(403, security.TURNSTILE_MESSAGE);
    return ip;
  }
  function details(b) {
    const name = cleanText(b.name, 120, 'Business name');
    if (!name) throw httpError(400, 'Please add your business name.');
    const phone = cleanText(b.phone, 30, 'Phone').replace(/[\s()-]/g, '');
    if (!/^\+?\d{7,15}$/.test(phone)) throw httpError(400, 'Please add a WhatsApp number we can reach you on.');
    return { name, phone, kind: KINDS.includes(b.kind) ? b.kind : 'Other', contact: cleanText(b.contact_name, 120, 'Your name'), city: cleanText(b.city, 80, 'City'), about: cleanText(b.about, 1000, 'About') };
  }
  function goodPassword(b, email) {
    const pw = String(b.password || '').slice(0, 1000);
    const problem = auth.passwordProblem(pw, email);
    if (problem) throw httpError(400, problem);
    return pw;
  }
  const me = (v) => ({ name: v.name, kind: v.kind, money: v.money, contact_name: v.contact_name, phone: v.phone, email: v.email, city: v.city, about: v.about, status: v.status, since: v.created_at });

  async function workspace(v) {
    const [b, i, e] = await Promise.all([
      pool.query(`SELECT b.id, b.event_id, b.stall, b.fee_cents, b.paid_cents, b.status, b.ask, e.title, e.venue, e.starts_at, e.cover_media_id
                    FROM vendor_bookings b JOIN events e ON e.id = b.event_id WHERE b.vendor_id = $1 ORDER BY e.starts_at DESC`, [v.id]),
      pool.query('SELECT id, name, price_cents, available FROM vendor_items WHERE vendor_id = $1 ORDER BY lower(name), id', [v.id]),
      pool.query(`SELECT e.id, e.title, e.venue, e.starts_at FROM events e WHERE e.starts_at > now()
                     AND NOT EXISTS (SELECT 1 FROM vendor_bookings b WHERE b.event_id = e.id AND b.vendor_id = $1) ORDER BY e.starts_at`, [v.id]),
    ]);
    return { vendor: me(v), bookings: b.rows, items: i.rows, open_events: v.status === 'approved' ? e.rows : [], kinds: KINDS };
  }

  // ---------- getting in ----------
  portal.post('/join', wrap(async (req, res) => {
    const ip = await guard(req, 'vendor_join');
    const b = req.body || {};
    if (b.website) return res.json({ ok: true }); // only bots fill this in
    const email = auth.normaliseEmail(b.email);
    if (!auth.validEmail(email)) throw httpError(400, 'Please enter a valid email address.');
    const x = details(b);
    const pw = goodPassword(b, email);
    const ins = await pool.query(
      `INSERT INTO vendors (name, kind, money, contact_name, phone, email, city, about, status, password_hash, last_login_at)
       SELECT $1, $2, 'in', $3, $4, $5, $6, $7, 'pending', $8, now() WHERE NOT EXISTS (SELECT 1 FROM vendors WHERE lower(email) = $5)
       RETURNING ${FIELDS}`, [x.name, x.kind, x.contact, x.phone, email, x.city, x.about, await auth.hashPassword(pw)]);
    if (!ins.rowCount) throw httpError(400, 'That email is already with us. Log in, or ask the R&B team for an invite link.');
    cookie(res, makeToken(ins.rows[0]), DAYS * 86400);
    security.log('vendor_join', { ip, vendor: ins.rows[0].id });
    audit.log('web', 'vendor_joined', x.name, x.kind);
    res.status(201).json(await workspace(ins.rows[0]));
  }));

  portal.post('/login', wrap(async (req, res) => {
    const ip = await guard(req, 'vendor_login');
    const b = req.body || {};
    const email = auth.normaliseEmail(b.email);
    const { rows } = await pool.query("SELECT * FROM vendors WHERE lower(email) = $1 AND password_hash <> '' ORDER BY id LIMIT 1", [email]);
    const v = rows[0];
    if (v && v.locked_until && new Date(v.locked_until) > new Date()) throw httpError(429, 'Too many wrong passwords. Please try again in a few minutes.');
    const ok = await auth.verifyPassword(String(b.password || '').slice(0, 1000), v && v.password_hash);
    if (!v || !ok) {
      if (v) await pool.query(
        `UPDATE vendors SET failed_logins = failed_logins + 1, locked_until = CASE WHEN (failed_logins + 1) % 5 = 0
            THEN now() + make_interval(mins => LEAST(60, 15 * ((failed_logins + 1) / 5))) ELSE locked_until END WHERE id = $1`, [v.id]);
      security.log('vendor_login_failed', { ip, known: !!v });
      throw httpError(401, 'Wrong email or password.');
    }
    if (v.status === 'blocked') throw httpError(403, 'This vendor account is closed. Please contact the R&B team.');
    await pool.query('UPDATE vendors SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [v.id]);
    cookie(res, makeToken(v), DAYS * 86400);
    security.log('vendor_login_ok', { ip, vendor: v.id });
    res.json(await workspace(v));
  }));

  // An invite works once, for a week. Only its fingerprint is stored.
  async function invited(token) {
    if (!/^[A-Za-z0-9_-]{40,50}$/.test(String(token || ''))) return null;
    const { rows } = await pool.query("SELECT * FROM vendors WHERE invite_hash = $1 AND invite_expires > now() AND status <> 'blocked'", [sha(token)]);
    return rows[0] || null;
  }
  const BAD_INVITE = 'This invite link has expired or was already used. Ask the R&B team for a new one.';
  portal.post('/invite/look', wrap(async (req, res) => {
    if (await security.limited('login', clientIp(req))) throw httpError(429, 'Too many attempts. Please try again in a few minutes.');
    const v = await invited((req.body || {}).token);
    if (!v) throw httpError(404, BAD_INVITE);
    res.json({ name: v.name, email: v.email });
  }));
  portal.post('/invite/accept', wrap(async (req, res) => {
    const ip = await guard(req, 'vendor_invite');
    const b = req.body || {};
    const v = await invited(b.token);
    if (!v) throw httpError(404, BAD_INVITE);
    const email = auth.normaliseEmail(v.email || b.email);
    if (!auth.validEmail(email)) throw httpError(400, 'Please enter a valid email address.');
    const clash = await pool.query('SELECT 1 FROM vendors WHERE lower(email) = $1 AND id <> $2', [email, v.id]);
    if (clash.rowCount) throw httpError(400, 'Another vendor already uses that email.');
    const r = await pool.query(
      `UPDATE vendors SET email = $2, password_hash = $3, invite_hash = '', invite_expires = NULL, session_version = session_version + 1,
              failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1 AND invite_hash = $4 RETURNING ${FIELDS}`,
      [v.id, email, await auth.hashPassword(goodPassword(b, email)), sha(b.token)]);
    if (!r.rowCount) throw httpError(404, BAD_INVITE);
    cookie(res, makeToken(r.rows[0]), DAYS * 86400);
    security.log('vendor_invite_used', { ip, vendor: v.id });
    audit.log('web', 'vendor_invite_used', v.name, '');
    res.json(await workspace(r.rows[0]));
  }));
  portal.post('/logout', (req, res) => { cookie(res, '', 0); res.json({ ok: true }); });
  portal.get('/session', wrap(async (req, res) => { const v = await current(req); res.json(v ? await workspace(v) : { vendor: null, kinds: KINDS }); }));

  // ---------- inside the workspace ----------
  portal.use(wrap(async (req, res, next) => {
    req.vendor = await current(req);
    if (!req.vendor) throw httpError(401, 'Please log in.');
    next();
  }));
  const send = async (req, res) => res.json(await workspace(await current(req) || req.vendor));

  portal.put('/details', wrap(async (req, res) => {
    const x = details(req.body || {});
    await pool.query('UPDATE vendors SET name = $2, kind = $3, contact_name = $4, phone = $5, city = $6, about = $7, updated_at = now() WHERE id = $1',
      [req.vendor.id, x.name, x.kind, x.contact, x.phone, x.city, x.about]);
    await send(req, res);
  }));
  portal.put('/password', wrap(async (req, res) => {
    const b = req.body || {};
    if (await security.limited('login', `v${req.vendor.id}`)) throw httpError(429, 'Too many attempts. Please try again in a few minutes.');
    const { rows } = await pool.query('SELECT password_hash FROM vendors WHERE id = $1', [req.vendor.id]);
    if (!await auth.verifyPassword(String(b.current || '').slice(0, 1000), rows[0].password_hash)) throw httpError(400, 'Your current password is wrong.');
    const r = await pool.query(`UPDATE vendors SET password_hash = $2, session_version = session_version + 1 WHERE id = $1 RETURNING ${FIELDS}`,
      [req.vendor.id, await auth.hashPassword(goodPassword(b, req.vendor.email))]);
    cookie(res, makeToken(r.rows[0]), DAYS * 86400);
    security.log('vendor_password_changed', { vendor: req.vendor.id });
    res.json({ ok: true });
  }));

  portal.post('/bookings', wrap(async (req, res) => {
    if (req.vendor.status !== 'approved') throw httpError(403, 'You can ask for a spot once the R&B team has approved you.');
    const b = req.body || {};
    const r = await pool.query(
      `INSERT INTO vendor_bookings (vendor_id, event_id, status, ask) SELECT $1, e.id, 'requested', $3 FROM events e WHERE e.id = $2 AND e.starts_at > now()
       ON CONFLICT (vendor_id, event_id) DO NOTHING RETURNING id`, [req.vendor.id, parseId(b.event_id), cleanText(b.ask, 500, 'What you need')]);
    if (!r.rowCount) throw httpError(400, 'You already asked for that event, or it has started.');
    audit.log('web', 'vendor_request', req.vendor.name, 'Event #' + parseId(b.event_id));
    await send(req, res);
  }));
  portal.delete('/bookings/:id', wrap(async (req, res) => {
    const r = await pool.query("DELETE FROM vendor_bookings WHERE id = $1 AND vendor_id = $2 AND status = 'requested' AND paid_cents = 0", [parseId(req.params.id), req.vendor.id]);
    if (!r.rowCount) throw httpError(400, 'This booking is already confirmed. Please contact the R&B team to change it.');
    await send(req, res);
  }));

  function itemFrom(b) {
    const name = cleanText(b.name, 100, 'Item name');
    if (!name) throw httpError(400, 'Please name the item.');
    const cents = Number(b.price_cents);
    if (!Number.isInteger(cents) || cents < 0 || cents > 10000000) throw httpError(400, 'Please type the price, for example 5 or 5.50.');
    return [name, cents, b.available !== false];
  }
  portal.post('/items', wrap(async (req, res) => {
    const r = await pool.query(
      'INSERT INTO vendor_items (vendor_id, name, price_cents, available) SELECT $1, $2, $3, $4 WHERE (SELECT count(*) FROM vendor_items WHERE vendor_id = $1) < 200 RETURNING id',
      [req.vendor.id, ...itemFrom(req.body || {})]);
    if (!r.rowCount) throw httpError(400, 'You can list up to 200 items.');
    await send(req, res);
  }));
  portal.put('/items/:id', wrap(async (req, res) => {
    const r = await pool.query('UPDATE vendor_items SET name = $3, price_cents = $4, available = $5 WHERE id = $1 AND vendor_id = $2', [parseId(req.params.id), req.vendor.id, ...itemFrom(req.body || {})]);
    if (!r.rowCount) throw httpError(404, 'That item is no longer there.');
    await send(req, res);
  }));
  portal.delete('/items/:id', wrap(async (req, res) => {
    await pool.query('DELETE FROM vendor_items WHERE id = $1 AND vendor_id = $2', [parseId(req.params.id), req.vendor.id]);
    await send(req, res);
  }));
  app.use('/api/vendor', portal);

  // ---------- CRM side ----------
  // The team's own stall: one press in the CRM opens the vendor workspace as a
  // vendor sees it. Its password can never match, so nobody can log in to it.
  admin.post('/vendors/workspace', wrap(async (req, res) => {
    let r = await pool.query(`SELECT ${FIELDS} FROM vendors WHERE password_hash = 'team' ORDER BY id LIMIT 1`);
    if (!r.rowCount) r = await pool.query(
      `INSERT INTO vendors (name, kind, money, status, password_hash, about) VALUES ('RnB Dancehall Lovers', 'Other', 'in', 'approved', 'team', 'Our own stall, for looking at the vendor workspace.') RETURNING ${FIELDS}`);
    cookie(res, makeToken(r.rows[0]), DAYS * 86400);
    audit.log('admin', 'vendor_workspace_opened', r.rows[0].name, '');
    res.json({ ok: true });
  }));
  admin.post('/vendors/:id/invite', wrap(async (req, res) => {
    const token = crypto.randomBytes(32).toString('base64url');
    const r = await pool.query(
      `UPDATE vendors SET invite_hash = $2, invite_expires = now() + make_interval(days => $3) WHERE id = $1 AND status <> 'blocked' RETURNING name`,
      [parseId(req.params.id), sha(token), INVITE_DAYS]);
    if (!r.rowCount) throw httpError(400, 'This vendor is blocked. Change the status first.');
    audit.log('admin', 'vendor_invited', r.rows[0].name, '');
    // After the #, so the link's secret part is never sent to or logged by any server.
    res.json({ link: `${siteUrl()}/vendor#invite=${token}`, days: INVITE_DAYS });
  }));
};
