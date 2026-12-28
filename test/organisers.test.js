'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { orderOut } = require('../organisers');
const items = [{ id: 1, event_id: 9, product_id: null }, { id: 2, event_id: null, product_id: 5 }];
const base = { ref: 'R', name: 'Tariro Grace Moyo', pay_method: 'card', created_at: 'x' };

test('an organiser sees only their own lines of a merch order', () => {
  const o = orderOut({ ...base, kind: 'merch', status: 'sent', total_cents: 9000, items: [{ product_id: 5, name: 'Cap', qty: 2, price_cents: 1500 }, { product_id: 6, name: 'Not theirs', qty: 1, price_cents: 6000 }] }, items);
  assert.strictEqual(o.total_cents, 3000);
  assert.deepStrictEqual(o.lines, [{ item: 2, name: 'Cap', size: '', qty: 2 }]);
  assert.strictEqual(o.state, 'paid');
  assert.strictEqual(o.customer, 'Tariro M');
});

test('a ticket order counts in full and shows no contact details', () => {
  const o = orderOut({ ...base, phone: '0771', email: 'a@b.co', kind: 'ticket', event_id: 9, status: 'pending', total_cents: 6000, items: [{ name: 'General', qty: 2, price_cents: 3000 }] }, items);
  assert.strictEqual(o.total_cents, 6000);
  assert.strictEqual(o.state, 'waiting');
  assert.ok(!JSON.stringify(o).includes('0771') && !JSON.stringify(o).includes('a@b.co'));
});
