/* Gallery page: photos grouped by month and day, laid out as a photo wall
   (masonry columns) with the day's date pinned while you scroll its photos.
   Tapping a photo opens the full-screen viewer from common.js — reused as it
   is — with pinch-zoom on touch and a link across to the event it came from. */
(function () {
  'use strict';
  var R = window.RNB;
  var grid = document.getElementById('grid');
  var status = document.getElementById('status');
  var more = document.getElementById('more');
  var buttons = document.querySelectorAll('[data-cat]');
  var PAGE = 60, items = [], category = '', request = 0;
  var el = R.el, TZ = 'Africa/Harare';
  var lastMonth = '', days = {};

  // Photos are grouped like a phone's gallery: a heading per month, then
  // one block per day (the event's date), newest first.
  function zw(iso, opts) { return new Intl.DateTimeFormat('en-GB', Object.assign({ timeZone: TZ }, opts)).format(new Date(iso)); }
  function dayKey(iso) { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(iso)); }
  function monthLabel(key) {
    var now = dayKey(new Date().toISOString()).slice(0, 7);
    var d = new Date(now + '-15T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1);
    var prev = d.toISOString().slice(0, 7);
    if (key === now) return R.t('gallery_this_month') || 'This month';
    if (key === prev) return R.t('gallery_last_month') || 'Last month';
    return zw(key + '-15T12:00:00Z', { month: 'long', year: 'numeric' });
  }
  function dayLabel(iso) {
    var sameYear = dayKey(iso).slice(0, 4) === dayKey(new Date().toISOString()).slice(0, 4);
    return zw(iso, sameYear ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }
  function addPhoto(i) {
    var p = items[i];
    var key = dayKey(p.taken_at);
    var month = key.slice(0, 7);
    if (month !== lastMonth) {
      grid.appendChild(el('h2', { class: 'gallery-month', text: monthLabel(month) }));
      lastMonth = month;
    }
    var day = days[key];
    if (!day) {
      day = days[key] = { count: 0, titles: [], title: el('span', { class: 'day-events' }), num: el('span', { class: 'day-count' }), grid: el('div', { class: 'gallery-grid' }) };
      grid.appendChild(el('section', { class: 'gallery-day' }, [
        el('div', { class: 'gallery-day-head' }, [el('h3', null, [el('span', { text: dayLabel(p.taken_at) }), day.title]), day.num]),
        day.grid
      ]));
    }
    if (p.event_title && day.titles.indexOf(p.event_title) < 0) {
      day.titles.push(p.event_title);
      day.title.textContent = day.titles.join(' · ');
    }
    day.count += 1;
    day.num.textContent = day.count + (day.count === 1 ? ' photo' : ' photos');
    day.grid.appendChild(R.galleryItem(items, i));
  }

  function load(reset) {
    var mine = ++request;
    if (reset) { items = []; grid.textContent = ''; lastMonth = ''; days = {}; status.hidden = false; status.textContent = 'Loading photos…'; }
    more.hidden = true;
    var url = '/api/photos?limit=' + PAGE + '&offset=' + items.length + (category ? '&category=' + category : '');
    R.api(url).then(function (data) {
      if (mine !== request) return; // a newer filter was picked meanwhile
      var start = items.length;
      // Grow the same array the open photos share, so the viewer can page
      // through everything loaded so far, not just the first batch.
      data.photos.forEach(function (p) { items.push(p); });
      for (var i = start; i < items.length; i++) addPhoto(i);
      status.hidden = items.length > 0;
      status.textContent = R.t('gallery_empty') || 'No photos here yet.';
      more.hidden = !data.more;
    }).catch(function () {
      status.hidden = false;
      status.textContent = 'Could not load photos. Please refresh the page.';
    });
  }

  // ---------- full-screen viewer ----------
  // common.js already gives us a swipeable viewer with download and share; we
  // add two things it doesn't have: pinch-to-zoom on touch, and a link across
  // to the event a photo came from.
  function viewer() { return document.querySelector('.lightbox'); }
  function photoAt(src) {
    var m = /\/media\/(\d+)/.exec(src || '');
    if (!m) return null;
    for (var i = 0; i < items.length; i++) if (String(items[i].id) === m[1]) return items[i];
    return null;
  }
  function syncEventLink() {
    var lb = viewer();
    if (!lb) return;
    var link = lb.querySelector('.lb-xlink');
    if (!link) return;
    var img = lb.querySelector('img');
    var p = img ? photoAt(img.getAttribute('src')) : null;
    if (p && p.event_id && p.event_title) {
      link.href = '/events/' + p.event_id;
      link.textContent = '';
      link.appendChild(el('span', { text: 'View ' + p.event_title }));
      link.hidden = false;
    } else {
      link.hidden = true;
    }
  }
  function enhanceViewer() {
    var lb = viewer();
    if (!lb || lb.dataset.rnbEnhanced) return; // build our extras once
    lb.dataset.rnbEnhanced = '1';
    var img = lb.querySelector('img');
    var actions = lb.querySelector('.lb-actions');
    if (actions) actions.appendChild(el('a', { class: 'lb-act lb-xlink', hidden: true }));
    if (img) {
      var scale = 1, startDist = 0, startScale = 1;
      function gap(t) {
        var dx = t[0].clientX - t[1].clientX, dy = t[0].clientY - t[1].clientY;
        return Math.sqrt(dx * dx + dy * dy);
      }
      img.style.transformOrigin = 'center center';
      img.addEventListener('touchstart', function (e) {
        if (e.touches.length === 2) { startDist = gap(e.touches); startScale = scale; }
      }, { passive: true });
      img.addEventListener('touchmove', function (e) {
        if (e.touches.length !== 2 || !startDist) return;
        e.preventDefault(); // stop the page zooming instead of the photo
        scale = Math.min(4, Math.max(1, startScale * gap(e.touches) / startDist));
        img.style.transform = scale > 1.01 ? 'scale(' + scale.toFixed(3) + ')' : '';
      }, { passive: false });
      img.addEventListener('touchend', function (e) {
        if (e.touches.length >= 2) return;
        startDist = 0;
        if (scale <= 1.01) { scale = 1; img.style.transform = ''; }
      }, { passive: true });
      // Un-zoom and refresh the event link whenever a different photo shows.
      var obs = new MutationObserver(function () {
        scale = 1; startDist = 0; img.style.transform = '';
        syncEventLink();
      });
      obs.observe(img, { attributes: true, attributeFilter: ['src'] });
    }
    syncEventLink();
  }
  // The tap opens the lightbox (via common.js) a moment before this runs, so
  // the viewer already exists and we can add to it straight away.
  grid.addEventListener('click', function () { enhanceViewer(); syncEventLink(); });

  function select(cat) {
    category = ['experience', 'event', 'gallery'].indexOf(cat) >= 0 ? cat : '';
    buttons.forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.cat === category ? 'true' : 'false'); });
    var url = new URL(location.href);
    if (category) url.searchParams.set('category', category); else url.searchParams.delete('category');
    history.replaceState(null, '', url);
    load(true);
  }

  buttons.forEach(function (b) { b.addEventListener('click', function () { select(b.dataset.cat); }); });
  more.addEventListener('click', function () { load(false); });
  select(new URLSearchParams(location.search).get('category') || '');
})();
