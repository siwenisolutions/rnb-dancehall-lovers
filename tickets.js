'use strict';
// Tickets sold on this site (not through Megaticket).
//
// The admin prints a batch of tickets for an event (Admin → Tickets); each one
// is a row in `tickets` with its own code, shown to the buyer as a QR code and
// a barcode. When someone buys online, the order (kind = 'ticket' in `orders`)
// holds the codes: Paynow orders reveal them once the payment is confirmed,
// cash orders show them straight away (paid at the door). At the door the admin
// scans or types a code and the panel says whether it is valid, already used
// or void.
//
// Payments reuse the shop's Paynow setup (shop.js): the same Integration ID
// and key, the same /api/paynow/result answer, and "Cash" as a third way to
// pay next to EcoCash and InnBucks.

const { hourly, zimMobile } = require('./shared');
const crypto = require('crypto');
const express = require('express');
const security = require('./security');
const audit = require('./audit');

const MAX_QTY = 10;
const BATCH = 20;          // "create more tickets" adds this many at a time
const MAX_BATCH = 100;
// Is it the night of this ticket's event? People may come in from 12 hours before the start until 6 hours after the end
// (an event without an end time counts as 12 hours long).
const DOOR = `CASE WHEN now() < e.starts_at - interval '12 hours' THEN 'early'
              WHEN now() > COALESCE(e.ends_at, e.starts_at + interval '12 hours') + interval '6 hours' THEN 'over' ELSE 'open' END AS door`;
// Why a ticket may not come in, in words for the person at the door, or '' when it may.
function doorNo(t) {
  if (t.test) return 'Practice ticket';
  if (t.status === 'used') return 'Already checked in';
  if (t.status === 'void') return 'Cancelled ticket';
  if (t.status === 'reserved') return 'Not paid yet';
  if (t.status !== 'sold') return 'This code was never sold';
  if (t.door === 'early') return 'Paid, but the event is on another day';
  if (t.door === 'over') return 'The event is over';
  return '';
}
const TICKET_WORDS = { available: 'Available', reserved: 'Held', sold: 'Sold', used: 'Checked in', void: 'Void' };
// One continuous ticket code, letters and numbers, no dashes, easy to read out
// and type at the door: "RNB" plus 8 characters that skip look-alikes (I, O, 0, 1).
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newTicketCode() {
  const bytes = crypto.randomBytes(8);
  let out = 'RNB';
  for (let i = 0; i < 8; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

const analytics = require('./analytics');
const { TIER_LEFT, PHASE_NOW } = require('./tierstock');

module.exports = function tickets(app, admin, d) {
  const { pool, httpError, wrap, cleanText, parseId, clientIp, clearPublicCache, currentBuyer, currentAppBuyer, currentAdmin, shop } = d;
  const METHODS = shop.METHODS;
  // The app is a separate site: it sends the buyer's signed token as a Bearer
  // header, so these answers need CORS but never cookies.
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

  // ---------- shared ----------
  function upcomingSql(alias) {
    return `COALESCE(${alias}.ends_at, ${alias}.starts_at + interval '6 hours') > now()`;
  }
  async function eventForSale(id) {
    const { rows } = await pool.query(
      `SELECT e.id, e.title, e.venue, e.starts_at, e.ends_at, e.ticket_price_cents, ${PHASE_NOW} AS ticket_phase,
              ${upcomingSql('e')} AS upcoming
         FROM events e WHERE e.id = $1`, [id]);
    const e = rows[0];
    if (!e) throw httpError(404, 'This event is not on the website.');
    return e;
  }
  async function stockOf(eventId) {
    const { rows } = await pool.query(
      `SELECT count(*) FILTER (WHERE status = 'available')::int AS available,
              count(*) FILTER (WHERE status IN ('reserved', 'sold'))::int AS sold,
              count(*) FILTER (WHERE status = 'used')::int AS used,
              count(*) FILTER (WHERE status = 'void')::int AS void
         FROM tickets WHERE event_id = $1`, [eventId]);
    return rows[0];
  }
  // How many codes a package can still sell. Codes are made when somebody orders,
  // so a package with no limit never runs out.
  // The schema migration applies ticket_tiers in slices after a deploy; until
  // it lands, treat "no types" as the answer instead of erroring the shop.
  function tiersMissing(err) { return /ticket_tiers|tier_id|tier_name|stock|audience|phase/.test(String(err && err.message)); }
  // The event's ticket types (VIP, packages, general) with live stock: `left`
  // counts the printed codes still available for that type.
  async function tiersFor(eventId) {
    try {
      const { rows } = await pool.query(
        `SELECT t.id, t.name, t.note, t.price_cents, t.qty, t.stock, t.audience, t.phase, t.sort,
                ${TIER_LEFT} AS left,
                (SELECT count(*)::int FROM tickets k WHERE k.tier_id = t.id AND k.status IN ('reserved', 'sold', 'used')) AS sold
           FROM ticket_tiers t WHERE t.event_id = $1 AND t.active ORDER BY t.sort, t.id`, [eventId]);
      return rows;
    } catch (err) { if (tiersMissing(err)) return []; throw err; }
  }
  // Phase 0 packages (VVIP) sell in every phase, the rest only while theirs is open.
  const isOpen = (t, e) => !t.phase || t.phase === e.ticket_phase;
  // All tiers including inactive ones, for the admin editor.
  async function allTiersFor(eventId) {
    try {
      const { rows } = await pool.query(
        `SELECT t.id, t.name, t.note, t.price_cents, t.qty, t.stock, t.audience, t.sort, t.active,
                ${TIER_LEFT} AS left,
                (SELECT count(*)::int FROM tickets k WHERE k.tier_id = t.id AND k.status IN ('reserved', 'sold', 'used')) AS sold
           FROM ticket_tiers t WHERE t.event_id = $1 ORDER BY t.sort, t.id`, [eventId]);
      return rows;
    } catch (err) { if (tiersMissing(err)) return []; throw err; }
  }

  // ---------- public ----------
  // What the buy panel needs: the price, how many codes are left, and the ways
  // to pay (Cash always; EcoCash/InnBucks when Paynow is set up).
  app.get('/api/tickets/event/:id', wrap(async (req, res) => {
    if (await security.limited('lookup', `${clientIp(req)}:tickets`)) {
      security.log('tickets_event_rate_limited', { ip: clientIp(req) });
      throw httpError(429, 'Too many requests. Please wait a minute and try again.');
    }
    const e = await eventForSale(parseId(req.params.id));
    const s = await shop.shopSettings();
    const stock = await stockOf(e.id);
    const tiers = await tiersFor(e.id);
    // Ticket types replace the single price when the event has them: each one
    // sells `qty` codes for its own price. `price_cents` stays the cheapest
    // type so older callers still show a sensible "from" amount.
    const show = (t) => ({
      id: t.id, name: t.name, note: t.note, qty: t.qty,
      price: t.price_cents / 100, currency: 'USD', price_cents: t.price_cents,
      left: t.stock == null ? null : t.left, sold_out: t.left < t.qty, phase: t.phase, open: isOpen(t, e),
    });
    const saleTiers = tiers.filter((t) => t.audience !== 'vendor').map(show);
    const openTiers = saleTiers.filter((t) => t.open);
    const cheapest = openTiers.length ? Math.min.apply(null, openTiers.map((t) => t.price_cents)) : e.ticket_price_cents;
    const onSale = !!e.upcoming && (saleTiers.length ? openTiers.some((t) => !t.sold_out) : e.ticket_price_cents > 0);
    const methods = [];
    if (s.online) for (const m of s.methods) methods.push({ id: m, name: METHODS[m] });
    else if (s.cash) methods.push({ id: 'cash', name: 'Cash' }); // only until card payments are connected
    res.json({
      on_sale: onSale,
      price_cents: onSale ? cheapest : 0,
      available: onSale && !saleTiers.length ? stock.available : null,
      tiers: e.upcoming ? saleTiers : [],
      vendor_tiers: e.upcoming ? tiers.filter((t) => t.audience === 'vendor').map(show) : [],
      phase: e.ticket_phase, max_per_order: MAX_QTY,
      event: { id: e.id, title: e.title, venue: e.venue, starts_at: e.starts_at },
      methods,
      online: s.online,
    });
  }));

  // Public ticket check: scanning a ticket's QR opens /ticket/CODE, which asks
  // this for the state to show. It deliberately returns no buyer details -
  // only whether the code is good and which event it belongs to.
  app.get('/api/tickets/verify/:code', wrap(async (req, res) => {
    const code = String(req.params.code || '').trim().toUpperCase().slice(0, 40);
    if (!code) throw httpError(400, 'Missing ticket code.');
    if (await security.limited('lookup', `${clientIp(req)}:verify`)) {
      security.log('ticket_verify_rate_limited', { ip: clientIp(req) });
      throw httpError(429, 'Too many requests. Please wait a minute and try again.');
    }
    const { rows } = await pool.query(
      `SELECT t.status, t.code, e.id AS event_id, e.title, e.venue, e.starts_at,
              EXISTS (SELECT 1 FROM orders o WHERE o.id = t.order_id AND o.pay_method = 'test') AS test,
              COALESCE(e.ends_at, e.starts_at + interval '6 hours') > now() AS upcoming
         FROM tickets t JOIN events e ON e.id = t.event_id WHERE t.code = $1`, [code]);
    const t = rows[0];
    res.set('Cache-Control', 'no-store');
    if (!t) return res.json({ found: false });
    const PUBLIC_WORDS = {
      available: 'not_bought', reserved: 'being_purchased', sold: 'valid',
      used: 'used', void: 'void',
    };
    const word = t.test ? 'test' : !t.upcoming ? 'expired' : (PUBLIC_WORDS[t.status] || t.status);
    res.json({
      found: true, code: t.code, status: t.status, word,
      upcoming: !!t.upcoming,
      valid: t.status === 'sold' && !!t.upcoming && !t.test,
      event: { id: t.event_id, title: t.title, venue: t.venue, starts_at: t.starts_at },
    });
  }));

  const orderBody = express.json({ limit: '10kb' });
  const limited = hourly();
  const limit = (ip) => limited(ip, 10);
  const cleanPhone = (v, field) => zimMobile(v, field, httpError);

  async function fetchOrder(ref) {
    const { rows } = await pool.query(
      `SELECT o.*, e.title AS event_title, e.starts_at AS event_starts, e.venue AS event_venue,
              COALESCE(e.cover_media_id, (SELECT min(m.id) FROM media m WHERE m.event_id = e.id AND m.category = 'flyer' AND m.mime LIKE 'image/%'),
                (SELECT min(m.id) FROM media m WHERE m.event_id = e.id AND m.mime LIKE 'image/%')) AS event_photo
         FROM orders o LEFT JOIN events e ON e.id = o.event_id WHERE o.ref = $1 AND o.kind = 'ticket'`, [ref]);
    return rows[0] || null;
  }
  async function ticketOrderView(ref) {
    let o = await fetchOrder(ref);
    if (!o) throw httpError(404, 'Order not found.');
    if (o.status === 'pending' && o.paynow_poll_url) {
      await shop.pollOrder(o);
      o = (await fetchOrder(ref)) || o;
    }
    const s = await shop.shopSettings();
    const { rows: tix } = await pool.query(
      `SELECT code, status FROM tickets WHERE order_id = $1 ORDER BY id`, [o.id]);
    // Codes are only shown once payment is confirmed: Paynow orders flip to
    // 'paid' by themselves, cash orders wait for the admin to mark them paid -
    // until then the codes stay 'reserved' and the public check page shows the
    // ticket as being purchased, not valid.
    const showCodes = ['paid', 'sent', 'delivered'].includes(o.status) && o.status !== 'failed' && o.status !== 'cancelled';
    return {
      ref: o.ref, kind: 'ticket', status: o.status, total_cents: o.total_cents,
      name: o.name, pay_method: o.pay_method, method_name: METHODS[o.pay_method] || (o.pay_method === 'test' ? 'Practice card' : 'Card'), test: o.pay_method === 'test',
      pay_phone: o.pay_phone ? o.pay_phone.replace(/\d(?=\d{4})/g, '•') : '',
      auth_code: o.status === 'pending' ? o.auth_code : null, auth_expires: o.status === 'pending' ? o.auth_expires : null,
      pay_url: o.status === 'pending' ? o.pay_url || null : null,
      manual: o.pay_method === 'manual' ? s.manual : '', cash: o.pay_method === 'cash',
      error: o.status === 'failed' ? o.error : null,
      event: { id: o.event_id, title: o.event_title, starts_at: o.event_starts, venue: o.event_venue, photo_id: o.event_photo },
      tickets: showCodes ? tix.map((t) => ({ code: t.code, status: t.status })) : [],
      waiting: o.status === 'pending' && !showCodes,
      created_at: o.created_at,
    };
  }

  async function createTicketOrder(b, { buyer = null, ip = '', app = false, staff = null } = {}) {
    const eid = parseInt(b.event_id, 10);
    if (!Number.isFinite(eid) || eid < 1) throw httpError(400, 'Choose an event.');
    const e = await eventForSale(eid);
    if (!e.upcoming) throw httpError(400, 'Tickets for this event are not on sale here.');
    const s = await shop.shopSettings();
    const online = s.online;
    const qty = parseInt(b.qty, 10);
    if (!(qty >= 1 && qty <= MAX_QTY)) throw httpError(400, `Please choose between 1 and ${MAX_QTY} tickets.`);

    // Nothing is ordered without paying: until a card company is connected only account
    // credit and the staff practice card work.
    if (!online && !['test', 'credit'].includes(b.method)) throw httpError(409, 'Card payments are not open yet, so nothing was ordered. Please check back soon.');

    // Ticket types (VIP, packages, general) when the event has them; the app
    // sends the tier name, the website sends tier_id. Without types the event
    // falls back to its single ticket_price_cents.
    const tiers = await tiersFor(e.id);
    let tier = null, unitCents = 0, codesNeeded = qty, tierLabel = '';
    if (tiers.length) {
      const wantId = parseInt(b.tier_id, 10);
      const wantName = String(b.tier || '').trim().toLowerCase();
      tier = tiers.find((t) => (Number.isFinite(wantId) && t.id === wantId) || (!Number.isFinite(wantId) && t.audience !== 'vendor' && wantName && isOpen(t, e) && t.name.toLowerCase() === wantName)) || null;
      if (!tier) throw httpError(400, 'Choose a ticket type.');
      if (!isOpen(tier, e)) throw httpError(400, tier.phase > e.ticket_phase ? `Phase ${tier.phase} tickets are not on sale yet.` : `Phase ${tier.phase} has ended. Please choose from the phase on sale now.`);
      codesNeeded = qty * tier.qty;
      if (codesNeeded > 100) throw httpError(400, `That is too many tickets for one order (up to ${Math.floor(100 / tier.qty)} ${tier.name} packs).`);
      if (tier.left < codesNeeded) {
        throw httpError(400, tier.left ? `Only ${Math.floor(tier.left / tier.qty)} ${tier.name} pack${tier.qty > 1 ? 's' : ''} left.` : `Sorry, ${tier.name} just sold out.`);
      }
      unitCents = tier.price_cents;
      tierLabel = tier.name;
    } else {
      if (!(e.ticket_price_cents > 0)) throw httpError(400, 'Tickets for this event are not on sale here.');
      const stock = await stockOf(e.id);
      if (stock.available < qty) throw httpError(400, stock.available ? `Only ${stock.available} ticket${stock.available === 1 ? '' : 's'} left for this event.` : 'Sorry, tickets for this event just sold out.');
      unitCents = e.ticket_price_cents;
    }

    // Staff logged in to the CRM can walk through the whole checkout with a practice card:
    // the ticket opens, but it is marked as a test, is refused at the door and never counts as a sale.
    const test = b.method === 'test';
    if (test && !staff) throw httpError(403, 'The practice card is only for staff who are logged in to the CRM.');
    // No card company connected yet: a card order is saved and held until it is paid.
    const method = test ? 'test' : !online && b.method === 'card' ? 'cash' : String(b.method || 'cash');
    const cash = method === 'cash';
    if (cash && online) throw httpError(400, 'Please pay with your Visa or Mastercard.');
    const credit = method === 'credit';
    if (credit && !buyer) throw httpError(401, 'Please log in to pay with your credit.');
    if (!cash && !credit && !test && !(online && s.methods.includes(method))) throw httpError(400, 'Choose how you want to pay.');
    const name = cleanText(b.name, 120, 'Name') || (buyer && buyer.name) || '';
    if (!name) throw httpError(400, 'Please type your name.');
    const phone = cleanPhone(cleanText(b.phone, 30, 'Phone') || (buyer && buyer.phone) || '', 'Phone');
    const email = cleanText(b.email, 200, 'Email') || (buyer && buyer.email) || '';
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'That email address looks wrong.');
    const payPhone = online && !cash && !credit && !test && method !== 'card' ? cleanPhone(b.pay_phone || phone, `${METHODS[method]} number`) : '';
    if (online && !cash && !credit && !test && !email && s.gateway === 'paynow' && !s.paynowEmail) throw httpError(400, 'Please type your email address for the payment receipt.');

    const vendor = !!tier && tier.audience === 'vendor';
    const business = vendor ? cleanText(b.business, 80, 'Business name') : '';
    if (vendor && !business) throw httpError(400, 'Please type your business name.');
    const total = unitCents * qty;
    // 16 hex characters (64 bits): the reference is the only key a cash buyer
    // (or anyone with the link) needs to open their order, so it must not be
    // guessable. Older 8-character references still validate on lookup.
    const ref = `RDL${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    const ins = await pool.query(
      `INSERT INTO orders (ref, kind, event_id, name, phone, email, city, address, note, items, total_cents, pay_method, pay_phone, buyer_id, channel)
       VALUES ($1, 'ticket', $2, $3, $4, $5, '', '', $12, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [ref, e.id, name, phone, email,
        JSON.stringify([{ name: (vendor ? 'Vendor · ' : '') + (tierLabel ? tierLabel + ' · ' : '') + `Ticket · ${e.title}`, qty, price_cents: unitCents }]),
        total, cash ? 'cash' : method, payPhone, buyer ? buyer.id : null, app ? 'app' : 'web', business ? `Business: ${business}` : '']);
    const order = ins.rows[0];
    analytics.started(order);
    audit.log(app ? 'app' : 'web', 'order', (buyer && (buyer.email || buyer.name)) || email || name,
      `${ref} · ${qty} ticket${qty === 1 ? '' : 's'} · ${e.title} · $${(total / 100).toFixed(2)}`);

    // Hold the codes for this order: a ticket type through hold_tickets (db.js), or the event's
    // shared printed pool. SKIP LOCKED gives two buyers at the same moment different codes.
    let held;
    if (tier) {
      const r = await pool.query('SELECT hold_tickets($1, $2, $3::text[], $4, $5, $6, $7) AS n', [tier.id, order.id, Array.from({ length: codesNeeded }, newTicketCode), name, phone, email, unitCents]);
      held = r.rows[0].n;
    } else {
      held = (await pool.query(
        `UPDATE tickets SET status = 'reserved', order_id = $1, buyer_name = $2, buyer_phone = $3, buyer_email = $4, price_cents = $5, sold_at = now()
          WHERE id IN (SELECT id FROM tickets WHERE event_id = $6 AND status = 'available' ORDER BY id LIMIT $7 FOR UPDATE SKIP LOCKED) RETURNING id`,
        [order.id, name, phone, email, unitCents, e.id, qty])).rowCount;
    }
    if (held < codesNeeded) {
      await pool.query("UPDATE tickets SET status = 'available', order_id = NULL, buyer_name = '', buyer_phone = '', buyer_email = '' WHERE order_id = $1 AND status = 'reserved'", [order.id]);
      await pool.query('DELETE FROM orders WHERE id = $1', [order.id]);
      throw httpError(400, 'Sorry, those tickets were just taken. Please try again.');
    }
    // Every order keeps its codes 'reserved' until payment is confirmed:
    // Paynow orders flip them sold when the money lands, cash orders when the
    // admin marks the order paid (shop.syncTickets does both).
    if (cash) {
      security.log('ticket_cash_reserved', { order: ref, event: e.id, qty, cents: total, ip, app });
    }
    // The buyer becomes a contact (ticket buyer), same as the old ticket step.
    await upsertBuyerContact({ name, phone, email, page: `/events/${e.id}` }).catch(() => {});
    security.log('ticket_order_created', { order: ref, event: e.id, qty, cents: total, method: order.pay_method, ip, app });

    if (credit) await shop.payWithCredit(order);
    else if (test) {
      await pool.query('UPDATE tickets SET price_cents = 0 WHERE order_id = $1', [order.id]);
      await shop.setPaid(order.id, 'paid');
    } else if (!cash && online) {
      try {
        await shop.startPayment(order, s);
      } catch (err) {
        // startPayment already marked the order failed; hand the codes back.
        await pool.query("UPDATE tickets SET status = 'available', order_id = NULL, buyer_name = '', buyer_phone = '', buyer_email = '' WHERE order_id = $1 AND status = 'reserved'", [order.id]).catch(() => {});
        throw err;
      }
    }
    return ticketOrderView(ref);
  }

  app.post('/api/ticket-orders', orderBody, wrap(async (req, res) => {
    const ip = clientIp(req);
    if (security.crossSite(req)) throw httpError(403, 'Request blocked.');
    if (limit(ip) || await security.limited('orders', ip)) {
      security.log('ticket_orders_rate_limited', { ip });
      throw httpError(429, 'Too many ticket orders from this connection. Please try again later.');
    }
    if (!await security.turnstile(req, 'tickets', { ip, failOpen: true })) throw httpError(403, security.TURNSTILE_MESSAGE);
    const buyer = currentBuyer ? await currentBuyer(req) : null;
    const staff = (req.body || {}).method === 'test' ? await currentAdmin(req) : null;
    res.status(201).json(await createTicketOrder(req.body || {}, { buyer, ip, staff }));
  }));

  // The app's ticket checkout: same order, but signed in with the account token
  // (no cookie, no Turnstile widget) so the codes land in the same account's
  // My tickets on every device.
  app.options('/api/app/ticket-orders', appCors);
  app.options('/api/app/ticket-orders/:ref', appCors);
  app.post('/api/app/ticket-orders', appCors, orderBody, wrap(async (req, res) => {
    const ip = clientIp(req);
    const buyer = currentAppBuyer ? await currentAppBuyer(req) : null;
    if (!buyer) throw httpError(401, 'Please log in to buy tickets in the app.');
    if (limit(ip) || await security.limited('orders', ip)) {
      security.log('app_ticket_orders_rate_limited', { ip, buyer: buyer.id });
      throw httpError(429, 'Too many ticket orders from this connection. Please try again later.');
    }
    security.log('app_ticket_order_started', { buyer: buyer.id, event: parseInt((req.body || {}).event_id, 10) || 0, ip });
    res.status(201).json(await createTicketOrder(req.body || {}, { buyer, ip, app: true }));
  }));
  app.get('/api/app/ticket-orders/:ref', appCors, wrap(async (req, res) => {
    const ip = clientIp(req);
    const buyer = currentAppBuyer ? await currentAppBuyer(req) : null;
    if (!buyer) throw httpError(401, 'Please log in.');
    if (await security.limited('lookup', `${ip}:app-tix`)) {
      security.log('app_ticket_lookup_rate_limited', { ip, buyer: buyer.id });
      throw httpError(429, 'Too many requests. Please wait a minute and refresh.');
    }
    const ref = String(req.params.ref || '');
    if (!/^RDL[0-9A-F]{8,64}$/.test(ref)) throw httpError(404, 'Order not found.');
    const o = await fetchOrder(ref);
    if (!o || o.buyer_id !== buyer.id) throw httpError(404, 'Order not found.');
    res.set('Cache-Control', 'no-store');
    res.json(await ticketOrderView(ref));
  }));

  app.get('/api/ticket-orders/:ref', wrap(async (req, res) => {
    const ref = String(req.params.ref || '');
    if (await security.limited('lookup', `${clientIp(req)}:tix`)) {
      security.log('ticket_lookup_rate_limited', { ip: clientIp(req) });
      throw httpError(429, 'Too many requests. Please wait a minute and refresh.');
    }
    if (!/^RDL[0-9A-F]{8,64}$/.test(ref)) throw httpError(404, 'Order not found.');
    res.set('Cache-Control', 'no-store');
    res.json(await ticketOrderView(ref));
  }));

  // Save the buyer as a contact so they show up under Contacts → People.
  async function upsertBuyerContact(c) {
    const found = await pool.query(
      `SELECT id FROM contacts WHERE (phone <> '' AND phone = $1) OR (email <> '' AND email = $2) LIMIT 1`, [c.phone, c.email]);
    if (found.rowCount) {
      await pool.query(
        `UPDATE contacts SET name = $2, phone = COALESCE(NULLIF($3, ''), phone), email = COALESCE(NULLIF($4, ''), email),
           interests = ARRAY(SELECT DISTINCT unnest(interests || ARRAY['tickets'])), page = $5, updated_at = now(), seen = false
         WHERE id = $1`, [found.rows[0].id, c.name, c.phone, c.email, c.page]);
    } else {
      await pool.query(
        `INSERT INTO contacts (name, phone, email, source, interests, page)
         VALUES ($1, $2, $3, 'tickets', ARRAY['tickets'], $4)`, [c.name, c.phone, c.email, c.page]);
    }
  }

  // ---------- admin: events on sale + ticket batches ----------
  admin.get('/tickets', wrap(async (req, res) => {
    const { rows: events } = await pool.query(
      `SELECT e.id, e.title, e.venue, e.starts_at, e.ticket_price_cents, ${PHASE_NOW} AS ticket_phase, COALESCE(e.tickets_from, e.created_at) AS tickets_from, e.ticket_url, e.tables_url, e.cover_media_id, ${upcomingSql('e')} AS upcoming,
              (SELECT count(*)::int FROM tickets t WHERE t.event_id = e.id AND t.status = 'available') AS available,
              (SELECT count(*)::int FROM tickets t WHERE t.event_id = e.id AND t.status IN ('reserved', 'sold')) AS sold,
              (SELECT count(*)::int FROM tickets t WHERE t.event_id = e.id AND t.status = 'used') AS used,
              (SELECT count(*)::int FROM tickets t WHERE t.event_id = e.id AND t.status = 'void') AS void
         FROM events e WHERE ${upcomingSql('e')} OR e.ticket_price_cents IS NOT NULL
         ORDER BY e.starts_at DESC LIMIT 50`);
    const { rows: list } = await pool.query(
      `SELECT t.id, t.code, t.status, t.buyer_name, t.buyer_phone, t.buyer_email, t.price_cents, t.created_at, t.sold_at, t.used_at, t.used_by,
              e.id AS event_id, e.title AS event_title, o.ref AS order_ref
         FROM tickets t JOIN events e ON e.id = t.event_id LEFT JOIN orders o ON o.id = t.order_id
         ORDER BY t.id DESC LIMIT 300`);
    const { rows: rev } = await pool.query(
      `SELECT COALESCE(sum(price_cents), 0)::bigint AS cents FROM tickets WHERE status IN ('sold', 'used')`);
    // Ticket types for every listed event, with live stock per type.
    const { rows: tierRows } = await pool.query(
      `SELECT t.event_id, t.id, t.name, t.note, t.price_cents, t.qty, t.stock, t.audience, t.phase, t.sort, t.active,
              ${TIER_LEFT} AS left,
              (SELECT count(*)::int FROM tickets k WHERE k.tier_id = t.id AND k.status IN ('reserved', 'sold', 'used')) AS sold
         FROM ticket_tiers t WHERE t.event_id = ANY($1::int[]) ORDER BY t.event_id, t.sort, t.id`,
      [events.map((e) => e.id)]).catch((err) => { if (tiersMissing(err)) return { rows: [] }; throw err; });
    const tiersByEvent = {};
    for (const t of tierRows) (tiersByEvent[t.event_id] = tiersByEvent[t.event_id] || []).push(t);
    for (const e of events) e.tiers = tiersByEvent[e.id] || [];
    res.json({ events, tickets: list, words: TICKET_WORDS, batch: BATCH, methods: METHODS, revenue_cents: Number(rev[0].cents) });
  }));

  // Price (US dollars, empty = not sold here) for an event's on-site tickets.
  admin.put('/tickets/events/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const raw = String((req.body || {}).price == null ? '' : req.body.price).trim();
    let cents = null;
    if (raw) {
      cents = Math.round(parseFloat(raw.replace(/[^0-9.]/g, '')) * 100);
      if (!(cents > 0) || cents >= 100000000) throw httpError(400, 'Type a price in US dollars, e.g. 5 or 12.50, or leave it empty to stop selling here.');
    }
    const r = await pool.query('UPDATE events SET ticket_price_cents = $2 WHERE id = $1', [id, cents]);
    if (!r.rowCount) throw httpError(404, 'Event not found.');
    clearPublicCache();
    res.json({ ok: true });
  }));

  // Save an event's ticket types: the list replaces whatever was there. Each
  // entry is { id?, name, note, price (dollars), qty (codes per purchase),
  // active }. Rows without an id are new; ids missing from the list are
  // deleted (their printed codes keep their tier_name as a record).
  admin.put('/tickets/events/:id/tiers', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const ev = await eventForSale(id);
    const list = Array.isArray((req.body || {}).tiers) ? req.body.tiers.slice(0, 24) : [];
    const clean = [];
    for (const [i, t] of list.entries()) {
      const name = cleanText(t && t.name, 80, 'Ticket type name');
      if (!name) continue;
      const cents = Math.round(parseFloat(String(t.price == null ? '' : t.price).replace(/[^0-9.]/g, '')) * 100);
      if (!(cents > 0) || cents >= 100000000) throw httpError(400, `"${name}": type a price in US dollars, e.g. 15 or 25.`);
      const qty = Math.min(Math.max(parseInt(t.qty, 10) || 1, 1), 10);
      const rawStock = String(t.stock == null ? '' : t.stock).trim();
      if (rawStock && !/^\d{1,6}$/.test(rawStock)) throw httpError(400, `"${name}": type how many to sell as a number, or leave it empty for no limit.`);
      clean.push({
        id: t.id ? parseId(t.id) : null, stock: rawStock ? parseInt(rawStock, 10) : null, audience: t.audience === 'vendor' ? 'vendor' : 'guest',
        phase: t.audience === 'vendor' ? 0 : Math.min(3, Math.max(0, parseInt(t.phase, 10) || 0)),
        name, note: cleanText(t.note, 300, 'What it includes') || '',
        price_cents: cents, qty,
        sort: i, active: t.active !== false,
      });
    }
    const keepIds = clean.map((t) => t.id).filter(Boolean);
    await pool.query('DELETE FROM ticket_tiers WHERE event_id = $1 AND (id IS NULL OR NOT (id = ANY($2::int[])))', [id, keepIds.length ? keepIds : [0]]);
    for (const t of clean) {
      if (t.id) {
        await pool.query(
          'UPDATE ticket_tiers SET name = $2, note = $3, price_cents = $4, qty = $5, sort = $6, active = $7, stock = $9, audience = $10, phase = $11 WHERE id = $1 AND event_id = $8',
          [t.id, t.name, t.note, t.price_cents, t.qty, t.sort, t.active, id, t.stock, t.audience, t.phase]);
      } else {
        await pool.query(
          'INSERT INTO ticket_tiers (event_id, name, note, price_cents, qty, sort, active, stock, audience, phase) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
          [id, t.name, t.note, t.price_cents, t.qty, t.sort, t.active, t.stock, t.audience, t.phase]);
      }
    }
    // The single price doubles as the "from" price on event cards and as the
    // on-sale flag, so keep it at the cheapest active type.
    const from = String((req.body || {}).from || '');
    if (from) {
      if (!/^\d{4}-\d\d-\d\d$/.test(from)) throw httpError(400, 'Choose the day tickets go on sale.');
      const r = await pool.query("UPDATE events SET tickets_from = ($2 || ' 00:00+02')::timestamptz WHERE id = $1 AND ($2 || ' 00:00+02')::timestamptz < starts_at", [id, from]);
      if (!r.rowCount) throw httpError(400, 'Tickets must go on sale before the event starts.');
    }
    const now = (await eventForSale(id)).ticket_phase;
    const activePrices = clean.filter((t) => t.active && t.audience === 'guest' && (!t.phase || t.phase === now)).map((t) => t.price_cents);
    await pool.query('UPDATE events SET ticket_price_cents = $2 WHERE id = $1', [id, activePrices.length ? Math.min.apply(null, activePrices) : null]);
    security.log('ticket_tiers_saved', { event: id, event_title: ev.title, count: clean.length, admin: req.admin && req.admin.id });
    clearPublicCache();
    res.json({ ok: true, tiers: await allTiersFor(id) });
  }));

  // Print more codes: `count` new available tickets (default 20, max 100).
  // When the event has ticket types, `tier_id` says which type the codes are
  // for, each type keeps its own stock.
  admin.post('/tickets/events/:id/generate', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const ev = await eventForSale(id);
    const count = Math.min(Math.max(parseInt((req.body || {}).count, 10) || BATCH, 1), MAX_BATCH);
    const tierId = parseInt((req.body || {}).tier_id, 10);
    let tier = null;
    if (Number.isFinite(tierId) && tierId > 0) {
      const { rows } = await pool.query('SELECT id, name FROM ticket_tiers WHERE id = $1 AND event_id = $2', [tierId, id]);
      tier = rows[0] || null;
      if (!tier) throw httpError(404, 'Ticket type not found for this event.');
    } else {
      const { rows } = await pool.query('SELECT count(*)::int AS n FROM ticket_tiers WHERE event_id = $1 AND active', [id]);
      if (rows[0].n > 0) throw httpError(400, 'This event has ticket types. Choose which type to print codes for.');
    }
    const codes = [];
    for (let i = 0; i < count; i++) {
      // RNBXXXXXXXX: one continuous string, random and unique (the UNIQUE
      // constraint catches a rare clash).
      let code;
      for (let tries = 0; tries < 5; tries++) {
        code = newTicketCode();
        const dup = await pool.query('SELECT 1 FROM tickets WHERE code = $1', [code]);
        if (!dup.rowCount) break;
      }
      codes.push(code);
    }
    if (tier) {
      await pool.query(
        `INSERT INTO tickets (event_id, code, tier_id, tier_name) SELECT $1, c, $3, $4 FROM unnest($2::text[]) AS c`, [id, codes, tier.id, tier.name]);
    } else {
      await pool.query(
        `INSERT INTO tickets (event_id, code) SELECT $1, c FROM unnest($2::text[]) AS c`, [id, codes]);
    }
    security.log('tickets_generated', { event: id, event_title: ev.title, count, tier: tier ? tier.name : '', admin: req.admin && req.admin.id });
    res.status(201).json({ ok: true, added: codes.length, codes });
  }));

  // One "Held" test ticket, for checking that the door link really works:
  // scanning its QR opens the check page, and once it is marked Sold the page
  // turns to a valid ticket. Created once and then reused (idempotent), on the
  // soonest upcoming event (or the most recent one if nothing is upcoming).
  admin.post('/tickets/test', wrap(async (req, res) => {
    const found = await pool.query(`SELECT id, code, status, event_id FROM tickets WHERE code = 'RNBTEST0001' LIMIT 1`);
    if (found.rowCount) return res.json({ ok: true, ticket: found.rows[0], created: false });
    const nxt = await pool.query(`SELECT id, title FROM events ORDER BY (starts_at > now()) DESC, starts_at LIMIT 1`);
    if (!nxt.rowCount) throw httpError(400, 'Add an event first, the test ticket needs one to sit on.');
    const ev = nxt.rows[0];
    const { rows } = await pool.query(
      `INSERT INTO tickets (event_id, code, status, buyer_name, buyer_phone)
       VALUES ($1, 'RNBTEST0001', 'reserved', 'Test ticket', '+263771674200')
       RETURNING id, code, status, event_id`,
      [ev.id]);
    security.log('ticket_test_created', { event: ev.id, event_title: ev.title, admin: req.admin && req.admin.id });
    clearPublicCache();
    res.status(201).json({ ok: true, ticket: rows[0], created: true });
  }));

  // Carry-over: unsold codes printed for events that already ended move to the
  // next upcoming event, so stock isn't wasted when an event is over.
  admin.post('/tickets/housekeep', wrap(async (req, res) => {
    const nxt = await pool.query(
      `SELECT id, title FROM events WHERE starts_at > now() ORDER BY starts_at LIMIT 1`);
    if (!nxt.rowCount) return res.json({ ok: true, moved: 0, to: null });
    const target = nxt.rows[0];
    // Only untyped codes move: a tiered code belongs to a ticket type of the
    // event it was printed for, so it can't follow to a different event.
    const r = await pool.query(
      `UPDATE tickets t SET event_id = $1
        WHERE t.status = 'available' AND t.tier_id IS NULL
          AND t.event_id IN (SELECT id FROM events WHERE starts_at <= now())`,
      [target.id]);
    security.log('tickets_housekeep', { moved: r.rowCount, to: target.title, admin: req.admin && req.admin.id });
    clearPublicCache();
    res.json({ ok: true, moved: r.rowCount, to: target.title });
  }));

  // Door check: is this code valid right now?
  admin.get('/tickets/check/:code', wrap(async (req, res) => {
    const code = String(req.params.code || '').trim().toUpperCase().slice(0, 40);
    if (!code) throw httpError(400, 'Type or scan a ticket code.');
    const { rows } = await pool.query(
      `SELECT t.code, t.status, t.buyer_name, t.buyer_phone, t.used_at, t.used_by, e.id AS event_id, e.title AS event_title,
              e.starts_at, e.venue, o.ref AS order_ref, o.pay_method = 'test' AS test, ${DOOR}
         FROM tickets t JOIN events e ON e.id = t.event_id LEFT JOIN orders o ON o.id = t.order_id
        WHERE t.code = $1`, [code]);
    const t = rows[0];
    if (!t) return res.json({ found: false });
    res.json({
      found: true, code: t.code, status: t.status, valid: !doorNo(t), words: doorNo(t),
      event: { id: t.event_id, title: t.event_title, starts_at: t.starts_at, venue: t.venue },
      buyer: t.buyer_name, phone: t.buyer_phone, used_at: t.used_at, used_by: t.used_by, order_ref: t.order_ref,
    });
  }));

  // Lets one ticket in. One statement, so when two phones scan the same ticket only the first gets a yes.
  admin.post('/tickets/check/:code/in', wrap(async (req, res) => {
    const code = String(req.params.code || '').trim().toUpperCase().slice(0, 40);
    const who = (req.admin && req.admin.name) || 'admin';
    const r = await pool.query(
      `UPDATE tickets t SET status = 'used', used_at = now(), used_by = $2
         FROM (SELECT e.id, ${DOOR} FROM events e) e
        WHERE t.code = $1 AND t.status = 'sold' AND e.id = t.event_id AND e.door = 'open'
          AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = t.order_id AND o.pay_method = 'test') RETURNING t.code`, [code, who]);
    if (!r.rowCount) {
      const { rows } = await pool.query("SELECT t.status, t.used_by, e.starts_at, o.pay_method = 'test' AS test, " + DOOR + ' FROM tickets t JOIN events e ON e.id = t.event_id LEFT JOIN orders o ON o.id = t.order_id WHERE t.code = $1', [code]);
      if (!rows.length) throw httpError(404, 'Ticket not found.');
      throw httpError(409, `${doorNo(rows[0]) || 'That did not work. Scan the ticket again'}${rows[0].status === 'used' && rows[0].used_by ? ` by ${rows[0].used_by}` : ''}. Do not let this ticket in.`);
    }
    security.log('ticket_status', { ticket: code, status: 'used', by: who });
    res.json({ ok: true });
  }));

  // Change a ticket's state at the door: used (checked in), void, or put back.
  admin.post('/tickets/:id/status', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const status = String((req.body || {}).status || '');
    if (!['used', 'void', 'available', 'sold'].includes(status)) throw httpError(400, 'Unknown ticket status.');
    if (['used', 'sold'].includes(status) && (await pool.query("SELECT 1 FROM tickets t JOIN orders o ON o.id = t.order_id WHERE t.id = $1 AND o.pay_method = 'test'", [id])).rowCount) throw httpError(400, 'This is a practice ticket. It does not let anyone in.');
    const who = cleanText((req.body || {}).who, 120, 'Name') || (req.admin && req.admin.name) || 'admin';
    const r = await pool.query(
      `UPDATE tickets SET status = $2,
              used_at = CASE WHEN $2 = 'used' THEN now() ELSE used_at END,
              used_by = CASE WHEN $2 = 'used' THEN $3 ELSE used_by END,
              sold_at = CASE WHEN $2 IN ('sold', 'used') AND sold_at IS NULL THEN now() ELSE sold_at END
        WHERE id = $1 AND ($2 <> 'used' OR status <> 'used') RETURNING code`, [id, status, who]);
    if (!r.rowCount) {
      // One ticket, one entry: when two phones scan it together, only the first gets a yes.
      const { rows } = await pool.query('SELECT used_by FROM tickets WHERE id = $1', [id]);
      if (!rows.length) throw httpError(404, 'Ticket not found.');
      throw httpError(409, `Already checked in${rows[0].used_by ? ` by ${rows[0].used_by}` : ''}. Do not let this ticket in again.`);
    }
    security.log('ticket_status', { ticket: r.rows[0].code, status, by: who });
    res.json({ ok: true });
  }));

  // Every unsold code of one event, gone for good. Held, sold and checked-in
  // tickets belong to somebody, so they always stay.
  admin.delete('/tickets/events/:id/unsold', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const r = await pool.query("DELETE FROM tickets WHERE event_id = $1 AND status = 'available' AND order_id IS NULL", [id]);
    security.log('tickets_unsold_deleted', { event: id, count: r.rowCount, admin: req.admin && req.admin.id });
    clearPublicCache();
    res.json({ ok: true, deleted: r.rowCount });
  }));

  // Delete a printed code for good. Sold and checked-in tickets are records of
  // a payment/entry, so they can't be deleted, void them instead.
  admin.delete('/tickets/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const t = await pool.query('SELECT code, status FROM tickets WHERE id = $1', [id]);
    if (!t.rowCount) throw httpError(404, 'Ticket not found.');
    if (['sold', 'used'].includes(t.rows[0].status)) {
      throw httpError(400, 'That ticket was sold or checked in, so it is kept as a record. Void it instead.');
    }
    await pool.query('DELETE FROM tickets WHERE id = $1', [id]);
    security.log('ticket_deleted', { ticket: t.rows[0].code, admin: req.admin && req.admin.id });
    res.json({ ok: true });
  }));

  // Finance lives in server.js (/api/admin/finance) so merch and tickets are
  // counted in one place; this module only owns the ticket codes.

  return {};
};
