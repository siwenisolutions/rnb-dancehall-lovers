/* Seasonal themes. The date in Zimbabwe picks the season; nobody has to switch anything on.
   The same file is used by the website, the CRM, the R&B app and Mukoto: change it in one, copy it to the others.
   Season.set('auto' | 'off' | a season name) follows the choice made in the CRM. Preview with ?season=christmas. */
(function () {
  'use strict';
  function easter(y) { // Easter Sunday (Gregorian calendar)
    var a = y % 19, b = Math.floor(y / 100), c = y % 100, d = b >> 2, e = b % 4, g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - d - g + 15) % 30, i = c >> 2, k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
    return Date.UTC(y, Math.floor(n / 31) - 1, n % 31 + 1);
  }
  var S = {
    newyear: { hi: 'Happy New Year', a: '#1b1f4b', b: '#ffd34d', c: '#ff5c7e', d: '#5fe3c0', shape: 'bits', hang: 'star' },
    christmas: { hi: 'Merry Christmas', a: '#b3122a', b: '#0b6b3a', c: '#ffd34d', d: '#ffffff', shape: 'snow', hang: 'bulb' },
    valentines: { hi: 'Happy Valentine’s Day', a: '#d81e5b', b: '#ff8fae', c: '#ff5c7e', d: '#ffd1de', shape: 'heart', hang: 'heart' },
    easter: { hi: 'Happy Easter', a: '#6a4bc4', b: '#ffd86b', c: '#7fd8be', d: '#ff9fb6', shape: 'egg', hang: 'egg' },
    independence: { hi: 'Happy Independence Day', a: '#1a7a3a', b: '#ffd200', c: '#d40000', d: '#141210', shape: 'bits', hang: 'flag' },
    halloween: { hi: 'Happy Halloween', a: '#c9540a', b: '#3b1d52', c: '#ff9a2e', d: '#141210', shape: 'leaf', hang: 'bulb' }
  };
  function today(now) {
    var p = new Date((now || Date.now()) + 72e5), y = p.getUTCFullYear(), md = (p.getUTCMonth() + 1) * 100 + p.getUTCDate(), e = easter(y), t = Date.UTC(y, p.getUTCMonth(), p.getUTCDate());
    if (md >= 1228 || md <= 103) return 'newyear';
    if (md >= 1201) return 'christmas';
    if (md >= 207 && md <= 214) return 'valentines';
    if (t >= e - 3 * 864e5 && t <= e + 864e5) return 'easter';
    if (md >= 415 && md <= 418) return 'independence';
    if (md >= 1025 && md <= 1031) return 'halloween';
    return '';
  }
  function svg(w, h, body) { return 'url("data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h + '">' + body + '</svg>') + '")'; }
  var SHAPE = {
    heart: function (c) { return '<path fill="' + c + '" d="M12 21C5 15 2 12 2 8a5 5 0 0 1 10-2 5 5 0 0 1 10 2c0 4-3 7-10 13z"/>'; },
    star: function (c) { return '<path fill="' + c + '" d="M12 2l3 6.800 7.300.700-5.500 4.900 1.600 7.200L12 17.800 5.600 21.600l1.600-7.200L1.700 9.500 9 8.800z"/>'; },
    egg: function (c) { return '<path fill="' + c + '" d="M12 2c4 0 8 7 8 12a8 8 0 0 1-16 0C4 9 8 2 12 2z"/><path d="M5 12l3 2 4-2 4 2 3-2" fill="none" stroke="#fff" stroke-width="1.600"/>'; },
    bulb: function (c) { return '<rect x="9.500" y="1" width="5" height="4" fill="#444"/><path fill="' + c + '" d="M12 4c4 3 6 7 6 11a6 6 0 0 1-12 0c0-4 2-8 6-11z"/>'; },
    flag: function (c) { return '<path fill="' + c + '" d="M3 2h18L12 22z"/>'; },
    snow: function () { return '<circle cx="12" cy="12" r="8" fill="#fff" stroke="#bcd4ea" stroke-width="2"/>'; },
    bits: function (c) { return '<rect x="7" y="4" width="10" height="16" rx="2" fill="' + c + '"/>'; },
    leaf: function (c) { return '<path fill="' + c + '" d="M12 2c7 5 8 13 0 20C4 15 5 7 12 2z"/>'; }
  };
  function garland(s) {
    var cols = [s.a, s.b, s.c, s.d], x = '<path d="M0 2Q80 12 160 2" fill="none" stroke="#8a8a8a" stroke-width="1"/>';
    cols.forEach(function (c, i) { x += '<g transform="translate(' + (10 + i * 40) + ' ' + (i % 3 ? 5 : 3) + ') scale(.5)">' + SHAPE[s.hang](c) + '</g>'; });
    return svg(160, 18, x);
  }
  var layer, bar, still = window.matchMedia && matchMedia('(prefers-reduced-motion:reduce)').matches;
  function put(css) { var e = document.getElementById('season-css') || document.head.appendChild(Object.assign(document.createElement('style'), { id: 'season-css' })); e.textContent = css; }
  function clear() { [layer, bar].forEach(function (e) { if (e) e.remove(); }); layer = bar = null; put(''); document.documentElement.removeAttribute('data-season'); }
  function draw(name) {
    clear();
    var s = S[name], opt = window.SEASON || {}, root = document.documentElement;
    if (!s) return;
    root.dataset.season = name;
    put(':root{--sea:' + s.a + ';--sea2:' + s.b + '}.sea-bar{position:fixed;left:0;right:0;top:env(safe-area-inset-top,0);height:18px;z-index:45;pointer-events:none;background:' + garland(s) + ' 0 0/160px 18px repeat-x}.sea-in{position:absolute;top:100%}'
      + '.sea-fall{position:fixed;inset:0;overflow:hidden;z-index:44;pointer-events:none}.sea-fall i{position:absolute;top:-30px;animation:sea-f linear both}@keyframes sea-f{0%{opacity:0;transform:translate3d(0,0,0) rotate(0)}8%{opacity:.9}85%{opacity:.8}100%{opacity:0;transform:translate3d(var(--x),105vh,0) rotate(var(--r))}}'
      + '.sea-hi{position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 14px);z-index:9000;transform:translate(-50%,-80px);display:flex;align-items:center;gap:8px;padding:11px 18px;border-radius:99px;background:' + s.a + ';color:#fff;font:700 15px/1.2 inherit;font-family:inherit;white-space:nowrap;pointer-events:none;animation:sea-h 4.500s cubic-bezier(.2,.9,.3,1) .600s both}.sea-hi i{width:18px;height:18px}@keyframes sea-h{0%,100%{transform:translate(-50%,-90px)}12%,86%{transform:translate(-50%,0)}}');
    bar = document.createElement('div'); bar.className = 'sea-bar'; bar.setAttribute('aria-hidden', 'true');
    var host = document.querySelector(opt.bar || 'header');
    if (host) { bar.classList.add('sea-in'); host.appendChild(bar); } else document.body.appendChild(bar);
    if (opt.quiet) return;
    var seen = ''; try { seen = localStorage.getItem('seasonHi'); if (seen !== name + new Date().toDateString()) localStorage.setItem('seasonHi', name + new Date().toDateString()); } catch (e) { /* private mode */ }
    if (seen !== name + new Date().toDateString()) {
      var hi = document.createElement('div'), ic = document.createElement('i'); hi.className = 'sea-hi'; hi.setAttribute('role', 'status'); ic.style.background = svg(24, 24, SHAPE[s.hang](s.b)) + ' center/contain no-repeat'; hi.appendChild(ic); hi.appendChild(document.createTextNode(s.hi)); document.body.appendChild(hi);
      setTimeout(function () { hi.remove(); }, 5600);
    }
    if (still) return;
    layer = document.createElement('div'); layer.className = 'sea-fall'; layer.setAttribute('aria-hidden', 'true');
    var cols = [s.a, s.b, s.c, s.d === '#ffffff' ? s.b : s.d];
    for (var i = 0; i < 26; i++) {
      var e = document.createElement('i'), z = 8 + (i * 7) % 11;
      e.style.cssText = 'left:' + (i * 37 + 3) % 100 + '%;width:' + z + 'px;height:' + z + 'px;--x:' + ((i * 53) % 90 - 45) + 'px;--r:' + (i % 2 ? 340 : -300) + 'deg;animation-duration:' + (6 + (i * 13) % 6) + 's;animation-delay:' + (i * .35) + 's';
      e.style.background = svg(24, 24, SHAPE[s.shape](cols[i % 4])) + ' center/contain no-repeat'; layer.appendChild(e);
    }
    document.body.appendChild(layer);
    var mine = layer; setTimeout(function () { mine.remove(); }, 22000); // a moment of it, then the page is calm
  }
  var shown = null;
  function apply(mode) {
    var ask = /[?&]season=(\w+)/.exec(location.search), name = ask ? ask[1] : !mode || mode === 'auto' ? today() : mode === 'off' ? '' : mode;
    if (name === shown) return; shown = name; draw(name);
  }
  window.Season = { today: today, names: Object.keys(S), set: function (mode) { try { localStorage.setItem('season', mode || 'auto'); } catch (e) { /* private mode */ } apply(mode); } };
  function go() { var m = 'auto'; try { m = localStorage.getItem('season') || 'auto'; } catch (e) { /* private mode */ } apply(m); }
  if (document.body) go(); else document.addEventListener('DOMContentLoaded', go);
})();
