/* Themed vector map (MapLibre + OpenFreeMap tiles, OpenStreetMap data). The
   same module the app uses, with the vendor files served from /vendor/. Colours
   match the website. Attribution stays (it is required by the data licence) but
   lives in a small compact control. */
window.RDLMap = (function () {
  const ATTR = 'OpenFreeMap © OpenMapTiles · Data © OpenStreetMap contributors';
  const rad = Math.PI / 180;
  function dist(a, b) { const R = 6371000, dLa = (b[1] - a[1]) * rad, dLo = (b[0] - a[0]) * rad; const x = Math.sin(dLa / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.min(1, Math.sqrt(x))); }
  function bearing(a, b) { const y = Math.sin((b[0] - a[0]) * rad) * Math.cos(b[1] * rad), x = Math.cos(a[1] * rad) * Math.sin(b[1] * rad) - Math.sin(a[1] * rad) * Math.cos(b[1] * rad) * Math.cos((b[0] - a[0]) * rad); return (Math.atan2(y, x) / rad + 360) % 360; }
  function style() {
    const z = (a, b) => ['interpolate', ['linear'], ['zoom'], 8, a, 18, b];
    const cls = (s, d) => ['match', ['get', 'class'], ...s, d];
    const roadW = (k) => ['interpolate', ['exponential', 1.4], ['zoom'], 8, cls(['motorway', 1.2 * k, 'trunk', 1.1 * k, 'primary', .9 * k], .3 * k), 13, cls(['motorway', 5 * k, 'trunk', 4.6 * k, 'primary', 4 * k, 'secondary', 3.4 * k, 'tertiary', 3 * k], 2 * k), 18, cls(['motorway', 26 * k, 'trunk', 24 * k, 'primary', 22 * k, 'secondary', 19 * k, 'tertiary', 17 * k], 12 * k)];
    const roads = ['in', 'class', 'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service'];
    const lay = [
      { id: 'bg', type: 'background', paint: { 'background-color': '#f4f4f7' } },
      { id: 'landcover', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['in', 'class', 'grass', 'wood', 'scrub', 'farmland'], paint: { 'fill-color': '#e8efe3', 'fill-opacity': .75 } },
      { id: 'landuse', type: 'fill', source: 'omt', 'source-layer': 'landuse', filter: ['in', 'class', 'residential', 'suburb', 'neighbourhood', 'commercial', 'retail'], paint: { 'fill-color': '#eeeef3' } },
      { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: { 'fill-color': '#e0ebda' } },
      { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#cfe2f4' } },
      { id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', paint: { 'line-color': '#cfe2f4', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, .5, 16, 3] } },
      { id: 'aeroway', type: 'fill', source: 'omt', 'source-layer': 'aeroway', filter: ['==', '$type', 'Polygon'], paint: { 'fill-color': '#ebebf1' } },
      { id: 'building', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 13, paint: { 'fill-color': '#e6e6ed', 'fill-outline-color': '#dcdce5' } },
      { id: 'road-casing', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: roads, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#dcdce4', 'line-width': roadW(1.35) } },
      { id: 'road', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: roads, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['match', ['get', 'class'], ['motorway', 'trunk'], '#ffffff', '#ffffff'], 'line-width': roadW(1) } },
      { id: 'path', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 15, filter: ['in', 'class', 'path', 'pedestrian', 'track'], paint: { 'line-color': '#d6d6de', 'line-width': 1, 'line-dasharray': [2, 2] } },
      { id: 'place-big', type: 'symbol', source: 'omt', 'source-layer': 'place', filter: ['in', 'class', 'city', 'town'], layout: { 'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']], 'text-font': ['Noto Sans Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 4, 11, 12, 18], 'text-max-width': 8 }, paint: { 'text-color': '#1e1e24', 'text-halo-color': '#ffffff', 'text-halo-width': 1.6 } },
      { id: 'place-small', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 11, filter: ['in', 'class', 'suburb', 'village', 'neighbourhood', 'quarter'], layout: { 'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-max-width': 7 }, paint: { 'text-color': '#6c6c70', 'text-halo-color': '#ffffff', 'text-halo-width': 1.4 } },
      { id: 'road-name', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 14, layout: { 'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']], 'text-font': ['Noto Sans Regular'], 'text-size': 11 }, paint: { 'text-color': '#6c6c70', 'text-halo-color': '#ffffff', 'text-halo-width': 1.3 } },
      { id: 'water-name', type: 'symbol', source: 'omt', 'source-layer': 'water_name', layout: { 'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']], 'text-font': ['Noto Sans Italic'], 'text-size': 11 }, paint: { 'text-color': '#7da3c8', 'text-halo-color': '#ffffff', 'text-halo-width': 1 } }
    ];
    return { version: 8, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf', sources: { omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } }, layers: lay };
  }
  let loading = null;
  function load() {
    if (window.maplibregl) return Promise.resolve();
    if (loading) return loading;
    loading = new Promise((res, rej) => {
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/vendor/maplibre-gl.css'; document.head.appendChild(l);
      const s = document.createElement('script'); s.src = '/vendor/maplibre-gl.js'; s.onload = () => res(); s.onerror = () => { loading = null; rej(new Error('map script')); }; document.head.appendChild(s);
    });
    return loading;
  }
  function create(el, o) {
    const map = new maplibregl.Map({ container: el, style: style(), center: o.center, zoom: o.zoom || 13, attributionControl: false, interactive: o.interactive !== false, dragRotate: false, pitchWithRotate: false, fadeDuration: 120, maxPitch: 70 });
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
    map.once('idle', () => { const a = el.querySelector('.maplibregl-ctrl-attrib'); if (a) { a.classList.remove('maplibregl-compact-show'); a.removeAttribute('open'); } });
    return map;
  }
  function whenReady(map, fn) { if (map.isStyleLoaded()) fn(); else map.once('load', fn); }
  function pinEl(g, label, img) {
    const d = document.createElement('div'); d.className = 'rdl-pin'; d.setAttribute('role', 'img');
    d.innerHTML = `<div class="rdl-pin-head" style="background:${g}">${img ? `<img src="${img}" alt="" data-rm>` : ''}<i></i></div>${label ? `<div class="rdl-pin-tag">${label}</div>` : ''}`; return d;
  }
  function meEl() { const d = document.createElement('div'); d.className = 'rdl-me'; d.setAttribute('role', 'img'); d.innerHTML = '<i class="rdl-me-pulse"></i><div class="rdl-me-dot"></div>'; return d; }
  /* The route line cycles through the brand colours, so one trip draws green
     and the next pink, and so on, instead of the old plain black. */
  const ROUTE_COLOURS = ['#aaff5f', '#ff5c7e', '#ffe95f', '#5fe3c0', '#4fa8ff', '#c11fd6'];
  let routeColour = 0;
  function nextRouteColour() { return ROUTE_COLOURS[(routeColour++) % ROUTE_COLOURS.length]; }
  function setRoute(map, coords, colour) {
    const data = { type: 'Feature', geometry: { type: 'LineString', coordinates: coords } };
    const c = colour || nextRouteColour();
    whenReady(map, () => {
      if (map.getSource('route')) { map.getSource('route').setData(data); map.setPaintProperty('route-line', 'line-color', c); return; }
      map.addSource('route', { type: 'geojson', data });
      map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 6, 18, 16] } });
      map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': c, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3, 18, 9] } });
    });
  }
  async function fetchRoute(a, b, steps) {
    const straight = () => { const c = []; for (let i = 0; i <= 60; i++) { const f = i / 60; c.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]); } const d = dist(a, b); return { coords: c, dist: d, dur: d / 8.3, fallback: true }; };
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6500);
      const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${a[0]},${a[1]};${b[0]},${b[1]}?overview=full&geometries=geojson${steps ? '&steps=true' : ''}`, { signal: ctl.signal });
      clearTimeout(t); const j = await r.json();
      const rt = j.routes && j.routes[0];
      if (rt && rt.geometry.coordinates.length > 1) return { coords: rt.geometry.coordinates, dist: rt.distance, dur: rt.duration, fallback: false, steps: steps ? [].concat(...rt.legs.map(l => l.steps)).map(x => ({ t: x.maneuver.type, m: x.maneuver.modifier || '', name: x.name || '', d: x.distance, loc: x.maneuver.location })) : [] };
    } catch (e) { }
    return straight();
  }
  function fit(map, coords, pad) { const b = new maplibregl.LngLatBounds(coords[0], coords[0]); coords.forEach(c => b.extend(c)); map.fitBounds(b, { padding: pad || { top: 90, bottom: 260, left: 50, right: 50 }, duration: 900, maxZoom: 16.5 }); }
  /* Live tracking controller. mode: 'live' (GPS) or 'demo' (a simulated drive to the venue). */
  function track(map, dest, o) {
    let stopped = false, route = null, cum = [], total = 0, me = null, watch = null, raf = null, lastCam = 0, lastRoute = 0, lastPos = null, bearingSm = 0, heading = 0;
    const destMarker = new maplibregl.Marker({ element: pinEl(o.g, '', o.img), anchor: 'bottom' }).setLngLat(dest).addTo(map);
    const build = r => { route = r; cum = [0]; for (let i = 1; i < r.coords.length; i++)cum.push(cum[i - 1] + dist(r.coords[i - 1], r.coords[i])); total = cum[cum.length - 1] || 1; setRoute(map, r.coords); };
    const at = d => { const c = route.coords, n = c.length; if (d <= 0) return { p: c[0], b: bearing(c[0], c[1]) }; if (d >= total) return { p: c[n - 1], b: bearing(c[n - 2], c[n - 1]) }; let i = 1; while (i < n - 1 && cum[i] < d)i++; const f = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); const a = c[i - 1], b = c[i]; return { p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], b: bearing(a, b) }; };
    const place = (p, h) => { if (!me)me = new maplibregl.Marker({ element: meEl(), rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat(p).addTo(map); me.setLngLat(p); if (h != null)me.setRotation(h); };
    const cam = (p, b, force) => { const t = performance.now(); if (!force && t - lastCam < 700)return; lastCam = t; let d = ((b - bearingSm + 540) % 360) - 180; bearingSm = (bearingSm + d * .35 + 360) % 360; map.easeTo({ center: p, bearing: bearingSm, pitch: 55, zoom: 16.2, duration: 700, easing: x => x }); };
    const stop = () => { stopped = true; if (watch != null)navigator.geolocation.clearWatch(watch); if (raf)cancelAnimationFrame(raf); if (me)me.remove(); destMarker.remove(); try { if (map.getSource('route')) { map.removeLayer('route-line'); map.removeLayer('route-casing'); map.removeSource('route'); } } catch (e) { } };
    async function demo() {
      const origin = [dest[0] - 0.021, dest[1] - 0.012];
      const r = await fetchRoute(origin, dest); if (stopped)return;
      build(r); place(r.coords[0], bearing(r.coords[0], r.coords[1]));
      fit(map, r.coords);
      o.onUpdate({ remaining: total, eta: r.dur, f: 0, fallback: r.fallback });
      const speed = total / 48000;// whole trip takes about 48 s
      await new Promise(rs => setTimeout(rs, 1600)); if (stopped)return;
      const t0 = performance.now();
      const loop = () => {
        if (stopped)return;
        const d = Math.min(total, (performance.now() - t0) * speed), pt = at(d);
        place(pt.p, pt.b); cam(pt.p, pt.b, false);
        const f = d / total; o.onUpdate({ remaining: total - d, eta: r.dur * (1 - f), f, fallback: r.fallback });
        if (d >= total) { o.onEnd && o.onEnd(); return; }
        raf = requestAnimationFrame(loop);
      };
      loop();
    }
    function live() {
      if (!navigator.geolocation) { o.onError('Location is not available on this device'); return; }
      watch = navigator.geolocation.watchPosition(async pos => {
        if (stopped)return;
        const p = [pos.coords.longitude, pos.coords.latitude];
        const far = dist(p, dest) > 150000;
        let h = pos.coords.heading; if (h == null || isNaN(h)) { h = lastPos && dist(lastPos, p) > 5 ? bearing(lastPos, p) : heading; }
        heading = h; lastPos = p;
        const now = Date.now();
        if (!route) {
          const r = far ? { coords: [p, dest], dist: dist(p, dest), dur: 0, fallback: true } : await fetchRoute(p, dest); if (stopped)return;
          build(r); lastRoute = now; place(p, h); fit(map, [p, dest]);
          o.onUpdate({ remaining: total, eta: far ? null : r.dur, f: 0, far, fallback: r.fallback }); return;
        }
        place(p, h);
        let bi = 0, bd = Infinity; for (let i = 0; i < route.coords.length; i++) { const d = dist(p, route.coords[i]); if (d < bd) { bd = d; bi = i; } }
        if (!far && bd > 150 && now - lastRoute > 20000) { lastRoute = now; const r = await fetchRoute(p, dest); if (stopped)return; build(r); bi = 0; }
        const rem = Math.max(0, total - cum[bi]); const f = 1 - rem / total;
        o.onUpdate({ remaining: rem, eta: far ? null : route.dur * (rem / total), f, far, fallback: route.fallback });
        if (!far)cam(p, h, false);
        if (rem < 40 && !far) { o.onEnd && o.onEnd(); }
      }, err => { o.onError(err.code === 1 ? 'Location permission was denied' : 'Could not get your location'); }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
    }
    map.jumpTo({ center: dest, zoom: 14 });
    if (o.mode === 'demo')demo(); else live();
    return { stop, recenter() { if (me)cam(me.getLngLat().toArray(), heading, true); } };
  }
  return { load, create, whenReady, pinEl, meEl, setRoute, fetchRoute, fit, track, dist };
})();
