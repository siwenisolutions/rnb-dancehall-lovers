'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { send, scrub, framesOf, buildEvent } = require('../sentry');

test('nothing personal goes to Sentry', () => {
  assert.strictEqual(scrub('duplicate tino.m@example.co.zw'), 'duplicate [email]');
  assert.strictEqual(scrub('call +263 77 167 4200 now'), 'call [number] now');
  assert.strictEqual(scrub('/ticket/RDL-8F3K2Q'), '/ticket/[code]');
  assert.strictEqual(scrub('/api/app/ticket-orders/T20261228AB'), '/api/app/ticket-orders/[code]');
  assert.strictEqual(scrub('/account?token=abc'), '/account');
  assert.strictEqual(scrub('/events/6'), '/events/6');
  const out = JSON.stringify(buildEvent({ source: 'api', level: 'error', message: 'bad a@b.com', page: 'GET /ticket/ABCDEF', detail: 'x a@b.com', ua: 'UA', country: 'ZW' }));
  assert.ok(!out.includes('a@b.com') && !out.includes('ABCDEF'));
});

test('stack lines become frames, newest last', () => {
  const f = framesOf('Error: x\n    at inner (worker.js:10:5)\n    at outer (https://s.co/js/a.js:2:3)');
  assert.deepStrictEqual(f.map((x) => [x.function, x.lineno]), [['outer', 2], ['inner', 10]]);
});

test('sends once a minute per error, and nothing without a DSN', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, o) => { calls.push([url, o]); return { ok: true }; });
  const e = { source: 'api', level: 'error', message: 'boom', page: 'GET /x', detail: '', ua: '', country: '' };
  delete process.env.SENTRY_DSN;
  assert.strictEqual(await send(e), false);
  process.env.SENTRY_DSN = 'https://abc@o1.ingest.de.sentry.io/42';
  assert.strictEqual(await send(e), true);
  assert.strictEqual(await send(e), false);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0][0], 'https://o1.ingest.de.sentry.io/api/42/envelope/');
  assert.strictEqual(calls[0][1].body.split('\n').length, 3);
  delete process.env.SENTRY_DSN;
});
