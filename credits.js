'use strict';

// Account credit: money a buyer loads into their RnB account and spends on
// tickets and merch. The balance sits on the buyer's row and every change is
// also written to credit_log, so the two can always be compared.
//
// Each change is one SQL statement. Postgres locks the buyer's row while it
// runs, so two taps at the same moment can never spend the same credit twice,
// and a top-up can only ever be added once.

const MIN_TOPUP = 500;      // $5
const MAX_TOPUP = 50000;    // $500 in one go
const MAX_BALANCE = 100000; // $1000 in one account

module.exports = function credits(pool) {
  async function balance(buyerId) {
    const { rows } = await pool.query('SELECT credit_cents FROM buyers WHERE id = $1', [buyerId]);
    return rows[0] ? rows[0].credit_cents : 0;
  }

  // Pays a new order from the buyer's credit and marks it paid, together.
  // False when there isn't enough.
  async function pay(order) {
    if (!order.buyer_id || !(order.total_cents > 0)) return false;
    const r = await pool.query(
      `WITH ord AS (SELECT id FROM orders WHERE id = $2 AND status = 'pending' AND pay_method = 'credit' FOR UPDATE),
            u AS (UPDATE buyers SET credit_cents = credit_cents - $3
                   WHERE id = $1 AND credit_cents >= $3 AND EXISTS (SELECT 1 FROM ord) RETURNING id, credit_cents),
            o AS (UPDATE orders SET status = 'paid', paid_at = now(), updated_at = now(), seen = false
                   WHERE id = $2 AND EXISTS (SELECT 1 FROM u) RETURNING id)
       INSERT INTO credit_log (buyer_id, cents, balance_cents, kind, order_id, made_by)
       SELECT u.id, -$3::int, u.credit_cents, 'spend', o.id, 'buyer' FROM u, o RETURNING id`,
      [order.buyer_id, order.id, order.total_cents]);
    return r.rowCount > 0;
  }

  // Adds a paid top-up to the account. Safe to call again and again.
  async function addTopup(orderId) {
    const r = await pool.query(
      `WITH o AS (SELECT id, buyer_id, total_cents FROM orders
                   WHERE id = $1 AND kind = 'credit' AND status = 'paid' AND buyer_id IS NOT NULL
                     AND NOT EXISTS (SELECT 1 FROM credit_log WHERE order_id = $1 AND kind = 'topup') FOR UPDATE),
            u AS (UPDATE buyers b SET credit_cents = b.credit_cents + o.total_cents FROM o WHERE b.id = o.buyer_id RETURNING b.id, b.credit_cents)
       INSERT INTO credit_log (buyer_id, cents, balance_cents, kind, order_id, made_by)
       SELECT u.id, o.total_cents, u.credit_cents, 'topup', o.id, 'card' FROM u, o RETURNING id`, [orderId]);
    return r.rowCount > 0;
  }

  // Gives the credit back when an order that was paid with it is cancelled.
  async function giveBack(orderId) {
    const r = await pool.query(
      `WITH s AS (SELECT buyer_id, -cents AS cents FROM credit_log WHERE order_id = $1 AND kind = 'spend'
                     AND NOT EXISTS (SELECT 1 FROM credit_log WHERE order_id = $1 AND kind = 'refund')),
            u AS (UPDATE buyers b SET credit_cents = b.credit_cents + s.cents FROM s WHERE b.id = s.buyer_id RETURNING b.id, b.credit_cents)
       INSERT INTO credit_log (buyer_id, cents, balance_cents, kind, order_id, made_by)
       SELECT u.id, s.cents, u.credit_cents, 'refund', $1, 'system' FROM u, s RETURNING id`, [orderId]);
    return r.rowCount > 0;
  }

  // The team adds credit for cash received, or takes a mistake back off.
  async function adjust(buyerId, cents, note, by) {
    const r = await pool.query(
      `WITH u AS (UPDATE buyers SET credit_cents = credit_cents + $2
                   WHERE id = $1 AND credit_cents + $2 BETWEEN 0 AND $5 RETURNING id, credit_cents)
       INSERT INTO credit_log (buyer_id, cents, balance_cents, kind, note, made_by)
       SELECT id, $2, credit_cents, 'team', $3, $4 FROM u RETURNING balance_cents`, [buyerId, cents, note, by, MAX_BALANCE]);
    return r.rowCount ? r.rows[0].balance_cents : null;
  }

  async function history(buyerId) {
    const { rows } = await pool.query(
      `SELECT c.cents, c.balance_cents, c.kind, c.note, c.created_at, o.ref, o.items->0->>'name' AS item
         FROM credit_log c LEFT JOIN orders o ON o.id = c.order_id WHERE c.buyer_id = $1 ORDER BY c.id DESC LIMIT 50`, [buyerId]);
    return rows;
  }
  return { balance, pay, addTopup, giveBack, adjust, history, MIN_TOPUP, MAX_TOPUP, MAX_BALANCE };
};
