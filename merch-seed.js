'use strict';
// One-time import of merch items whose photos ship with the site
// (public/img/merch/). Runs once after a deploy: each item is added to the
// shop with its photo, with "Price coming soon" until the admin sets a price.
// An item already in the shop under the same name is left alone, and the
// whole batch is marked done in settings so it never runs again (deleting an
// item in the admin panel keeps it deleted).
const { pool, insertMedia } = require('./db');
const { processImage } = require('./images');

const BATCH = '_merch_seed_2026_12';
const ITEMS = [
  {
    file: 'pink-trucker-cap', name: 'Pink Trucker Cap', category: 'headwear', sizes: '',
    description: 'Pink and white mesh trucker cap with the raised RnB Dancehall Lovers logo, "Old is the new vibe" and the 00 number on the side. Adjustable snapback, one size.',
  },
  {
    file: 'pink-cropped-jersey', name: 'Pink Cropped Jersey', category: 'clothing', sizes: 'S\nM\nL\nXL',
    description: 'Cropped mesh football jersey in pink with the RnB Dancehall Lovers logo on the front, 00 on the sleeves and a raw-cut hem.',
  },
  {
    file: 'navy-cropped-jersey', name: 'Navy Cropped Jersey', category: 'clothing', sizes: 'S\nM\nL\nXL',
    description: 'Cropped mesh football jersey in navy with orange and white sleeve stripes, the RnB Dancehall Lovers logo and "Old is the new vibe" on the front.',
  },
  {
    file: 'baseball-jersey', name: 'Baseball Jersey', category: 'clothing', sizes: 'S\nM\nL\nXL\nXXL',
    description: 'White button-up baseball jersey with one brown and one orange sleeve, a music-note print and the RnB Dancehall Lovers logo on the chest.',
  },
];

async function asset(env, path) {
  const res = await env.ASSETS.fetch(new Request(`https://assets.local${path}`));
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function seedMerch(env) {
  if (!env || !env.ASSETS) return;
  // Claim the batch so two copies of the Worker don't both add the items.
  const claim = await pool.query(
    "INSERT INTO settings (key, value) VALUES ($1, 'running') ON CONFLICT (key) DO NOTHING RETURNING key", [BATCH]);
  if (!claim.rowCount) return;
  try {
    for (const it of ITEMS) {
      const have = await pool.query('SELECT 1 FROM products WHERE lower(name) = lower($1)', [it.name]);
      if (have.rowCount) continue;
      const img = await processImage(
        await asset(env, `/img/merch/${it.file}.webp`),
        await asset(env, `/img/merch/${it.file}-thumb.webp`));
      const { rows } = await pool.query(
        `INSERT INTO products (name, description, price_cents, sizes, active, category, in_stock, sort)
         VALUES ($1, $2, NULL, $3, true, $4, true, (SELECT COALESCE(max(sort), 0) + 1 FROM products)) RETURNING id`,
        [it.name, it.description, it.sizes, it.category]);
      try {
        await insertMedia({ category: 'product', caption: '', eventId: null, img, productId: rows[0].id });
      } catch (err) {
        await pool.query('DELETE FROM products WHERE id = $1', [rows[0].id]).catch(() => {});
        throw err;
      }
      console.log(`[merch] added ${it.name}`);
    }
    await pool.query("UPDATE settings SET value = 'done' WHERE key = $1", [BATCH]);
  } catch (err) {
    // Let the next run try again (items already added are skipped by name).
    await pool.query('DELETE FROM settings WHERE key = $1', [BATCH]).catch(() => {});
    throw err;
  }
}

module.exports = { seedMerch, ITEMS };
