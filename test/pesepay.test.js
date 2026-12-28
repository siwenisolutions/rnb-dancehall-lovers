'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

const s = { pesepayId: 'integration-key-1234567890', pesepayKey: '0123456789abcdef0123456789abcdef' };

test('starts a payment and only believes Pesepay\'s own answer', async () => {
  let paid = 'PENDING', amount = 30, sent;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; }).on('end', () => {
      assert.equal(req.headers.authorization, s.pesepayId);
      if (req.method === 'POST') sent = pp.unseal(s.pesepayKey, JSON.parse(body).payload);
      const out = req.method === 'POST' ? { referenceNumber: 'PP-1', redirectUrl: 'https://pay.pesepay.com/x', pollUrl: 'x' }
        : { referenceNumber: 'PP-1', merchantReference: 'RDL1', transactionStatus: paid, amountDetails: { amount, currencyCode: 'USD' } };
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ payload: pp.seal(s.pesepayKey, out) }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.PESEPAY_API_URL = `http://127.0.0.1:${srv.address().port}`;
  const pp = require('../pesepay');
  const r = await pp.start(s, { ref: 'RDL1', cents: 3000, reason: 'tickets', returnUrl: 'https://a.test', resultUrl: 'https://b.test' });
  assert.deepEqual(r, { reference: 'PP-1', url: 'https://pay.pesepay.com/x' });
  assert.deepEqual(sent.amountDetails, { amount: 30, currencyCode: 'USD' });
  assert.equal((await pp.check(s, 'PP-1')).status, 'pending');
  paid = 'SUCCESS'; assert.deepEqual(await pp.check(s, 'PP-1'), { status: 'paid', cents: 3000, ref: 'RDL1' });
  paid = 'DECLINED'; assert.equal((await pp.check(s, 'PP-1')).status, 'failed');
  await assert.rejects(pp.check(s, 'PP-2'));
  srv.close();
});
test('only sends buyers to Pesepay', () => {
  const { isPesepay } = require('../pesepay');
  assert.ok(isPesepay('https://pay.pesepay.com/a')); assert.ok(!isPesepay('https://pesepay.com.evil.test/a')); assert.ok(!isPesepay('http://pay.pesepay.com/a'));
});
