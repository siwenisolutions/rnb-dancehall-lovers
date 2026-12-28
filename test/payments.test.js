'use strict';
// The money path end to end on the real shop.js, with a pretend database and a
// pretend Paynow: price from our own records, card typed on Paynow's page only.
const test = require('node:test');
const assert = require('node:assert');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://x:y@localhost/z';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-that-is-at-least-32-characters-long';
const shopModule = require('../shop');
const KEY = 'test-key';

function setup(answer) {
  const routes = {}; const calls = []; const sent = [];
  const app = {}; const admin = {};
  for (const m of ['get', 'post', 'put', 'delete', 'options', 'use', 'patch']) { app[m] = (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; }; admin[m] = () => {}; }
  const order = { id: 1, ref: 'RDLABCDEF12', total_cents: 2500, pay_method: 'card', email: 'a@b.co', pay_phone: '', kind: 'merch', status: 'pending' };
  const pool = { query: async (sql, params) => {
    calls.push([sql, params]);
    if (/FROM settings/.test(sql)) return { rows: [{ key: '_shop_paynow_id', value: '1' }, { key: '_shop_methods', value: 'ecocash,innbucks,card' }], rowCount: 2 };
    if (/^SELECT id, total_cents FROM orders/.test(sql)) return { rows: [order], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  } };
  process.env.PAYNOW_INTEGRATION_KEY = KEY;
  const httpError = (s, m) => Object.assign(new Error(m), { status: s });
  const api = shopModule(app, admin, { pool, httpError, wrap: (f) => f, cleanText: (v) => String(v || ''), parseId: Number, upload: { single: () => {}, array: () => {} }, siteUrl: () => 'https://x.test', clientIp: () => '1.1.1.1', clearPublicCache() {} });
  global.fetch = async (url, o) => { sent.push([String(url), o.body]); return { text: async () => answer }; };
  return { api, routes, calls, sent, order };
}
function signed(values) { return new URLSearchParams({ ...values, hash: shopModule.hashForTest(values, KEY) }).toString(); }
const realFetch = global.fetch;
test.afterEach(() => { global.fetch = realFetch; delete process.env.PAYNOW_INTEGRATION_KEY; });

test('only cards are offered, whatever was saved before, and cash stops once cards work', async () => {
  const s = await setup('').api.shopSettings();
  assert.deepEqual(s.methods, ['card']);
  assert.equal(s.cash, false);
});
test('a card order goes to Paynow’s own card page and carries no card or phone details', async () => {
  const x = setup(signed({ status: 'Ok', browserurl: 'https://www.paynow.co.zw/Payment/Confirm/1', pollurl: 'https://www.paynow.co.zw/poll/1' }));
  await x.api.startPayment(x.order, await x.api.shopSettings());
  assert.match(x.sent[0][0], /initiatetransaction$/);
  assert.match(x.sent[0][1], /amount=25\.00/);
  assert.ok(!/phone=|method=|card/i.test(x.sent[0][1]));
  assert.ok(x.calls.some(([q, p]) => /pay_url = \$6/.test(q) && p[5] === 'https://www.paynow.co.zw/Payment/Confirm/1'));
});
test('a payment page on any other site is refused', async () => {
  const x = setup(signed({ status: 'Ok', browserurl: 'https://paynow.co.zw.evil.example/pay', pollurl: 'https://www.paynow.co.zw/poll/1' }));
  await assert.rejects(x.api.startPayment(x.order, await x.api.shopSettings()), /couldn’t check/);
});
test('an answer with a wrong signature is refused', async () => {
  const x = setup('status=Ok&browserurl=https%3A%2F%2Fwww.paynow.co.zw%2Fx&hash=ABC');
  await assert.rejects(x.api.startPayment(x.order, await x.api.shopSettings()), /couldn’t check/);
});
for (const [name, body, paid] of [
  ['a full, signed payment marks the order paid', signed({ reference: 'RDLABCDEF12', amount: '25.00', status: 'Paid' }), true],
  ['a payment for less than the order is not accepted', signed({ reference: 'RDLABCDEF12', amount: '1.00', status: 'Paid' }), false],
  ['a forged "paid" message is ignored', 'reference=RDLABCDEF12&amount=25.00&status=Paid&hash=00', false],
]) {
  test(name, async () => {
    const x = setup('');
    await x.routes['post /api/paynow/result']({ body }, { type: () => ({ send() {} }) });
    assert.equal(x.calls.some(([q, p]) => /UPDATE orders SET status = \$2/.test(q) && p[1] === 'paid'), paid);
  });
}
