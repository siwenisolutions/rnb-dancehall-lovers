'use strict';
const test = require('node:test');
const assert = require('node:assert');
const mail = require('../mail');

const order = { ref: 'RDL1', kind: 'ticket', email: 'a@b.co', total_cents: 3000, items: [{ name: 'General ticket', qty: 2 }], event_title: 'Shut<b>down', event_starts: '2026-12-31T11:00:00Z', event_venue: 'Harare' };

test('a ticket email carries every code with its own QR, in Zimbabwe time, with typed text made safe', () => {
  const m = mail.orderEmail(order, [{ code: 'AAA-1', tier_name: 'General' }, { code: 'AAA-2', tier_name: 'General' }], 'https://x.test');
  assert.equal(m.attachments.length, 2);
  assert.match(m.html, /cid:ticket-2/);
  assert.match(m.html, /13:00/);
  assert.ok(!m.html.includes('Shut<b>down'));
  assert.match(m.text, /https:\/\/x\.test\/ticket\/AAA-1/);
});
test('one email per order, and a failed one can be tried again', async (t) => {
  process.env.RESEND_API_KEY = 'k';
  let mailed = false, ok = false;
  const pool = { query: async (q) => {
    if (/SET mailed_at = now/.test(q)) { if (mailed) return { rowCount: 0 }; mailed = true; return { rowCount: 1 }; }
    if (/mailed_at = NULL/.test(q)) { mailed = false; return {}; }
    return { rows: /FROM tickets/.test(q) ? [{ code: 'A' }] : [order] };
  } };
  t.mock.method(globalThis, 'fetch', async () => ({ ok, status: 500, text: async () => 'no' }));
  await assert.rejects(mail.sendOrder(pool, 1, 'https://x.test'), /500/);
  ok = true;
  assert.equal(await mail.sendOrder(pool, 1, 'https://x.test'), true);
  assert.equal(await mail.sendOrder(pool, 1, 'https://x.test'), false);
  delete process.env.RESEND_API_KEY;
  assert.equal(await mail.sendOrder(pool, 1, 'https://x.test'), false);
});
