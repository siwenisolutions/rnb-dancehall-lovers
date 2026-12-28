'use strict';
// A copy of the whole database every night, kept for 14 days in Workers KV: a different company
// from the database, so losing one never loses both. Encrypted with a key made from SESSION_SECRET
// (keep that secret somewhere safe: without it a copy cannot be opened).
// Put one back with tools/restore-backup.js (docs/runbooks/backup-and-restore.md).
const crypto = require('crypto');
const { pool } = require('./db');

const KEEP_DAYS = 14;
const kv = () => (globalThis.__env || {}).FLAGS || null;
const keyOf = (secret) => crypto.createHash('sha256').update('backup.' + secret).digest();

function lock(text, secret) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', keyOf(secret), iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([Buffer.from('RNB1'), iv, c.getAuthTag(), body]);
}
function unlock(file, secret) {
  if (file.subarray(0, 4).toString() !== 'RNB1') throw new Error('Not one of our backups.');
  const d = crypto.createDecipheriv('aes-256-gcm', keyOf(secret), file.subarray(4, 16));
  d.setAuthTag(file.subarray(16, 32));
  return Buffer.concat([d.update(file.subarray(32)), d.final()]).toString('utf8');
}

// Every table in one read, so the copy is of one moment. Visitor counting codes are left out.
async function dump(db = pool) {
  const { rows } = await db.query("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'visit_visitors' ORDER BY 1");
  const parts = rows.map((r) => `SELECT '${r.t.replace(/'/g, "''")}'::text AS t, (SELECT coalesce(json_agg(x), '[]')::text FROM "${r.t.replace(/"/g, '""')}" x) AS d`);
  const all = await db.query(parts.join(' UNION ALL '));
  return `{"at":${JSON.stringify(new Date().toISOString())},"tables":{${all.rows.map((r) => `${JSON.stringify(r.t)}:${r.d}`).join(',')}}}`;
}

async function run() {
  const secret = process.env.SESSION_SECRET || '', store = kv();
  if (!store || secret.length < 32) return false;
  const day = new Date().toISOString().slice(0, 10);
  if (await store.get('backup-last') === day) return false;
  const file = lock(await dump(), secret);
  await store.put(`backup:${day}`, file, { expirationTtl: KEEP_DAYS * 86400, metadata: { bytes: file.length } });
  await store.put('backup-last', day);
  return file.length;
}
// For Operations: when the last copy was made.
async function last() { return kv() ? (await kv().get('backup-last')) || '' : ''; }

module.exports = { run, last, lock, unlock, dump };
