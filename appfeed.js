'use strict';

// What people do in the R&B app: posts, likes, comments and reports.
// One copy for the web app, Android and iPhone, all in the site's database.
//
// Every post has one key, the same in all three apps:
//   u12            a member's post (app_posts)
//   f3 t3 p3-0     the official posts of event 3 (flyers, tickets, photos)
//   g0 m5          the gallery, a merch item
//   tt-… ig-… yt-… a reel from TikTok, Instagram or YouTube
// Likes and comments hang on that key.

const express = require('express');
const security = require('./security');
const audit = require('./audit');
const auth = require('./auth');
const { detectVideo } = require('./images');

const KEY = /^(u[1-9]\d{0,8}|[ftm][1-9]\d{0,8}|p[1-9]\d{0,8}-\d{1,3}|g\d{1,3}|(tt|ig|yt)-[\w-]{5,40})$/;
const FILTER = /^((contrast|saturate|brightness|grayscale|sepia)\(\d(\.\d+)?\)|hue-rotate\(-?\d{1,3}deg\))( ((contrast|saturate|brightness|grayscale|sepia)\(\d(\.\d+)?\)|hue-rotate\(-?\d{1,3}deg\))){0,7}$/;
const MAX_FILES = 10;
const PHOTO_MB = 15;
const VIDEO_MB = 30;          // a Worker has 128 MB of memory
const POSTS_A_DAY = 20;
const HIDE_AT = 3;            // this many people reporting hides it until the team looks
const REASONS = ['Spam', 'Nudity or sexual content', 'Hate speech or symbols', 'Violence or dangerous organizations', 'Scam or fraud', 'False information', 'I just do not like it'];

const goodFilter = (v) => (FILTER.test(String(v || '')) ? String(v) : '');
// A song shown on a post: its name, and a preview from Apple Music or Deezer only.
function goodTrack(raw) {
  let t; try { t = JSON.parse(raw || 'null'); } catch { return null; }
  if (!t || typeof t !== 'object') return null;
  const link = (v) => { try { const u = new URL(String(v)); return u.protocol === 'https:' && /(^|\.)(apple\.com|mzstatic\.com|dzcdn\.net|deezer\.com)$/.test(u.hostname) ? u.href.slice(0, 500) : ''; } catch { return ''; } };
  const word = (v) => security.stripHidden(String(v || '')).trim().slice(0, 120);
  const out = { id: String(t.id || '').replace(/[^\w:-]/g, '').slice(0, 40), title: word(t.title), artist: word(t.artist), art: link(t.art), url: link(t.url) };
  return out.id && out.title ? out : null;
}

module.exports = function appFeed(app, admin, d) {
  const { pool, httpError, wrap, cleanText, parseId, currentAppBuyer, upload, processImage, insertMedia, forgetMediaFiles, assertRoomFor } = d;
  const body = express.json({ limit: '10kb' });

  function cors(req, res, next) {
    res.set({
      'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '86400',
      'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'no-store',
    });
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  }
  // Everything that changes something needs an account, and is limited per person.
  const member = wrap(async (req, res, next) => {
    const me = await currentAppBuyer(req);
    if (!me) throw httpError(401, 'Please log in.');
    if (await security.limited('lookup', 'app:' + me.id)) throw httpError(429, 'You are going a little fast. Please wait a minute.');
    req.me = me;
    next();
  });
  const key = (v) => { if (!KEY.test(String(v || ''))) throw httpError(400, 'That post does not exist.'); return String(v); };
  // A member's post must be there and visible; the official ones always are.
  async function openPost(k, me, { comments = false } = {}) {
    key(k);
    if (k[0] !== 'u') return null;
    const { rows } = await pool.query("SELECT p.id, p.buyer_id, p.no_comments, p.hidden_at, b.is_public, p.kind = 'story' AND p.created_at < now() - interval '24 hours' AS over FROM app_posts p JOIN buyers b ON b.id = p.buyer_id WHERE p.id = $1", [Number(k.slice(1))]);
    const p = rows[0], mine = p && me && p.buyer_id === me.id;
    if (!p || (!mine && (p.hidden_at || p.over || p.is_public === false))) throw httpError(404, 'That post is no longer there.');
    if (comments && p.no_comments) throw httpError(400, 'Comments are turned off for this post.');
    return p;
  }

  const AUTHOR = "b.id AS author_id, b.name AS author_name, b.handle AS author_handle, CASE WHEN b.photo <> '' THEN left(md5(b.photo), 8) ELSE '' END AS author_photo";
  const author = (r) => ({ id: r.author_id, name: r.author_name || 'Member', handle: r.author_handle || '', photo: r.author_photo ? `/api/app/people/${r.author_id}/photo?v=${r.author_photo}` : '' });

  const POSTS = `SELECT p.id, p.buyer_id, p.kind, p.caption, p.place, p.event_id, p.product_id, p.track, p.no_comments, p.in_feed, p.look, p.created_at, ${AUTHOR},
      (SELECT json_agg(json_build_object('id', m.id, 'mime', m.mime, 'filter', pm.filter) ORDER BY pm.sort) FROM app_post_media pm JOIN media m ON m.id = pm.media_id WHERE pm.post_id = p.id) AS media
     FROM app_posts p JOIN buyers b ON b.id = p.buyer_id`;
  const postOut = (r, me) => ({
    key: 'u' + r.id, id: r.id, kind: r.kind, caption: r.caption, place: r.place, event_id: r.event_id, product_id: r.product_id, track: r.track,
    no_comments: r.no_comments, in_feed: r.in_feed, at: r.created_at, author: author(r), media: r.media || [], mine: !!me && r.buyer_id === me.id,
  });

  app.options(/^\/api\/app\/(feed|likes|comments|posts|reports|privacy|delete-account)(\/|$)/, cors);

  // A story is for others to see for 24 hours. The person who shared it keeps it in their archive.
  const FRESH = "q.created_at > now() - interval '24 hours'";
  // The members' newest posts and stories, every like and comment count, and what this person liked.
  app.get('/api/app/feed', cors, wrap(async (req, res) => {
    const me = await currentAppBuyer(req), id = me ? me.id : 0;
    const [posts, stories, likes, comments, mine, said] = await Promise.all([
      pool.query(`${POSTS} WHERE p.id IN (SELECT q.id FROM app_posts q JOIN buyers c ON c.id = q.buyer_id WHERE q.kind <> 'story' AND q.hidden_at IS NULL AND c.is_public ORDER BY q.id DESC LIMIT 60)
                     OR p.id IN (SELECT q.id FROM app_posts q WHERE q.kind <> 'story' AND q.buyer_id = $1 ORDER BY q.id DESC LIMIT 60) ORDER BY p.id DESC`, [id]),
      pool.query(`${POSTS} WHERE p.id IN (SELECT q.id FROM app_posts q JOIN buyers c ON c.id = q.buyer_id WHERE q.kind = 'story' AND ${FRESH} AND q.hidden_at IS NULL AND c.is_public ORDER BY q.id DESC LIMIT 100)
                     OR p.id IN (SELECT q.id FROM app_posts q WHERE q.kind = 'story' AND q.buyer_id = $1 ORDER BY q.id DESC LIMIT 60) ORDER BY p.id`, [id]),
      pool.query('SELECT post, count(*)::int AS n FROM app_likes GROUP BY post'),
      pool.query('SELECT post, count(*)::int AS n FROM app_comments WHERE hidden_at IS NULL GROUP BY post'),
      id ? pool.query('SELECT post FROM app_likes WHERE buyer_id = $1', [id]) : { rows: [] },
      id ? pool.query('SELECT count(*)::int AS n FROM app_comments WHERE buyer_id = $1', [id]) : { rows: [{ n: 0 }] },
    ]);
    const sum = (r) => Object.fromEntries(r.rows.map((x) => [x.post, x.n]));
    res.json({ me: id || null, posts: posts.rows.map((r) => postOut(r, me)), stories: stories.rows.map((r) => ({ ...postOut(r, me), look: r.look })), likes: sum(likes), comments: sum(comments), liked: mine.rows.map((x) => x.post), commented: said.rows[0].n, private: !!me && me.is_public === false });
  }));

  // A member's photo is kept in their account as text; this serves it as a picture.
  app.get('/api/app/people/:id/photo', cors, wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT photo FROM buyers WHERE id = $1', [parseId(req.params.id)]);
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(rows[0] ? rows[0].photo : '');
    if (!m) throw httpError(404, 'No photo.');
    res.set({ 'Cache-Control': 'public, max-age=604800', 'Content-Type': m[1] }).send(Buffer.from(m[2], 'base64'));
  }));

  // ---------- likes ----------
  app.post('/api/app/likes', cors, body, member, wrap(async (req, res) => {
    const k = String((req.body || {}).post || ''), on = (req.body || {}).on !== false;
    if (on) {
      await openPost(k, req.me);
      await pool.query('INSERT INTO app_likes (buyer_id, post) VALUES ($1, $2) ON CONFLICT DO NOTHING', [req.me.id, k]);
    } else await pool.query('DELETE FROM app_likes WHERE buyer_id = $1 AND post = $2', [req.me.id, key(k)]);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM app_likes WHERE post = $1', [k]);
    res.json({ post: k, liked: on, likes: rows[0].n });
  }));
  app.get('/api/app/likes', cors, wrap(async (req, res) => {
    const me = await currentAppBuyer(req), k = String(req.query.post || '');
    await openPost(k, me);
    const { rows } = await pool.query(`SELECT ${AUTHOR} FROM app_likes l JOIN buyers b ON b.id = l.buyer_id WHERE l.post = $1 AND (b.is_public OR b.id = $2) ORDER BY l.created_at DESC LIMIT 100`, [k, me ? me.id : 0]);
    res.json({ people: rows.map(author) });
  }));

  // ---------- comments ----------
  const COMMENTS = `SELECT c.id, c.body, c.created_at, c.buyer_id, ${AUTHOR},
      (SELECT count(*)::int FROM app_comment_likes l WHERE l.comment_id = c.id) AS likes,
      EXISTS (SELECT 1 FROM app_comment_likes l WHERE l.comment_id = c.id AND l.buyer_id = $2) AS liked
     FROM app_comments c JOIN buyers b ON b.id = c.buyer_id`;
  const commentOut = (r, me) => ({ id: r.id, text: r.body, at: r.created_at, author: author(r), likes: r.likes, liked: r.liked, mine: !!me && r.buyer_id === me.id });
  app.get('/api/app/comments', cors, wrap(async (req, res) => {
    const me = await currentAppBuyer(req), k = String(req.query.post || '');
    await openPost(k, me);
    const { rows } = await pool.query(`${COMMENTS} WHERE c.post = $1 AND c.hidden_at IS NULL ORDER BY c.id DESC LIMIT 200`, [k, me ? me.id : 0]);
    res.json({ comments: rows.reverse().map((r) => commentOut(r, me)) });
  }));
  app.post('/api/app/comments', cors, body, member, wrap(async (req, res) => {
    const b = req.body || {}, k = String(b.post || '');
    await openPost(k, req.me, { comments: true });
    const text = cleanText(b.text, 300, 'Your comment');
    if (!text) throw httpError(400, 'Please write something first.');
    if (/https?:\/\/|www\./i.test(text)) throw httpError(400, 'Links are not allowed in comments.');
    const same = await pool.query("SELECT 1 FROM app_comments WHERE buyer_id = $1 AND post = $2 AND body = $3 AND created_at > now() - interval '10 minutes'", [req.me.id, k, text]);
    if (same.rowCount) throw httpError(400, 'You already posted that comment.');
    const ins = await pool.query('INSERT INTO app_comments (buyer_id, post, body) VALUES ($1, $2, $3) RETURNING id', [req.me.id, k, text]);
    const { rows } = await pool.query(`${COMMENTS} WHERE c.id = $1`, [ins.rows[0].id, req.me.id]);
    res.status(201).json({ comment: commentOut(rows[0], req.me) });
  }));
  // Your own comment, or any comment under your own post.
  app.delete('/api/app/comments/:id', cors, member, wrap(async (req, res) => {
    const r = await pool.query(`DELETE FROM app_comments c WHERE c.id = $1 AND (c.buyer_id = $2
        OR EXISTS (SELECT 1 FROM app_posts p WHERE 'u' || p.id = c.post AND p.buyer_id = $2))`, [parseId(req.params.id), req.me.id]);
    if (!r.rowCount) throw httpError(404, 'That comment is no longer there.');
    res.json({ ok: true });
  }));
  app.post('/api/app/comments/:id/like', cors, body, member, wrap(async (req, res) => {
    const id = parseId(req.params.id), on = (req.body || {}).on !== false;
    if (on) {
      const r = await pool.query('INSERT INTO app_comment_likes (buyer_id, comment_id) SELECT $1, id FROM app_comments WHERE id = $2 AND hidden_at IS NULL ON CONFLICT DO NOTHING', [req.me.id, id]);
      if (!r.rowCount && !(await pool.query('SELECT 1 FROM app_comments WHERE id = $1', [id])).rowCount) throw httpError(404, 'That comment is no longer there.');
    } else await pool.query('DELETE FROM app_comment_likes WHERE buyer_id = $1 AND comment_id = $2', [req.me.id, id]);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM app_comment_likes WHERE comment_id = $1', [id]);
    res.json({ likes: rows[0].n, liked: on });
  }));

  // ---------- posts ----------
  async function removeFiles(rows) { rows.forEach((r) => forgetMediaFiles(r.media_id)); if (rows.length) await pool.query('DELETE FROM media WHERE id = ANY($1::int[])', [rows.map((r) => r.media_id)]); }
  async function removePost(id) {
    const files = await pool.query('SELECT media_id FROM app_post_media WHERE post_id = $1', [id]);
    await pool.query('DELETE FROM app_posts WHERE id = $1', [id]);
    await pool.query('DELETE FROM app_likes WHERE post = $1', ['u' + id]);
    await pool.query('DELETE FROM app_comments WHERE post = $1', ['u' + id]);
    await removeFiles(files.rows);
  }
  // Before an account is deleted: its pictures and what others wrote under them go too.
  async function removeMember(buyerId) {
    const { rows } = await pool.query('SELECT id FROM app_posts WHERE buyer_id = $1', [buyerId]);
    const files = await pool.query('SELECT pm.media_id FROM app_post_media pm JOIN app_posts p ON p.id = pm.post_id WHERE p.buyer_id = $1', [buyerId]);
    const sent = await pool.query("SELECT media_id FROM organiser_items WHERE buyer_id = $1 AND status <> 'live' AND media_id IS NOT NULL", [buyerId]);
    await removeFiles(sent.rows);
    const keys = rows.map((r) => 'u' + r.id);
    if (!keys.length) return;
    await pool.query('DELETE FROM app_posts WHERE buyer_id = $1', [buyerId]);
    await pool.query('DELETE FROM app_likes WHERE post = ANY($1::text[])', [keys]);
    await pool.query('DELETE FROM app_comments WHERE post = ANY($1::text[])', [keys]);
    await removeFiles(files.rows);
  }

  app.post('/api/app/posts', cors, member, upload({ fileSize: VIDEO_MB * 1024 * 1024, files: MAX_FILES }).array('files', MAX_FILES), wrap(async (req, res) => {
    const b = req.body || {}, files = req.files || [], kind = ['reel', 'story'].includes(b.kind) ? b.kind : 'post';
    const id = (v) => (/^[1-9]\d{0,8}$/.test(String(v || '')) ? Number(v) : null);
    const caption = cleanText(b.caption, 2200, 'Your caption'), place = cleanText(b.place, 60, 'The place');
    let eventId = id(b.event_id), productId = id(b.product_id);
    if (eventId && !(await pool.query('SELECT 1 FROM events WHERE id = $1', [eventId])).rowCount) eventId = null;
    if (productId && !(await pool.query('SELECT 1 FROM products WHERE id = $1 AND active', [productId])).rowCount) productId = null;
    // A story is one photo, one video, or only words on a colour.
    const words = kind === 'story' && !files.length;
    if (words && !caption) throw httpError(400, 'Write something first.');
    if (kind === 'story' && files.length > 1) throw httpError(400, 'A story is one photo or video.');
    if (!files.length && !eventId && !productId && !words) throw httpError(400, 'Choose a photo or video first.');
    const today = await pool.query("SELECT count(*)::int AS n FROM app_posts WHERE buyer_id = $1 AND created_at > now() - interval '1 day'", [req.me.id]);
    if (today.rows[0].n >= POSTS_A_DAY) throw httpError(429, `You can share up to ${POSTS_A_DAY} posts a day. Please try again tomorrow.`);
    const videos = files.map((f) => detectVideo(f.buffer));
    if (kind === 'reel' && !videos[0]) throw httpError(400, 'A reel needs a video.');
    if (files.reduce((n, f) => n + f.size, 0) > 60 * 1024 * 1024) throw httpError(400, 'That is too much for one post. Please choose fewer or shorter files.');
    files.forEach((f, i) => { if (!videos[i] && f.size > PHOTO_MB * 1024 * 1024) throw httpError(400, `Each photo must be under ${PHOTO_MB} MB.`); });
    await assertRoomFor(files.reduce((n, f) => n + f.size, 0));
    let filters; try { filters = JSON.parse(b.filters || '[]'); } catch { filters = []; }
    if (!Array.isArray(filters)) filters = [];
    const media = [];
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const img = videos[i] ? { mime: videos[i], width: 0, height: 0, data: f.buffer, thumb: Buffer.alloc(0), videoState: 'done' } : await processImage(f.buffer, f.thumb && f.thumb.buffer);
        media.push(await insertMedia({ category: 'app', caption: '', eventId: null, img }));
      }
      const { rows } = await pool.query(
        `WITH p AS (INSERT INTO app_posts (buyer_id, kind, caption, place, event_id, product_id, track, no_comments, in_feed, look) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $11, $12) RETURNING id),
              m AS (INSERT INTO app_post_media (post_id, media_id, sort, filter) SELECT p.id, x.id, x.n, x.f FROM p, unnest($9::int[], $10::text[]) WITH ORDINALITY AS x(id, f, n))
         SELECT id FROM p`,
        [req.me.id, kind, caption, place, eventId, productId, JSON.stringify(goodTrack(b.track)), b.no_comments === '1', media, media.map((_, i) => goodFilter(filters[i])), kind === 'post' || (kind === 'reel' && b.in_feed !== '0'), words ? Math.abs(Number(b.look) | 0) % 10 : null]);
      audit.log('web', 'app_post', req.me.email || req.me.name || 'member', 'Post #' + rows[0].id);
      const out = await pool.query(`${POSTS} WHERE p.id = $1`, [rows[0].id]);
      res.status(201).json({ post: { ...postOut(out.rows[0], req.me), look: out.rows[0].look } });
    } catch (err) {
      await removeFiles(media.map((m) => ({ media_id: m }))).catch(() => {});
      throw err;
    }
  }));
  app.put('/api/app/posts/:id', cors, body, member, wrap(async (req, res) => {
    const b = req.body || {};
    const r = await pool.query('UPDATE app_posts SET caption = COALESCE($3, caption), no_comments = COALESCE($4, no_comments) WHERE id = $1 AND buyer_id = $2',
      [parseId(req.params.id), req.me.id, b.caption === undefined ? null : cleanText(b.caption, 2200, 'Your caption'), typeof b.no_comments === 'boolean' ? b.no_comments : null]);
    if (!r.rowCount) throw httpError(404, 'That post is no longer there.');
    res.json({ ok: true });
  }));
  app.delete('/api/app/posts/:id', cors, member, wrap(async (req, res) => {
    const id = parseId(req.params.id);
    if (!(await pool.query('SELECT 1 FROM app_posts WHERE id = $1 AND buyer_id = $2', [id, req.me.id])).rowCount) throw httpError(404, 'That post is no longer there.');
    await removePost(id);
    res.json({ ok: true });
  }));

  // ---------- reports: the team decides in the CRM; three people hide it until then ----------
  app.post('/api/app/reports', cors, body, member, wrap(async (req, res) => {
    const b = req.body || {}, reason = REASONS.includes(b.reason) ? b.reason : 'Other';
    const onPost = b.post !== undefined, id = onPost ? null : parseId(b.comment);
    if (onPost) { if (String(b.post)[0] !== 'u') throw httpError(400, 'That post cannot be reported here.'); await openPost(String(b.post), req.me); }
    const postId = onPost ? Number(String(b.post).slice(1)) : null;
    const r = await pool.query(`INSERT INTO app_reports (buyer_id, post_id, comment_id, reason)
        SELECT $1, $2, $3, $4 WHERE ($2::int IS NOT NULL OR EXISTS (SELECT 1 FROM app_comments WHERE id = $3)) ON CONFLICT DO NOTHING`, [req.me.id, postId, id, reason]);
    if (r.rowCount) {
      const t = onPost ? 'app_posts' : 'app_comments', c = onPost ? 'post_id' : 'comment_id';
      await pool.query(`UPDATE ${t} SET hidden_at = now() WHERE id = $1 AND hidden_at IS NULL AND NOT cleared
          AND (SELECT count(*) FROM app_reports WHERE ${c} = $1 AND closed_at IS NULL) >= ${HIDE_AT}`, [onPost ? postId : id]);
    }
    res.json({ ok: true });
  }));

  // A private account's posts and profile are seen by nobody else.
  app.post('/api/app/privacy', cors, body, member, wrap(async (req, res) => {
    const off = (req.body || {}).private === true;
    await pool.query('UPDATE buyers SET is_public = $2 WHERE id = $1', [req.me.id, !off]);
    res.json({ private: off });
  }));

  // ---------- deleting your account from inside the app (Apple and Google both require it) ----------
  // Orders and tickets already bought stay on record; everything else goes.
  app.post('/api/app/delete-account', cors, body, member, wrap(async (req, res) => {
    const id = req.me.id;
    if (await security.limited('login', 'delete:' + id)) throw httpError(429, 'Too many tries. Please wait a minute.');
    const { rows } = await pool.query('SELECT password_hash, credit_cents FROM buyers WHERE id = $1', [id]);
    if (!(await auth.verifyPassword(String((req.body || {}).password || '').slice(0, 1000), rows[0] && rows[0].password_hash))) throw httpError(403, 'That password is not right.');
    if (rows[0].credit_cents > 0) throw httpError(400, `You still have $${(rows[0].credit_cents / 100).toFixed(2)} credit. Please spend it or ask us for it back first.`);
    await removeMember(id);
    await pool.query('DELETE FROM buyers WHERE id = $1', [id]);
    audit.log('web', 'account_deleted', 'member', 'Deleted by the owner, account #' + id);
    res.json({ ok: true });
  }));

  // ---------- CRM: Photos → From the app ----------
  admin.get('/app-posts', wrap(async (req, res) => {
    const REP = (c) => `(SELECT json_agg(DISTINCT r.reason) FROM app_reports r WHERE r.${c} AND r.closed_at IS NULL) AS reasons, (SELECT count(*)::int FROM app_reports r WHERE r.${c} AND r.closed_at IS NULL) AS reports`;
    const [posts, comments] = await Promise.all([
      pool.query(`SELECT x.*, p2.hidden_at, ${REP('post_id = x.id')} FROM (${POSTS}) x JOIN app_posts p2 ON p2.id = x.id ORDER BY reports DESC, x.id DESC LIMIT 60`),
      pool.query(`SELECT c.id, c.body, c.post, c.created_at, c.hidden_at, ${AUTHOR}, ${REP('comment_id = c.id')} FROM app_comments c JOIN buyers b ON b.id = c.buyer_id
                   WHERE EXISTS (SELECT 1 FROM app_reports r WHERE r.comment_id = c.id AND r.closed_at IS NULL) ORDER BY reports DESC, c.id DESC LIMIT 60`),
    ]);
    const state = (r) => ({ hidden: !!r.hidden_at, reports: r.reports, reasons: r.reasons || [] });
    res.json({ posts: posts.rows.map((r) => ({ ...postOut(r), ...state(r) })), comments: comments.rows.map((r) => ({ id: r.id, text: r.body, at: r.created_at, author: author(r), ...state(r) })) });
  }));
  admin.post('/app-posts/:kind/:id/:what', wrap(async (req, res) => {
    const id = parseId(req.params.id), { kind, what } = req.params;
    if (!['post', 'comment'].includes(kind) || !['keep', 'remove'].includes(what)) throw httpError(404, 'Not found.');
    if (what === 'remove') { if (kind === 'post') await removePost(id); else await pool.query('DELETE FROM app_comments WHERE id = $1', [id]); }
    else {
      await pool.query(`UPDATE ${kind === 'post' ? 'app_posts' : 'app_comments'} SET hidden_at = NULL, cleared = true WHERE id = $1`, [id]);
      await pool.query(`UPDATE app_reports SET closed_at = now() WHERE ${kind}_id = $1 AND closed_at IS NULL`, [id]);
    }
    audit.log('admin', `app_${kind}_${what === 'keep' ? 'kept' : 'removed'}`, '#' + id, '');
    res.json({ ok: true });
  }));

  return { removeMember, cors, member };
};
Object.assign(module.exports, { KEY, goodFilter, goodTrack });
