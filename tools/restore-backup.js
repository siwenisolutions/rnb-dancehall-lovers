'use strict';
// Puts a nightly copy (backup.js) into an EMPTY database, for example a new Neon branch or a local one.
//   npx wrangler kv key get --binding FLAGS --remote "backup:2026-12-28" > copy.bin
//   SESSION_SECRET=... TARGET_URL=postgresql://... node tools/restore-backup.js copy.bin
// It refuses a database that already has rows, so it can never overwrite the live one.
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { Client } = require('pg');

(async () => {
  const { unlock } = require('../backup');
  const copy = JSON.parse(unlock(fs.readFileSync(process.argv[2]), process.env.SESSION_SECRET || ''));
  // db.js keeps the table definitions to itself; read them from the same file so there is one copy.
  const file = path.join(__dirname, '..', 'db.js'), m = new Module(file);
  m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(fs.readFileSync(file, 'utf8') + '\nmodule.exports.SCHEMA = SCHEMA;', file);
  const c = new Client(process.env.TARGET_URL);
  await c.connect();
  const has = await c.query("SELECT to_regclass('public.settings') AS t");
  if (has.rows[0].t && (await c.query('SELECT count(*)::int AS n FROM settings')).rows[0].n) throw new Error('That database already has data in it. Use an empty one.');
  for (const s of m.exports.statements(m.exports.SCHEMA)) await c.query(s);
  await c.query('BEGIN');
  await c.query("SET LOCAL session_replication_role = 'replica'"); // rows go in before the rows they point at
  let bad = 0;
  for (const [t, rows] of Object.entries(copy.tables)) {
    const q = `"${t.replace(/"/g, '""')}"`;
    await c.query(`DELETE FROM ${q}`);
    if (rows.length) await c.query(`INSERT INTO ${q} SELECT * FROM json_populate_recordset(NULL::${q}, $1)`, [JSON.stringify(rows)]);
    const { rows: [{ n }] } = await c.query(`SELECT count(*)::int AS n FROM ${q}`);
    if (n !== rows.length) bad++;
    console.log(`${n === rows.length ? 'ok ' : 'BAD'} ${t}: ${n} of ${rows.length}`);
    const seq = await c.query("SELECT a.attname AS col, pg_get_serial_sequence($1, a.attname) AS s FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped", [q]);
    for (const x of seq.rows) if (x.s) await c.query(`SELECT setval($1, (SELECT coalesce(max("${x.col}"), 0) + 1 FROM ${q}), false)`, [x.s]);
  }
  if (bad) { await c.query('ROLLBACK'); throw new Error(`${bad} tables did not match. Nothing was kept.`); }
  await c.query('COMMIT');
  console.log(`Copy from ${copy.at} is in place.`);
  await c.end();
})().catch((err) => { console.error(err.message); process.exit(1); });
