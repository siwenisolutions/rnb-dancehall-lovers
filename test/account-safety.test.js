'use strict';
const test = require('node:test');
const assert = require('node:assert');
process.env.SESSION_SECRET = 'x'.repeat(40);
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://u:p@localhost/db';
const totp = require('../totp');
const backup = require('../backup');
const news = require('../news');
const { csvLine } = require('../shared');

test('login codes match the published RFC 6238 example', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
  assert.equal(totp.codeAt(secret, 1), '287082');
  assert.equal(totp.stepOf(secret, '287082', 59000), 1);
  assert.equal(totp.stepOf(secret, '287082', 59000 + 5 * 60000), 0);
});
test('a backup opens only with the right key, and not after a change', () => {
  const file = backup.lock('{"a":1}', 'k'.repeat(40));
  assert.equal(backup.unlock(file, 'k'.repeat(40)), '{"a":1}');
  assert.ok(!file.includes('"a"'));
  assert.throws(() => backup.unlock(file, 'j'.repeat(40)));
  file[file.length - 1] ^= 1;
  assert.throws(() => backup.unlock(file, 'k'.repeat(40)));
});
test('a stop-emails link works only for the address it was made for', () => {
  const q = Object.fromEntries(new URL(news.stopLink('a@b.co', 'https://x.co')).searchParams);
  assert.equal(news.readStop(q), 'a@b.co');
  assert.equal(news.readStop({ ...q, e: Buffer.from('c@d.co').toString('base64url') }), '');
});
test('spreadsheet lines never carry a formula', () => {
  assert.equal(csvLine(['=1+1', '+263 771', 'a,b', '"q"']), `'=1+1,+263 771,"a,b","""q"""`);
});
