'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { stallOut, businessOut } = require('../vendors');
const stall = { id: 4, name: 'Mai Tee Foods', kind: 'Food', city: 'Harare', about: 'Sadza and grills', phone: '0771', email: 'a@b.co', notes: 'pays late', event_ids: [6, 2] };

test('a stall shows its own items and only the nights to come, and nothing private', () => {
  const o = stallOut(stall, [{ vendor_id: 4, name: 'Sadza', price_cents: 500 }, { vendor_id: 5, name: 'Not theirs', price_cents: 100 }], [6]);
  assert.deepStrictEqual(o.items, [{ name: 'Sadza', price_cents: 500 }]);
  assert.deepStrictEqual(o.event_ids, [6]);
  assert.ok(o.merch && o.tickets);
  assert.ok(!/0771|a@b\.co|pays late/.test(JSON.stringify(o)));
});
test('every approved vendor and business has a section', () => {
  const place = (o) => [o.merch, o.tickets];
  assert.deepStrictEqual(place(stallOut({ ...stall, event_ids: [] }, [], [6])), [true, false]);
  assert.deepStrictEqual(place(stallOut({ ...stall, kind: 'Ticket outlet', event_ids: [] }, [], [6])), [false, true]);
  const b = { id: 9, name: 'X', category: 'Brand', bio: '', photo: '', handle: 'x', event_ids: [], product_ids: [] };
  assert.deepStrictEqual(place(businessOut(b, [])), [true, false]);
  assert.deepStrictEqual(place(businessOut({ ...b, category: 'DJ' }, [])), [false, true]);
  assert.deepStrictEqual(place(businessOut({ ...b, category: 'DJ', product_ids: [3] }, [])), [true, true]);
});
