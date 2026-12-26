/* Gallery page: a social-style desktop feed built entirely from the real
   API. Photos come from GET /api/photos (paged with limit/offset/category) and
   are grouped into posts by their event, ~15 photos per post (a swipeable
   carousel, like the mobile app). Event titles, venues and dates are real data
   from the photos and GET /api/events — nothing here is hard-coded.

   The layout mirrors a social app: an account rail on the left and a feed
   column on the right (top bar, stories, a gradient banner and a three-column
   masonry of post cards), plus Explore and Reels views.

   Likes, saves and comments are kept in localStorage (keys prefixed rdl_g_)
   and the full-screen photo viewer is the shared one from common.js. */
(function () {
  'use strict';
  var R = window.RNB;
  if (!R) return;
  var el = R.el, T = R.t, api = R.api, mediaUrl = R.mediaUrl;

  var OFFICIAL = T('site_name') || 'RnB Dancehall Lovers';
  var LOGO = '/img/logo.png';
  var TZ = 'Africa/Harare';
  var PER_POST = 15;   // photos per post (a carousel), like the mobile app
  var PAGE = 90;       // photos per /api/photos request (~6 posts), infinite scroll loads more

  // Persisted state (mirrors how the app persists its own state).
  var K_LIKES = 'rdl_g_likes', K_SAVES = 'rdl_g_saves', K_COMMENTS = 'rdl_g_comments';
  function readStore(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
  function store(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage is optional */ } }
  var likes = readStore(K_LIKES, {});
  var saves = readStore(K_SAVES, {});
  var comments = readStore(K_COMMENTS, {});

  // Loaded data + view state.
  var photos = [];          // every photo loaded so far, newest first
  var photoEvents = [];     // server-side: every event with photos in this filter + counts
  var eventsById = {};      // event id -> event (for venue), from /api/events
  var storyPhotos = [];     // the newest photos, used for stories
  var category = '';
  var eventTag = '';       // mobile event chip: 'e<id>' — filters the grid to one event
  var view = 'feed';        // feed | explore | reels
  var query = '';
  var request = 0;
  var hasMore = false;
  var loading = false;
  var loaded = false;
  var totals = null;        // site-wide counts from the API (not just what is loaded)
  var member = null;        // the signed-in member, when there is one (rail shows them)

  // DOM refs.
  var feedEl = document.getElementById('feed');
  var gridEl = document.getElementById('grid');
  var reelsEl = document.getElementById('reels');
  var statusEl = document.getElementById('status');
  var moreBtn = document.getElementById('more');
  var storiesEl = document.getElementById('stories');
  var highlightsEl = document.getElementById('highlights');
  var filtersEl = document.getElementById('filters');
  var eventTagsEl = document.getElementById('eventTags');
  var navEl = document.getElementById('nav');
  var searchEl = document.getElementById('search');
  var bannerPhoto = document.getElementById('bannerPhoto');
  var bannerDots = document.getElementById('bannerDots');
  var statPosts = document.getElementById('statPosts');
  var statPhotos = document.getElementById('statPhotos');
  var statEvents = document.getElementById('statEvents');
  var feedTitle = document.getElementById('feedTitle');
  var accName = document.getElementById('accName');
  var accHandle = document.getElementById('accHandle');
  var sdropEl = document.getElementById('sdrop');
  var membersEl = document.getElementById('members');
  var membersSub = document.getElementById('membersSub');
  var gridSub = document.getElementById('gridSub');

  // ---------- small helpers ----------
  function zf(iso, opts) {
    try { return new Intl.DateTimeFormat('en-GB', Object.assign({ timeZone: TZ }, opts)).format(new Date(iso)); }
    catch (e) { return ''; }
  }
  function dateLong(iso) { return zf(iso, { day: 'numeric', month: 'long', year: 'numeric' }); }
  function dateShort(iso) { return zf(iso, { day: 'numeric', month: 'short' }); }
  function setStatus(msg) { statusEl.textContent = msg || ''; }

  // On phones the gallery is a plain Instagram-explore grid: photos only, with
  // the social chrome (rail, top bar, stories, banner) hidden by gallery.css.
  function isCompact() { return !!(window.matchMedia && window.matchMedia('(max-width:880px)').matches); }

  // The account handle is derived from the live Instagram link in the site
  // settings (falling back to a slug of the account name) — never hard-coded.
  function slug(v) { return String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
  function setHandle(name, url) {
    if (!accHandle) return;
    accHandle.textContent = '@' + (name || slug(OFFICIAL));
    if (url) {
      accHandle.href = url;
      if (/^https?:/i.test(url)) { accHandle.target = '_blank'; accHandle.rel = 'noopener'; }
      else { accHandle.removeAttribute('target'); accHandle.removeAttribute('rel'); }
    } else {
      accHandle.removeAttribute('href');
    }
  }

  // The member's own initials and handle, for the rail when someone is signed
  // in (the same rules the account page uses, so the two agree).
  function initialsOf(name) { return (name || 'You').split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0); }).join('').toUpperCase(); }
  function handleOf(a) {
    if (a.handle) return a.handle;
    var base = String(a.email || a.name || 'you').split('@')[0].replace(/[^a-zA-Z0-9._]/g, '').toLowerCase();
    return base.slice(0, 30) || 'you';
  }
  // Signed in: the rail becomes the member's own profile (photo or initials,
  // name, handle, bio) with their own - currently empty - counts. Signed out,
  // it stays the brand: nothing below runs.
  function applyMember(a) {
    member = a || null;
    if (!a) return;
    var av = document.getElementById('accAvatar');
    if (av) {
      av.setAttribute('href', '/account');
      av.removeAttribute('target');
      av.removeAttribute('rel');
      av.textContent = '';
      if (a.photo) av.appendChild(el('img', { src: a.photo, alt: '' }));
      else av.appendChild(el('span', { class: 'ig-avini', text: initialsOf(a.name || a.email) }));
    }
    if (accName) accName.textContent = a.name || a.email || 'Your profile';
    setHandle(handleOf(a), '/account');
    var bioName = document.getElementById('accBioName');
    var bioRole = document.getElementById('accBioRole');
    if (bioName) bioName.textContent = a.name || a.email || 'Your profile';
    if (bioRole) bioRole.textContent = [a.category, a.bio].filter(Boolean).join(' · ') || 'RnB Dancehall Lovers member';
    var labels = document.querySelectorAll('.ig-stats .ig-stat span');
    if (labels.length === 3) { labels[0].textContent = 'Posts'; labels[1].textContent = 'Followers'; labels[2].textContent = 'Following'; }
    // The member's rail has no site highlights — repaint the row now that we
    // know who is signed in (the photos may already be rendered).
    if (!isCompact()) renderHighlights();
    updateStat();
  }

  // Fixed line-icon markup (never from user input), so innerHTML is safe here.
  var SVGS = {
    feed: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
    explore: '<circle cx="12" cy="12" r="9"/><path d="m15.4 8.6-1.7 5.1-5.1 1.7 1.7-5.1z"/>',
    reels: '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="M3 8h18M8 3l3 5M15 3l3 5M11 12.4l4 2.6-4 2.6z"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3H10l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z"/>',
    logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l-5-5 5-5M5 12h11"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.3-3.3"/>',
    bell: '<path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/>',
    chat: '<path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5z"/>',
    heart: '<path d="M12 21s-7-4.6-9.3-9A5.2 5.2 0 0 1 12 6a5.2 5.2 0 0 1 9.3 6c-2.3 4.4-9.3 9-9.3 9z"/>',
    share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8 15.8 6.2M8.2 13.2l7.6 4.6"/>',
    bookmark: '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"/>',
    more: '<circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    left: '<path d="M15 5l-7 7 7 7"/>',
    right: '<path d="M9 5l7 7-7 7"/>',
    send: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>'
  };
  function icon(name, cls, size) {
    var s = document.createElement('span');
    s.className = 'ig-i' + (cls ? ' ' + cls : '');
    if (size) { s.style.width = size + 'px'; s.style.height = size + 'px'; }
    s.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + SVGS[name] + '</svg>';
    return s;
  }

  // ---------- grouping photos into posts ----------
  // Photos arrive newest first, grouped by their event. A post holds up to 15
  // of an event's photos; big nights become several posts (a carousel each).
  function groupPosts() {
    var order = [], groups = {};
    photos.forEach(function (p) {
      var key = p.event_id != null ? 'e' + p.event_id : 'g';
      var g = groups[key];
      if (!g) { g = groups[key] = { eventId: p.event_id != null ? p.event_id : null, title: p.event_title || '', date: p.taken_at, list: [] }; order.push(g); }
      g.list.push(p);
    });
    var posts = [];
    order.forEach(function (g) {
      var parts = Math.max(1, Math.ceil(g.list.length / PER_POST));
      for (var n = 0; n < parts; n++) {
        var slice = g.list.slice(n * PER_POST, n * PER_POST + PER_POST);
        if (slice.length) posts.push(makePost(g, slice, n, parts));
      }
    });
    return posts;
  }
  function makePost(g, slice, n, parts) {
    var ev = g.eventId != null ? eventsById[String(g.eventId)] : null;
    var title = (ev && ev.title) || g.title || 'Photos';
    var venue = (ev && ev.venue) || '';
    var date = (ev && ev.starts_at) || g.date;
    var cap = title + (parts > 1 ? ' (' + (n + 1) + ' of ' + parts + ')' : '');
    var meta = [venue, date ? dateLong(date) : ''].filter(Boolean).join(' · ');
    return {
      id: 'p' + (g.eventId != null ? g.eventId : 'g') + (n ? '-' + n : ''),
      eventId: g.eventId, title: title, venue: venue, date: date, meta: meta,
      caption: cap, photos: slice,
      search: (title + ' ' + venue + ' ' + (g.title || '')).toLowerCase()
    };
  }
  function visiblePosts() {
    var posts = groupPosts();
    // An event tag narrows the feed to that night's posts too (posts with no
    // event drop out while a tag is picked).
    if (eventTag) posts = posts.filter(function (p) { return 'e' + p.eventId === eventTag; });
    if (!query) return posts;
    return posts.filter(function (p) { return p.search.indexOf(query) >= 0; });
  }
  // The account's own profile is searchable too: a query that matches the site
  // name (or its slug, so "rnb" and "dancehall" both work) shows it in the feed.
  function profileMatches(q) {
    return !!q && (OFFICIAL.toLowerCase().indexOf(q) >= 0 || slug(OFFICIAL).indexOf(q) >= 0);
  }
  function profileResult() {
    return el('button', { type: 'button', class: 'ig-profile-result', onclick: function () { searchEl.value = ''; query = ''; renderView(); } }, [
      el('span', { class: 'ig-avatar' }, [el('img', { src: LOGO, alt: '' })]),
      el('div', { class: 'ig-pr-body' }, [
        el('b', { text: OFFICIAL }),
        el('span', { text: '@' + slug(OFFICIAL) + ' · Official profile' })
      ]),
      el('span', { class: 'ig-pr-go', text: 'View' })
    ]);
  }
  // The event chips: one per event that has photos, so a guest can tap the
  // night they were at and see only its pictures. The list comes from the
  // server (photoEvents — every event under the current filter, with totals),
  // falling back to counting the loaded photos; photos with no event are
  // never tagged.
  function eventKey(ph) { return ph.event_id != null ? 'e' + ph.event_id : ''; }
  function eventLabel(ph) {
    var ev = ph.event_id != null ? eventsById[String(ph.event_id)] : null;
    return (ev && ev.title) || ph.event_title || 'Event';
  }
  function eventMatch(ph) { return !eventTag || eventKey(ph) === eventTag; }
  function renderEventTags() {
    if (!eventTagsEl) return;
    eventTagsEl.textContent = '';
    // Prefer the server's per-event totals (every event with photos, not just
    // the ones whose pictures have been loaded so far); fall back to counting
    // the loaded photos when an older API answer has no list.
    var tags = photoEvents.map(function (e) {
      return { key: 'e' + e.id, label: e.title || 'Event', count: e.n };
    });
    if (!tags.length) {
      var seen = {}, order = [];
      photos.forEach(function (ph) {
        var k = eventKey(ph);
        if (!k) return;
        var t = seen[k];
        if (!t) { t = seen[k] = { key: k, label: eventLabel(ph), count: 0 }; order.push(k); }
        t.count++;
      });
      tags = order.map(function (k) { return seen[k]; });
    }
    if (!tags.length) return; // :empty keeps the row hidden
    tags.forEach(function (t) {
      eventTagsEl.appendChild(el('button', {
        type: 'button', class: 'ig-evtag', 'data-ev': t.key,
        'aria-pressed': t.key === eventTag ? 'true' : 'false',
        text: t.label + ' · ' + t.count,
        onclick: function () {
          eventTag = eventTag === t.key ? '' : t.key;
          Array.prototype.forEach.call(eventTagsEl.querySelectorAll('[data-ev]'), function (b) {
            b.setAttribute('aria-pressed', b.getAttribute('data-ev') === eventTag ? 'true' : 'false');
          });
          renderView();
        }
      }));
    });
  }
  function photoMatches(ph) {
    if (!query) return eventMatch(ph);
    if (!eventMatch(ph)) return false;
    var ev = ph.event_id != null ? eventsById[String(ph.event_id)] : null;
    return ((ph.event_title || '') + ' ' + ((ev && ev.venue) || '')).toLowerCase().indexOf(query) >= 0;
  }
  // The search dropdown matches on the query alone (an event tag picked in the
  // feed does not hide results from the search bar).
  function queryMatch(ph) {
    if (!query) return false;
    var ev = ph.event_id != null ? eventsById[String(ph.event_id)] : null;
    return ((ph.event_title || '') + ' ' + ((ev && ev.venue) || '')).toLowerCase().indexOf(query) >= 0;
  }

  // ---------- like / save / comment state ----------
  function cmtCount(id) { return (comments[id] || []).length; }
  function likesLine(id) {
    if (likes[id]) return 'Liked by you';
    return 'Be the first to like this';
  }
  function repaint(id) {
    document.querySelectorAll('[data-like="' + id + '"]').forEach(function (b) {
      var liked = !!likes[id];
      b.classList.toggle('is-liked', liked);
      b.setAttribute('aria-pressed', liked ? 'true' : 'false');
    });
    document.querySelectorAll('[data-save="' + id + '"]').forEach(function (b) {
      var saved = !!saves[id];
      b.classList.toggle('is-saved', saved);
      b.setAttribute('aria-pressed', saved ? 'true' : 'false');
      b.setAttribute('aria-label', saved ? 'Remove from saved' : 'Save');
    });
    document.querySelectorAll('[data-likes="' + id + '"]').forEach(function (n) { n.textContent = likesLine(id); });
    document.querySelectorAll('[data-cmts="' + id + '"]').forEach(function (n) { n.textContent = String(cmtCount(id)); });
  }
  function toggleLike(id) {
    if (likes[id]) delete likes[id]; else likes[id] = true;
    store(K_LIKES, likes);
    repaint(id);
  }
  function toggleSave(id) {
    if (saves[id]) { delete saves[id]; toast('Removed from saved'); }
    else { saves[id] = true; toast('Saved'); }
    store(K_SAVES, saves);
    repaint(id);
  }
  function sharePost(p) {
    var url = location.origin + '/gallery';
    var text = [p.title, p.meta].filter(Boolean).join(' · ') + ' · ' + OFFICIAL;
    if (navigator.share) {
      navigator.share({ title: OFFICIAL, text: text, url: url }).catch(function () { /* user cancelled */ });
      return;
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(url).then(function () { toast('Link copied'); }, function () { toast(url); });
      return;
    }
    toast(url);
  }

  // ---------- the shared full-screen viewer (from common.js) ----------
  // galleryItem() wires a tap to the lightbox; a detached item still works, so
  // we build one to open the viewer on the right photo without re-implementing it.
  function openViewer(list, i) { R.galleryItem(list, i).click(); }

  // ---------- post cards ----------
  function mediaBlock(p) {
    var list = p.photos;
    if (list.length === 1) {
      return el('button', { class: 'ig-media', type: 'button', 'aria-label': 'Open photo', onclick: function () { openViewer(list, 0); } }, [
        el('img', { class: 'ig-media-img', src: mediaUrl(list[0].id), alt: p.caption, loading: 'lazy' })
      ]);
    }
    var track = el('div', { class: 'ig-track' });
    list.forEach(function (ph, i) {
      track.appendChild(el('button', { class: 'ig-slide', type: 'button', 'aria-label': 'Open photo ' + (i + 1), onclick: function () { openViewer(list, i); } }, [
        el('img', { src: mediaUrl(ph.id), alt: p.caption, loading: i ? 'lazy' : 'eager' })
      ]));
    });
    var counter = el('span', { class: 'ig-counter', text: '1/' + list.length });
    track.addEventListener('scroll', function () {
      var w = track.clientWidth || 1;
      var idx = Math.min(list.length, Math.max(1, Math.round(track.scrollLeft / w) + 1));
      counter.textContent = idx + '/' + list.length;
    }, { passive: true });
    return el('div', { class: 'ig-media' }, [track, counter]);
  }
  function postCard(p, big) {
    return el('article', { class: 'ig-card' + (big ? ' big' : ''), 'data-pid': p.id }, [
      el('div', { class: 'ig-card-head' }, [
        el('span', { class: 'ig-avatar' }, [el('img', { src: LOGO, alt: '' })]),
        el('div', { class: 'ig-card-ident' }, [
          el('b', { class: 'ig-card-name', text: OFFICIAL }),
          p.meta ? el('span', { class: 'ig-card-meta', text: p.meta }) : null
        ]),
        el('button', { class: 'ig-more', type: 'button', 'aria-label': 'More options', onclick: function () { toast('Post options are coming soon'); } }, [icon('more')])
      ]),
      mediaBlock(p),
      el('div', { class: 'ig-actions' }, [
        el('div', {}, [
          el('button', { class: 'ig-act' + (likes[p.id] ? ' is-liked' : ''), type: 'button', 'aria-label': 'Like', 'aria-pressed': likes[p.id] ? 'true' : 'false', 'data-like': p.id, onclick: function () { toggleLike(p.id); } }, [icon('heart')]),
          el('button', { class: 'ig-act', type: 'button', 'aria-label': 'Comments', onclick: function () { openComments(p); } }, [icon('chat'), el('span', { class: 'ig-act-n', 'data-cmts': p.id, text: String(cmtCount(p.id)) })]),
          el('button', { class: 'ig-act', type: 'button', 'aria-label': 'Share', onclick: function () { sharePost(p); } }, [icon('share')])
        ]),
        el('button', { class: 'ig-act ig-act-save' + (saves[p.id] ? ' is-saved' : ''), type: 'button', 'aria-label': saves[p.id] ? 'Remove from saved' : 'Save', 'aria-pressed': saves[p.id] ? 'true' : 'false', 'data-save': p.id, onclick: function () { toggleSave(p.id); } }, [icon('bookmark')])
      ]),
      el('div', { class: 'ig-liked' }, [
        el('span', { class: 'ig-avatar' }, [el('img', { src: LOGO, alt: '' })]),
        el('span', { 'data-likes': p.id, text: likesLine(p.id) })
      ]),
      el('p', { class: 'ig-cap' }, [
        el('b', { text: OFFICIAL + ' ' }),
        el('span', { text: p.caption })
      ])
    ]);
  }

  // ---------- search dropdown ----------
  // While the search box has text, matches pop up in a panel directly under it
  // (the matching profile first, then photo tiles) instead of only filtering
  // the feed below. Clicking a tile opens the photo in the viewer.
  function renderSdrop() {
    if (!sdropEl) return;
    sdropEl.textContent = '';
    var list = query ? photos.filter(queryMatch).slice(0, 12) : [];
    var prof = profileMatches(query);
    if (!list.length && !prof) { sdropEl.hidden = true; return; }
    sdropEl.hidden = false;
    if (prof) sdropEl.appendChild(profileResult());
    if (list.length) {
      var grid = el('div', { class: 'ig-sdrop-grid' });
      list.forEach(function (ph, i) {
        var ev = ph.event_id != null ? eventsById[String(ph.event_id)] : null;
        var label = (ev && ev.title) || ph.event_title || OFFICIAL;
        grid.appendChild(el('button', {
          class: 'ig-sdrop-tile', type: 'button', 'aria-label': label,
          onclick: function () { sdropEl.hidden = true; openViewer(list, i); }
        }, [
          el('img', { src: mediaUrl(ph.id, true), alt: '', loading: 'lazy' }),
          el('span', { text: label })
        ]));
      });
      sdropEl.appendChild(grid);
    }
  }

  // ---------- explore members ----------
  // Real registered accounts (GET /api/members — every buyers row is a live
  // account, there is no pending state) shown as a stories-style row above the
  // explore images.
  var members = [];
  function renderMembers() {
    if (!membersEl) return;
    membersEl.textContent = '';
    members.forEach(function (m) {
      var inner = m.photo
        ? el('img', { src: m.photo, alt: '' })
        : el('span', { class: 'ig-avini', text: initialsOf(m.name) });
      var btn = el('button', { class: 'ig-story', type: 'button', 'aria-label': m.name }, [
        el('span', { class: 'ig-story-ring' }, [el('span', { class: 'ig-story-in' }, [inner])]),
        el('span', { class: 'ig-story-name', text: m.name })
      ]);
      btn.addEventListener('click', function () {
        // Your own circle goes to your account page; everyone else gets their
        // public Instagram-style profile at /u/<id>.
        if (member && ((m.id != null && m.id === member.id) || (m.handle && handleOf(member) === m.handle))) { location.href = '/account'; return; }
        location.href = '/u/' + m.id;
      });
      membersEl.appendChild(btn);
    });
  }

  // ---------- views ----------
  function renderFeed() {
    feedEl.textContent = '';
    var posts = visiblePosts();
    var prof = profileMatches(query);
    if (!posts.length && !prof) {
      if (loaded) setStatus(T('gallery_empty') || 'No photos here yet.');
      return;
    }
    setStatus('');
    // A matching search shows the account's own profile first, then its photos.
    if (prof) feedEl.appendChild(profileResult());
    // Three balanced columns of cards (a masonry feed), alternating a taller
    // "big" card for rhythm, like the reference layout.
    var cols = [[], [], []];
    posts.forEach(function (p, i) { cols[i % 3].push(postCard(p, i % 2 === 1)); });
    cols.forEach(function (list) {
      if (!list.length) return;
      var col = el('div', { class: 'ig-col' });
      list.forEach(function (c) { col.appendChild(c); });
      feedEl.appendChild(col);
    });
  }
  function renderExplore() {
    gridEl.textContent = '';
    var list = photos.filter(photoMatches);
    if (!list.length) { setStatus(loaded ? (T('gallery_empty') || 'No photos here yet.') : ''); return; }
    setStatus('');
    list.forEach(function (ph, i) {
      var kids = [el('img', { src: mediaUrl(ph.id, true), alt: '', loading: 'lazy' })];
      if (ph.event_title) kids.push(el('span', { class: 'ig-explore-meta', text: ph.event_title }));
      gridEl.appendChild(el('button', { class: 'ig-explore-item', type: 'button', 'aria-label': ph.event_title || 'Open photo', onclick: function () { openViewer(list, i); } }, kids));
    });
  }
  function renderReels() {
    reelsEl.textContent = '';
    var list = photos.filter(photoMatches).slice(0, 60);
    if (!list.length) { setStatus(loaded ? (T('gallery_empty') || 'No photos yet.') : ''); return; }
    setStatus('');
    list.forEach(function (ph) { reelsEl.appendChild(reelTile(ph)); });
  }
  function reelTile(ph) {
    var ev = ph.event_id != null ? eventsById[String(ph.event_id)] : null;
    var title = (ev && ev.title) || ph.event_title || 'Reel';
    var date = (ev && ev.starts_at) || ph.taken_at;
    var rid = 'r' + ph.id;
    var cap = [title, date ? dateShort(date) : ''].filter(Boolean).join(' · ');
    return el('div', { class: 'ig-reel', 'data-rid': rid }, [
      el('img', { class: 'ig-reel-img', src: mediaUrl(ph.id), alt: cap, loading: 'lazy' }),
      el('div', { class: 'ig-reel-shade' }),
      el('button', { class: 'ig-reel-tap', type: 'button', 'aria-label': 'Open photo', onclick: function () { openViewer([ph], 0); } }),
      el('div', { class: 'ig-reel-acts' }, [
        el('button', { class: 'ig-reel-act' + (likes[rid] ? ' is-liked' : ''), type: 'button', 'aria-label': 'Like', 'data-like': rid, onclick: function () { toggleLike(rid); } }, [icon('heart')]),
        el('button', { class: 'ig-reel-act', type: 'button', 'aria-label': 'Comments', onclick: function () { openComments({ id: rid, title: title, meta: cap }); } }, [icon('chat'), el('span', { class: 'ig-act-n', 'data-cmts': rid, text: String(cmtCount(rid)) })]),
        el('button', { class: 'ig-reel-act', type: 'button', 'aria-label': 'Share', onclick: function () { sharePost({ id: rid, title: title, meta: cap }); } }, [icon('share')]),
        el('button', { class: 'ig-reel-act' + (saves[rid] ? ' is-saved' : ''), type: 'button', 'aria-label': saves[rid] ? 'Remove from saved' : 'Save', 'data-save': rid, onclick: function () { toggleSave(rid); } }, [icon('bookmark')])
      ]),
      el('div', { class: 'ig-reel-cap' }, [el('b', { text: OFFICIAL + ' ' }), el('span', { text: cap })])
    ]);
  }
  function renderView() {
    var v = isCompact() ? 'explore' : view; // phones: always the image grid
    feedEl.hidden = v !== 'feed';
    gridEl.hidden = v !== 'explore';
    reelsEl.hidden = v !== 'reels';
    var showMembers = v === 'explore' && members.length;
    if (membersEl) membersEl.hidden = !showMembers;
    if (membersSub) membersSub.hidden = !showMembers;
    if (gridSub) gridSub.hidden = v !== 'explore';
    if (feedTitle) feedTitle.textContent = v === 'explore' ? 'Explore' : (v === 'reels' ? 'Reels' : 'Vibes');
    if (v === 'feed') renderFeed();
    else if (v === 'explore') renderExplore();
    else renderReels();
    renderSdrop();
  }
  function renderAll() {
    storyPhotos = photos.slice(0, 12);
    if (!isCompact()) { renderStories(); renderHighlights(); updateBanner(); }
    renderEventTags();
    renderView();
    updateStat();
  }
  function updateStat() {
    // Signed in, the numbers are the member's own - currently empty.
    if (member) {
      statPosts.textContent = '0';
      statPhotos.textContent = '0';
      statEvents.textContent = '0';
      return;
    }
    // The numbers are the whole site's totals (from the API), not just the
    // photos loaded so far. The fallback keeps the rail sensible offline.
    if (totals) {
      statPosts.textContent = String(totals.posts);
      statPhotos.textContent = String(totals.photos);
      statEvents.textContent = String(totals.events);
      return;
    }
    statPosts.textContent = String(groupPosts().length);
    statPhotos.textContent = String(photos.length);
    var evs = {};
    photos.forEach(function (p) { if (p.event_id != null) evs['e' + p.event_id] = 1; });
    statEvents.textContent = String(Object.keys(evs).length);
  }
  // The banner is a slideshow of real gallery photos: it cycles through a few
  // of them and the dots below mark (and pick) the active slide.
  var bannerSlides = [], bannerIndex = 0, bannerTimer = null;
  function updateBanner() {
    if (!bannerPhoto) return;
    bannerSlides = photos.slice(0, 4);
    if (!bannerSlides.length) {
      stopBanner();
      bannerPhoto.hidden = true;
      bannerPhoto.removeAttribute('src');
      if (bannerDots) bannerDots.textContent = '';
      return;
    }
    bannerPhoto.hidden = false;
    // Tapping the photo opens the highlighted one in the full-screen viewer.
    bannerPhoto.style.cursor = 'pointer';
    bannerPhoto.onclick = function () { openViewer(bannerSlides, bannerIndex); };
    if (bannerDots) {
      bannerDots.textContent = '';
      bannerSlides.forEach(function (ph, k) {
        bannerDots.appendChild(el('button', {
          class: 'ig-dot', type: 'button', 'aria-label': 'Show featured photo ' + (k + 1),
          onclick: function () { setBanner(k); startBanner(); }
        }));
      });
    }
    setBanner(0);
    startBanner();
  }
  function setBanner(i) {
    if (!bannerSlides.length) return;
    bannerIndex = ((i % bannerSlides.length) + bannerSlides.length) % bannerSlides.length;
    var ph = bannerSlides[bannerIndex];
    bannerPhoto.style.opacity = '0';
    bannerPhoto.onload = function () { bannerPhoto.style.opacity = '1'; };
    bannerPhoto.onerror = function () { bannerPhoto.style.opacity = '1'; };
    bannerPhoto.src = mediaUrl(ph.id);
    bannerPhoto.alt = ph.event_title || OFFICIAL;
    if (bannerDots) {
      Array.prototype.forEach.call(bannerDots.children, function (d, k) {
        d.className = k === bannerIndex ? 'ig-dot on' : 'ig-dot';
        if (k === bannerIndex) d.setAttribute('aria-current', 'true'); else d.removeAttribute('aria-current');
      });
    }
  }
  function startBanner() {
    stopBanner();
    if (bannerSlides.length < 2) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    bannerTimer = setInterval(function () { setBanner(bannerIndex + 1); }, 5000);
  }
  function stopBanner() { if (bannerTimer) { clearInterval(bannerTimer); bannerTimer = null; } }

  // ---------- stories + highlights ----------
  function renderStories() {
    storiesEl.textContent = '';
    storyPhotos.slice(0, 10).forEach(function (ph) { storiesEl.appendChild(storyItem(ph)); });
  }
  function storyItem(ph) {
    var ring = el('span', { class: 'ig-story-ring' }, [
      el('span', { class: 'ig-story-in' }, [el('img', { src: mediaUrl(ph.id, true), alt: '' })])
    ]);
    var btn = el('button', { class: 'ig-story', type: 'button', 'aria-label': ph.event_title || OFFICIAL }, [
      ring,
      el('span', { class: 'ig-story-name', text: ph.event_title || OFFICIAL })
    ]);
    btn.addEventListener('click', function () { openStory(storyPhotos.indexOf(ph)); });
    return btn;
  }
  function renderHighlights() {
    highlightsEl.textContent = '';
    // Signed in, the rail is the member's own profile: the site's highlights
    // are not theirs, so the row stays empty apart from the "New" tile (the
    // same one the account page shows), which opens their profile.
    if (member) {
      highlightsEl.appendChild(el('button', {
        type: 'button', class: 'ig-hl', 'aria-label': 'Add a highlight',
        onclick: function () { location.href = '/account'; }
      }, [
        el('span', { class: 'ig-hl-new' }, [icon('plus', 'ig-i')]),
        el('span', { class: 'ig-hl-name', text: 'New' })
      ]));
      return;
    }
    if (!photos.length) return;
    var n = photos.length;
    var picks = [];
    [0, Math.floor(n / 4), Math.floor(n / 2), Math.floor(n * 3 / 4), n - 1].forEach(function (i) {
      if (i >= 0 && i < n && picks.indexOf(photos[i]) < 0) picks.push(photos[i]);
    });
    picks.forEach(function (ph) {
      var ev = ph.event_id != null ? eventsById[String(ph.event_id)] : null;
      var label = (ev && ev.title) || ph.event_title || 'Highlights';
      var btn = el('button', { class: 'ig-hl', type: 'button', 'aria-label': label }, [
        el('span', { class: 'ig-hl-img' }, [el('img', { src: mediaUrl(ph.id, true), alt: '' })]),
        el('span', { class: 'ig-hl-name', text: label })
      ]);
      btn.addEventListener('click', function () { openViewer(photos, photos.indexOf(ph)); });
      highlightsEl.appendChild(btn);
    });
  }

  // ---------- story viewer ----------
  var sv, svImg, svBars, svCap, svTimer, svIndex = 0;
  function ensureStory() {
    if (sv) return;
    svImg = el('img', { class: 'igs-img', alt: '' });
    svBars = el('div', { class: 'igs-bars' });
    svCap = el('div', { class: 'igs-cap' });
    sv = el('div', { class: 'ig-storyview' }, [
      el('div', { class: 'igs-stage' }, [
        svBars, svImg, svCap,
        el('button', { class: 'igs-close', type: 'button', 'aria-label': 'Close', onclick: closeStory }, [icon('close')]),
        el('button', { class: 'igs-nav igs-prev', type: 'button', 'aria-label': 'Previous story', onclick: function () { showStory(svIndex - 1); } }, [icon('left')]),
        el('button', { class: 'igs-nav igs-next', type: 'button', 'aria-label': 'Next story', onclick: function () { showStory(svIndex + 1); } }, [icon('right')])
      ])
    ]);
    sv.addEventListener('click', function (e) { if (e.target === sv) closeStory(); });
    document.addEventListener('keydown', function (e) {
      if (!sv.classList.contains('open')) return;
      if (e.key === 'Escape') closeStory();
      if (e.key === 'ArrowLeft') showStory(svIndex - 1);
      if (e.key === 'ArrowRight') showStory(svIndex + 1);
    });
    document.body.appendChild(sv);
  }
  function showStory(i) {
    ensureStory();
    if (!storyPhotos.length) return;
    svIndex = ((i % storyPhotos.length) + storyPhotos.length) % storyPhotos.length;
    var ph = storyPhotos[svIndex];
    svImg.src = mediaUrl(ph.id);
    var ev = ph.event_id != null ? eventsById[String(ph.event_id)] : null;
    svCap.textContent = (ev && ev.title) || ph.event_title || OFFICIAL;
    svBars.textContent = '';
    for (var k = 0; k < storyPhotos.length; k++) {
      svBars.appendChild(el('span', { class: 'igs-bar' + (k < svIndex ? ' is-done' : '') }, [el('span', { class: 'igs-bar-fill' })]));
    }
    var active = svBars.children[svIndex];
    if (active) {
      var fill = active.firstChild;
      fill.style.transition = 'none';
      fill.style.width = '0';
      void fill.offsetWidth; // restart the progress animation
      fill.style.transition = 'width 5s linear';
      fill.style.width = '100%';
    }
    sv.classList.add('open');
    document.body.style.overflow = 'hidden';
    clearTimeout(svTimer);
    svTimer = setTimeout(function () { showStory(svIndex + 1); }, 5000);
  }
  function openStory(i) {
    if (!storyPhotos.length) { toast('No stories yet'); return; }
    showStory(i);
  }
  function closeStory() {
    if (sv) sv.classList.remove('open');
    clearTimeout(svTimer);
    document.body.style.overflow = '';
  }

  // ---------- comments sheet ----------
  var sheet, sheetList, sheetInput, sheetId = null;
  function ensureSheet() {
    if (sheet) return;
    sheetList = el('div', { class: 'ig-sheet-list' });
    sheetInput = el('input', { class: 'ig-sheet-input', type: 'text', maxlength: '280', placeholder: 'Add a comment', 'aria-label': 'Add a comment' });
    sheetInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') submitComment(); });
    sheet = el('div', { class: 'ig-sheet-overlay' }, [
      el('div', { class: 'ig-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Comments' }, [
        el('div', { class: 'ig-sheet-head' }, [
          el('h2', { class: 'ig-sheet-title', text: 'Comments' }),
          el('button', { class: 'ig-sheet-x', type: 'button', 'aria-label': 'Close', onclick: closeSheet }, [icon('close')])
        ]),
        sheetList,
        el('div', { class: 'ig-sheet-form' }, [
          sheetInput,
          el('button', { class: 'ig-sheet-send', type: 'button', 'aria-label': 'Send comment', onclick: submitComment }, [icon('send')])
        ])
      ])
    ]);
    sheet.addEventListener('click', function (e) { if (e.target === sheet) closeSheet(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && sheet.classList.contains('open')) closeSheet(); });
    document.body.appendChild(sheet);
  }
  function renderSheetList() {
    var list = comments[sheetId] || [];
    sheetList.textContent = '';
    if (!list.length) { sheetList.appendChild(el('p', { class: 'ig-sheet-empty', text: 'No comments yet. Be the first.' })); return; }
    list.forEach(function (c) {
      sheetList.appendChild(el('div', { class: 'ig-cmt' }, [
        el('span', { class: 'ig-avatar ig-avatar-sm' }, [el('img', { src: LOGO, alt: '' })]),
        el('div', { class: 'ig-cmt-body' }, [el('b', { text: c[0] }), el('span', { text: c[1] })])
      ]));
    });
    sheetList.scrollTop = sheetList.scrollHeight;
  }
  function openComments(p) {
    ensureSheet();
    sheetId = p.id;
    renderSheetList();
    sheet.classList.add('open');
    setTimeout(function () { sheetInput.focus(); }, 30);
  }
  function submitComment() {
    var v = sheetInput.value.trim();
    if (!v || !sheetId) return;
    (comments[sheetId] = comments[sheetId] || []).push(['You', v]);
    store(K_COMMENTS, comments);
    sheetInput.value = '';
    renderSheetList();
    repaint(sheetId);
  }
  function closeSheet() { if (sheet) sheet.classList.remove('open'); }

  // ---------- toast ----------
  var toastEl;
  function toast(msg) {
    if (!toastEl) { toastEl = el('div', { class: 'ig-toast', role: 'status', 'aria-live': 'polite' }); document.body.appendChild(toastEl); }
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { toastEl.classList.remove('show'); }, 2400);
  }

  // ---------- data loading ----------
  function load(reset) {
    var mine = ++request;
    if (reset) photos = [];
    if (reset) setStatus('Loading photos…');
    moreBtn.hidden = true;
    var url = '/api/photos?limit=' + PAGE + '&offset=' + photos.length + (category ? '&category=' + encodeURIComponent(category) : '');
    return api(url).then(function (data) {
      if (mine !== request) return; // a newer filter was picked meanwhile
      var got = (data && data.photos) || [];
      got.forEach(function (p) { photos.push(p); });
      if (data && data.totals) totals = data.totals;
      if (data && data.events) photoEvents = data.events;
      hasMore = !!(data && data.more);
      loaded = true;
      renderAll();
      if (!photos.length) setStatus(T('gallery_empty') || 'No photos here yet.');
      moreBtn.hidden = !hasMore;
    }).catch(function () {
      if (mine !== request) return;
      setStatus('Could not load photos. Please refresh the page.');
      moreBtn.hidden = true;
    });
  }

  // ---------- controls ----------
  function selectCategory(cat) {
    category = ['experience', 'event', 'gallery'].indexOf(cat) >= 0 ? cat : '';
    eventTag = ''; // a new category starts unfiltered by event
    Array.prototype.forEach.call(filtersEl.querySelectorAll('[data-cat]'), function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-cat') === category ? 'true' : 'false');
    });
    var url = new URL(location.href);
    if (category) url.searchParams.set('category', category); else url.searchParams.delete('category');
    history.replaceState(null, '', url);
    load(true);
  }
  // The rail menu (Feed / Explore / Reels) are real pages now, so the view
  // follows the address: /explore and /reels show their own view, everything
  // else shows the feed.
  function viewFromPath() {
    var p = location.pathname.replace(/\/+$/, '') || '/';
    if (p === '/explore') return 'explore';
    if (p === '/reels') return 'reels';
    return 'feed';
  }

  function buildNav() {
    var here = location.pathname.replace(/\/+$/, '') || '/';
    var items = [
      { icon: 'feed', label: 'Vibes', href: '/gallery' },
      { icon: 'explore', label: 'Explore', href: '/explore' },
      { icon: 'reels', label: 'Reels', href: '/reels' },
      { icon: 'settings', label: 'Settings', href: '/settings' },
      { icon: 'logout', label: 'Logout', href: '/account' }
    ];
    navEl.textContent = '';
    items.forEach(function (it) {
      var active = it.href === here;
      var node = el('a', { class: 'ig-nav-item' + (active ? ' is-active' : ''), href: it.href }, [
        icon(it.icon),
        el('span', { text: it.label })
      ]);
      if (active) node.setAttribute('aria-current', 'page');
      navEl.appendChild(node);
    });
  }

  function init() {
    view = viewFromPath();
    buildNav();
    var searchIcon = document.getElementById('searchIcon');
    if (searchIcon) searchIcon.appendChild(icon('search'));
    var createIcon = document.getElementById('createIcon');
    if (createIcon) createIcon.appendChild(icon('plus'));
    document.getElementById('bell').appendChild(icon('bell'));

    // Signed in, the rail shows the member (see applyMember); otherwise the
    // brand's name, handle and Instagram link come from the live site
    // settings, so nothing on the rail is hard-coded.
    var siteName = T('site_name');
    if (siteName && accName) accName.textContent = siteName;
    setHandle(slug(OFFICIAL), '');
    api('/api/buyer').then(function (d) {
      var a = d && d.account;
      if (a) applyMember(a);
    }).catch(function () { /* signed out: the rail stays the brand */ });
    api('/api/settings').then(function (s) {
      if (member) return; // the member's own profile wins
      var url = (s && s.instagram_url) || '';
      if (!/^https?:\/\//.test(url)) return;
      var m = url.replace(/\/+$/, '').match(/([^\/?#]+)$/);
      setHandle(m ? m[1] : slug(OFFICIAL), url);
    }).catch(function () { /* the handle is optional */ });

    // Explore's member row: real accounts only (see /api/members).
    api('/api/members').then(function (d) {
      members = (d && d.members) || [];
      renderMembers();
      renderView();
    }).catch(function () { /* the row just stays hidden */ });

    // The search dropdown closes on an outside click or Escape.
    document.addEventListener('click', function (e) {
      if (sdropEl && !sdropEl.hidden && !(e.target.closest && e.target.closest('.ig-searchwrap'))) sdropEl.hidden = true;
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && sdropEl) sdropEl.hidden = true;
    });

    document.getElementById('bell').addEventListener('click', function () { toast('You are all caught up'); });
    document.getElementById('create').addEventListener('click', function () { toast('Posting from the website is coming soon'); });
    moreBtn.addEventListener('click', function () { load(false); });
    // Infinite scroll: when the load-more row scrolls into view, fetch the
    // next page automatically (the button stays as a fallback).
    if ('IntersectionObserver' in window && moreBtn.parentElement) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting && hasMore && !moreBtn.hidden && !loading) { loading = true; load(false).then(function () { loading = false; }); }
        });
      }, { rootMargin: '600px 0px' });
      io.observe(moreBtn.parentElement);
    }
    searchEl.addEventListener('input', function () { query = searchEl.value.trim().toLowerCase(); renderView(); });
    // Re-render when the viewport crosses the mobile breakpoint (resize/rotate).
    var resizeT;
    window.addEventListener('resize', function () { clearTimeout(resizeT); resizeT = setTimeout(renderAll, 150); });
    Array.prototype.forEach.call(filtersEl.querySelectorAll('[data-cat]'), function (b) {
      b.addEventListener('click', function () { selectCategory(b.getAttribute('data-cat')); });
    });

    // Venues for events (used in each post's meta line). Photos alone give the
    // event title and date; /api/events adds the venue.
    api('/api/events').then(function (d) {
      ((d && d.upcoming) || []).forEach(function (e) { eventsById[String(e.id)] = e; });
      if (photos.length) renderAll();
    }).catch(function () { /* venues are optional */ });

    selectCategory(new URLSearchParams(location.search).get('category') || '');
  }
  init();
})();
