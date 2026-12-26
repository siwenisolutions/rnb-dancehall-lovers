'use strict';
// Operations access: the separate, small set of highly-secured sign-ins that
// unlock the Operations Centre (Admin → Operations). At most three people.
//
// This is deliberately independent of the website admin login: unlocking the
// admin panel is not enough to open Operations, and the people here are not
// administrators of the site. Sign-in uses the same scrypt password hashing as
// the admin login (auth.js), an account lockout after repeated wrong
// passwords, and an optional second factor (TOTP, RFC 6238) that each person
// can switch on for themselves.
const crypto = require('crypto');
const auth = require('./auth');
const security = require('./security');
const { pool } = require('./db');

// Exactly three people may hold an Operations sign-in. Removing one frees a
// place; the limit is enforced on every create.
const MAX_USERS = 3;
// Lock the account after this many wrong passwords in a row (password or code).
const ACCOUNT_MAX_FAILS = 5;

function fail(status, message) { return Object.assign(new Error(message), { status }); }

// ---------- base32 (RFC 4648, no padding) for TOTP secrets ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  let bits = 0, value = 0;
  const out = [];
  for (const ch of String(str || '').toUpperCase()) {
    const i = B32.indexOf(ch);
    if (i < 0) continue;
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}

// ---------- TOTP (RFC 6238: HMAC-SHA1, 30-second step, 6 digits) ----------
function generateSecret() { return base32Encode(crypto.randomBytes(20)); }
function codeAt(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 4294967296), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const bin = ((h[off] & 127) << 24) | ((h[off + 1] & 255) << 16) | ((h[off + 2] & 255) << 8) | (h[off + 3] & 255);
  return String(bin % 1000000).padStart(6, '0');
}
// True when the 6-digit token matches the current 30-second window (or the one
// on either side, for a clock that is a little out).
function totpVerify(secret, token) {
  if (!secret) return false;
  const given = String(token || '').replace(/\D/g, '');
  if (given.length !== 6) return false;
  const step = Math.floor(Date.now() / 30000);
  for (let i = -1; i <= 1; i++) {
    const want = codeAt(secret, step + i);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(given))) return true;
  }
  return false;
}
function otpauthURL(secret, email) {
  const label = encodeURIComponent('RnB Operations:' + email);
  return 'otpauth://totp/' + label + '?secret=' + secret
    + '&issuer=' + encodeURIComponent('RnB Dancehall Lovers') + '&algorithm=SHA1&digits=6&period=30';
}

// ---------- what the panel is allowed to see ----------
function publicUser(u) {
  if (!u) return null;
  return { id: u.id, email: u.email, name: u.name, twoFactor: !!u.totp_enabled };
}

// ---------- the three sign-ins ----------
async function count() {
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM ops_users');
  return rows[0].n;
}
async function list() {
  const { rows } = await pool.query(
    'SELECT id, email, name, totp_enabled, last_login_at, created_at FROM ops_users ORDER BY id');
  return { users: rows, max: MAX_USERS };
}
async function find(id) {
  const { rows } = await pool.query('SELECT * FROM ops_users WHERE id = $1', [id]);
  return rows[0] || null;
}
async function findByEmail(email) {
  const { rows } = await pool.query('SELECT * FROM ops_users WHERE email = $1', [auth.normaliseEmail(email)]);
  return rows[0] || null;
}
async function create({ name, email, password }) {
  const e = auth.normaliseEmail(email);
  if (!auth.validEmail(e)) throw fail(400, 'Please enter a valid email address.');
  const problem = auth.passwordProblem(password, e);
  if (problem) throw fail(400, problem);
  if (await count() >= MAX_USERS) {
    throw fail(409, 'Operations is limited to ' + MAX_USERS + ' people. Remove one before adding another.');
  }
  const { rows } = await pool.query(
    `INSERT INTO ops_users (email, name, password_hash) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING
     RETURNING id, email, name, totp_enabled, created_at`,
    [e, String(name || '').slice(0, 100), await auth.hashPassword(password)]);
  if (!rows[0]) throw fail(409, 'That email already has an Operations sign-in.');
  return publicUser(rows[0]);
}
async function remove(id) {
  const r = await pool.query('DELETE FROM ops_users WHERE id = $1', [id]);
  if (!r.rowCount) throw fail(404, 'That sign-in was already removed.');
}
async function setPassword(id, password) {
  const user = await find(id);
  if (!user) throw fail(404, 'That sign-in no longer exists.');
  const problem = auth.passwordProblem(password, user.email);
  if (problem) throw fail(400, problem);
  // Raising session_version signs this person out of every other browser.
  await pool.query(
    `UPDATE ops_users SET password_hash = $2, password_changed_at = now(),
       session_version = session_version + 1, failed_logins = 0, locked_until = NULL WHERE id = $1`,
    [id, await auth.hashPassword(password)]);
}

// ---------- sign-in ----------
function lockMinutes(fails) {
  const round = Math.floor(fails / ACCOUNT_MAX_FAILS);
  return Math.min(60, 15 * 2 ** Math.max(0, round - 1));
}
async function recordFailure(user, event) {
  const fails = (user.failed_logins || 0) + 1;
  const lock = fails % ACCOUNT_MAX_FAILS === 0 ? lockMinutes(fails) : 0;
  await pool.query(
    `UPDATE ops_users SET failed_logins = failed_logins + 1,
       locked_until = CASE WHEN $2 > 0 THEN now() + make_interval(mins => $2) ELSE locked_until END
     WHERE id = $1`, [user.id, lock]);
  security.log(event, { ops: user.id, fails, lock });
}
// Checks an email, password and (when switched on) a 6-digit code. Returns the
// user on success; throws 401/429 with a plain message otherwise. An unknown
// email does the same password work, so timing does not reveal who exists.
async function authenticate(email, password, token) {
  const user = await findByEmail(email);
  if (user && user.locked_until && new Date(user.locked_until) > new Date()) {
    security.log('ops_login_locked', { ops: user.id });
    throw fail(429, 'Too many wrong passwords. For your safety this sign-in is paused for a few minutes. Please try again later.');
  }
  const ok = await auth.verifyPassword(password, user && user.password_hash);
  if (user && ok && user.totp_enabled) {
    if (!totpVerify(user.totp_secret, token)) {
      await recordFailure(user, 'ops_2fa_failed');
      throw fail(401, 'Enter the current 6-digit code from your authenticator app.');
    }
  }
  if (!user || !ok) {
    if (user) await recordFailure(user, 'ops_login_failed');
    else security.log('ops_login_failed', { known: false });
    throw fail(401, 'Wrong email or password.');
  }
  await pool.query('UPDATE ops_users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [user.id]);
  security.log('ops_login_ok', { ops: user.id });
  return user;
}

// ---------- two-factor (per person, optional) ----------
async function twoFactorSetup(id) {
  const user = await find(id);
  if (!user) throw fail(404, 'That sign-in no longer exists.');
  const secret = generateSecret();
  // Stored but not yet required: only switching it on (a correct code) counts.
  await pool.query('UPDATE ops_users SET totp_secret = $2, totp_enabled = false WHERE id = $1', [id, secret]);
  return { secret, url: otpauthURL(secret, user.email) };
}
async function twoFactorEnable(id, token) {
  const user = await find(id);
  if (!user || !user.totp_secret) throw fail(400, 'Start the two-factor setup again.');
  if (!totpVerify(user.totp_secret, token)) throw fail(400, 'That code did not match. Check your phone and try again.');
  await pool.query('UPDATE ops_users SET totp_enabled = true WHERE id = $1', [id]);
}
async function twoFactorDisable(id, password) {
  const user = await find(id);
  if (!user) throw fail(404, 'That sign-in no longer exists.');
  if (!await auth.verifyPassword(password, user.password_hash)) throw fail(401, 'Wrong password.');
  await pool.query("UPDATE ops_users SET totp_enabled = false, totp_secret = '' WHERE id = $1", [id]);
}

module.exports = {
  MAX_USERS,
  list, find, findByEmail, create, remove, setPassword,
  authenticate, publicUser,
  twoFactorSetup, twoFactorEnable, twoFactorDisable,
};
