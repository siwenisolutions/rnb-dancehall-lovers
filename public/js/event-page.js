/* One event page (/events/:id): details, ticket buttons, photos and the
   "show directions" map (same system as the app: MapLibre + OpenFreeMap tiles
   + OpenStreetMap data, route from the visitor's location via OSRM). */
(function () {
  'use strict';
  var R = window.RNB, el = R.el;
  var detail = document.getElementById('detail');
  var id = location.pathname.split('/').filter(Boolean)[1];
  var ev = null;            // the event being shown
  var directions = null;    // the open directions overlay, if any
  var ZW = 'Harare, Zimbabwe'; // the brand's home city, used when geocoding a venue

  R.api('/api/events/' + encodeURIComponent(id)).then(function (data) {
    ev = data.event;
    ev.tiers = data.tiers; // ticket types, so "Pay" shows the real amount
    document.title = ev.title + ' — ' + R.t('site_name');
    var poster = R.flyerStrip(ev, false);
    var btns = ev.is_upcoming ? R.eventButtons(ev, '', R.t('event_ticket_btn')) : [];
    if (ev.venue) btns.push(el('button', {
      type: 'button', class: 'btn btn-outline btn-directions', text: R.t('event_directions') || 'Show directions',
      'aria-label': 'Show directions to ' + ev.title, onclick: openDirections
    }));
    detail.textContent = '';
    detail.appendChild(el('div', { class: 'event-detail' }, [
      poster,
      el('div', null, [
        el('span', { class: 'tag ' + (ev.is_upcoming ? 'up' : 'past'), text: ev.is_upcoming ? R.t('event_tag_upcoming') : R.t('event_tag_past') }),
        el('h1', { class: 'display', text: ev.title }),
        el('div', { class: 'when', text: R.fmtLong(ev.starts_at) }),
        ev.venue ? el('div', { class: 'venue', text: ev.venue }) : null,
        ev.description ? el('div', { class: 'desc', text: ev.description }) : null,
        btns.length ? el('div', { class: 'event-btns' }, btns) : null
      ])
    ]));
    if (ev.is_upcoming) R.ticketIntent(ev.ticket_url);
    if (data.photos.length) {
      var grid = document.getElementById('grid');
      data.photos.forEach(function (p, i) { grid.appendChild(R.galleryItem(data.photos, i)); });
      document.getElementById('photoCount').textContent = data.photos.length + (data.photos.length === 1 ? ' photo' : ' photos');
      document.getElementById('photosSection').hidden = false;
    }
  }).catch(function () {
    if (detail.querySelector('.event-detail')) return; // the server already put the event in the page
    detail.textContent = '';
    detail.appendChild(el('div', { class: 'empty-state' }, [
      el('b', { text: 'This event has finished' }), 'See what is coming up next, or the photos in the gallery. ',
      el('a', { href: '/events', text: 'Upcoming events', style: 'text-decoration:underline;' }), ' · ',
      el('a', { href: '/gallery', text: 'Gallery', style: 'text-decoration:underline;' })
    ]));
  });

  // ---------- directions to the event ----------
  function q(sel, root) { return (root || document).querySelector(sel); }

  function stepText(s) {
    var nm = s.name ? ' onto ' + s.name : '', on = s.name ? ' on ' + s.name : '', mod = s.m || '';
    switch (s.t) {
      case 'depart': return 'Head' + (mod ? ' ' + mod : '') + on;
      case 'arrive': return 'Arrive at your destination';
      case 'turn': case 'end of road': return mod === 'uturn' ? 'Make a U-turn' + on : 'Turn ' + (mod || 'ahead') + nm;
      case 'new name': return 'Continue' + nm;
      case 'continue': return 'Continue ' + (mod || 'straight') + on;
      case 'merge': return 'Merge' + (mod ? ' ' + mod : '') + nm;
      case 'on ramp': return 'Take the ramp' + nm;
      case 'off ramp': return 'Take the exit' + nm;
      case 'fork': return 'Keep ' + (mod || 'ahead') + nm;
      case 'roundabout': case 'rotary': case 'roundabout turn': return 'At the roundabout, continue' + nm;
      default: return 'Continue' + nm;
    }
  }
  function dirIcon(s) {
    var m = s.m || '';
    if (s.t === 'arrive') return '⚑';
    if (m.indexOf('left') === 0) return '↰';
    if (m.indexOf('right') === 0) return '↱';
    if (m === 'uturn') return '↺';
    if (s.t === 'roundabout' || s.t === 'rotary' || s.t === 'roundabout turn') return '↻';
    return '↑';
  }
  function fmtDist(m) { return m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' km' : Math.max(10, Math.round(m / 10) * 10) + ' m'; }
  // The app links straight to the pin by latitude/longitude; before geocoding
  // (or when it fails) the venue name is used instead, so the link always works.
  function gmapsUrl(lat, lng, place) {
    var dest = (typeof lat === 'number' && typeof lng === 'number') ? lat + ',' + lng : encodeURIComponent(place);
    return 'https://www.google.com/maps/dir/?api=1&destination=' + dest;
  }
  function geocode(term) {
    return R.api('/api/geocode?q=' + encodeURIComponent(term)).then(function (d) {
      return (d && typeof d.lat === 'number' && typeof d.lng === 'number') ? d : null;
    }).catch(function () { return null; });
  }
  function locate() {
    return new Promise(function (res) {
      if (!navigator.geolocation) return res(null);
      navigator.geolocation.getCurrentPosition(
        function (p) { res([p.coords.longitude, p.coords.latitude]); },
        function () { res(null); },
        { enableHighAccuracy: true, timeout: 9000, maximumAge: 30000 }
      );
    });
  }

  function openDirections() {
    if (directions || !ev || !ev.venue) return;
    var place = ev.venue + ', ' + ZW;
    var root = el('div', { class: 'dirview' }, [
      el('div', { class: 'dirmap', id: 'drmap' }),
      el('div', { class: 'mapfb', id: 'drfb', text: 'Loading map…' }),
      el('div', { class: 'dirtop' }, [
        el('button', { type: 'button', class: 'dirbtn', 'aria-label': 'Close directions', text: '✕', onclick: closeDirections }),
        el('span', { class: 'maplogo' }, [el('img', { class: 'maplogo-img', src: '/img/logo.png', alt: '' })]),
        el('div', { class: 'dirtop-r' }, [
          el('button', { type: 'button', class: 'dirbtn', 'aria-label': 'Share event location', text: '↗', onclick: shareLocation }),
          el('button', { type: 'button', class: 'dirbtn', 'aria-label': 'Show whole route', text: '⤢', onclick: dirFit })
        ])
      ]),
      el('div', { class: 'dirpanel' }, [
        el('div', { class: 'dirpanel-head' }, [
          el('div', { class: 'dirpanel-info' }, [
            el('div', { class: 'dir-kicker', text: 'DIRECTIONS TO' }),
            el('div', { class: 'dir-name', text: ev.title }),
            el('div', { class: 'dir-place', text: ev.venue })
          ]),
          el('div', { class: 'dir-eta-box' }, [
            el('div', { class: 'dir-eta', id: 'dr-eta', text: '--' }),
            el('div', { class: 'dir-kicker', id: 'dr-unit', text: 'min' })
          ])
        ]),
        el('div', { class: 'dir-meta' }, [
          el('span', { id: 'dr-dist', text: 'Finding your location…' }),
          el('span', { class: 'dir-arr', id: 'dr-arr', text: '' })
        ]),
        el('div', { class: 'dir-actions' }, [
          el('a', { class: 'btn btn-primary dir-gmaps', id: 'dr-gmaps', href: gmapsUrl(null, null, place), target: '_blank', rel: 'noopener noreferrer', text: 'Open in Google Maps' })
        ]),
        el('div', { class: 'dsteps', id: 'dr-steps', hidden: true })
      ])
    ]);
    document.body.appendChild(root);
    document.body.classList.add('mapview');
    var dr = { w: root, map: null, coords: null, pos: null, lat: null, lng: null };
    directions = dr;

    // Load the vendor lib first (so the map can appear as soon as we have
    // coordinates), then geocode the venue, then draw the pin and the route.
    var ready = (window.RDLMap ? window.RDLMap.load().catch(function () { return null; }) : Promise.resolve(null));
    geocode(place).then(function (hit) {
      if (hit) return hit;
      return geocode(ev.venue); // fall back to just the venue name
    }).then(function (hit) {
      if (directions !== dr) return;
      if (!hit) { noMap('We could not find this venue on the map.'); return; }
      dr.lat = hit.lat; dr.lng = hit.lng;
      var link = q('#dr-gmaps', root);
      if (link) link.setAttribute('href', gmapsUrl(hit.lat, hit.lng, place));
      return ready.then(function () {
        if (directions !== dr) return;
        if (!window.RDLMap || !window.maplibregl) { noMap('The map could not load. Use the link below.'); return; }
        buildMap(dr, hit);
      });
    }).catch(function () {
      if (directions === dr) noMap('We could not find this venue on the map.');
    });
  }

  // The map could not be drawn (no library, off-line, or no match): keep the
  // panel and the Google Maps link, but never show a blank or broken map.
  function noMap(msg) {
    var dr = directions; if (!dr) return;
    var root = dr.w;
    try { if (dr.map) { dr.map.remove(); dr.map = null; } } catch (e) { }
    var m = q('#drmap', root);
    if (m && m.parentNode) m.parentNode.removeChild(m);
    var fb = q('#drfb', root);
    if (fb) fb.textContent = msg || 'The map could not load here. Use the link below.';
    var dist = q('#dr-dist', root);
    if (dist) dist.textContent = 'Map unavailable';
  }

  function buildMap(dr, hit) {
    var root = dr.w;
    var map;
    try {
      map = window.RDLMap.create(q('#drmap', root), { center: [hit.lng, hit.lat], zoom: 14, interactive: true });
    } catch (e) { noMap('The map could not load. Use the link below.'); return; }
    dr.map = map;
    window.RDLMap.whenReady(map, function () { var f = q('#drfb', root); if (f && f.parentNode) f.parentNode.removeChild(f); });
    new window.maplibregl.Marker({ element: window.RDLMap.pinEl('var(--pink)', '', ''), anchor: 'bottom' }).setLngLat([hit.lng, hit.lat]).addTo(map);
    dirRoute(dr);
  }

  async function dirRoute(dr) {
    var root = dr.w;
    var dist = q('#dr-dist', root);
    if (dist) dist.textContent = 'Finding your location…';
    var pos = await locate();
    if (directions !== dr) return;
    var box = q('#dr-steps', root);
    if (!pos) {
      if (dist) dist.textContent = 'Location is off';
      if (box) {
        box.hidden = false; box.textContent = '';
        box.appendChild(el('div', { class: 'dir-off' }, [
          'Allow location access to see the route from where you are. You can also open the route in Google Maps.',
          el('button', { type: 'button', class: 'btn btn-outline dir-retry', text: 'Try again', onclick: function () { if (box) box.hidden = true; dirRoute(dr); } })
        ]));
      }
      return;
    }
    dr.pos = pos;
    if (box) box.hidden = true;
    var r = await window.RDLMap.fetchRoute(pos, [dr.lng, dr.lat], true);
    if (directions !== dr) return;
    dr.coords = r.coords;
    window.RDLMap.setRoute(dr.map, r.coords);
    new window.maplibregl.Marker({ element: window.RDLMap.meEl(), anchor: 'center' }).setLngLat(pos).addTo(dr.map);
    var mins = Math.max(1, Math.round(r.dur / 60));
    var eta = q('#dr-eta', root), unit = q('#dr-unit', root), arr = q('#dr-arr', root);
    if (r.fallback) {
      var parts = fmtDist(r.dist).split(' ');
      if (eta) eta.textContent = parts[0];
      if (unit) unit.textContent = (parts[1] || '') + ' away';
      if (dist) dist.textContent = 'Road route unavailable';
      if (arr) arr.textContent = 'Straight line shown';
    } else {
      if (eta) eta.textContent = mins >= 60 ? Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm' : mins;
      if (unit) unit.textContent = mins >= 60 ? 'drive' : (mins === 1 ? 'min' : 'mins');
      if (dist) dist.textContent = fmtDist(r.dist) + ' by road';
      if (arr) arr.textContent = 'Arrive ' + new Date(Date.now() + r.dur * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    renderSteps(box, r.steps);
    dirFit();
  }

  function renderSteps(box, steps) {
    if (!box || !steps || !steps.length) return;
    box.hidden = false; box.textContent = '';
    steps.forEach(function (s) {
      box.appendChild(el('div', { class: 'dstep' }, [
        el('div', { class: 'di', 'aria-hidden': 'true', text: dirIcon(s) }),
        el('div', { class: 'dtext' }, [
          el('div', { class: 'dt', text: stepText(s) }),
          el('div', { class: 'dd', text: fmtDist(s.d) })
        ])
      ]));
    });
  }

  function dirFit() {
    var dr = directions; if (!dr || !dr.map || !dr.coords) return;
    var panel = q('.dirpanel', dr.w);
    var ph = panel ? panel.offsetHeight : 0;
    window.RDLMap.fit(dr.map, dr.coords, { top: 90, bottom: ph + 40, left: 40, right: 40 });
  }

  function shareLocation() {
    var url = location.href, title = (ev && ev.title) || document.title;
    if (navigator.share) { navigator.share({ title: title, url: url }).catch(function () { }); return; }
    if (navigator.clipboard) navigator.clipboard.writeText(url).catch(function () { });
  }

  function closeDirections() {
    var dr = directions; if (!dr) return;
    directions = null;
    document.body.classList.remove('mapview');
    try { if (dr.map) dr.map.remove(); } catch (e) { }
    if (dr.w && dr.w.parentNode) dr.w.parentNode.removeChild(dr.w);
  }
})();
