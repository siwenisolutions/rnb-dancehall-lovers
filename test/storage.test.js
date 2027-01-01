'use strict';
const test = require('node:test');
const assert = require('node:assert');
Object.assign(process.env, { MEDIA_BUCKET: 'b', AWS_ENDPOINT_URL_S3: 'https://s3.test', AWS_ACCESS_KEY_ID: 'a', AWS_SECRET_ACCESS_KEY: 's' });
const storage = require('../storage');
const LIST = '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>media/7/full</Key><Size>5</Size></Contents></ListBucketResult>';
const gate = () => new Response('<html>403 Forbidden</html>', { status: 403, headers: { 'Content-Type': 'text/html' } });

test('a request turned away at the door is sent again', async (t) => {
  const answers = [gate(), new Error('connection lost'), new Response(LIST)]; let n = 0;
  t.mock.method(globalThis, 'fetch', async () => { const a = answers[n++]; if (a instanceof Error) throw a; return a; });
  assert.deepStrictEqual([...(await storage.listMedia()).keys()], [7]);
  assert.strictEqual(n, 3);
});

test('a real refusal is reported at once, and a lasting one after three tries', async (t) => {
  let n = 0, make = () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403, headers: { 'Content-Type': 'application/xml' } });
  t.mock.method(globalThis, 'fetch', async () => { n++; return make(); });
  await assert.rejects(storage.listMedia(), /403/); assert.strictEqual(n, 1);
  n = 0; make = gate;
  await assert.rejects(storage.listMedia(), /403/); assert.strictEqual(n, 3);
});
