'use strict';
const analytics = require('./analytics');
const { hourly, zimMobile, csvLine } = require('./shared');
const { PHASE_NOW } = require('./tierstock');
const pesepay = require('./pesepay');
const mail = require('./mail');
const ops = require('./ops');
const { later } = require('./db');
// Merchandise shop: products (with photos and sizes), orders, and payment
// through Paynow (EcoCash, InnBucks). Delivery within 14 days.
//
// Payment:
// - With Paynow set up (Admin → Shop → Payments), the customer's phone gets
//   the EcoCash PIN prompt, or InnBucks gives a code to approve in
//   the InnBucks app. Paynow tells us when it's paid (resulturl), and the
//   order page also asks Paynow while the customer waits.
// - Without Paynow, the order is saved and the customer sees the shop's own
//   payment instructions (e.g. "Send to EcoCash 077…"); the admin marks the
//   order paid by hand.

const crypto = require('crypto');
const express = require('express');
const security = require('./security');
const audit = require('./audit');
const makeCredits = require('./credits');

// Cards are typed on Paynow's own page, never on ours, so no card number ever reaches this server.
const PAYNOW_CARD = process.env.PAYNOW_CARD_URL || 'https://www.paynow.co.zw/interface/initiatetransaction';
const PAYNOW_INIT = process.env.PAYNOW_INIT_URL || 'https://www.paynow.co.zw/interface/remotetransaction';
const METHODS = { ecocash: 'EcoCash', onemoney: 'OneMoney', innbucks: 'InnBucks', omari: "O'mari", zimswitch: 'ZimSwitch', card: 'Visa / Mastercard', credit: 'Account credit', cash: 'Cash' };
const PAY_METHODS = [
  { id: 'card', name: 'Visa / Mastercard', kind: 'card', hint: 'You type your card on the secure payment page' },
];
// What buyers can choose. The client takes cards only, from any country; the
// other names in METHODS stay so that older orders still show how they were paid.
const ACCEPTED = ['card'];
// Paying in cash: the order is saved as pending and only becomes paid (and a
// ticket only becomes valid) when the admin confirms the money at the door.
const CASH = 'cash';
const CASH_METHOD = { id: CASH, name: 'Pay in cash', kind: 'cash', hint: 'Pay at the door or on delivery - we confirm the money first' };
const STATUSES = ['pending', 'paid', 'failed', 'cancelled', 'sent', 'delivered'];
const MAX_LINES = 10;
const MAX_QTY = 20;

module.exports = function shop(app, admin, d) {
  const { pool, insertMedia, forgetMediaFiles, processImage, assertRoomFor, httpError, wrap, cleanText, parseId, upload, siteUrl, clearPublicCache, currentBuyer, currentAppBuyer } = d;

  const credits = makeCredits(pool);

  // ---------- settings ----------
  const SETTINGS = ['shop_pesepay_id', 'shop_pesepay_key', 'shop_paynow_id', 'shop_paynow_key', 'shop_paynow_email', 'shop_manual_pay', 'shop_methods', 'shop_open', 'shop_cash'];
  async function shopSettings() {
    const { rows } = await pool.query('SELECT key, value FROM settings WHERE key = ANY($1)', [SETTINGS.map((k) => `_${k}`)]);
    const s = {};
    for (const r of rows) s[r.key.slice(1)] = r.value;
    const methods = (s.shop_methods || 'card').split(',').filter((m) => ACCEPTED.includes(m));
    // The key saved from the admin panel is stored encrypted (security.js).
    const savedKey = s.shop_paynow_key ? await security.decryptSecret(s.shop_paynow_key) : '';
    const paynowId = s.shop_paynow_id || process.env.PAYNOW_INTEGRATION_ID || '';
    const paynowKey = savedKey || process.env.PAYNOW_INTEGRATION_KEY || '';
    const pesepayId = s.shop_pesepay_id || '', pesepayKey = s.shop_pesepay_key ? await security.decryptSecret(s.shop_pesepay_key) : '';
    // The payment company in use: Pesepay when its keys are saved, otherwise Paynow.
    const gateway = pesepayId && pesepay.KEY_OK(pesepayKey) ? 'pesepay' : paynowId && paynowKey ? 'paynow' : '';
    return {
      gateway,
      online: !!gateway,
      pesepayId,
      pesepayKey,
      paynowId,
      paynowKey,
      paynowEmail: s.shop_paynow_email || process.env.PAYNOW_AUTH_EMAIL || '',
      manual: s.shop_manual_pay || '',
      methods: methods.length ? methods : ['card'],
      open: s.shop_open !== 'no',
      // Cash reservations only fill the gap until card payments are connected.
      cash: s.shop_cash !== 'no' && !gateway,
    };
  }
  // The app sends the buyer's signed token as a Bearer header (same account as
  // the website cookie), so app orders can attach to buyer_id without Turnstile.
  function appCors(req, res, next) {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  }

  // ---------- Paynow ----------
  function hash(values, key) {
    let str = '';
    for (const [k, v] of Object.entries(values)) if (k.toLowerCase() !== 'hash') str += v;
    return crypto.createHash('sha512').update(str + key, 'utf8').digest('hex').toUpperCase();
  }
  function parseReply(text) {
    const out = {};
    const read = (v) => { try { return decodeURIComponent(v.replace(/\+/g, ' ')); } catch { return ''; } }; // not from Paynow: its hash will not match
    for (const pair of String(text || '').split('&')) {
      if (!pair) continue;
      const i = pair.indexOf('=');
      out[read(i < 0 ? pair : pair.slice(0, i)).toLowerCase()] = read(i < 0 ? '' : pair.slice(i + 1));
    }
    return out;
  }
  function verify(values, key) {
    // Paynow's hash covers its fields in the order it sent them.
    if (!values.hash || !key) return false;
    const got = Buffer.from(String(values.hash).toUpperCase());
    const want = Buffer.from(hash(values, key));
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }
  // Paynow's poll address comes in Paynow's (hash-checked) answer; still,
  // the server only ever calls Paynow itself with it.
  function paynowAddress(url) {
    try {
      const u = new URL(url);
      const init = new URL(PAYNOW_INIT);
      return (u.protocol === 'https:' && /(^|\.)paynow\.co\.zw$/i.test(u.hostname)) || u.host === init.host;
    } catch {
      return false;
    }
  }
  // The amount Paynow says was paid must cover the order.
  function paidEnough(reply, order) {
    const paid = Math.round(parseFloat(reply.amount) * 100);
    return Number.isFinite(paid) && paid >= order.total_cents;
  }
  async function paynowPost(url, fields) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
      signal: AbortSignal.timeout(30000),
    });
    return res.text();
  }
  // Paynow's statuses → ours.
  function mapStatus(s) {
    const v = String(s || '').toLowerCase();
    if (['paid', 'awaiting delivery', 'delivered'].includes(v)) return 'paid';
    if (['cancelled', 'failed', 'disputed', 'refunded'].includes(v)) return v === 'cancelled' ? 'cancelled' : 'failed';
    return 'pending';
  }

  function returnUrl(order) {
    return order.kind === 'credit' ? `${siteUrl()}/account?credit=${order.ref}` : order.kind === 'ticket' && order.event_id
      ? `${siteUrl()}/events/${order.event_id}?order=${order.ref}`
      : `${siteUrl()}/shop?order=${order.ref}`;
  }
  async function startPesepay(order, s) {
    let r;
    try {
      r = await pesepay.start(s, { ref: order.ref, cents: order.total_cents, returnUrl: returnUrl(order), resultUrl: `${siteUrl()}/api/pesepay/result`,
        reason: `RnB Dancehall Lovers ${order.kind === 'credit' ? 'credit' : order.kind === 'ticket' ? 'tickets' : 'merch'} ${order.ref}` });
    } catch (err) {
      security.log('pesepay_start_failed', { order: order.ref, message: String(err.message).slice(0, 120) });
      if (!err.refused) throw httpError(502, 'We couldn’t reach the payment service. Please try again in a minute.');
      await pool.query("UPDATE orders SET status = 'failed', error = $2, updated_at = now() WHERE id = $1", [order.id, String(err.message).slice(0, 300)]);
      throw httpError(400, 'The payment could not start. Please try again or contact us.');
    }
    security.log('payment_started', { order: order.ref, method: order.pay_method, cents: order.total_cents });
    await pool.query("UPDATE orders SET paynow_poll_url = 'pesepay', paynow_ref = $2, pay_url = $3, updated_at = now() WHERE id = $1", [order.id, r.reference, r.url]);
  }

  async function startPayment(order, s) {
    if (s.gateway === 'pesepay') return startPesepay(order, s);
    const fields = {
      id: s.paynowId,
      reference: order.ref,
      amount: (order.total_cents / 100).toFixed(2),
      additionalinfo: order.kind === 'credit' ? 'RnB-Dancehall-Lovers-credit' : order.kind === 'ticket' ? 'RnB-Dancehall-Lovers-tickets' : 'RnB-Dancehall-Lovers-merch',
      returnurl: returnUrl(order),
      resulturl: `${siteUrl()}/api/paynow/result`,
      authemail: s.paynowEmail || order.email,
      phone: order.pay_phone,
      method: order.pay_method,
      status: 'Message',
    };
    const card = order.pay_method === 'card';
    if (card) { delete fields.phone; delete fields.method; if (!fields.authemail) delete fields.authemail; }
    fields.hash = hash(fields, s.paynowKey);
    let reply;
    try {
      reply = parseReply(await paynowPost(card ? PAYNOW_CARD : PAYNOW_INIT, fields));
    } catch (err) {
      throw httpError(502, 'We couldn’t reach the payment service. Please try again in a minute.');
    }
    if (String(reply.status).toLowerCase() !== 'ok') {
      const msg = reply.error || 'The payment could not be started.';
      await pool.query("UPDATE orders SET status = 'failed', error = $2, updated_at = now() WHERE id = $1", [order.id, msg.slice(0, 300)]);
      throw httpError(400, `Payment could not start: ${msg}`);
    }
    if (!verify(reply, s.paynowKey)) {
      security.log('paynow_bad_hash', { where: 'start', order: order.ref });
      throw httpError(502, 'The payment service sent an answer we couldn’t check. Please try again.');
    }
    if (reply.pollurl && !paynowAddress(reply.pollurl)) {
      security.log('paynow_bad_pollurl', { order: order.ref });
      throw httpError(502, 'The payment service sent an answer we couldn’t check. Please try again.');
    }
    // The buyer is only ever sent to Paynow itself.
    if (card && !paynowAddress(reply.browserurl || '')) {
      security.log('paynow_bad_browserurl', { order: order.ref });
      throw httpError(502, 'The payment service sent an answer we couldn’t check. Please try again.');
    }
    security.log('payment_started', { order: order.ref, method: order.pay_method, cents: order.total_cents });
    await pool.query(
      `UPDATE orders SET paynow_poll_url = $2, paynow_ref = $3, auth_code = $4, auth_expires = $5, pay_url = $6, updated_at = now() WHERE id = $1`,
      [order.id, reply.pollurl || null, reply.paynowreference || null, reply.authorizationcode || null, reply.authorizationexpires || null, card ? reply.browserurl : null]);
  }

  // Returns true when the order changed. A paid order never goes back to
  // pending or cancelled, and a repeated "paid" message changes nothing.
  // Ticket orders (kind = 'ticket') also move their entry codes: paid marks
  // them sold, cancelled/failed hands reserved ones back to the pool.
  async function syncTickets(orderId, status) {
    if (status === 'paid') {
      await credits.addTopup(orderId);
      await pool.query("UPDATE tickets SET status = 'sold', sold_at = COALESCE(sold_at, now()) WHERE order_id = $1 AND status = 'reserved'", [orderId]);
      // Paid after its tickets had gone back on sale: the buyer has none, so the team must hear about it.
      const none = await pool.query("SELECT ref FROM orders o WHERE id = $1 AND kind = 'ticket' AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.order_id = o.id)", [orderId]);
      if (none.rowCount) await ops.reportInBackground({ source: 'api', message: `Order ${none.rows[0].ref} is paid but has no tickets. Give the buyer tickets or a refund.`, page: 'payments' });
      // The tickets or receipt by email. A failed email never undoes a payment: it is reported and the order stays paid.
      analytics.paid((await pool.query('SELECT ref, kind, pay_method, total_cents, channel FROM orders WHERE id = $1', [orderId])).rows[0]);
      later(mail.sendOrder(pool, orderId, siteUrl()).catch((err) => ops.reportInBackground({ source: 'api', message: `Order email failed: ${err.message}`, page: 'order email' })));
    } else if (status === 'cancelled' || status === 'failed') {
      await credits.giveBack(orderId);
      await pool.query("UPDATE tickets SET status = 'available', order_id = NULL, buyer_name = '', buyer_phone = '', buyer_email = '' WHERE order_id = $1 AND status = 'reserved'", [orderId]);
      await pool.query("UPDATE tickets SET status = 'void' WHERE order_id = $1 AND status = 'sold'", [orderId]);
    }
  }
  // Money for an order that was already cancelled: nothing is changed by itself, the team is told (Operations).
  async function paidTooLate(id) {
    const { rows } = await pool.query("SELECT ref FROM orders WHERE id = $1 AND status = 'cancelled'", [id]);
    if (rows.length) await ops.reportInBackground({ source: 'api', message: `Payment arrived for cancelled order ${rows[0].ref}. Refund it or mark it paid.`, page: 'payments' });
  }
  async function setPaid(id, status, paynowRef) {
    const r = await pool.query(
      `UPDATE orders SET status = $2, paynow_ref = COALESCE($3, paynow_ref), updated_at = now(),
              paid_at = CASE WHEN $2 = 'paid' AND paid_at IS NULL THEN now() ELSE paid_at END, seen = CASE WHEN $2 = 'paid' THEN false ELSE seen END
        WHERE id = $1 AND (status = 'pending' OR (status = 'failed' AND $2 = 'paid'))`, [id, status, paynowRef || null]);
    if (!r.rowCount && status === 'paid') await paidTooLate(id);
    if (r.rowCount > 0) await syncTickets(id, status).catch((err) => console.warn('[tickets] sync failed:', err.message));
    return r.rowCount > 0;
  }

  // Takes an order's total from the buyer's credit. When it can't, the order is
  // closed and nothing is taken.
  async function payWithCredit(order) {
    if (await credits.pay(order)) {
      await syncTickets(order.id, 'paid');
      security.log('payment_status', { order: order.ref, status: 'paid', via: 'credit' });
      return;
    }
    await setPaid(order.id, 'failed');
    throw httpError(400, 'You don’t have enough credit for this. Add credit in your account, or pay by card.');
  }

  // Ask Pesepay itself. Only its own answer, for the right order and the full amount, counts as paid.
  async function pollPesepay(order, s) {
    if (!s.pesepayId || !order.paynow_ref) return order;
    try {
      const r = await pesepay.check(s, order.paynow_ref);
      if (r.status === 'pending') return order;
      if (r.ref !== order.ref || (r.status === 'paid' && r.cents < order.total_cents)) {
        security.log('pesepay_mismatch', { order: order.ref, cents: order.total_cents, paid: r.cents });
        return order;
      }
      if (await setPaid(order.id, r.status)) security.log('payment_status', { order: order.ref, status: r.status, via: 'pesepay' });
      return (await pool.query('SELECT * FROM orders WHERE id = $1', [order.id])).rows[0];
    } catch (err) {
      console.warn(`[shop] pesepay ${order.ref}: ${err.message}`);
      return order;
    }
  }

  // Ask the payment company how a pending order is doing (at most every 4 seconds per order).
  const lastPoll = new Map();
  async function poll(order) {
    const viaPesepay = order.paynow_poll_url === 'pesepay';
    if (order.status !== 'pending' || !order.paynow_poll_url || !(viaPesepay || paynowAddress(order.paynow_poll_url))) return order;
    const now = Date.now();
    if (now - (lastPoll.get(order.id) || 0) < 4000) return order;
    lastPoll.set(order.id, now);
    const s = await shopSettings();
    if (viaPesepay) return pollPesepay(order, s);
    if (!s.paynowKey) return order;
    try {
      const reply = parseReply(await paynowPost(order.paynow_poll_url, {}));
      if (!verify(reply, s.paynowKey) || reply.reference !== order.ref) {
        security.log('paynow_bad_hash', { where: 'poll', order: order.ref });
        return order;
      }
      const status = mapStatus(reply.status);
      if (status === 'paid' && !paidEnough(reply, order)) {
        security.log('paynow_short_payment', { order: order.ref, paid: reply.amount, cents: order.total_cents });
        return order;
      }
      if (status !== 'pending') {
        if (await setPaid(order.id, status, reply.paynowreference)) security.log('payment_status', { order: order.ref, status, via: 'poll' });
        return (await pool.query('SELECT * FROM orders WHERE id = $1', [order.id])).rows[0];
      }
    } catch (err) {
      console.warn(`[shop] poll ${order.ref}: ${err.message}`);
    }
    return order;
  }

  // ---------- public ----------
  // Shop filter groups (keys are stored on the product; names are shown).
  const CATEGORIES = { clothing: 'Clothing', headwear: 'Caps & hats', accessories: 'Accessories', drinkware: 'Cups & bottles' };
  const productCols = `p.id, p.name, p.description, p.price_cents, p.sizes, p.active, p.sort, p.category, p.in_stock, p.created_at,
    ARRAY(SELECT m.id FROM media m WHERE m.product_id = p.id ORDER BY m.created_at, m.id) AS photo_ids`;
  function sizesOf(p) { return String(p.sizes || '').split(/\n|,/).map((x) => x.trim()).filter(Boolean); }
  function publicProduct(p) {
    return { id: p.id, name: p.name, description: p.description, price_cents: p.price_cents, sizes: sizesOf(p), photo_ids: p.photo_ids,
      category: CATEGORIES[p.category] ? p.category : '', in_stock: p.in_stock !== false, created_at: p.created_at };
  }

  app.get('/api/shop', wrap(async (req, res) => {
    const s = await shopSettings();
    const { rows } = await pool.query(`SELECT ${productCols} FROM products p WHERE p.active ORDER BY p.sort, p.id`);
    const banner = await pool.query("SELECT id FROM media WHERE category = 'site' AND slot = 'shop' AND mime LIKE 'image/%' ORDER BY created_at, id LIMIT 5");
    res.json({
      open: s.open,
      banner: banner.rows.map((r) => r.id),
      products: rows.map(publicProduct),
      categories: CATEGORIES,
      methods: s.methods.map((m) => ({ id: m, name: METHODS[m] })),
      pay_methods: PAY_METHODS,
      cash: s.cash,
      online: s.online,
    });
  }));

  const ordersBody = express.json({ limit: '20kb' });
  const limited = hourly();
  const limitOrders = (ip) => limited(ip, 15);
  const cleanPhone = (v, field) => zimMobile(v, field, httpError);

  app.options('/api/orders', appCors);
  app.post('/api/orders', appCors, ordersBody, wrap(async (req, res) => {
    const ip = d.clientIp(req);
    const bearer = /^Bearer\s+\S+/i.test(req.get('authorization') || '');
    const appBuyer = bearer && currentAppBuyer ? await currentAppBuyer(req) : null;
    if (bearer && !appBuyer) throw httpError(401, 'Please log in.');
    if (!bearer && security.crossSite(req)) throw httpError(403, 'Request blocked.');
    if (limitOrders(ip) || await security.limited('orders', ip)) {
      security.log('orders_rate_limited', { ip });
      throw httpError(429, 'Too many orders from this phone. Please try again later.');
    }
    if (!bearer && !await security.turnstile(req, 'checkout', { ip, failOpen: true })) throw httpError(403, security.TURNSTILE_MESSAGE);
    const b = req.body || {};
    // A reservation: the buyer wants items that have no price yet (POA). It is
    // saved like an order, but nothing is charged now, we confirm the amount
    // with them on WhatsApp first.
    const reserve = b.reserve === true;
    const s = await shopSettings();
    if (!s.open) throw httpError(400, 'The shop is closed at the moment.');
    const lines = Array.isArray(b.items) ? b.items.slice(0, MAX_LINES + 1) : [];
    if (!lines.length) throw httpError(400, 'Your bag is empty.');
    if (lines.length > MAX_LINES) throw httpError(400, `Please order at most ${MAX_LINES} different items at a time.`);
    const ids = [...new Set(lines.map((l) => parseInt(l.product_id, 10)).filter((n) => n > 0))];
    const { rows } = await pool.query('SELECT id, name, price_cents, sizes, in_stock FROM products WHERE active AND id = ANY($1::int[])', [ids]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const items = [];
    for (const l of lines) {
      const p = byId.get(parseInt(l.product_id, 10));
      if (!p) throw httpError(400, 'One of the items is no longer available. Please remove it from your bag.');
      if (!(p.price_cents > 0) && !reserve) throw httpError(400, `${p.name} isn't on sale yet (price on request). Please remove it from your bag.`);
      if (p.in_stock === false) throw httpError(400, `${p.name} has just sold out. Please remove it from your bag.`);
      const sizes = sizesOf(p);
      const size = String(l.size || '').trim();
      if (sizes.length && !sizes.includes(size)) throw httpError(400, `Choose a size for ${p.name}.`);
      const qty = parseInt(l.qty, 10);
      if (!(qty >= 1 && qty <= MAX_QTY)) throw httpError(400, `Quantity for ${p.name} must be between 1 and ${MAX_QTY}.`);
      items.push({ product_id: p.id, name: p.name, size: sizes.length ? size : '', qty, price_cents: p.price_cents > 0 ? p.price_cents : 0 });
    }
    const total = items.reduce((n, i) => n + i.price_cents * i.qty, 0);
    const name = cleanText(b.name, 120, 'Name');
    if (!name) throw httpError(400, 'Please type your name.');
    const phone = cleanPhone(b.phone, 'Phone');
    const email = cleanText(b.email, 200, 'Email');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'That email address looks wrong.');
    const city = cleanText(b.city, 100, 'City');
    const address = cleanText(b.address, 500, 'Delivery address');
    if (!reserve && (!city || !address)) throw httpError(400, 'Please type your city and delivery address.');
    const note = cleanText(b.note, 500, 'Note');
    const online = s.online && !reserve;
    const method = String(b.method || '');
    const test = method === 'test';
    if (reserve) throw httpError(400, 'This item has no price yet. It can be bought as soon as the price is set.');
    if (!online && !['test', 'credit'].includes(method)) throw httpError(409, 'Card payments are not open yet, so nothing was ordered. Please check back soon.');
    if (test && !(await d.currentAdmin(req))) throw httpError(403, 'The practice card is only for staff who are logged in to the CRM.');
    const cash = method === 'cash';
    const credit = method === 'credit' && !reserve;
    if (cash && online) throw httpError(400, 'Please pay with your Visa or Mastercard.');
    // Cash is always offered (pay on delivery / at pickup); the Paynow methods
    // only when online payments are set up.
    if (online && !cash && !credit && !test && !s.methods.includes(method)) throw httpError(400, 'Choose how you want to pay.');
    const payPhone = online && !cash && !credit && !test && method !== 'card' ? cleanPhone(b.pay_phone || phone, `${METHODS[method]} number`) : '';
    if (online && !cash && !credit && !test && !email && s.gateway === 'paynow' && !s.paynowEmail) throw httpError(400, 'Please type your email address for the payment receipt.');

    const buyer = appBuyer || (currentBuyer ? await currentBuyer(req) : null);
    // 16 hex characters (64 bits), same reasoning as ticket orders: the
    // reference is the key to the order page, so it must not be guessable.
    const ref = `RDL${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    if (credit && (!buyer || await credits.balance(buyer.id) < total)) throw httpError(400, buyer ? 'You don’t have enough credit for this. Add credit in your account, or pay by card.' : 'Please log in to pay with your credit.');
    const payMethod = reserve ? 'reserve' : test ? 'test' : credit ? 'credit' : cash ? 'cash' : online ? method : 'manual';
    const ins = await pool.query(
      `INSERT INTO orders (ref, name, phone, email, city, address, note, items, total_cents, pay_method, pay_phone, buyer_id, channel)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
      [ref, name, phone, email, city, address, note, JSON.stringify(items), total, payMethod, payPhone, buyer ? buyer.id : null, appBuyer ? 'app' : 'web']);
    analytics.started(ins.rows[0]);
    // A logged-in buyer's account keeps the latest delivery details, so the
    // next order (any device) is already filled in.
    if (buyer) {
      await pool.query(
        // Never the email: that is the login, and it changes only on the account page, with the password.
        `UPDATE buyers SET name = $2, phone = $3, city = $4, address = $5 WHERE id = $1`,
        [buyer.id, name, phone, city, address]);
    }
    const order = ins.rows[0];
    security.log('order_created', { order: ref, cents: total, lines: items.length, method: payMethod, ip });
    audit.log(appBuyer ? 'app' : 'web', 'order', (buyer && (buyer.email || buyer.name)) || email || name,
      `${ref} · ${items.length} item${items.length === 1 ? '' : 's'} · $${(total / 100).toFixed(2)}`);
    if (credit) await payWithCredit(order);
    else if (test && !reserve) await setPaid(order.id, 'paid');
    else if (online && !cash) await startPayment(order, s);
    res.status(201).json(await orderView(ref));
  }));

  function maskPhone(p) {
    const v = String(p || '');
    return v.length > 6 ? `${v.slice(0, 4)}•••${v.slice(-3)}` : v;
  }

  async function orderView(ref) {
    const { rows } = await pool.query("SELECT * FROM orders WHERE ref = $1 AND kind = 'merch'", [ref]);
    if (!rows.length) throw httpError(404, 'Order not found.');
    const o = await poll(rows[0]);
    const s = await shopSettings();
    return {
      ref: o.ref, status: o.status, total_cents: o.total_cents, items: o.items, name: o.name,
      // Anyone with the order link sees this page: only part of the number is shown.
      pay_method: o.pay_method, method_name: METHODS[o.pay_method] || (o.pay_method === 'test' ? 'Practice card' : 'Card'), test: o.pay_method === 'test', pay_phone: maskPhone(o.pay_phone),
      auth_code: o.status === 'pending' ? o.auth_code : null, auth_expires: o.status === 'pending' ? o.auth_expires : null,
      pay_url: o.status === 'pending' ? o.pay_url || null : null,
      manual: o.pay_method === 'manual' ? s.manual : '', reserve: o.pay_method === 'reserve', cash: o.pay_method === 'cash',
      error: o.status === 'failed' ? o.error : null,
      created_at: o.created_at,
    };
  }

  // The order reference has 8 random characters, so it can't be guessed.
  app.get('/api/orders/:ref', wrap(async (req, res) => {
    const ref = String(req.params.ref || '');
    // The order page checks every 5 seconds; guessing order numbers needs far more.
    if (await security.limited('lookup', d.clientIp(req))) {
      security.log('order_lookup_rate_limited', { ip: d.clientIp(req) });
      throw httpError(429, 'Too many requests. Please wait a minute and refresh.');
    }
    if (!/^RDL[0-9A-F]{8,64}$/.test(ref)) throw httpError(404, 'Order not found.');
    res.set('Cache-Control', 'no-store');
    res.json(await orderView(ref));
  }));

  // ---------- account credit ----------
  app.get('/api/buyer/credits', wrap(async (req, res) => {
    const buyer = await currentBuyer(req);
    if (!buyer) throw httpError(401, 'Please log in.');
    res.set('Cache-Control', 'no-store');
    // Coming back from the card page: check that payment straight away.
    const waiting = await pool.query("SELECT * FROM orders WHERE buyer_id = $1 AND kind = 'credit' AND status = 'pending' AND created_at > now() - interval '1 day' ORDER BY id DESC LIMIT 1", [buyer.id]);
    if (waiting.rowCount) await poll(waiting.rows[0]);
    const s = await shopSettings();
    res.json({ balance_cents: await credits.balance(buyer.id), history: await credits.history(buyer.id), cards: s.online,
      min_cents: credits.MIN_TOPUP, max_cents: credits.MAX_TOPUP, max_balance_cents: credits.MAX_BALANCE });
  }));
  app.post('/api/buyer/credits/topup', express.json({ limit: '5kb' }), wrap(async (req, res) => {
    const ip = d.clientIp(req);
    if (security.crossSite(req)) throw httpError(403, 'Request blocked.');
    const buyer = await currentBuyer(req);
    if (!buyer) throw httpError(401, 'Please log in.');
    if (await security.limited('orders', ip)) throw httpError(429, 'Too many tries. Please wait a few minutes.');
    const cents = Number((req.body || {}).cents);
    if (!Number.isInteger(cents) || cents < credits.MIN_TOPUP || cents > credits.MAX_TOPUP) throw httpError(400, `Choose an amount between $${credits.MIN_TOPUP / 100} and $${credits.MAX_TOPUP / 100}.`);
    if (await credits.balance(buyer.id) + cents > credits.MAX_BALANCE) throw httpError(400, `An account can hold up to $${credits.MAX_BALANCE / 100}.`);
    const s = await shopSettings();
    if (!s.online) throw httpError(400, 'Card payments are not open yet. The R&B team can add credit for you.');
    const ref = `RDL${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    const ins = await pool.query(
      `INSERT INTO orders (ref, kind, name, phone, email, items, total_cents, pay_method, buyer_id, channel)
       VALUES ($1, 'credit', $2, $3, $4, $5, $6, 'card', $7, 'web') RETURNING *`,
      [ref, buyer.name || 'Account', buyer.phone || '', buyer.email, JSON.stringify([{ name: 'Account credit', qty: 1, price_cents: cents }]), cents, buyer.id]);
    await startPayment(ins.rows[0], s);
    const o = await pool.query('SELECT pay_url FROM orders WHERE id = $1', [ins.rows[0].id]);
    security.log('credit_topup_started', { ip, buyer: buyer.id, cents });
    res.status(201).json({ ref, pay_url: o.rows[0].pay_url });
  }));
  // The team adds credit for money received another way, or corrects a mistake.
  admin.post('/accounts/:id/credit', wrap(async (req, res) => {
    const b = req.body || {}; const cents = Number(b.cents);
    if (!Number.isInteger(cents) || cents === 0 || Math.abs(cents) > credits.MAX_TOPUP) throw httpError(400, `Type an amount up to $${credits.MAX_TOPUP / 100}.`);
    const note = cleanText(b.note, 200, 'Reason');
    if (!note) throw httpError(400, 'Please write a reason, for example "Paid cash at the door".');
    const left = await credits.adjust(parseId(req.params.id), cents, note, (req.admin && req.admin.email) || 'team');
    if (left === null) throw httpError(400, `That would take the balance below zero or above $${credits.MAX_BALANCE / 100}.`);
    audit.log('admin', 'credit_changed', '#' + parseId(req.params.id), `${cents > 0 ? '+' : '-'}$${(Math.abs(cents) / 100).toFixed(2)} · ${note}`);
    res.json({ balance_cents: left });
  }));

  // Pesepay's message that something changed. It is only a nudge: we ask Pesepay ourselves.
  app.post('/api/pesepay/result', express.text({ type: '*/*', limit: '20kb' }), wrap(async (req, res) => {
    const s = await shopSettings();
    let reference = '';
    try {
      let b = JSON.parse(req.body || '{}');
      if (b.payload && s.pesepayKey) b = pesepay.unseal(s.pesepayKey, b.payload);
      reference = String(b.referenceNumber || '').slice(0, 80);
    } catch { /* not from Pesepay */ }
    if (reference) {
      const { rows } = await pool.query("SELECT * FROM orders WHERE paynow_ref = $1 AND paynow_poll_url = 'pesepay' AND status = 'pending'", [reference]);
      if (rows.length) await poll(rows[0]);
    }
    res.json({ ok: true });
  }));

  // Paynow's status update for an order. The update is saved before Paynow
  // gets its answer: on Workers, work left running after the answer has gone
  // out can be stopped, which used to drop these updates.
  app.post('/api/paynow/result', express.text({ type: '*/*', limit: '10kb' }), wrap(async (req, res) => {
    const done = () => res.type('text').send('ok'); // Paynow only needs to know the message arrived
    const s = await shopSettings();
    const reply = parseReply(req.body);
    if (!s.paynowKey || !verify(reply, s.paynowKey)) {
      security.log('paynow_bad_hash', { where: 'result', ip: d.clientIp(req), reference: String(reply.reference || '').slice(0, 20) });
      return done();
    }
    const { rows } = await pool.query('SELECT id, total_cents FROM orders WHERE ref = $1', [reply.reference]);
    if (!rows.length) {
      security.log('paynow_unknown_order', { reference: String(reply.reference || '').slice(0, 20) });
      return done();
    }
    const status = mapStatus(reply.status);
    if (status === 'paid' && !paidEnough(reply, rows[0])) {
      security.log('paynow_short_payment', { order: reply.reference, paid: reply.amount, cents: rows[0].total_cents });
      return done();
    }
    if (status !== 'pending' && await setPaid(rows[0].id, status, reply.paynowreference)) {
      security.log('payment_status', { order: reply.reference, status, via: 'result' });
    }
    done();
  }));

  // ---------- admin: products ----------
  function productFromBody(b) {
    const name = cleanText(b.name, 120, 'Name');
    if (!name) throw httpError(400, 'Give the item a name.');
    // Empty price = "Price on request": the item shows in the shop but can't be ordered yet.
    const rawPrice = String(b.price == null ? '' : b.price).trim();
    let price = null;
    if (rawPrice) {
      price = Math.round(parseFloat(rawPrice.replace(/[^0-9.]/g, '')) * 100);
      if (!(price > 0)) throw httpError(400, 'Type a price, e.g. 25 or 12.50, or leave it empty for "Price on request".');
      if (price >= 100000000) throw httpError(400, 'That price is too high.');
    }
    const sizes = security.stripHidden(String(b.sizes || '')).split(/\n|,/).map((x) => x.trim().slice(0, 20)).filter(Boolean).slice(0, 15).join('\n');
    const category = CATEGORIES[b.category] ? b.category : '';
    const inStock = b.in_stock !== false && b.in_stock !== 'false';
    return { name, description: cleanText(b.description, 2000, 'Description'), price, sizes, active: b.active !== false && b.active !== 'false', category, inStock };
  }
  admin.get('/shop', wrap(async (req, res) => {
    const s = await shopSettings();
    const p = await pool.query(
      `SELECT ${productCols},
              COALESCE(sold.qty, 0)::int AS sold_qty,
              COALESCE(sold.cents, 0)::bigint AS sold_cents
         FROM products p
         LEFT JOIN (
           SELECT (it->>'product_id')::int AS pid,
                  sum((it->>'qty')::int)::int AS qty,
                  sum((it->>'qty')::int * COALESCE((it->>'price_cents')::int, 0))::bigint AS cents
             FROM orders o, jsonb_array_elements(o.items) it
            WHERE o.status IN ('paid', 'sent', 'delivered') AND o.pay_method <> 'test'
            GROUP BY 1
         ) sold ON sold.pid = p.id
        ORDER BY p.sort, p.id`);
    res.json({
      products: p.rows.map((r) => ({ ...publicProduct(r), active: r.active, sizes_text: r.sizes, sold_qty: r.sold_qty, sold_cents: Number(r.sold_cents) || 0 })),
      settings: {
        paynow_id: s.paynowId, paynow_key_set: !!s.paynowKey, paynow_email: s.paynowEmail,
        manual: s.manual, methods: s.methods, open: s.open, online: s.online, gateway: s.gateway,
        pesepay_id: s.pesepayId, pesepay_key_set: !!s.pesepayKey,
        result_url: `${siteUrl()}/api/paynow/result`,
      },
    });
  }));
  admin.post('/shop/products', wrap(async (req, res) => {
    const p = productFromBody(req.body || {});
    const { rows } = await pool.query(
      `INSERT INTO products (name, description, price_cents, sizes, active, category, in_stock, sort)
       VALUES ($1, $2, $3, $4, $5, $6, $7, (SELECT COALESCE(max(sort), 0) + 1 FROM products)) RETURNING id`,
      [p.name, p.description, p.price, p.sizes, p.active, p.category, p.inStock]);
    res.status(201).json({ id: rows[0].id });
  }));
  admin.put('/shop/products/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const p = productFromBody(req.body || {});
    const r = await pool.query('UPDATE products SET name = $1, description = $2, price_cents = $3, sizes = $4, active = $5, category = $6, in_stock = $7 WHERE id = $8',
      [p.name, p.description, p.price, p.sizes, p.active, p.category, p.inStock, id]);
    if (!r.rowCount) throw httpError(404, 'Item not found.');
    res.json({ ok: true });
  }));
  admin.delete('/shop/products/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const photos = await pool.query('SELECT id FROM media WHERE product_id = $1', [id]);
    const r = await pool.query('DELETE FROM products WHERE id = $1', [id]);
    if (!r.rowCount) throw httpError(404, 'Item not found.');
    photos.rows.forEach((m) => forgetMediaFiles(m.id));
    res.json({ ok: true });
  }));
  admin.post('/shop/products/:id/photos', upload.array('photos', 10), wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const files = req.files || [];
    if (!files.length) throw httpError(400, 'Choose at least one photo.');
    const ok = await pool.query('SELECT 1 FROM products WHERE id = $1', [id]);
    if (!ok.rowCount) throw httpError(400, 'That item no longer exists.');
    await assertRoomFor(files.reduce((n, f) => n + f.size, 0));
    const ids = [];
    for (const f of files) {
      const img = await processImage(f.buffer, f.thumb && f.thumb.buffer);
      if (!img.mime.startsWith('image/')) throw httpError(400, 'Shop items take photos only.');
      ids.push(await insertMedia({ category: 'product', caption: '', eventId: null, img, productId: id }));
    }
    res.status(201).json({ ids });
  }));
  admin.delete('/shop/products/:id/photos/:mid', wrap(async (req, res) => {
    const r = await pool.query('DELETE FROM media WHERE id = $1 AND product_id = $2 RETURNING id', [parseId(req.params.mid), parseId(req.params.id)]);
    if (!r.rowCount) throw httpError(404, 'Photo not found.');
    forgetMediaFiles(r.rows[0].id);
    res.json({ ok: true });
  }));

  // ---------- admin: payment settings ----------
  admin.put('/shop/settings', wrap(async (req, res) => {
    const b = req.body || {};
    const set = async (k, v) => pool.query(
      'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [`_${k}`, v]);
    if ('pesepay_id' in b) {
      const v = cleanText(b.pesepay_id, 100, 'Pesepay integration key');
      if (v && !/^[\w-]{20,80}$/.test(v)) throw httpError(400, 'That doesn’t look like a Pesepay integration key. Copy it again from Pesepay.');
      await set('shop_pesepay_id', v);
    }
    if (b.pesepay_key) {
      const v = String(b.pesepay_key).trim();
      if (!pesepay.KEY_OK(v)) throw httpError(400, 'The Pesepay encryption key has exactly 32 characters. Copy it again from Pesepay.');
      await set('shop_pesepay_key', await security.encryptSecret(v));
      security.log('pesepay_key_changed', { admin: req.admin && req.admin.id });
    }
    if ('paynow_id' in b) {
      const v = cleanText(b.paynow_id, 20, 'Integration ID');
      if (v && !/^\d+$/.test(v)) throw httpError(400, 'The Paynow integration ID is a number, e.g. 12345.');
      await set('shop_paynow_id', v);
    }
    // The key is never sent back to the browser; an empty box keeps the saved one.
    if (b.paynow_key) {
      const v = cleanText(b.paynow_key, 100, 'Integration key');
      if (!/^[0-9a-f-]{20,60}$/i.test(v)) throw httpError(400, 'That doesn’t look like a Paynow integration key. Copy it again from Paynow.');
      // Stored encrypted: a copy of the database alone doesn't reveal it.
      await set('shop_paynow_key', await security.encryptSecret(v));
      security.log('paynow_key_changed', { admin: req.admin && req.admin.id });
    }
    if (b.clear_paynow === true) { await set('shop_pesepay_id', ''); await set('shop_pesepay_key', ''); }
    if (b.clear_paynow === true) { await set('shop_paynow_id', ''); await set('shop_paynow_key', ''); }
    if ('paynow_email' in b) {
      const v = cleanText(b.paynow_email, 200, 'Paynow email');
      if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw httpError(400, 'The Paynow email looks wrong.');
      await set('shop_paynow_email', v);
    }
    if ('manual' in b) await set('shop_manual_pay', cleanText(b.manual, 1000, 'Payment instructions'));
    if (Array.isArray(b.methods)) {
      const m = b.methods.filter((x) => METHODS[x]);
      if (!m.length) throw httpError(400, 'Choose at least one way to pay.');
      await set('shop_methods', m.join(','));
    }
    if ('open' in b) await set('shop_open', b.open ? 'yes' : 'no');
    clearPublicCache();
    res.json({ ok: true });
  }));

  // ---------- admin: orders ----------
  // Every ticket, merch and credit order as a spreadsheet, for the accounts (dates in Zimbabwe time).
  admin.get('/shop/orders.csv', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT o.*, e.title AS event_title, to_char(o.created_at AT TIME ZONE 'Africa/Harare', 'YYYY-MM-DD HH24:MI') AS made, to_char(o.paid_at AT TIME ZONE 'Africa/Harare', 'YYYY-MM-DD HH24:MI') AS paid
         FROM orders o LEFT JOIN events e ON e.id = o.event_id WHERE o.pay_method <> 'test' ${req.query.paid === '1' ? "AND o.status IN ('paid', 'sent', 'delivered')" : ''} ORDER BY o.id`);
    const lines = ['Order,Type,Event,Items,Quantity,Total USD,Status,Paid with,Payment reference,Name,Phone,Email,Bought on,Ordered,Paid'];
    for (const o of rows) {
      const items = Array.isArray(o.items) ? o.items : [];
      lines.push(csvLine([o.ref, { ticket: 'Tickets', merch: 'Merch', credit: 'Credit' }[o.kind] || o.kind, o.event_title, items.map((i) => `${i.qty || 1} x ${i.name}${i.size ? ` (${i.size})` : ''}`).join('; '),
        items.reduce((n, i) => n + (Number(i.qty) || 1), 0), (o.total_cents / 100).toFixed(2), o.status, METHODS[o.pay_method] || o.pay_method, o.paynow_ref, o.name, o.phone, o.email, o.channel === 'app' ? 'App' : 'Website', o.made, o.paid]));
    }
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'private, no-store', 'Content-Disposition': `attachment; filename="rnb-sales-${new Date().toISOString().slice(0, 10)}.csv"` });
    res.send('\ufeff' + lines.join('\n'));
  }));
  admin.get('/shop/orders', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT id, ref, kind, event_id, name, phone, email, city, address, note, items, total_cents, pay_method, pay_phone, status, paynow_ref,
              error, seen, created_at, paid_at, updated_at
         FROM orders ORDER BY created_at DESC LIMIT 300`);
    res.json({ orders: rows, methods: METHODS });
  }));
  admin.put('/shop/orders/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const status = String((req.body || {}).status || '');
    if (!STATUSES.includes(status)) throw httpError(400, 'Unknown order status.');
    const r = await pool.query(
      `UPDATE orders SET status = $2, updated_at = now(), seen = true,
              paid_at = CASE WHEN $2 IN ('paid', 'sent', 'delivered') AND paid_at IS NULL THEN now() ELSE paid_at END
        WHERE id = $1`, [id, status]);
    if (!r.rowCount) throw httpError(404, 'Order not found.');
    await syncTickets(id, status).catch((err) => console.warn('[tickets] sync failed:', err.message));
    res.json({ ok: true });
  }));
  // Practice orders made by staff, with their practice tickets.
  admin.delete('/shop/orders/practice', wrap(async (req, res) => {
    await pool.query("DELETE FROM tickets WHERE order_id IN (SELECT id FROM orders WHERE pay_method = 'test')");
    const r = await pool.query("DELETE FROM orders WHERE pay_method = 'test'");
    clearPublicCache();
    res.json({ ok: true, deleted: r.rowCount });
  }));
  admin.post('/shop/orders/seen', wrap(async (req, res) => {
    await pool.query('UPDATE orders SET seen = true WHERE NOT seen');
    res.json({ ok: true });
  }));
  return { credits, setPaid, payWithCredit, shopSettings, startPayment, pollOrder: poll, paidEnough, mapStatus, METHODS, PAY_METHODS, syncTickets };
};

// Pending orders older than a day were never paid (run by the scheduled job).
// Cash, manual and reservation orders are left alone: the admin confirms those
// by hand. Ticket orders that do time out give their held codes back.
// The "from" price on event cards follows the phase that is on sale (scheduled job).
module.exports.refreshFromPrices = async (pool) => pool.query(
  `UPDATE events e SET ticket_price_cents = x.cents FROM (
     SELECT e.id, min(t.price_cents) AS cents FROM events e JOIN ticket_tiers t ON t.event_id = e.id
      WHERE t.active AND t.audience = 'guest' AND e.starts_at > now() AND (t.phase = 0 OR t.phase = ${PHASE_NOW}) GROUP BY e.id) x
    WHERE x.id = e.id AND e.ticket_price_cents IS DISTINCT FROM x.cents`);

module.exports.cancelStaleOrders = async (pool) => {
  const stale = await pool.query(
    `UPDATE orders SET status = 'cancelled', error = 'Not paid within a day', updated_at = now()
      WHERE status = 'pending' AND created_at < now() - interval '1 day' AND pay_method NOT IN ('manual', 'reserve', 'cash')
      RETURNING id`);
  for (const r of stale.rows) {
    await pool.query("UPDATE tickets SET status = 'available', order_id = NULL, buyer_name = '', buyer_phone = '', buyer_email = '' WHERE order_id = $1 AND status = 'reserved'", [r.id]).catch(() => {});
    await pool.query("UPDATE tickets SET status = 'void' WHERE order_id = $1 AND status = 'sold'", [r.id]).catch(() => {});
  }
};

module.exports.hashForTest = (values, key) => {
  let str = '';
  for (const [k, v] of Object.entries(values)) if (k.toLowerCase() !== 'hash') str += v;
  return crypto.createHash('sha512').update(str + key, 'utf8').digest('hex').toUpperCase();
};
