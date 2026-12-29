'use strict';

// Vendors (Admin → Vendors): the people and companies around a night. Two kinds
// of money are kept apart: a stall pays us to trade at an event ('in'), and a
// supplier such as sound, security or a photographer is paid by us ('out').
//
// Every booking joins one vendor to one event with its own fee, what has been
// paid so far and where the vendor stands. All of it sits behind the admin login.

const audit = require('./audit');

const KINDS = ['Food', 'Drinks', 'Clothing', 'Beauty', 'Ticket outlet', 'Sound and lighting', 'Security', 'Photo and video', 'Transport', 'Other'];
const VENDOR_STATUS = ['pending', 'approved', 'blocked'];
const BOOKING_STATUS = ['requested', 'confirmed', 'arrived', 'cancelled'];
const MAX_CENTS = 100000000;

module.exports = function vendors(admin, d) {
  const { pool, httpError, wrap, cleanText, parseId } = d;

  function pick(value, list, fallback, field) {
    if (value === undefined || value === null || value === '') return fallback;
    if (!list.includes(value)) throw httpError(400, `Please choose a ${field} from the list.`);
    return value;
  }
  function cents(value, field) {
    if (value === undefined || value === null || value === '') return 0;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n > MAX_CENTS) throw httpError(400, `${field} must be an amount of money, for example 50 or 50.00.`);
    return n;
  }
  function vendorFrom(b) {
    const name = cleanText(b.name, 120, 'Vendor name');
    if (!name) throw httpError(400, 'Please add the vendor’s name.');
    const email = cleanText(b.email, 200, 'Email').toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'That email address does not look right.');
    const phone = cleanText(b.phone, 30, 'Phone').replace(/[\s()-]/g, '');
    if (phone && !/^\+?\d{7,15}$/.test(phone)) throw httpError(400, 'That phone number does not look right.');
    return [name, pick(b.kind, KINDS, 'Other', 'type'), b.money === 'out' ? 'out' : 'in', cleanText(b.contact_name, 120, 'Contact person'),
      phone, email, cleanText(b.city, 80, 'City'), cleanText(b.notes, 2000, 'Notes'), pick(b.status, VENDOR_STATUS, 'pending', 'status')];
  }
  function bookingFrom(b) {
    const fee = cents(b.fee_cents, 'The fee');
    const paid = cents(b.paid_cents, 'The amount paid');
    if (paid > fee) throw httpError(400, 'The amount paid is more than the fee. Please check both.');
    return [cleanText(b.stall, 60, 'Stall'), fee, paid, pick(b.status, BOOKING_STATUS, 'requested', 'status'), cleanText(b.note, 500, 'Note')];
  }

  // Two vendors can't share an email: it is what they log in with.
  async function saved(run) {
    try { return await run(); } catch (err) {
      if (/duplicate key|vendors_email_idx/i.test(err.message)) throw httpError(400, 'Another vendor already uses that email.');
      throw err;
    }
  }

  async function all() {
    const [v, b, e] = await Promise.all([
      pool.query(`SELECT id, name, kind, money, contact_name, phone, email, city, about, notes, status, created_at, last_login_at,
                         password_hash <> '' AS can_log_in, (invite_expires > now()) IS TRUE AS invited,
                         (SELECT count(*)::int FROM vendor_items i WHERE i.vendor_id = vendors.id) AS item_count FROM vendors ORDER BY lower(name), id`),
      pool.query(`SELECT b.id, b.vendor_id, b.event_id, b.stall, b.fee_cents, b.paid_cents, b.status, b.note, b.ask, e.title AS event_title, e.starts_at
                    FROM vendor_bookings b JOIN events e ON e.id = b.event_id ORDER BY e.starts_at DESC, b.id`),
      pool.query('SELECT id, title, starts_at FROM events ORDER BY starts_at DESC'),
    ]);
    const mine = new Map();
    for (const row of b.rows) { if (!mine.has(row.vendor_id)) mine.set(row.vendor_id, []); mine.get(row.vendor_id).push(row); }
    return { vendors: v.rows.map((x) => ({ ...x, bookings: mine.get(x.id) || [] })), events: e.rows, kinds: KINDS };
  }

  admin.get('/vendors', wrap(async (req, res) => { res.json(await all()); }));

  admin.post('/vendors', wrap(async (req, res) => {
    const v = vendorFrom(req.body || {});
    const { rows } = await saved(() => pool.query(
      `INSERT INTO vendors (name, kind, money, contact_name, phone, email, city, notes, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`, v));
    audit.log('admin', 'vendor_added', v[0], v[1]);
    res.status(201).json({ id: rows[0].id, ...(await all()) });
  }));

  admin.put('/vendors/:id', wrap(async (req, res) => {
    const v = vendorFrom(req.body || {});
    const r = await saved(() => pool.query(
      `UPDATE vendors SET name = $2, kind = $3, money = $4, contact_name = $5, phone = $6, email = $7, city = $8, notes = $9, status = $10, updated_at = now(), session_version = session_version + (CASE WHEN $10 = 'blocked' THEN 1 ELSE 0 END)
        WHERE id = $1`, [parseId(req.params.id), ...v]));
    if (!r.rowCount) throw httpError(404, 'That vendor is no longer in your list.');
    audit.log('admin', 'vendor_changed', v[0], v[8]);
    res.json(await all());
  }));

  admin.delete('/vendors/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const paid = await pool.query('SELECT 1 FROM vendor_bookings WHERE vendor_id = $1 AND paid_cents > 0 LIMIT 1', [id]);
    // Money records stay: a vendor who has paid or been paid is blocked instead.
    if (paid.rowCount) throw httpError(400, 'This vendor has payments on record, so it can’t be deleted. Set the status to Blocked instead.');
    const r = await pool.query('DELETE FROM vendors WHERE id = $1 RETURNING name', [id]);
    if (r.rowCount) audit.log('admin', 'vendor_deleted', r.rows[0].name, '');
    res.json(await all());
  }));

  admin.post('/vendors/:id/bookings', wrap(async (req, res) => {
    const b = req.body || {};
    const vendorId = parseId(req.params.id);
    const eventId = parseId(b.event_id);
    const v = await pool.query('SELECT name, status FROM vendors WHERE id = $1', [vendorId]);
    if (!v.rowCount) throw httpError(404, 'That vendor is no longer in your list.');
    if (v.rows[0].status === 'blocked') throw httpError(400, 'This vendor is blocked. Change the status first.');
    const e = await pool.query('SELECT title FROM events WHERE id = $1', [eventId]);
    if (!e.rowCount) throw httpError(400, 'Please choose an event.');
    const r = await pool.query(
      `INSERT INTO vendor_bookings (vendor_id, event_id, stall, fee_cents, paid_cents, status, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (vendor_id, event_id) DO NOTHING RETURNING id`, [vendorId, eventId, ...bookingFrom(b)]);
    if (!r.rowCount) throw httpError(409, 'This vendor is already booked for that event. Change that booking instead.');
    audit.log('admin', 'vendor_booked', v.rows[0].name, e.rows[0].title);
    res.status(201).json(await all());
  }));

  admin.put('/vendors/bookings/:id', wrap(async (req, res) => {
    const r = await pool.query(
      'UPDATE vendor_bookings SET stall = $2, fee_cents = $3, paid_cents = $4, status = $5, note = $6, updated_at = now() WHERE id = $1 RETURNING vendor_id, paid_cents, fee_cents',
      [parseId(req.params.id), ...bookingFrom(req.body || {})]);
    if (!r.rowCount) throw httpError(404, 'That booking is no longer there.');
    audit.log('admin', 'vendor_booking_changed', '#' + r.rows[0].vendor_id, (r.rows[0].paid_cents / 100) + ' of ' + (r.rows[0].fee_cents / 100) + ' paid');
    res.json(await all());
  }));

  admin.delete('/vendors/bookings/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const r = await pool.query('DELETE FROM vendor_bookings WHERE id = $1 AND paid_cents = 0', [id]);
    if (!r.rowCount) throw httpError(400, 'This booking has a payment on record. Set it to Cancelled instead.');
    audit.log('admin', 'vendor_booking_deleted', '#' + id, '');
    res.json(await all());
  }));

  // Overview → "Needs your attention": real things waiting for someone, worst first.
  admin.get('/attention', wrap(async (req, res) => {
    const { rows } = await pool.query(`SELECT
      (SELECT count(*)::int FROM orders WHERE status = 'paid' AND kind = 'merch' AND pay_method <> 'test') AS to_send,
      (SELECT count(*)::int FROM products WHERE active AND COALESCE(price_cents, 0) = 0) AS no_price,
      (SELECT count(*)::int FROM vendors WHERE status = 'pending') AS vendors_pending,
      (SELECT COALESCE(sum(b.fee_cents - b.paid_cents), 0)::int FROM vendor_bookings b JOIN vendors v ON v.id = b.vendor_id
        WHERE v.money = 'in' AND b.status IN ('confirmed', 'arrived')) AS stall_fees_due,
      (SELECT json_agg(x) FROM (
         SELECT e.id, e.title, count(k.id)::int AS n FROM events e JOIN tickets k ON k.event_id = e.id
          WHERE e.starts_at > now() - interval '12 hours' AND k.status = 'available' AND k.tier_id IS NULL
            AND EXISTS (SELECT 1 FROM ticket_tiers t WHERE t.event_id = e.id AND t.active)
          GROUP BY e.id, e.title) x) AS loose_codes,
      (SELECT count(DISTINCT (post_id, comment_id))::int FROM app_reports WHERE closed_at IS NULL) AS app_reported,
      (SELECT value FROM settings WHERE key = 'legal_documents') AS legal`);
    // Licences and permits that ran out or run out within 60 days, soonest first.
    const today = Date.parse(new Date(Date.now() + 72e5).toISOString().slice(0, 10));
    let papers = [];
    try { papers = JSON.parse(rows[0].legal || '[]'); } catch { /* no list yet */ }
    rows[0].papers = papers.filter((d) => d.expiry_date).map((d) => ({ name: d.name, days: Math.round((Date.parse(d.expiry_date) - today) / 864e5) }))
      .filter((d) => d.days <= 60).sort((a, b) => a.days - b.days);
    const r = rows[0];
    const items = [];
    const s = (n) => (n === 1 ? '' : 's');
    for (const c of r.loose_codes || []) items.push({ icon: 'ticket', goto: 'events', evm: 'tickets', title: `${c.n} ticket code${s(c.n)} without a ticket type`, text: `Buyers of ${c.title} see "Sold out" until this is fixed.`, action: 'Fix tickets' });
    for (const d of r.papers || []) {
      const late = d.days < 0, n = Math.abs(d.days);
      items.push({ icon: 'shield', goto: 'legal', title: late ? `${d.name} has expired` : d.days === 0 ? `${d.name} expires today` : `${d.name} expires in ${n} day${s(n)}`, text: late ? `It ran out ${n} day${s(n)} ago. Renew it and add the new one.` : 'Start the renewal now so there is no gap.', action: 'Open document' });
    }
    if (r.app_reported) items.push({ icon: 'shield', goto: 'photos', title: `${r.app_reported} app post${s(r.app_reported)} or comment${s(r.app_reported)} reported`, text: 'Someone in the app asked you to look. Keep it or remove it.', action: 'Review' });
    if (r.to_send) items.push({ icon: 'bag', goto: 'finance', title: `${r.to_send} paid order${s(r.to_send)} to send`, text: 'The money is in. Pack and send, then mark as sent.', action: 'See orders' });
    if (r.stall_fees_due) items.push({ icon: 'money', goto: 'vendors', title: `$${(r.stall_fees_due / 100).toFixed(2)} in stall fees to come`, text: 'From vendors with a confirmed spot.', action: 'See vendors' });
    if (r.vendors_pending) items.push({ icon: 'store', goto: 'vendors', title: `${r.vendors_pending} vendor${s(r.vendors_pending)} waiting for approval`, text: 'They applied and are waiting to hear from you.', action: 'Review' });
    if (r.no_price) items.push({ icon: 'tag', goto: 'events', evm: 'merch', title: `${r.no_price} shop item${s(r.no_price)} without a price`, text: 'People can only ask about them on WhatsApp.', action: 'Set prices' });
    res.json({ items });
  }));
};
module.exports.KINDS = KINDS;

// What the app shows of a vendor: approved stalls, and approved business accounts of the app. Phone, email,
// contact person, notes, fees and payments never leave the CRM. `merch` and `tickets` say which section it is in.
module.exports.publicVendors = async function publicVendors(pool, upcoming) {
  const [stalls, items, business] = await Promise.all([
    pool.query(`SELECT v.id, v.name, v.kind, v.city, v.about,
        ARRAY(SELECT b.event_id FROM vendor_bookings b WHERE b.vendor_id = v.id AND b.status IN ('confirmed', 'arrived')) AS event_ids
      FROM vendors v WHERE v.status = 'approved' AND v.money = 'in' AND v.password_hash <> 'team' ORDER BY lower(v.name), v.id LIMIT 100`),
    pool.query(`SELECT i.vendor_id, i.name, i.price_cents FROM vendor_items i JOIN vendors v ON v.id = i.vendor_id
      WHERE i.available AND v.status = 'approved' AND v.money = 'in' ORDER BY lower(i.name), i.id LIMIT 2000`),
    pool.query(`SELECT b.id, b.name, b.handle, b.category, b.bio, CASE WHEN b.photo <> '' THEN left(md5(b.photo), 8) ELSE '' END AS photo,
        ARRAY(SELECT i.event_id FROM organiser_items i WHERE i.buyer_id = o.buyer_id AND i.status = 'live' AND i.event_id IS NOT NULL) AS event_ids,
        ARRAY(SELECT i.product_id FROM organiser_items i JOIN products p ON p.id = i.product_id AND p.active WHERE i.buyer_id = o.buyer_id AND i.status = 'live') AS product_ids
      FROM organisers o JOIN buyers b ON b.owner_id = o.buyer_id WHERE o.status = 'yes' AND b.is_public ORDER BY lower(b.name), b.id LIMIT 100`),
  ]);
  return stalls.rows.map((v) => stallOut(v, items.rows, upcoming)).concat(business.rows.map((b) => businessOut(b, upcoming)));
};
function stallOut(v, items, upcoming) {
  const event_ids = v.event_ids.filter((id) => upcoming.includes(id)), outlet = v.kind === 'Ticket outlet';
  return { key: 'v' + v.id, name: v.name, kind: v.kind, city: v.city, about: v.about, photo: '', handle: '', event_ids, product_ids: [],
    items: items.filter((i) => i.vendor_id === v.id).slice(0, 60).map((i) => ({ name: i.name, price_cents: i.price_cents })), merch: !outlet, tickets: outlet || event_ids.length > 0 };
}
function businessOut(b, upcoming) {
  const event_ids = b.event_ids.filter((id) => upcoming.includes(id)), merch = b.category === 'Brand' || b.product_ids.length > 0;
  return { key: 'b' + b.id, name: b.name, kind: b.category, city: '', about: b.bio, photo: b.photo ? `/api/app/people/${b.id}/photo?v=${b.photo}` : '', handle: b.handle || '',
    event_ids, product_ids: b.product_ids, items: [], merch, tickets: b.category !== 'Brand' || event_ids.length > 0 };
}
module.exports.stallOut = stallOut;
module.exports.businessOut = businessOut;
