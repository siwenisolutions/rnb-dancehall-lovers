'use strict';
// Database access on Cloudflare Workers (Neon serverless driver, over HTTPS).
// Each query is one HTTPS request: no connection to set up, nothing kept
// between requests (Workers don't allow a connection made in one request to
// be used in another), and it works through any network.
//
// pool.connect() hands back an object with the same query() so the code
// written for node-postgres keeps working. BEGIN / COMMIT / ROLLBACK are
// skipped: statements run one by one (each on its own is still atomic).
const crypto = require('crypto');
const { neon, neonConfig } = require('@neondatabase/serverless');
const storage = require('./storage');
const auth = require('./auth');

const connectionString = process.env.DATABASE_URL || '';

// Local testing only (tools/dev/local-services.js).
if (process.env.NEON_FETCH_ENDPOINT) neonConfig.fetchEndpoint = process.env.NEON_FETCH_ENDPOINT;

let http = null;
function sql() {
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  if (!http) http = neon(connectionString, { fullResults: true });
  return http;
}

const SKIP = /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;?\s*$/i;
const pool = {
  async query(text, params) {
    if (SKIP.test(text)) return { rows: [], rowCount: 0 };
    return sql().query(text, params || []);
  },
  async connect() {
    return { query: pool.query, release() {} };
  },
};

// Splits a block of SQL into statements (keeps DO $$ ... $$ blocks whole).
function statements(text) {
  const out = [];
  let cur = '';
  let inDollar = false;
  for (const line of text.split('\n')) {
    if (/^\s*--/.test(line) && !inDollar) continue;
    cur += line + '\n';
    const n = (line.match(/\$\$/g) || []).length;
    if (n % 2 === 1) inDollar = !inDollar;
    if (!inDollar && /;\s*$/.test(line)) { out.push(cur.trim()); cur = ''; }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// Text settings the client can edit from the admin panel. Defaults are what
// the site shows until they change them.
const SETTING_DEFAULTS = {
  season: 'auto', // seasonal theme: auto, off, or one season (public/js/season.js)
  hero_text: 'Celebrating the music we grew up loving. Bringing generations together through 90s & 00s RnB, Dancehall and Old School Classics.',
  about_text: "We believe the strongest connections happen on the dance floor. Since 2025, our R&B and dancehall events have brought Zimbabwe's best DJs, sound systems and artists together with fans who love the culture.",
  contact_email: 'rnbdancehalllovers@rnbdancehalllovers.co.zw',
  phone: '+263 771 674 200',
  address: '20 San Marco Harare, Zimbabwe',
  instagram_url: 'https://www.instagram.com/rnbdancehalllovers/',
  facebook_url: '',
  tiktok_url: '',
  whatsapp_url: 'https://whatsapp.com/channel/0029Vb6xj0D47Xe6bVFhv92q',
  // Google Search Console's HTML-tag verification code (Details → Google).
  google_verification: '',
  // Videos shown in the app's Reels: one TikTok, Instagram or YouTube link on each line, with words after it if wanted.
  reel_links: 'https://www.instagram.com/p/DhSnu_nsajr/ The R&B Shutdown, 31 December, Tiger’s Milk, Harare',
  youtube_url: '',
  // Ticket cards on the home page (also used for the footer buttons).
  ticket1_title: '1 Year Anniversary',
  ticket1_subtitle: 'Zimbabwe · Megaticket',
  ticket1_label: 'Get Tickets',
  ticket1_url: 'https://www.megaticket.africa/events/rnb-dancehall-lovers-1-year-anniversary',
  ticket2_title: 'Old Is The New Vibe',
  ticket2_subtitle: 'South Africa · Sahwigate',
  ticket2_label: 'Get Tickets (South Africa)',
  ticket2_url: 'https://sahwigate.com/event/rb-dancehall-lovers-old-is-the-new-vibe',
  // Date of the event each ticket card sells (YYYY-MM-DD). A card shows until
  // the end of that day; a card with no date isn't shown.
  ticket1_date: '',
  ticket2_date: '',
  // Admin → Details → tap a link on the page and type a new address. Stored as
  // JSON {"lnk_home_hero1": "https://…"}; public/js/common.js applies them.
  link_overrides: '{}',
  // Words on the three Experience cards.
  exp1_label: 'Personal',
  exp2_label: 'Captivating',
  exp3_label: 'Engaging',
};

// Every picture spot on the website. Each holds up to SLOT_MAX photos that
// play as a slideshow; the header can hold a video instead.
const SLOT_MAX = 5;
const SLOTS = {
  hero: { label: 'Header background', where: 'The big picture at the top of the home page. Videos are kept exactly as uploaded, so for a sharp picture use the original from your phone (1080p, under 40 MB)', video: true, seed: 'p6.jpg' },
  ticket1: { label: 'Ticket card 1', where: 'Tickets on sale, first card', seed: 'p12.jpg' },
  ticket2: { label: 'Ticket card 2', where: 'Tickets on sale, second card', seed: 'p5.jpg' },
  exp1: { label: 'Experience card 1', where: 'The Experience, left card', seed: 'p9.jpg' },
  exp2: { label: 'Experience card 2', where: 'The Experience, middle card', seed: 'p8.jpg' },
  exp3: { label: 'Experience card 3', where: 'The Experience, right card', seed: 'p10.jpg' },
  promo: { label: 'Any vibe, any night', where: 'Next to the pink "Any vibe, any night" banner', seed: 'p3.jpg' },
  join1: { label: 'Join us · Book your night', where: 'Bottom of the home page, left panel', seed: 'p1.jpg' },
  join2: { label: 'Our events · See the photos', where: 'Bottom of the home page, right panel', seed: 'p13.jpg' },
  intro1: { label: 'Old is the new vibe card', where: 'First card under the header, behind "Old is the new vibe"' },
  intro2: { label: 'More than music card', where: 'Second card under the header, behind "More than music"' },
  shop: { label: 'Merch shop banner', where: 'Behind the title at the top of the merch shop page (a crowd photo from an event is used until you add one)' },
  help: { label: 'Need help card', where: 'Background of the "Need help?" card in the shop filters' },
};

// The R&B app's posts, likes, comments and reports (appfeed.js), and 'app' as a
// kind of photo. One statement, so it can also run before everything else and
// the app works from the first request after a deploy.
// Holds tickets of one type for an order: printed codes first, then new ones. The ticket type is locked
// while it counts, so on a busy sale buyers are served one after the other: never too many sold, and
// nobody is turned away while there are some left. Gives back how many were held (all, or 0).
const HOLD_TICKETS = `CREATE OR REPLACE FUNCTION hold_tickets(p_tier integer, p_order integer, p_codes text[], p_name text, p_phone text, p_email text, p_cents integer) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE tt ticket_tiers; need integer := cardinality(p_codes); got integer; taken integer;
BEGIN
  SELECT * INTO tt FROM ticket_tiers WHERE id = p_tier FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  SELECT count(*) INTO taken FROM tickets WHERE tier_id = p_tier AND status IN ('reserved', 'sold', 'used');
  IF tt.stock IS NOT NULL AND taken + need > tt.stock * tt.qty THEN RETURN 0; END IF;
  UPDATE tickets SET status = 'reserved', order_id = p_order, buyer_name = p_name, buyer_phone = p_phone, buyer_email = p_email, price_cents = p_cents, tier_name = tt.name, sold_at = now()
   WHERE id IN (SELECT id FROM tickets WHERE tier_id = p_tier AND status = 'available' ORDER BY id LIMIT need FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS got = ROW_COUNT;
  INSERT INTO tickets (event_id, code, status, order_id, buyer_name, buyer_phone, buyer_email, price_cents, tier_id, tier_name, sold_at)
    SELECT tt.event_id, c, 'reserved', p_order, p_name, p_phone, p_email, p_cents, p_tier, tt.name, now() FROM unnest(p_codes[got + 1:]) AS c;
  RETURN need;
END $$;`;

// The social side of the app (people.js): the R&B account, who may act for it, tags, blocks and saves.
const SOCIAL = `DO $$ BEGIN
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS official boolean NOT NULL DEFAULT false;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS team boolean NOT NULL DEFAULT false;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS allow_tags boolean NOT NULL DEFAULT true;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS alerts_seen_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS buyers_official_idx ON buyers (official) WHERE official;
CREATE INDEX IF NOT EXISTS buyers_handle_idx ON buyers (lower(handle));
-- by_id: which team member posted or commented as R&B Dancehall Lovers.
ALTER TABLE app_posts ADD COLUMN IF NOT EXISTS by_id integer REFERENCES buyers(id) ON DELETE SET NULL;
ALTER TABLE app_comments ADD COLUMN IF NOT EXISTS by_id integer REFERENCES buyers(id) ON DELETE SET NULL;
-- comment_id empty = tagged in the post itself.
CREATE TABLE IF NOT EXISTS app_mentions (
  id         serial PRIMARY KEY,
  buyer_id   integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  by_id      integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  post       text NOT NULL CHECK (length(post) <= 50),
  comment_id integer REFERENCES app_comments(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_mentions_buyer_idx ON app_mentions (buyer_id, id DESC);
CREATE INDEX IF NOT EXISTS app_mentions_post_idx ON app_mentions (post);
CREATE TABLE IF NOT EXISTS app_blocks (
  buyer_id   integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  blocked_id integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (buyer_id, blocked_id)
);
CREATE INDEX IF NOT EXISTS app_blocks_blocked_idx ON app_blocks (blocked_id);
CREATE TABLE IF NOT EXISTS app_saves (
  buyer_id   integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  post       text NOT NULL CHECK (length(post) <= 50),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (buyer_id, post)
);
-- No email and no password: nobody can log in to it.
INSERT INTO buyers (name, handle, category, official) SELECT 'RnB Dancehall Lovers', 'rnbdancehalllovers', 'Music · Live events', true
  WHERE NOT EXISTS (SELECT 1 FROM buyers WHERE official);
END $$;`;

const APP_TABLES = `DO $$ BEGIN
CREATE TABLE IF NOT EXISTS app_posts (
  id          serial PRIMARY KEY,
  buyer_id    integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  kind        text NOT NULL DEFAULT 'post' CHECK (kind IN ('post', 'reel')),
  caption     text NOT NULL DEFAULT '' CHECK (length(caption) <= 2200),
  place       text NOT NULL DEFAULT '' CHECK (length(place) <= 60),
  event_id    integer REFERENCES events(id) ON DELETE SET NULL,
  product_id  integer REFERENCES products(id) ON DELETE SET NULL,
  track       jsonb,
  no_comments boolean NOT NULL DEFAULT false,
  in_feed     boolean NOT NULL DEFAULT true,
  hidden_at   timestamptz,
  cleared     boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_posts_buyer_idx ON app_posts (buyer_id, id DESC);
CREATE TABLE IF NOT EXISTS app_post_media (
  post_id  integer NOT NULL REFERENCES app_posts(id) ON DELETE CASCADE,
  media_id integer NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  sort     integer NOT NULL DEFAULT 0,
  filter   text NOT NULL DEFAULT '',
  PRIMARY KEY (post_id, media_id)
);
CREATE TABLE IF NOT EXISTS app_likes (
  buyer_id   integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  post       text NOT NULL CHECK (length(post) <= 50),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (buyer_id, post)
);
CREATE INDEX IF NOT EXISTS app_likes_post_idx ON app_likes (post);
CREATE TABLE IF NOT EXISTS app_comments (
  id         serial PRIMARY KEY,
  buyer_id   integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  post       text NOT NULL CHECK (length(post) <= 50),
  body       text NOT NULL CHECK (length(body) BETWEEN 1 AND 300),
  hidden_at  timestamptz,
  cleared    boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_comments_post_idx ON app_comments (post, id);
CREATE TABLE IF NOT EXISTS app_comment_likes (
  comment_id integer NOT NULL REFERENCES app_comments(id) ON DELETE CASCADE,
  buyer_id   integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, buyer_id)
);
CREATE TABLE IF NOT EXISTS app_reports (
  id         serial PRIMARY KEY,
  buyer_id   integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  post_id    integer REFERENCES app_posts(id) ON DELETE CASCADE,
  comment_id integer REFERENCES app_comments(id) ON DELETE CASCADE,
  reason     text NOT NULL DEFAULT '',
  closed_at  timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(post_id, comment_id) = 1),
  UNIQUE (buyer_id, post_id),
  UNIQUE (buyer_id, comment_id)
);
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_category_check' AND pg_get_constraintdef(oid) LIKE '%''app''%') THEN
  ALTER TABLE media DROP CONSTRAINT IF EXISTS media_category_check;
  ALTER TABLE media ADD CONSTRAINT media_category_check
    CHECK (category IN ('experience', 'gallery', 'event', 'site', 'flyer', 'product', 'document', 'app'));
END IF;
-- Stories: posts that others see for 24 hours. look = the background of a story that is only words.
ALTER TABLE app_posts DROP CONSTRAINT IF EXISTS app_posts_kind_check;
ALTER TABLE app_posts ADD CONSTRAINT app_posts_kind_check CHECK (kind IN ('post', 'reel', 'story'));
ALTER TABLE app_posts ADD COLUMN IF NOT EXISTS look smallint;
ALTER TABLE events ADD COLUMN IF NOT EXISTS push_reminded_at timestamptz;
-- Organiser accounts and what they send in (organisers.js).
CREATE TABLE IF NOT EXISTS organisers (
  buyer_id   integer PRIMARY KEY REFERENCES buyers(id) ON DELETE CASCADE,
  name       text NOT NULL,
  category   text NOT NULL DEFAULT '',
  bio        text NOT NULL DEFAULT '',
  status     text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'yes', 'no')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS organiser_items (
  id         serial PRIMARY KEY,
  buyer_id   integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('event', 'merch')),
  data       jsonb NOT NULL,
  media_id   integer REFERENCES media(id) ON DELETE SET NULL,
  status     text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'live', 'no')),
  note       text NOT NULL DEFAULT '',
  event_id   integer REFERENCES events(id) ON DELETE SET NULL,
  product_id integer REFERENCES products(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS organiser_items_buyer_idx ON organiser_items (buyer_id, id DESC);
-- Business accounts are by invitation. Each is its own row in buyers, run by owner_id, with no email or password (people.js).
ALTER TABLE organisers DROP CONSTRAINT IF EXISTS organisers_status_check;
ALTER TABLE organisers ADD CONSTRAINT organisers_status_check CHECK (status IN ('invited', 'waiting', 'yes', 'no'));
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS owner_id integer REFERENCES buyers(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS buyers_owner_idx ON buyers (owner_id);
INSERT INTO buyers (name, category, bio, owner_id, is_public) SELECT o.name, o.category, o.bio, o.buyer_id, o.status = 'yes' FROM organisers o
  WHERE o.name <> '' AND NOT EXISTS (SELECT 1 FROM buyers b WHERE b.owner_id = o.buyer_id);
END $$;`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key   text PRIMARY KEY,
  value text NOT NULL
);

-- Admin panel logins. session_version goes up when the password changes or
-- someone chooses "sign out everywhere", which ends every older session.
CREATE TABLE IF NOT EXISTS admins (
  id              serial PRIMARY KEY,
  email           text NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 200),
  name            text NOT NULL DEFAULT '' CHECK (length(name) <= 100),
  password_hash   text NOT NULL,
  must_change     boolean NOT NULL DEFAULT true,
  session_version integer NOT NULL DEFAULT 1,
  failed_logins   integer NOT NULL DEFAULT 0,
  locked_until    timestamptz,
  password_changed_at timestamptz,
  last_login_at   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Temporary logins stop working at expires_at unless the person has chosen
-- their own email and password by then (that clears it).
ALTER TABLE admins ADD COLUMN IF NOT EXISTS expires_at timestamptz;

-- Visitor counts (no cookies, nothing personal kept). A visitor is a daily
-- scrambled code made from their address and browser, so the same person on
-- the same day counts once; the code can't be turned back into the address.
CREATE TABLE IF NOT EXISTS visit_views (
  day   date NOT NULL,
  path  text NOT NULL,
  views integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path)
);
CREATE TABLE IF NOT EXISTS visit_visitors (
  day     date NOT NULL,
  visitor text NOT NULL,
  PRIMARY KEY (day, visitor)
);
CREATE TABLE IF NOT EXISTS visit_sources (
  day    date NOT NULL,
  source text NOT NULL,
  visits integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, source)
);

CREATE TABLE IF NOT EXISTS events (
  id          serial PRIMARY KEY,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  venue       text NOT NULL DEFAULT '',
  starts_at   timestamptz NOT NULL,
  description text NOT NULL DEFAULT '',
  ticket_url  text NOT NULL DEFAULT '',
  cover_media_id integer,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_starts_at_idx ON events (starts_at);

CREATE TABLE IF NOT EXISTS media (
  id         serial PRIMARY KEY,
  category   text NOT NULL,
  event_id   integer REFERENCES events(id) ON DELETE CASCADE,
  caption    text NOT NULL DEFAULT '',
  mime       text NOT NULL,
  width      integer NOT NULL,
  height     integer NOT NULL,
  data       bytea NOT NULL,
  thumb      bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS media_category_idx ON media (category, created_at DESC);
CREATE INDEX IF NOT EXISTS media_event_idx ON media (event_id);

-- slot = which picture spot on the website a 'site' photo/video belongs to.
ALTER TABLE media ADD COLUMN IF NOT EXISTS slot text;
CREATE INDEX IF NOT EXISTS media_slot_idx ON media (slot, created_at);
-- Store files uncompressed so videos can be streamed in pieces.
ALTER TABLE media ALTER COLUMN data SET STORAGE EXTERNAL;

-- Files can live in object storage instead of the database (in_bucket).
-- bytes/thumb_bytes are the file sizes wherever the files are.
-- video_state: 'pending' (waiting to be compressed), 'done', 'failed'.
ALTER TABLE media ADD COLUMN IF NOT EXISTS in_bucket boolean NOT NULL DEFAULT false;
ALTER TABLE media ADD COLUMN IF NOT EXISTS bytes bigint;
ALTER TABLE media ADD COLUMN IF NOT EXISTS thumb_bytes bigint;
ALTER TABLE media ADD COLUMN IF NOT EXISTS video_state text;
ALTER TABLE media ADD COLUMN IF NOT EXISTS video_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE media ALTER COLUMN data DROP NOT NULL;
ALTER TABLE media ALTER COLUMN thumb DROP NOT NULL;
UPDATE media SET bytes = octet_length(data), thumb_bytes = octet_length(thumb)
  WHERE bytes IS NULL AND data IS NOT NULL;
UPDATE media SET video_state = 'pending' WHERE mime LIKE 'video/%' AND video_state IS NULL;
-- source: where an imported photo came from ('drive:<file id>'), so the
-- same Drive photo is never added to an event twice.
ALTER TABLE media ADD COLUMN IF NOT EXISTS source text;
CREATE UNIQUE INDEX IF NOT EXISTS media_event_source_idx ON media (event_id, source) WHERE source IS NOT NULL;

-- An event can be linked to a Google Drive folder; new photos put in that
-- folder are copied to the event automatically.
ALTER TABLE events ADD COLUMN IF NOT EXISTS drive_folder text;
ALTER TABLE events ADD COLUMN IF NOT EXISTS drive_resource_key text NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN IF NOT EXISTS drive_name text NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN IF NOT EXISTS drive_synced_at timestamptz;
-- Table bookings: a second link next to "Get Tickets" (with its own flyer).
ALTER TABLE events ADD COLUMN IF NOT EXISTS tables_url text NOT NULL DEFAULT '';
-- Events found on Megaticket (see megaticket.js). A slug once seen is never
-- added again, so an event the admin deleted stays deleted.
ALTER TABLE events ADD COLUMN IF NOT EXISTS megaticket_slug text;
-- When the event finishes (optional). Without it an event is over 6 hours after it starts.
ALTER TABLE events ADD COLUMN IF NOT EXISTS ends_at timestamptz;
-- Merchandise shop (shop.js). Prices in US cents. sizes: one per line,
-- empty for one-size items.
CREATE TABLE IF NOT EXISTS products (
  id          serial PRIMARY KEY,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  price_cents integer NOT NULL CHECK (price_cents > 0 AND price_cents < 100000000),
  sizes       text NOT NULL DEFAULT '',
  active      boolean NOT NULL DEFAULT true,
  sort        integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE media ADD COLUMN IF NOT EXISTS product_id integer REFERENCES products(id) ON DELETE CASCADE;
-- A product can be listed before its price is set ("Price coming soon"); it can't be ordered until then.
ALTER TABLE products ALTER COLUMN price_cents DROP NOT NULL;
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_price_cents_check;
DO $$ BEGIN
  ALTER TABLE products ADD CONSTRAINT products_price_ok CHECK (price_cents IS NULL OR (price_cents > 0 AND price_cents < 100000000));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
CREATE INDEX IF NOT EXISTS media_product_idx ON media (product_id) WHERE product_id IS NOT NULL;
-- Shop filters: a category (clothing, headwear, accessories, drinkware or empty)
-- and whether the item is in stock (sold-out items stay listed, greyed out).
ALTER TABLE products ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS in_stock boolean NOT NULL DEFAULT true;
-- status: pending (waiting for payment), paid, failed, cancelled, sent, delivered
CREATE TABLE IF NOT EXISTS orders (
  id           serial PRIMARY KEY,
  ref          text NOT NULL UNIQUE,
  name         text NOT NULL,
  phone        text NOT NULL,
  email        text NOT NULL DEFAULT '',
  city         text NOT NULL DEFAULT '',
  address      text NOT NULL DEFAULT '',
  note         text NOT NULL DEFAULT '',
  items        jsonb NOT NULL,
  total_cents  integer NOT NULL,
  pay_method   text NOT NULL,
  pay_phone    text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'pending',
  paynow_poll_url text,
  paynow_ref   text,
  auth_code    text,
  auth_expires text,
  error        text,
  seen         boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  paid_at      timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_created_idx ON orders (created_at DESC);
-- The admin Contacts list pairs shop customers with sign-ups by phone, and the
-- admin Orders list filters by status. Both stay fast as orders grow (1000+
-- customers). (Lookup by reference is already covered by ref's UNIQUE index.)
CREATE INDEX IF NOT EXISTS orders_phone_idx ON orders (phone) WHERE phone <> '';
CREATE INDEX IF NOT EXISTS orders_status_created_idx ON orders (status, created_at DESC);
-- Tickets sold on this site (tickets.js). Each ticket is a row with its own
-- code, printed as a QR code and a barcode; the buyer's order is in orders
-- (kind = 'ticket'). status: available (printed, not sold), reserved (held for
-- an unpaid online order), sold, used (checked in at the door), void.
CREATE TABLE IF NOT EXISTS tickets (
  id          serial PRIMARY KEY,
  event_id    integer NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  code        text NOT NULL UNIQUE,
  status      text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'reserved', 'sold', 'used', 'void')),
  order_id    integer REFERENCES orders(id) ON DELETE SET NULL,
  buyer_name  text NOT NULL DEFAULT '',
  buyer_phone text NOT NULL DEFAULT '',
  buyer_email text NOT NULL DEFAULT '',
  price_cents integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sold_at     timestamptz,
  used_at     timestamptz,
  used_by     text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS tickets_event_idx ON tickets (event_id, status);
CREATE INDEX IF NOT EXISTS tickets_order_idx ON tickets (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tickets_code_idx ON tickets (code);
-- Ticket types per event (tickets.js): VIP, packages, general admission.
-- Each tier sells qty entry codes for price_cents; codes are printed per
-- tier so each type keeps its own stock count.
CREATE TABLE IF NOT EXISTS ticket_tiers (
  id          serial PRIMARY KEY,
  event_id    integer NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name        text NOT NULL,
  note        text NOT NULL DEFAULT '',
  price_cents integer NOT NULL CHECK (price_cents > 0),
  qty         integer NOT NULL DEFAULT 1 CHECK (qty BETWEEN 1 AND 10),
  sort        integer NOT NULL DEFAULT 0,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ticket_tiers_event_idx ON ticket_tiers (event_id, active, sort);
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS tier_id integer REFERENCES ticket_tiers(id) ON DELETE SET NULL;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS tier_name text NOT NULL DEFAULT '';
-- Orders are merch by default; 'ticket' orders carry event_id and their
-- entry codes live in tickets.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'merch';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS event_id integer;
CREATE INDEX IF NOT EXISTS orders_kind_idx ON orders (kind, created_at DESC);
-- Price in US cents for tickets sold on this site; NULL/0 = not sold here.
ALTER TABLE events ADD COLUMN IF NOT EXISTS ticket_price_cents integer;
-- Physical/door ticket options, one per line (e.g. "VVIP - $40 · Tiger's Milk").
-- The event page offers a "Buy in person" button that asks on WhatsApp.
ALTER TABLE events ADD COLUMN IF NOT EXISTS door_options text NOT NULL DEFAULT '';

-- Website logins for ticket buyers and shop customers (buyers.js): they save
-- their details once, then their info is ready at checkout and on every device.
CREATE TABLE IF NOT EXISTS buyers (
  id              serial PRIMARY KEY,
  email           text NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 200),
  name            text NOT NULL DEFAULT '' CHECK (length(name) <= 120),
  phone           text NOT NULL DEFAULT '' CHECK (length(phone) <= 30),
  city            text NOT NULL DEFAULT '' CHECK (length(city) <= 100),
  address         text NOT NULL DEFAULT '' CHECK (length(address) <= 500),
  password_hash   text NOT NULL,
  session_version integer NOT NULL DEFAULT 1,
  failed_logins   integer NOT NULL DEFAULT 0,
  locked_until    timestamptz,
  last_login_at   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
-- When the buyer last changed their password (buyers.js reports it). The
-- account endpoints select this column, so without it every sign-up and
-- log-in failed with "Something went wrong on our side".
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS password_changed_at timestamptz;
-- An order can belong to a buyer account, so the account page can list them.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS buyer_id integer REFERENCES buyers(id) ON DELETE SET NULL;
-- Where the account/order came from: 'app' (RNB app) or 'web' (website).
-- NULL on rows older than the tracking.
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS channel text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS channel text;
CREATE INDEX IF NOT EXISTS orders_buyer_idx ON orders (buyer_id, created_at DESC) WHERE buyer_id IS NOT NULL;

-- Profile fields for the account page and the RNB app (buyers.js): an
-- Instagram-style profile every account can fill in (username, bio, a photo).
-- Empty by default, so an account created before this still works and shows
-- its initials until the owner changes it.
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS handle text NOT NULL DEFAULT '' CHECK (length(handle) <= 30);
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT '' CHECK (length(category) <= 60);
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT '' CHECK (length(bio) <= 300);
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS link text NOT NULL DEFAULT '' CHECK (length(link) <= 200);
-- Instagram, WhatsApp and the others on a profile in the app (sociallinks.js).
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS links jsonb NOT NULL DEFAULT '{}';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS photo text NOT NULL DEFAULT '' CHECK (length(photo) <= 400000);
-- The member who invited this one, from an invite link (buyers.js inviteFriends
-- sends ?ref=<handle>); empty for accounts that arrived on their own.
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS referred_by text NOT NULL DEFAULT '' CHECK (length(referred_by) <= 40);
-- Public or private profile: a private account stays off the Explore member
-- row and its /u/:id page answers "not found" to everyone but its owner.
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT true;

-- Google, Apple and phone sign-ins (buyers.js). An account made this way has
-- no password until the buyer sets one, and may have no email at all (phone
-- sign-in), so both columns stop being required.
ALTER TABLE buyers ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE buyers ALTER COLUMN email DROP NOT NULL;
-- One row per linked sign-in identity (a buyer can have several).
CREATE TABLE IF NOT EXISTS buyer_identities (
  id         serial PRIMARY KEY,
  buyer_id   integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  provider   text NOT NULL,
  subject    text NOT NULL,
  email      text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, subject)
);
-- One-time codes for phone sign-in, kept hashed and short-lived.
CREATE TABLE IF NOT EXISTS buyer_otp (
  id         serial PRIMARY KEY,
  phone      text NOT NULL,
  code_hash  text NOT NULL,
  attempts   integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS buyer_otp_phone_idx ON buyer_otp (phone, created_at DESC);

-- Who follows whom on the public member profiles (/u/:id). One row per
-- follower → followee pair; deleting an account cascades both ways.
CREATE TABLE IF NOT EXISTS buyer_follows (
  follower_id integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  followee_id integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, followee_id)
);
CREATE INDEX IF NOT EXISTS buyer_follows_followee_idx ON buyer_follows (followee_id);

-- App activity feed for Admin → App (dev side: health, limits, errors).
-- Written by the /api/app/* routes in buyers.js; never stores secrets.
CREATE TABLE IF NOT EXISTS app_events (
  id         bigserial PRIMARY KEY,
  kind       text NOT NULL,
  detail     text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_events_created_idx ON app_events (created_at DESC);

-- One row per notable event for Operations → Logs: who did what, and when -
-- sign-ups, sign-ins, page entries, orders, admin and Operations changes.
-- Written by audit.js (fire-and-forget); never stores passwords or keys.
-- The app's own events stay in app_events and are merged into the same feed.
CREATE TABLE IF NOT EXISTS activity_log (
  id      bigserial PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  source  text NOT NULL,
  kind    text NOT NULL,
  actor   text NOT NULL DEFAULT '',
  detail  text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS activity_log_at_idx ON activity_log (at DESC);

-- ---------- Operations Centre (Admin → Operations) ----------
-- One row per distinct error, grouped by fingerprint: a repeat bumps count and
-- last_seen instead of filling the table. Written from the browser
-- (public/js/common.js → /api/report) and from the server's error handler.
CREATE TABLE IF NOT EXISTS ops_errors (
  id          bigserial PRIMARY KEY,
  source      text NOT NULL DEFAULT 'web',   -- web | api | worker
  level       text NOT NULL DEFAULT 'error', -- error | warning | info
  message     text NOT NULL DEFAULT '',
  page        text NOT NULL DEFAULT '',
  detail      text NOT NULL DEFAULT '',
  fingerprint text NOT NULL,
  ua          text NOT NULL DEFAULT '',
  country     text NOT NULL DEFAULT '',
  count       integer NOT NULL DEFAULT 1,
  first_seen  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ops_errors_fp_idx ON ops_errors (fingerprint);
CREATE INDEX IF NOT EXISTS ops_errors_last_seen_idx ON ops_errors (last_seen DESC);
CREATE INDEX IF NOT EXISTS ops_errors_source_idx ON ops_errors (source, last_seen DESC);

-- One row per outside service the Operations Centre can watch (Sentry,
-- PostHog, Cloudflare, Google Analytics, Firebase, uptime). The config column
-- holds non-secret fields; the secret (an API token) is encrypted like the
-- Paynow key. status: not_configured | configured | connected | error.
CREATE TABLE IF NOT EXISTS ops_integrations (
  key        text PRIMARY KEY,
  enabled    boolean NOT NULL DEFAULT false,
  config     jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret     text NOT NULL DEFAULT '',
  status     text NOT NULL DEFAULT 'not_configured',
  detail     text NOT NULL DEFAULT '',
  checked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Results of the Operations Centre's own checks (database, storage, the
-- public website), so uptime is shown from real measurements, not guesses.
CREATE TABLE IF NOT EXISTS ops_checks (
  id         bigserial PRIMARY KEY,
  name       text NOT NULL,
  ok         boolean NOT NULL DEFAULT true,
  ms         integer NOT NULL DEFAULT 0,
  detail     text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ops_checks_created_idx ON ops_checks (created_at DESC);
CREATE INDEX IF NOT EXISTS ops_checks_name_idx ON ops_checks (name, created_at DESC);

-- ---------- Operations access ----------
-- The Operations Centre is locked behind its own sign-in, kept apart from the
-- website admins: unlocking the admin panel is not enough to open Operations,
-- and these people are not administrators of the site. At most three sign-ins
-- exist (enforced by opsaccess.js). totp_secret is empty until that person sets
-- up two-factor; totp_enabled says whether a code is required at sign-in.
CREATE TABLE IF NOT EXISTS ops_users (
  id              serial PRIMARY KEY,
  email           text NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 200),
  name            text NOT NULL DEFAULT '' CHECK (length(name) <= 100),
  password_hash   text NOT NULL,
  totp_secret     text NOT NULL DEFAULT '',
  totp_enabled    boolean NOT NULL DEFAULT false,
  session_version integer NOT NULL DEFAULT 1,
  failed_logins   integer NOT NULL DEFAULT 0,
  locked_until    timestamptz,
  password_changed_at timestamptz,
  last_login_at   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS megaticket_seen (
  slug       text PRIMARY KEY,
  event_id   integer,
  seen_at    timestamptz NOT NULL DEFAULT now()
);

-- Copying photos from Google Drive, one job per event and folder.
-- status: pending, running, done, failed.
CREATE TABLE IF NOT EXISTS drive_imports (
  id          serial PRIMARY KEY,
  event_id    integer NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  folder_id   text NOT NULL,
  resource_key text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'pending',
  total       integer NOT NULL DEFAULT 0,
  added       integer NOT NULL DEFAULT 0,
  skipped     integer NOT NULL DEFAULT 0,
  failed      integer NOT NULL DEFAULT 0,
  error       text NOT NULL DEFAULT '',
  automatic   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS drive_imports_status_idx ON drive_imports (status, id);
-- People who asked for event updates on the website (with their consent).
CREATE TABLE IF NOT EXISTS contacts (
  id           serial PRIMARY KEY,
  name         text NOT NULL,
  phone        text NOT NULL DEFAULT '',
  email        text NOT NULL DEFAULT '',
  source       text NOT NULL DEFAULT 'signup',
  interests    text[] NOT NULL DEFAULT '{}',
  consent      boolean NOT NULL DEFAULT false,
  consent_text text NOT NULL DEFAULT '',
  consent_at   timestamptz,
  page         text NOT NULL DEFAULT '',
  seen         boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS contacts_phone_idx ON contacts (phone) WHERE phone <> '';
CREATE INDEX IF NOT EXISTS contacts_email_idx ON contacts (email) WHERE email <> '';

-- Drive photos the admin deleted or replaced on the website: never copied again.
CREATE TABLE IF NOT EXISTS drive_removed (
  event_id integer NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  source   text NOT NULL,
  PRIMARY KEY (event_id, source)
);

-- Cloudflare: visitors seen in the last few minutes ("on the site now"),
-- and Drive imports that run in small steps (todo = photos still to copy).
ALTER TABLE visit_visitors ADD COLUMN IF NOT EXISTS last_seen timestamptz;
CREATE INDEX IF NOT EXISTS visit_visitors_seen_idx ON visit_visitors (last_seen);
ALTER TABLE drive_imports ADD COLUMN IF NOT EXISTS todo jsonb;
ALTER TABLE drive_imports ADD COLUMN IF NOT EXISTS heartbeat_at timestamptz;

CREATE INDEX IF NOT EXISTS media_video_state_idx ON media (video_state) WHERE video_state = 'pending';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'events_cover_media_fk') THEN
    ALTER TABLE events ADD CONSTRAINT events_cover_media_fk
      FOREIGN KEY (cover_media_id) REFERENCES media(id) ON DELETE SET NULL;
  END IF;
END $$;

-- The gateway's own card page for an unpaid order.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pay_url text;
-- Two-step login, email confirmation, a parent's yes, and the news emails (twofactor.js, buyers.js, news.js).
ALTER TABLE admins ADD COLUMN IF NOT EXISTS totp_secret text NOT NULL DEFAULT '';
ALTER TABLE admins ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS totp_step bigint NOT NULL DEFAULT 0;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS recovery_codes text[] NOT NULL DEFAULT '{}';
ALTER TABLE admins ADD COLUMN IF NOT EXISTS login_code text NOT NULL DEFAULT '';
ALTER TABLE admins ADD COLUMN IF NOT EXISTS login_code_until timestamptz;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS login_code_tries integer NOT NULL DEFAULT 0;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS known_devices text[] NOT NULL DEFAULT '{}';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS totp_secret text NOT NULL DEFAULT '';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS totp_step bigint NOT NULL DEFAULT 0;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS recovery_codes text[] NOT NULL DEFAULT '{}';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS login_code text NOT NULL DEFAULT '';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS login_code_until timestamptz;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS login_code_tries integer NOT NULL DEFAULT 0;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS known_devices text[] NOT NULL DEFAULT '{}';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS email_ok_at timestamptz;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS confirm_sent_at timestamptz;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS consent_at timestamptz;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS guardian_name text NOT NULL DEFAULT '';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS guardian_email text NOT NULL DEFAULT '';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS guardian_ok_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS reminded_at timestamptz;
CREATE TABLE IF NOT EXISTS mail_jobs (
  id         serial PRIMARY KEY,
  subject    text NOT NULL,
  body       text NOT NULL,
  made_by    text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mail_queue (
  job_id     integer NOT NULL REFERENCES mail_jobs(id) ON DELETE CASCADE,
  email      text NOT NULL,
  name       text NOT NULL DEFAULT '',
  status     text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sent', 'delivered', 'bounced', 'complained', 'failed')),
  resend_id  text,
  sent_at    timestamptz,
  PRIMARY KEY (job_id, email)
);
CREATE INDEX IF NOT EXISTS mail_queue_resend_idx ON mail_queue (resend_id) WHERE resend_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS mail_stopped (
  email   text PRIMARY KEY,
  reason  text NOT NULL DEFAULT 'unsubscribed',
  at      timestamptz NOT NULL DEFAULT now()
);
-- When the tickets or receipt were emailed (mail.js), and when a password link was last asked for.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS mailed_at timestamptz;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS reset_sent_at timestamptz;

-- Vendors (vendors.js): stalls that pay us ('in') and suppliers we pay ('out').
CREATE TABLE IF NOT EXISTS vendors (
  id           serial PRIMARY KEY,
  name         text NOT NULL,
  kind         text NOT NULL DEFAULT 'Other',
  money        text NOT NULL DEFAULT 'in' CHECK (money IN ('in', 'out')),
  contact_name text NOT NULL DEFAULT '',
  phone        text NOT NULL DEFAULT '',
  email        text NOT NULL DEFAULT '',
  city         text NOT NULL DEFAULT '',
  notes        text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'blocked')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS vendor_bookings (
  id          serial PRIMARY KEY,
  vendor_id   integer NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  event_id    integer NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  stall       text NOT NULL DEFAULT '',
  fee_cents   integer NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  paid_cents  integer NOT NULL DEFAULT 0 CHECK (paid_cents >= 0 AND paid_cents <= fee_cents),
  status      text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'confirmed', 'arrived', 'cancelled')),
  note        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (vendor_id, event_id)
);
CREATE INDEX IF NOT EXISTS vendor_bookings_event_idx ON vendor_bookings (event_id);
-- The vendor portal (vendorportal.js): a login of their own, an invite, their items.
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS about text NOT NULL DEFAULT '';
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS password_hash text NOT NULL DEFAULT '';
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS session_version integer NOT NULL DEFAULT 1;
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS failed_logins integer NOT NULL DEFAULT 0;
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS locked_until timestamptz;
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS last_login_at timestamptz;
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS invite_hash text NOT NULL DEFAULT '';
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS invite_expires timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS vendors_email_idx ON vendors (lower(email)) WHERE email <> '';
ALTER TABLE vendor_bookings ADD COLUMN IF NOT EXISTS ask text NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS vendor_items (
  id          serial PRIMARY KEY,
  vendor_id   integer NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  name        text NOT NULL,
  price_cents integer NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  available   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vendor_items_vendor_idx ON vendor_items (vendor_id);
-- Account credit (credits.js). The balance can never go below zero.
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS credit_cents integer NOT NULL DEFAULT 0 CHECK (credit_cents >= 0);
CREATE TABLE IF NOT EXISTS credit_log (
  id            serial PRIMARY KEY,
  buyer_id      integer NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  cents         integer NOT NULL CHECK (cents <> 0),
  balance_cents integer NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('topup', 'spend', 'refund', 'team')),
  order_id      integer REFERENCES orders(id) ON DELETE SET NULL,
  note          text NOT NULL DEFAULT '',
  made_by       text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS credit_log_once_idx ON credit_log (order_id, kind) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS credit_log_buyer_idx ON credit_log (buyer_id, id DESC);
-- Already on the live database (added by a version that never reached this repository).
ALTER TABLE ticket_tiers ADD COLUMN IF NOT EXISTS photo text NOT NULL DEFAULT '';
-- How many packages to sell (empty = no limit), and who they are for: guests or vendors.
ALTER TABLE ticket_tiers ADD COLUMN IF NOT EXISTS stock integer;
ALTER TABLE ticket_tiers ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'guest';
-- Release phases: 0 = on sale in every phase. The open one follows from tickets_from (tierstock.js).
ALTER TABLE ticket_tiers ADD COLUMN IF NOT EXISTS phase integer NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN IF NOT EXISTS tickets_from timestamptz;
${APP_TABLES}
${SOCIAL}
${HOLD_TICKETS}
`;

// Bump when SCHEMA changes: the daily job runs it again once.
const SCHEMA_VERSION = 'cf-35';

// Statements that must take effect on the very first run after a deploy, even
// though the sliced loop below may not reach them for a while. The buyer
// account endpoints select these columns, so without them every sign-up and
// log-in fails with "Something went wrong on our side".
const LOGIN_COLUMNS = `DO $$ BEGIN
ALTER TABLE admins ADD COLUMN IF NOT EXISTS totp_secret text NOT NULL DEFAULT '';
ALTER TABLE admins ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS totp_step bigint NOT NULL DEFAULT 0;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS recovery_codes text[] NOT NULL DEFAULT '{}';
ALTER TABLE admins ADD COLUMN IF NOT EXISTS login_code text NOT NULL DEFAULT '';
ALTER TABLE admins ADD COLUMN IF NOT EXISTS login_code_until timestamptz;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS login_code_tries integer NOT NULL DEFAULT 0;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS known_devices text[] NOT NULL DEFAULT '{}';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS totp_secret text NOT NULL DEFAULT '';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS totp_step bigint NOT NULL DEFAULT 0;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS recovery_codes text[] NOT NULL DEFAULT '{}';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS login_code text NOT NULL DEFAULT '';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS login_code_until timestamptz;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS login_code_tries integer NOT NULL DEFAULT 0;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS known_devices text[] NOT NULL DEFAULT '{}';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS email_ok_at timestamptz;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS confirm_sent_at timestamptz;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS consent_at timestamptz;
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS guardian_name text NOT NULL DEFAULT '';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS guardian_email text NOT NULL DEFAULT '';
ALTER TABLE buyers ADD COLUMN IF NOT EXISTS guardian_ok_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS reminded_at timestamptz;
END $$;`;
const CRITICAL_REPAIRS = [
  // First of all: a brand-new database has nowhere to remember how far the update got.
  'CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value text NOT NULL)',
  'ALTER TABLE buyers ADD COLUMN IF NOT EXISTS password_changed_at timestamptz;',
  'ALTER TABLE app_posts ADD COLUMN IF NOT EXISTS look smallint;',
  // Profile fields the account page selects (buyers.js): without these every
  // sign-in fails, so they must exist before the first request after deploy.
  "ALTER TABLE buyers ADD COLUMN IF NOT EXISTS handle text NOT NULL DEFAULT '';",
  "ALTER TABLE buyers ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT '';",
  "ALTER TABLE buyers ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT '';",
  "ALTER TABLE buyers ADD COLUMN IF NOT EXISTS link text NOT NULL DEFAULT '';",
  "ALTER TABLE buyers ADD COLUMN IF NOT EXISTS links jsonb NOT NULL DEFAULT '{}';",
  "ALTER TABLE buyers ADD COLUMN IF NOT EXISTS photo text NOT NULL DEFAULT '';",
  // The inviter recorded on an account made through an invite link.
  "ALTER TABLE buyers ADD COLUMN IF NOT EXISTS referred_by text NOT NULL DEFAULT '';",
  // The Operations sign-in table (opsaccess.js): the Operations routes select
  // it, so it must exist before the first request after deploy.
  `CREATE TABLE IF NOT EXISTS ops_users (
     id              serial PRIMARY KEY,
     email           text NOT NULL UNIQUE,
     name            text NOT NULL DEFAULT '',
     password_hash   text NOT NULL,
     totp_secret     text NOT NULL DEFAULT '',
     totp_enabled    boolean NOT NULL DEFAULT false,
     session_version integer NOT NULL DEFAULT 1,
     failed_logins   integer NOT NULL DEFAULT 0,
     locked_until    timestamptz,
     password_changed_at timestamptz,
     last_login_at   timestamptz,
     created_at      timestamptz NOT NULL DEFAULT now()
   );`,
  // Paying with account credit and starting a card payment use these.
  'ALTER TABLE buyers ADD COLUMN IF NOT EXISTS credit_cents integer NOT NULL DEFAULT 0;',
  'ALTER TABLE orders ADD COLUMN IF NOT EXISTS pay_url text;',
  'ALTER TABLE orders ADD COLUMN IF NOT EXISTS mailed_at timestamptz;',
  'ALTER TABLE buyers ADD COLUMN IF NOT EXISTS reset_sent_at timestamptz;',
  // Every login reads these, for staff and customers. One statement, so it costs one request.
  LOGIN_COLUMNS,
  // events.door_options is in eventColumns, so every events query fails until
  // this column exists, it must land on the first run, not a slice later.
  "ALTER TABLE events ADD COLUMN IF NOT EXISTS door_options text NOT NULL DEFAULT '';",
  // Every ticket query reads these.
  'ALTER TABLE ticket_tiers ADD COLUMN IF NOT EXISTS stock integer;',
  "ALTER TABLE ticket_tiers ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'guest';",
  'ALTER TABLE ticket_tiers ADD COLUMN IF NOT EXISTS phase integer NOT NULL DEFAULT 0;',
  'ALTER TABLE events ADD COLUMN IF NOT EXISTS tickets_from timestamptz;',
  APP_TABLES,
  SOCIAL,
  HOLD_TICKETS,
];

// The whole schema is ~95 statements, but a Worker invocation may only make
// 50 subrequests (and the request that triggered the migration needs some
// too). So each run applies at most MIGRATE_BUDGET steps and remembers where
// it stopped in settings._schema_step; the next run (first request after a
// deploy, or the 5-minute tidy-up) resumes from there. The version is only
// stamped once every step has run, and a failed step retries the whole list
// next time, same as before, just in slices.
const MIGRATE_BUDGET = 15;

// Creates or updates tables, default settings and the first admin login.
// Runs from the scheduled job (and is cheap to repeat).
async function migrate({ force = false } = {}) {
  const client = await pool.connect();
  try {
    const v = await client.query("SELECT value FROM settings WHERE key = '_schema_version'").catch(() => ({ rows: [] }));
    if (!force && v.rows[0] && v.rows[0].value === SCHEMA_VERSION) {
      await setUpAdmin(client);
      await setUpOpsUsers(client);
      return 'current';
    }
    for (const repair of CRITICAL_REPAIRS) {
      try { await client.query(repair); } catch (err) { console.warn('[schema] critical repair failed:', err.message); }
    }
    const stmts = statements(SCHEMA);
    const defaults = Object.entries(SETTING_DEFAULTS);
    // _schema_step remembers where a sliced run stopped. If the statement list
    // changed since (a column added in the middle), that saved position would
    // skip the new statement, so compare a fingerprint of the list and start
    // again from the top when it differs (every statement is idempotent).
    const sig = crypto.createHash('sha1').update(SCHEMA).digest('hex');
    const prog = await client.query("SELECT value FROM settings WHERE key = '_schema_step'").catch(() => ({ rows: [] }));
    const sigRow = await client.query("SELECT value FROM settings WHERE key = '_schema_sig'").catch(() => ({ rows: [] }));
    const sameList = sigRow.rows[0] && sigRow.rows[0].value === sig;
    if (!sameList) await client.query("INSERT INTO settings (key, value) VALUES ('_schema_sig', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [sig]);
    let step = sameList && prog.rows[0] ? (parseInt(prog.rows[0].value, 10) || 0) : 0;
    const total = stmts.length + defaults.length;
    let failed = 0, spent = 0;
    while (step < total && spent < MIGRATE_BUDGET) {
      if (step < stmts.length) {
        // One statement failing (a slow update, a lock) must not stop the
        // rest: the tables and columns after it still get created.
        try { await client.query(stmts[step]); }
        catch (err) { failed++; console.warn('[schema] statement failed:', err.message, '·', stmts[step].slice(0, 80)); }
      } else {
        const [key, value] = defaults[step - stmts.length];
        await client.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, value]);
      }
      step++; spent++;
    }
    await client.query(
      "INSERT INTO settings (key, value) VALUES ('_schema_step', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [String(step)]);
    if (step < total) return false; // more to do on the next run
    await setUpAdmin(client);
    await setUpOpsUsers(client);
    if (!failed) {
      await client.query("INSERT INTO settings (key, value) VALUES ('_schema_version', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [SCHEMA_VERSION]);
      await client.query("DELETE FROM settings WHERE key = '_schema_step'");
    } else {
      // A step failed: start the list over next run so it gets another try.
      await client.query("UPDATE settings SET value = '0' WHERE key = '_schema_step'");
    }
    return true;
  } finally {
    try { client.release(); } catch (e) { /* already closed */ }
  }
}

// Saves a photo or video. With object storage set up, the file goes to the
// bucket and the database keeps only its details.
// First start: the admin account gets the site's contact email (or
// ADMIN_EMAIL) and the old shared ADMIN_PASSWORD, and must pick its own
// password at first login. ADMIN_RESET_PASSWORD (a Cloudflare secret) resets a
// forgotten password once; remove it again afterwards.
async function setUpAdmin(db = pool) {
  const { rows } = await db.query('SELECT count(*)::int AS n FROM admins');
  if (rows[0].n === 0) {
    const pw = process.env.ADMIN_PASSWORD || '';
    if (pw.length < 10) throw new Error('No admin account yet: set ADMIN_PASSWORD (10+ characters) for the first login.');
    const r = await db.query("SELECT value FROM settings WHERE key = 'contact_email'");
    const email = auth.normaliseEmail(process.env.ADMIN_EMAIL || (r.rows[0] && r.rows[0].value) || SETTING_DEFAULTS.contact_email);
    await db.query('INSERT INTO admins (email, password_hash, must_change) VALUES ($1, $2, true)',
      [email, await auth.hashPassword(pw)]);
    console.log(`[admin] created the admin login for ${email}; they will choose their own password at first login`);
  }
  const reset = process.env.ADMIN_RESET_PASSWORD || '';
  if (reset) {
    if (reset.length < 10) { console.warn('[admin] ADMIN_RESET_PASSWORD ignored: use 10+ characters'); return; }
    const tag = crypto.createHash('sha256').update(reset).digest('hex');
    const done = await db.query("SELECT 1 FROM settings WHERE key = '_admin_reset' AND value = $1", [tag]);
    if (done.rowCount) return; // this reset was already used
    const email = auth.normaliseEmail(process.env.ADMIN_RESET_EMAIL || '');
    const target = email
      ? await db.query('SELECT id, email FROM admins WHERE email = $1', [email])
      : await db.query('SELECT id, email FROM admins ORDER BY id LIMIT 1');
    if (!target.rowCount) { console.warn(`[admin] ADMIN_RESET_PASSWORD: no admin ${email}`); return; }
    await db.query(
      `UPDATE admins SET password_hash = $2, must_change = true, session_version = session_version + 1,
              totp_enabled = false, totp_secret = '', recovery_codes = '{}', failed_logins = 0, locked_until = NULL WHERE id = $1`,
      [target.rows[0].id, await auth.hashPassword(reset)]);
    await db.query("INSERT INTO settings (key, value) VALUES ('_admin_reset', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [tag]);
    console.log(`[admin] password reset for ${target.rows[0].email}. Remove ADMIN_RESET_PASSWORD in Cloudflare now.`);
  }
}

// First start: one Operations sign-in from OPS_PASSWORD (+ OPS_EMAIL), so the
// Operations Centre can be unlocked. Operations is limited to three people
// (opsaccess.js); the rest are added from the panel, and each can switch on
// two-factor. It is completely separate from the website admin login.
// OPS_RESET_PASSWORD resets a forgotten Operations password once; remove it
// again afterwards.
async function setUpOpsUsers(db = pool) {
  const { rows } = await db.query('SELECT count(*)::int AS n FROM ops_users');
  if (rows[0].n === 0) {
    const pw = process.env.OPS_PASSWORD || '';
    // Not set up yet: leave it and ask again on the next run (no error, so the
    // website keeps working without it).
    if (pw.length < 10) { return; }
    const r = await db.query("SELECT value FROM settings WHERE key = 'contact_email'");
    const email = auth.normaliseEmail(process.env.OPS_EMAIL || process.env.ADMIN_EMAIL || (r.rows[0] && r.rows[0].value) || SETTING_DEFAULTS.contact_email);
    const name = String(process.env.OPS_NAME || 'Operations').slice(0, 100);
    await db.query('INSERT INTO ops_users (email, name, password_hash) VALUES ($1, $2, $3)',
      [email, name, await auth.hashPassword(pw)]);
    console.log(`[ops] created the Operations sign-in for ${email}`);
  }
  const reset = process.env.OPS_RESET_PASSWORD || '';
  if (reset) {
    if (reset.length < 10) { console.warn('[ops] OPS_RESET_PASSWORD ignored: use 10+ characters'); return; }
    const tag = crypto.createHash('sha256').update(reset).digest('hex');
    const done = await db.query("SELECT 1 FROM settings WHERE key = '_ops_reset' AND value = $1", [tag]);
    if (done.rowCount) return; // this reset was already used
    const email = auth.normaliseEmail(process.env.OPS_RESET_EMAIL || '');
    const target = email
      ? await db.query('SELECT id, email FROM ops_users WHERE email = $1', [email])
      : await db.query('SELECT id, email FROM ops_users ORDER BY id LIMIT 1');
    if (!target.rowCount) { console.warn(`[ops] OPS_RESET_PASSWORD: no Operations sign-in ${email}`); return; }
    await db.query(
      `UPDATE ops_users SET password_hash = $2, session_version = session_version + 1,
              failed_logins = 0, locked_until = NULL WHERE id = $1`,
      [target.rows[0].id, await auth.hashPassword(reset)]);
    await db.query("INSERT INTO settings (key, value) VALUES ('_ops_reset', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [tag]);
    console.log(`[ops] password reset for ${target.rows[0].email}. Remove OPS_RESET_PASSWORD in Cloudflare now.`);
  }
}

async function insertMedia({ category, caption, eventId, img, slot = null, createdAt = null, source = null, productId = null }, db = pool) {
  if (!storage.enabled) throw new Error('Object storage is not set up (AWS_* settings).');
  const videoState = img.mime.startsWith('video/') ? (img.videoState || 'done') : null;
  const thumbLen = img.thumb ? img.thumb.length : 0;
  const { rows } = await db.query(
    `INSERT INTO media (category, event_id, caption, mime, width, height, slot, created_at,
                        in_bucket, bytes, thumb_bytes, video_state, source, product_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, now()), true, $9, $10, $11, $12, $13) RETURNING id`,
    [category, eventId, caption, img.mime, img.width, img.height, slot, createdAt,
      img.data.length, thumbLen, videoState, source, productId]
  );
  const id = rows[0].id;
  try {
    await storage.putMedia(id, img);
  } catch (err) {
    await db.query('DELETE FROM media WHERE id = $1', [id]).catch(() => {});
    throw err;
  }
  return id;
}

// Removes a file from object storage after its row is gone (never throws).
// Keeps the Worker running until a background task has finished.
function later(promise) {
  if (globalThis.__waitUntil) globalThis.__waitUntil(promise);
  return promise;
}

function forgetMediaFiles(id) {
  if (!storage.enabled) return;
  later(storage.deleteMedia(id).catch((err) => console.warn(`[storage] could not delete media ${id}:`, err.message)));
}

// Deletes files in object storage whose photo or video no longer exists
// (for example after an event and its photos were deleted). Files younger
// than 15 minutes are left alone, as their upload may still be finishing.
async function sweepOrphanFiles({ max = 25 } = {}) {
  if (!storage.enabled) return;
  const listed = await storage.listMedia();
  if (!listed.size) return;
  const { rows } = await pool.query('SELECT id FROM media WHERE in_bucket');
  const live = new Set(rows.map((r) => r.id));
  const cutoff = Date.now() - 15 * 60 * 1000;
  const keys = [];
  for (const [id, e] of listed) if (!live.has(id) && e.newest < cutoff) keys.push(...e.keys);
  // A few per run: each delete is one outside request (the free plan allows 50 a run).
  const now = keys.slice(0, max);
  if (now.length) {
    await storage.deleteKeys(now);
    console.log(`[storage] removed ${now.length} leftover files${keys.length > now.length ? ` (${keys.length - now.length} next time)` : ''}`);
  }
}

module.exports = { SCHEMA_VERSION, statements, pool, migrate, insertMedia, forgetMediaFiles, sweepOrphanFiles, later, SETTING_DEFAULTS, SLOTS, SLOT_MAX };
