'use strict';
const { findDuplicateEvent } = require('./duplicates');
// Finds RnB Dancehall Lovers events on Megaticket and adds the new ones to
// the website, so nobody has to type them in. Megaticket has no organiser
// page or API, so this reads its public events list and each event's page
// (name, date, start time, venue, flyer, ticket link).
//
// Runs every 3 hours (from the Worker's scheduled job on Cloudflare, so it
// works with nobody signed in), and from the admin panel's "Check now".
// Events already on the website follow Megaticket: a new date, start time or
// venue there is copied across.
// A Megaticket event is only ever added once: deleting it on the website
// keeps it deleted.

const { pool: db, insertMedia } = require('./db');
const { processImage } = require('./images');

const BASE = (process.env.MEGATICKET_BASE || 'https://www.megaticket.africa').replace(/\/+$/, '');
const LIST_PAGES = ['/events', '/events?category=music'];
// The event's name must say "Dancehall Lovers" (any spacing or case).
const MATCH = /dance\s*hall\s*lovers/i;
const CHECK_HOURS = [0, 3, 6, 9, 12, 15, 18, 21]; // Harare time (UTC+2, no daylight saving)
const MAX_REFRESH_PER_RUN = 10; // upcoming events re-read for date or venue changes
const HARARE_MS = 2 * 3600 * 1000;
// Megaticket shows start times in UTC: its "11:00" is the flyer's 1 PM.
const SITE_OFFSET = process.env.MEGATICKET_TIME_OFFSET || '+00:00';
const MAX_NEW_PER_RUN = 6; // keeps a run under the free plan's 50 outside requests

let hooks = { assertRoom: async () => {}, changed: () => {} };
function configure(h) { hooks = { ...hooks, ...h }; }

async function get(url, binary = false) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RnBDancehallLoversWebsite/1.0)', Accept: binary ? 'image/*' : 'text/html' },
    redirect: 'follow',
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`Megaticket answered ${res.status} for ${url}`);
  return binary ? Buffer.from(await res.arrayBuffer()) : res.text();
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#x27': "'", '#x2F': '/', '#47': '/' };
function decode(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (ENTITIES[e] !== undefined) return ENTITIES[e];
    if (/^#x/i.test(e)) return String.fromCodePoint(parseInt(e.slice(2), 16));
    if (/^#/.test(e)) return String.fromCodePoint(parseInt(e.slice(1), 10));
    return m;
  });
}
function textLines(html) {
  return decode(String(html)
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, '\n')
    .replace(/<[^>]+>/g, '\n'))
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}
function meta(html, name) {
  const a = new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i').exec(html);
  const b = a || new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, 'i').exec(html);
  return b ? decode(b[1]).trim() : '';
}

// Event links on a list page whose address or card mentions Dancehall Lovers.
function findSlugs(html) {
  const out = new Set();
  const re = /href=["'](?:https?:\/\/(?:www\.)?megaticket\.africa)?\/events\/([a-z0-9][a-z0-9-]{1,120})(?:[?#][^"']*)?["']/gi;
  let m;
  while ((m = re.exec(html))) {
    const slug = m[1].toLowerCase();
    // The card's own words: up to the link's end (cards are one link each).
    const chunk = html.slice(m.index, m.index + 3000);
    const end = chunk.search(/<\/a>/i);
    const near = textLines(end > 0 ? chunk.slice(0, end) : chunk.slice(0, 600)).slice(0, 8).join(' ');
    if (/dancehall-lovers|dance-hall-lovers/.test(slug) || MATCH.test(near)) out.add(slug);
  }
  return [...out];
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

// Reads one event page. Returns null when it isn't a Dancehall Lovers event,
// and startsAt: null when its date can't be read.

// If `megaticketStart` falls on a different Harare calendar day than `current`,
// the same Harare time of day on the new day; otherwise null.
function movedToDay(current, megaticketStart) {
  const a = new Date(current.getTime() + HARARE_MS);
  const b = new Date(megaticketStart.getTime() + HARARE_MS);
  if (a.toISOString().slice(0, 10) === b.toISOString().slice(0, 10)) return null;
  const day = Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate());
  const timeOfDay = a.getTime() - Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate());
  return new Date(day + timeOfDay - HARARE_MS);
}
function parseEvent(html, slug) {
  const title = (meta(html, 'og:title') || (/<title>([^<]*)<\/title>/i.exec(html) || [])[1] || '')
    .replace(/\s*[—|-]\s*MegaTicket\s*$/i, '').trim();
  if (!title || !MATCH.test(title)) return null;
  const lines = textLines(html);
  const all = lines.join('\n');
  const d = /(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,?\s+(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/.exec(all);
  // Ours, but the date couldn't be read: try again at the next check.
  if (!d || MONTHS.indexOf(d[2].toLowerCase()) < 0) return { slug, title, startsAt: null };
  const month = String(MONTHS.indexOf(d[2].toLowerCase()) + 1).padStart(2, '0');
  const date = `${d[3]}-${month}-${d[1].padStart(2, '0')}`;
  const t = /Doors\s*\/?\s*start[^0-9]{0,10}(\d{1,2})[:h.](\d{2})/i.exec(all);
  const startsAt = t
    ? new Date(`${date}T${t[1].padStart(2, '0')}:${t[2]}:00${SITE_OFFSET}`)
    : new Date(`${date}T18:00:00+02:00`);
  // Venue: the lines right after the start time ("TBA" until it's announced).
  let venue = '';
  const at = lines.findIndex((l) => /Doors\s*\/?\s*start/i.test(l));
  if (at >= 0) {
    for (const l of lines.slice(at + 1, at + 4)) {
      if (/^\d{1,2}[:h.]\d{2}$/.test(l)) continue;
      if (/^TBA$/i.test(l)) { venue = venue || 'TBA'; continue; }
      if (l.length > 120 || /\$|ticket|select|price|buy|sold|left/i.test(l)) break;
      venue = l;
      break;
    }
  }
  return {
    slug,
    title: title.slice(0, 200),
    startsAt,
    venue: venue === 'TBA' ? '' : venue.slice(0, 200),
    description: (meta(html, 'og:description') || '').slice(0, 5000),
    image: meta(html, 'og:image') || meta(html, 'twitter:image'),
    url: `${BASE}/events/${slug}`,
  };
}

// The ticket types on an event page, from its "How much are tickets for …?"
// answer, e.g. "General P1 $15 (sold out), Lovers Package P1 $25 (2 tickets,
// sold out), VIP P1 $40 (sold out)." → [{ name, price, currency, note, sold_out }].
const CURRENCY = { $: 'USD', 'US$': 'USD', R: 'ZAR', '£': 'GBP', ZAR: 'ZAR', USD: 'USD' };
function parseTiers(html) {
  const lines = textLines(html);
  const q = lines.findIndex((l) => /^How much are tickets\b/i.test(l));
  if (q < 0 || !lines[q + 1]) return [];
  const answer = lines[q + 1].replace(/\.\s*$/, '');
  const out = [];
  for (const part of answer.split(/,\s*(?![^()]*\))/)) {
    const m = /^(.+?)\s+(US\$|\$|R|£|ZAR|USD)\s?(\d+(?:[.,]\d{1,2})?)(?:\s*\(([^)]*)\))?$/i.exec(part.trim());
    const free = /^(.+?)\s+free(?:\s*\(([^)]*)\))?$/i.exec(part.trim());
    if (m) {
      const notes = (m[4] || '').split(/,\s*/).filter(Boolean);
      out.push({
        name: m[1].trim().slice(0, 80), price: Number(m[3].replace(',', '.')), currency: CURRENCY[m[2].toUpperCase()] || CURRENCY[m[2]] || 'USD',
        sold_out: notes.some((n) => /sold\s*out/i.test(n)), note: notes.filter((n) => !/sold\s*out/i.test(n)).join(', ').slice(0, 80),
      });
    } else if (free) {
      const notes = (free[2] || '').split(/,\s*/).filter(Boolean);
      out.push({ name: free[1].trim().slice(0, 80), price: 0, currency: 'USD', sold_out: notes.some((n) => /sold\s*out/i.test(n)), note: '' });
    }
    if (out.length >= 12) break;
  }
  return out;
}
// Ticket types for a Megaticket event link, read live (kept 20 minutes).
const tierCache = new Map(); // slug -> { tiers, until }
async function ticketTiers(url) {
  const slug = slugOf(url);
  if (!slug) return null;
  const hit = tierCache.get(slug);
  if (hit && hit.until > Date.now()) return hit.tiers;
  let tiers = null;
  try { tiers = parseTiers(await get(`${BASE}/events/${slug}`)); } catch (err) { console.warn('[megaticket] tiers:', err.message); }
  if (tierCache.size > 100) tierCache.clear();
  tierCache.set(slug, { tiers, until: Date.now() + (tiers ? 20 : 5) * 60 * 1000 });
  return tiers;
}

function slugOf(url) {
  const m = /megaticket\.africa\/events\/([a-z0-9][a-z0-9-]*)/i.exec(String(url || ''));
  return m ? m[1].toLowerCase() : null;
}

// (A promise can't be shared between requests on Workers, so no de-duplication;
// adding is safe to repeat: a slug already seen is never added twice.)
async function check(reason = 'schedule') {
  return run(reason);
}

async function run(reason) {
  const result = { at: new Date().toISOString(), reason, found: 0, added: [], updated: [], error: null };
  const pool = await db.connect();
  try {
    // 1. Which Dancehall Lovers events does Megaticket list?
    const slugs = new Set();
    let pagesRead = 0;
    for (const p of LIST_PAGES) {
      try {
        findSlugs(await get(BASE + p)).forEach((s) => slugs.add(s));
        pagesRead += 1;
      } catch (err) {
        console.warn(`[megaticket] ${p}: ${err.message}`);
      }
    }
    if (!pagesRead) throw new Error('Could not open Megaticket. It will try again at the next check.');
    result.found = slugs.size;

    // 2. Events already on the website (typed in by hand or added before).
    const evs = await pool.query("SELECT id, ticket_url, megaticket_slug, venue, starts_at FROM events WHERE ticket_url ILIKE '%megaticket.africa/events/%' OR megaticket_slug IS NOT NULL");
    const onSite = new Map();
    for (const e of evs.rows) {
      const s = e.megaticket_slug || slugOf(e.ticket_url);
      if (s) onSite.set(s, e);
    }
    const seen = new Set((await pool.query('SELECT slug FROM megaticket_seen')).rows.map((r) => r.slug));
    for (const [s, e] of onSite) {
      if (!seen.has(s)) {
        await pool.query('INSERT INTO megaticket_seen (slug, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [s, e.id]);
        seen.add(s);
      }
    }

    // 3. Add the new ones; bring upcoming ones up to date (date, time, venue).
    let added = 0;
    let refreshed = 0;
    for (const slug of slugs) {
      const mine = onSite.get(slug);
      const refresh = mine && new Date(mine.starts_at) > new Date() && refreshed < MAX_REFRESH_PER_RUN;
      if (seen.has(slug) && !refresh) continue;
      if (!mine && added >= MAX_NEW_PER_RUN) continue;
      if (refresh) refreshed += 1;
      let ev;
      try {
        ev = parseEvent(await get(`${BASE}/events/${slug}`), slug);
      } catch (err) {
        console.warn(`[megaticket] ${slug}: ${err.message}`);
        continue;
      }
      if (ev && !ev.startsAt) {
        console.warn(`[megaticket] ${slug}: could not read the date; will try again`);
        continue;
      }
      if (refresh) {
        if (!ev) continue;
        const changes = [];
        // Moved to another day on Megaticket. Only the day is copied: Megaticket's
        // clock times aren't reliably in one time zone, so the site keeps its own start time.
        const moved = movedToDay(new Date(mine.starts_at), ev.startsAt);
        if (moved) {
          await pool.query('UPDATE events SET starts_at = $1, ends_at = NULL WHERE id = $2', [moved, mine.id]);
          changes.push('date');
        }
        if (ev.venue && ev.venue !== mine.venue) {
          await pool.query('UPDATE events SET venue = $1 WHERE id = $2', [ev.venue, mine.id]);
          changes.push('venue');
        }
        if (changes.length) {
          result.updated.push(ev.title);
          console.log(`[megaticket] updated ${changes.join(' and ')} of "${ev.title}"`);
        }
        continue;
      }
      // Not a Dancehall Lovers event, or already over: remember and skip.
      if (!ev || ev.startsAt < new Date(Date.now() - 12 * 3600 * 1000)) {
        await pool.query('INSERT INTO megaticket_seen (slug) VALUES ($1) ON CONFLICT DO NOTHING', [slug]);
        continue;
      }
      // Already on the website (typed in by the admin): link it instead of adding a copy.
      const dup = await findDuplicateEvent(pool, { title: ev.title, venue: ev.venue, startsAt: ev.startsAt });
      if (dup) {
        await pool.query(
          `UPDATE events SET megaticket_slug = COALESCE(megaticket_slug, $2),
                  ticket_url = CASE WHEN ticket_url = '' THEN $3 ELSE ticket_url END,
                  venue = CASE WHEN venue = '' THEN $4 ELSE venue END
            WHERE id = $1`, [dup.id, slug, ev.url || '', ev.venue || '']);
        await pool.query('INSERT INTO megaticket_seen (slug, event_id) VALUES ($1, $2) ON CONFLICT (slug) DO UPDATE SET event_id = EXCLUDED.event_id', [slug, dup.id]);
        result.updated.push(dup.title);
        continue;
      }
      const { rows } = await pool.query(
        `INSERT INTO events (title, venue, starts_at, description, ticket_url, megaticket_slug)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [ev.title, ev.venue, ev.startsAt, ev.description, ev.url, slug]);
      const eventId = rows[0].id;
      await pool.query('INSERT INTO megaticket_seen (slug, event_id) VALUES ($1, $2) ON CONFLICT (slug) DO UPDATE SET event_id = EXCLUDED.event_id', [slug, eventId]);
      added += 1;
      result.added.push({ id: eventId, title: ev.title, starts_at: ev.startsAt });
      // The event's flyer becomes its poster.
      if (ev.image) {
        try {
          const buf = await get(new URL(ev.image, BASE).toString(), true);
          await hooks.assertRoom(buf.length, pool);
          const img = await processImage(buf);
          const mediaId = await insertMedia({ category: 'event', caption: '', eventId, img, slot: 'poster', source: `megaticket:${slug}` }, pool);
          await pool.query('UPDATE events SET cover_media_id = $1 WHERE id = $2', [mediaId, eventId]);
        } catch (err) {
          console.warn(`[megaticket] flyer for ${slug}: ${err.message}`);
        }
      }
      console.log(`[megaticket] added "${ev.title}" (${ev.startsAt.toISOString()})`);
    }
    if (result.added.length || result.updated.length) hooks.changed();
  } catch (err) {
    result.error = err.message;
    console.warn(`[megaticket] check failed: ${err.message}`);
  }
  try {
    await pool.query(
      `INSERT INTO settings (key, value) VALUES ('_megaticket_last', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(result)]);
  } finally {
    pool.release();
  }
  return result;
}

async function lastResult() {
  const { rows } = await db.query("SELECT value FROM settings WHERE key = '_megaticket_last'");
  try { return rows.length ? JSON.parse(rows[0].value) : null; } catch { return null; }
}

// The most recent 12:00 or 21:00 (Harare) at or before `now`, and the next one.
function slots(now = new Date()) {
  const local = new Date(now.getTime() + HARARE_MS);
  const day = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const times = [];
  for (const d of [-1, 0, 1]) for (const h of CHECK_HOURS) times.push(day + d * 86400000 + h * 3600000 - HARARE_MS);
  const t = now.getTime();
  return {
    last: new Date(Math.max(...times.filter((x) => x <= t))),
    next: new Date(Math.min(...times.filter((x) => x > t))),
  };
}

// For the scheduled job: true if a check time has passed since the last check.
async function due(now = new Date()) {
  if (process.env.MEGATICKET_CHECK === 'off') return false;
  const last = await lastResult();
  return !last || new Date(last.at) < slots(now).last;
}

module.exports = {
  movedToDay, check, lastResult, slots, due, configure, parseEvent, findSlugs, parseTiers, ticketTiers };
