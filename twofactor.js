'use strict';
// The second step of logging in, the same for staff (admins) and customers (buyers):
// a code from an authenticator app, a printed recovery code, or a code sent by email.
// The authenticator secret is stored encrypted, recovery and email codes only as hashes,
// and every code works once.
const crypto = require('crypto');
const totp = require('./totp');
const mail = require('./mail');
const security = require('./security');
const { pool, later } = require('./db');

const TABLES = { admins: 'RnB staff', buyers: 'RnB account' };
const CODES = 10;
const EMAIL_MINUTES = 10;
const EMAIL_TRIES = 5;
const fail = (status, message, code) => Object.assign(new Error(message), { status, code });
const hash = (table, id, code) => crypto.createHmac('sha256', process.env.SESSION_SECRET || '').update(`2fa.${table}.${id}.${code}`).digest('base64url');
const tidy = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
const check = (table) => { if (!TABLES[table]) throw new Error('Unknown account type'); return table; };

async function row(table, id) {
  const { rows } = await pool.query(`SELECT * FROM ${check(table)} WHERE id = $1`, [id]);
  return rows[0];
}
const status = (u) => ({ on: !!u.totp_enabled, codesLeft: (u.recovery_codes || []).length });

// A new secret, not in use until a correct code proves the phone has it.
async function setup(table, id) {
  const u = await row(table, id), secret = totp.newSecret();
  if (u.totp_enabled) throw fail(400, 'Two-step login is already on.');
  await pool.query(`UPDATE ${table} SET totp_secret = $2 WHERE id = $1 AND NOT totp_enabled`, [id, await security.encryptSecret(secret)]);
  return { secret, link: totp.link(secret, u.email || u.phone || 'account', TABLES[table]) };
}
function freshCodes(table, id) {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const codes = Array.from({ length: CODES }, () => Array.from({ length: 10 }, () => abc[crypto.randomInt(abc.length)]).join(''));
  return { shown: codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`), stored: codes.map((c) => hash(table, id, c)) };
}
async function enable(table, id, token) {
  const u = await row(table, id), secret = u.totp_enabled ? '' : await security.decryptSecret(u.totp_secret);
  const step = totp.stepOf(secret, token);
  if (!step) throw fail(400, 'That code did not match. Wait for the next one and try again.');
  const c = freshCodes(table, id);
  // Every other device is logged out; the caller gives this one a new session.
  const r = await pool.query(
    `UPDATE ${table} SET totp_enabled = true, totp_step = $2, recovery_codes = $3, session_version = session_version + 1 WHERE id = $1 AND NOT totp_enabled RETURNING *`, [id, step, c.stored]);
  if (!r.rowCount) throw fail(400, 'Two-step login is already on.');
  return { user: r.rows[0], codes: c.shown };
}
async function renewCodes(table, id) {
  const c = freshCodes(table, id);
  const r = await pool.query(`UPDATE ${table} SET recovery_codes = $2 WHERE id = $1 AND totp_enabled`, [id, c.stored]);
  if (!r.rowCount) throw fail(400, 'Turn on two-step login first.');
  return c.shown;
}
async function disable(table, id) {
  await pool.query(`UPDATE ${table} SET totp_enabled = false, totp_secret = '', totp_step = 0, recovery_codes = '{}', login_code = '' WHERE id = $1`, [check(table) && id]);
}

// Sends a 6-digit code to the account's own email, for a phone that is lost or flat.
async function emailCode(table, u) {
  if (!mail.on() || !u.email) throw fail(400, 'Use a recovery code, or ask us for help.');
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const r = await pool.query(
    `UPDATE ${check(table)} SET login_code = $2, login_code_until = now() + make_interval(mins => $3), login_code_tries = 0
      WHERE id = $1 AND (login_code_until IS NULL OR login_code_until < now() + make_interval(mins => $3 - 1))`, [u.id, hash(table, u.id, code), EMAIL_MINUTES]);
  if (!r.rowCount) throw fail(429, 'We just sent a code. Please check your email, or wait a minute.');
  await mail.sendCode({ to: u.email, code, minutes: EMAIL_MINUTES });
}

// Which kind of code this was ('app', 'recovery' or 'email'), or '' when it is wrong. Each works once.
async function use(table, u, typed) {
  const code = tidy(typed);
  check(table);
  if (/^\d{6}$/.test(code)) {
    const step = totp.stepOf(await security.decryptSecret(u.totp_secret), code);
    if (step && (await pool.query(`UPDATE ${table} SET totp_step = $2 WHERE id = $1 AND totp_step < $2`, [u.id, step])).rowCount) return 'app';
    if (u.login_code) {
      const r = await pool.query(`UPDATE ${table} SET login_code = '' WHERE id = $1 AND login_code = $2 AND login_code_until > now() AND login_code_tries < $3`, [u.id, hash(table, u.id, code), EMAIL_TRIES]);
      if (r.rowCount) return 'email';
      await pool.query(`UPDATE ${table} SET login_code_tries = login_code_tries + 1 WHERE id = $1`, [u.id]);
    }
    return '';
  }
  if (code.length !== 10) return '';
  const h = hash(table, u.id, code);
  return (await pool.query(`UPDATE ${table} SET recovery_codes = array_remove(recovery_codes, $2) WHERE id = $1 AND $2 = ANY(recovery_codes)`, [u.id, h])).rowCount ? 'recovery' : '';
}

// Called after a correct password. Returns true when the login may go on; otherwise it throws,
// and `wrong` runs first when a code was typed and did not match (so tries are counted).
async function gate(table, u, body, wrong) {
  if (!u.totp_enabled) return true;
  if (body.send_code === true) { await emailCode(table, u); throw fail(401, 'We sent a code to your email.', 'need_2fa'); }
  if (!body.code) throw fail(401, 'Enter the 6-digit code from your authenticator app.', 'need_2fa');
  if (await use(table, u, body.code)) return true;
  await wrong();
  throw fail(401, 'That code is not right. Please try again.', 'need_2fa');
}

// A login from a phone or browser this account has not used before is announced by email.
// The device is kept as a short hash of the browser's name (no version) and the country.
function device(req) {
  const ua = String(req.get('user-agent') || '').replace(/[\d._]+/g, '');
  return crypto.createHash('sha256').update(`${ua}|${req.get('cf-ipcountry') || ''}`).digest('base64url').slice(0, 16);
}
function noteLogin(table, u, req, site) {
  const d = device(req), known = u.known_devices || [];
  if (known.includes(d)) return null;
  const ua = String(req.get('user-agent') || '');
  const what = /iPhone|iPad/.test(ua) ? 'an iPhone or iPad' : /Android|okhttp/i.test(ua) ? 'an Android phone' : /Windows/.test(ua) ? 'a Windows computer' : /Mac OS/.test(ua) ? 'a Mac' : 'a new device';
  return later((async () => {
    await pool.query(`UPDATE ${check(table)} SET known_devices = (array_prepend($2, known_devices))[1:12] WHERE id = $1`, [u.id, d]);
    if (known.length && u.email && mail.on()) await mail.sendLoginAlert({ to: u.email, what, country: req.get('cf-ipcountry') || '', site, page: table === 'admins' ? '/admin' : '/account' });
  })().catch((err) => security.log('login_alert_failed', { message: String(err.message).slice(0, 120) })));
}

module.exports = { status, setup, enable, disable, renewCodes, gate, use, noteLogin };
