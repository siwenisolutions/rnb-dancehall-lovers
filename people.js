'use strict';

// The social side of the R&B app: profiles, follows, blocks, saved posts, tags and alerts,
// and who may post as R&B Dancehall Lovers. Posts and comments themselves are in appfeed.js.
//
// The R&B account is one row in buyers (official = true) with no email and no password, so nobody
// can log in to it. People the CRM puts on its team (team = true) act for it from their own login:
// the app sends "X-RNB-As: official", and whatever they do is done by that account.
// A business account works the same way ("X-RNB-As: business"): a row of its own with its own name, photo and
// followers, run by the member in owner_id. The team invites them (organisers.js).

const express = require('express');
const security = require('./security');
const audit = require('./audit');

const AT = /(^|[^\w@.])@([a-z0-9._]{1,30})/gi;
const MAX_TAGS = 20;
// The usernames in a text, in small letters and without a full stop that only ends the sentence.
const handlesIn = (text) => [...new Set([...String(text || '').matchAll(AT)].map((m) => m[2].toLowerCase().replace(/\.+$/, '')).filter(Boolean))].slice(0, MAX_TAGS);
// True for a name that would pass as the official account.
const likeOfficial = (v) => { const s = String(v || '').toLowerCase().replace(/[^a-z]/g, ''); return s.includes('dancehalllover'); };

// SQL: neither of the two has blocked the other. $1 is the person looking (0 when nobody is logged in).
const FRIENDLY = (col) => `NOT EXISTS (SELECT 1 FROM app_blocks x WHERE (x.buyer_id = $1 AND x.blocked_id = ${col}) OR (x.buyer_id = ${col} AND x.blocked_id = $1))`;
const AUTHOR = "b.id AS author_id, b.name AS author_name, b.handle AS author_handle, b.official AS author_official, CASE WHEN b.photo <> '' THEN left(md5(b.photo), 8) ELSE '' END AS author_photo";
const author = (r) => ({ id: r.author_id, name: r.author_name || 'Member', handle: r.author_handle || '', official: !!r.author_official, photo: r.author_photo ? `/api/app/people/${r.author_id}/photo?v=${r.author_photo}` : '' });

// Who is asking: the account itself, or the R&B or business account they switched to.
function identity(pool, currentAppBuyer, httpError) {
  return async function who(req) {
    const me = await currentAppBuyer(req);
    const as = req.get('X-RNB-As');
    if (me && as === 'business') {
      const { rows } = await pool.query("SELECT b.* FROM buyers b JOIN organisers o ON o.buyer_id = b.owner_id WHERE b.owner_id = $1 AND o.status IN ('waiting', 'yes')", [me.id]);
      if (!rows.length) throw Object.assign(httpError(403, 'This business account is not open any more.'), { code: 'not_team' });
      return { ...rows[0], by: me };
    }
    if (!me || as !== 'official') return me;
    const { rows } = await pool.query('SELECT o.* FROM buyers o WHERE o.official AND EXISTS (SELECT 1 FROM buyers t WHERE t.id = $1 AND t.team)', [me.id]);
    if (!rows.length) throw Object.assign(httpError(403, 'You can no longer post as R&B Dancehall Lovers.'), { code: 'not_team' });
    return { ...rows[0], by: me };
  };
}

function people(app, admin, d) {
  const { pool, httpError, wrap, parseId, cors, member, who, saveProfile, posts: { POSTS, postOut } } = d;
  const body = express.json({ limit: '10kb' });
  app.options(/^\/api\/app\/(people|alerts|profile|saves)(\/|$)/, cors);

  // What this person sees about themselves: their profile, who they follow, what they saved, their alerts.
  async function mine(me) {
    // Guests get the R&B account too, so its posts from the website and its profile belong together.
    const official = pool.query(`SELECT ${AUTHOR} FROM buyers b WHERE b.official`).then((r) => (r.rows[0] ? author(r.rows[0]) : null));
    if (!me) return { official: await official, profile: null, team: false, following: [], blocked: [], saved: [], alerts: [], unread: 0 };
    if (!me.handle && !me.official) me.handle = await giveHandle(me);
    const real = me.by || me;
    const [st, following, blocked, saved, alerts] = await Promise.all([
      pool.query(`SELECT (SELECT team FROM buyers WHERE id = $2) AS team, b.allow_tags, COALESCE(b.alerts_seen_at, b.created_at) AS seen,
          (SELECT count(*)::int FROM buyer_follows WHERE followee_id = b.id) AS followers, (SELECT count(*)::int FROM buyer_follows WHERE follower_id = b.id) AS following, ${AUTHOR} FROM buyers b WHERE b.id = $1`, [me.id, real.id]),
      pool.query(`SELECT ${AUTHOR} FROM buyer_follows f JOIN buyers b ON b.id = f.followee_id WHERE f.follower_id = $1 AND (b.is_public OR b.official) ORDER BY f.created_at DESC LIMIT 500`, [me.id]),
      pool.query(`SELECT ${AUTHOR} FROM app_blocks x JOIN buyers b ON b.id = x.blocked_id WHERE x.buyer_id = $1 LIMIT 500`, [me.id]),
      pool.query('SELECT post FROM app_saves WHERE buyer_id = $1 ORDER BY created_at DESC LIMIT 500', [me.id]),
      alertsFor(me),
    ]);
    const s = st.rows[0], seen = new Date(s.seen).getTime();
    const list = alerts.map((a) => ({ ...a, unread: new Date(a.at).getTime() > seen }));
    return {
      official: await official,
      profile: { ...author(s), category: me.category || '', bio: me.bio || '', link: me.link || '', links: me.links || {}, followers: s.followers, following: s.following, tags: s.allow_tags },
      team: s.team === true, following: following.rows.map(author), blocked: blocked.rows.map(author), saved: saved.rows.map((r) => r.post),
      alerts: list, unread: list.filter((a) => a.unread).length,
    };
  }
  // Every account needs a username to be tagged by. Made from the name; the person can change it.
  async function giveHandle(b) {
    const base = (likeOfficial(b.name) ? 'member' : String(b.name || 'member').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '').slice(0, 20)) || 'member';
    const { rows } = await pool.query(`UPDATE buyers SET handle = CASE WHEN EXISTS (SELECT 1 FROM buyers o WHERE lower(o.handle) = $2 AND o.id <> $1) THEN $2 || $1::int ELSE $2 END WHERE id = $1 AND handle = '' RETURNING handle`, [b.id, base]);
    return rows.length ? rows[0].handle : base;
  }

  // ---------- alerts: worked out from what is there, so nothing is stored twice ----------
  // R&B Dancehall Lovers also hears about its own posts from the website (events, photos, merch).
  async function alertsFor(me) {
    const OWN = (post) => `(EXISTS (SELECT 1 FROM app_posts p WHERE 'u' || p.id = ${post} AND p.buyer_id = $1) OR ($2::boolean AND ${post} !~ '^u'))`;
    const { rows } = await pool.query(`SELECT a.*, ${AUTHOR} FROM (
        (SELECT 'like' AS kind, l.post, NULL::int AS comment, max(l.created_at) AS at, count(*)::int AS n, (array_agg(l.buyer_id ORDER BY l.created_at DESC))[1] AS by_id, '' AS words
           FROM app_likes l WHERE l.buyer_id <> $1 AND ${OWN('l.post')} AND ${FRIENDLY('l.buyer_id')} GROUP BY l.post ORDER BY at DESC LIMIT 50)
        UNION ALL (SELECT 'comment', c.post, c.id, c.created_at, 1, c.buyer_id, c.body
           FROM app_comments c WHERE c.buyer_id <> $1 AND c.hidden_at IS NULL AND ${OWN('c.post')} AND ${FRIENDLY('c.buyer_id')} ORDER BY c.id DESC LIMIT 50)
        UNION ALL (SELECT 'comment_like', c.post, c.id, max(l.created_at), count(*)::int, (array_agg(l.buyer_id ORDER BY l.created_at DESC))[1], c.body
           FROM app_comments c JOIN app_comment_likes l ON l.comment_id = c.id WHERE c.buyer_id = $1 AND l.buyer_id <> $1 AND ${FRIENDLY('l.buyer_id')} GROUP BY c.id ORDER BY 4 DESC LIMIT 50)
        UNION ALL (SELECT 'follow', '', NULL, f.created_at, 1, f.follower_id, ''
           FROM buyer_follows f WHERE f.followee_id = $1 ORDER BY f.created_at DESC LIMIT 50)
        UNION ALL (SELECT CASE WHEN t.comment_id IS NULL THEN 'tag' ELSE 'mention' END, t.post, t.comment_id, t.created_at, 1, t.by_id, COALESCE((SELECT c.body FROM app_comments c WHERE c.id = t.comment_id AND c.hidden_at IS NULL), '')
           FROM app_mentions t WHERE t.buyer_id = $1 AND NOT (t.comment_id IS NOT NULL AND ${OWN('t.post')}) AND ${FRIENDLY('t.by_id')} ORDER BY t.id DESC LIMIT 50)
      ) a JOIN buyers b ON b.id = a.by_id ORDER BY a.at DESC LIMIT 60`, [me.id, me.official === true]);
    return rows.map((r) => ({ kind: r.kind, post: r.post, comment: r.comment, at: r.at, n: r.n, words: r.words, by: author(r) }));
  }
  app.post('/api/app/alerts/seen', cors, body, member, wrap(async (req, res) => {
    await pool.query('UPDATE buyers SET alerts_seen_at = now() WHERE id = $1', [req.me.id]);
    res.json({ ok: true });
  }));

  // ---------- tags: @username in a caption or a comment ----------
  async function tag(byId, post, commentId, text) {
    const names = handlesIn(text);
    if (!names.length) return;
    await pool.query(`INSERT INTO app_mentions (buyer_id, by_id, post, comment_id)
        SELECT b.id, $1, $2, $3 FROM buyers b WHERE lower(b.handle) = ANY($4::text[]) AND b.id <> $1 AND b.allow_tags AND ${FRIENDLY('b.id')}`, [byId, post, commentId, names]);
  }
  // A new caption: names taken out lose their tag, new names get one, the rest is left alone.
  async function retag(byId, post, before, after) {
    const was = handlesIn(before), is = handlesIn(after), gone = was.filter((h) => !is.includes(h)), added = is.filter((h) => !was.includes(h));
    if (gone.length) await pool.query('DELETE FROM app_mentions t USING buyers b WHERE t.post = $1 AND t.comment_id IS NULL AND b.id = t.buyer_id AND lower(b.handle) = ANY($2::text[])', [post, gone]);
    if (added.length) await tag(byId, post, null, added.map((h) => ' @' + h).join(''));
  }

  // ---------- finding people ----------
  const CARD = `${AUTHOR}, b.category, (SELECT count(*)::int FROM buyer_follows f WHERE f.followee_id = b.id) AS followers`;
  const card = (r) => ({ ...author(r), category: r.category || '', followers: r.followers });
  // Without a search: R&B Dancehall Lovers, then the people most followed. Searching needs an account, so the list cannot be copied.
  app.get('/api/app/people', cors, wrap(async (req, res) => {
    const me = await who(req), id = me ? me.id : 0, q = String(req.query.q || '').trim().replace(/^@/, '').slice(0, 40);
    if (q && !me) throw httpError(401, 'Please log in to search for people.');
    if (q && await security.limited('lookup', 'find:' + id)) throw httpError(429, 'You are going a little fast. Please wait a minute.');
    const like = q.toLowerCase().replace(/[\\%_]/g, '\\$&');
    const { rows } = await pool.query(`SELECT ${CARD} FROM buyers b WHERE (b.is_public OR b.official) AND b.name <> '' AND b.id <> $1 AND ${FRIENDLY('b.id')}
        AND ($2 = '' OR lower(b.handle) LIKE $2 || '%' OR lower(b.name) LIKE '%' || $2 || '%')
        ORDER BY b.official DESC, (lower(b.handle) = $2) DESC, followers DESC, b.id DESC LIMIT 30`, [id, like]);
    res.json({ people: rows.map(card) });
  }));

  async function find(ref, me) {
    const at = String(ref).startsWith('@'), id = me ? me.id : 0;
    const { rows } = await pool.query(`SELECT b.*, ${FRIENDLY('b.id')} AS friendly, EXISTS (SELECT 1 FROM app_blocks x WHERE x.buyer_id = $1 AND x.blocked_id = b.id) AS blocked FROM buyers b WHERE ${at ? 'lower(b.handle) = $2' : 'b.id = $2'} ORDER BY b.official DESC LIMIT 1`,
      [id, at ? String(ref).slice(1, 31).toLowerCase() : parseId(ref)]);
    const p = rows[0];
    // Someone who blocked you, or who is private, is not there for you.
    if (!p || (p.id !== id && ((!p.is_public && !p.official) || (!p.friendly && !p.blocked)))) throw httpError(404, 'That profile is not there.');
    return p;
  }
  app.get('/api/app/people/:id', cors, wrap(async (req, res) => {
    const me = await who(req), id = me ? me.id : 0, p = await find(req.params.id, me);
    const [st, shared, tagged] = await Promise.all([
      pool.query(`SELECT ${CARD}, (SELECT count(*)::int FROM buyer_follows f WHERE f.follower_id = b.id) AS following,
          EXISTS (SELECT 1 FROM buyer_follows f WHERE f.follower_id = $2 AND f.followee_id = b.id) AS followed, EXISTS (SELECT 1 FROM buyer_follows f WHERE f.follower_id = b.id AND f.followee_id = $2) AS follows_you FROM buyers b WHERE b.id = $1`, [p.id, id]),
      p.blocked ? { rows: [] } : pool.query(`${POSTS} WHERE p.buyer_id = $1 AND p.kind <> 'story' AND (p.hidden_at IS NULL OR p.buyer_id = $2) ORDER BY p.id DESC LIMIT 60`, [p.id, id]),
      p.blocked ? { rows: [] } : pool.query(`${POSTS} WHERE p.id IN (SELECT substr(t.post, 2)::int FROM app_mentions t WHERE t.buyer_id = $2 AND t.comment_id IS NULL AND t.post ~ '^u[0-9]+$') AND p.kind <> 'story' AND p.hidden_at IS NULL AND (b.is_public OR b.official) AND ${FRIENDLY('b.id')} ORDER BY p.id DESC LIMIT 60`, [id, p.id]),
    ]);
    const s = st.rows[0];
    res.json({ person: { ...card(s), bio: p.bio || '', link: p.link || '', links: p.links || {}, following: s.following, followed: s.followed, follows_you: s.follows_you, blocked: p.blocked, me: p.id === id }, posts: shared.rows.map((r) => postOut(r, me)), tagged: tagged.rows.map((r) => postOut(r, me)) });
  }));
  app.get('/api/app/people/:id/:list(followers|following)', cors, wrap(async (req, res) => {
    const me = await who(req), p = await find(req.params.id, me), out = req.params.list === 'following';
    const { rows } = await pool.query(`SELECT ${CARD} FROM buyer_follows g JOIN buyers b ON b.id = ${out ? 'g.followee_id' : 'g.follower_id'}
        WHERE ${out ? 'g.follower_id' : 'g.followee_id'} = $2 AND (b.is_public OR b.official OR b.id = $1) AND ${FRIENDLY('b.id')} ORDER BY g.created_at DESC LIMIT 200`, [me ? me.id : 0, p.id]);
    res.json({ people: rows.map(card) });
  }));

  // ---------- follow, block, save ----------
  app.post('/api/app/people/:id/follow', cors, body, member, wrap(async (req, res) => {
    const p = await find(req.params.id, req.me), on = (req.body || {}).on !== false;
    if (p.id === req.me.id) throw httpError(400, 'You cannot follow yourself.');
    if (on && p.blocked) throw httpError(400, 'Unblock this person first.');
    if (on) await pool.query('INSERT INTO buyer_follows (follower_id, followee_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [req.me.id, p.id]);
    else await pool.query('DELETE FROM buyer_follows WHERE follower_id = $1 AND followee_id = $2', [req.me.id, p.id]);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM buyer_follows WHERE followee_id = $1', [p.id]);
    res.json({ following: on, followers: rows[0].n });
  }));
  app.post('/api/app/people/:id/block', cors, body, member, wrap(async (req, res) => {
    const p = await find(req.params.id, req.me), on = (req.body || {}).on !== false;
    if (p.id === req.me.id) throw httpError(400, 'You cannot block yourself.');
    if (p.official) throw httpError(400, 'You can unfollow R&B Dancehall Lovers, but not block it.');
    if (on) {
      await pool.query('INSERT INTO app_blocks (buyer_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [req.me.id, p.id]);
      await pool.query('DELETE FROM buyer_follows WHERE (follower_id = $1 AND followee_id = $2) OR (follower_id = $2 AND followee_id = $1)', [req.me.id, p.id]);
    } else await pool.query('DELETE FROM app_blocks WHERE buyer_id = $1 AND blocked_id = $2', [req.me.id, p.id]);
    res.json({ blocked: on });
  }));
  app.post('/api/app/saves', cors, body, member, wrap(async (req, res) => {
    const post = d.goodKey((req.body || {}).post), on = (req.body || {}).on !== false;
    if (on) await pool.query('INSERT INTO app_saves (buyer_id, post) VALUES ($1, $2) ON CONFLICT DO NOTHING', [req.me.id, post]);
    else await pool.query('DELETE FROM app_saves WHERE buyer_id = $1 AND post = $2', [req.me.id, post]);
    res.json({ saved: on });
  }));

  // ---------- the profile, one copy with the website's account page ----------
  app.put('/api/app/profile', cors, express.json({ limit: '600kb' }), member, wrap(async (req, res) => {
    const b = await saveProfile(req.me, req.body || {});
    audit.log('web', 'profile', (req.me.by || req.me).email || 'member', req.me.official ? 'R&B Dancehall Lovers profile' : req.me.owner_id ? 'Business profile: ' + b.name : 'Profile updated');
    res.json({ profile: (await mine({ ...req.me, ...b })).profile });
  }));

  // ---------- CRM: who may post as R&B Dancehall Lovers ----------
  admin.get('/app-team', wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT id, name, email, totp_enabled FROM buyers WHERE team ORDER BY name');
    res.json({ team: rows.map((r) => ({ id: r.id, name: r.name || 'Member', email: r.email, two_step: r.totp_enabled })) });
  }));
  admin.post('/app-team', wrap(async (req, res) => {
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    const { rows } = await pool.query('SELECT id, name, email_ok_at FROM buyers WHERE email = $1', [email]);
    if (!rows.length) throw httpError(404, 'No account uses that email yet. Ask them to create one in the app first.');
    // Only the owner of the address can confirm it, so nobody gets in with someone else's email.
    if (!rows[0].email_ok_at) throw httpError(400, 'They still have to confirm their email. Ask them to press the button in the email we sent them.');
    await pool.query('UPDATE buyers SET team = true WHERE id = $1', [rows[0].id]);
    audit.log('admin', 'app_team_added', email, req.admin && req.admin.email);
    res.json({ ok: true, name: rows[0].name });
  }));
  admin.delete('/app-team/:id', wrap(async (req, res) => {
    const { rows } = await pool.query('UPDATE buyers SET team = false WHERE id = $1 AND team RETURNING email', [parseId(req.params.id)]);
    if (rows.length) audit.log('admin', 'app_team_removed', rows[0].email || '', req.admin && req.admin.email);
    res.json({ ok: true });
  }));

  return { mine, tag, retag };
}

module.exports = { people, identity, handlesIn, likeOfficial, FRIENDLY, AUTHOR, author };
