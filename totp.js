'use strict';
// The 6-digit codes of an authenticator app (TOTP, RFC 6238: HMAC-SHA1, 30-second steps).
// Used by the Operations sign-in (opsaccess.js), staff and customers (twofactor.js).
const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; // base32, RFC 4648, no padding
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
const newSecret = () => base32Encode(crypto.randomBytes(20));
function codeAt(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 4294967296), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const bin = ((h[off] & 127) << 24) | ((h[off + 1] & 255) << 16) | ((h[off + 2] & 255) << 8) | (h[off + 3] & 255);
  return String(bin % 1000000).padStart(6, '0');
}
// The 30-second step a code belongs to (now, or one either side for a clock that is a little out), or 0.
function stepOf(secret, token, now = Date.now()) {
  const given = String(token || '').replace(/\D/g, '');
  if (!secret || given.length !== 6) return 0;
  const step = Math.floor(now / 30000);
  for (let i = -1; i <= 1; i++) if (crypto.timingSafeEqual(Buffer.from(codeAt(secret, step + i)), Buffer.from(given))) return step + i;
  return 0;
}
const link = (secret, email, what) => `otpauth://totp/${encodeURIComponent(`${what}:${email}`)}?secret=${secret}&issuer=${encodeURIComponent('RnB Dancehall Lovers')}&algorithm=SHA1&digits=6&period=30`;

module.exports = { newSecret, codeAt, stepOf, link };
