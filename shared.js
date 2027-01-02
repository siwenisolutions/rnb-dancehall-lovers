'use strict';
// Small pieces that several parts of the server use. One copy each, so a fix lands everywhere.
const crypto = require('crypto');

// Reads a signed "kind.id.version.expiry.signature" session value: { id, version } or null.
exports.readSigned = (token, kind, sign) => {
  if (typeof token !== 'string') return null;
  const i = token.lastIndexOf('.');
  if (i < 0) return null;
  const payload = token.slice(0, i);
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(token.slice(i + 1));
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  const [v, id, version, exp] = payload.split('.');
  if (v !== kind || !(Number(exp) > Date.now())) return null;
  return { id: Number(id), version: Number(version) };
};

// The key that opens one picture or video from the app. Pictures of a private or hidden post only open with it,
// and only people who may see the post are given it.
exports.mediaKey = (id) => crypto.createHmac('sha256', process.env.SESSION_SECRET || '').update(`media.${id}`).digest('base64url').slice(0, 22);
exports.mediaKeyOk = (id, key) => {
  const given = Buffer.from(String(key || '')), want = Buffer.from(exports.mediaKey(id));
  return (process.env.SESSION_SECRET || '').length >= 32 && given.length === want.length && crypto.timingSafeEqual(given, want);
};

// How many tries one address made in the last hour: limited(ip, max) is true above max.
exports.hourly = () => {
  const recent = new Map(); // ip -> [times]
  return (ip, max) => {
    const now = Date.now();
    const list = (recent.get(ip) || []).filter((t) => now - t < 3600000);
    list.push(now);
    recent.set(ip, list);
    if (recent.size > 5000) recent.clear();
    return list.length > max;
  };
};

exports.zimMobile = (v, field, httpError) => {
  let p = String(v || '').replace(/[\s()-]/g, '');
  if (/^\+?263/.test(p)) p = '0' + p.replace(/^\+?263/, '');
  if (!/^07\d{8}$/.test(p)) throw httpError(400, `${field}: please type a Zimbabwe mobile number, e.g. 0771 234 567.`);
  return p;
};

// One line of a spreadsheet file. A value that a spreadsheet would run as a formula is made plain text.
exports.csvLine = (values) => values.map((s) => { let v = String(s ?? ''); if (/^[=@\t\r]|^[+-](?![\d\s]+$)/.test(v)) v = `'${v}`; return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(',');
exports.decodeEntities = (s) => String(s || '')
  .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d)))
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
