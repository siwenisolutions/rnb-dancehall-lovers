'use strict';
// Business accounts in the app, by invitation: the team invites a member in the CRM (Vendors → Business
// accounts), and the member fills in the details. The business is then its own account in the app, with its
// own profile (people.js). It sends in events and merch; each one waits
// until the team puts it live, and then it is an ordinary event or shop item on the website.
const express = require('express');
const security = require('./security');
const audit = require('./audit');
const mail = require('./mail');
const { detectVideo } = require('./images');
const { likeOfficial } = require('./people');

const CATS = ['Event organiser', 'Venue', 'Artist', 'DJ', 'Brand'];
const MERCH = ['clothing', 'headwear', 'accessories', 'drinkware'];
const MAX_WAITING = 10;

// One order as its organiser sees it.
function orderOut(o, items) {
  const all = Array.isArray(o.items) ? o.items : [], ticket = o.kind === 'ticket';
  const lines = ticket ? all : all.filter((l) => items.some((i) => i.product_id === Number(l.product_id)));
  const [first, ...rest] = String(o.name || 'Customer').trim().split(/\s+/);
  const state = ['paid', 'sent', 'delivered'].includes(o.status) ? 'paid' : o.status === 'pending' ? 'waiting' : 'cancelled';
  return {
    ref: o.ref, kind: o.kind, customer: rest.length ? `${first} ${rest[rest.length - 1][0].toUpperCase()}` : first, state, status: o.status, method: o.pay_method, at: o.created_at,
    total_cents: ticket ? o.total_cents : lines.reduce((n, l) => n + (l.price_cents || 0) * (l.qty || 1), 0),
    lines: lines.map((l) => { const i = items.find((x) => (ticket ? x.event_id === o.event_id : x.product_id === Number(l.product_id))); return { item: i ? i.id : 0, name: String(l.name || '').slice(0, 160), size: l.size || '', qty: l.qty || 1 }; }),
  };
}

module.exports = function organisers(app, admin, d) {
  const { pool, httpError, wrap, cleanText, parseId, parseEventTime, upload, processImage, insertMedia, forgetMediaFiles, assertRoomFor, cors, member, clearPublicCache, later, siteUrl } = d;
  const body = express.json({ limit: '10kb' });
  app.options(/^\/api\/app\/organiser(\/|$)/, cors);

  const mine = async (id) => (await pool.query(`SELECT o.*, b.id AS account_id, CASE WHEN b.photo <> '' THEN left(md5(b.photo), 8) ELSE '' END AS photo
      FROM organisers o LEFT JOIN buyers b ON b.owner_id = o.buyer_id WHERE o.buyer_id = $1`, [id])).rows[0];
  // Nothing for someone who was only invited, or whose business account was stopped.
  const orgOut = (o) => (o && ['waiting', 'yes'].includes(o.status) ? { name: o.name, category: o.category, bio: o.bio, status: o.status, photo: o.photo ? `/api/app/people/${o.account_id}/photo?v=${o.photo}` : '' } : null);
  const ITEMS = `SELECT i.*, COALESCE((SELECT count(*)::int FROM tickets t WHERE t.event_id = i.event_id AND t.status IN ('sold', 'used')), 0) AS sold,
      (i.event_id IS NOT NULL OR i.product_id IS NOT NULL) AS on_site FROM organiser_items i`;
  const itemOut = (i) => ({ id: i.id, kind: i.kind, ...i.data, status: i.status === 'live' && !i.on_site ? 'removed' : i.status, note: i.note, photo: i.media_id ? `/media/${i.media_id}.webp` : '', event_id: i.event_id, product_id: i.product_id, sold: i.sold, at: i.created_at });

  // What people bought of theirs in the last 60 days: tickets to their events, and only their own lines of a
  // merch order. The buyer is a first name and an initial; contact details stay with the team.
  async function salesOf(items) {
    const events = items.map((i) => i.event_id).filter(Boolean), products = items.map((i) => i.product_id).filter(Boolean);
    if (!events.length && !products.length) return [];
    const { rows } = await pool.query(`SELECT o.ref, o.kind, o.event_id, o.name, o.items, o.total_cents, o.pay_method, o.status, o.created_at FROM orders o
        WHERE o.pay_method <> 'test' AND o.created_at > now() - interval '60 days'
          AND ((o.kind = 'ticket' AND o.event_id = ANY($1::int[]))
            OR (o.kind = 'merch' AND EXISTS (SELECT 1 FROM jsonb_array_elements(o.items) x WHERE (x->>'product_id')::int = ANY($2::int[]))))
        ORDER BY o.id DESC LIMIT 300`, [events, products]);
    return rows.map((o) => orderOut(o, items));
  }
  app.get('/api/app/organiser', cors, member, wrap(async (req, res) => {
    const [o, items] = await Promise.all([mine(req.me.id), pool.query(`${ITEMS} WHERE i.buyer_id = $1 ORDER BY i.id DESC LIMIT 50`, [req.me.id])]);
    res.json({ organiser: orgOut(o), invited: !!o && o.status === 'invited', items: items.rows.map(itemOut), orders: o && o.status === 'yes' ? await salesOf(items.rows) : [] });
  }));
  app.post('/api/app/organiser', cors, body, member, wrap(async (req, res) => {
    const b = req.body || {}, name = cleanText(b.name, 60, 'The organisation name'), bio = cleanText(b.bio, 150, 'The bio');
    if (name.length < 2) throw httpError(400, 'Add the organisation name.');
    if (b.agree !== true) throw httpError(400, 'Confirm that you can run this account.');
    if (likeOfficial(name)) throw httpError(400, 'That name is not available.');
    const r = await pool.query(`WITH o AS (UPDATE organisers SET name = $2, category = $3, bio = $4, status = 'yes', created_at = now() WHERE buyer_id = $1 AND status = 'invited' RETURNING *),
        b AS (INSERT INTO buyers (name, category, bio, owner_id) SELECT name, category, bio, buyer_id FROM o ON CONFLICT (owner_id) DO UPDATE SET name = EXCLUDED.name, category = EXCLUDED.category, bio = EXCLUDED.bio, is_public = true)
        SELECT 1 FROM o`, [req.me.id, name, CATS.includes(b.category) ? b.category : CATS[0], bio]);
    if (!r.rowCount) throw httpError(403, 'Business accounts are by invitation. Message our team if you would like one.');
    audit.log('web', 'organiser_opened', req.me.email || 'member', name);
    res.status(201).json({ organiser: orgOut(await mine(req.me.id)) });
  }));

  // What was typed, checked the way the CRM checks its own events and shop items.
  function eventFrom(b) {
    const title = cleanText(b.title, 120, 'The event name'), venue = cleanText(b.venue, 80, 'The venue'), city = cleanText(b.city, 40, 'The city');
    if (title.length < 3) throw httpError(400, 'Give the event a name.');
    if (venue.length < 2) throw httpError(400, 'Add the venue.');
    if (new Date(parseEventTime(b.starts_at)) < Date.now() + 3600000) throw httpError(400, 'Pick a start time at least an hour from now.');
    let list; try { list = JSON.parse(b.tiers || '[]'); } catch { list = []; }
    if (!Array.isArray(list) || !list.length || list.length > 6) throw httpError(400, 'Add between 1 and 6 ticket types.');
    const tiers = list.map((t) => {
      const name = cleanText(t && t.name, 40, 'The ticket name'), cents = Math.round(Number(t && t.price) * 100), stock = Number(t && t.qty);
      if (name.length < 2) throw httpError(400, 'Name every ticket type.');
      if (!(cents > 0 && cents <= 500000)) throw httpError(400, 'Ticket prices must be between $0.01 and $5,000.');
      if (!Number.isInteger(stock) || stock < 1 || stock > 20000) throw httpError(400, 'Each ticket type needs 1 to 20,000 tickets.');
      return { name, price_cents: cents, stock };
    });
    return { title, venue, city, starts_at: b.starts_at, about: cleanText(b.about, 1000, 'About'), tiers };
  }
  function merchFrom(b) {
    const title = cleanText(b.title, 80, 'The product name'), cents = Math.round(Number(b.price) * 100);
    if (title.length < 2) throw httpError(400, 'Give the product a name.');
    if (!(cents > 0 && cents <= 200000)) throw httpError(400, 'The price must be between $0.01 and $2,000.');
    return { title, price_cents: cents, category: MERCH.includes(b.category) ? b.category : '', sizes: cleanText(b.sizes, 120, 'The sizes'), about: cleanText(b.about, 1000, 'The description') };
  }
  app.post('/api/app/organiser/items', cors, member, upload.single('photo'), wrap(async (req, res) => {
    const o = await mine(req.me.id), b = req.body || {}, kind = b.kind === 'merch' ? 'merch' : 'event';
    if (!o || o.status !== 'yes') throw httpError(403, 'The team has to approve your business account first.');
    const data = kind === 'event' ? eventFrom(b) : merchFrom(b);
    const n = await pool.query("SELECT count(*)::int AS n FROM organiser_items WHERE buyer_id = $1 AND status = 'waiting'", [req.me.id]);
    if (n.rows[0].n >= MAX_WAITING) throw httpError(429, `You already have ${MAX_WAITING} waiting for the team.`);
    if (!req.file) throw httpError(400, 'Add a photo.');
    if (detectVideo(req.file.buffer)) throw httpError(400, 'Please add a photo, not a video.');
    await assertRoomFor(req.file.size);
    const media = await insertMedia({ category: 'app', caption: '', eventId: null, img: await processImage(req.file.buffer, req.file.thumb && req.file.thumb.buffer) });
    const { rows } = await pool.query('INSERT INTO organiser_items (buyer_id, kind, data, media_id) VALUES ($1, $2, $3, $4) RETURNING id', [req.me.id, kind, JSON.stringify(data), media]);
    audit.log('web', 'organiser_sent', req.me.email || 'member', `${kind}: ${data.title}`);
    res.status(201).json({ item: itemOut((await pool.query(`${ITEMS} WHERE i.id = $1`, [rows[0].id])).rows[0]) });
  }));
  const dropPhoto = async (id) => { if (!id) return; await pool.query('DELETE FROM media WHERE id = $1', [id]); forgetMediaFiles(id); };
  // Something not live yet can simply be taken back.
  app.delete('/api/app/organiser/items/:id', cors, member, wrap(async (req, res) => {
    const r = await pool.query("DELETE FROM organiser_items WHERE id = $1 AND buyer_id = $2 AND status <> 'live' RETURNING media_id", [parseId(req.params.id), req.me.id]);
    if (!r.rowCount) throw httpError(400, 'This is already live. Message the team to change or cancel it.');
    await dropPhoto(r.rows[0].media_id);
    res.json({ ok: true });
  }));

  // ---------- CRM ----------
  admin.get('/organisers', wrap(async (req, res) => {
    const [people, items] = await Promise.all([
      pool.query("SELECT o.buyer_id AS id, o.name, o.category, o.bio, o.status, o.created_at, b.name AS person, b.email, b.phone FROM organisers o JOIN buyers b ON b.id = o.buyer_id ORDER BY o.status = 'waiting' DESC, o.created_at DESC LIMIT 100"),
      pool.query(`SELECT x.*, o.name AS organiser FROM (${ITEMS}) x JOIN organisers o ON o.buyer_id = x.buyer_id ORDER BY x.status = 'waiting' DESC, x.id DESC LIMIT 60`)]);
    res.json({ organisers: people.rows, items: items.rows.map((i) => ({ ...itemOut(i), organiser: i.organiser })) });
  }));
  const tell = (email, subject, lines) => { if (mail.on() && email) later(mail.sendNote({ to: email, subject, lines, site: siteUrl() }).catch((err) => security.log('organiser_mail_failed', { message: String(err.message).slice(0, 120) }))); };
  admin.post('/organisers', wrap(async (req, res) => {
    const typed = String((req.body || {}).who || '').trim().toLowerCase().replace(/^@/, '').slice(0, 200);
    const { rows: [b] } = await pool.query(`SELECT id, name, email, email_ok_at FROM buyers WHERE owner_id IS NULL AND NOT official AND $1 <> '' AND ${typed.includes('@') ? 'email' : 'lower(handle)'} = $1 ORDER BY id LIMIT 1`, [typed]);
    if (!b) throw httpError(404, 'Nobody in the app uses that yet. Ask them to make their own account first.');
    if (typed.includes('@') && !b.email_ok_at) throw httpError(400, 'They still have to confirm their email. Ask them to press the button in the email we sent them, or invite them by username.');
    const r = await pool.query(`INSERT INTO organisers (buyer_id, name, status) VALUES ($1, '', 'invited')
        ON CONFLICT (buyer_id) DO UPDATE SET status = 'invited', created_at = now() WHERE organisers.status = 'no'`, [b.id]);
    if (!r.rowCount) throw httpError(400, 'They are already on this list.');
    audit.log('admin', 'organiser_invited', req.admin.email, b.name || typed);
    tell(b.email, 'You are invited to open a business account', ['The R&B Dancehall Lovers team invited you to run a business account in the app. It has its own name, photo and followers, apart from your personal account.', 'Open the app, go to your profile and press Open your business account.']);
    res.json({ ok: true, name: b.name || typed });
  }));
  admin.post('/organisers/:id/:what', wrap(async (req, res) => {
    const id = parseId(req.params.id), what = req.params.what;
    if (!['yes', 'no'].includes(what)) throw httpError(404, 'Not found.');
    // The business shows in the app from the moment it is approved, and is hidden when it is stopped.
    const r = await pool.query(`WITH o AS (UPDATE organisers SET status = $2 WHERE buyer_id = $1 AND status <> $2 AND ($2 = 'no' OR name <> '') RETURNING buyer_id, name),
        a AS (UPDATE buyers SET is_public = $2 = 'yes' WHERE owner_id = (SELECT buyer_id FROM o))
        SELECT o.name, b.email FROM o JOIN buyers b ON b.id = o.buyer_id`, [id, what]);
    if (r.rowCount) {
      audit.log('admin', 'organiser_' + what, req.admin.email, r.rows[0].name || 'invitation');
      if (r.rows[0].name) tell(r.rows[0].email, what === 'yes' ? 'Your business account is approved' : 'About your business account',
        what === 'yes' ? ['You can now post as your business, and send in events and merch: open your profile in the app, then your business.', 'The team checks each event and product before it goes live.'] : ['Your business account is closed for now. Reply to this email if you have questions.']);
    }
    res.json({ ok: true });
  }));
  admin.post('/organiser-items/:id/:what', wrap(async (req, res) => {
    const id = parseId(req.params.id), what = req.params.what, note = cleanText((req.body || {}).note, 300, 'The reason');
    if (!['live', 'no'].includes(what)) throw httpError(404, 'Not found.');
    const { rows: [i] } = await pool.query("SELECT i.kind, i.data, b.email FROM organiser_items i JOIN buyers b ON b.id = i.buyer_id WHERE i.id = $1", [id]);
    if (!i) throw httpError(404, 'Not found.');
    const x = i.data;
    if (what === 'live' && i.kind === 'event' && new Date(parseEventTime(x.starts_at)) < new Date()) throw httpError(400, 'The start time has passed.');
    // One statement each, so it all happens or none of it does, and two taps make one event.
    const claim = (col) => `n AS (SELECT nextval(pg_get_serial_sequence('${col}s', 'id'))::int AS id),
      i AS (UPDATE organiser_items SET status = 'live', ${col}_id = (SELECT id FROM n) WHERE id = $1 AND status = 'waiting' RETURNING media_id)`;
    let r;
    if (what === 'no') r = await pool.query("UPDATE organiser_items SET status = 'no', note = $2 WHERE id = $1 AND status = 'waiting'", [id, note]);
    else if (i.kind === 'event') {
      r = await pool.query(`WITH ${claim('event')},
        e AS (INSERT INTO events (id, title, venue, starts_at, description, cover_media_id) SELECT n.id, $2, $3, $4, $5, i.media_id FROM n, i RETURNING id),
        m AS (UPDATE media SET category = 'flyer', slot = 'tickets', event_id = n.id FROM n, i WHERE media.id = i.media_id),
        t AS (INSERT INTO ticket_tiers (event_id, name, price_cents, stock, sort) SELECT e.id, x.name, x.cents, x.stock, x.sort FROM e, unnest($6::text[], $7::int[], $8::int[]) WITH ORDINALITY AS x(name, cents, stock, sort))
        SELECT id FROM e`, [id, x.title, [x.venue, x.city].filter(Boolean).join(', '), parseEventTime(x.starts_at), x.about, x.tiers.map((t) => t.name), x.tiers.map((t) => t.price_cents), x.tiers.map((t) => t.stock)]);
    } else {
      r = await pool.query(`WITH ${claim('product')},
        p AS (INSERT INTO products (id, name, description, price_cents, sizes, category, sort) SELECT n.id, $2, $3, $4, $5, $6, (SELECT COALESCE(max(sort), 0) + 1 FROM products) FROM n, i RETURNING id),
        m AS (UPDATE media SET category = 'product', product_id = n.id FROM n, i WHERE media.id = i.media_id)
        SELECT id FROM p`, [id, x.title, x.about, x.price_cents, x.sizes.split(',').map((s) => s.trim().slice(0, 20)).filter(Boolean).slice(0, 15).join('\n'), x.category]);
    }
    if (!r.rowCount) throw httpError(400, 'This one has already been decided.');
    clearPublicCache();
    audit.log('admin', `organiser_item_${what}`, req.admin.email, x.title);
    tell(i.email, what === 'live' ? `${x.title} is live` : `About ${x.title}`, what === 'live' ? ['The team approved it. It is now on the website and in the app.'] : ['The team did not put this live.', note || 'Reply to this email if you have questions.']);
    res.json({ ok: true });
  }));
};
module.exports.orderOut = orderOut;
