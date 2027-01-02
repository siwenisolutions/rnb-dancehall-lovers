// Cloudflare Worker entry point for the RnB Dancehall Lovers website.
//
// - /media/<id>: photos and videos, streamed from Neon Object Storage and
//   kept in Cloudflare's cache (they never change: edits get new ids).
// - Everything else that isn't a static file goes to the Express app
//   (server.js): pages, the public API and the admin panel.
// - CSS, JS, images and the welcome video in public/ are served by
//   Cloudflare directly without running this code (static assets).
// - /api/app/listen: the live side of a song's chat in the app (room.js).
// - scheduled(): runs every 5 minutes (wrangler.jsonc) for Drive imports,
//   the twice-daily Megaticket check and the 6-hourly tidy-up.
import { env, waitUntil } from 'cloudflare:workers';
import { handleAsNodeRequest } from 'cloudflare:node';
import { listen } from './room.js';

export { ListeningRoom } from './room.js';

// Bindings for the CommonJS modules (Cloudflare Images, KV flags, background work).
globalThis.__env = env;
globalThis.__waitUntil = waitUntil;

const { app, clearPublicCache } = require('./server');
const { pool, migrate, sweepOrphanFiles, SCHEMA_VERSION } = require('./db');
const storage = require('./storage');
const jobs = require('./jobs');
const megaticket = require('./megaticket');
const visits = require('./visits');
const shop = require('./shop');
const ops = require('./ops');
const { seedMerch } = require('./merch-seed');
const news = require('./news');
const push = require('./push');
const backup = require('./backup');
const { mediaKeyOk } = require('./shared');

const PORT = 3000;
app.listen(PORT);

const IMMUTABLE = 'public, max-age=31536000, immutable';
// Photos and videos: never run as a page, even if opened on their own.
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
};

function jsonError(status, error) {
  return new Response(JSON.stringify({ error }), { status, headers: { 'Content-Type': 'application/json', ...SECURITY } });
}

// Turns a stored photo into a JPEG (for visitors who download or share it).
async function asJpeg(body) {
  const images = env.IMAGES;
  if (!images) return null;
  try {
    const out = await images.input(body).output({ format: 'image/jpeg', quality: 88 });
    return out.response();
  } catch (err) {
    console.warn('[media] jpeg failed:', err.message);
    return null;
  }
}

async function serveMedia(request, url, ctx) {
  const m = /^\/media\/(\d+)(?:\.(webp|jpg|png|mp4|webm))?$/.exec(url.pathname);
  if (!m) return jsonError(404, 'Photo not found.');
  if (request.method !== 'GET' && request.method !== 'HEAD') return jsonError(405, 'Not allowed.');
  const id = Number(m[1]);
  const wantJpg = m[2] === 'jpg';
  const thumb = url.searchParams.get('size') === 'thumb';
  const dl = url.searchParams.has('dl');
  const range = request.headers.get('Range');

  // One cache entry per file version: full or thumbnail, as stored or as JPEG.
  const keyUrl = `${url.origin}/media/${id}${wantJpg ? '.jpg' : ''}${thumb && !wantJpg ? '?size=thumb' : ''}`;
  const cache = caches.default;
  const hit = await cache.match(new Request(keyUrl, { headers: range ? { Range: range } : {} }));
  if (hit) return withDownload(hit, id, dl, wantJpg);

  // Pictures people posted in the app: open to everyone while the post is, otherwise only with their key (shared.js).
  const { rows } = await pool.query(
    `SELECT mime, category = 'app' AS app, category <> 'app' OR EXISTS (
        SELECT 1 FROM app_post_media pm JOIN app_posts p ON p.id = pm.post_id JOIN buyers b ON b.id = p.buyer_id
         WHERE pm.media_id = media.id AND p.hidden_at IS NULL AND (b.is_public OR b.official)
           AND (p.kind <> 'story' OR p.created_at > now() - interval '24 hours')) AS open
       FROM media WHERE id = $1 AND in_bucket AND category <> 'document'`, [id]);
  if (!rows.length || (!rows[0].open && !mediaKeyOk(id, url.searchParams.get('k')))) return jsonError(404, 'Photo not found.');
  const mime = rows[0].mime, open = rows[0].open;
  // A post can be hidden or taken down later, so its pictures are kept for an hour only.
  const keep = !open ? 'private, max-age=3600' : rows[0].app ? 'public, max-age=3600' : IMMUTABLE;
  const video = mime.startsWith('video/');

  let src;
  try {
    // A piece of a video (phones ask for pieces, iPhones insist on it).
    src = await storage.getMedia(id, { thumb: thumb && !video, range: video && range ? range : undefined });
  } catch (err) {
    if (err.notFound) return jsonError(404, 'Photo not found.');
    throw err;
  }

  if (wantJpg && mime.startsWith('image/')) {
    const jpg = await asJpeg(src.body);
    if (jpg) {
      const res = new Response(jpg.body, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': keep, ...SECURITY } });
      if (open) ctx.waitUntil(cache.put(keyUrl, res.clone()));
      return withDownload(res, id, dl, true);
    }
    src = await storage.getMedia(id); // couldn't convert: send the photo as stored
  }

  const headers = {
    'Content-Type': mime,
    'Cache-Control': keep,
    'Accept-Ranges': 'bytes',
    ...SECURITY,
  };
  for (const h of ['Content-Length', 'Content-Range']) if (src.headers.get(h)) headers[h] = src.headers.get(h);
  const res = new Response(request.method === 'HEAD' ? null : src.body, { status: src.status === 206 ? 206 : 200, headers });

  if (!open) return withDownload(res, id, dl, wantJpg);
  if (src.status === 206) {
    // Fill the cache with the whole video in the background, so later
    // visitors (and later pieces) come from Cloudflare.
    ctx.waitUntil(storage.getMedia(id).then((full) => cache.put(keyUrl, new Response(full.body, {
      headers: { 'Content-Type': mime, 'Cache-Control': keep, 'Accept-Ranges': 'bytes', 'Content-Length': full.headers.get('Content-Length') || '' },
    }))).catch(() => {}));
  } else if (request.method === 'GET') {
    ctx.waitUntil(cache.put(keyUrl, res.clone()).catch(() => {}));
  }
  return withDownload(res, id, dl, wantJpg);
}

// Browsers remember to use HTTPS only for this host for a year (not for
// other addresses on the domain: mail and cPanel still run on the old host).
function withHsts(res, url) {
  if (url.protocol !== 'https:' || res.headers.has('Strict-Transport-Security')) return res;
  const out = new Response(res.body, res);
  out.headers.set('Strict-Transport-Security', 'max-age=31536000');
  return out;
}

function withDownload(res, id, dl, jpg) {
  if (!dl) return res;
  const out = new Response(res.body, res);
  out.headers.set('Content-Disposition', `attachment; filename="RnB-Dancehall-Lovers-${id}.${jpg ? 'jpg' : 'webp'}"`);
  return out;
}

// A timed job that failed: in the logs, and in Operations and Sentry.
function jobFailed(name, err) {
  console.warn(`[${name}]`, err.message);
  return ops.reportInBackground({ source: 'worker', level: 'error', message: `${name}: ${err.message}`, page: 'timer', detail: err.stack || '' });
}

const siteUrl = () => (process.env.SITE_URL || 'https://rnbdancehalllovers.co.zw').replace(/\/+$/, '');

// Asks the key-value store first, so a new Worker instance does not wake the database just to hear
// that its tables are already right (the free database has 100 compute hours a month).
// Gives back true when there was nothing left to do.
async function upToDate() {
  if (env.FLAGS && (await env.FLAGS.get('schema-ok')) === SCHEMA_VERSION) return true;
  if (await migrate() === 'current' && env.FLAGS) await env.FLAGS.put('schema-ok', SCHEMA_VERSION);
  return false;
}

let schemaReady = null;

// Hourly-ish jobs, each on its own so one failure doesn't stop the rest.
async function tidyUp() {
  const steps = [
    ['schema', () => migrate()],
    ['merch photos', () => seedMerch(env).then(clearPublicCache)],
    ['drive sync', () => jobs.syncDriveFolders()],
    ['storage sweep', () => sweepOrphanFiles({ max: 25 })],
    ['visitors', () => visits.tidy()],
    ['orders', () => shop.cancelStaleOrders(pool)],
    ['prices', () => shop.refreshFromPrices(pool)],
    ['ops checks', () => ops.runChecks()],
    ['ops tidy', () => ops.tidy()],
  ];
  for (const [name, fn] of steps) {
    try { await fn(); } catch (err) { jobFailed(name, err); }
  }
}

export default {
  async fetch(request, workerEnv, ctx) {
    const url = new URL(request.url);
    // After a deploy, bring the database up to date straight away (not only on the timer).
    // The one-time merch import runs only in the 6-hourly tidy-up: it asks the database, and doing
    // that for every new Worker instance used up the free plan's database hours.
    if (!schemaReady) {
      schemaReady = upToDate().catch((err) => jobFailed('schema', err));
      ctx.waitUntil(schemaReady);
    }
    try {
      // Right after a deploy the new code may ask for a column that is not there yet, so data
      // requests wait for the update (at most 8 seconds). At any other time this is instant.
      if (url.pathname.startsWith('/api/')) await Promise.race([schemaReady, new Promise((ok) => setTimeout(ok, 8000))]);
      if (url.pathname === '/api/app/listen') return await listen(request, url, env);
      if (url.pathname.startsWith('/media/')) return withHsts(await serveMedia(request, url, ctx), url);
      return withHsts(await handleAsNodeRequest(PORT, request), url);
    } catch (err) {
      console.error(`[${new Date().toISOString()}] ${request.method} ${url.pathname}`, err);
      // Show Worker-level failures in Admin → Operations too.
      ops.reportInBackground({
        source: 'worker', level: 'error', message: String((err && err.message) || err),
        page: `${request.method} ${url.pathname}`, detail: (err && err.stack) || '',
        ua: request.headers.get('user-agent') || '', country: request.headers.get('cf-ipcountry') || '',
      });
      return jsonError(500, 'Something went wrong on our side. Please try again.');
    }
  },

  async scheduled(controller, workerEnv, ctx) {
    const now = new Date(controller.scheduledTime);
    const hour = now.getUTCHours();
    const minute = now.getUTCMinutes();
    // Megaticket every 3 hours: 00:00, 03:00 … 21:00 Harare time (UTC+2), i.e. 22:00, 01:00 … 19:00 UTC.
    // Worked out from the clock alone, so the free database isn't woken every 5 minutes.
    if ((hour + 2) % 3 === 0 && minute < 5) {
      await megaticket.check('schedule').catch((err) => jobFailed('megaticket', err));
      return;
    }
    // Every 6 hours: schema, Drive folder checks, storage tidy-up.
    if (hour % 6 === 0 && minute >= 30 && minute < 35) {
      await tidyUp();
      return;
    }
    // Straight after it, on its own so it has its own allowance: reminders for tomorrow's event.
    if (hour % 6 === 0 && minute >= 35 && minute < 40) {
      await news.remind(siteUrl()).catch((err) => jobFailed('event reminders', err));
      await push.remind(siteUrl()).catch((err) => jobFailed('phone reminders', err));
      return;
    }
    // 03:10 in Harare: the nightly copy of the database.
    if (hour === 1 && minute >= 10 && minute < 15) {
      await backup.run().catch((err) => jobFailed('backup', err));
      return;
    }
    // After a deploy, the next slice of the database update every 5 minutes until it is finished.
    if (!await upToDate().catch((err) => { jobFailed('schema', err); return false; })) return;
    // Event news still waiting to go out.
    if (await news.mayHaveWork()) await news.work(siteUrl()).catch((err) => jobFailed('news', err));
    // Otherwise: move a waiting Drive import one step on, if there is one.
    if (await jobs.mayHaveWork()) {
      await jobs.processDriveImports().catch((err) => jobFailed('drive', err));
    }
  },
};
