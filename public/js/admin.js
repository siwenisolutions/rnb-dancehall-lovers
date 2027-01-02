(function () {
  'use strict';

  var TZ = 'Africa/Harare';
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var $ = function (id) { return document.getElementById(id); };
  var $$ = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };

  // ---------- helpers ----------
  // Text always goes in via textContent, so nothing typed in the panel can run as code.
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'style') node.setAttribute('style', v);
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    });
    // Lists inside the list are allowed (one chip per ticket type, for example).
    [].concat.apply([], children || []).forEach(function (c) {
      if (c) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  // ---------- charts (Chart.js) ----------
  // Every chart on the site draws through here so empty data shows a friendly
  // placeholder instead of a blank box, and re-renders replace the old chart.
  var charts = {};
  function mkChart(id, config, hasData, emptyMsg) {
    var c = $(id);
    if (!c || !c.getContext) return;
    var mount = c.closest('.chart-mount');
    var anchor = mount || c;
    var holder = anchor.parentNode;
    var note = holder.querySelector('.chart-empty[data-for="' + id + '"]');
    if (!note) {
      note = el('p', { class: 'chart-empty', 'data-for': id, text: emptyMsg || 'Nothing to show yet.' });
      holder.insertBefore(note, anchor.nextSibling);
    }
    if (charts[id]) { charts[id].destroy(); delete charts[id]; }
    if (!hasData || !window.Chart) {
      c.hidden = true;
      // Collapse the fixed-height mount too, so no blank gap is left above
      // the placeholder.
      if (mount) mount.style.display = 'none';
      note.hidden = false;
      note.textContent = hasData ? 'Charts could not load.' : (emptyMsg || 'Nothing to show yet.');
      return;
    }
    c.hidden = false;
    if (mount) mount.style.display = '';
    note.hidden = true;
    charts[id] = new Chart(c.getContext('2d'), config);
  }
  function chartBase() {
    if (!window.Chart) return;
    Chart.defaults.font.family = "'Plus Jakarta Sans', system-ui, sans-serif";
    Chart.defaults.color = '#6b6660';
    Chart.defaults.borderColor = '#eceae6';
    Chart.defaults.plugins.legend.labels.boxWidth = 12;
    Chart.defaults.plugins.legend.labels.boxHeight = 12;
    Chart.defaults.plugins.tooltip.backgroundColor = '#221f1c';
  }
  chartBase();

  // ---------- photos are made smaller here, before uploading ----------
  // The website runs on Cloudflare's free plan, which has no time for image
  // work, so the phone or computer does it: a large copy (1600 px) and a
  // thumbnail (640 px), as WebP (JPEG on browsers that can't make WebP).
  // This also turns phone photos the right way up and drops their GPS data.
  // Each photo's thumbnail goes in a second field, "<field>_thumb", in the
  // same order (empty when a file couldn't be shrunk, such as a video).
  var SHRINK = { full: 1600, fullQ: 0.8, thumb: 640, thumbQ: 0.72 };
  function drawTo(bitmap, max, quality) {
    var scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bitmap.width * scale));
    c.height = Math.max(1, Math.round(bitmap.height * scale));
    var g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(bitmap, 0, 0, c.width, c.height);
    function blob(type) { return new Promise(function (ok) { c.toBlob(ok, type, quality); }); }
    return blob('image/webp').then(function (b) {
      return b && b.type === 'image/webp' ? b : blob('image/jpeg');
    });
  }
  function shrinkPhoto(file) {
    if (!(file instanceof Blob) || !/^image\/(jpeg|png|webp|heic|heif|avif|bmp)$/i.test(file.type || '') || !window.createImageBitmap) return Promise.resolve(null);
    return createImageBitmap(file, { imageOrientation: 'from-image' }).then(function (bmp) {
      return drawTo(bmp, SHRINK.full, SHRINK.fullQ).then(function (full) {
        return drawTo(bmp, SHRINK.thumb, SHRINK.thumbQ).then(function (thumb) {
          if (bmp.close) bmp.close();
          return full && thumb ? { full: full, thumb: thumb } : null;
        });
      });
    }).catch(function () { return null; });
  }
  function shrinkForm(fd) {
    var entries = [];
    fd.forEach(function (v, k) { entries.push([k, v]); });
    if (!entries.some(function (e) { return e[1] instanceof Blob; })) return Promise.resolve(fd);
    var out = new FormData();
    var thumbs = [];
    return entries.reduce(function (p, e) {
      return p.then(function () {
        var k = e[0], v = e[1];
        if (!(v instanceof Blob)) { out.append(k, v); return; }
        return shrinkPhoto(v).then(function (s) {
          var base = (v.name || 'photo').replace(/\.[^.]+$/, '');
          if (s) {
            var ext = s.full.type === 'image/webp' ? '.webp' : '.jpg';
            out.append(k, s.full, base + ext);
            thumbs.push([k + '_thumb', s.thumb, base + '-thumb' + ext]);
          } else {
            out.append(k, v, v.name || 'file');
            thumbs.push([k + '_thumb', new Blob([]), 'none']);
          }
        });
      });
    }, Promise.resolve()).then(function () {
      thumbs.forEach(function (t) { out.append(t[0], t[1], t[2]); });
      return out;
    });
  }

  // Every admin request goes through here. The server requires the X-RNB-Admin
  // header on changes (blocks cross-site requests).
  function call(method, url, body) {
    if (body instanceof FormData) {
      return shrinkForm(body).then(function (fd) { return send(method, url, fd); });
    }
    return send(method, url, body);
  }
  function send(method, url, body) {
    var opts = { method: method, headers: { 'X-RNB-Admin': '1', Accept: 'application/json' }, credentials: 'same-origin' };
    if (body instanceof FormData) opts.body = body;
    else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (r.status === 401 && url !== '/api/admin/login') showLogin();
        if (r.status === 403 && data.code === 'must_change') showSetPassword(false);
        if (r.status === 403 && data.code === 'must_2fa') needTwoStep();
        if (r.status === 403 && data.code === 'ops_locked') showOpsGate();
        if (!r.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: r.status, data: data });
        return data;
      });
    }, function () { throw new Error('No connection. Check your internet and try again.'); });
  }
  function get(url) { return call('GET', url); }

  function say(box, text, ok) {
    box.hidden = false;
    box.className = 'msg ' + (ok ? 'ok' : 'err');
    box.textContent = text;
    if (ok) setTimeout(function () { if (box.textContent === text) box.hidden = true; }, 5000);
  }

  function toast(text) {
    // Anything that says it went wrong looks like it.
    RnbUI.toast(text, /could|can.t|wrong|must|please|fail|error|not |too /i.test(text) ? 'bad' : 'ok');
  }

  function busy(btn, on, label) {
    if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || 'Saving…'; btn.disabled = true; }
    else { if (btn.dataset.label) btn.textContent = btn.dataset.label; btn.disabled = false; }
  }

  function parts(iso) {
    var out = {};
    new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(iso ? new Date(iso) : new Date()).forEach(function (p) { out[p.type] = p.value; });
    return out;
  }
  function fmtDate(iso) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));
  }
  function fmtTime(iso) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));
  }
  function fmtLong(iso) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(iso)) + ' · ' + fmtTime(iso);
  }
  function media(id, thumb) { return '/media/' + id + (thumb ? '?size=thumb' : ''); }
  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
  function peopleCount(n) { return n + (n === 1 ? ' person' : ' people'); }
  function catLabel(c) { return c === 'experience' ? 'Experience' : c === 'event' ? 'Event' : 'Highlight'; }

  // ---------- login ----------
  // Login background: the website's header video (or its first header photo).
  var loginBgDone = false;
  function loadLoginBg() {
    if (loginBgDone) return;
    loginBgDone = true;
    var bg = $('loginBg');
    fetch('/api/home').then(function (r) { return r.json(); }).then(function (d) {
      var hero = (d.slots && d.slots.hero) || [];
      var video = hero.filter(function (i) { return /^video\//.test(i.mime); })[0];
      var photo = hero.filter(function (i) { return /^image\//.test(i.mime); })[0];
      if (video && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
        var v = el('video', { src: media(video.id), autoplay: true, loop: true, playsinline: true, preload: 'auto' });
        v.muted = true;
        bg.appendChild(v);
        var p = v.play();
        if (p && p.catch) p.catch(function () {});
      } else if (photo) {
        bg.style.backgroundImage = "url('" + media(photo.id) + "')";
      }
    }).catch(function () { /* keep the built-in photo */ });
  }

  var me = { email: '', name: '' };
  var lastPassword = ''; // kept in memory only, for the "choose your password" step right after logging in
  // Bot check on the login form (public/js/turnstile.js), started when the
  // login is first shown.
  var loginCheck = null;
  function showLogin() {
    loadLoginBg();
    $('appView').hidden = true;
    $('setPwView').hidden = true;
    $('loginView').hidden = false;
    if (!loginCheck && window.RnbCheck) loginCheck = window.RnbCheck.attach($('loginCheck'), 'admin_login');
    setTimeout(function () { ($('loginEmail').value ? $('password') : $('loginEmail')).focus(); }, 50);
  }
  function showSetPassword(knowCurrent) {
    $('appView').hidden = true;
    $('loginView').hidden = true;
    $('setPwView').hidden = false;
    // Temporary logins also set their own email and name here.
    $('setPwOwnBox').hidden = !me.temporary;
    $('setPwEmail').required = !!me.temporary;
    $('setPwEmail').value = me.temporary ? '' : me.email;
    $('setPwName').value = me.name && !/^Temporary login/i.test(me.name) ? me.name : '';
    $('setPwIntro').textContent = me.temporary
      ? 'This is a temporary login and stops working 24 hours after it was made. Add your own email and choose your own password to keep using the admin panel.'
      : 'You logged in with a temporary password. Choose your own now. Only you will know it.';
    $('setPwCurrentBox').hidden = !!(knowCurrent && lastPassword);
    setTimeout(function () { ($('setPwCurrentBox').hidden ? $('setPwNew') : $('setPwCurrent')).focus(); }, 50);
  }
  function setMe(s) {
    me = { email: s.email || '', name: s.name || '', temporary: !!s.temporary };
    $('profileEmail').textContent = me.email || 'Admin';
  }
  function showApp() {
    $('loginView').hidden = true;
    $('setPwView').hidden = true;
    $('appView').hidden = false;
    loadAll();
    checkOrders();
    checkContacts();
    loadAttention();
    // The welcome video never opens on its own any more: it's only shown when
    // someone taps Help or "Watch the welcome video" in the profile menu.
  }

  // ---------- welcome video ----------
  // Opens every time the admin panel is opened, until someone ticks
  // "Don't show this automatically" on that device. A new person on another
  // device still sees it. Always available from the Help button.
  var WELCOME_KEY = 'rnbWelcomeHidden';
  function welcomeHidden() {
    try { return localStorage.getItem(WELCOME_KEY) === '1'; } catch (e) { return false; }
  }
  function openWelcome() {
    closeMenu();
    $('welcomeHide').checked = welcomeHidden();
    $('welcomeModal').hidden = false;
    document.body.style.overflow = 'hidden';
    setTimeout(function () { $('welcomeDone').focus(); }, 50);
  }
  function closeWelcome() {
    try {
      if ($('welcomeHide').checked) localStorage.setItem(WELCOME_KEY, '1');
      else localStorage.removeItem(WELCOME_KEY);
    } catch (e) { /* private mode: just close */ }
    $('welcomeVideo').pause();
    $('welcomeModal').hidden = true;
    document.body.style.overflow = '';
  }
  $('helpBtn').addEventListener('click', openWelcome);
  $$('[data-action="welcome-video"]').forEach(function (b) { b.addEventListener('click', function (e) { e.stopPropagation(); openWelcome(); }); });
  $('welcomeClose').addEventListener('click', closeWelcome);
  $('welcomeDone').addEventListener('click', closeWelcome);
  $('welcomeModal').addEventListener('click', function (e) { if (e.target === $('welcomeModal')) closeWelcome(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('welcomeModal').hidden) closeWelcome(); });

  // Required two-step login that is not set up yet: straight to Account, where it is turned on.
  var twoStepAsked = false;
  function needTwoStep() {
    if (twoStepAsked) return;
    twoStepAsked = true;
    goTo('account');
    toast('Please turn on two-step login to carry on.');
  }

  function codeStep(on) { $('loginCodeBox').hidden = !on; $('loginCode').value = ''; if (on) $('loginCode').focus(); }
  $('loginSendCode').addEventListener('click', function () { logIn(true); });
  $('loginForm').addEventListener('submit', function (e) { e.preventDefault(); logIn(false); });
  function logIn(sendCode) {
    var btn = $('loginForm').querySelector('button[type=submit]');
    busy(btn, true, sendCode ? 'Sending…' : 'Logging in…');
    var pw = $('password').value;
    (loginCheck ? loginCheck.token(8000) : Promise.resolve('')).then(function (t) {
      return call('POST', '/api/admin/login', { email: $('loginEmail').value, password: pw, remember: $('loginRemember').checked, website: $('loginWebsite').value, turnstile: t,
        code: $('loginCodeBox').hidden ? '' : $('loginCode').value.trim(), send_code: sendCode });
    }).then(function (r) {
      $('password').value = '';
      codeStep(false);
      $('loginMsg').hidden = true;
      setMe(r);
      try { localStorage.setItem('rnbLoginEmail', me.email); } catch (e2) { /* ignore */ }
      if (r.mustChange) { lastPassword = pw; showSetPassword(true); } else showApp();
    }).catch(function (err) {
      var next = err.data && err.data.code === 'need_2fa';
      if (next) codeStep(true); else if (err.status === 401) codeStep(false);
      say($('loginMsg'), err.message, next && !/not right/.test(err.message));
    }).then(function () { busy(btn, false); if (loginCheck) loginCheck.reset(); });
  }

  $('logoutBtn').addEventListener('click', function (e) {
    e.stopPropagation();
    call('POST', '/api/admin/logout').then(showLogin, showLogin);
  });

  // ---------- menus (profile + table rows) ----------
  var openMenu = null;
  function closeMenu() {
    if (!openMenu) return;
    openMenu.menu.hidden = true;
    openMenu.trigger.setAttribute('aria-expanded', 'false');
    openMenu = null;
  }
  function toggleMenu(trigger, menu) {
    var same = openMenu && openMenu.menu === menu;
    closeMenu();
    if (same) return;
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    openMenu = { trigger: trigger, menu: menu };
  }
  document.addEventListener('click', function (e) {
    if (openMenu && !openMenu.menu.contains(e.target) && !openMenu.trigger.contains(e.target)) closeMenu();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { if (document.querySelector('.ax-viewer')) return; closeMenu(); closeDrawers(); }
  });
  $('profileBtn').addEventListener('click', function (e) {
    if ($('profileMenu').contains(e.target)) return;
    toggleMenu($('profileBtn'), $('profileMenu'));
  });
  $('profileBtn').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleMenu($('profileBtn'), $('profileMenu')); }
  });

  // ---------- tabs ----------
  var loadedText = false;
  var PAGE_TITLES = { overview: 'Overview', ops: 'Operations', events: 'Events, tickets & merch', photos: 'Photos', details: 'Website details', finance: 'Finance', contacts: 'Contacts', vendors: 'Vendors', legal: 'Legal & Compliance', account: 'Account' };

  // Events & merch share one section: two sub-tabs, each lazy-loaded. The
  // tickets and codes blocks live at the bottom of the Events tab.
  var evmLoaded = { merch: false, extra: false };
  function setEvmTab(v) {
    $$('[data-evm-tab]').forEach(function (b) { b.setAttribute('aria-selected', b.dataset.evmTab === v ? 'true' : 'false'); });
    $$('[data-evm-panel]').forEach(function (p) { p.hidden = p.dataset.evmPanel !== v; });
    if (v === 'merch' && !evmLoaded.merch) { evmLoaded.merch = true; loadShop(); }
    if (v !== 'merch' && !evmLoaded.extra) loadEventExtras();
    // Opening (or coming back to) the Tickets tab paints the codes we already
    // have straight away, instead of showing a blank panel until a tab switch.
    if (v === 'tickets' && tkState && tkState.data) renderTicketView();
  }
  $$('[data-evm-tab]').forEach(function (b) { b.addEventListener('click', function () { setEvmTab(b.dataset.evmTab); }); });
  function loadEventExtras() {
    if (evmLoaded.extra) return;
    evmLoaded.extra = true;
    loadTickets(); loadDatabase();
  }
  function goTo(name, evm) {
    closeMenu();
    if (name === 'tickets' || name === 'database') { name = 'events'; evm = evm || 'tickets'; }
    else if (name === 'shop') name = 'finance';
    else if (name === 'app') name = 'ops'; // the App section lives inside Operations now
    var title = PAGE_TITLES[name] || name;
    var pt = $('pageTitle'), pc = $('pageCrumb');
    if (pt) {
      pt.textContent = title;
      var tabBtn = document.querySelector('[data-tab="' + name + '"] .bi');
      if (tabBtn) {
        var ic = document.createElement('span');
        ic.className = 'bi pt-ic';
        ic.innerHTML = tabBtn.innerHTML;
        pt.insertBefore(ic, pt.firstChild);
      }
    }
    if (pc) pc.textContent = title;
    // On a phone the menu is one row: bring the open section into view.
    var here = document.querySelector('[data-tab="' + name + '"]');
    if (here && here.scrollIntoView && window.innerWidth < 900) setTimeout(function () { here.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' }); }, 60);
    if (name === 'details' && !loadedText) { loadedText = true; loadText(); }
    if (name === 'events') { loadMegaticket(); loadEventExtras(); setEvmTab(evm || 'events'); }
    if (name === 'finance') { loadFinance(); loadShop(); }
    if (name === 'ops') loadOps();
    if (name === 'contacts') { loadContacts(); loadNews(); }
    if (name === 'vendors') { loadVendors(); loadOrganisers(); }
    if (name === 'overview') loadAttention();
    if (name === 'legal') loadLegal();
    if (name === 'account') loadAccount();
    $$('[data-tab]').forEach(function (t) { t.setAttribute('aria-selected', t.dataset.tab === name ? 'true' : 'false'); });
    $$('[data-panel]').forEach(function (p) { p.hidden = p.dataset.panel !== name; });
    if (name === 'photos') loadAlbums();
    if (location.hash.slice(1) !== name) history.replaceState(null, '', '#' + name);
    window.scrollTo(0, 0);
  }
  $$('[data-tab]').forEach(function (t) { t.addEventListener('click', function () { goTo(t.dataset.tab); }); });
  $$('[data-goto]').forEach(function (b) { b.addEventListener('click', function () { goTo(b.dataset.goto, b.dataset.evm); }); });
  $$('[data-action="new-event"]').forEach(function (b) { b.addEventListener('click', function () { openEventForm(null); }); });
  $$('[data-action="upload-photos"]').forEach(function (b) {
    b.addEventListener('click', function () { goTo('photos'); setTimeout(function () { $('photoFiles').click(); }, 100); });
  });
  $('refreshBtn').addEventListener('click', function () { loadAll().then(function () { toast('Up to date'); }); });

  // Operations Centre controls: time range, and running the Worker's checks.
  $$('[data-ops-range]').forEach(function (b) {
    b.addEventListener('click', function () {
      opsState.range = b.dataset.opsRange;
      $$('[data-ops-range]').forEach(function (x) { x.setAttribute('aria-selected', x === b ? 'true' : 'false'); });
      loadOps();
    });
  });
  function runOpsChecks(btn) {
    busy(btn, true, 'Running…');
    call('POST', '/api/admin/ops/checks').then(function () {
      busy(btn, false);
      return loadOps().then(function () { toast('Checks complete'); });
    }).catch(function (err) { busy(btn, false); toast(err.message); });
  }
  $('opsRunChecks').addEventListener('click', function () { runOpsChecks(this); });
  $('opsRefreshChecks').addEventListener('click', function () { runOpsChecks(this); });
  $('opsLock').addEventListener('click', function () { lockOps(); });

  // ---------- data ----------
  var events = [];
  var settings = {};

  // ---------- visitors ----------
  var PAGE_NAMES = { '/': 'Home page', '/events': 'Events', '/gallery': 'Vibes', '/shop': 'Shop', '/account': 'Account', '/tickets': 'Tickets', other: 'Other pages' };
  function n(x) { return Number(x || 0).toLocaleString('en-GB'); }
  function loadVisits() {
    get('/api/admin/visits').then(function (v) {
      $('vNow').textContent = '● ' + n(v.now) + ' on the site now';
      var SPARK_COLORS = ['#2f7fd6', '#e08a00', '#0e9f6e', '#d9a800'];
      [['vToday', 'vTodayViews', v.today, 1, 0], ['vYesterday', 'vYesterdayViews', v.yesterday, 1, 1], ['v7', 'v7Views', v.last7, 7, 0], ['v30', 'v30Views', v.last30, 30, 0]].forEach(function (r, ri) {
        $(r[0]).textContent = n(r[2].visitors);
        $(r[1]).textContent = n(r[2].views) + ' page views';
        var spark = el('div', { class: 'visit-spark', 'aria-hidden': 'true' });
        spark.style.color = SPARK_COLORS[ri % SPARK_COLORS.length];
        var days = v.daily.slice(-(r[3] + r[4]), r[4] ? -r[4] : undefined);
        if (!days.length) days = [{ visitors: 0 }];
        var smax = Math.max.apply(null, days.map(function (d) { return d.visitors; }).concat([1]));
        spark.appendChild(visitSparkSvg(days, smax));
        var holder = $(r[0]).parentNode;
        var old = holder.querySelector('.visit-spark');
        if (old) old.remove();
        holder.appendChild(spark);
      });
      var hasVisits = v.daily.some(function (d) { return d.visitors > 0 || d.views > 0; });
      // Where visitors came from: one stacked area per top source, plus a
      // page-views line on the right axis.
      var SRC_COLORS = { instagram: '#f2994a', facebook: '#1877f2', whatsapp: '#25d366', google: '#f59e0b', tiktok: '#141210', x: '#1d9bf0', twitter: '#1d9bf0' };
      var SRC_FALLBACK = ['#4fa8ff', '#f2994a', '#0e9f6e', '#e08a00', '#5b8def', '#b8b2a7'];
      function srcColor(name, i) { return SRC_COLORS[String(name).toLowerCase()] || SRC_FALLBACK[i % SRC_FALLBACK.length]; }
      var dayIdx = {};
      v.daily.forEach(function (d, i) { dayIdx[String(d.day).slice(0, 10)] = i; });
      var srcNames = [];
      (v.sourceDaily || []).forEach(function (r) { if (srcNames.indexOf(r.source) < 0) srcNames.push(r.source); });
      var srcSets = srcNames.map(function (name, si) {
        var data = v.daily.map(function () { return 0; });
        (v.sourceDaily || []).forEach(function (r) {
          if (r.source === name && dayIdx[r.day] !== undefined) data[dayIdx[r.day]] = r.n;
        });
        return {
          label: name, data: data, stack: 'src', fill: true, tension: 0.3,
          pointRadius: 0, pointHoverRadius: 3, borderWidth: 2,
          backgroundColor: srcColor(name, si) + '55',
          borderColor: srcColor(name, si)
        };
      });
      if (!srcSets.length) srcSets.push({
        label: 'Visitors', data: v.daily.map(function (d) { return d.visitors; }), stack: 'src', fill: true, tension: 0.3,
        pointRadius: 0, pointHoverRadius: 3, borderWidth: 1.5,
        backgroundColor: 'rgba(47,127,214,.10)', borderColor: '#2f7fd6'
      });
      mkChart('visitChart', {
        type: 'line',
        data: {
          labels: v.daily.map(function (d) { return fmtDate(d.day); }),
          datasets: srcSets.concat([
            { label: 'Page views', data: v.daily.map(function (d) { return d.views; }), borderColor: '#2f7fd6', backgroundColor: 'rgba(47,127,214,.08)', fill: false, tension: 0.35, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2.5, yAxisID: 'y1' }
          ])
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { position: 'bottom' } },
          scales: {
            x: { ticks: { maxTicksLimit: 8, font: { size: 10 } }, grid: { display: false } },
            y: { stacked: true, beginAtZero: true, ticks: { precision: 0 }, title: { display: true, text: 'Visitors' } },
            y1: { beginAtZero: true, position: 'right', ticks: { precision: 0 }, grid: { drawOnChartArea: false }, title: { display: true, text: 'Page views' } }
          }
        }
      }, hasVisits, 'No visits in the last 30 days yet.');
      // Tiny line graph (SVG) for the visitor stat boxes: one point per day.
  function visitSparkSvg(days, max) {
    var W = 100, H = 26, pad = 2;
    function px(i) { return days.length === 1 ? W / 2 : pad + (i / (days.length - 1)) * (W - 2 * pad); }
    function py(v) { return H - pad - (v / max) * (H - 2 * pad); }
    var pts = days.map(function (d, i) { return [px(i), py(d.visitors)]; });
    // A single day still gets a line: three points at the same height.
    if (pts.length === 1) pts = [[pad, pts[0][1]], [W / 2, pts[0][1]], [W - pad, pts[0][1]]];
    var line = pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' ');
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'visit-spark-svg');
    var area = pad + ',' + (H - pad) + ' ' + line + ' ' + (W - pad) + ',' + (H - pad);
    svg.innerHTML = '<polygon points="' + area + '" fill="currentColor" opacity="0.12"/>' +
      '<polyline points="' + line + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>';
    return svg;
  }
  function list(box, rows, name, key) {
        box.textContent = '';
        if (!rows.length) { box.appendChild(el('li', null, [el('span', { class: 'muted', text: 'No visits yet' })])); return; }
        rows.forEach(function (r) { box.appendChild(el('li', null, [el('span', { text: name(r) }), el('b', { text: n(r[key]) })])); });
      }
      var titles = {};
      events.forEach(function (e) { titles['/events/' + e.id] = e.title; });
      list($('visitPages'), v.pages, function (r) { return PAGE_NAMES[r.path] || r.title || titles[r.path] || (/^\/events\/\d+/.test(r.path) ? 'An event you removed' : r.path); }, 'views');
      list($('visitSources'), v.sources, function (r) { return r.source; }, 'visits');
      if (v.total && v.total.since) $('visitsNote').textContent = 'People who opened your website since ' + fmtDate(v.total.since) + '. Counted without cookies; you, logged in here, aren\'t counted.';
    }).catch(function () { /* the card stays as it is */ });
  }
  setInterval(function () { if (!$('appView').hidden && !document.querySelector('[data-panel="overview"]').hidden) loadVisits(); }, 60000);

  // ---------- Operations Centre ----------
  // Everything here comes from real data: /api/admin/ops (errors, app events,
  // checks, integrations, sign-ins), the visitor numbers and the storage stats.
  var opsState = { range: '24h', overview: null, integrations: [], visits: null, stats: null, access: null, app: null, logs: null };
  // Operations has its own lock: a sign-in of its own (up to three people),
  // kept apart from the Website admin login. Nothing below shows until one of
  // them unlocks it.
  function showOpsGate() {
    $('opsGate').hidden = false;
    $('opsBody').hidden = true;
    setTimeout(function () { ($('opsEmail').value ? $('opsPassword') : $('opsEmail')).focus(); }, 50);
  }
  function showOpsBody() {
    $('opsGate').hidden = true;
    $('opsBody').hidden = false;
  }
  var OPS_RANGE_LABEL = { '1h': 'the last hour', '24h': 'the last 24 hours', '7d': 'the last 7 days', '30d': 'the last 30 days' };
  var OPS_KINDS = { login: 'Log-ins', login_failed: 'Failed log-ins', login_locked: 'Locked accounts', register: 'New registrations', referred: 'Invite sign-ups', rate_limited: 'Rate-limited requests', contact: 'Contact sign-ups' };
  var OPS_STATUS_LABEL = { not_configured: 'Not connected', configured: 'Configured', connected: 'Connected', error: 'Error' };

  function loadOps() {
    return get('/api/admin/ops/session').then(function (s) {
      if (!s.unlocked) { showOpsGate(); return; }
      showOpsBody();
      return Promise.all([
        get('/api/admin/ops?range=' + encodeURIComponent(opsState.range)),
        get('/api/admin/ops/integrations'),
        get('/api/admin/visits'),
        get('/api/admin/stats'),
        get('/api/admin/ops/access'),
        get('/api/admin/ops/app'),
        get('/api/admin/ops/logs?range=' + encodeURIComponent(opsState.range)),
      ]).then(function (r) {
        opsState.overview = r[0];
        opsState.integrations = r[1].items || [];
        opsState.visits = r[2];
        opsState.stats = r[3];
        opsState.access = r[4];
        opsState.app = r[5];
        opsState.logs = r[6];
        renderOps();
        renderOpsAccess();
        renderOpsLogs();
        if (opsState.app) renderApp(opsState.app);
      }).catch(function (err) { toast(err.message); });
    }, function (err) { toast(err.message); });
  }

  // The Operations sign-in itself, and who holds it. Kept out of the main admin
  // login: only these people (no more than three) may open this section.
  // The gate offers both: create an Operations account (up to three, enforced
  // server-side) or sign into an existing one, with an email and a password.
  var opsSignup = false;
  function setOpsMode(signup) {
    opsSignup = !!signup;
    $('opsSignupOnly').hidden = !opsSignup;
    $('opsGateBtn').textContent = opsSignup ? 'Create account' : 'Unlock Operations';
    $('opsModeToggle').textContent = opsSignup ? 'Have an account? Log in' : 'New here? Create an account';
    var pw = $('opsPassword');
    pw.autocomplete = opsSignup ? 'new-password' : 'current-password';
    pw.value = '';
    $('opsGateMsg').hidden = true;
  }
  $('opsModeToggle').addEventListener('click', function () { setOpsMode(!opsSignup); });
  setOpsMode(false);

  $('opsGateForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = this.querySelector('button[type="submit"]');
    busy(btn, true, opsSignup ? 'Creating…' : 'Unlocking…');
    var payload = {
      email: $('opsEmail').value,
      password: $('opsPassword').value,
    };
    var url = '/api/admin/ops/session/login';
    if (opsSignup) {
      url = '/api/admin/ops/session/signup';
      payload.name = $('opsName').value;
    }
    call('POST', url, payload).then(function () {
      $('opsPassword').value = '';
      $('opsName').value = '';
      $('opsGateMsg').hidden = true;
      showOpsBody();
      return loadOps().then(function () { toast(opsSignup ? 'Operations account created' : 'Operations unlocked'); });
    }).catch(function (err) { say($('opsGateMsg'), err.message, false); })
      .then(function () { busy(btn, false); });
  });

  function lockOps() {
    call('POST', '/api/admin/ops/session/logout').then(function () {
      showOpsGate();
      toast('Operations locked');
    }, function () { showOpsGate(); });
  }

  function renderOpsAccess() {
    var box = $('opsAccessBody');
    var data = opsState.access;
    if (!box || !data) return;
    box.textContent = '';
    var users = data.users || [];
    var max = data.max || 3;
    var current = data.current || {};
    $('opsAccessCount').textContent = users.length + ' of ' + max;

    // Everyone who can unlock Operations, and their two-factor state.
    var list = el('div', { class: 'ops-access-list' });
    users.forEach(function (u) {
      var who = el('div', { class: 'ops-access-who' }, [
        el('b', {}, [
          document.createTextNode(u.name || 'Operations'),
          u.id === current.id ? el('span', { class: 'badge ops-you', text: 'You' }) : null,
        ]),
        el('small', { text: u.email }),
      ]);
      var flags = el('div', { class: 'ops-access-flags' }, [
      ]);
      var row = el('div', { class: 'ops-access-row' }, [who, flags]);
      if (u.id !== current.id) {
        var rm = el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Remove' });
        rm.addEventListener('click', function () { removeOpsUser(u, rm); });
        row.appendChild(rm);
      }
      list.appendChild(row);
    });
    box.appendChild(list);

    // Add a person (up to the limit) and change your own password.
    var grid = el('div', { class: 'ops-access-grid' });
    grid.appendChild(opsAddForm(users.length >= max, max));
    grid.appendChild(opsPasswordForm(lockOps));
    box.appendChild(grid);

    // Optional two-factor for the person who is signed in.
  }

  function removeOpsUser(u, btn) {
    if (!RnbUI.sure('Remove ' + (u.name || u.email) + ' from Operations access? They will no longer be able to sign in.')) return;
    busy(btn, true, 'Removing…');
    call('DELETE', '/api/admin/ops/access/users/' + u.id).then(function () {
      toast('Access removed');
      return loadOps();
    }).catch(function (err) { busy(btn, false); toast(err.message); });
  }

  function opsAddForm(full, max) {
    var name = el('input', { type: 'text', maxlength: '100', placeholder: 'Their name' });
    var email = el('input', { type: 'email', placeholder: 'name@example.com' });
    var pw = el('input', { type: 'password', autocomplete: 'new-password', placeholder: 'At least 10 characters' });
    var btn = el('button', { class: 'btn btn-dark btn-sm', type: 'button', text: full ? 'All places used' : 'Add person' });
    if (full) btn.disabled = true;
    btn.addEventListener('click', function () {
      busy(btn, true, 'Adding…');
      call('POST', '/api/admin/ops/access/users', { name: name.value, email: email.value, password: pw.value })
        .then(function () {
          name.value = email.value = pw.value = '';
          toast('Person added');
          return loadOps();
        }).catch(function (err) { toast(err.message); })
        .then(function () { busy(btn, false); });
    });
    return el('div', { class: 'ops-access-block' }, [
      el('h4', { text: 'Add a person' }),
      el('p', { class: 'muted', text: full ? 'All ' + max + ' Operations places are used. Remove someone first.' : 'Up to ' + max + ' people can unlock Operations.' }),
      el('div', { class: 'ops-field' }, [el('label', { text: 'Name' }), name]),
      el('div', { class: 'ops-field' }, [el('label', { text: 'Email' }), email]),
      el('div', { class: 'ops-field' }, [el('label', { text: 'Password' }), pw]),
      btn,
    ]);
  }

  function opsPasswordForm(onDone) {
    var old = el('input', { type: 'password', autocomplete: 'current-password' });
    var pw = el('input', { type: 'password', autocomplete: 'new-password', placeholder: 'At least 10 characters' });
    var btn = el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Change my password' });
    btn.addEventListener('click', function () {
      busy(btn, true, 'Saving…');
      call('PUT', '/api/admin/ops/access/password', { password: pw.value, current: old.value })
        .then(function () { old.value = pw.value = ''; toast('Password changed'); if (onDone) onDone(); })
        .catch(function (err) { toast(err.message); })
        .then(function () { busy(btn, false); });
    });
    return el('div', { class: 'ops-access-block' }, [
      el('h4', { text: 'My password' }),
      el('p', { class: 'muted', text: 'Only you can change it. Changing it signs you out on every other browser.' }),
      el('div', { class: 'ops-field' }, [el('label', { text: 'Current password' }), old]),
      el('div', { class: 'ops-field' }, [el('label', { text: 'New password' }), pw]),
      btn,
    ]);
  }

  function renderOps() {
    var o = opsState.overview;
    if (!o) return;
    var when = OPS_RANGE_LABEL[o.range] || o.range;
    $('opsUpdated').textContent = 'Updated ' + fmtTime(o.generatedAt) + ' · ' + when;

    // System status, from the Worker's own latest checks.
    var latest = o.checks.latest || [];
    var probes = latest.filter(function (c) { return c.name === 'database' || c.name === 'website'; });
    var bad = probes.filter(function (c) { return !c.ok; });
    $('opsStatus').textContent = probes.length ? (bad.length ? 'Degraded' : 'Healthy') : 'Unknown';
    $('opsStatus').style.color = probes.length && bad.length ? 'var(--red)' : '';
    $('opsStatusFoot').textContent = probes.length
      ? (bad.length ? bad.length + ' of ' + probes.length + ' checks failing' : 'All checks passing')
      : 'No checks yet. Press Run checks';

    // 7-day uptime of the public website check.
    var up = (o.checks.uptime || []).filter(function (c) { return c.name === 'website'; })[0];
    if (up && up.runs) {
      $('opsUptime').textContent = (Math.round((up.good / up.runs) * 1000) / 10) + '%';
      $('opsUptimeFoot').textContent = up.runs + ' checks · ' + up.avg_ms + ' ms average';
    } else {
      $('opsUptime').textContent = '-';
      $('opsUptimeFoot').textContent = 'No checks yet';
    }

    // Errors tile.
    $('opsErrorsNum').textContent = n(o.errors.total);
    $('opsErrorsFoot').textContent = o.errors.groups.length
      ? plural(o.errors.groups.length, 'issue') + ' · ' + when : 'Nothing recorded';

    // Live visitors and new accounts.
    $('opsLive').textContent = n(opsState.visits.now);
    $('opsLiveFoot').textContent = n(opsState.visits.today.visitors) + ' today';
    $('opsRegs').textContent = n(o.accounts.registrations);
    $('opsRegsFoot').textContent = n(o.accounts.total) + ' accounts in total';

    // Storage.
    var mb = opsState.stats.db_bytes / 1048576;
    var pct = Math.min(100, (opsState.stats.db_bytes / opsState.stats.storage_limit_bytes) * 100);
    $('opsStorage').textContent = (mb < 10 ? mb.toFixed(1) : Math.round(mb)) + ' MB';
    $('opsStorageBar').style.width = Math.max(pct, 2) + '%';
    $('opsStorageBar').style.background = pct > 85 ? 'var(--red)' : 'var(--brand)';
    $('opsStorageFoot').textContent = Math.round(pct) + '% of ' + fmtMb(opsState.stats.storage_limit_bytes);

    renderOpsErrors(o);
    renderOpsChecks(latest);

    // App activity feed.
    var feed = $('opsAppEvents');
    feed.textContent = '';
    if (!o.appEvents.length) feed.appendChild(el('p', { class: 'muted', text: 'No app activity in this period.' }));
    o.appEvents.forEach(function (e) {
      feed.appendChild(el('div', { class: 'ops-row' }, [
        el('span', { class: 'ops-row-name', text: OPS_KINDS[e.kind] || e.kind }),
        el('b', { text: n(e.n) }),
      ]));
    });

    // Sign-ins and security counters.
    var a = o.accounts;
    $('opsLogins').textContent = n(a.logins);
    $('opsFailed').textContent = n(a.failedLogins);
    $('opsLocked').textContent = n(a.locked);
    $('opsRateLimited').textContent = n(a.rateLimited);

    renderIntegrations();
  }

  function renderOpsErrors(o) {
    var tb = $('opsErrors');
    tb.textContent = '';
    $('opsErrorsNote').textContent = o.errors.total ? plural(o.errors.total, 'occurrence') : 'No errors recorded';
    if (!o.errors.groups.length) {
      tb.appendChild(el('tr', {}, [el('td', { colspan: '5', class: 'empty', text: 'No errors recorded in this period.' })]));
      return;
    }
    o.errors.groups.forEach(function (g) {
      var msg = el('td', {}, [el('span', { class: 'ops-msg', text: g.message })]);
      if (g.detail) msg.appendChild(el('span', { class: 'ops-sub', text: String(g.detail).slice(0, 160) }));
      tb.appendChild(el('tr', {}, [
        el('td', { class: 'ops-when', text: fmtTime(g.last_seen) }),
        el('td', {}, [el('span', { class: 'badge', text: g.source })]),
        el('td', { text: g.page || '-' }),
        msg,
        el('td', { text: n(g.count) }),
      ]));
    });
  }

  function renderOpsChecks(latest) {
    var box = $('opsChecks');
    box.textContent = '';
    if (!latest.length) {
      box.appendChild(el('p', { class: 'muted', text: 'No checks have run yet.' }));
      return;
    }
    latest.forEach(function (c) {
      box.appendChild(el('div', { class: 'ops-check' }, [
        el('span', { class: 'ops-dot ' + (c.ok ? 'ok' : 'bad') }),
        el('b', { text: c.name }),
        el('span', { class: 'ops-check-detail', text: (c.detail || '') + ' · ' + fmtTime(c.created_at) }),
      ]));
    });
  }

  var OPS_LOG_KIND = {
    page: 'Opened a page', register: 'Signed up', login: 'Signed in',
    login_failed: 'Failed sign-in', login_locked: 'Locked out', referred: 'Invite sign-up',
    rate_limited: 'Rate-limited', contact: 'Contact form', order: 'Placed an order',
    logout: 'Signed out', details: 'Updated delivery details', password: 'Changed password',
    profile: 'Updated profile',
    ops_login: 'Operations sign-in', ops_login_failed: 'Failed Operations sign-in',
    ops_signup: 'Operations account created', ops_user_added: 'Operations person added',
    ops_user_removed: 'Operations person removed', ops_password: 'Operations password changed',
    ops_2fa: 'Operations two-factor changed',
  };
  var OPS_LOG_SOURCE = { web: 'Website', app: 'App', admin: 'Admin', system: 'System' };
  var OPS_LOG_WHO = { register: 1, login: 1, login_failed: 1, login_locked: 1, contact: 1 };

  // The merged feed: activity_log (website + admin), app_events (the app) and
  // ops_errors (system). Newest first, capped server-side at 300 rows.
  // Page hits land in the feed as raw paths ('/events/6'); swap in the event
  // title so the log reads like the rest of the admin. Fetches the event list
  // once if the overview hasn't loaded it yet.
  var opsEventsTried = false;
  function opsDetailText(detail) {
    var m = /^\/(?:events|n)\/(\d+)/.exec(detail || '');
    if (!m) return detail;
    var id = m[1];
    var ev = (events || []).filter(function (e) { return String(e.id) === id; })[0];
    if (ev) return ev.title + detail.slice(m[0].length);
    if (!opsEventsTried && !(events || []).length) {
      opsEventsTried = true;
      get('/api/events?past=all').then(function (d) {
        events = (d.upcoming || []).map(function (e) { e.up = true; return e; }).concat(d.past || []);
        renderOpsLogs();
      }).catch(function () { opsEventsTried = false; });
    }
    return detail;
  }
  function renderOpsLogs() {
    var tb = $('opsLogsBody');
    if (!tb) return;
    tb.textContent = '';
    var items = (opsState.logs && opsState.logs.items) || [];
    $('opsLogsEmpty').hidden = items.length > 0;
    $('opsLogsNote').textContent = items.length ? plural(items.length, 'event') + ' · newest first' : 'Nothing yet';
    items.forEach(function (it) {
      var kind = String(it.kind || '');
      var who = it.actor || '';
      var detail = opsDetailText(it.detail || '');
      // App events keep the person's name in `detail`, not `actor`.
      if (!who && it.source === 'app' && OPS_LOG_WHO[kind]) { who = detail; detail = ''; }
      var label = kind.indexOf('error:') === 0 ? 'System ' + kind.slice(6) + ' error' : (OPS_LOG_KIND[kind] || kind);
      tb.appendChild(el('tr', {}, [
        el('td', { class: 'ops-when', text: fmtDate(it.at) + ' · ' + fmtTime(it.at) }),
        el('td', {}, [el('span', { class: 'badge', text: OPS_LOG_SOURCE[it.source] || it.source || '-' })]),
        el('td', { text: who || '-' }),
        el('td', { text: label }),
        el('td', { text: detail || '-' }),
      ]));
    });
  }

  function renderIntegrations() {
    var items = opsState.integrations || [];
    var box = $('opsIntegrations');
    box.textContent = '';
    var connected = items.filter(function (i) { return i.status === 'connected'; }).length;
    var configured = items.filter(function (i) { return i.status === 'configured'; }).length;
    $('opsIntSummary').textContent = connected + ' connected · ' + configured + ' configured · ' + (items.length - connected - configured) + ' not connected';
    items.forEach(function (it) { box.appendChild(integrationCard(it)); });
  }

  function integrationCard(it) {
    var card = el('div', { class: 'ops-int' });
    card.appendChild(el('div', { class: 'ops-int-head' }, [
      el('b', { text: it.label }),
      el('span', { class: 'ops-pill ' + it.status, text: OPS_STATUS_LABEL[it.status] || it.status }),
    ]));
    card.appendChild(el('p', { class: 'ops-int-what', text: it.what }));

    var inputs = {};
    it.fields.forEach(function (f) {
      var input = el('input', {
        type: f.secret ? 'password' : 'text',
        placeholder: f.secret ? (it.hasSecret ? 'Saved. Type to replace' : 'Paste key') : (f.hint || ''),
        value: f.value || '',
        autocomplete: 'off',
      });
      inputs[f.k] = input;
      card.appendChild(el('div', { class: 'ops-field' }, [el('label', { text: f.label }), input]));
    });

    var foot = el('div', { class: 'ops-int-foot' });
    var saveBtn = el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Save' });
    var testBtn = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Test' });
    var replace = function (item) {
      opsState.integrations = opsState.integrations.map(function (x) { return x.key === item.key ? item : x; });
      renderIntegrations();
    };
    saveBtn.addEventListener('click', function () {
      var body = {};
      it.fields.forEach(function (f) { if (!f.secret || inputs[f.k].value) body[f.k] = inputs[f.k].value; });
      busy(saveBtn, true);
      call('PUT', '/api/admin/ops/integrations/' + it.key, body)
        .then(function (r) { busy(saveBtn, false); toast(it.label + ' saved'); replace(r.item); })
        .catch(function (err) { busy(saveBtn, false); toast(err.message); });
    });
    testBtn.addEventListener('click', function () {
      busy(testBtn, true, 'Testing…');
      call('POST', '/api/admin/ops/integrations/' + it.key + '/test')
        .then(function (r) {
          busy(testBtn, false);
          toast(it.label + ': ' + (r.detail || r.status));
          replace(Object.assign({}, it, { status: r.status, detail: r.detail, checkedAt: new Date().toISOString() }));
        })
        .catch(function (err) { busy(testBtn, false); toast(err.message); });
    });
    foot.appendChild(saveBtn);
    foot.appendChild(testBtn);
    if (it.detail) foot.appendChild(el('span', { class: 'ops-int-detail', text: it.detail }));
    card.appendChild(foot);
    return card;
  }


  // ---------- App (inside Operations) ----------
  // Real records only: buyers (accounts), app_events (what the app did) and
  // orders (what was bought through the app). The deep-link files and the push
  // service are reported exactly as a live check finds them. The data comes
  // from GET /api/admin/ops/app, which sits behind the Operations sign-in.
  var APP_KINDS = OPS_KINDS;
  var APP_LINK_STATE = {
    ok: { label: 'In place', cls: 'connected' },
    missing: { label: 'Not set up', cls: 'not_configured' },
    unknown: { label: 'Not checked', cls: 'error' },
  };
  var ORDER_KIND_LABEL = { ticket: 'Ticket', merch: 'Merch' };

  function renderApp(a) {
    var acc = a.accounts || {};
    $('appAccounts').textContent = n(acc.app);
    $('appAccountsFoot').textContent = n(acc.total) + ' accounts in total';
    $('appWeb').textContent = n(acc.web);
    $('appWebFoot').textContent = acc.unknown ? n(acc.unknown) + ' from before tracking' : 'Signed up on the website';
    $('appNew').textContent = n(acc.new_30d);
    $('appNewFoot').textContent = n(acc.new_24h) + ' today · ' + n(acc.new_7d) + ' this week';
    $('appActive').textContent = n(acc.active_7d);
    $('appActiveFoot').textContent = 'Signed in over the last 7 days';

    var o = a.orders || {};
    $('appOrders').textContent = n(o.app_orders);
    $('appOrdersFoot').textContent = dollars(o.app_cents) + ' taken in the app';
    $('appRevenue').textContent = dollars(o.app_cents);
    $('appRevenueFoot').textContent = dollars(o.web_cents) + ' on the website';

    // Recent app accounts.
    var rows = a.recentAccounts || [];
    var tb = $('appAccBody');
    tb.textContent = '';
    $('appAccCount').textContent = rows.length ? plural(rows.length, 'account') : 'None';
    $('appAccEmpty').hidden = rows.length > 0;
    rows.forEach(function (b) {
      tb.appendChild(el('tr', {}, [
        el('td', {}, [el('b', { text: b.name || '(no name)' }), el('span', { class: 'muted', text: b.email || b.phone || '' })]),
        el('td', { text: b.handle ? '@' + b.handle : '-' }),
        el('td', { text: fmtDate(b.created_at) }),
        el('td', { text: b.last_login_at ? fmtDate(b.last_login_at) : '-' }),
      ]));
    });

    // Activity by kind (30 days).
    var kbox = $('appActivity');
    kbox.textContent = '';
    var kinds = (a.activity && a.activity.kinds) || [];
    if (!kinds.length) kbox.appendChild(el('p', { class: 'muted', text: 'No app activity in the last 30 days.' }));
    kinds.forEach(function (k) {
      kbox.appendChild(el('div', { class: 'ops-row' }, [
        el('span', { class: 'ops-row-name', text: APP_KINDS[k.kind] || k.kind }),
        el('b', { text: n(k.n) }),
      ]));
    });

    // Latest individual events.
    var ebox = $('appEvents');
    ebox.textContent = '';
    var recent = (a.activity && a.activity.recent) || [];
    if (!recent.length) ebox.appendChild(el('p', { class: 'muted', text: 'Nothing yet.' }));
    recent.slice(0, 12).forEach(function (e) {
      ebox.appendChild(el('div', { class: 'ops-row' }, [
        el('span', { class: 'ops-row-name', text: APP_KINDS[e.kind] || e.kind }),
        el('span', { class: 'muted', text: e.detail || '' }),
        el('b', { text: fmtTime(e.created_at) }),
      ]));
    });

    // Orders placed in the app.
    var ob = $('appOrdersBody');
    ob.textContent = '';
    var ords = a.recentOrders || [];
    $('appOrdersNote').textContent = o.app_orders ? plural(o.app_orders, 'order') + ' · ' + dollars(o.app_cents) : 'None yet';
    $('appOrdersEmpty').hidden = ords.length > 0;
    ords.forEach(function (r) {
      ob.appendChild(el('tr', {}, [
        el('td', { text: r.ref }),
        el('td', { text: r.name || '-' }),
        el('td', { text: ORDER_KIND_LABEL[r.kind] || r.kind }),
        el('td', { text: dollars(r.total_cents) }),
        el('td', {}, [el('span', { class: 'badge', text: r.status })]),
        el('td', { text: fmtDate(r.created_at) }),
      ]));
    });

    // App links & setup, each shown exactly as the live check found it.
    var lbox = $('appLinks');
    lbox.textContent = '';
    var links = a.links || {};
    var inPlace = 0;
    [['Android app links', links.android], ['iPhone app links', links.ios]].forEach(function (pair) {
      var info = pair[1] || {};
      var st = APP_LINK_STATE[info.state] || APP_LINK_STATE.unknown;
      if (info.state === 'ok') inPlace++;
      lbox.appendChild(linkCard(pair[0], st, info.file || '', info.detail || ''));
    });
    var push = a.push || {};
    var pushOn = push.status === 'connected' || push.status === 'configured';
    if (pushOn) inPlace++;
    lbox.appendChild(linkCard('Push notifications',
      { label: OPS_STATUS_LABEL[push.status] || (push.status === 'not_configured' ? 'Not connected' : push.status), cls: pushOn ? 'connected' : 'not_configured' },
      'Alerts to phones that have the app installed',
      pushOn ? 'Set up' : 'Set up under Operations → Connected services.'));
    $('appLinksSummary').textContent = inPlace + ' of 3 ready';
  }

  function linkCard(title, state, what, detail) {
    return el('div', { class: 'ops-int' }, [
      el('div', { class: 'ops-int-head' }, [
        el('b', { text: title }),
        el('span', { class: 'ops-pill ' + state.cls, text: state.label }),
      ]),
      el('p', { class: 'ops-int-what', text: what }),
      el('div', { class: 'ops-int-foot' }, [el('span', { class: 'ops-int-detail', text: detail })]),
    ]);
  }

  // ---------- member accounts (Operations) ----------
  // Search every buyers row and remove test or unwanted accounts. The list
  // comes from GET /api/admin/ops/accounts; removal is DELETE on the same path.
  var acctTimer = null;
  function loadOpsAccounts() {
    var q = ($('opsAcctQ') && $('opsAcctQ').value || '').trim();
    var tb = $('opsAcctBody'), empty = $('opsAcctEmpty');
    if (!tb) return;
    if (!q) { tb.textContent = ''; empty.hidden = false; empty.textContent = 'Type a name, email, phone or handle to search.'; return; }
    get('/api/admin/ops/accounts?q=' + encodeURIComponent(q)).then(function (d) {
      var rows = d.accounts || [];
      tb.textContent = '';
      empty.hidden = rows.length > 0;
      empty.textContent = rows.length ? '' : 'No accounts match that search.';
      rows.forEach(function (b) {
        var del = el('button', { class: 'btn btn-outline btn-sm', type: 'button', text: 'Remove' });
        del.addEventListener('click', function () {
          var who = b.name || b.email || ('#' + b.id);
          if (!RnbUI.sure('Remove the account for ' + who + '? Their orders are kept, but they will not be able to sign in.')) return;
          del.disabled = true; del.textContent = 'Removing…';
          call('DELETE', '/api/admin/ops/accounts/' + b.id).then(function () {
            toast('Removed ' + who);
            loadOpsAccounts();
            loadOps();
          }).catch(function (err) { toast(err.message); del.disabled = false; del.textContent = 'Remove'; });
        });
        tb.appendChild(el('tr', {}, [
          el('td', {}, [el('b', { text: b.name || '(no name)' }), el('span', { class: 'muted', text: b.handle ? ' @' + b.handle : '' })]),
          el('td', { text: [b.email, b.phone].filter(Boolean).join(' · ') || '-' }),
          el('td', { text: b.channel === 'app' ? 'App' : b.channel === 'web' ? 'Website' : '-' }),
          el('td', { text: fmtDate(b.created_at) }),
          el('td', { text: b.last_login_at ? fmtDate(b.last_login_at) : 'Never' }),
          el('td', {}, [del]),
        ]));
      });
    }).catch(function (err) { toast(err.message); });
  }
  (function () {
    var input = $('opsAcctQ');
    if (!input) return;
    input.addEventListener('input', function () {
      clearTimeout(acctTimer);
      acctTimer = setTimeout(loadOpsAccounts, 300);
    });
  })();


  function loadAll() {
    loadVisits();
    return Promise.all([
      get('/api/events?past=all'),
      get('/api/admin/stats'),
      get('/api/settings'),
      get('/api/photos?limit=6'),
      get('/api/admin/slots')
    ]).then(function (r) {
      events = r[0].upcoming.map(function (e) { e.up = true; return e; }).concat(r[0].past);
      settings = r[2];
      slotData = r[4];
      renderOverview(r[1], r[3].photos);
      renderStorage(r[1]);
      renderTable();
      renderEventGrid();
      renderSlots();
      updatePhotoTargetHint();
    }).catch(function (err) { toast(err.message); });
  }

  // ---------- overview ----------
  function renderOverview(stats, latest) {
    var hour = Number(parts().hour);
    var greetEl = $('greeting'), greetIc = greetEl && greetEl.querySelector('svg');
    var greet = (hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening') + ', RNB team';
    if (me.name) greet = greet.replace('RNB team', me.name.split(' ')[0]);
    if (greetEl) { greetEl.textContent = greet; if (greetIc) greetEl.insertBefore(greetIc, greetEl.firstChild); }

    // next event
    var next = events.filter(function (e) { return e.up; })[0];
    if (next) {
      var days = Math.round((new Date(next.starts_at) - Date.now()) / 86400000);
      $('nextChip').textContent = days <= 0 ? 'Today' : days === 1 ? 'Tomorrow' : 'In ' + days + ' days';
      $('nextTitle').textContent = next.title;
      $('nextMeta').textContent = fmtLong(next.starts_at) + (next.venue ? ' · ' + next.venue : '');
    } else {
      $('nextChip').textContent = 'None yet';
      $('nextTitle').textContent = 'No upcoming events';
      $('nextMeta').textContent = 'Add your next night so fans can find it on the home page.';
    }

    $('photoTotal').textContent = plural(stats.photos, 'photo');
    $('mExperience').textContent = stats.site_photos;
    $('mEvent').textContent = stats.event_photos;
    $('m30').textContent = stats.photos_30d;

    $('sUpcoming').textContent = stats.upcoming;
    $('sPast').textContent = stats.past;
    $('sPhotos').textContent = stats.photos;
    $('s30Trend').textContent = '+' + stats.photos_30d;
    var mb = stats.db_bytes / 1048576;
    var limitMb = stats.storage_limit_bytes / 1048576;
    var pct = Math.min(100, (stats.db_bytes / stats.storage_limit_bytes) * 100);
    $('sStorage').textContent = (mb < 10 ? mb.toFixed(1) : Math.round(mb)) + ' MB';
    $('storageBar').style.width = Math.max(pct, 2) + '%';
    $('storageBar').style.background = pct > 85 ? 'var(--red)' : 'var(--purple)';
    $('storageFoot').textContent = Math.round(pct) + '% of ' + fmtMb(stats.storage_limit_bytes) + ' · ' + fmtMb(Math.max(0, stats.storage_limit_bytes - stats.db_bytes)) + ' free';

    renderChart();

    var box = $('latestPhotos');
    box.textContent = '';
    if (!latest.length) box.appendChild(el('p', { class: 'empty', text: 'No photos yet.' }));
    latest.forEach(function (p) {
      box.appendChild(el('a', { href: media(p.id), target: '_blank', rel: 'noopener', style: "background-image:url('" + media(p.id, true) + "')", 'aria-label': 'Open photo' }, [
        el('span', { text: p.slot ? slotLabel(p.slot) : catLabel(p.category) })
      ]));
    });

    var facts = $('facts');
    facts.textContent = '';
    [['Email', settings.contact_email], ['Phone', settings.phone], ['Address', settings.address], ['Instagram', (settings.instagram_url || '').replace(/^https?:\/\/(www\.)?/, '')]]
      .forEach(function (f) {
        facts.appendChild(el('dt', { text: f[0] }));
        facts.appendChild(el('dd', { text: f[1] || '-' }));
      });
    var names = { auto: 'By date', off: 'Off', christmas: 'Christmas', valentines: 'Valentine’s', easter: 'Easter', independence: 'Independence Day', halloween: 'Halloween' };
    var pick = el('select', { 'aria-label': 'Seasonal theme' }, Object.keys(names).map(function (k) { return el('option', { value: k, text: names[k] }); }));
    pick.value = settings.season || 'auto';
    pick.addEventListener('change', function () {
      call('PUT', '/api/admin/settings', { season: pick.value }).then(function (ns) { settings = ns; if (window.Season) window.Season.set(ns.season); toast('Seasonal theme saved'); })
        .catch(function (err) { toast(err.message); pick.value = settings.season || 'auto'; });
    });
    facts.appendChild(el('dt', { text: 'Seasonal theme' }));
    facts.appendChild(el('dd', null, [pick]));

    updateOverviewTiles();
  }

  // Shop order and contact tiles on the overview, filled from the same data the
  // Shop and Contacts tabs use. Nothing here is made up: a value shows only once
  // its endpoint has answered, otherwise it stays "-".
  function updateOverviewTiles() {
    var oNum = $('sOrders'), oFoot = $('sOrdersFoot');
    if (oNum && Array.isArray(shopState.orders)) {
      var orders = shopState.orders;
      var revenue = orders.filter(function (o) { return ['paid', 'sent', 'delivered'].indexOf(o.status) >= 0; })
        .reduce(function (s, o) { return s + (o.total_cents || 0); }, 0);
      var toSend = orders.filter(function (o) { return o.status === 'paid'; }).length;
      oNum.textContent = String(orders.length);
      if (oFoot) oFoot.textContent = dollars(revenue) + ' paid' + (toSend ? ' · ' + toSend + ' to send' : '');
    }
    var cNum = $('sContacts'), cFoot = $('sContactsFoot');
    if (cNum && Array.isArray(ctState.list)) {
      var agreed = ctState.list.filter(function (c) { return c.consent; }).length;
      cNum.textContent = String(ctState.list.length);
      if (cFoot) cFoot.textContent = agreed + ' agreed to updates';
    }
  }

  function renderChart() {
    var now = parts();
    var year = now.year;
    var counts = MONTHS.map(function () { return { up: 0, past: 0 }; });
    events.forEach(function (e) {
      var p = parts(e.starts_at);
      if (p.year !== year) return;
      counts[Number(p.month) - 1][e.up ? 'up' : 'past'] += 1;
    });
    var nowIdx = Number(now.month) - 1;
    var hasEvents = counts.some(function (c) { return c.up + c.past > 0; });
    mkChart('chart', {
      type: 'bar',
      data: {
        labels: MONTHS,
        datasets: [
          { label: 'Upcoming', data: counts.map(function (c) { return c.up; }), backgroundColor: '#f2994a', stack: 'events', borderRadius: 5, maxBarThickness: 26 },
          { label: 'Past', data: counts.map(function (c) { return c.past; }), backgroundColor: '#3a3733', stack: 'events', borderRadius: 5, maxBarThickness: 26 }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { stacked: true, grid: { display: false }, ticks: { font: { size: 10 } } },
          y: { stacked: true, beginAtZero: true, ticks: { precision: 0, stepSize: 1 } }
        }
      }
    }, hasEvents, 'No events this year yet.');
  }

  // ---------- shared event actions ----------
  function eventMenu(ev, inline) {
    var trigger = el('button', { class: 'dots', type: 'button', 'aria-label': 'More options for ' + ev.title, 'aria-haspopup': 'true', 'aria-expanded': 'false', text: '•••' });
    var items = [
      el('button', { type: 'button', text: 'Open workspace', onclick: function () { closeMenu(); openEventWorkspace(ev); } }),
      el('button', { type: 'button', text: 'Edit event', onclick: function () { closeMenu(); openEventForm(ev); } }),
      el('button', { type: 'button', text: 'Add or manage photos', onclick: function () { closeMenu(); openEventPhotos(ev); } }),
      el('a', { href: '/events/' + ev.id, target: '_blank', rel: 'noopener', text: 'See it on the website' }),
      el('button', { type: 'button', text: 'Delete event', style: 'color:var(--red)', onclick: function () { closeMenu(); deleteEvent(ev); } })
    ];
    // On cards the floating menu gets clipped by the card edge, so it opens as
    // an inline strip that drops down inside the card instead (like tickets).
    var menu = inline
      ? el('div', { class: 'menu menu-inline', hidden: true }, items)
      : el('div', { class: 'menu', hidden: true }, items);
    trigger.addEventListener('click', function () { toggleMenu(trigger, menu); });
    return el('div', { class: 'row-menu' }, [trigger, menu]);
  }

  function emptyEvents(text, withButton) {
    return el('div', { class: 'empty-block' }, [
      el('span', { class: 'empty-ic' }, [svgIcon('M3 5h18v16H3zM16 3v4M8 3v4M3 10h18')]),
      el('b', { text: text }),
      withButton ? el('span', { class: 'muted', text: 'Add your next night so fans can find it on the website.' }) : null,
      withButton ? el('button', { class: 'btn btn-dark', type: 'button', text: '+ Add your first event', onclick: function () { openEventForm(null); } }) : null
    ]);
  }

  function svgIcon(d) {
    var ns = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    var p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    s.appendChild(p);
    return s;
  }

  // ---------- site-style cards (mcard) ----------
  // The same card markup the public site uses (see common.js photoCard /
  // merchCard and site.css .mcard), so previews and the events grid show the
  // real design instead of an admin approximation.
  var IC_CLOCK = 'M12 7v5l3 2M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5';
  var IC_PIN = 'M12 21s7-6 7-11a7 7 0 1 0-14 0c0 5 7 11 7 11zM12 10h.01';
  var IC_TAG = 'M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 7.5h.01';
  var IC_SIZE = 'M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M9 9h.01M15 9h.01M9 15h.01M15 15h.01';
  var MC_CATS = { clothing: 'Clothing', headwear: 'Caps & hats', accessories: 'Accessories', drinkware: 'Cups & bottles' };
  function mcIcon(d) {
    var s = el('span', { class: 'mc-ic', 'aria-hidden': 'true' });
    s.appendChild(svgIcon(d));
    return s;
  }
  function mcMeta(icon, text) { return el('span', null, [mcIcon(icon), text]); }
  function evPill(iso) {
    var p = parts(iso);
    return p.day + ' ' + (MONTHS[Number(p.month) - 1] || '');
  }
  // An event card exactly like the site's: flyer fills it, date pill, meta,
  // "Tickets on sale" tag and action buttons.
  function siteEventCard(o) {
    var bg = o.img
      ? el('div', { class: 'mcard-img', style: "background-image:url('" + o.img + "')" })
      : el('div', { class: 'mcard-img empty', 'aria-hidden': 'true' }, [el('span', { text: o.title })]);
    var meta = [];
    if (o.when) meta.push(mcMeta(IC_CLOCK, fmtTime(o.when)));
    if (o.venue) meta.push(mcMeta(IC_PIN, o.venue));
    var foot = [];
    if (o.pill !== false && o.when) foot.push(el('span', { class: 'mcard-price', text: evPill(o.when) }));
    if (o.primary) foot.push(o.primary);
    var actions = [].concat(foot, o.chips || []);
    return el('article', { class: 'mcard ecard' }, [
      bg,
      el('div', { class: 'mcard-tags' }, o.ticket && o.up !== false ? [el('span', { class: 'mtag new', text: 'Tickets on sale' })] : []),
      el('div', { class: 'mcard-body' }, [
        el('h3', { text: o.title }),
        meta.length ? el('div', { class: 'mcard-meta' }, meta) : null,
        actions.length ? el('div', { class: 'mcard-chips mcard-actions' }, actions) : null
      ])
    ]);
  }
  // A merch card exactly like the shop's: photo or gradient, tags, name,
  // category/sizes and the price pill.
  function siteMerchCard(o) {
    var sold = o.inStock === false;
    var priced = o.priceCents > 0;
    var priceTxt = priced ? '$' + (o.priceCents / 100).toFixed(2).replace(/\.00$/, '') : 'Price on request';
    var meta = [];
    if (o.category && MC_CATS[o.category]) meta.push(mcMeta(IC_TAG, MC_CATS[o.category]));
    meta.push(mcMeta(IC_SIZE, o.sizes && o.sizes.length ? o.sizes.join(' · ') : 'One size'));
    return el('article', { class: 'mcard' + (sold ? ' is-sold' : '') }, [
      o.img ? el('div', { class: 'mcard-img', style: "background-image:url('" + o.img + "')" })
        : el('div', { class: 'mcard-img empty', 'aria-hidden': 'true' }, [el('span', { text: o.name })]),
      el('div', { class: 'mcard-tags' }, sold ? [el('span', { class: 'mtag sold', text: 'Sold out' })] : []),
      el('div', { class: 'mcard-body' }, [
        el('h3', { text: o.name }),
        el('div', { class: 'mcard-meta' }, meta),
        el('div', { class: 'mcard-foot' }, [
          el('span', { class: 'mcard-price' + (priced ? '' : ' soon') }, [el('span', { text: priceTxt })])
        ])
      ])
    ]);
  }

  function matches(e, q, f) {
    if (f === 'up' && !e.up) return false;
    if (f === 'past' && e.up) return false;
    if (q && (e.title + ' ' + e.venue).toLowerCase().indexOf(q) < 0) return false;
    return true;
  }

  // ---------- overview table ----------
  var overviewState = { q: '', f: '' };
  $$('[data-search="overview"]').forEach(function (input) {
    input.addEventListener('input', function () { overviewState.q = input.value.trim().toLowerCase(); renderTable(); });
  });
  $$('[data-filter="overview"]').forEach(function (sel) {
    sel.addEventListener('change', function () { overviewState.f = sel.value; renderTable(); });
  });

  function renderTable() {
    var table = document.querySelector('[data-table="overview"]');
    var wrap = table.parentNode;
    var rows = events.filter(function (e) { return matches(e, overviewState.q, overviewState.f); }).slice(0, 6);
    var old = wrap.parentNode.querySelector('.empty-block');
    if (old) old.remove();
    table.textContent = '';
    if (!rows.length) {
      wrap.hidden = true;
      wrap.parentNode.appendChild(events.length ? emptyEvents('No events match your search.', false) : emptyEvents('No events yet', true));
      return;
    }
    wrap.hidden = false;
    table.appendChild(el('thead', null, [el('tr', null, ['Event', 'Date', 'Time', 'Venue', 'Photos', 'Status', ''].map(function (h) {
      return el('th', { text: h, scope: 'col' });
    }))]));
    var tbody = el('tbody');
    rows.forEach(function (ev) {
      tbody.appendChild(el('tr', null, [
        el('td', null, [el('div', { class: 'ev-cell' }, [
          el('span', { class: 'ev-thumb', style: ev.cover_media_id ? "background-image:url('" + media(ev.cover_media_id, true) + "')" : '' }),
          el('b', { text: ev.title, title: ev.title })
        ])]),
        el('td', { text: fmtDate(ev.starts_at).replace(/ \d{4}$/, ''), title: fmtDate(ev.starts_at) }),
        el('td', { text: fmtTime(ev.starts_at) }),
        el('td', { text: ev.venue || '-', title: ev.venue || '' }),
        el('td', null, [el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: String(ev.photo_count), title: 'Add or manage photos', onclick: function () { openEventPhotos(ev); } })]),
        el('td', null, [el('span', { class: 'status ' + (ev.up ? 'up' : 'past'), text: ev.up ? 'Upcoming' : 'Past' })]),
        el('td', { style: 'text-align:right' }, [eventMenu(ev)])
      ]));
    });
    table.appendChild(tbody);
  }

  // ---------- events page: grid of event cards ----------
  var eventsState = { q: '', f: '' };
  $('eventSearch').addEventListener('input', function () { eventsState.q = this.value.trim().toLowerCase(); renderEventGrid(); });

  function renderEventGrid() {
    var grid = $('eventGrid');
    grid.textContent = '';
    var list = events.filter(function (e) { return matches(e, eventsState.q, eventsState.f); });
    if (!list.length) {
      grid.appendChild(events.length ? emptyEvents('No events match.', false) : emptyEvents('No events yet', true));
      return;
    }
    list.forEach(function (ev) {
      var editing = $('evId').value === String(ev.id);
      var card = siteEventCard({
        title: ev.title, when: ev.starts_at, venue: ev.venue,
        img: ev.cover_media_id ? media(ev.cover_media_id, true) : '',
        ticket: !!ev.ticket_url, up: ev.up,
        primary: el('button', { class: 'mcard-btn', type: 'button', text: 'Edit', onclick: function () { openEventForm(ev); } }),
        chips: [
          el('button', { class: 'mcard-chip', type: 'button', text: 'Photos', onclick: function () { openEventPhotos(ev); } }),
          eventMenu(ev, true)
        ]
      });
      card.classList.add('ev-admin-card');
      if (editing) card.classList.add('editing');
      grid.appendChild(card);
    });
  }

  // ---------- per-event workspace (drawer) ----------
  // Brought together from records that already exist for one event: its
  // details, ticket types, printed codes, buyers and check-in, photos, money
  // and Google Drive imports. Nothing here is invented, empty parts say so.
  var WS_WORDS = { available: 'Available', reserved: 'Held', sold: 'Sold', used: 'Checked in', void: 'Void' };
  var WS_PLATFORM = { app: 'App', web: 'Website' };
  function wsIcon(d) { var s = svgIcon(d); s.setAttribute('class', 'h-ic'); return s; }
  function wsTile(icon, label, value, foot) {
    return el('div', { class: 'crm-stat' }, [
      el('span', null, [wsIcon(icon), label]),
      el('b', { text: value }),
      el('small', { text: foot || '-' })
    ]);
  }
  function wsLine(label, value) {
    return el('div', { class: 'ops-row' }, [
      el('span', { class: 'ops-row-name', text: label }),
      el('b', { text: value })
    ]);
  }
  function wsCard(icon, title, children, aside) {
    return el('div', { class: 'card', style: 'margin-top:14px' }, [
      el('div', { class: 'card-row wrap' }, [el('h3', null, [wsIcon(icon), title]), aside || null]),
      el('div', null, children)
    ]);
  }
  function wsEmpty(text) { return el('p', { class: 'empty', text: text }); }

  function openEventWorkspace(ev) {
    openDrawer('eventWorkDrawer');
    $('eventWorkTitle').textContent = ev.title;
    $('eventWorkSub').textContent = 'Everything about this event, read from your real records.';
    var body = $('eventWorkBody');
    body.textContent = '';
    body.appendChild(el('p', { class: 'hint', text: 'Loading…' }));
    get('/api/admin/events/' + ev.id + '/workspace').then(renderEventWorkspace).catch(function (err) {
      body.textContent = '';
      body.appendChild(wsEmpty(err.message));
    });
  }
  // Re-read the same event (used after a check-in, so the numbers stay true).
  function refreshEventWorkspace(ev) {
    return get('/api/admin/events/' + ev.id + '/workspace').then(renderEventWorkspace).catch(function (err) { toast(err.message); });
  }

  function renderEventWorkspace(d) {
    var body = $('eventWorkBody');
    var ev = d.event || {}, s = d.stock || {}, m = d.money || {}, words = d.words || WS_WORDS;
    body.textContent = '';
    $('eventWorkTitle').textContent = ev.title || 'Event';
    $('eventWorkSub').textContent = (ev.starts_at ? fmtLong(ev.starts_at) : 'No date set') + (ev.venue ? ' · ' + ev.venue : '');

    var sold = (s.sold || 0) + (s.used || 0);
    var printed = sold + (s.reserved || 0) + (s.available || 0) + (s.void || 0);

    // --- summary ---
    body.appendChild(el('div', { class: 'crm-stats' }, [
      wsTile('M4 7h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4z', 'Tickets sold', n(sold), plural(s.reserved || 0, 'held') + ' · ' + plural(printed, 'code') + ' printed'),
      wsTile('M20 6 9 17l-5-5', 'Checked in', n(s.used || 0), sold ? Math.round(((s.used || 0) / sold) * 100) + '% of sold' : 'nothing sold yet'),
      wsTile('M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6', 'Ticket sales', dollars(Number(m.sales_cents || 0)), plural(m.orders || 0, 'order') + ' with codes'),
      wsTile('M4 16l5-6 4 3 7-8', 'Photos', n(ev.photo_count || 0), ev.flyer_count ? plural(ev.flyer_count, 'flyer') : 'no flyers')
    ]));

    // --- details ---
    var detailRows = [
      wsLine('Date & time', ev.starts_at ? fmtLong(ev.starts_at) + ' at ' + fmtTime(ev.starts_at) : 'Not set'),
    ];
    if (ev.ends_at) detailRows.push(wsLine('Ends', fmtLong(ev.ends_at) + ' at ' + fmtTime(ev.ends_at)));
    detailRows.push(wsLine('Venue', ev.venue || 'Not set'));
    detailRows.push(wsLine('Status', ev.upcoming ? 'Upcoming' : 'Past'));
    detailRows.push(wsLine('Added', ev.created_at ? fmtDate(ev.created_at) : '-'));
    body.appendChild(wsCard('M4 5h16v14H4zM8 3v4M16 3v4M4 10h16', 'Details', [
      el('div', null, detailRows),
      el('p', { class: 'hint', text: ev.description || 'No description yet.' }),
      el('div', { class: 'btn-row', style: 'margin-top:12px' }, [
        el('a', { class: 'btn btn-light btn-sm', href: '/events/' + ev.id, target: '_blank', rel: 'noopener', text: 'See it on the website' }),
        el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Edit event', onclick: function () { closeDrawers(); openEventForm(ev); } }),
        el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Manage photos', onclick: function () { closeDrawers(); openEventPhotos(ev); } })
      ])
    ]));

    // --- ticketing (types / single price) ---
    var tickKids = [];
    if ((d.tiers || []).length) {
      d.tiers.forEach(function (t) {
        tickKids.push(wsLine(t.name + (t.note ? ' · ' + t.note : '') + (t.active === false ? ' (off)' : ''),
          dollars(t.price_cents) + ' · ' + (t.left || 0) + ' left · ' + (t.sold || 0) + ' sold'));
      });
    } else if (ev.ticket_price_cents > 0) {
      tickKids.push(wsLine('Single price · ' + (s.available || 0) + ' left', dollars(ev.ticket_price_cents)));
    } else {
      tickKids.push(wsEmpty('Tickets are not sold on this website for this event.'));
    }
    if (ev.ticket_url) tickKids.push(el('p', { class: 'hint' }, ['Ticket page: ', el('a', { href: ev.ticket_url, target: '_blank', rel: 'noopener', text: ev.ticket_url })]));
    if (ev.tables_url) tickKids.push(el('p', { class: 'hint' }, ['Table bookings: ', el('a', { href: ev.tables_url, target: '_blank', rel: 'noopener', text: ev.tables_url })]));
    body.appendChild(wsCard('M4 7h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4zM14 7v12', 'Ticketing', tickKids));

    // --- ticket codes & check-in ---
    var codes = d.tickets || [];
    var codeKids = [
      el('div', { class: 'btn-row', style: 'margin-bottom:10px' }, [
        el('span', { class: 'chip', text: (s.available || 0) + ' available' }),
        el('span', { class: 'chip', text: (s.reserved || 0) + ' held' }),
        el('span', { class: 'chip', text: (s.sold || 0) + ' sold' }),
        el('span', { class: 'chip', text: (s.used || 0) + ' checked in' }),
        el('span', { class: 'chip', text: (s.void || 0) + ' void' })
      ])
    ];
    if (!codes.length) {
      codeKids.push(wsEmpty('No ticket codes for this event yet. Print some under Events → Tickets.'));
    } else {
      var bodyRows = codes.slice(0, 100).map(function (t) {
        var action = null;
        if (t.status === 'used') action = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Undo', onclick: function () { wsSet(t.id, 'available', ev); } });
        else if (t.status === 'sold' || t.status === 'reserved') action = el('button', { class: 'btn btn-green btn-sm', type: 'button', text: 'Check in', onclick: function () { wsSet(t.id, 'used', ev); } });
        return el('tr', null, [
          el('td', null, [el('code', { text: t.code })]),
          el('td', { text: t.tier_name || '-' }),
          el('td', { text: t.buyer_name || 'Not sold yet' }),
          el('td', { text: WS_PLATFORM[t.channel] || '-' }),
          el('td', null, [el('span', { class: 'tk-status ' + t.status, text: words[t.status] || t.status })]),
          el('td', { text: t.used_at ? 'In ' + fmtDate(t.used_at) : (t.sold_at ? 'Sold ' + fmtDate(t.sold_at) : '-') }),
          el('td', { style: 'text-align:right' }, [action])
        ]);
      });
      codeKids.push(el('div', { class: 'table-wrap' }, [el('table', { class: 'table' }, [
        el('thead', null, [el('tr', null, ['Code', 'Type', 'Buyer', 'Platform', 'Status', 'When', ''].map(function (h) { return el('th', { text: h }); }))]),
        el('tbody', null, bodyRows)
      ])]));
      if (codes.length > 100) codeKids.push(el('p', { class: 'hint', text: 'Showing the newest 100 of ' + codes.length + ' codes.' }));
    }
    body.appendChild(wsCard('M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11', 'Ticket codes & check-in', codeKids, el('span', { class: 'chip', text: plural(codes.length, 'code') })));

    // --- attendees (one row per order) ---
    var orders = {};
    codes.forEach(function (t) {
      if (!t.order_ref) return;
      var o = orders[t.order_ref] || (orders[t.order_ref] = { ref: t.order_ref, name: t.buyer_name, phone: t.buyer_phone, email: t.buyer_email, channel: t.channel, codes: 0, used: 0 });
      o.codes += 1;
      if (t.status === 'used') o.used += 1;
    });
    var orderList = Object.keys(orders).map(function (k) { return orders[k]; });
    var attendKids = [];
    if (!orderList.length) {
      attendKids.push(wsEmpty('No one has bought a ticket here yet. Buyers appear as their orders come in.'));
    } else {
      attendKids.push(el('div', { class: 'table-wrap' }, [el('table', { class: 'table' }, [
        el('thead', null, [el('tr', null, ['Person', 'Contact', 'Platform', 'Order', 'Tickets', 'Checked in'].map(function (h) { return el('th', { text: h }); }))]),
        el('tbody', null, orderList.map(function (o) {
          return el('tr', null, [
            el('td', { text: o.name || '-' }),
            el('td', { text: [o.phone, o.email].filter(Boolean).join(' · ') || '-' }),
            el('td', { text: WS_PLATFORM[o.channel] || '-' }),
            el('td', null, [el('code', { text: o.ref })]),
            el('td', { text: String(o.codes) }),
            el('td', { text: o.used + ' of ' + o.codes })
          ]);
        }))
      ])]));
    }
    body.appendChild(wsCard('M4 21a8 8 0 0 1 16 0M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z', 'Attendees', attendKids, el('span', { class: 'chip', text: plural(orderList.length, 'order') })));

    // --- money ---
    body.appendChild(wsCard('M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6', 'Revenue', [
      wsLine('Tickets sold here', dollars(Number(m.sales_cents || 0))),
      wsLine('Value checked in', dollars(Number(m.checked_cents || 0))),
      wsLine('Paid in the app', dollars(Number(m.app_cents || 0))),
      wsLine('Paid on the website', dollars(Number(m.web_cents || 0))),
      el('p', { class: 'hint', text: 'Counted from codes you sold on this website or the app. Money taken by Megaticket or another ticket site is reported by them, not here.' })
    ]));

    // --- photos ---
    var photos = d.media || [];
    var photoKids = [];
    if (!photos.length) {
      photoKids.push(wsEmpty('No photos for this event yet.'));
    } else {
      photoKids.push(el('div', { class: 'photo-grid' }, photos.map(function (p) {
        return el('button', { type: 'button', class: 'ph', style: 'padding:0; border:0; cursor:pointer', title: 'Open this event\'s photos', onclick: function () { closeDrawers(); openEventPhotos(ev); } },
          [el('span', { class: 'ph-img', style: "background-image:url('" + media(p.id, true) + "')" })]);
      })));
    }
    photoKids.push(el('div', { class: 'btn-row', style: 'margin-top:12px' }, [
      el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Add or manage photos', onclick: function () { closeDrawers(); openEventPhotos(ev); } })
    ]));
    body.appendChild(wsCard('M3 5h18v14H3zM3 15l5-5 4 4 3-3 6 6', 'Photos', photoKids, el('span', { class: 'chip', text: plural(ev.photo_count || 0, 'photo') })));

    // --- Google Drive ---
    var driveKids = [];
    if (!ev.drive_folder) {
      driveKids.push(wsEmpty('Not linked to a Google Drive folder.'));
      driveKids.push(el('div', { class: 'btn-row' }, [el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Add from Google Drive', onclick: function () { closeDrawers(); openDrive(ev); } })]));
    } else {
      driveKids.push(wsLine('Folder', ev.drive_name || 'Linked folder'));
      driveKids.push(wsLine('Last checked', ev.drive_synced_at ? fmtDate(ev.drive_synced_at) + ' at ' + fmtTime(ev.drive_synced_at) : 'Not yet'));
      var syncBtn = el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Check for new photos now' });
      syncBtn.addEventListener('click', function () {
        busy(syncBtn, true, 'Checking…');
        call('POST', '/api/admin/events/' + ev.id + '/drive/sync').then(function () {
          toast('Checking the folder. New photos appear here in a moment.');
          watchImports(function () { refreshEventWorkspace(ev); });
        }).catch(function (err) { toast(err.message); }).then(function () { busy(syncBtn, false); });
      });
      driveKids.push(el('div', { class: 'btn-row', style: 'margin-top:10px' }, [syncBtn]));
      if ((d.drive || []).length) {
        driveKids.push(el('h3', { class: 'ops-h3', text: 'Recent imports' }));
        d.drive.forEach(function (r) {
          var detail = (r.added || 0) + ' added' + (r.skipped ? ' · ' + r.skipped + ' already there' : '') + (r.failed ? ' · ' + r.failed + ' failed' : '') + (r.created_at ? ' · ' + fmtDate(r.created_at) : '');
          driveKids.push(wsLine('#' + r.id + ' · ' + (r.status || 'done'), detail));
        });
      }
    }
    body.appendChild(wsCard('M8 3h8l6 10-4 7H6l-4-7zM8 3l6 10M16 3 10 13M2 13h20', 'Google Drive', driveKids));
  }
  // Check a code in or out from the workspace, then redraw it.
  function wsSet(id, status, ev) {
    call('POST', '/api/admin/tickets/' + id + '/status', { status: status }).then(function () {
      toast(status === 'used' ? 'Checked in' : 'Ticket updated');
      refreshEventWorkspace(ev);
    }).catch(function (err) { toast(err.message); });
  }

  function deleteEvent(ev) {
    if (!RnbUI.sure('Delete "' + ev.title + '" and all of its photos? This cannot be undone.')) return;
    call('DELETE', '/api/admin/events/' + ev.id).then(function () {
      toast('Event deleted');
      if (currentEvent && currentEvent.id === ev.id) closeDrawers();
      if ($('evId').value === String(ev.id)) resetEventForm();
      loadAll();
    }).catch(function (err) { RnbUI.toast(err.message, 'bad'); });
  }

  // ---------- event photos drop zone (in the event form) ----------
  // Big drag-and-drop area above the flyer boxes: drops pictures straight into
  // the event's album. Needs a saved event first, a new one has no id yet.
  var evPhotoDrop = $('evPhotoDrop'), evPhotoInput = $('evPhotoInput'), evPhotoMsg = $('evPhotoMsg');
  function evPhotoFiles(files) {
    var id = $('evId').value;
    if (!id) { say(evPhotoMsg, 'Save the event first, then drop its photos here.', false); return; }
    var ev = events.filter(function (e) { return String(e.id) === String(id); })[0];
    if (!ev) { say(evPhotoMsg, 'Save the event first, then drop its photos here.', false); return; }
    say(evPhotoMsg, '');
    uploadInBatches(files, { category: 'event', event_id: id }, evPhotoDrop).then(function (n) {
      say(evPhotoMsg, n + (n === 1 ? ' photo' : ' photos') + ' added to "' + ev.title + '".', true);
      toast(plural(n, 'photo') + ' added to ' + ev.title);
      loadAll();
    }).catch(function (err) { say(evPhotoMsg, err.message, false); });
  }
  if (evPhotoDrop && evPhotoInput) {
    evPhotoDrop.addEventListener('click', function () { if ($('evId').value) evPhotoInput.click(); });
    evPhotoInput.addEventListener('change', function () { evPhotoFiles(this.files); this.value = ''; });
    ['dragover', 'dragenter'].forEach(function (t) { evPhotoDrop.addEventListener(t, function (e) { e.preventDefault(); evPhotoDrop.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (t) { evPhotoDrop.addEventListener(t, function (e) { e.preventDefault(); evPhotoDrop.classList.remove('over'); }); });
    evPhotoDrop.addEventListener('drop', function (e) { evPhotoFiles(e.dataTransfer.files); });
  }

  // ---------- drawer (event photos) ----------
  var lastFocus = null;
  function openDrawer(id) {
    closeMenu();
    lastFocus = document.activeElement;
    $('drawerBackdrop').hidden = false;
    var d = $(id);
    d.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(function () { d.classList.add('open'); });
    document.body.style.overflow = 'hidden';
  }
  function closeDrawers() {
    $$('.drawer.open').forEach(function (d) { d.classList.remove('open'); d.setAttribute('aria-hidden', 'true'); });
    $('drawerBackdrop').hidden = true;
    document.body.style.overflow = '';
    currentEvent = null;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  $('drawerBackdrop').addEventListener('click', closeDrawers);
  $$('[data-close]').forEach(function (b) { b.addEventListener('click', closeDrawers); });

  // ---------- add / edit event (left-hand form on the Events page) ----------
  function resetEventForm() {
    $('eventForm').reset();
    $('evMsg').hidden = true;
    $('evId').value = '';
    $('eventFormTitle').textContent = 'Add an event';
    $('evSubmit').textContent = 'Add event';
    $('evCancel').hidden = true;
    $('evPosterName').textContent = 'Drop a photo here or click to choose';
    $('posterPreview').style.backgroundImage = '';
    setEvPosterUrl('');
    flyerState = { tickets: null, tables: null };
    $$('.flyer-drop[data-flyer]').forEach(function (box) { showFlyer(box, null); });
    updateEvPreview();
    renderEventGrid();
  }
  // Tickets and tables flyers: id of the saved one, and what to do on save.
  var flyerState = { tickets: null, tables: null }, flyerRemove = {};
  function showFlyer(box, src, name) {
    box.querySelector('.poster-preview').style.backgroundImage = src ? "url('" + src + "')" : '';
    box.querySelector('small').textContent = name || (src ? 'Change' : 'Choose');
    box.querySelector('.flyer-x').hidden = !src;
  }
  $$('.flyer-drop[data-flyer]').forEach(function (box) {
    var kind = box.dataset.flyer, input = box.querySelector('input');
    input.addEventListener('change', function () {
      var f = input.files[0];
      if (!f) return;
      flyerRemove[kind] = false;
      showFlyer(box, URL.createObjectURL(f), f.name);
    });
    box.querySelector('.flyer-x').addEventListener('click', function (e) {
      e.preventDefault();
      input.value = '';
      flyerRemove[kind] = !!flyerState[kind];
      showFlyer(box, null);
    });
  });
  // Drag a photo straight onto a flyer box: it lands in that flyer's picker.
  function dropFilesOn(input, files) {
    if (!files || !files.length) return;
    try {
      var dt = new DataTransfer();
      Array.prototype.forEach.call(files, function (f) { if (/^image\//.test(f.type)) dt.items.add(f); });
      if (dt.files.length) input.files = dt.files;
    } catch (e) { /* older browsers: fall back to the file picker */ }
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  $$('.flyer-drop[data-drop]').forEach(function (box) {
    var input = box.querySelector('input[type=file]');
    ['dragenter', 'dragover'].forEach(function (ev) {
      box.addEventListener(ev, function (e) { e.preventDefault(); box.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      box.addEventListener(ev, function (e) { e.preventDefault(); box.classList.remove('drag'); });
    });
    box.addEventListener('drop', function (e) {
      var files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) dropFilesOn(input, files);
    });
  });
  $('evCancel').addEventListener('click', resetEventForm);

  // ---------- live previews beside the forms ----------
  var evPosterUrl = '';
  function setEvPosterUrl(u) {
    if (evPosterUrl && evPosterUrl.indexOf('blob:') === 0) URL.revokeObjectURL(evPosterUrl);
    evPosterUrl = u || '';
  }
  // The form asks for a date and two times; the server wants full
  // "YYYY-MM-DDTHH:MM" values. An end time earlier than the start counts as
  // the next day (events that run past midnight).
  function evTimes() {
    var d = $('evDate').value, s = $('evStart').value, e = $('evEnd').value;
    if (!d || !s) return { starts: '', ends: '' };
    var starts = d + 'T' + s;
    var ends = '';
    if (e) {
      var endDate = d;
      if (e <= s) {
        var dt = new Date(d + 'T' + s + ':00');
        dt.setDate(dt.getDate() + 1);
        endDate = dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate());
      }
      ends = endDate + 'T' + e;
    }
    return { starts: starts, ends: ends };
  }
  function updateEvPreview() {
    var box = $('evPreview');
    if (!box) return;
    box.textContent = '';
    var title = $('evTitle').value.trim() || 'Event name';
    var start = evTimes().starts;
    var venue = $('evVenue').value.trim();
    var ticket = $('evTicket').value.trim();
    box.appendChild(siteEventCard({
      title: title,
      when: start ? start + ':00+02:00' : null,
      venue: venue,
      img: evPosterUrl || '',
      ticket: !!ticket,
      primary: el('span', { class: 'mcard-btn', text: 'See details' })
    }));
  }
  ['evTitle', 'evDate', 'evStart', 'evEnd', 'evVenue', 'evTicket', 'evTables', 'evDesc'].forEach(function (id) {
    $(id).addEventListener('input', updateEvPreview);
    $(id).addEventListener('change', updateEvPreview);
  });
  updateEvPreview();

  // Merch preview: the item as it will look in the shop grid.
  var pfPhotoUrls = [], pfEditPhoto = '', pfSavedPhotos = [], pfThumbUrls = [];
  function pfThumb(url, label, onRemove) {
    return el('span', { class: 'pf-thumb', title: label || '', style: "background-image:url('" + url + "')" }, [
      el('button', { type: 'button', class: 'pf-thumb-x', 'aria-label': 'Remove photo', text: '×', onclick: function (e) { e.stopPropagation(); onRemove(); } })
    ]);
  }
  // The photo strip above the item name: saved photos first (with delete),
  // then the files picked for upload, then a "+" tile that opens the picker.
  function renderPfPhotos() {
    var box = $('pfPhotos');
    if (!box) return;
    pfThumbUrls.forEach(function (u) { if (u.indexOf('blob:') === 0) URL.revokeObjectURL(u); });
    pfThumbUrls = [];
    box.textContent = '';
    pfSavedPhotos.forEach(function (mid) {
      box.appendChild(pfThumb(media(mid, true), 'Saved photo', function () {
        if (!RnbUI.sure('Remove this photo?')) return;
        call('DELETE', '/api/admin/shop/products/' + $('pfId').value + '/photos/' + mid)
          .then(function () { pfSavedPhotos.splice(pfSavedPhotos.indexOf(mid), 1); renderPfPhotos(); loadShop(); })
          .catch(function (err) { toast(err.message); });
      }));
    });
    Array.prototype.forEach.call($('pfFiles').files || [], function (f, i) {
      var u = URL.createObjectURL(f);
      pfThumbUrls.push(u);
      box.appendChild(pfThumb(u, f.name, function () {
        var dt = new DataTransfer(), files = $('pfFiles').files;
        Array.prototype.forEach.call(files, function (ff, j) { if (j !== i) dt.items.add(ff); });
        $('pfFiles').files = dt.files;
        $('pfFiles').dispatchEvent(new Event('change', { bubbles: true }));
      }));
    });
    var add = el('button', { type: 'button', class: 'pf-add', 'aria-label': 'Add photos', text: '+' });
    add.addEventListener('click', function () { $('pfFiles').click(); });
    box.appendChild(add);
  }
  function setPfPhotoUrls(files) {
    pfPhotoUrls.forEach(function (u) { if (u.indexOf('blob:') === 0) URL.revokeObjectURL(u); });
    pfPhotoUrls = Array.prototype.map.call(files || [], function (f) { return URL.createObjectURL(f); });
  }
  function updatePfPreview() {
    var box = $('pfPreview');
    if (!box) return;
    box.textContent = '';
    var name = $('pfName').value.trim() || 'Item name';
    var price = $('pfPrice').value.trim();
    var cents = Math.round(parseFloat(price) * 100) || 0;
    var sizes = $('pfSizes').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    var img = pfPhotoUrls[0] || pfEditPhoto;
    box.appendChild(siteMerchCard({
      name: name, img: img, category: $('pfCategory').value, sizes: sizes,
      priceCents: cents, inStock: $('pfStock').checked
    }));
  }
  $('productForm').addEventListener('input', updatePfPreview);
  $('productForm').addEventListener('change', updatePfPreview);
  $('pfFiles').addEventListener('change', function () { setPfPhotoUrls(this.files); updatePfPreview(); renderPfPhotos(); });
  updatePfPreview();

  function openEventForm(ev) {
    goTo('events');
    resetEventForm();
    if (ev) {
      $('evId').value = ev.id;
      $('eventFormTitle').textContent = 'Edit event';
      $('evSubmit').textContent = 'Save changes';
      $('evCancel').hidden = false;
      $('evTitle').value = ev.title;
      var sp = parts(ev.starts_at), ep = ev.ends_at ? parts(ev.ends_at) : null;
      $('evDate').value = sp.year + '-' + sp.month + '-' + sp.day;
      $('evStart').value = sp.hour + ':' + sp.minute;
      $('evEnd').value = ep ? ep.hour + ':' + ep.minute : '';
      $('evVenue').value = ev.venue;
      $('evTicket').value = ev.ticket_url;
      $('evTables').value = ev.tables_url || '';
      $('evDoor').value = ev.door_options || '';
      $('evDesc').value = ev.description;
      if (ev.cover_media_id) {
        $('evPosterName').textContent = 'Change';
        $('posterPreview').style.backgroundImage = "url('" + media(ev.cover_media_id, true) + "')";
        setEvPosterUrl(media(ev.cover_media_id, true));
      } else setEvPosterUrl('');
      flyerState = { tickets: ev.tickets_flyer_id || null, tables: ev.tables_flyer_id || null };
      flyerRemove = {};
      $$('.flyer-drop[data-flyer]').forEach(function (box) {
        var fid = flyerState[box.dataset.flyer];
        showFlyer(box, fid ? media(fid, true) : null);
      });
      renderEventGrid();
    }
    updateEvPreview();
    $('eventForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(function () { $('evTitle').focus({ preventScroll: true }); }, 300);
  }

  $('evPoster').addEventListener('change', function () {
    var f = this.files[0];
    if (!f) return;
    $('evPosterName').textContent = f.name;
    setEvPosterUrl(URL.createObjectURL(f));
    $('posterPreview').style.backgroundImage = "url('" + evPosterUrl + "')";
    updateEvPreview();
  });

  $('eventForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('evSubmit');
    var id = $('evId').value;
    var times = evTimes();
    var body = {
      title: $('evTitle').value, starts_at: times.starts, ends_at: times.ends, venue: $('evVenue').value,
      ticket_url: $('evTicket').value, tables_url: $('evTables').value, door_options: $('evDoor').value, description: $('evDesc').value
    };
    var flyerFiles = { tickets: $('evFlyerTickets').files[0], tables: $('evFlyerTables').files[0] };
    var removeNow = Object.assign({}, flyerRemove);
    var poster = $('evPoster').files[0];
    busy(btn, true);
    var updatedExisting = false;
    var save = id ? call('PUT', '/api/admin/events/' + id, body).then(function () { return id; })
      : call('POST', '/api/admin/events', body).then(function (r) { return r.id; }, function (err) {
        // Probably the same night as an event already on the website: ask before making a copy.
        if (!(err.status === 409 && err.data && err.data.duplicate)) throw err;
        return askDuplicate(err.data.duplicate, body).then(function (choice) {
          if (choice === 'update') {
            updatedExisting = true;
            return call('PUT', '/api/admin/events/' + err.data.duplicate.id, body).then(function () { return err.data.duplicate.id; });
          }
          if (choice === 'create') return call('POST', '/api/admin/events', Object.assign({}, body, { force: true })).then(function (r) { return r.id; });
          throw Object.assign(new Error('Nothing was saved.'), { cancelled: true });
        });
      });
    save.then(function (eventId) {
      if (!poster) return eventId;
      btn.textContent = 'Uploading poster…';
      var fd = new FormData();
      fd.append('category', 'event');
      fd.append('event_id', eventId);
      fd.append('cover', '1');
      fd.append('photos', poster);
      return call('POST', '/api/admin/photos', fd).then(function () { return eventId; });
    }).then(function (eventId) {
      // Flyers, one after the other.
      return ['tickets', 'tables'].reduce(function (p, kind) {
        return p.then(function () {
          if (flyerFiles[kind]) {
            btn.textContent = 'Uploading the ' + kind + ' flyer…';
            var fd = new FormData();
            fd.append('photo', flyerFiles[kind]);
            return call('POST', '/api/admin/events/' + eventId + '/flyers/' + kind, fd);
          }
          if (removeNow[kind]) return call('DELETE', '/api/admin/events/' + eventId + '/flyers/' + kind);
        });
      }, Promise.resolve());
    }).then(function () {
      busy(btn, false);
      resetEventForm();
      toast(id || updatedExisting ? 'Event updated' : 'Event added. It is live on the website.');
      return loadAll();
    }).catch(function (err) {
      busy(btn, false);
      if (err.cancelled) return; // the admin chose to go back and check
      say($('evMsg'), err.message, false);
      loadAll();
    });
  });

  // "This event may already exist" - update the existing one, add a new one anyway, or go back.
  function askDuplicate(dup, typed) {
    return new Promise(function (resolve) {
      var last = document.activeElement;
      var wrap = el('div', { class: 'dup-backdrop', role: 'presentation' });
      function done(choice) {
        document.removeEventListener('keydown', onKey);
        wrap.remove();
        if (last && last.focus) last.focus();
        resolve(choice);
      }
      function onKey(e) { if (e.key === 'Escape') done('cancel'); }
      var update = el('button', { class: 'btn btn-dark btn-block', type: 'button', text: 'Update the existing event' });
      var create = el('button', { class: 'btn btn-ghost btn-block', type: 'button', text: 'No, it’s a different event - add it' });
      var back = el('button', { class: 'btn btn-ghost btn-block', type: 'button', text: 'Go back' });
      update.addEventListener('click', function () { done('update'); });
      create.addEventListener('click', function () { done('create'); });
      back.addEventListener('click', function () { done('cancel'); });
      var box = el('div', { class: 'dup-dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'dupTitle', 'aria-describedby': 'dupText' }, [
        el('h3', { id: 'dupTitle', text: 'This event may already be on the website' }),
        el('p', { id: 'dupText', class: 'muted', text: 'There is already an event on the same day that looks like this one. Update it instead of adding a second copy?' }),
        el('div', { class: 'dup-compare' }, [
          el('div', {}, [el('small', { text: 'Already on the website' }), el('b', { text: dup.title }),
            el('span', { text: fmtLong(dup.starts_at) + (dup.venue ? ' · ' + dup.venue : '') })]),
          el('div', {}, [el('small', { text: 'What you typed' }), el('b', { text: typed.title || 'Untitled' }),
            el('span', { text: (typed.starts_at ? fmtLong(new Date(typed.starts_at).toISOString()) : '') + (typed.venue ? ' · ' + typed.venue : '') })])
        ]),
        el('p', { class: 'hint', text: 'Updating replaces the existing event’s details with what you typed and keeps its photos.' }),
        el('div', { class: 'dup-actions' }, [update, create, back])
      ]);
      wrap.appendChild(box);
      wrap.addEventListener('click', function (e) { if (e.target === wrap) done('cancel'); });
      document.addEventListener('keydown', onKey);
      document.body.appendChild(wrap);
      update.focus();
    });
  }

  // ---------- event photos / an album's workspace ----------
  // Photos belong to an event, so an event's photos are its album. The drawer
  // is the same one the Events page opens; from the Photos page it also carries
  // the album tools: tick several photos and move, delete, set the cover,
  // download them as a ZIP, or send them to Google Drive.
  var currentEvent = null;
  var albumState = { album: null, sel: false, ids: {} };
  var albumPhotos = [];

  function openEventPhotos(ev) {
    albumState = { album: ev, sel: false, ids: {} };
    $('eventPhotosTitle').textContent = ev.title;
    $('evPhotosMsg').hidden = true;
    $('evPhotosInput').value = '';
    $('evPhotosName').textContent = 'Up to 20 at a time';
    openDrawer('photosDrawer');
    currentEvent = ev;
    loadEventPhotos();
    loadEventDrive(ev);
    renderAlbumTools();
  }

  function refreshAlbum() {
    loadEventPhotos();
    massLoaded = false;
    loadAlbums();
  }

  // The Google Drive box in an event's photos drawer.
  function loadEventDrive(ev) {
    var box = $('evDriveBox');
    box.textContent = '';
    get('/api/admin/events/' + ev.id + '/drive').then(function (d) {
      if (currentEvent !== ev) return;
      if (!d.linked) {
        box.appendChild(el('b', { text: 'Photos in Google Drive?' }));
        box.appendChild(el('p', { text: 'Bring in every photo from a shared Drive folder. Photos added to the folder later come in by themselves.' }));
        box.appendChild(el('div', { class: 'btn-row' }, [el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Add from Google Drive', onclick: function () { openDrive(ev); } })]));
        return;
      }
      box.appendChild(el('b', { text: 'Linked to Google Drive' }));
      box.appendChild(el('p', {}, [
        el('a', { href: d.url, target: '_blank', rel: 'noopener', text: d.name || 'Open the folder', style: 'text-decoration:underline;' }),
        '. New photos in this folder are brought in every few hours' + (d.synced_at ? ' (last checked ' + fmtDate(d.synced_at) + ' at ' + fmtTime(d.synced_at) + ').' : '.')
      ]));
      var syncBtn = el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Check for new photos now' });
      syncBtn.addEventListener('click', function () {
        busy(syncBtn, true, 'Checking…');
        call('POST', '/api/admin/events/' + ev.id + '/drive/sync').then(function () {
          toast('Checking the folder. New photos appear here in a moment.');
          watchImports(function () { loadEventPhotos(); });
        }).catch(function (err) { toast(err.message); }).then(function () { busy(syncBtn, false); });
      });
      var unlink = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Stop linking', title: 'Photos already brought in stay' });
      unlink.addEventListener('click', function () {
        if (!RnbUI.sure('Stop bringing in new photos from this folder? Photos already on the website stay.')) return;
        call('DELETE', '/api/admin/events/' + ev.id + '/drive').then(function () { loadEventDrive(ev); }).catch(function (err) { toast(err.message); });
      });
      box.appendChild(el('div', { class: 'btn-row' }, [syncBtn, unlink]));
    }).catch(function () { /* box stays empty */ });
  }

  function loadEventPhotos() {
    var ev = currentEvent;
    if (!ev) return;
    get('/api/admin/albums/' + ev.id).then(function (data) {
      if (currentEvent !== ev) return;
      albumPhotos = data.photos;
      albumState.album = data.album;
      var grid = $('eventPhotoGrid');
      grid.textContent = '';
      if (!data.photos.length) {
        grid.appendChild(el('p', { class: 'empty', text: 'No photos yet. The first one you upload becomes the cover.' }));
        updateAlbumSelection();
        return;
      }
      data.photos.forEach(function (p) {
        var isCover = data.album.cover_media_id === p.id;
        grid.appendChild(photoTile(p, {
          badge: isCover ? el('span', { class: 'badge', text: 'Cover' }) : null,
          selectable: true,
          checked: !!albumState.ids[p.id],
          onSelect: function (on) { if (on) albumState.ids[p.id] = true; else delete albumState.ids[p.id]; updateAlbumSelection(); },
          onOpen: function () { var i = albumPhotos.indexOf(p); openPhotoViewer(albumPhotos, i < 0 ? 0 : i); },
          extra: isCover ? [] : [el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Make cover', onclick: function () {
            call('POST', '/api/admin/events/' + ev.id + '/cover', { media_id: p.id }).then(function () { toast('Cover updated'); refreshAlbum(); loadAll(); })
              .catch(function (err) { RnbUI.toast(err.message, 'bad'); });
          } })],
          onChange: function () { refreshAlbum(); loadAll(); }
        }));
      });
      updateAlbumSelection();
    }).catch(function (err) { say($('evPhotosMsg'), err.message, false); });
  }

  $('evPhotosInput').addEventListener('change', function () {
    $('evPhotosName').textContent = this.files.length ? plural(this.files.length, 'photo') + ' selected' : 'Up to 20 at a time';
  });

  $('evPhotosUpload').addEventListener('click', function () {
    var files = $('evPhotosInput').files;
    if (!files.length) { say($('evPhotosMsg'), 'Choose photos first.', false); return; }
    uploadInBatches(files, { category: 'event', event_id: currentEvent.id }, this).then(function (n) {
      say($('evPhotosMsg'), plural(n, 'photo') + ' added.', true);
      $('evPhotosInput').value = '';
      $('evPhotosName').textContent = 'Up to 20 at a time';
      refreshAlbum();
      loadAll();
    }).catch(function (err) { say($('evPhotosMsg'), err.message, false); refreshAlbum(); });
  });

  // Uploads a few at a time so phones on slow connections don't time out.
  function uploadInBatches(files, fields, btn) {
    var list = Array.prototype.slice.call(files);
    var done = 0;
    busy(btn, true, 'Uploading…');
    function next() {
      if (done >= list.length) return Promise.resolve(done);
      var batch = list.slice(done, done + 4);
      var fd = new FormData();
      Object.keys(fields).forEach(function (k) { fd.append(k, fields[k]); });
      batch.forEach(function (f) { fd.append('photos', f); });
      btn.textContent = 'Uploading ' + Math.min(done + batch.length, list.length) + ' of ' + list.length + '…';
      return call('POST', '/api/admin/photos', fd).then(function () { done += batch.length; return next(); });
    }
    return next().then(function (n) { busy(btn, false); return n; }, function (err) { busy(btn, false); throw err; });
  }

  // Asks the person to pick one file, then calls done(file).
  function pickFile(accept, done) {
    var input = el('input', { type: 'file', accept: accept, style: 'display:none' });
    input.addEventListener('change', function () { if (input.files[0]) done(input.files[0]); input.remove(); });
    document.body.appendChild(input);
    input.click();
  }

  function replacePhoto(id, accept, btn, after) {
    pickFile(accept, function (file) {
      var fd = new FormData();
      fd.append('file', file);
      if (btn) { btn.disabled = true; btn.textContent = 'Uploading…'; }
      call('POST', '/api/admin/photos/' + id + '/replace', fd).then(function (r) {
        toast(r && r.compressing ? 'Video replaced. It is being made smaller in the background.' : 'Photo replaced');
        after();
      }).catch(function (err) {
        RnbUI.toast(err.message, 'bad');
        if (btn) { btn.disabled = false; btn.textContent = 'Replace'; }
      });
    });
  }

  // One photo in a grid: its picture (tap to view full screen), a caption you
  // can edit, and buttons to replace or delete it. With opts.selectable it also
  // carries a tick box for the album's bulk actions.
  function photoTile(p, opts) {
    opts = opts || {};
    var caption = el('input', { type: 'text', value: p.caption || '', maxlength: '200', placeholder: 'Add a caption', 'aria-label': 'Caption' });
    var save = el('button', { class: 'btn btn-dark btn-sm', type: 'button', text: 'Save', hidden: true, onclick: function () {
      call('PUT', '/api/admin/photos/' + p.id, { caption: caption.value }).then(function () { save.hidden = true; p.caption = caption.value; toast('Caption saved'); })
        .catch(function (err) { RnbUI.toast(err.message, 'bad'); });
    } });
    caption.addEventListener('input', function () { save.hidden = caption.value === (p.caption || ''); });
    caption.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); if (!save.hidden) save.click(); } });
    var replaceBtn = el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Replace' });
    replaceBtn.addEventListener('click', function () { replacePhoto(p.id, 'image/*', replaceBtn, opts.onChange); });
    var check = null;
    if (opts.selectable) {
      check = el('input', { type: 'checkbox', class: 'sel-check', 'aria-label': 'Select this photo' });
      check.checked = !!opts.checked;
      check.addEventListener('change', function () { opts.onSelect(check.checked); });
      check.addEventListener('click', function (e) { e.stopPropagation(); });
    }
    var img = el('a', { class: 'ph-img', href: media(p.id), target: '_blank', rel: 'noopener', style: "background-image:url('" + media(p.id, true) + "')", 'aria-label': 'Open full size photo' }, [
      opts.badge || null,
      check
    ]);
    if (opts.onOpen) {
      img.removeAttribute('target');
      img.removeAttribute('rel');
      img.addEventListener('click', function (e) { e.preventDefault(); opts.onOpen(); });
    }
    return el('div', { class: 'ph', 'data-id': p.id }, [
      img,
      el('div', { class: 'ph-body' }, [
        p.event_title ? el('small', { text: p.event_title }) : null,
        caption,
        el('div', { class: 'ph-btns' }, (opts.extra || []).concat([
          save,
          replaceBtn,
          el('button', { class: 'btn btn-danger btn-sm', type: 'button', text: 'Delete', onclick: function () {
            if (!RnbUI.sure('Delete this photo from the website?')) return;
            call('DELETE', '/api/admin/photos/' + p.id).then(function () { toast('Photo deleted'); opts.onChange(); }).catch(function (err) { RnbUI.toast(err.message, 'bad'); });
          } })
        ]))
      ])
    ]);
  }

  function segment(id, onChange) {
    var seg = $(id);
    seg.querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () {
        seg.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); });
        onChange(b.dataset.val);
      });
    });
  }
  segment('eventFilterSeg', function (v) { eventsState.f = v; renderEventGrid(); });

  // ---------- website picture spots (up to 5 photos each) ----------
  var slotData = { max: 5, slots: [] };
  var VIDEO_TYPES = 'image/*,video/mp4,video/webm,video/quicktime';

  function loadSlots() {
    return get('/api/admin/slots').then(function (d) {
      slotData = d;
      renderSlots();
    }).catch(function (err) { toast(err.message); });
  }
  function slotByKey(key) { return slotData.slots.filter(function (s) { return s.key === key; })[0]; }
  function slotLabel(key) { var s = slotByKey(key); return s ? s.label : 'Website'; }

  function afterSlotChange() { loadSlots().then(function () { if (tx.frame) txReloadFrame(); }); refreshStats(); }

  function slotCard(slot, opts) {
    opts = opts || {};
    var max = slotData.max;
    var n = slot.items.length;
    var tiles = slot.items.map(function (item, i) {
      var isVideo = /^video\//.test(item.mime);
      var preview = isVideo
        ? el('video', { class: 'slot-media', src: media(item.id), muted: true, playsinline: true, preload: 'metadata' })
        : el('span', { class: 'slot-media', style: "background-image:url('" + media(item.id, true) + "')" });
      if (isVideo) preview.muted = true;
      // Icon + word; on small tiles only the icon shows (the word stays as its label).
      var replaceBtn = el('button', { type: 'button', class: 'slot-btn', title: 'Replace', 'aria-label': 'Replace this ' + (isVideo ? 'video' : 'photo') },
        [svgIcon('M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7'), el('span', { text: 'Replace' })]);
      replaceBtn.addEventListener('click', function () { replacePhoto(item.id, slot.video ? VIDEO_TYPES : 'image/*', replaceBtn, afterSlotChange); });
      var deleteBtn = el('button', { type: 'button', class: 'slot-btn danger', title: 'Delete', 'aria-label': 'Delete this ' + (isVideo ? 'video' : 'photo') },
        [svgIcon('M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13'), el('span', { text: 'Delete' })]);
      deleteBtn.addEventListener('click', function () {
        if (!RnbUI.sure('Remove this ' + (isVideo ? 'video' : 'photo') + ' from "' + slot.label + '"?')) return;
        call('DELETE', '/api/admin/photos/' + item.id).then(function () { toast('Removed'); afterSlotChange(); }).catch(function (err) { RnbUI.toast(err.message, 'bad'); });
      });
      return el('div', { class: 'slot-tile' }, [
        preview,
        el('span', { class: 'slot-n', text: isVideo ? 'Video' : String(i + 1) }),
        el('div', { class: 'slot-actions' }, [replaceBtn, deleteBtn])
      ]);
    });
    if (n < max) {
      var input = el('input', { type: 'file', accept: slot.video ? VIDEO_TYPES : 'image/*', multiple: true });
      var addLabel = el('b', { text: '+ Add photo' + (slot.video ? ' or video' : '') });
      var addTile = el('label', { class: 'slot-tile slot-add' }, [addLabel, el('small', { text: (max - n) + ' of ' + max + ' spaces left' }), input]);
      input.addEventListener('change', function () {
        var files = Array.prototype.slice.call(input.files, 0, max - n);
        if (!files.length) return;
        var fd = new FormData();
        files.forEach(function (f) { fd.append('files', f); });
        addLabel.textContent = 'Uploading…';
        call('POST', '/api/admin/slots/' + slot.key, fd).then(function (r) {
          toast(r.compressing ? 'Video added. It is being made smaller in the background, the website keeps working.' : (files.some(function (f) { return /^video\//.test(f.type); }) ? 'Video added to ' : plural(r.ids.length, 'photo') + ' added to ') + slot.label);
          afterSlotChange();
        }).catch(function (err) { RnbUI.toast(err.message, 'bad'); addLabel.textContent = '+ Add photo'; input.value = ''; });
      });
      tiles.unshift(addTile); // the Add tile comes first; photos follow on its right
    }
    var extra = null;
    if (opts.withWords && /^exp[123]$/.test(slot.key)) {
      var name = slot.key + '_label';
      var word = el('input', { type: 'text', name: name, maxlength: '30', value: settings[name] || '', 'aria-label': 'Word on this card' });
      extra = el('div', { class: 'slot-word' }, [el('label', { text: 'Word on the card' }), word]);
    }
    return el('div', { class: 'slot-card' + (slot.key === 'hero' ? ' slot-wide' : ''), 'data-slot': slot.key }, [
      el('div', { class: 'slot-head' }, [
        el('div', null, [el('b', { text: slot.label }), el('small', { text: slot.where + (slot.video ? '. Photos, or one short video.' : '') })]),
        el('span', { class: 'slot-count' + (n >= max ? ' full' : ''), text: n + ' of ' + max })
      ]),
      extra,
      el('div', { class: 'slot-tiles' }, tiles)
    ]);
  }

  function renderSlots() {
    $$('[data-slots]').forEach(function (box) {
      var want = box.dataset.slots === 'all' ? slotData.slots.map(function (s) { return s.key; }) : box.dataset.slots.split(',');
      var inDetails = !!box.closest('#settingsForm');
      // Keep any word the person is typing on the Experience cards.
      var typed = {};
      box.querySelectorAll('input[name]').forEach(function (i) { typed[i.name] = i.value; });
      box.textContent = '';
      want.forEach(function (key) {
        var s = slotByKey(key);
        if (!s) return;
        var card = slotCard(s, { withWords: inDetails });
        var w = card.querySelector('input[name]');
        if (w && typed[w.name] !== undefined) w.value = typed[w.name];
        box.appendChild(card);
      });
    });
  }

  // ---------- photos page: uploads go to the next event by themselves ----------
  // There is no "where should they go" picker any more: the website already
  // knows how to place an event's photos (event page, gallery and the picture
  // spots under the header), so uploads land on the next upcoming event, or
  // the most recent one when nothing is coming up.
  function photoTargetEvent() {
    var up = events.filter(function (e) { return e.up; });
    if (up.length) return up[0];
    // No upcoming events: the albums list still knows every event (past ones
    // included), most recent first, so photos can still find a home.
    if (photoAlbums.length) return photoAlbums[0];
    return null;
  }
  function updatePhotoTargetHint() {
    var h = $('upTargetHint');
    if (!h) return;
    var ev = photoTargetEvent();
    h.textContent = ev
      ? 'These photos are added to ' + ev.title + ' (' + fmtDate(ev.starts_at) + '). The website places them for you.'
      : 'Add an event first. Its photos appear on the website by themselves.';
  }

  // ---------- photos page: all photos ----------
  // Event albums and mass photos (everything not tied to an event or product)
  // render as stacked sections in one list, like the v4 mockup. The search
  // box filters album titles and mass-photo captions.
  var photoAlbums = [], massPhotos = [], massLoaded = false, photoQuery = '';
  function loadAlbums() {
    var grid = $('albumGrid');
    if (!grid) return;
    if (!massLoaded) { massLoaded = true; loadMassPhotos(); }
    loadAppPosts();
    loadAppTeam();
    get('/api/admin/albums').then(function (d) {
      photoAlbums = d.albums || [];
      renderPhotoLibrary();
    }).catch(function (err) { grid.textContent = ''; grid.appendChild(el('p', { class: 'empty', text: err.message })); });
  }

  // Business accounts in the app: who is invited, and the events and merch they send in (organisers.js).
  // Nothing goes on the website until someone here says so.
  function loadOrganisers() {
    get('/api/admin/organisers').then(function (d) {
      var people = d.organisers.filter(function (o) { return o.status === 'waiting'; }), items = d.items.filter(function (i) { return i.status === 'waiting'; });
      var others = d.organisers.filter(function (o) { return o.status !== 'waiting'; });
      $('orgCount').textContent = people.length + items.length ? (people.length + items.length) + ' waiting for you' : 'Nothing is waiting';
      var list = $('orgList');
      list.textContent = '';
      function act(url, done, ask) {
        return function () {
          if (ask && !RnbUI.sure(ask)) return;
          call('POST', url, {}).then(function () { toast(done); loadOrganisers(); }).catch(function (err) { RnbUI.toast(err.message, 'bad'); });
        };
      }
      function row(kids) { return el('div', { class: 'btn-row' }, kids); }
      people.concat(others).forEach(function (o) {
        var url = '/api/admin/organisers/' + o.id + '/';
        list.appendChild(el('div', { class: 'app-post' }, [
          el('strong', { text: o.name || o.person || o.email }),
          o.name ? el('p', { text: o.category + (o.bio ? '. ' + o.bio : '') }) : null,
          el('p', { class: 'muted', text: [o.person, o.phone, o.email].filter(Boolean).join(' · ') }),
          el('p', { class: 'muted', text: { invited: 'Invited. Waiting for them to fill in the details.', waiting: 'Wants a business account', yes: 'Open', no: 'Closed' }[o.status] }),
          row([
            o.name && o.status !== 'yes' ? el('button', { class: 'btn btn-dark btn-sm', type: 'button', text: 'Approve', onclick: act(url + 'yes', 'Approved') }) : null,
            o.status !== 'no' ? el('button', { class: 'btn btn-light btn-sm', type: 'button', text: { yes: 'Close', invited: 'Take back' }[o.status] || 'Decline', onclick: act(url + 'no', 'Saved', o.status === 'yes' ? 'Close ' + o.name + '? It is hidden in the app and can no longer post or send things in.' : '') }) : null
          ])
        ]));
      });
      items.forEach(function (i) {
        var url = '/api/admin/organiser-items/' + i.id + '/';
        list.insertBefore(el('div', { class: 'app-post' }, [
          i.photo ? el('span', { class: 'alb-tile', style: "background-image:url('" + i.photo + "')" }) : null,
          el('strong', { text: i.title }),
          el('p', { text: i.kind === 'event' ? i.starts_at.replace('T', ' at ') + ', ' + [i.venue, i.city].filter(Boolean).join(', ') : dollars(i.price_cents) + (i.sizes ? ' · ' + i.sizes : '') }),
          i.tiers ? el('p', { text: i.tiers.map(function (t) { return t.name + ' ' + dollars(t.price_cents) + ' (' + t.stock + ')'; }).join(', ') }) : null,
          i.about ? el('p', { class: 'muted', text: i.about }) : null,
          el('p', { class: 'muted', text: 'Sent in by ' + i.organiser }),
          row([
            el('button', { class: 'btn btn-dark btn-sm', type: 'button', text: 'Put it live', onclick: act(url + 'live', 'It is on the website now', 'Put ' + i.title + ' on the website and in the app?') }),
            el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Decline', onclick: act(url + 'no', 'Declined') })
          ])
        ]), list.firstChild);
      });
    }).catch(function (err) { RnbUI.toast(err.message, 'bad'); });
  }

  $('orgForm').addEventListener('submit', function (e) {
    e.preventDefault();
    call('POST', '/api/admin/organisers', { who: $('orgWho').value }).then(function (r) { $('orgWho').value = ''; toast(r.name + ' is invited'); loadOrganisers(); })
      .catch(function (err) { RnbUI.toast(err.message, 'bad'); });
  });

  // Who may post as R&B Dancehall Lovers in the app (people.js).
  function loadAppTeam() {
    get('/api/admin/app-team').then(function (d) {
      var box = $('appTeam');
      box.textContent = '';
      if (!d.team.length) box.appendChild(el('p', { class: 'muted', text: 'Nobody yet.' }));
      d.team.forEach(function (p) {
        box.appendChild(el('div', { class: 'app-team-row' }, [
          el('div', null, [el('b', { text: p.name }), el('span', { class: 'muted', text: p.email + (p.two_step ? ' · Two-step login on' : ' · Two-step login off') })]),
          el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Remove', onclick: function () {
            RnbUI.ask('Remove ' + p.name + '? They can no longer post as R&B Dancehall Lovers. What they posted stays.').then(function (y) {
              if (y) call('DELETE', '/api/admin/app-team/' + p.id).then(function () { toast('Removed'); loadAppTeam(); }).catch(function (err) { toast(err.message); });
            });
          } })
        ]));
      });
    }).catch(function (err) { RnbUI.toast(err.message, 'bad'); });
  }
  $('appTeamForm').addEventListener('submit', function (e) {
    e.preventDefault();
    call('POST', '/api/admin/app-team', { email: $('appTeamEmail').value }).then(function (r) { $('appTeamEmail').value = ''; toast(r.name + ' can now post as R&B Dancehall Lovers'); loadAppTeam(); })
      .catch(function (err) { RnbUI.toast(err.message, 'bad'); });
  });

  // Posts and comments people shared in the app (appfeed.js). Keep closes the
  // reports and shows it again; Remove deletes it for everyone.
  function loadAppPosts() {
    get('/api/admin/app-posts').then(function (d) {
      var items = d.comments.map(function (c) { return { kind: 'comment', d: c }; }).concat(d.posts.map(function (p) { return { kind: 'post', d: p }; }));
      items.sort(function (a, b) { return b.d.reports - a.d.reports; });
      var list = $('appPostsList'), flagged = items.filter(function (x) { return x.d.reports; }).length;
      $('appPosts').hidden = !items.length;
      $('appPostsCount').textContent = flagged ? flagged + ' reported' : plural(d.posts.length, 'post');
      list.textContent = '';
      items.forEach(function (x) { list.appendChild(appPostCard(x.kind, x.d)); });
    }).catch(function (err) { RnbUI.toast(err.message, 'bad'); });
  }
  function appPostCard(kind, p) {
    var m = (p.media || [])[0];
    function act(what, done) {
      call('POST', '/api/admin/app-posts/' + kind + '/' + p.id + '/' + what).then(function () { toast(done); loadAppPosts(); }).catch(function (err) { RnbUI.toast(err.message, 'bad'); });
    }
    return el('div', { class: 'app-post' }, [
      m ? (/^video/.test(m.mime) ? el('video', { src: '/media/' + m.id + '?k=' + m.k, controls: true, preload: 'metadata', playsinline: true }) : el('span', { class: 'alb-tile', style: "background-image:url('" + media(m.id, true) + '&k=' + m.k + "')" })) : null,
      el('strong', { text: p.author.name }),
      el('p', { text: kind === 'post' ? (p.caption || 'No caption') : 'Comment: ' + p.text }),
      p.reports ? el('p', { class: 'muted', text: 'Reported by ' + p.reports + ': ' + p.reasons.join(', ') + (p.hidden ? '. Hidden until you decide.' : '') }) : null,
      el('div', { class: 'btn-row' }, [
        p.reports ? el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Keep', onclick: function () { act('keep', 'Kept'); } }) : null,
        el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Remove', onclick: function () {
          RnbUI.ask('Remove this ' + kind + '? It is deleted for everyone and cannot be brought back.').then(function (y) { if (y) act('remove', 'Removed'); });
        } })
      ])
    ]);
  }

  function photoMatch(text) { return !photoQuery || String(text || '').toLowerCase().indexOf(photoQuery) >= 0; }
  function renderPhotoLibrary() {
    var grid = $('albumGrid');
    if (!grid) return;
    grid.textContent = '';
    var shown = photoAlbums.filter(function (a) { return photoMatch(a.title); });
    var count = $('albumCount');
    if (count) count.textContent = plural(photoAlbums.length, 'event') + (photoQuery && shown.length !== photoAlbums.length ? ' · ' + shown.length + ' shown' : '');
    if (!shown.length) {
      grid.appendChild(el('p', { class: 'empty', text: photoAlbums.length ? 'No albums match that search.' : 'No events yet. Add an event and its photo grid appears here.' }));
    }
    shown.forEach(function (a) { grid.appendChild(albumSection(a)); });
    renderMassGrid();
  }

  // v4 layout: each event is a titled section with a grid of photo tiles -
  // the first picture is big. Events with no photos yet show grey "Photo"
  // placeholders, like the mockup, so it's clear where uploads will land.
  function albumSection(a) {
    // Only real album photos: the cover fallback used to leak the event's
    // flyer (posters/flyers aren't album photos).
    var ids = (a.thumb_ids || []).slice(0, 14);
    var tiles = el('div', { class: 'alb-grid' });
    if (!ids.length) {
      for (var i = 0; i < 13; i++) tiles.appendChild(el('span', { class: 'alb-tile alb-ph', text: 'Photo' }));
    } else {
      ids.forEach(function (id) {
        tiles.appendChild(el('span', { class: 'alb-tile', style: "background-image:url('" + media(id, true) + "')" }));
      });
      var extra = (a.photo_count || 0) - ids.length;
      if (extra > 0) tiles.appendChild(el('span', { class: 'alb-tile alb-more', text: '+' + extra }));
    }
    tiles.addEventListener('click', function () { openEventPhotos(a); });
    return el('div', { class: 'alb-sec' }, [
      el('div', { class: 'alb-sec-head' }, [
        el('h3', { text: a.title }),
        el('span', { class: 'muted', text: plural(a.photo_count, 'photo') + (a.starts_at ? ' · ' + fmtDate(a.starts_at) : '') }),
        el('button', { class: 'fd-link', type: 'button', text: 'Open album →', onclick: function (e) { e.stopPropagation(); openEventPhotos(a); } })
      ]),
      tiles
    ]);
  }

  function loadMassPhotos() {
    get('/api/admin/photos/mass').then(function (d) {
      massPhotos = d.photos || [];
      renderMassGrid();
    }).catch(function () { /* mass photos are optional; albums still show */ });
  }
  function renderMassGrid() {
    var grid = $('massGrid'), sec = $('massSec');
    if (!grid || !sec) return;
    grid.textContent = '';
    var shown = massPhotos.map(function (p, i) { return { p: p, i: i }; }).filter(function (x) { return photoMatch(x.p.caption); });
    sec.hidden = !shown.length;
    var count = $('massCount');
    if (count) count.textContent = plural(massPhotos.length, 'photo') + (photoQuery && shown.length !== massPhotos.length ? ' · ' + shown.length + ' shown' : '');
    shown.slice(0, 60).forEach(function (x) {
      grid.appendChild(el('span', {
        class: 'alb-tile', title: x.p.caption || 'Photo',
        style: "background-image:url('" + media(x.p.id, true) + "')",
        onclick: function () { openPhotoViewer(massPhotos, x.i); }
      }));
    });
    if (shown.length > 60) grid.appendChild(el('span', { class: 'alb-tile alb-more', text: '+' + (shown.length - 60) }));
  }
  var photoSearch = $('photoSearch');
  if (photoSearch) photoSearch.addEventListener('input', function () {
    photoQuery = this.value.trim().toLowerCase();
    renderPhotoLibrary();
  });

  // Starts a ZIP download without leaving the page: a hidden frame takes the
  // file, and a failed export (JSON) stays out of sight instead of replacing
  // the panel.
  function exportZip(scope, eventId) {
    var url = '/api/admin/export?scope=' + scope;
    if (scope === 'album') url += '&event_id=' + eventId;
    if (scope === 'selection') {
      var ids = Object.keys(albumState.ids);
      if (!ids.length) { toast('Pick some photos first'); return; }
      url += '&ids=' + ids.join(',');
    }
    toast('Building your download…');
    var frame = el('iframe', { style: 'display:none', title: 'Download' });
    frame.src = url;
    document.body.appendChild(frame);
    setTimeout(function () { frame.remove(); }, 120000);
  }

  // The Drawer's Send to Drive. The server says plainly when Drive writing is
  // not set up yet, so the person learns what is missing rather than waiting.
  function sendToDrive() {
    var ids = Object.keys(albumState.ids);
    call('POST', '/api/admin/drive/send', ids.length ? { ids: ids.map(Number) } : {}).then(function () {
      toast('Sent to Google Drive');
    }).catch(function (err) { RnbUI.toast(err.message, 'bad'); });
  }

  // The album tools at the top of the drawer: Select, Download album, Send to
  // Drive, and - once photos are ticked - the bulk actions.
  function renderAlbumTools() {
    var box = $('albumTools');
    if (!box) return;
    box.textContent = '';
    var a = albumState.album;
    if (!a) return;
    var n = Object.keys(albumState.ids).length;
    var row = el('div', { class: 'album-actions' });
    row.appendChild(el('button', {
      class: 'btn ' + (albumState.sel ? 'btn-dark' : 'btn-light') + ' btn-sm', type: 'button', text: albumState.sel ? 'Done' : 'Select',
      onclick: function () { albumState.sel = !albumState.sel; if (!albumState.sel) albumState.ids = {}; updateAlbumSelection(); }
    }));
    if (albumState.sel) {
      row.appendChild(el('button', {
        class: 'btn btn-ghost btn-sm', type: 'button', text: 'Select all',
        onclick: function () {
          var all = albumPhotos.length > 0 && albumPhotos.every(function (p) { return albumState.ids[p.id]; });
          albumPhotos.forEach(function (p) { if (all) delete albumState.ids[p.id]; else albumState.ids[p.id] = true; });
          updateAlbumSelection();
        }
      }));
    }
    row.appendChild(el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Download album', onclick: function () { exportZip('album', a.id); } }));
    row.appendChild(el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Send to Drive', onclick: sendToDrive }));
    box.appendChild(row);
    if (!albumState.sel || !n) return;
    var bar = el('div', { class: 'sel-bar' }, [el('b', { text: plural(n, 'photo') + ' selected' })]);
    bar.appendChild(el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Set cover', onclick: function () {
      var id = Number(Object.keys(albumState.ids)[0]);
      call('POST', '/api/admin/events/' + a.id + '/cover', { media_id: id }).then(function () { toast('Cover updated'); refreshAlbum(); loadAll(); }).catch(function (err) { RnbUI.toast(err.message, 'bad'); });
    } }));
    var moveSel = el('select', { class: 'sel-move', 'aria-label': 'Move the picked photos to another album' });
    moveSel.appendChild(el('option', { value: '', text: 'Move to…' }));
    events.forEach(function (ev) { if (ev.id !== a.id) moveSel.appendChild(el('option', { value: String(ev.id), text: ev.title })); });
    bar.appendChild(moveSel);
    bar.appendChild(el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Move', onclick: function () {
      if (!moveSel.value) { toast('Pick an album to move them to'); return; }
      var ids = Object.keys(albumState.ids).map(Number);
      call('POST', '/api/admin/photos/move', { event_id: Number(moveSel.value), ids: ids }).then(function (r) {
        toast(plural(r.moved, 'photo') + ' moved'); albumState.ids = {}; refreshAlbum(); loadAll();
      }).catch(function (err) { RnbUI.toast(err.message, 'bad'); });
    } }));
    bar.appendChild(el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Download', onclick: function () { exportZip('selection', null); } }));
    bar.appendChild(el('button', { class: 'btn btn-danger btn-sm', type: 'button', text: 'Delete', onclick: function () {
      var ids = Object.keys(albumState.ids);
      if (!RnbUI.sure('Delete ' + plural(ids.length, 'photo') + ' from the website?')) return;
      Promise.all(ids.map(function (id) { return call('DELETE', '/api/admin/photos/' + id); })).then(function () {
        toast('Photos deleted'); albumState.ids = {}; refreshAlbum(); loadAll();
      }).catch(function (err) { RnbUI.toast(err.message, 'bad'); refreshAlbum(); });
    } }));
    box.appendChild(bar);
  }

  // Keeps the tick boxes and the tinted "picked" look in step with the picks.
  function updateAlbumSelection() {
    var grid = $('eventPhotoGrid');
    if (grid) {
      grid.classList.toggle('selecting', albumState.sel);
      $$('#eventPhotoGrid .ph').forEach(function (t) {
        var on = albumState.sel && !!albumState.ids[t.dataset.id];
        t.classList.toggle('picked', on);
        var cb = t.querySelector('.sel-check');
        if (cb) cb.checked = on;
      });
    }
    renderAlbumTools();
  }

  // Full-screen viewer for the panel: arrow keys (or the side arrows) change
  // photo, Escape closes, and there is a download link. Swipe works on touch.
  function openPhotoViewer(list, start) {
    if (!list.length) return;
    var i = start || 0;
    var focusBack = document.activeElement;
    var overlay = el('div', { class: 'ax-viewer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Photo viewer' });
    var img = el('img', { alt: '', src: media(list[i].id) });
    var cap = el('figcaption', { class: 'ax-cap' });
    var counter = el('span', { class: 'ax-count' });
    var dl = el('a', { class: 'ax-act', title: 'Download', 'aria-label': 'Download' }, [svgIcon('M12 4v11M7 10l5 5 5-5M5 20h14')]);
    var closeBtn = el('button', { class: 'ax-close', type: 'button', 'aria-label': 'Close' }, [svgIcon('M6 6l12 12M18 6 6 18')]);
    var prev = el('button', { class: 'ax-prev', type: 'button', 'aria-label': 'Previous photo' }, [svgIcon('M15 5l-7 7 7 7')]);
    var next = el('button', { class: 'ax-next', type: 'button', 'aria-label': 'Next photo' }, [svgIcon('M9 5l7 7-7 7')]);
    function show(k) {
      i = (k + list.length) % list.length;
      var p = list[i];
      img.src = media(p.id);
      cap.textContent = p.caption || '';
      cap.hidden = !p.caption;
      counter.textContent = (i + 1) + ' / ' + list.length;
      dl.href = '/media/' + p.id + '.jpg?dl=1';
    }
    function close() {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      if (focusBack && focusBack.focus) focusBack.focus();
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); show(i - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); show(i + 1); }
    }
    closeBtn.addEventListener('click', close);
    prev.addEventListener('click', function () { show(i - 1); });
    next.addEventListener('click', function () { show(i + 1); });
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey);
    overlay.appendChild(el('figure', null, [img, cap]));
    overlay.appendChild(el('div', { class: 'ax-actions' }, [dl]));
    overlay.appendChild(closeBtn);
    overlay.appendChild(prev);
    overlay.appendChild(next);
    overlay.appendChild(counter);
    show(i);
    document.body.appendChild(overlay);
    closeBtn.focus();
  }

  if ($('exportAllBtn')) $('exportAllBtn').addEventListener('click', function () { exportZip('all', null); });
  if ($('driveSendBtn')) $('driveSendBtn').addEventListener('click', function () { sendToDrive(); });

  // Preview of the picked photos in the side panel.
  var photoUrls = [];
  function updatePhotoPreview() {
    var box = $('photoPreview');
    if (!box) return;
    box.textContent = '';
    var files = $('photoFiles').files;
    if (!files.length) { box.appendChild(el('p', { class: 'empty', text: 'No photos chosen yet' })); return; }
    photoUrls.forEach(function (u) { if (u.indexOf('blob:') === 0) URL.revokeObjectURL(u); });
    photoUrls = [];
    Array.prototype.forEach.call(files, function (f, i) {
      var u = URL.createObjectURL(f);
      photoUrls.push(u);
      if (/^image\//.test(f.type)) box.appendChild(el('span', { class: 'lib-thumb', style: "background-image:url('" + u + "')", title: f.name }));
      else box.appendChild(el('span', { class: 'lib-thumb empty', text: f.name }));
    });
  }
  if ($('photoPickBtn')) $('photoPickBtn').addEventListener('click', function () { $('photoFiles').click(); });
  $('photoFiles').addEventListener('change', function () {
    $('photoFilesName').textContent = this.files.length ? plural(this.files.length, 'file') + ' selected' : "Phone photos are fine, they're shrunk automatically";
    updatePhotoPreview();
  });

  $('photoForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var files = $('photoFiles').files;
    var btn = $('photoSubmit');
    if (!files.length) { say($('photoMsg'), 'Choose photos first.', false); return; }
    var target = photoTargetEvent();
    if (!target) { say($('photoMsg'), 'Add an event first. Its photos appear on the website by themselves.', false); return; }
    var done = function (n) {
      say($('photoMsg'), plural(n, 'photo') + ' added to ' + target.title + '.', true);
      $('photoFiles').value = '';
      $('photoFilesName').textContent = "Phone photos are fine, they're shrunk automatically";
      updatePhotoPreview();
      loadAll();
      loadAlbums();
    };
    uploadInBatches(files, { category: 'event', event_id: target.id }, btn).then(done)
      .catch(function (err) { say($('photoMsg'), err.message, false); });
  });

  // ---------- storage gauge ----------
  function fmtMb(bytes) {
    var mb = bytes / 1048576;
    if (mb >= 1000) return (Math.round(mb / 102.4) / 10) + ' GB';
    return (mb < 10 ? mb.toFixed(1) : Math.round(mb)) + ' MB';
  }
  function renderStorage(stats) {
    var pct = Math.min(100, (stats.db_bytes / stats.storage_limit_bytes) * 100);
    var color = pct > 90 ? 'var(--red)' : pct > 75 ? '#e08a00' : 'var(--purple)';
    $$('[data-storage]').forEach(function (box) {
      box.textContent = '';
      box.appendChild(el('div', { class: 'card-head' }, [
        el('span', { class: 'card-ic' }, [svgIcon('M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3')]),
        el('h3', { text: 'Storage' })
      ]));
      box.appendChild(el('div', { class: 'gauge', style: '--pct:' + pct.toFixed(1) + ';--col:' + color }, [
        el('div', { class: 'gauge-in' }, [el('b', { text: Math.round(pct) + '%' }), el('small', { text: 'used' })])
      ]));
      box.appendChild(el('p', { class: 'storage-line' }, [el('b', { text: fmtMb(stats.db_bytes) }), ' of ' + fmtMb(stats.storage_limit_bytes) + ' used']));
      box.appendChild(el('p', { class: 'storage-free' }, [el('b', { text: fmtMb(Math.max(0, stats.storage_limit_bytes - stats.db_bytes)) }), ' free']));
      box.appendChild(el('p', { class: 'hint', style: 'text-align:center' }, [
        'Room for about ' + stats.photos_left.toLocaleString() + ' more photos. ' +
        plural(stats.photos, 'photo') + (stats.videos ? ' and ' + plural(stats.videos, 'video') : '') + ' on your site.' +
        (pct > 90 ? ' Almost full: delete old photos or ask Siweni to add more space.' : '')
      ]));
      box.appendChild(el('p', { class: 'storage-live' }, [el('span', { class: 'live-dot' }), 'Live from your storage · checked ' + new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date())]));
    });
  }
  function refreshStats() { get('/api/admin/stats').then(function (st) { renderStorage(st); }).catch(function () {}); }
  // Re-check storage every minute while the admin panel is open.
  setInterval(function () { if (!$('appView').hidden && !document.hidden) refreshStats(); }, 60000);

  // ---------- quick add from a social media post ----------
  var MONTHS_IDX = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function parsePost(raw) {
    var text = String(raw || '').replace(/\r/g, '');
    var noEmoji = function (s) { return s.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu, ' ').replace(/[ \t]+/g, ' ').trim(); };
    var lines = text.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
    var out = {};

    // Ticket link: prefer one that looks like a ticketing site.
    var urls = (text.match(/\b(?:https?:\/\/|www\.)[^\s]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:africa|com|co\.zw|co\.za|net|org|events|tickets|io|me|zw|za)\/[^\s]*/gi) || [])
      .map(function (u) { return u.replace(/[)\].,!?]+$/, ''); });
    out.ticket = urls.filter(function (u) { return /ticket|megaticket|sahwigate|quicket|computicket|webtickets|tixafrica|eventbrite|howler/i.test(u); })[0] ||
      urls.filter(function (u) { return !/instagram|facebook|tiktok|wa\.me|whatsapp|linktr|youtube|twitter|x\.com/i.test(u); })[0] || '';

    // Time: "8pm", "8:30 PM", "20:00", "20h00".
    var t = text.match(/\b(\d{1,2})(?:[:.h](\d{2}))?\s*(am|pm)\b/i);
    if (t) {
      var h = Number(t[1]) % 12 + (/pm/i.test(t[3]) ? 12 : 0);
      out.time = pad(h) + ':' + (t[2] || '00');
    } else if ((t = text.match(/\b([01]?\d|2[0-3])[:h]([0-5]\d)\b/))) {
      out.time = pad(Number(t[1])) + ':' + t[2];
    }

    // Date: "13 Dec", "13th of December 2026", "Dec 13", "13/12", "13.12.26".
    var now = parts();
    var today = new Date(Number(now.year), Number(now.month) - 1, Number(now.day));
    var day, mon, yr, m;
    if ((m = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?,?\s*(\d{4})?/i))) {
      day = Number(m[1]); mon = MONTHS_IDX[m[2].toLowerCase()]; yr = m[3] && Number(m[3]);
    } else if ((m = text.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{4})?/i))) {
      mon = MONTHS_IDX[m[1].toLowerCase()]; day = Number(m[2]); yr = m[3] && Number(m[3]);
    } else {
      var re = /\b(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?\b/g;
      while ((m = re.exec(text))) {
        var d = Number(m[1]), mo = Number(m[2]);
        if (d >= 1 && d <= 31 && mo >= 1 && mo <= 12) {
          day = d; mon = mo - 1; yr = m[3] ? Number(m[3].length === 2 ? '20' + m[3] : m[3]) : null;
          break;
        }
      }
    }
    if (day && mon !== undefined) {
      var y = yr || today.getFullYear();
      if (!yr && new Date(y, mon, day) < new Date(today.getTime() - 86400000)) y += 1; // next one coming up
      out.date = y + '-' + pad(mon + 1) + '-' + pad(day);
    }

    // Venue: a 📍 line, or "Venue:/Location:/Where:", or "@ Some Place".
    var venueLine = lines.filter(function (l) { return /📍|^\s*(venue|location|where|address)\b/i.test(l); })[0];
    if (venueLine) {
      out.venue = noEmoji(venueLine.replace(/📍/g, '')).replace(/^(venue|location|where|address)\s*[:\-–]?\s*/i, '');
    } else if ((m = text.match(/(?:^|\s)@\s+([^\n#@]{3,60})/))) {
      out.venue = noEmoji(m[1]);
    } else if ((m = text.match(/\bat\s+((?:[A-Z][\w'&.-]*\s?){1,6})/))) {
      // "...on Dec 27 at Palm Tree Terrace from 7pm": a run of Capitalised Words after "at".
      out.venue = m[1].trim().replace(/\s+(From|On|Till|Until)$/, '');
    }
    if (out.venue) out.venue = out.venue.replace(/\s*[|·•]\s*$/, '').slice(0, 120);

    // Name: the first proper line that isn't a date, time, venue, link or hashtags.
    var titleLine = lines.map(noEmoji).filter(function (l) {
      if (l.length < 3 || /^#/.test(l) || /https?:|www\./i.test(l)) return false;
      if (venueLine && noEmoji(venueLine).indexOf(l) >= 0) return false;
      if (/^(date|time|venue|location|where|tickets?|entry|dress ?code)\b/i.test(l)) return false;
      return /[a-z]/i.test(l);
    })[0] || '';
    titleLine = titleLine.replace(/^(rnb|r&b|r ?n ?b)\s*dancehall\s*lovers\s*(presents?|brings you)\s*[:\-–]?\s*/i, '').replace(/[!.:]+$/, '').trim();
    if (titleLine && titleLine === titleLine.toUpperCase()) {
      titleLine = titleLine.toLowerCase().replace(/\b([a-z])/g, function (c) { return c.toUpperCase(); }).replace(/\bR&b\b/g, 'R&B').replace(/\bRnb\b/g, 'RnB');
    }
    out.title = titleLine.slice(0, 120);

    // Description: the post without hashtag-only lines.
    out.description = lines.filter(function (l) { return !/^(#\S+\s*)+$/.test(l); }).join('\n').slice(0, 1500);
    return out;
  }

  // Fills the event form from a post's words. hasPoster: the post's picture was set as the poster.
  function fillFromText(text, hasPoster) {
    var r = parsePost(text);
    var found = [], missing = [];
    if (r.title) { $('evTitle').value = r.title; found.push('name'); } else missing.push('event name');
    if (r.date) { $('evDate').value = r.date; $('evStart').value = r.time || '20:00'; found.push('date'); if (!r.time) missing.push('start time (we put 8pm)'); else found.push('time'); }
    else missing.push('date');
    if (r.venue) { $('evVenue').value = r.venue; found.push('venue'); } else missing.push('venue');
    if (r.ticket) { $('evTicket').value = r.ticket; found.push('ticket link'); }
    if (r.description) $('evDesc').value = r.description;
    if (hasPoster) found.push('poster');
    var msg = found.length ? 'Done! We filled in the ' + found.join(', ') + '. ' : "We couldn't find the event details in that post. ";
    if (missing.length) msg += 'Please check or add: ' + missing.join(', ') + '. ';
    msg += hasPoster ? 'Check everything, then press Add event.' : 'Add the flyer as the poster, then press Add event.';
    say($('qaMsg'), msg, found.length > 0);
    $('qaMsg').className = 'msg ' + (missing.length ? 'warn' : 'ok');
  }

  // Puts the post's picture into the poster box, as if it had been chosen by hand.
  function setPosterFromDataUrl(dataUrl) {
    try {
      var bytes = atob(dataUrl.split(',')[1]);
      var arr = new Uint8Array(bytes.length);
      for (var i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
      var file = new File([arr], 'poster-from-post.webp', { type: 'image/webp' });
      var dt = new DataTransfer();
      dt.items.add(file);
      $('evPoster').files = dt.files;
      $('evPoster').dispatchEvent(new Event('change'));
      return true;
    } catch (e) { return false; }
  }

  $('qaFetch').addEventListener('click', function () {
    var link = $('qaLink').value.trim();
    if (!link) { say($('qaMsg'), 'Paste the link to your post first.', false); return; }
    var btn = this;
    busy(btn, true, 'Reading your post…');
    call('POST', '/api/admin/import-post', { url: link }).then(function (r) {
      var hasPoster = r.poster ? setPosterFromDataUrl(r.poster) : false;
      if (r.caption) {
        $('qaText').value = r.caption;
        fillFromText(r.caption, hasPoster);
      } else {
        say($('qaMsg'), 'We got the picture but the post has no caption. ' + (hasPoster ? "It's set as the poster. " : '') + 'Please type the name, date and venue, or paste the words below.', false);
        $('qaMsg').className = 'msg warn';
        openPaste();
      }
    }).catch(function (err) {
      say($('qaMsg'), err.message, false);
      openPaste();
    }).then(function () { busy(btn, false); });
  });
  $('qaLink').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); $('qaFetch').click(); } });

  function openPaste() { $('qaPaste').hidden = false; $('qaToggle').setAttribute('aria-expanded', 'true'); }
  $('qaToggle').addEventListener('click', function () {
    var open = $('qaPaste').hidden;
    $('qaPaste').hidden = !open;
    this.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) $('qaText').focus();
  });

  $('qaFill').addEventListener('click', function () {
    var text = $('qaText').value.trim();
    if (!text) { say($('qaMsg'), 'Paste the words from your post into the box first.', false); return; }
    fillFromText(text, false);
  });

  // ---------- website details ----------
  // Contact, social, ticket-card and tagline edits now happen in the sheets
  // opened from the live preview (edOpenSet); hidden fields live in #siteExtra.

  // ---------- Google Drive ----------
  var driveLook = null, driveMode = '', driveForEvent = null;
  var DRIVE_IC = '<svg viewBox="0 0 24 24"><path d="M8 3h8l6 10-4 7H6l-4-7z"/><path d="M8 3l6 10M16 3 10 13M2 13h20"/></svg>';
  function openDrive(ev) {
    driveForEvent = ev || null;
    closeDrawers();
    $('driveLookForm').hidden = false;
    $('driveImportForm').hidden = true;
    $('driveLookMsg').hidden = true;
    $('driveImportMsg').hidden = true;
    $('driveLink').value = '';
    $('driveTitle').textContent = ev ? 'Photos for ' + ev.title : 'Add from Google Drive';
    openDrawer('driveDrawer');
    loadImports();
    setTimeout(function () { $('driveLink').focus(); }, 300);
  }
  $$('[data-action="drive"]').forEach(function (b) { b.addEventListener('click', function () { openDrive(null); }); });
  $('driveAgain').addEventListener('click', function () { $('driveImportForm').hidden = true; $('driveLookForm').hidden = false; $('driveLink').focus(); });

  $('driveLookForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = this.querySelector('button[type=submit]');
    busy(btn, true, 'Looking in the folder…');
    call('POST', '/api/admin/drive/look', { url: $('driveLink').value }).then(function (d) {
      driveLook = d;
      $('driveLookMsg').hidden = true;
      if (!d.folder.images && !d.folders.length) return say($('driveLookMsg'), 'This folder has no photos in it. Check that it is the right folder.', false);
      showDriveChoices();
    }).catch(function (err) { say($('driveLookMsg'), err.message, false); })
      .then(function () { busy(btn, false); });
  });

  function showDriveChoices() {
    var d = driveLook, f = d.folder;
    var withPhotos = d.folders.filter(function (x) { return x.images > 0 || x.folders > 0; });
    var sum = $('driveSummary');
    sum.innerHTML = '';
    var ic = el('span', { class: 'ic' }); ic.innerHTML = DRIVE_IC;
    var parts = [];
    if (f.images) parts.push(plural(f.images, 'photo'));
    if (d.folders.length) parts.push(plural(d.folders.length + d.more_folders, 'folder'));
    sum.appendChild(ic);
    sum.appendChild(el('div', null, [el('b', { text: f.name }), el('small', { text: parts.join(' and ') || 'Empty' })]));

    var modes = [];
    if (driveForEvent) modes.push(['existing', 'Add to ' + driveForEvent.title]);
    else {
      if (withPhotos.length) modes.push(['many', 'One event per folder']);
      modes.push(['new', 'Make one new event']);
      if (events.length) modes.push(['existing', 'Add to an event']);
    }
    driveMode = modes[0][0];
    var seg = $('driveModeSeg');
    seg.textContent = '';
    seg.hidden = modes.length < 2;
    modes.forEach(function (m) {
      var b = el('button', { type: 'button', role: 'radio', 'aria-checked': m[0] === driveMode ? 'true' : 'false', text: m[1] });
      b.addEventListener('click', function () {
        driveMode = m[0];
        $$('#driveModeSeg button').forEach(function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); });
        renderDriveMode();
      });
      seg.appendChild(b);
    });
    if (d.linked.length) say($('driveImportMsg'), 'Already linked: ' + d.linked.map(function (x) { return x.title; }).join(', ') + '. Bringing it in again only adds new photos.', true);
    else $('driveImportMsg').hidden = true;
    $('driveLookForm').hidden = true;
    $('driveImportForm').hidden = false;
    renderDriveMode();
  }

  function dateInput(value) { return el('input', { type: 'date', value: value || '', required: true, 'aria-label': 'Event date' }); }
  function renderDriveMode() {
    var d = driveLook, box = $('driveModeBody');
    box.textContent = '';
    if (driveMode === 'existing') {
      var total = d.folder.images + d.folders.reduce(function (n, x) { return n + x.images; }, 0);
      if (driveForEvent) {
        box.appendChild(el('p', { class: 'hint', text: 'Every photo in this folder (and the folders inside it) is added to ' + driveForEvent.title + '. About ' + plural(total, 'photo') + '.' }));
        return;
      }
      box.appendChild(el('label', { for: 'driveEvent', text: 'Which event?' }));
      var sel = el('select', { id: 'driveEvent' });
      events.slice().sort(function (a, b) { return b.starts_at < a.starts_at ? -1 : 1; }).forEach(function (ev) {
        sel.appendChild(el('option', { value: ev.id, text: ev.title + ' · ' + fmtDate(ev.starts_at) }));
      });
      box.appendChild(sel);
      box.appendChild(el('p', { class: 'hint', text: 'About ' + plural(total, 'photo') + ' will be added to that event.' }));
      return;
    }
    if (driveMode === 'new') {
      box.appendChild(el('label', { for: 'driveNewTitle', text: 'Event name' }));
      box.appendChild(el('input', { type: 'text', id: 'driveNewTitle', maxlength: 200, value: d.folder.name, required: true }));
      box.appendChild(el('label', { for: 'driveNewDate', text: 'Date of the event' }));
      var di = dateInput(d.folder.date); di.id = 'driveNewDate'; box.appendChild(di);
      box.appendChild(el('label', { for: 'driveNewVenue', text: 'Venue (optional)' }));
      box.appendChild(el('input', { type: 'text', id: 'driveNewVenue', maxlength: 200 }));
      box.appendChild(el('p', { class: 'hint', text: 'All photos in this folder and the folders inside it go into this one event.' }));
      return;
    }
    // one event per folder
    var list = el('div', { class: 'drive-folders' });
    d.folders.forEach(function (f) {
      var has = f.images > 0 || f.folders > 0;
      var cb = el('input', { type: 'checkbox', 'aria-label': 'Bring in ' + f.name });
      cb.checked = has; cb.disabled = !has;
      var title = el('input', { type: 'text', maxlength: 200, value: f.name, 'aria-label': 'Event name' });
      var date = dateInput(f.date);
      date.required = has; title.required = has;
      var venue = el('input', { type: 'text', maxlength: 200, placeholder: 'Venue (optional)', 'aria-label': 'Venue' });
      var row = el('div', { class: 'drive-folder' + (has ? '' : ' off'), 'data-folder': f.id }, [
        cb,
        el('div', null, [
          el('div', { class: 'row3' }, [title, date, venue]),
          el('small', { text: f.error ? 'Could not open this folder' : has ? plural(f.images, 'photo') + (f.folders ? ' + ' + plural(f.folders, 'folder') + ' inside' : '') + (f.date ? '' : ' · pick the date') : 'No photos' })
        ])
      ]);
      row._get = function () { return cb.checked ? { folder_id: f.id, name: f.name, title: title.value, date: date.value, venue: venue.value } : null; };
      cb.addEventListener('change', function () { row.classList.toggle('off', !cb.checked); date.required = cb.checked; title.required = cb.checked; });
      list.appendChild(row);
    });
    if (d.more_folders) list.appendChild(el('p', { class: 'hint', text: plural(d.more_folders, 'more folder') + ' not shown. Bring in at most 30 at a time.' }));
    box.appendChild(el('p', { class: 'hint', text: 'Each folder becomes its own event with its photos. Check the names and dates (dates in folder names are filled in for you).' }));
    box.appendChild(list);
  }

  $('driveImportForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var d = driveLook, body;
    if (driveMode === 'existing') {
      body = { mode: 'existing', event_id: driveForEvent ? driveForEvent.id : Number($('driveEvent').value), folder_id: d.folder.id, resource_key: d.folder.resourceKey, name: d.folder.name };
    } else if (driveMode === 'new') {
      body = { mode: 'new', events: [{ folder_id: d.folder.id, resource_key: d.folder.resourceKey, name: d.folder.name, title: $('driveNewTitle').value, date: $('driveNewDate').value, venue: $('driveNewVenue').value }] };
    } else {
      var chosen = $$('#driveModeBody .drive-folder').map(function (r) { return r._get(); }).filter(Boolean);
      if (!chosen.length) return say($('driveImportMsg'), 'Tick at least one folder.', false);
      body = { mode: 'new', events: chosen };
    }
    var btn = $('driveImportBtn');
    busy(btn, true, 'Starting…');
    call('POST', '/api/admin/drive/import', body).then(function (r) {
      say($('driveImportMsg'), r.events.length > 1
        ? plural(r.events.length, 'event') + ' made. Their photos are being brought in now; you can close this and keep working.'
        : 'Bringing in the photos now. You can close this and keep working.', true);
      $('driveImportForm').hidden = true;
      $('driveLookForm').hidden = false;
      $('driveLink').value = '';
      loadAll();
      watchImports(function () { loadAll(); if (currentEvent) loadEventPhotos(); });
    }).catch(function (err) { say($('driveImportMsg'), err.message, false); })
      .then(function () { busy(btn, false); });
  });

  function renderImports(list) {
    var box = $('driveJobs');
    box.textContent = '';
    if (!list.length) { box.appendChild(el('p', { class: 'hint', text: 'Nothing brought in yet.' })); return; }
    list.forEach(function (j) {
      var todo = Math.max(0, j.total - j.skipped);
      var doneN = j.added + j.failed;
      var pct = j.status === 'done' ? 100 : todo ? Math.round(doneN / todo * 100) : (j.status === 'running' ? 5 : 0);
      var line = j.status === 'pending' ? 'Waiting to start…'
        : j.status === 'running' ? (j.total ? 'Bringing in ' + doneN + ' of ' + todo + ' new photos…' : 'Looking in the folder…')
        : j.status === 'failed' ? 'Stopped: ' + j.error
        : (j.added ? plural(j.added, 'new photo') + ' added' : 'No new photos') + (j.failed ? ', ' + j.failed + ' could not be copied' : '') + (j.skipped ? ' · ' + j.skipped + ' already there' : '');
      box.appendChild(el('div', { class: 'drive-job' + (j.status === 'failed' ? ' failed' : '') }, [
        el('div', { class: 'top' }, [el('b', { text: j.title }), el('span', { class: 'muted', text: fmtDate(j.created_at) })]),
        el('div', { class: 'bar' }, [el('span', { style: 'width:' + pct + '%' })]),
        el('small', { text: line + (j.automatic ? ' (automatic check)' : '') })
      ]));
    });
  }
  function loadImports() {
    return get('/api/admin/drive/imports').then(function (r) { renderImports(r.imports); return r.imports; }).catch(function () { return []; });
  }
  // Refreshes progress every few seconds until all imports have finished.
  var watching = null;
  function watchImports(onChange) {
    if (watching) clearTimeout(watching);
    var lastAdded = -1;
    (function tick() {
      loadImports().then(function (list) {
        var added = list.reduce(function (n, j) { return n + j.added; }, 0);
        if (added !== lastAdded && lastAdded >= 0 && onChange) onChange();
        lastAdded = added;
        var active = list.some(function (j) { return j.status === 'pending' || j.status === 'running'; });
        if (active) watching = setTimeout(tick, 4000);
        else { watching = null; if (onChange) onChange(); }
      });
    })();
  }

  // ---------- passwords ----------
  $$('.pw-toggle').forEach(function (b) {
    b.addEventListener('click', function () {
      var input = $(b.dataset.pw);
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      b.textContent = show ? 'Hide' : 'Show';
      b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });
  });
  // Rough strength bar: length and variety. The server makes the real check.
  function strength(pw) {
    var score = Math.min(pw.length, 20) / 20 * 70;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score += 10;
    if (/\d/.test(pw)) score += 10;
    if (/[^A-Za-z0-9]/.test(pw)) score += 10;
    if (pw.length < 10) score = Math.min(score, 30);
    return Math.min(100, score);
  }
  $$('[data-meter]').forEach(function (m) {
    var input = $(m.dataset.meter), bar = m.querySelector('span');
    input.addEventListener('input', function () {
      var v = strength(input.value);
      bar.style.width = v + '%';
      bar.style.background = v < 45 ? 'var(--red)' : v < 75 ? '#e0a100' : '#1f9d55';
    });
  });
  $('forgotBtn').addEventListener('click', function () { $('forgotNote').hidden = false; });

  $('setPwForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = this.querySelector('button[type=submit]');
    if ($('setPwNew').value !== $('setPwConfirm').value) return say($('setPwMsg'), 'The two new passwords are not the same.', false);
    busy(btn, true);
    var current = $('setPwCurrentBox').hidden ? lastPassword : $('setPwCurrent').value;
    var body = { current_password: current, new_password: $('setPwNew').value, remember: $('loginRemember').checked };
    if (me.temporary) { body.email = $('setPwEmail').value; body.name = $('setPwName').value; }
    call('POST', '/api/admin/account/password', body)
      .then(function (r) {
        setMe({ email: r.email, name: r.name });
        try { localStorage.setItem('rnbLoginEmail', r.email); } catch (e2) { /* ignore */ }
        lastPassword = '';
        ['setPwCurrent', 'setPwNew', 'setPwConfirm'].forEach(function (id) { $(id).value = ''; });
        $('setPwMsg').hidden = true;
        showApp();
        toast('Your new password is saved.');
      })
      .catch(function (err) {
        if (/current password/i.test(err.message)) { $('setPwCurrentBox').hidden = false; lastPassword = ''; }
        say($('setPwMsg'), err.message, false);
      })
      .then(function () { busy(btn, false); });
  });
  $('setPwLogout').addEventListener('click', function () { lastPassword = ''; call('POST', '/api/admin/logout').then(showLogin, showLogin); });

  // ---------- account ----------
  function loadAccount() {
    get('/api/admin/account').then(function (a) {
      setMe(a);
      $('accName').value = a.name || '';
      $('accEmail').value = a.email;
      $('pwEmail').value = a.email;
      $('accPwBox').hidden = true;
      var bits = [];
      if (a.lastLoginAt) bits.push('Last login: ' + fmtDate(a.lastLoginAt) + ' at ' + fmtTime(a.lastLoginAt) + '.');
      bits.push(a.passwordChangedAt ? 'Password last changed ' + fmtDate(a.passwordChangedAt) + '.' : '');
      $('accountSeen').textContent = bits.join(' ');
      RnbTwoStep.show($('twoStepBox'), a.twoStep, function (what, body) { return call('POST', '/api/admin/account/two-step/' + what, body); }, function (s) { if (s.on && s.required && twoStepAsked) { twoStepAsked = false; loadAll(); } });
    }).catch(function (err) { toast(err.message); });
  }
  $('accEmail').addEventListener('input', function () {
    $('accPwBox').hidden = $('accEmail').value.trim().toLowerCase() === me.email;
  });
  $('accountForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = this.querySelector('button[type=submit]');
    busy(btn, true);
    var oldEmail = me.email;
    call('PUT', '/api/admin/account', { name: $('accName').value, email: $('accEmail').value, current_password: $('accPw').value })
      .then(function (r) {
        setMe(r);
        $('accPw').value = '';
        $('accPwBox').hidden = true;
        $('pwEmail').value = r.email;
        try { localStorage.setItem('rnbLoginEmail', r.email); } catch (e2) { /* ignore */ }
        say($('accountMsg'), r.email !== oldEmail ? 'Saved. Log in with ' + r.email + ' from now on.' : 'Saved.', true);
      })
      .catch(function (err) { say($('accountMsg'), err.message, false); })
      .then(function () { busy(btn, false); });
  });
  $('passwordForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = this.querySelector('button[type=submit]');
    if ($('pwNew').value !== $('pwConfirm').value) return say($('passwordMsg'), 'The two new passwords are not the same.', false);
    busy(btn, true);
    call('POST', '/api/admin/account/password', { current_password: $('pwCurrent').value, new_password: $('pwNew').value })
      .then(function () {
        ['pwCurrent', 'pwNew', 'pwConfirm'].forEach(function (id) { $(id).value = ''; });
        $$('[data-meter="pwNew"] span').forEach(function (b) { b.style.width = '0'; });
        say($('passwordMsg'), 'Password changed. Other phones and computers have been logged out.', true);
        loadAccount();
      })
      .catch(function (err) { say($('passwordMsg'), err.message, false); })
      .then(function () { busy(btn, false); });
  });
  $('signOutAll').addEventListener('click', function () {
    if (!RnbUI.sure('Log out on every phone and computer, including this one?')) return;
    call('POST', '/api/admin/account/sign-out-everywhere').then(showLogin, function (err) { toast(err.message); });
  });

  // ---------- website text ----------
  // The real website, section by section, in frames (public/js/edit-mode.js
  // runs inside them). Tapping words opens the edit sheet; typing shows the
  // new words in the frame straight away; Save puts them live.
  // ---------- Website details: the live site, everything tappable ----------
  // One frame shows the real page (?rnbedit=1); edit-mode.js inside it marks
  // words (purple), picture spots, ticket cards and settings panels (black).
  // Taps come back as postMessage and open the right editor.
  var tx = { fields: [], sections: [], page: 'Home', view: 'phone', key: null, frame: null, h: 700 };
  var TX_PAGES = [
    { name: 'Home', url: '/', ic: '<svg viewBox="0 0 24 24"><path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10"/></svg>' },
    { name: 'Events', url: '/events', ic: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>' },
    { name: 'Event', url: '', dyn: true, ic: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="m9 15 2 2 4-4"/></svg>' },
    { name: 'Vibes', url: '/gallery', ic: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>' },
    { name: 'Shop', url: '/shop', ic: '<svg viewBox="0 0 24 24"><path d="M5 8h14l-1 12H6z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>' },
    { name: 'Buy tickets', url: '', dyn: true, buy: true, ic: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2.500"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>' },
    { name: 'Tickets', url: '/tickets', ic: '<svg viewBox="0 0 24 24"><path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z"/></svg>' },
    { name: 'Account', url: '/account', ic: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/></svg>' }
  ];
  // Which content.js pages each live page covers, for the "changed" counts.
  var TX_PAGE_FIELDS = {
    Home: ['Home page', 'Every page'], Events: ['Events page', 'Every page'],
    Vibes: ['Gallery page', 'Every page'], Shop: ['Shop page', 'Every page'],
    Tickets: ['Every page'], Account: ['Every page']
  };
  var TX_W = { phone: 390, computer: 1280 };

  function txField(key) { return tx.fields.filter(function (f) { return f.key === key; })[0]; }
  function txValue(f) { return f.value !== '' ? f.value : f.default; }
  // Coloured words are marked with stars in the saved text. Nobody editing should see
  // that: the stars are taken off for the box and put back on the same words when saved.
  function txPlain(f, v) { return f.type === 'heading' ? String(v).replace(/\*/g, '') : v; }
  function txMarked(f, v) {
    var from = String(txValue(f));
    if (f.type !== 'heading' || from.indexOf('*') < 0) return v;
    // which words carry a colour, and which of them share one pair of stars
    var on = false, group = 0, words = [];
    from.split(/\s+/).filter(Boolean).forEach(function (w) {
      if (w[0] === '*') { on = true; group += 1; }
      words.push(on ? group : 0);
      if (w.length > 1 && w[w.length - 1] === '*') on = false;
    });
    var i = 0, last = words[words.length - 1], extra = 1000;
    return String(v).replace(/\*/g, '').split('\n').map(function (line) {
      var list = line.split(/\s+/).filter(Boolean).map(function (w) { var g = i < words.length ? words[i] : last ? extra++ : 0; i += 1; return { w: w, g: g }; });
      return list.map(function (x, n) {
        var a = x.g && (!list[n - 1] || list[n - 1].g !== x.g), z = x.g && (!list[n + 1] || list[n + 1].g !== x.g);
        return (a ? '*' : '') + x.w + (z ? '*' : '');
      }).join(' ');
    }).join('\n');
  }
  function txPage() { return TX_PAGES.filter(function (p) { return p.name === tx.page; })[0] || TX_PAGES[0]; }
  // Small preview image for each page tab: the page's real hero/cover art.
  function txPageThumb(p) {
    function slotImg(key) {
      var s = slotByKey(key);
      return s && s.items.length ? media(s.items[0].id, true) : '';
    }
    var evCover = '';
    var list = events || [];
    var e = list.filter(function (x) { return x.up; })[0] || list[0];
    if (e && e.cover_media_id) evCover = media(e.cover_media_id, true);
    var map = { Home: 'hero', Shop: 'shop', Vibes: 'promo', Account: 'join1' };
    if (p.name === 'Events' || p.name === 'Event') return evCover || slotImg('promo');
    if (p.name === 'Tickets') return slotImg('ticket1') || slotImg('ticket2');
    return slotImg(map[p.name] || '');
  }
  // Event pages carry the event's own name.
  function txTabName(p) {
    var list = events || [], e = p.dyn && (list.filter(function (x) { return x.up; })[0] || list[0]);
    return !e ? p.name : p.buy ? 'Buy tickets: ' + e.title : e.title;
  }
  // The Event tab previews the next upcoming event (or the most recent one).
  function txPageUrl(p) {
    if (!p.dyn) return p.url;
    var list = events || [];
    var e = list.filter(function (x) { return x.up; })[0] || list[0];
    return e ? '/events/' + e.id + (p.buy ? '?tickets=1' : '') : '/events';
  }

  // Same layout as content.js on the server, so typing shows the real look.
  var TX_RECENT = ['p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10', 'p11'];
  function txEsc(v) { return String(v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function txLines(v) { return String(v).split('\n').map(function (l) { return l.trim(); }).filter(Boolean); }
  function txRepeat(v) {
    var w = txLines(v), out = [];
    if (!w.length) return '';
    while (out.length < 8) out = out.concat(w);
    return out.slice(0, Math.max(8, w.length)).map(function (x) { return '<span>' + txEsc(x) + '</span>'; }).join('');
  }
  function txRender(f, v) {
    switch (f.key) {
      case 'home_words': return txLines(v).map(function (w) { return '<span>' + txEsc(w) + '</span>'; }).join('');
      case 'merch_items': return txLines(v).map(function (w) { return '<div class="pill">' + txEsc(w) + '</div>'; }).join('');
      case 'recent_cards': return txLines(v).slice(0, 8).map(function (l, i) {
        var p = l.split('|').map(function (x) { return x.trim(); });
        return '<div class="case-card ph ' + TX_RECENT[i] + '"><div class="meta">' + txEsc(p[0]) + '<small>' + txEsc(p[1] || '') + '</small></div></div>';
      }).join('');
      case 'banner_scroll': return new Array(9).join('<span>' + txEsc(v) + '</span>');
      case 'join1_words': case 'join2_words': return txRepeat(v);
    }
    if (f.type === 'heading') {
      var open = f.accent === 'dark' ? '<span style="color:#141108">' : '<span class="accent">';
      var nth = 0; // the same five brand colours as the page itself (content.js heading)
      return txLines(v).map(function (l) { return txEsc(l).replace(/\*([^*]+)\*/g, function (m, w) { return (f.accent === 'dark' ? open : '<span class="accent c' + (nth++ % 5 + 1) + '">') + w + '</span>'; }).replace(/\*/g, ''); }).join('<br>');
    }
    if (f.type === 'text') return txLines(v).map(txEsc).join('<br>');
    if (f.type === 'list') return txLines(v).map(txEsc).join(', ');
    return txEsc(v);
  }
  function txSend(win, msg) { try { win.postMessage(msg, location.origin); } catch (e) { /* frame gone */ } }
  function txShowEverywhere(f, v) {
    var html = txRender(f, v);
    if (tx.frame && tx.frame.contentWindow) txSend(tx.frame.contentWindow, { rnb: 'set', key: f.key, html: html, text: v });
  }

  function loadText() {
    return Promise.all([get('/api/admin/content'), get('/api/admin/slots')]).then(function (r) {
      var d = r[0];
      slotData = r[1];
      tx.fields = d.fields;
      tx.sections = d.sections;
      if (!tx.view0) { tx.view0 = true; if (window.innerWidth >= 1100) tx.view = 'computer'; txSyncView(); }
      txRenderPages();
      buildSiteExtra();
      txLoadFrame();
    }).catch(function (err) { toast(err.message); });
  }

  function txRenderPages() {
    var bar = $('txPages');
    if (!bar) return;
    bar.textContent = '';
    TX_PAGES.filter(function (p) { return !p.dyn || (events || []).length; }).forEach(function (p) {
      var names = TX_PAGE_FIELDS[p.name] || [];
      var changed = tx.fields.filter(function (f) { return names.indexOf(f.page) >= 0 && f.value !== ''; }).length;
      var img = txPageThumb(p);
      var ic = el('span', { class: 'ic' + (img ? ' has-img' : '') });
      if (img) ic.style.backgroundImage = "url('" + img + "')";
      ic.innerHTML = p.ic;
      var b = el('button', { type: 'button', class: 'tx-page', role: 'tab', 'aria-selected': p.name === tx.page ? 'true' : 'false' }, [
        ic,
        el('b', { text: txTabName(p) }),
        changed ? el('span', { class: 'n', text: changed + ' changed' }) : null
      ]);
      b.addEventListener('click', function () {
        if (tx.page === p.name) return;
        tx.page = p.name;
        txRenderPages();
        txLoadFrame();
      });
      bar.appendChild(b);
    });
    var on = bar.querySelector('[aria-selected="true"]');
    if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // ---------- the live preview frame ----------
  // Always the page as it is on the website this moment, never a saved copy.
  function txFrameUrl() { var u = txPageUrl(txPage()); return u + (u.indexOf('?') < 0 ? '?' : '&') + 'rnbedit=1&r=' + Date.now(); }
  function txLoadFrame() {
    var stage = $('siteStage');
    if (!stage) return;
    stage.textContent = '';
    stage.classList.remove('ready');
    stage.appendChild(el('div', { class: 'tx-wait', text: 'Loading the website…' }));
    var frame = el('iframe', { title: 'Preview: ' + tx.page, scrolling: 'yes' });
    frame.className = 'site-frame';
    tx.frame = frame;
    stage.appendChild(frame);
    txScaleFrame();
    frame.src = txFrameUrl();
  }
  function txReloadFrame() {
    if (!tx.frame) return;
    tx.frame.src = txFrameUrl();
  }
  function txScaleFrame() {
    var frame = tx.frame, stage = $('siteStage');
    if (!frame || !stage) return;
    var w = TX_W[tx.view];
    frame.style.width = w + 'px';
    frame.style.height = tx.h + 'px';
    var s = stage.clientWidth / w || 1;
    frame.style.transform = 'scale(' + s + ')';
    stage.style.height = Math.round(tx.h * s) + 'px';
  }
  window.addEventListener('resize', txScaleFrame);

  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin || !e.data || typeof e.data.rnb !== 'string') return;
    if (!tx.frame || e.source !== tx.frame.contentWindow) return;
    if (e.data.rnb === 'size') {
      tx.h = Math.max(200, Math.min(20000, e.data.h || 0));
      tx.frame.style.height = tx.h + 'px';
      $('siteStage').classList.add('ready');
      txScaleFrame();
    } else if (e.data.rnb === 'edit') {
      txOpen(e.data.key);
    } else if (e.data.rnb === 'slot') {
      edOpenSlot(e.data.slot);
    } else if (e.data.rnb === 'set') {
      edOpenSet(e.data.key);
    } else if (e.data.rnb === 'link') {
      edOpenLink(e.data.key);
    }
  });

  function txSyncView() {
    $$('.tx-view button').forEach(function (x) { x.setAttribute('aria-pressed', x.dataset.view === tx.view ? 'true' : 'false'); });
  }
  $$('.tx-view button').forEach(function (b) {
    b.addEventListener('click', function () {
      if (tx.view === b.dataset.view) return;
      tx.view = b.dataset.view;
      txSyncView();
      txScaleFrame();
    });
  });
  var siteReloadBtn = $('siteReload');
  if (siteReloadBtn) siteReloadBtn.addEventListener('click', txReloadFrame);

  // ---------- the edit sheet ----------
  function txInput() { return $('txInputBox').firstChild; }
  function txActive(key, scroll) {
    if (tx.frame && tx.frame.contentWindow) txSend(tx.frame.contentWindow, { rnb: 'active', key: key, scroll: !!scroll });
  }
  function txOpen(key) {
    var f = txField(key);
    if (!f) return;
    tx.key = key;
    tx.from = tx.frame;
    tx.before = txPlain(f, txValue(f));
    $('txWhereEdit').textContent = f.page + ' · ' + f.section;
    $('txLabel').textContent = f.label;
    var box = $('txInputBox');
    box.textContent = '';
    var input;
    if (f.type === 'line') input = el('input', { type: 'text', maxlength: '200', 'aria-labelledby': 'txLabel' });
    else {
      var rows = f.type === 'list' ? Math.min(12, Math.max(4, txLines(txValue(f)).length + 1)) : f.type === 'text' ? 5 : 3;
      input = el('textarea', { rows: String(rows), maxlength: f.type === 'heading' ? '200' : '2000', 'aria-labelledby': 'txLabel' });
    }
    input.value = txPlain(f, txValue(f));
    input.addEventListener('input', txTyped);
    box.appendChild(input);
    var hint = f.hint || (f.type === 'list' ? 'One per line.' : f.type === 'heading' ? 'A new line starts a new line on the page. The colours stay as they are.' : '');
    $('txHint').textContent = hint;
    $('txHint').hidden = !hint;
    $('txMsg').hidden = true;
    txMarkReset();
    $('txSheet').hidden = false;
    txActive(key, true);
    setTimeout(function () { input.focus(); if (input.select && f.type === 'line') input.select(); }, 60);
  }
  function txMarkReset() {
    var f = txField(tx.key);
    $('txReset').hidden = !f || txInput().value.trim() === txPlain(f, f.default).trim();
  }
  function txTyped() {
    var f = txField(tx.key);
    var v = txInput().value;
    if (f.type === 'line') v = v.replace(/\s*\n\s*/g, ' ');
    v = txMarked(f, v);
    txShowEverywhere(f, v.trim() === '' ? f.default : v);
    txMarkReset();
  }
  function txClose(saved) {
    var f = txField(tx.key);
    if (!saved && f && txInput() && txInput().value !== tx.before) {
      if (!RnbUI.sure('Close without saving? The new words will be thrown away.')) return;
    }
    if (!saved && f) txShowEverywhere(f, txValue(f));
    $('txSheet').hidden = true;
    txActive(null);
    tx.key = null;
  }
  $$('#txSheet [data-close]').forEach(function (b) { b.addEventListener('click', function () { txClose(false); }); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('txSheet').hidden) txClose(false); });
  $('txReset').addEventListener('click', function () {
    var f = txField(tx.key);
    txInput().value = txPlain(f, f.default);
    txTyped();
    txInput().focus();
  });
  $('txForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = txField(tx.key);
    var v = txMarked(f, txInput().value);
    if (txInput().value === tx.before) return txClose(true);
    var btn = $('txSave');
    var body = {};
    body[f.key] = v.trim() === f.default.trim() ? '' : v;
    busy(btn, true);
    call('PUT', '/api/admin/content', body).then(function () {
      f.value = body[f.key] === '' ? '' : v.trim();
      txShowEverywhere(f, txValue(f));
      txClose(true);
      toast('Saved. It’s live on the website now.');
      // Update the "changed" counts on the page tabs.
      txRenderPages();
    }).catch(function (err) { say($('txMsg'), err.message, false); })
      .then(function () { busy(btn, false); });
  });
  window.addEventListener('beforeunload', function (e) {
    if (!$('txSheet').hidden && txInput() && txInput().value !== tx.before) { e.preventDefault(); e.returnValue = ''; }
  });

  // ---------- editors opened by tapping pictures and panels in the preview ----------
  var edGroup = null;
  function edOpen(title, where, body, hint, showSave) {
    $('edWhere').textContent = where || '';
    $('edTitle').textContent = title;
    $('edHint').textContent = hint || '';
    $('edHint').hidden = !hint;
    $('edMsg').hidden = true;
    $('edActions').hidden = !showSave;
    $('edBody').textContent = '';
    $('edBody').appendChild(body);
    $('edSheet').hidden = false;
  }
  $$('#edSheet [data-close]').forEach(function (b) { b.addEventListener('click', function () { $('edSheet').hidden = true; edGroup = null; }); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('edSheet').hidden) { $('edSheet').hidden = true; edGroup = null; } });

  function edOpenSlot(key) {
    var s = slotByKey(key);
    if (!s) return;
    var card = slotCard(s, { withWords: /^exp[123]$/.test(key) });
    var word = card.querySelector('.slot-word input');
    if (word) word.addEventListener('change', function () {
      var b = {}; b[key + '_label'] = word.value;
      call('PUT', '/api/admin/settings', b).then(function (ns) { settings = ns; toast('Saved'); txReloadFrame(); }).catch(function (err) { RnbUI.toast(err.message, 'bad'); });
    });
    edOpen(s.label, tx.page + ' · picture spot', card, s.where + (s.video ? ' Photos, or one short video.' : ''), false);
  }

  // Settings-backed panels: contact, socials, the two manual ticket cards,
  // the header tagline. Each opens a small form that saves straight away.
  var SET_GROUPS = {
    contact: { title: 'Contact details', hint: 'Shown in the footer of every page.', fields: [
      { k: 'contact_email', label: 'Email', type: 'email' },
      { k: 'phone', label: 'Phone', type: 'tel' },
      { k: 'address', label: 'Address', type: 'textarea', rows: 3 }
    ] },
    social: { title: 'Social media links', hint: 'Paste the link to each page. Leave a box empty to hide that icon.', fields: [
      { k: 'instagram_url', label: 'Instagram' }, { k: 'facebook_url', label: 'Facebook' },
      { k: 'tiktok_url', label: 'TikTok' }, { k: 'whatsapp_url', label: 'WhatsApp channel' },
      { k: 'youtube_url', label: 'YouTube' }
    ] },
    ticket1: { title: 'Ticket card 1', hint: 'The card shows until the end of its date, then hides by itself. With no date or no link, the card is hidden.', fields: [
      { k: 'ticket1_title', label: 'Event name' }, { k: 'ticket1_subtitle', label: 'Where' },
      { k: 'ticket1_label', label: 'Button text' }, { k: 'ticket1_url', label: 'Ticket website', url: true },
      { k: 'ticket1_date', label: 'Event date', type: 'date' }
    ] },
    ticket2: { title: 'Ticket card 2', hint: 'The card shows until the end of its date, then hides by itself. With no date or no link, the card is hidden.', fields: [
      { k: 'ticket2_title', label: 'Event name' }, { k: 'ticket2_subtitle', label: 'Where' },
      { k: 'ticket2_label', label: 'Button text' }, { k: 'ticket2_url', label: 'Ticket website', url: true },
      { k: 'ticket2_date', label: 'Event date', type: 'date' }
    ] },
    hero: { title: 'Header tagline', hint: 'The line under the big title at the top of the home page.', fields: [
      { k: 'hero_text', label: 'Tagline', type: 'textarea', rows: 3 }
    ] }
  };
  function edOpenSet(key) {
    var g = SET_GROUPS[key];
    if (!g) return;
    var wrap = el('div');
    g.fields.forEach(function (fd) {
      wrap.appendChild(el('label', { text: fd.label, for: 'ed_' + fd.k }));
      var input;
      if (fd.type === 'textarea') input = el('textarea', { id: 'ed_' + fd.k, rows: String(fd.rows || 3), maxlength: '2000' });
      else input = el('input', { id: 'ed_' + fd.k, type: fd.type === 'date' ? 'date' : 'text', maxlength: '300' });
      if (fd.url) input.setAttribute('inputmode', 'url');
      input.value = settings[fd.k] || '';
      wrap.appendChild(input);
    });
    edGroup = g;
    edOpen(g.title, tx.page, wrap, g.hint, true);
  }
  // Links marked data-link on the public pages: tap one in the preview and
  // type a new address. Saved into the link_overrides setting as JSON.
  var LINK_LABELS = {
    lnk_home_hero1: 'Home · big button 1', lnk_home_hero2: 'Home · big button 2',
    lnk_home_intro1a: 'Home · intro card button 1', lnk_home_intro1b: 'Home · intro card button 2',
    lnk_home_upcoming: 'Home · "view all events" link', lnk_home_experience: 'Home · experience "view all" link',
    lnk_home_merch: 'Home · shop button', lnk_home_recent: 'Home · recent events "view all" link',
    lnk_home_join1: 'Home · "book your night" panel', lnk_home_join2: 'Home · "see the photos" panel',
    lnk_footer_terms: 'Footer · Terms of Use', lnk_footer_privacy: 'Footer · Privacy & Cookies',
    lnk_footer_returns: 'Footer · Tickets, Returns & Refunds'
  };
  function linkMap() {
    try { return JSON.parse(settings.link_overrides || '{}') || {}; } catch (e) { return {}; }
  }
  function edOpenLink(key) {
    var map = linkMap();
    var wrap = el('div');
    wrap.appendChild(el('label', { text: 'Link address', for: 'ed_link_url' }));
    var input = el('input', { id: 'ed_link_url', type: 'text', inputmode: 'url', maxlength: '500', placeholder: 'https://… or /events' });
    input.value = map[key] || '';
    wrap.appendChild(input);
    wrap.appendChild(el('p', { class: 'hint', text: 'Leave empty to use the address the page came with. Relative addresses like /events or #tickets work too.' }));
    edGroup = { fields: [{ k: '__link__', label: 'Link' }] };
    edGroup.__save = function () {
      var v = input.value.trim();
      if (v && !/^(https?:\/\/|\/|#)/i.test(v)) { say($('edMsg'), 'That does not look like a web address. Use https://…, /page or #section.', false); return false; }
      var next = linkMap();
      if (v) next[key] = v; else delete next[key];
      var body = { link_overrides: JSON.stringify(next) };
      return call('PUT', '/api/admin/settings', body).then(function (s) {
        settings = s;
        $('edSheet').hidden = true;
        edGroup = null;
        toast('Link saved. The website is updated.');
        txReloadFrame();
        fillSiteExtra();
      }).catch(function (err) { say($('edMsg'), err.message, false); });
    };
    edOpen(LINK_LABELS[key] || 'Link', tx.page, wrap, 'Where this link takes people when they tap it.', true);
  }

  $('edSave').addEventListener('click', function () {
    if (!edGroup) return;
    if (edGroup.__save) { busy($('edSave'), true); edGroup.__save().then(function () { busy($('edSave'), false); }); return; }
    var body = {}, btn = $('edSave');
    edGroup.fields.forEach(function (fd) { var i = $('ed_' + fd.k); if (i) body[fd.k] = i.value; });
    busy(btn, true);
    call('PUT', '/api/admin/settings', body).then(function (s) {
      settings = s;
      $('edSheet').hidden = true;
      edGroup = null;
      toast('Saved. The website is updated.');
      txReloadFrame();
      fillSiteExtra();
    }).catch(function (err) { say($('edMsg'), err.message, false); })
      .then(function () { busy(btn, false); });
  });

  // ---------- "Not shown on the page": SEO text and hidden settings ----------
  var extraBuilt = false;
  function buildSiteExtra() {
    var box = $('siteExtra');
    if (!box) return;
    if (extraBuilt) { fillSiteExtra(); return; }
    extraBuilt = true;
    box.textContent = '';
    // content.js fields whose section has no page (browser tab / sharing).
    var meta = tx.fields.filter(function (f) {
      return (tx.sections || []).some(function (s) { return s.page === f.page && s.section === f.section && !s.url; });
    });
    if (meta.length) {
      box.appendChild(el('h3', { text: 'Search engines & sharing' }));
      box.appendChild(el('p', { class: 'hint', text: 'The title and description Google and shared links show.' }));
      meta.forEach(function (f) {
        box.appendChild(el('label', { text: f.label, for: 'x_' + f.key }));
        var input = f.type === 'text'
          ? el('textarea', { id: 'x_' + f.key, rows: '3', maxlength: '2000' })
          : el('input', { id: 'x_' + f.key, type: 'text', maxlength: '200' });
        input.dataset.kind = 'content';
        input.dataset.key = f.key;
        box.appendChild(input);
      });
    }
    box.appendChild(el('h3', { text: 'Site settings', style: 'margin-top:20px;' }));
    box.appendChild(el('p', { class: 'hint', text: 'This code proves to Google that the website is yours, so it can show up in searches. Siweni sets it up for you.' }));
    [{ k: 'about_text', label: 'About us', type: 'textarea', rows: 4 }, { k: 'reel_links', label: 'Reels in the app: paste one TikTok or YouTube link on each line. Words after the link show under the video. Instagram does not let its videos play in other apps, so share those from the app instead: switch to R&B, press +, choose Reel and pick the video.', type: 'textarea', rows: 6, max: '6000' }, { k: 'google_verification', label: 'Google verification code' }].forEach(function (fd) {
      box.appendChild(el('label', { text: fd.label, for: 'x_' + fd.k }));
      var input = fd.type === 'textarea'
        ? el('textarea', { id: 'x_' + fd.k, rows: String(fd.rows), maxlength: fd.max || '2000' })
        : el('input', { id: 'x_' + fd.k, type: 'text', maxlength: '200', autocomplete: 'off' });
      input.dataset.kind = 'settings';
      input.dataset.key = fd.k;
      box.appendChild(input);
    });
    box.appendChild(el('button', { class: 'btn btn-dark', type: 'button', text: 'Save', style: 'margin-top:8px;', onclick: saveSiteExtra }));
    fillSiteExtra();
  }
  function fillSiteExtra() {
    var box = $('siteExtra');
    if (!box) return;
    box.querySelectorAll('[data-kind]').forEach(function (input) {
      if (document.activeElement === input) return;
      if (input.dataset.kind === 'content') {
        var f = txField(input.dataset.key);
        input.value = f ? txPlain(f, txValue(f)) : '';
      } else input.value = settings[input.dataset.key] || '';
    });
  }
  function saveSiteExtra() {
    var box = $('siteExtra');
    var contentBody = {}, settingsBody = {}, btn = box.querySelector('.btn');
    box.querySelectorAll('[data-kind="content"]').forEach(function (i) { contentBody[i.dataset.key] = i.value; });
    box.querySelectorAll('[data-kind="settings"]').forEach(function (i) { settingsBody[i.dataset.key] = i.value; });
    busy(btn, true);
    var jobs = [];
    if (Object.keys(contentBody).length) {
      jobs.push(call('PUT', '/api/admin/content', contentBody).then(function () {
        Object.keys(contentBody).forEach(function (k) {
          var f = txField(k);
          if (f) f.value = contentBody[k].trim() === f.default.trim() ? '' : contentBody[k];
        });
        txRenderPages();
      }));
    }
    if (Object.keys(settingsBody).length) {
      jobs.push(call('PUT', '/api/admin/settings', settingsBody).then(function (s) { settings = s; }));
    }
    Promise.all(jobs).then(function () {
      toast('Saved.');
      txReloadFrame();
      fillSiteExtra();
    }).catch(function (err) { toast(err.message); })
      .then(function () { busy(btn, false); });
  }

  // ---------- Vendors (vendors.js on the server) ----------
  var vn = { list: [], events: [], kinds: [], filter: '', id: 0, money: 'in' };
  var VN_STATUS = { pending: 'To approve', approved: 'Approved', blocked: 'Blocked' };
  var VB_STATUS = { requested: 'Requested', confirmed: 'Confirmed', arrived: 'Arrived', cancelled: 'Cancelled' };
  function vnCents(text, field) {
    var v = String(text || '').replace(/[$,\s]/g, '');
    if (!v) return 0;
    if (!/^\d+(\.\d{1,2})?$/.test(v)) throw new Error(field + ' must be an amount of money, for example 50 or 50.00.');
    return Math.round(Number(v) * 100);
  }
  function vnTake(r) {
    vn.list = r.vendors; vn.events = r.events; vn.kinds = r.kinds;
    renderVendors();
    if (vn.id) renderBookings();
    return r;
  }
  function loadVendors() { return get('/api/admin/vendors').then(vnTake).catch(function (err) { toast(err.message); }); }
  function vnLive(b) { return b.status !== 'cancelled'; }
  function vnBooking(v) {
    var ev = $('vnEvent').value;
    var mine = v.bookings.filter(function (b) { return ev ? String(b.event_id) === ev : true; });
    var coming = mine.filter(function (b) { return new Date(b.starts_at).getTime() > Date.now() - 432e5; }).sort(function (a, b) { return new Date(a.starts_at) - new Date(b.starts_at); });
    return coming[0] || mine[0] || null;
  }
  function vnTone(s) { return s === 'approved' || s === 'arrived' ? 'ok' : s === 'pending' || s === 'requested' ? 'wait' : s === 'blocked' || s === 'cancelled' ? 'bad' : 'info'; }
  function renderVendors() {
    var evSel = $('vnEvent'), keep = evSel.value;
    evSel.textContent = '';
    evSel.appendChild(el('option', { value: '', text: 'Every event' }));
    vn.events.forEach(function (e) { evSel.appendChild(el('option', { value: String(e.id), text: e.title + ' · ' + fmtDate(e.starts_at) })); });
    evSel.value = keep;
    var q = ($('vnSearch').value || '').trim().toLowerCase(), ev = evSel.value;
    var rows = vn.list.filter(function (v) {
      if (vn.filter === 'pending' ? v.status !== 'pending' : vn.filter && v.money !== vn.filter) return false;
      if (ev && !v.bookings.some(function (b) { return String(b.event_id) === ev; })) return false;
      return !q || [v.name, v.kind, v.contact_name, v.phone, v.email, v.city].join(' ').toLowerCase().indexOf(q) !== -1;
    });
    var body = $('vnBody');
    body.textContent = '';
    rows.forEach(function (v) {
      var b = vnBooking(v), left = b ? b.fee_cents - b.paid_cents : 0;
      var tr = el('tr', {}, [
        el('td', {}, [el('div', { class: 'crm-who' }, [
          el('span', { class: 'crm-av vn-av vn-' + v.money, text: v.name.charAt(0).toUpperCase() }),
          el('span', { class: 'crm-nm' }, [el('b', { text: v.name }), el('small', { text: [v.contact_name, v.phone].filter(Boolean).join(' · ') || 'No contact yet' })])
        ])]),
        el('td', {}, [el('span', { class: 'crm-badge', text: v.kind }), el('small', { class: 'vn-dir', text: v.money === 'in' ? 'Pays you' : 'You pay' })]),
        el('td', {}, b ? [el('b', { class: 'vn-ev', text: b.event_title }), el('small', { class: 'vn-dir', text: [fmtDate(b.starts_at), b.stall].filter(Boolean).join(' · ') })] : [el('span', { class: 'muted', text: 'Not booked' })]),
        el('td', { text: b ? dollars(b.fee_cents) : '-' }),
        el('td', {}, b ? [el('span', { text: dollars(b.paid_cents) }), left > 0 && vnLive(b) ? el('small', { class: 'vn-dir due', text: dollars(left) + ' left' }) : null] : [document.createTextNode('-')]),
        el('td', {}, [el('span', { class: 'crm-badge ' + vnTone(v.status), text: VN_STATUS[v.status] })]),
        el('td', { class: 'crm-act' }, [
          v.phone ? el('a', { class: 'crm-del crm-chat', href: 'https://wa.me/' + (v.phone.charAt(0) === '+' ? v.phone.slice(1) : '263' + v.phone.replace(/^0/, '')), target: '_blank', rel: 'noopener', text: 'Chat' }) : null,
          el('button', { class: 'crm-del crm-chat', type: 'button', text: 'Open', onclick: function () { openVendor(v); } })
        ])
      ]);
      body.appendChild(tr);
    });
    var bookings = [];
    vn.list.forEach(function (v) { v.bookings.filter(vnLive).forEach(function (b) { bookings.push({ v: v, b: b }); }); });
    function owed(money) { return bookings.filter(function (x) { return x.v.money === money && x.b.status !== 'requested'; }).reduce(function (a, x) { a.n += x.b.fee_cents > x.b.paid_cents ? 1 : 0; a.c += x.b.fee_cents - x.b.paid_cents; return a; }, { n: 0, c: 0 }); }
    var next = vn.events.filter(function (e) { return new Date(e.starts_at).getTime() > Date.now() - 432e5; }).sort(function (a, b) { return new Date(a.starts_at) - new Date(b.starts_at); })[0];
    var i = owed('in'), o = owed('out'), wait = vn.list.filter(function (v) { return v.status === 'pending'; }).length;
    $('vnAll').textContent = String(vn.list.length);
    $('vnAllNote').textContent = wait ? wait + ' to approve' : 'All reviewed';
    $('vnNext').textContent = String(next ? bookings.filter(function (x) { return x.b.event_id === next.id; }).length : 0);
    $('vnNextNote').textContent = next ? next.title : 'No event coming up';
    $('vnIn').textContent = dollars(i.c); $('vnInNote').textContent = i.n ? i.n + ' not fully paid' : 'Nothing outstanding';
    $('vnOut').textContent = dollars(o.c); $('vnOutNote').textContent = o.n ? o.n + ' still to pay' : 'Nothing outstanding';
    $('vnCount').textContent = rows.length + ' shown';
    $('vnEmpty').hidden = vn.list.length > 0;
    $('vendorsBadge').hidden = !wait; $('vendorsBadge').textContent = String(wait);
  }
  function vnSetMoney(v) {
    vn.money = v;
    $$('#vnMoney button').forEach(function (b) { b.setAttribute('aria-checked', b.dataset.val === v ? 'true' : 'false'); });
  }
  function openVendor(v) {
    vn.id = v ? v.id : 0;
    $('vnTitle').textContent = v ? v.name : 'Add vendor';
    $('vnKind').textContent = '';
    vn.kinds.forEach(function (k) { $('vnKind').appendChild(el('option', { value: k, text: k })); });
    $('vnName').value = v ? v.name : ''; $('vnKind').value = v ? v.kind : vn.kinds[0]; $('vnStatus').value = v ? v.status : 'approved';
    $('vnContact').value = v ? v.contact_name : ''; $('vnPhone').value = v ? v.phone : ''; $('vnEmail').value = v ? v.email : '';
    $('vnCity').value = v ? v.city : ''; $('vnNotes').value = v ? v.notes : '';
    vnSetMoney(v ? v.money : 'in');
    $('vnMsg').hidden = true;
    $('vnDelete').hidden = !v;
    $('vnBookings').hidden = !v;
    vnPortal(v);
    if (v) renderBookings();
    openDrawer('vendorDrawer');
  }
  // Where the vendor stands with their own login (/vendor).
  function vnPortal(v) {
    $('vnPortal').hidden = !v;
    if (!v) return;
    $('vnPortalText').textContent = v.can_log_in
      ? 'They log in at ' + location.host + '/vendor' + (v.last_login_at ? ', last on ' + fmtDate(v.last_login_at) : '') + '. ' + (v.item_count ? v.item_count + ' items listed. ' : '') + 'A new link lets them choose a new password.'
      : v.invited ? 'Invited, but they have not opened the link yet. A new link replaces the old one.' : 'No login yet. Send them a link and they choose their own password.';
    $('vnInvite').textContent = v.can_log_in ? 'Make a new password link' : 'Make invite link';
  }
  $('vnInvite').addEventListener('click', function () {
    var btn = this, v = vn.list.filter(function (x) { return x.id === vn.id; })[0];
    busy(btn, true, 'Making the link…');
    call('POST', '/api/admin/vendors/' + vn.id + '/invite').then(function (r) {
      var text = 'Hi' + (v.contact_name ? ' ' + v.contact_name : '') + '! Here is your RnB Dancehall Lovers vendor workspace for ' + v.name + '. Open this link to choose your password: ' + r.link;
      var input = el('input', { type: 'text', class: 'ui-copy', readonly: true }); input.value = r.link;
      RnbUI.popup({ title: 'Invite link for ' + v.name, text: 'It works once and lasts ' + r.days + ' days. Only send it to them.', icon: 'link', body: input, no: v.phone ? 'Copy' : 'Close', yes: v.phone ? 'Send on WhatsApp' : 'Copy' }).then(function (yes) {
        if (yes && v.phone) window.open('https://wa.me/' + (v.phone.charAt(0) === '+' ? v.phone.slice(1) : '263' + v.phone.replace(/^0/, '')) + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
        else if (yes || (yes === false && v.phone)) RnbUI.copy(r.link, 'Copy the invite link');
      });
      return loadVendors();
    }).catch(function (err) { toast(err.message); }).then(function () { busy(btn, false); });
  });
  function renderBookings() {
    var v = vn.list.filter(function (x) { return x.id === vn.id; })[0];
    if (!v) return;
    var box = $('vnBookList');
    box.textContent = '';
    if (!v.bookings.length) box.appendChild(el('p', { class: 'muted', text: 'Not booked for any event yet.' }));
    v.bookings.forEach(function (b) {
      var stall = el('input', { type: 'text', value: b.stall, maxlength: '60', 'aria-label': 'Stall or role' });
      var fee = el('input', { type: 'text', inputmode: 'decimal', value: String(b.fee_cents / 100), 'aria-label': 'Fee in USD' });
      var paid = el('input', { type: 'text', inputmode: 'decimal', value: String(b.paid_cents / 100), 'aria-label': 'Paid in USD' });
      var st = el('select', { 'aria-label': 'Booking status' }, Object.keys(VB_STATUS).map(function (k) { return el('option', { value: k, text: VB_STATUS[k] }); }));
      st.value = b.status;
      function save(btn, whole) {
        var out;
        try { out = { stall: stall.value, fee_cents: vnCents(fee.value, 'The fee'), paid_cents: whole ? vnCents(fee.value, 'The fee') : vnCents(paid.value, 'The amount paid'), status: st.value, note: b.note }; }
        catch (err) { toast(err.message); return; }
        busy(btn, true, 'Saving…');
        call('PUT', '/api/admin/vendors/bookings/' + b.id, out).then(vnTake).then(function () { toast('Booking saved'); }).catch(function (err) { toast(err.message); busy(btn, false); });
      }
      box.appendChild(el('div', { class: 'vn-book' }, [
        el('div', { class: 'vn-book-head' }, [el('b', { text: b.event_title }), el('span', { class: 'crm-badge ' + vnTone(b.status), text: VB_STATUS[b.status] })]),
        el('small', { class: 'muted', text: fmtDate(b.starts_at) }),
        el('div', { class: 'vn-four' }, [
          el('div', {}, [el('label', { text: 'Stall or role' }), stall]), el('div', {}, [el('label', { text: 'Status' }), st]),
          el('div', {}, [el('label', { text: 'Fee (USD)' }), fee]), el('div', {}, [el('label', { text: 'Paid (USD)' }), paid])
        ]),
        el('div', { class: 'btn-row' }, [
          el('button', { class: 'btn btn-dark btn-sm', type: 'button', text: 'Save', onclick: function () { save(this); } }),
          b.paid_cents < b.fee_cents ? el('button', { class: 'btn btn-green btn-sm', type: 'button', text: 'Mark fully paid', onclick: function () { save(this, true); } }) : null,
          b.paid_cents ? null : el('button', { class: 'btn btn-danger btn-sm', type: 'button', text: 'Remove', onclick: function () {
            call('DELETE', '/api/admin/vendors/bookings/' + b.id).then(vnTake).catch(function (err) { toast(err.message); });
          } })
        ])
      ]));
    });
    var sel = $('vbEvent'), booked = v.bookings.map(function (b) { return b.event_id; });
    sel.textContent = '';
    vn.events.filter(function (e) { return booked.indexOf(e.id) === -1; }).forEach(function (e) { sel.appendChild(el('option', { value: String(e.id), text: e.title + ' · ' + fmtDate(e.starts_at) })); });
    $('vnBookForm').hidden = !sel.options.length;
  }
  $('vnAdd').addEventListener('click', function () { openVendor(null); });
  $('vnOpen').addEventListener('click', function () {
    var tab = window.open('', '_blank'); // opened on the press itself, or phones block it
    call('POST', '/api/admin/vendors/workspace').then(function () { if (tab) tab.location = '/vendor'; else location.href = '/vendor'; loadVendors(); })
      .catch(function (err) { if (tab) tab.close(); toast(err.message); });
  });
  $('vnSearch').addEventListener('input', renderVendors);
  $('vnEvent').addEventListener('change', renderVendors);
  $$('#vnSeg button').forEach(function (b) { b.addEventListener('click', function () {
    vn.filter = b.dataset.val;
    $$('#vnSeg button').forEach(function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); });
    renderVendors();
  }); });
  $$('#vnMoney button').forEach(function (b) { b.addEventListener('click', function () { vnSetMoney(b.dataset.val); }); });
  $('vendorForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('vnSave'), isNew = !vn.id;
    busy(btn, true, 'Saving…');
    call(isNew ? 'POST' : 'PUT', '/api/admin/vendors' + (isNew ? '' : '/' + vn.id), {
      name: $('vnName').value, kind: $('vnKind').value, status: $('vnStatus').value, money: vn.money, contact_name: $('vnContact').value,
      phone: $('vnPhone').value, email: $('vnEmail').value, city: $('vnCity').value, notes: $('vnNotes').value
    }).then(function (r) {
      if (isNew) vn.id = r.id;
      vnTake(r);
      $('vnMsg').hidden = true; $('vnTitle').textContent = $('vnName').value; $('vnDelete').hidden = false; $('vnBookings').hidden = false;
      toast(isNew ? 'Vendor added. You can book them for an event below.' : 'Vendor saved');
    }).catch(function (err) { say($('vnMsg'), err.message, false); }).then(function () { busy(btn, false); });
  });
  $('vnDelete').addEventListener('click', function () {
    if (!RnbUI.sure('Delete ' + $('vnName').value + ' and their bookings? This can’t be undone.')) return;
    call('DELETE', '/api/admin/vendors/' + vn.id).then(function (r) { vn.id = 0; vnTake(r); closeDrawers(); toast('Vendor deleted'); }).catch(function (err) { say($('vnMsg'), err.message, false); });
  });
  $('vnBookForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var fee;
    try { fee = vnCents($('vbFee').value, 'The fee'); } catch (err) { toast(err.message); return; }
    call('POST', '/api/admin/vendors/' + vn.id + '/bookings', { event_id: Number($('vbEvent').value), stall: $('vbStall').value, fee_cents: fee, status: 'confirmed' })
      .then(function (r) { vnTake(r); $('vbStall').value = ''; $('vbFee').value = ''; toast('Booked'); }).catch(function (err) { toast(err.message); });
  });

  // Notifications: what is waiting for someone. On the Overview page and behind the bell on every page.
  var NOTE_IC = {
    ticket: '<path d="M4 7h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4z"/>', shield: '<path d="M12 3l7 3v6c0 4.400-3 7.400-7 9-4-1.600-7-4.600-7-9V6z"/><path d="M12 8v5M12 16h.01"/>', bag: '<path d="M6 7h12l1 14H5z"/><path d="M9 7V6a3 3 0 0 1 6 0v1"/>',
    money: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/>', store: '<path d="M4 9l1-5h14l1 5M4 9v11h16V9M10 20v-6h4v6"/>', tag: '<path d="M4 4h8l8 8-8 8-8-8z"/><path d="M8 8h.01"/>' };
  function noteKey(i) { return i.goto + ':' + i.title; }
  function hiddenNotes() { try { return JSON.parse(localStorage.getItem('rnbNotesOff') || '[]'); } catch (e) { return []; } }
  function noteCard(i) {
    var ic = el('span', { class: 'note-ic', 'aria-hidden': 'true' });
    ic.innerHTML = '<svg viewBox="0 0 24 24">' + (NOTE_IC[i.icon] || NOTE_IC.tag) + '</svg>';
    return el('div', { class: 'note' }, [ic, el('div', { class: 'note-t' }, [el('b', { text: i.title }), el('span', { text: i.text }),
      el('button', { class: 'note-go', type: 'button', text: i.action, onclick: function () { $('bellMenu').hidden = true; $('bellBtn').setAttribute('aria-expanded', 'false'); goTo(i.goto, i.evm); } })]),
      el('button', { class: 'note-x', type: 'button', 'aria-label': 'Hide this notification', title: 'Hide', text: '×', onclick: function (e) {
        e.stopPropagation();
        try { localStorage.setItem('rnbNotesOff', JSON.stringify(hiddenNotes().concat(noteKey(i)).slice(-60))); } catch (err) { /* private mode */ }
        showNotes(noteAll);
      } })]);
  }
  var noteAll = [];
  function showNotes(items) {
    noteAll = items;
    var off = hiddenNotes(), list = items.filter(function (i) { return off.indexOf(noteKey(i)) === -1; });
    ['ovTodoList', 'bellList'].forEach(function (id) { var box = $(id); box.textContent = ''; list.forEach(function (i) { box.appendChild(noteCard(i)); }); });
    if (!list.length) $('bellList').appendChild(el('p', { class: 'hint', text: 'Nothing is waiting for you.' }));
    $('ovTodo').hidden = !list.length;
    $('ovTodoN').textContent = $('bellN').textContent = String(list.length);
    $('bellN').hidden = !list.length;
  }
  function loadAttention() { get('/api/admin/attention').then(function (r) { showNotes(r.items); }).catch(function () { $('ovTodo').hidden = true; }); }
  $('bellBtn').addEventListener('click', function (e) { e.stopPropagation(); var m = $('bellMenu'); m.hidden = !m.hidden; this.setAttribute('aria-expanded', String(!m.hidden)); if (!m.hidden) loadAttention(); });
  document.addEventListener('click', function (e) { if (!$('bellMenu').hidden && !$('bellMenu').contains(e.target)) { $('bellMenu').hidden = true; $('bellBtn').setAttribute('aria-expanded', 'false'); } });

  // ---------- Contacts ----------
  var ctState = { list: [], filter: '' };
  function ctBadge(n) { $('contactsBadge').hidden = !n; $('contactsBadge').textContent = String(n); }
  function checkContacts() { get('/api/admin/contacts').then(function (r) { ctState.list = r.contacts; ctBadge(r.unseen); updateOverviewTiles(); }).catch(function () {}); }
  function loadContacts() {
    get('/api/admin/contacts').then(function (r) {
      ctState.list = r.contacts;
      renderContacts();
      if (r.unseen) call('POST', '/api/admin/contacts/seen').then(function () { ctBadge(0); }).catch(function () {});
    }).catch(function (err) { toast(err.message); });
  }
  // Add credit for money received another way, or take a mistake back off.
  function creditBox(c) {
    var amount = el('input', { type: 'text', inputmode: 'decimal', placeholder: 'Amount in dollars, e.g. 20 or -5', 'aria-label': 'Amount' });
    var note = el('input', { type: 'text', maxlength: '200', placeholder: 'Reason, e.g. Paid cash at the door', 'aria-label': 'Reason' });
    RnbUI.popup({ title: 'Credit for ' + (c.name || c.buyer_email), text: c.buyer_email + ' has ' + dollars(c.credit_cents || 0) + ' now.', body: el('div', { class: 'cr-form' }, [amount, note]), yes: 'Save', no: 'Cancel', focus: amount, onYes: function () {
      var v = amount.value.replace(/[$,\s]/g, '');
      if (!/^-?\d+(\.\d{1,2})?$/.test(v) || !Number(v) || !note.value.trim()) { RnbUI.toast('Please type an amount and a reason.', 'bad'); return false; }
      call('POST', '/api/admin/accounts/' + c.buyer_id + '/credit', { cents: Math.round(Number(v) * 100), note: note.value }).then(function (r) { RnbUI.toast('Saved. The balance is now ' + dollars(r.balance_cents) + '.'); loadContacts(); }).catch(function (err) { RnbUI.toast(err.message, 'bad'); });
    } });
  }
  function renderContacts() {
    var q = ($('ctSearch').value || '').trim().toLowerCase();
    var rows = ctState.list.filter(function (c) {
      if (ctState.filter && c.source !== ctState.filter) return false;
      return !q || [c.name, c.phone, c.email].join(' ').toLowerCase().indexOf(q) !== -1;
    });
    var body = $('ctBody');
    body.textContent = '';
    var SRC = { order: 'Shop order', tickets: 'Ticket buyer', signup: 'Updates signup', account: 'Account' };
    rows.forEach(function (c) {
      var tr = document.createElement('tr');
      if (c.source !== 'order' && !c.seen) tr.className = 'ct-new';
      function cell() { var d = document.createElement('td'); tr.appendChild(d); return d; }
      function badge(text, tone) { var b = document.createElement('span'); b.className = 'crm-badge ' + (tone || ''); b.textContent = text; return b; }
      var who = cell(), box = document.createElement('div'), av = document.createElement('span'), nm = document.createElement('span');
      box.className = 'crm-who'; av.className = 'crm-av'; av.textContent = (c.name || '?').trim().charAt(0).toUpperCase();
      nm.className = 'crm-nm'; var b1 = document.createElement('b'); b1.textContent = c.name || '';
      nm.appendChild(b1);
      if (c.email) { var m = document.createElement('a'); m.href = 'mailto:' + c.email; m.textContent = c.email; nm.appendChild(m); }
      if (c.source === 'account' && (c.city || c.address)) {
        var place = document.createElement('small'); place.textContent = [c.city, c.address].filter(Boolean).join(' · '); nm.appendChild(place);
      }
      box.appendChild(av); box.appendChild(nm); who.appendChild(box);
      var wa = cell();
      if (c.phone) {
        var a = document.createElement('a');
        a.href = 'https://wa.me/' + (c.phone.charAt(0) === '+' ? c.phone.slice(1) : '263' + c.phone.replace(/^0/, ''));
        a.target = '_blank'; a.rel = 'noopener'; a.textContent = c.phone;
        wa.appendChild(a);
      }
      cell().appendChild(badge(SRC[c.source] || 'Website', 'src-' + (c.source || 'signup')));
      var it = cell(); it.className = 'crm-int';
      (c.interests || []).forEach(function (i) { it.appendChild(badge(i)); });
      if (c.source === 'account') {
        if (c.orders) it.appendChild(badge(c.orders + ' order' + (c.orders === 1 ? '' : 's')));
        if (c.credit_cents) it.appendChild(badge(dollars(c.credit_cents) + ' credit', 'ok'));
        if (c.spent_cents) it.appendChild(badge(dollars(Number(c.spent_cents) || 0) + ' spent'));
        if (c.last_login_at) it.appendChild(badge('Last login ' + fmtDate(c.last_login_at)));
        if (c.last_order_at) it.appendChild(badge('Last order ' + fmtDate(c.last_order_at)));
      }
      cell().appendChild(badge(c.consent ? 'Agreed' : 'Not agreed', c.consent ? 'ok' : 'off'));
      var added = cell(); added.textContent = fmtDate(c.created_at); added.className = 'crm-date';
      var act = cell(); act.className = 'crm-act';
      if (c.buyer_id) act.appendChild(el('button', { class: 'crm-del crm-chat', type: 'button', text: 'Credit', title: 'Add or take off account credit', onclick: function () { creditBox(c); } }));
      if (c.phone) {
        var chat = document.createElement('button');
        chat.type = 'button'; chat.className = 'crm-del crm-chat'; chat.textContent = 'Chat';
        chat.title = 'Open a WhatsApp chat with ' + (c.name || c.phone);
        chat.addEventListener('click', function () { openChat(c); });
        act.appendChild(chat);
      }
      if (c.id) {
        var del = document.createElement('button');
        del.type = 'button'; del.className = 'crm-del'; del.textContent = 'Remove';
        del.addEventListener('click', function () {
          if (!RnbUI.sure('Remove ' + c.name + ' from your contacts? Do this when someone asks you to stop messaging them.')) return;
          call('DELETE', '/api/admin/contacts/' + c.id).then(function () { toast(c.name + ' removed'); loadContacts(); }).catch(function (err) { toast(err.message); });
        });
        act.appendChild(del);
      }
      body.appendChild(tr);
    });
    var all = ctState.list, week = Date.now() - 7 * 864e5;
    function count(src) { return all.filter(function (c) { return c.source === src; }).length; }
    var agreed = all.filter(function (c) { return c.consent; }).length;
    $('stAll').textContent = String(all.length);
    $('stAllNote').textContent = count('signup') + ' signups · ' + count('account') + ' accounts · ' + count('order') + ' shop';
    $('stTix').textContent = String(count('tickets'));
    $('stAgree').textContent = String(agreed);
    $('stAgreeNote').textContent = all.length ? Math.round(agreed / all.length * 100) + '% of everyone' : '';
    $('stNew').textContent = String(all.filter(function (c) { return new Date(c.updated_at || c.created_at).getTime() > week; }).length);
    $('ctCount').textContent = rows.length + ' shown';
    $('ctEmpty').hidden = all.length > 0;
    updateBroadcastNote();
  }
  $('ctSearch').addEventListener('input', renderContacts);
  $$('#ctSeg button').forEach(function (b) {
    b.addEventListener('click', function () {
      $$('#ctSeg button').forEach(function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); });
      ctState.filter = b.dataset.val; renderContacts();
    });
  });

  // Only people who ticked "Agreed" may be messaged with news or offers - the
  // Cyber and Data Protection Act asks for that agreement first.
  function agreedContacts() {
    return (ctState.list || []).filter(function (c) { return c.consent === true; });
  }
  // A WhatsApp number in the international form the link needs: a local
  // "0771 234 567" becomes "263771234567".
  function waNumber(phone) {
    var p = String(phone || '').replace(/[^\d+]/g, '');
    if (p.charAt(0) === '+') return p.slice(1);
    if (p.charAt(0) === '0') return '263' + p.slice(1);
    return p;
  }
  function waLink(phone, text) {
    var num = waNumber(phone);
    return num ? 'https://wa.me/' + num + (text ? '?text=' + encodeURIComponent(text) : '') : '';
  }
  // "Chat": open a WhatsApp chat with one contact, greeting already typed.
  function openChat(c) {
    var first = (c.name || '').split(' ')[0];
    var hello = 'Hi' + (first ? ' ' + first : '') + '! This is RnB Dancehall Lovers. ';
    var url = waLink(c.phone, hello);
    if (url) window.open(url, '_blank', 'noopener');
  }

  // Who a broadcast will reach.
  function updateBroadcastNote() {
    var note = $('ctBcNote');
    if (!note) return;
    var agreed = agreedContacts();
    var wa = agreed.filter(function (c) { return c.phone; }).length;
    note.textContent = 'This reaches ' + peopleCount(wa) + ' on WhatsApp' + (newsState ? ' and ' + newsState.people + ' by email' : '') + '.' +
      (newsState && newsState.people > newsState.daily ? ' Emails go out at up to ' + newsState.daily + ' a day, so everyone gets it within ' + Math.ceil(newsState.people / newsState.daily) + ' days.' : '');
  }
  function broadcastWhatsApp() {
    var msg = $('ctBcMsg');
    var text = $('ctMsg').value.trim();
    var people = agreedContacts().filter(function (c) { return c.phone; });
    if (!people.length) { say(msg, 'No contacts who agreed have a WhatsApp number yet.', false); return; }
    if (!text) { say(msg, 'Write your message first.', false); return; }
    say(msg, 'Opening ' + plural(people.length, 'WhatsApp chat') + '. Tap send in each chat. If only the first one opens, allow pop-ups for this site and press the button again.', true);
    // One chat per contact, spaced out. Browsers block more than one pop-up at a
    // time, so the person may need to allow pop-ups and try again.
    people.forEach(function (c, i) {
      setTimeout(function () {
        var url = waLink(c.phone, text);
        if (url) window.open(url, '_blank', 'noopener');
      }, i * 700);
    });
  }
  // Email goes out from the website itself (news.js), a batch at a time.
  function sendNews(test) {
    var msg = $('ctBcMsg'), btn = $(test ? 'ctEmailTest' : 'ctEmailAll');
    var body = { subject: $('ctSubject').value.trim(), body: $('ctMsg').value.trim(), test: test };
    if (!body.subject || !body.body) { say(msg, 'Write a subject and a message first.', false); return; }
    var n = newsState ? newsState.people : 0;
    if (!test && !n) { say(msg, 'No contacts who agreed have an email address yet.', false); return; }
    if (!test && !RnbUI.sure('Email this to ' + peopleCount(n) + ' now? It cannot be taken back.')) return;
    busy(btn, true, 'Sending…');
    call('POST', '/api/admin/news', body).then(function (r) {
      say(msg, test ? 'Test sent to ' + r.test + '.' : 'On its way to ' + peopleCount(r.people) + '.', true);
      if (!test) { $('ctMsg').value = ''; $('ctSubject').value = ''; }
      return loadNews();
    }).catch(function (err) { say(msg, err.message, false); }).then(function () { busy(btn, false); });
  }
  var newsState = null;
  function loadNews() {
    return get('/api/admin/news').then(function (r) {
      newsState = r;
      $('ctPhones').hidden = !r.phones;
      updateBroadcastNote();
      var box = $('ctSent');
      box.textContent = '';
      if (!r.jobs.length) return;
      box.appendChild(el('h4', { text: 'Sent before' }));
      r.jobs.forEach(function (j) {
        var bits = [j.sent < j.total ? j.sent + ' of ' + j.total + ' sent so far' : peopleCount(j.total)];
        if (r.tracked && j.delivered) bits.push(j.delivered + ' delivered');
        if (j.failed) bits.push(j.failed + ' did not arrive');
        box.appendChild(el('p', {}, [el('b', { text: j.subject }), el('span', { text: fmtDate(j.created_at) + ' · ' + bits.join(' · ') })]));
      });
    }).catch(function () { /* the note stays as it was */ });
  }
  $('ctWaAll').addEventListener('click', broadcastWhatsApp);
  $('ctEmailAll').addEventListener('click', function () { sendNews(false); });
  // A notification on every phone with "Event news" switched on in the app.
  $('ctPhones').addEventListener('click', function () {
    var msg = $('ctBcMsg'), btn = this, body = { subject: $('ctSubject').value.trim(), body: $('ctMsg').value.trim() };
    if (!body.subject || !body.body) { say(msg, 'Write a subject and a message first.', false); return; }
    if (!RnbUI.sure('Send this to every phone with event news switched on? It cannot be taken back.')) return;
    busy(btn, true, 'Sending…');
    call('POST', '/api/admin/news/phones', body).then(function () { say(msg, 'Sent to phones.', true); })
      .catch(function (err) { say(msg, err.message, false); }).then(function () { busy(btn, false); });
  });
  $('ctEmailTest').addEventListener('click', function () { sendNews(true); });

  // ---------- Legal & compliance (Governance) ----------
  // The owner's own filing cabinet for registrations, licences, permits and
  // policies. The panel only records and reminds; it never checks with a
  // regulator, and saving a document here is not regulatory approval.
  var legalState = { docs: [] };
  function loadLegal() {
    get('/api/admin/legal').then(function (r) {
      legalState.docs = r.documents || [];
      renderLegal();
    }).catch(function (err) { toast(err.message); });
  }
  // Whole days from today until a YYYY-MM-DD date (negative when it has passed).
  function daysUntil(dateStr) {
    if (!dateStr) return null;
    var t = Date.parse(dateStr + 'T00:00:00Z');
    if (isNaN(t)) return null;
    var p = parts();
    return Math.round((t - Date.parse(p.year + '-' + p.month + '-' + p.day + 'T00:00:00Z')) / 864e5);
  }
  function expiryBadge(dateStr) {
    var d = daysUntil(dateStr);
    if (d === null) return el('span', { class: 'lg-badge none', text: 'No expiry' });
    if (d < 0) return el('span', { class: 'lg-badge expired', text: 'Expired ' + plural(Math.abs(d), 'day') + ' ago' });
    if (d <= 60) return el('span', { class: 'lg-badge soon', text: 'Expires in ' + plural(d, 'day') });
    return el('span', { class: 'lg-badge ok', text: 'Valid until ' + fmtDate(dateStr) });
  }
  function resetLegalForm() {
    $('legalForm').reset();
    $('lgId').value = '';
    $('legalFormTitle').textContent = 'Add a document';
    $('lgSubmit').textContent = 'Add document';
    $('lgCancel').hidden = true;
    $('lgMsg').hidden = true;
    $('lgFileId').value = '';
    $('lgDropName').textContent = 'Drop the file here, or click to choose';
    $('lgDates').hidden = true; $('lgRead').hidden = true;
  }
  // The dates are read out of the file. They can be corrected when editing a saved document.
  function lgDates(file) {
    var note = $('lgRead');
    function put(text) { note.textContent = text; note.hidden = false; }
    put('Reading the dates in this document…');
    return window.RnbDoc.read(file).then(function (d) {
      $('lgExpiry').value = d.expiry; $('lgIssue').value = d.issue;
      put(d.expiry ? 'Expiry date found: ' + fmtDate(d.expiry) + '. You get a notification 60 days before.' : 'No expiry date found in this document. If it has one, save it, then press Edit to add the date.');
    }).catch(function () { put('This file could not be read. Save it, then press Edit to add the expiry date.'); });
  }
  function editLegal(d) {
    resetLegalForm();
    $('lgDates').hidden = false;
    $('lgId').value = d.id;
    $('lgName').value = d.name || '';
    $('lgCategory').value = d.category || 'Other';
    $('lgRef').value = d.reference || '';
    $('lgAuthority').value = d.authority || '';
    $('lgIssue').value = d.issue_date || '';
    $('lgExpiry').value = d.expiry_date || '';
    $('lgOwner').value = d.owner || '';
    $('lgLink').value = d.link || '';
    $('lgFileId').value = d.file_id || '';
    $('lgDropName').textContent = d.file_id ? 'File attached, drop another to replace' : 'Drop the file here, or click to choose';
    $('legalFormTitle').textContent = 'Edit document';
    $('lgSubmit').textContent = 'Save changes';
    $('lgCancel').hidden = false;
    $('legalForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function renderLegal() {
    var docs = (legalState.docs || []).slice().sort(function (a, b) {
      var da = daysUntil(a.expiry_date), db = daysUntil(b.expiry_date);
      if (da === null) return db === null ? 0 : 1;
      if (db === null) return -1;
      return da - db;
    });
    var soon = 0, expired = 0;
    docs.forEach(function (d) { var n = daysUntil(d.expiry_date); if (n !== null && n < 0) expired++; else if (n !== null && n <= 60) soon++; });
    $('lgTotal').textContent = String(docs.length);
    $('lgSoon').textContent = String(soon);
    $('lgExpired').textContent = String(expired);
    var table = $('lgTable');
    table.textContent = '';
    $('lgEmpty').hidden = docs.length > 0;
    if (!docs.length) return;
    table.appendChild(el('thead', null, [el('tr', null, ['Document', 'Category', 'Reference', 'Authority', 'Responsible', 'Issued', 'Expiry', ''].map(function (h) {
      return el('th', { text: h, scope: 'col' });
    }))]));
    var tbody = el('tbody');
    docs.forEach(function (d) {
      tbody.appendChild(el('tr', null, [
        el('td', null, [el('b', { text: d.name }), d.file_id ? el('a', { href: '/api/admin/legal/file/' + d.file_id, target: '_blank', rel: 'noopener', text: 'Open file', style: 'display:block;font-size:12px;text-decoration:underline' }) : null, d.link && !d.file_id ? el('a', { href: d.link, target: '_blank', rel: 'noopener', text: 'Open link', style: 'display:block;font-size:12px;text-decoration:underline' }) : (d.link ? el('a', { href: d.link, target: '_blank', rel: 'noopener', text: 'Cloud link', style: 'display:block;font-size:12px;text-decoration:underline' }) : null)]),
        el('td', null, [el('span', { class: 'crm-badge', text: d.category || 'Other' })]),
        el('td', { text: d.reference || '-' }),
        el('td', { text: d.authority || '-' }),
        el('td', { text: d.owner || '-' }),
        el('td', { class: 'crm-date', text: d.issue_date ? fmtDate(d.issue_date) : '-' }),
        el('td', null, [expiryBadge(d.expiry_date)]),
        el('td', { style: 'text-align:right;white-space:nowrap' }, [
          el('button', { class: 'crm-del', type: 'button', text: 'Edit', onclick: function () { editLegal(d); } }),
          el('button', { class: 'crm-del', type: 'button', text: 'Remove', style: 'margin-left:6px', onclick: function () {
            if (!RnbUI.sure('Remove "' + d.name + '" from your compliance list?')) return;
            call('DELETE', '/api/admin/legal/' + d.id).then(function (r) { legalState.docs = r.documents; renderLegal(); toast('Document removed'); })
              .catch(function (err) { toast(err.message); });
          } })
        ])
      ]));
    });
    table.appendChild(tbody);
  }
  // Legal document file: drop or pick a file, it uploads straight away and the
  // doc keeps the file id (served from /media/<id>) instead of a cloud link.
  var lgDrop = $('lgDrop'), lgFile = $('lgFile');
  function lgPickFile(file) {
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) { say($('lgMsg'), 'That file is over 15 MB. Pick a smaller one.', false); return; }
    $('lgDropName').textContent = 'Uploading ' + file.name + '…';
    var fd = new FormData();
    fd.append('file', file);
    call('POST', '/api/admin/legal/upload', fd).then(function (r) {
      $('lgFileId').value = r.id;
      $('lgDropName').textContent = file.name + ' · attached';
      if (!$('lgName').value.trim()) $('lgName').value = file.name.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').slice(0, 160);
      $('lgMsg').hidden = true;
      var btn = $('lgSubmit'); btn.disabled = true;
      lgDates(file).then(function () { btn.disabled = false; });
    }).catch(function (err) { $('lgDropName').textContent = 'Drop the file here, or click to choose'; say($('lgMsg'), err.message, false); });
  }
  if (lgDrop && lgFile) {
    lgDrop.addEventListener('click', function () { lgFile.click(); });
    lgFile.addEventListener('change', function () { lgPickFile(this.files[0]); this.value = ''; });
    ['dragover', 'dragenter'].forEach(function (t) { lgDrop.addEventListener(t, function (e) { e.preventDefault(); lgDrop.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (t) { lgDrop.addEventListener(t, function (e) { e.preventDefault(); lgDrop.classList.remove('over'); }); });
    lgDrop.addEventListener('drop', function (e) { lgPickFile(e.dataTransfer.files[0]); });
  }
  $('lgCancel').addEventListener('click', resetLegalForm);
  $('legalForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('lgSubmit');
    var id = $('lgId').value;
    var body = {
      name: $('lgName').value,
      category: $('lgCategory').value,
      reference: $('lgRef').value,
      authority: $('lgAuthority').value,
      issue_date: $('lgIssue').value,
      expiry_date: $('lgExpiry').value,
      owner: $('lgOwner').value,
      link: $('lgLink').value,
      file_id: $('lgFileId').value || null
    };
    busy(btn, true);
    var added = !id;
    (id ? call('PUT', '/api/admin/legal/' + id, body) : call('POST', '/api/admin/legal', body)).then(function (r) {
      legalState.docs = r.documents; loadAttention();
      resetLegalForm();
      renderLegal();
      say($('lgMsg'), added ? 'Document added.' : 'Document saved.', true);
    }).catch(function (err) { say($('lgMsg'), err.message, false); })
      .then(function () { busy(btn, false); });
  });

  // ---------- App (mobile app accounts, orders, activity and health) ----------
  // ---------- Megaticket ----------
  function mtWhen(d) {
    d = new Date(d);
    var today = new Date().toDateString() === d.toDateString();
    return (today ? 'today' : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Africa/Harare' })) +
      ' at ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Harare' });
  }
  function showMegaticket(d) {
    var box = $('mtStatus');
    var parts = [];
    var last = d.last;
    if (last) {
      parts.push('Last checked ' + mtWhen(last.at) + '.');
      if (last.error) parts.push('Megaticket could not be opened.');
      else if (last.added && last.added.length) parts.push(plural(last.added.length, 'new event') + ' added: ' + last.added.map(function (a) { return a.title; }).join(', ') + '.');
      else parts.push('Nothing new.');
    }
    if (d.next) parts.push('Next check ' + mtWhen(d.next) + '.');
    box.textContent = parts.join(' ') || 'Checks every 3 hours, and follows date and venue changes.';
  }
  function loadMegaticket() { get('/api/admin/megaticket').then(showMegaticket).catch(function () { /* optional */ }); }
  $('mtCheck').addEventListener('click', function () {
    var btn = this;
    busy(btn, true);
    $('mtStatus').textContent = 'Looking at Megaticket…';
    call('POST', '/api/admin/megaticket/check').then(function (d) {
      showMegaticket(d);
      var n = d.last && d.last.added ? d.last.added.length : 0;
      toast(d.last && d.last.error ? d.last.error : n ? plural(n, 'new event') + ' added from Megaticket' : 'No new events on Megaticket');
      if (n) loadAll();
    }).catch(function (err) { toast(err.message); loadMegaticket(); })
      .then(function () { busy(btn, false); });
  });

  // ---------- merch shop ----------
  // Practice orders made by staff are kept apart, so no total ever counts them.
  function takeOrders(all) {
    shopState.orders = all.filter(function (o) { return o.pay_method !== 'test'; });
    shopState.practice = all.filter(function (o) { return o.pay_method === 'test'; });
  }
  var shopState = { practice: [], products: [], orders: [], settings: {}, filter: 'todo', open: {} };
  function dollars(c) { var v = c / 100; return '$' + (v % 1 ? v.toFixed(2) : String(v)); }
  var ORDER_WORDS = { pending: 'Waiting for payment', paid: 'Paid · to send', sent: 'Sent', delivered: 'Delivered', failed: 'Payment failed', cancelled: 'Cancelled' };
  function loadShop() {
    return Promise.all([get('/api/admin/shop'), get('/api/admin/shop/orders')]).then(function (r) {
      shopState.products = r[0].products;
      shopState.settings = r[0].settings;
      takeOrders(r[1].orders);
      renderOrders(); renderProducts(); renderPaySettings(); renderShopStats(); renderStoreOverview(); shopBadge();
    }).catch(function (err) { toast(err.message); });
  }
  function renderShopStats() {
    var orders = shopState.orders || [];
    var products = shopState.products || [];
    var revenue = orders.filter(function (o) { return ['paid', 'sent', 'delivered'].indexOf(o.status) >= 0; })
      .reduce(function (s, o) { return s + (o.total_cents || 0); }, 0);
    var toSend = orders.filter(function (o) { return o.status === 'paid'; }).length;
    var pending = orders.filter(function (o) { return o.status === 'pending'; }).length;
    var live = products.filter(function (p) { return p.active && p.in_stock !== false; }).length;
    function box(id, v) { var e = $(id); if (e) e.textContent = v; }
    box('shopRevenue', dollars(revenue));
    box('shopOrders', String(orders.length));
    box('shopOrdersNote', pending ? pending + ' awaiting payment' : 'All time');
    box('shopToSend', String(toSend));
    box('shopItems', String(live));
    box('shopItemsNote', products.length ? products.length + ' item' + (products.length === 1 ? '' : 's') + ' total' : 'None yet');
    box('itemsCount', String(products.length));
  }
  function shopBadge() {
    var n = shopState.orders.filter(function (o) { return o.status === 'paid'; }).length;
    var badge = $('shopBadge') || $('financeBadge');
    if (!badge) return;
    badge.hidden = !n;
    badge.textContent = String(n);
  }
  // The badge on the tab: paid orders waiting to be sent.
  function checkOrders() { get('/api/admin/shop/orders').then(function (r) { takeOrders(r.orders); shopBadge(); updateOverviewTiles(); var fp = document.querySelector('[data-panel="finance"]'); if (fp && !fp.hidden) renderOrders(); var mp = document.querySelector('[data-evm-panel="merch"]'); if (mp && !mp.hidden) renderStoreOverview(); }).catch(function () {}); }
  setInterval(function () { if (!$('appView').hidden) checkOrders(); }, 60000);

  segment('orderSeg', function (v) { shopState.filter = v; renderOrders(); });
  function renderOrders() {
    var f = shopState.filter;
    var list = shopState.practice.concat(shopState.orders).filter(function (o) {
      if (f === 'todo') return o.status === 'paid';
      if (f === 'pending') return o.status === 'pending';
      if (f === 'done') return ['sent', 'delivered', 'cancelled', 'failed'].indexOf(o.status) >= 0;
      return true;
    });
    var box = $('orderList');
    box.textContent = '';
    var practice = shopState.practice.length;
    if (practice) box.appendChild(el('button', { type: 'button', class: 'btn btn-light btn-sm', style: 'margin-bottom:12px', text: 'Delete ' + plural(practice, 'practice order'), onclick: function () {
      if (!RnbUI.sure('Delete ' + plural(practice, 'practice order') + ' and the practice tickets? Real orders stay.')) return;
      call('DELETE', '/api/admin/shop/orders/practice').then(function () { toast('Practice orders deleted'); loadShop(); }).catch(function (err) { toast(err.message); });
    } }));
    if (!list.length) {
      box.appendChild(el('p', { class: 'empty', text: f === 'todo' ? 'No paid orders waiting to be sent.' : 'No orders here yet.' }));
      return;
    }
    list.forEach(function (o) {
      var row = el('div', { class: 'order-row' });
      var head = el('button', { type: 'button', 'aria-expanded': shopState.open[o.id] ? 'true' : 'false' }, [
        !o.seen && o.status === 'paid' ? el('span', { class: 'o-new', title: 'New' }) : null,
        el('span', { class: 'o-main' }, [
          el('b', { text: o.name + ' · ' + o.ref }),
          el('small', { text: fmtDate(o.created_at) + ' ' + fmtTime(o.created_at) + ' · ' + o.items.reduce(function (n, i) { return n + i.qty; }, 0) + (o.kind === 'ticket' ? ' ticket(s)' : ' item(s)') + ' · ' + (o.kind === 'ticket' ? 'Ticket' : o.city || '') })
        ]),
        el('span', { class: 'o-total', text: dollars(o.total_cents) }),
        el('span', { class: 'o-status ' + o.status, text: o.pay_method === 'test' ? 'Practice' : ORDER_WORDS[o.status] || o.status })
      ]);
      head.addEventListener('click', function () { shopState.open[o.id] = !shopState.open[o.id]; renderOrders(); });
      row.appendChild(head);
      if (shopState.open[o.id]) {
        var tel = o.phone.replace(/^0/, '263');
        var actions = [];
        function act(label, status, cls, ask) {
          actions.push(el('button', { class: 'btn btn-sm ' + (cls || 'btn-light'), type: 'button', text: label, onclick: function () {
            if (ask && !RnbUI.sure(ask)) return;
            call('PUT', '/api/admin/shop/orders/' + o.id, { status: status }).then(function () { toast('Order ' + o.ref + ': ' + (ORDER_WORDS[status] || status)); loadShop(); })
              .catch(function (err) { toast(err.message); });
          } }));
        }
        if (o.status === 'pending' || o.status === 'failed') act('Mark as paid', 'paid', 'btn-green', 'Mark ' + o.ref + ' as paid? Only do this once the money is in your account.');
        if (o.status === 'paid') act('Mark as sent', 'sent', 'btn-dark');
        if (o.status === 'sent') act('Mark as delivered', 'delivered', 'btn-dark');
        if (o.status !== 'cancelled' && o.status !== 'delivered') act('Cancel order', 'cancelled', 'btn-ghost', 'Cancel order ' + o.ref + '? If it was paid, refund the customer yourself.');
        row.appendChild(el('div', { class: 'o-detail' }, [
          el('div', { class: 'o-items' }, o.items.map(function (i) {
            return el('div', { text: i.qty + ' × ' + i.name + (i.size ? ' (size ' + i.size + ')' : '') + ' - ' + (i.price_cents > 0 ? dollars(i.price_cents * i.qty) : 'POA') });
          }).concat([el('b', { text: o.pay_method === 'reserve' && !(o.total_cents > 0) ? 'Reservation - price to confirm' : 'Total ' + dollars(o.total_cents) })])),
          o.kind === 'ticket'
            ? el('div', null, [el('b', { text: 'Ticket order: ' }), 'the buyer shows their QR/barcode at the door. Mark paid once the money is in (cash orders stay "waiting" until then).'])
            : el('div', null, [el('b', { text: 'Deliver to: ' }), o.address + ', ' + o.city]),
          el('div', null, [el('b', { text: 'Phone: ' }), el('a', { href: 'tel:' + o.phone, text: o.phone, style: 'text-decoration:underline' }), ' · ',
            el('a', { href: 'https://wa.me/' + tel, target: '_blank', rel: 'noopener', text: 'WhatsApp', style: 'text-decoration:underline' })]),
          o.email ? el('div', null, [el('b', { text: 'Email: ' }), o.email]) : null,
          o.note ? el('div', null, [el('b', { text: 'Note: ' }), o.note]) : null,
          el('div', { class: 'muted' }, [(o.kind === 'ticket' ? 'Ticket · ' : '') + (o.pay_method === 'reserve' ? 'Reservation' : o.pay_method === 'manual' ? 'Own instructions' : (o.pay_method || '')) + (o.pay_phone ? ' from ' + o.pay_phone : '') + (o.paynow_ref ? ' · Paynow ref ' + o.paynow_ref : '') + (o.error ? ' · ' + o.error : '')]),
          el('div', { class: 'btn-row', style: 'margin-top:4px' }, actions)
        ]));
      }
      box.appendChild(row);
    });
    if (shopState.orders.some(function (o) { return !o.seen; })) call('POST', '/api/admin/shop/orders/seen').catch(function () {});
  }

  // items
  function resetProductForm() {
    $('productForm').reset();
    $('pfId').value = '';
    pfEditPhoto = '';
    pfSavedPhotos = [];
    setPfPhotoUrls([]);
    updatePfPreview();
    renderPfPhotos();
    $('pfActive').checked = true;
    $('pfStock').checked = true;
    $('pfCategory').value = '';
    $('productFormTitle').textContent = 'Add an item';
    $('pfSubmit').textContent = 'Add item';
    $('pfCancel').hidden = true;
    $('pfFilesName').textContent = 'Choose photos';
    $('pfMsg').hidden = true;
  }
  $('pfCancel').addEventListener('click', resetProductForm);
  $('pfFiles').addEventListener('change', function () { $('pfFilesName').textContent = this.files.length ? plural(this.files.length, 'photo') + ' chosen' : 'Choose photos'; });
  function editProduct(p) {
    resetProductForm();
    $('pfId').value = p.id;
    $('pfName').value = p.name;
    $('pfPrice').value = p.price_cents > 0 ? (p.price_cents / 100).toFixed(2).replace(/\.00$/, '') : '';
    $('pfSizes').value = p.sizes.join(', ');
    $('pfDesc').value = p.description;
    $('pfActive').checked = p.active;
    $('pfStock').checked = p.in_stock !== false;
    $('pfCategory').value = p.category || '';
    pfEditPhoto = p.photo_ids.length ? media(p.photo_ids[0], true) : '';
    pfSavedPhotos = p.photo_ids.slice();
    updatePfPreview();
    renderPfPhotos();
    $('productFormTitle').textContent = 'Edit item';
    $('pfSubmit').textContent = 'Save item';
    $('pfCancel').hidden = false;
    $('productForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $('productForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var id = $('pfId').value, btn = $('pfSubmit');
    var body = { name: $('pfName').value, price: $('pfPrice').value, sizes: $('pfSizes').value, description: $('pfDesc').value, active: $('pfActive').checked, category: $('pfCategory').value, in_stock: $('pfStock').checked };
    var files = $('pfFiles').files;
    busy(btn, true);
    (id ? call('PUT', '/api/admin/shop/products/' + id, body).then(function () { return id; })
      : call('POST', '/api/admin/shop/products', body).then(function (r) { return r.id; }))
      .then(function (pid) {
        if (!files.length) return;
        btn.textContent = 'Uploading photos…';
        var fd = new FormData();
        Array.prototype.forEach.call(files, function (f) { fd.append('photos', f); });
        return call('POST', '/api/admin/shop/products/' + pid + '/photos', fd);
      })
      .then(function () { busy(btn, false); toast(id ? 'Item saved' : 'Item added to the shop'); resetProductForm(); loadShop(); })
      .catch(function (err) { busy(btn, false); say($('pfMsg'), err.message, false); loadShop(); });
  });
  var itemQuery = '';
  function renderProducts() {
    var box = $('productList');
    box.textContent = '';
    var count = $('itemsCount');
    var q = itemQuery.trim().toLowerCase();
    var list = shopState.products.filter(function (p) {
      if (!q) return true;
      return (p.name + ' ' + (p.category || '') + ' ' + (p.description || '')).toLowerCase().indexOf(q) >= 0;
    });
    if (count) count.textContent = String(shopState.products.length) + (q ? ' · ' + list.length + ' shown' : '');
    if (!list.length) {
      box.appendChild(el('p', { class: 'empty', text: shopState.products.length ? 'No items match that search.' : 'No items yet. Add your caps, tees and cups on the left.' }));
      return;
    }
    list.forEach(function (p) {
      var soldOut = p.in_stock === false, hidden = !p.active;
      var stockLine = (soldOut ? 'Sold out' : (hidden ? 'Hidden' : 'In stock')) +
        (p.sold_qty ? ' · ' + plural(p.sold_qty, 'sold') : '') +
        (p.sold_cents ? ' · ' + dollars(Number(p.sold_cents)) : '');
      var card = el('div', { class: 'pitem' + (hidden ? ' off' : '') }, [
        el('div', { class: 'pitem-img' + (p.photo_ids.length ? '' : ' empty'), style: p.photo_ids.length ? "background-image:url('" + media(p.photo_ids[0], true) + "')" : '' }, [
          p.photo_ids.length ? null : el('span', { text: p.name })
        ].filter(Boolean)),
        el('div', { class: 'pitem-tags' }, [
          soldOut ? el('span', { class: 'pitem-tag sold', text: 'Sold out' }) : null,
          hidden ? el('span', { class: 'pitem-tag off', text: 'Hidden' }) : null
        ]),
        el('div', { class: 'pitem-body' }, [
          el('h4', { text: p.name }),
          el('div', { class: 'pitem-meta' }, [
            el('span', { text: MC_CATS[p.category] || 'No category' }),
            el('span', { text: p.sizes.length ? p.sizes.join(', ') : 'One size' })
          ]),
          el('span', { class: 'pitem-price', text: p.price_cents > 0 ? dollars(p.price_cents) : 'Price soon' }),
          el('p', { class: 'pitem-stockline', text: stockLine }),
          el('div', { class: 'btn-row', style: 'margin-top:8px;flex-wrap:wrap' }, [
            el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Edit', onclick: function () { editProduct(p); } }),
            el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Delete', onclick: function () {
              if (!RnbUI.sure('Delete ' + p.name + ' from the shop? Past orders keep their details.')) return;
              call('DELETE', '/api/admin/shop/products/' + p.id).then(function () { toast('Item deleted'); loadShop(); }).catch(function (err) { toast(err.message); });
            } })
          ])
        ])
      ]);
      box.appendChild(card);
    });
  }
  var itemSearch = $('itemSearch');
  if (itemSearch) itemSearch.addEventListener('input', function () { itemQuery = this.value; renderProducts(); });

  // ---------- store overview (the v4 "Store overview" layout) ----------
  // Sales summary, order pipeline, recent orders and activity, all worked
  // out from the same shop orders/products the rest of this tab uses.
  var SO_PAID = ['paid', 'sent', 'delivered'];
  function renderStoreOverview() {
    var orders = (shopState.orders || []).filter(function (o) { return o.kind !== 'ticket'; });
    var paid = orders.filter(function (o) { return SO_PAID.indexOf(o.status) >= 0; });
    var revenue = paid.reduce(function (s, o) { return s + (o.total_cents || 0); }, 0);
    var set = function (id, v) { var e = $(id); if (e) e.textContent = v; };
    set('soRevenue', dollars(revenue));
    set('soOrders', String(paid.length));
    set('soItemsSold', String((shopState.products || []).reduce(function (n, p) { return n + (p.sold_qty || 0); }, 0)));

    // Monthly merch sales as a line (Chart.js, same drawer as Finance).
    var byMonth = {};
    paid.forEach(function (o) {
      var m = String(o.created_at || '').slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(m)) return;
      var k = byMonth[m] = byMonth[m] || { month: m, kind: 'merch', cents: 0, orders: 0 };
      k.cents += o.total_cents || 0; k.orders += 1;
    });
    var sparkRows = Object.keys(byMonth).sort().map(function (m) { return byMonth[m]; });
    var sparkSeries = finMonthSeries(sparkRows);
    mkChart('soSpark', {
      type: 'line',
      data: { labels: sparkSeries.labels, datasets: finDatasets(sparkSeries).map(function (ds) { ds.pointRadius = 2; ds.pointHoverRadius = 4; return ds; }) },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: function (c) { return c.dataset.label + ': ' + dollars(c.parsed.y); } } } },
        scales: {
          x: { display: false },
          y: { display: false, beginAtZero: true }
        }
      }
    }, sparkSeries.months.length > 0, 'No sales yet.');

    // Pipeline tiles: what still needs doing, in order.
    var pipe = $('soPipe');
    if (pipe) {
      pipe.textContent = '';
      var PIPE_IC = {
        paid: '<svg viewBox="0 0 24 24"><path d="M12 3l8 4v10l-8 4-8-4V7z"/><path d="M4 7l8 4 8-4M12 11v10"/></svg>',
        sent: '<svg viewBox="0 0 24 24"><path d="M3 7h11v9H3zM14 10h4l3.5 3.5V17H14z"/><circle cx="7" cy="18.5" r="1.6"/><circle cx="17.5" cy="18.5" r="1.6"/></svg>',
        delivered: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.6-5"/></svg>'
      };
      [['To send', 'paid', true], ['On the way', 'sent', false], ['Delivered', 'delivered', false]].forEach(function (t) {
        var ic = el('span', { class: 'so-pipe-ic' });
        ic.innerHTML = PIPE_IC[t[1]];
        pipe.appendChild(el('div', { class: 'so-pipe-tile' + (t[2] ? ' hot' : '') }, [
          el('span', { class: 'so-pipe-l' }, [ic, t[0]]),
          el('b', { class: 'so-pipe-n', text: String(orders.filter(function (o) { return o.status === t[1]; }).length) })
        ]));
      });
    }

    // Recent orders table (merch only, tickets live on the Tickets tab).
    var tb = $('soOrdersBody');
    if (tb) {
      tb.textContent = '';
      var recent = orders.slice(0, 8);
      if (!recent.length) tb.appendChild(el('tr', null, [el('td', { colspan: '4', class: 'muted', text: 'No orders yet.' })]));
      recent.forEach(function (o) {
        tb.appendChild(el('tr', null, [
          el('td', null, [el('b', { text: o.ref }), el('br'), el('small', { class: 'muted', text: fmtDate(o.created_at) + ' ' + fmtTime(o.created_at) })]),
          el('td', { text: o.name }),
          el('td', { text: dollars(o.total_cents || 0) }),
          el('td', null, [el('span', { class: 'o-status ' + o.status, text: ORDER_WORDS[o.status] || o.status })])
        ]));
      });
    }

    // Recent activity feed: the latest orders, newest first.
    var act = $('soActivity');
    if (act) {
      act.textContent = '';
      var feed = orders.slice(0, 6);
      if (!feed.length) act.appendChild(el('p', { class: 'empty', text: 'Nothing yet. Orders show up here as they come in.' }));
      feed.forEach(function (o) {
        var who = String(o.name || 'Customer').trim().split(/\s+/);
        act.appendChild(el('div', { class: 'fd-act' }, [
          el('span', { class: 'fd-av', text: (who[0] || 'C').charAt(0).toUpperCase() }),
          el('span', null, [
            el('b', { text: o.name || 'Customer' }),
            el('small', { text: o.ref + ' · ' + dollars(o.total_cents || 0) + ' · ' + (ORDER_WORDS[o.status] || o.status) + ' · ' + fmtDate(o.created_at) + ' ' + fmtTime(o.created_at) })
          ])
        ]));
      });
    }
  }

  // payments
  var PAY_LABELS = { ecocash: 'EcoCash', onemoney: 'OneMoney', innbucks: 'InnBucks', omari: "O'mari", zimswitch: 'ZimSwitch', card: 'Visa / Mastercard', cash: 'Cash' };
  function renderPaySettings() {
    var st = shopState.settings;
    $('payOpen').checked = st.open;
    $('ppId').value = st.pesepay_id || '';
    $('ppKey').value = '';
    $('ppKey').placeholder = st.pesepay_key_set ? 'Saved. Paste a new key to change it' : 'Paste the key';
    $('payId').value = st.paynow_id || '';
    $('payKey').value = '';
    $('payKey').placeholder = st.paynow_key_set ? 'Saved. Paste a new key to change it' : 'Paste the key';
    $('payEmail').value = st.paynow_email || '';
    $('payManual').value = st.manual || '';
    $$('[name=payMethod]').forEach(function (c) { c.checked = st.methods.indexOf(c.value) >= 0; });
    $('payClear').hidden = !st.online;
    $('payState').textContent = st.online
      ? 'Online payments are on through ' + (st.gateway === 'pesepay' ? 'Pesepay' : 'Paynow') + '. Customers pay with ' + st.methods.map(function (m) { return PAY_LABELS[m] || m; }).join(' or ') + ' and orders turn "Paid" by themselves.'
      : 'Card payments are off, so nobody can check out yet. Add the keys below and Checkout switches on by itself.';
  }
  $('payForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('paySave');
    var body = { open: $('payOpen').checked, paynow_id: $('payId').value.trim(), paynow_email: $('payEmail').value.trim(), manual: $('payManual').value,
      methods: $$('[name=payMethod]').filter(function (c) { return c.checked; }).map(function (c) { return c.value; }) };
    body.pesepay_id = $('ppId').value.trim();
    if ($('ppKey').value.trim()) body.pesepay_key = $('ppKey').value.trim();
    if ($('payKey').value.trim()) body.paynow_key = $('payKey').value.trim();
    busy(btn, true);
    call('PUT', '/api/admin/shop/settings', body).then(function () { say($('payMsg'), 'Saved.', true); return loadShop(); })
      .catch(function (err) { say($('payMsg'), err.message, false); }).then(function () { busy(btn, false); });
  });
  $('payClear').addEventListener('click', function () {
    if (!RnbUI.sure('Remove the payment details? Online payments stop until you add them again.')) return;
    call('PUT', '/api/admin/shop/settings', { clear_paynow: true }).then(loadShop).catch(function (err) { toast(err.message); });
  });

  // ---------- finance ----------
  // Sales, inventory and payments, worked out on the server from the real
  // orders and products tables (GET /api/admin/finance).
  function loadFinance() {
    return get('/api/admin/finance').then(function (d) {
      try {
        renderFinance(d);
      } catch (err) {
        console.error('renderFinance failed', err);
        finEmptyCharts();
        toast('Some finance figures could not be drawn.');
      }
    }).catch(function (err) {
      finEmptyCharts();
      toast(err.message);
    });
  }
  // Guarantee the two chart boxes always show their placeholder instead of a
  // blank mount, used when the data call or the renderer fails partway.
  function finEmptyCharts() {
    var cfg = function () { return { type: 'bar', data: { labels: [], datasets: [] }, options: { responsive: true, maintainAspectRatio: false } }; };
    mkChart('finCash', cfg(), false, 'No sales yet. Paid orders show here month by month.');
    mkChart('finRevChart', cfg(), false, 'Not enough months yet. The line draws itself as sales come in.');
  }
  function finBox(id, value) { var e = $(id); if (e) e.textContent = value; }
  var FN_KIND = { ticket: 'Tickets', merch: 'Merch' };
  // Where an order came from: the RNB app or the website. Older orders (before
  // the platform was recorded) simply show no tag.
  var FN_PLATFORM = { app: 'App', web: 'Website' };
  function finPlatform(ch) { return FN_PLATFORM[ch] || ''; }
  var FN_COLORS = { ticket: '#2f7fd6', merch: '#0e9f6e' };
  function finKindName(k) { return FN_KIND[k] || (k ? String(k).charAt(0).toUpperCase() + String(k).slice(1) : 'Other'); }
  function finKindColor(k) { return FN_COLORS[k] || '#8a8a8a'; }
  var MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function finMonthLabel(m) { var p = String(m).split('-'); return MONTH_SHORT[Number(p[1]) - 1] || m; }
  function finMoneyShort(c) { var d = Number(c) / 100; return d >= 1000 ? '$' + Math.round(d / 1000) + 'k' : '$' + Math.round(d); }

  // Monthly sales series shared by the finance charts. rows are
  // {month:'YYYY-MM', kind, cents, orders}.
  function finMonthSeries(rows) {
    var by = {};
    (rows || []).forEach(function (m) {
      var k = (by[m.month] = by[m.month] || { ticket: 0, merch: 0, other: 0, orders: 0 });
      var kind = m.kind === 'ticket' ? 'ticket' : (m.kind === 'merch' ? 'merch' : 'other');
      k[kind] += Number(m.cents) || 0;
      k.orders += m.orders || 0;
    });
    var months = Object.keys(by).sort();
    var kinds = [['ticket', '#2f7fd6'], ['merch', '#0e9f6e'], ['other', '#9a8f80']].filter(function (p) {
      return months.some(function (m) { return by[m][p[0]] > 0; });
    });
    return {
      labels: months.map(finMonthLabel),
      kinds: kinds,
      values: kinds.map(function (p) { return months.map(function (m) { return by[m][p[0]]; }); }),
      months: months
    };
  }
  function finMoneyTicks(v) { return finMoneyShort(v); }
  function finChartScales() {
    return {
      x: { grid: { display: false }, ticks: { font: { size: 10 } } },
      y: { beginAtZero: true, ticks: { callback: finMoneyTicks, font: { size: 10 } } }
    };
  }
  function finDatasets(s) {
    return s.kinds.map(function (p, i) {
      return {
        label: finKindName(p[0]), data: s.values[i], borderColor: p[1],
        backgroundColor: p[1], fill: false, tension: 0.35, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2.5
      };
    });
  }

  function renderFinance(d) {
    var t = d.totals || {};
    finBox('finBankBal', dollars(Number(t.paid_cents) || 0));
    finBox('finBankOrders', String(t.orders || 0));
    finBox('finBankPaid', String(t.paid_orders || 0));

    finBox('finPaid', dollars(Number(t.paid_cents) || 0));
    finBox('finPaidNote', plural(t.paid_orders || 0, 'paid order') + ' all time');
    finBox('finPending', dollars(Number(t.pending_cents) || 0));
    finBox('finPendingNote', plural(t.pending_orders || 0, 'order') + ' waiting');
    finBox('finOrders', String(t.orders || 0));
    finBox('finOrdersNote', (t.failed_orders || 0) + ' failed · ' + (t.cancelled_orders || 0) + ' cancelled');
    var orderTotal = (t.orders || 0) || 1;
    finBox('finTagIn', Math.round((t.paid_orders || 0) / orderTotal * 100) + '% paid');
    finBox('finTagWait', String(t.pending_orders || 0) + ' waiting');
    finBox('finTagOrders', plural(t.orders || 0, 'order'));

    // This month as a share of all-time sales.
    var monthC = Number(t.month_cents) || 0, allC = Number(t.paid_cents) || 0;
    finBox('finMonth', dollars(monthC));
    finBox('finMonthNote', plural(t.month_orders || 0, 'order') + ' this month');
    finBox('finMonthPct', allC ? Math.round(monthC / allC * 100) + '%' : '0%');
    var mbar = $('finMonthBar');
    if (mbar) mbar.style.width = allC ? Math.min(100, Math.round(monthC / allC * 100)) + '%' : '0%';

    // Best sellers as plan-style progress rows.
    var top = d.top || [];
    var topBox = $('finTop');
    topBox.textContent = '';
    finBox('finTopCount', plural(top.length, 'item'));
    if (!top.length) topBox.appendChild(el('p', { class: 'empty', text: 'No paid orders yet.' }));
    var topMax = top.reduce(function (n, x) { return Math.max(n, x.qty || 0); }, 0) || 1;
    top.forEach(function (x) {
      topBox.appendChild(el('div', { class: 'fd-plan' }, [
        el('div', { class: 'fd-sp' }, [
          el('span', { text: x.name || 'Item' }),
          el('b', { class: 'fd-m', text: dollars(Number(x.cents) || 0) })
        ]),
        el('div', { class: 'fd-pb' }, [el('i', { style: 'width:' + Math.round((x.qty || 0) / topMax * 100) + '%;background:#0e9f6e' })]),
        el('small', { class: 'fd-m', text: plural(x.qty || 0, 'sold') })
      ]));
    });

    // Sales by month, tickets vs merch, as grouped bars (Chart.js).
    var series = finMonthSeries(d.months || []);
    finBox('finChartNote', series.months.length ? plural(series.months.length, 'month') : 'Last 12 months');
    var cashHas = series.kinds.length > 0;
    mkChart('finCash', {
      type: 'bar',
      data: {
        labels: series.labels,
        datasets: series.kinds.map(function (p, i) {
          return { label: finKindName(p[0]), data: series.values[i], backgroundColor: p[1], stack: false, borderRadius: 4, maxBarThickness: 22 };
        })
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: function (c) { return c.dataset.label + ': ' + dollars(c.parsed.y); } } } },
        scales: finChartScales()
      }
    }, cashHas, 'No sales yet. Paid orders show here month by month.');

    // Recent orders table.
    var recent = d.recent || [];
    var rb = $('finRecent');
    rb.textContent = '';
    if (!recent.length) rb.appendChild(el('tr', null, [el('td', { colspan: '4', class: 'muted', text: 'No orders yet.' })]));
    recent.slice(0, 8).forEach(function (o) {
      rb.appendChild(el('tr', null, [
        el('td', null, [el('b', { text: o.ref }), o.name ? el('br') : null, o.name ? el('small', { class: 'muted', text: o.name }) : null].filter(Boolean)),
        el('td', { text: finKindName(o.kind) + (finPlatform(o.channel) ? ' · ' + finPlatform(o.channel) : '') + ' · ' + fmtDate(o.created_at) }),
        el('td', { text: dollars(o.total_cents || 0) }),
        el('td', null, [el('span', { class: 'fin-line-status ' + o.status, text: ORDER_WORDS[o.status] || o.status })])
      ]));
    });

    // Revenue: line graph per month (tickets vs merch) + share legend.
    var revHas = series.kinds.length > 0;
    mkChart('finRevChart', {
      type: 'line',
      data: { labels: series.labels, datasets: finDatasets(series) },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: function (c) { return c.dataset.label + ': ' + dollars(c.parsed.y); } } } },
        scales: finChartScales()
      }
    }, revHas, 'Not enough months yet. The line draws itself as sales come in.');
    var split = (d.by_kind || []).filter(function (r) { return Number(r.cents) > 0; });
    var sumC = split.reduce(function (n, r) { return n + (Number(r.cents) || 0); }, 0);
    finBox('finShareNote', 'Share of paid sales');
    var sl = $('finShareList');
    sl.textContent = '';
    if (d.tickets) sl.appendChild(el('p', { class: 'hint', text: 'Tickets: ' + d.tickets.sold + ' sold of ' + d.tickets.issued + ' printed, ' + d.tickets.used + ' checked in.' }));
    if (!split.length) sl.appendChild(el('p', { class: 'empty', text: 'No paid sales yet.' }));
    split.forEach(function (r) {
      var cents = Number(r.cents) || 0;
      sl.appendChild(el('div', { class: 'fd-ln' }, [
        el('i', { style: 'background:' + finKindColor(r.kind) }),
        el('span', { text: finKindName(r.kind) + ' · ' + r.orders + ' order' + (r.orders === 1 ? '' : 's') }),
        el('b', { class: 'fd-m', text: Math.round(cents / sumC * 100) + '%' }),
        el('b', { text: dollars(cents) })
      ]));
    });

    // Recent payments feed.
    var pays = (d.payments || []).slice(0, 6);
    finBox('finPayNote', plural((d.payments || []).length, 'payment'));
    var pl = $('finPayList');
    pl.textContent = '';
    if (!pays.length) pl.appendChild(el('p', { class: 'empty', text: 'No payments yet.' }));
    var methodName = function (m) { return (d.methods && d.methods[m]) || m || 'Other'; };
    pays.forEach(function (o) {
      var who = (o.name || 'Customer').trim().split(/\s+/);
      pl.appendChild(el('div', { class: 'fd-act' }, [
        el('span', { class: 'fd-av', text: (who[0] || 'C').charAt(0).toUpperCase() }),
        el('span', null, [
          el('b', { text: o.name || 'Customer' }),
          el('small', { text: o.ref + ' · ' + dollars(Number(o.total_cents) || 0) + ' · ' + methodName(o.pay_method) + ' · ' + fmtDate(o.paid_at || o.created_at) })
        ])
      ]));
    });

    finDrawPaynow(d);
  }
  // The Paynow merchant card and the recent payments table.
  function finDrawPaynow(d) {
    var pm = d.paynow || {};
    var pb = $('finPaynowBox');
    pb.textContent = '';
    pb.appendChild(el('div', { class: 'fn-paynow-grid' }, [
      el('div', null, [el('small', { text: 'Status' }), el('b', { text: pm.online ? 'Online: ' + (pm.methods || []).join(' + ') : 'Offline' })]),
      el('div', null, [el('small', { text: 'Company' }), el('b', { text: pm.company || 'Not connected yet' })]),
      el('div', null, [el('small', { text: 'Manual payments' }), el('b', { text: pm.manual ? 'Instructions set' : 'Not set' })])
    ]));
    var tb = $('finPayBody');
    tb.textContent = '';
    var pays = d.payments || [];
    if (!pays.length) tb.appendChild(el('tr', null, [el('td', { colspan: '6', class: 'muted', text: 'No paid orders yet.' })]));
    var methodName = function (m) { return (d.methods && d.methods[m]) || m || 'Other'; };
    pays.forEach(function (o) {
      tb.appendChild(el('tr', null, [
        el('td', null, [el('b', { text: o.ref }), o.paynow_ref ? el('br') : null, o.paynow_ref ? el('small', { class: 'muted', text: o.paynow_ref }) : null]),
        el('td', { text: (o.kind === 'ticket' ? 'Ticket' : 'Merch') + (finPlatform(o.channel) ? ' · ' + finPlatform(o.channel) : '') }),
        el('td', { text: o.name }),
        el('td', { text: methodName(o.pay_method) }),
        el('td', { text: dollars(Number(o.total_cents) || 0) }),
        el('td', { text: fmtDate(o.paid_at || o.created_at) + ' ' + fmtTime(o.paid_at || o.created_at) })
      ]));
    });
  }
  $('financeRefresh').addEventListener('click', function () { loadFinance().then(function () { toast('Finance up to date'); }); });
  var finQuick = $('finQuickRefresh');
  if (finQuick) finQuick.addEventListener('click', function () { loadFinance().then(function () { toast('Finance up to date'); }); });

  // ---------- database: real QR codes ----------
  // The QR codes are made with qrcode-generator (MIT, see js/qrcode.js).
  var dbState = { tab: 'codes', loaded: false, open: null, visible: false, data: { tickets: [], codes: [], code_events: [] } };
  function loadDatabase() {
    return get('/api/admin/database').then(function (d) {
      dbState.loaded = true; dbState.data = d; renderDatabase();
    }).catch(function (err) { toast(err.message); });
  }
  function qrCell(text) {
    var svg = makeQr(text, 3, 4);
    var box = el('div', { class: 'db-qrcell' });
    if (svg) box.innerHTML = svg; else box.textContent = 'No data';
    return box;
  }
  // Preview: tapping Preview opens a detail row under the code (same idea as
  // the ticket list) with a big QR, the link and print/download buttons.
  function dbHtml(svg) {
    if (!svg) return null;
    var s = el('span');
    s.innerHTML = svg;
    return s;
  }
  function dbPrint(r) {
    var qrSvg = makeQr(r.url || r.code, 6, 8);
    var w = window.open('', '_blank');
    if (!w) { toast('Allow pop-ups to print.'); return; }
    w.document.write('<!doctype html><title>' + String(r.title || 'Code').replace(/[<>&]/g, '') + '</title>' +
      '<body style="font-family:sans-serif;text-align:center;padding:40px">' +
      '<h2>' + String(r.title || '').replace(/[<>&]/g, '') + '</h2>' +
      (r.sub ? '<p>' + String(r.sub).replace(/[<>&]/g, '') + '</p>' : '') +
      (qrSvg || '') +
      '<p style="font-size:18px;letter-spacing:.1em">' + String(r.code || '').replace(/[<>&]/g, '') + '</p>' +
      (r.url ? '<p style="word-break:break-all;font-size:12px;color:#555">' + String(r.url).replace(/[<>&]/g, '') + '</p>' : '') +
      '</body>');
    w.document.close();
    w.focus();
    setTimeout(function () { w.print(); }, 300);
  }
  function dbDetail(r, colCount) {
    var qrSvg = makeQr(r.url || r.code, 6, 8);
    return el('tr', { class: 'db-detail-row' }, [
      el('td', { colspan: String(colCount) }, [
        el('div', { class: 'db-detail' }, [
          el('div', { class: 'db-detail-qr' }, [dbHtml(qrSvg) || el('span', { text: 'QR unavailable' })]),
          r.code ? el('code', { class: 'tk-code-text', text: r.code }) : null,
          r.url ? el('p', { class: 'db-detail-url', text: r.url }) : null,
          el('div', { class: 'btn-row', style: 'justify-content:center;margin-top:4px' }, [
            qrSvg ? el('button', { class: 'btn btn-dark btn-sm', type: 'button', text: 'Download QR', onclick: function () { downloadSvg(qrSvg, 'qr-' + r.code); } }) : null,
            el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Print', onclick: function () { dbPrint(r); } }),
            r.url ? el('a', { class: 'btn btn-light btn-sm', href: r.url, target: '_blank', rel: 'noopener', text: 'Open link' }) : null
          ])
        ])
      ])
    ]);
  }
  // The Preview button: toggles the detail row for this code.
  function dbPreviewBtn(key, r, colCount) {
    return el('button', { class: 'btn btn-light btn-sm', type: 'button', text: dbState.open === key ? 'Close' : 'Preview', 'aria-expanded': dbState.open === key ? 'true' : 'false', onclick: function () {
      dbState.open = dbState.open === key ? null : key;
      renderDatabase();
    } });
  }
  function dbRow(cells) {
    var tr = el('tr');
    cells.forEach(function (c) { tr.appendChild(c.nodeType ? c : el('td', { text: c })); });
    return tr;
  }
  function renderDatabase() {
    var d = dbState.data || {};
    var tab = dbState.tab;
    var head = $('dbHead'), body = $('dbBody');
    head.textContent = ''; body.textContent = '';
    var note = $('dbNote'), empty = $('dbEmpty'), emptyText = $('dbEmptyText');
    var rows = [];
    if (tab === 'codes') {
      head.appendChild(el('tr', null, ['Code', 'QR', 'Event', 'Buyer', 'Status', ''].map(function (h) { return el('th', { text: h }); })));
      var words = d.ticket_words || {};
      (d.codes || []).forEach(function (t) {
        var key = 'code:' + t.code;
        var r = { title: t.code, sub: (t.event_title || '') + ' · ' + (words[t.status] || t.status) + (t.buyer_name ? ' · ' + t.buyer_name : ''), code: t.code, url: ticketCheckUrl(t.code) };
        rows.push(dbRow([
          el('td', null, [el('code', { class: 'tk-code-text', text: t.code })]),
          el('td', null, [qrCell(ticketCheckUrl(t.code))]),
          el('td', { text: (t.event_title || '') + (t.order_ref ? ' · ' + t.order_ref : '') }),
          el('td', { text: t.buyer_name || 'Guest' }),
          el('td', null, [el('span', { class: 'tk-status ' + t.status, text: words[t.status] || t.status })]),
          el('td', null, [dbPreviewBtn(key, r, 6)])
        ]));
        if (dbState.open === key) rows.push(dbDetail(r, 6));
      });
      note.textContent = 'Every on-site ticket code. The QR is what the buyer shows at the door. ' + plural((d.codes || []).length, 'code') + ' so far.';
      emptyText.textContent = 'No ticket codes yet. Set a price and print some above.';
    } else {
      head.appendChild(el('tr', null, ['Event', 'QR', 'Ticket link', 'When', ''].map(function (h) { return el('th', { text: h }); })));
      var list = d.tickets || [];
      list.forEach(function (r) {
        var url = r.ticket_url || (r.megaticket_slug ? 'https://megaticket.co.zw/' + r.megaticket_slug : '');
        if (!url) return;
        var code = 'EVT-' + r.id;
        var key = 'ev:' + code;
        var pv = { title: r.title, sub: url, code: code, url: url };
        rows.push(dbRow([
          el('td', null, [el('b', { text: r.title }), el('br')]),
          el('td', null, [qrCell(url)]),
          el('td', { text: url }),
          el('td', { text: fmtDate(r.starts_at) }),
          el('td', null, [dbPreviewBtn(key, pv, 5)])
        ]));
        if (dbState.open === key) rows.push(dbDetail(pv, 5));
      });
      note.textContent = 'Every event with a ticket link gets a QR code that opens the ticket page. ' + plural(rows.length, 'event') + '.';
      emptyText.textContent = 'No events have a ticket link yet. Add a ticket link to an event, then come back.';
    }
    rows.forEach(function (r) { body.appendChild(r); });
    // Keep the table and the friendly empty note in step with the rows even
    // when this runs before the tab is on screen, so opening "Codes & links"
    // shows the codes at once instead of an empty panel until a tab switch.
    var wrap = body.closest('.ct-table-wrap');
    if (wrap) wrap.hidden = !dbState.visible || rows.length === 0;
    if (empty) empty.hidden = !dbState.visible || rows.length > 0;
  }
  function downloadSvg(svg, name) {
    var url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
    var a = el('a', { href: url, download: String(name).replace(/[^A-Za-z0-9_-]/g, '_') + '.svg' });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }
  // A ticket code's QR opens its public check page so scanning it shows the status.
  function ticketCheckUrl(code) { return location.origin + '/ticket/' + encodeURIComponent(code); }
  function makeQr(text, cellSize, margin) {
    if (typeof qrcode !== 'function') return '';
    try {
      var q = qrcode(0, 'M');
      q.addData(String(text || 'RNB'));
      q.make();
      return q.createSvgTag({ cellSize: cellSize || 4, margin: margin == null ? 8 : margin, scalable: true, alt: 'QR code' });
    } catch (err) { return ''; }
  }
  var tkRefreshBtn = $('tkRefresh');
  if (tkRefreshBtn) tkRefreshBtn.addEventListener('click', function () {
    busy(tkRefreshBtn, true, 'Refreshing…');
    Promise.all([loadTickets(), loadDatabase()]).then(function () { busy(tkRefreshBtn, false); toast('Ticket codes refreshed'); })
      .catch(function (err) { busy(tkRefreshBtn, false); toast(err.message); });
  });
  // Drop in one Held test ticket to scan at the door. Mark it Sold from the
  // Held tab and the QR becomes a live, valid ticket.
  var tkTestBtn = $('tkTest');
  if (tkTestBtn) tkTestBtn.addEventListener('click', function () {
    busy(tkTestBtn, true, 'Adding…');
    call('POST', '/api/admin/tickets/test', {}).then(function (r) {
      busy(tkTestBtn, false);
      toast(r.created ? 'Test ticket ' + r.ticket.code + ' added (Held)' : 'Test ticket ' + r.ticket.code + ' is already in the list');
      return Promise.all([loadTickets(), loadDatabase()]);
    }).catch(function (err) { busy(tkTestBtn, false); toast(err.message); });
  });
  // ---------- tickets (sold on this site) ----------
  var tkState = { data: null, filter: '', open: {} };
  var TK_WORDS = { available: 'Available', reserved: 'Held', sold: 'Sold', used: 'Checked in', void: 'Void' };
  function loadTickets() {
    return get('/api/admin/tickets').then(function (d) {
      tkState.data = d;
      renderTicketStats(); renderTicketEvents(); renderTicketView();
    }).catch(function (err) { toast(err.message); });
  }
  function renderTicketStats() {
    var d = tkState.data; if (!d) return;
    var sum = function (k) { return d.events.reduce(function (n, e) { return n + (e[k] || 0); }, 0); };
    var set = function (id, v) { var e = $(id); if (e) e.textContent = v; };
    var issued = sum('available') + sum('sold') + sum('used') + sum('void');
    set('tkIssued', String(issued));
    set('tkIssuedNote', plural(d.events.length, 'event'));
    set('tkSold', String(sum('sold') + sum('reserved')));
    set('tkSoldNote', sum('reserved') + ' held unpaid');
    set('tkUsed', String(sum('used')));
    set('tkUsedNote', sum('void') + ' void');
    set('tkRevenue', dollars(d.revenue_cents || 0));
  }
  // Ticket and vendor packages for each upcoming event: name, price, how many
  // people it lets in, what it includes and how many to sell. A QR code is made
  // by itself for every order, so nothing has to be printed first.
  var tkDraft = {}; // event id -> packages being edited
  function tkBlank(who, name, price, qty) { return { name: name || '', note: '', price: price || '', qty: qty || 1, stock: '', active: true, audience: who, phase: 0, left: 0, sold: 0 }; }
  function renderTicketEvents() {
    var d = tkState.data, box = $('tkEvents');
    box.textContent = '';
    var list = d.events.filter(function (e) { return e.upcoming; });
    if (!list.length) { box.appendChild(el('p', { class: 'empty', text: 'No upcoming events. Add one under Events first.' })); return; }
    list.forEach(function (ev) {
      if (!tkDraft[ev.id]) {
        tkDraft[ev.id] = (ev.tiers || []).map(function (t) {
          return { id: t.id, name: t.name, note: t.note || '', price: (t.price_cents / 100).toFixed(2).replace(/\.00$/, ''), qty: t.qty, stock: t.stock == null ? '' : String(t.stock),
            active: t.active !== false, audience: t.audience || 'guest', phase: t.phase || 0, sold: t.sold };
        });
        if (!tkDraft[ev.id].length) tkDraft[ev.id] = [tkBlank('guest', 'General', '', 1), tkBlank('guest', 'Lovers Package', '', 2), tkBlank('guest', 'VIP', '', 1)];
      }
      box.appendChild(tkPackages(ev));
    });
  }
  // Which package is open for editing, and which tab is showing, per event.
  var tkOpen = {}, tkSide = {};
  var PKE_IC = { pin: '<path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.800 12 21 12 21z"/><circle cx="12" cy="9.500" r="2.500"/>', cal: '<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M8 3v4M16 3v4"/>', clock: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7.500V12l3 2"/>' };
  function pkeIcon(n) { var s = el('span', { class: 'pke-ic', 'aria-hidden': 'true' }); s.innerHTML = '<svg viewBox="0 0 24 24">' + PKE_IC[n] + '</svg>'; return s; }
  // One event, laid out like the page guests see under Get tickets: photo, facts, packages, one green button.
  function tkPackages(ev) {
    var draft = tkDraft[ev.id], card = el('div', { class: 'pke' });
    var iso = function (d) { return new Date(new Date(d).getTime() + 72e5).toISOString().slice(0, 10); };
    var from = el('input', { type: 'date', value: ev.from || iso(ev.tickets_from), max: iso(ev.starts_at), 'aria-label': 'Tickets on sale from' });
    from.addEventListener('change', function () { ev.from = from.value; draw(); });
    // Phases change by themselves: three equal parts between the first day of sales and the event.
    function phases() {
      var a = Date.parse(from.value + 'T00:00:00+02:00'), z = Date.parse(ev.starts_at), third = (z - a) / 3;
      return { ok: third > 0, now: Math.min(3, Math.max(1, 1 + Math.floor((Date.now() - a) / third))), start: function (k) { return new Date(a + third * (k - 1)); } };
    }
    function short(d) { return fmtDate(d.toISOString()).replace(/ \d{4}$/, ''); }
    function field(label, input, cls) { return el('label', { class: 'pkg-f ' + (cls || '') }, [el('span', { text: label }), input]); }
    function pack(t) {
      function text(key, holder, mode, max) {
        var i = el('input', { type: 'text', value: t[key], placeholder: holder, maxlength: String(max || 80) });
        if (mode) i.setAttribute('inputmode', mode);
        i.addEventListener('input', function () { t[key] = i.value; paint(); });
        return i;
      }
      function pickOne(key, list) {
        var s = el('select', null, list.map(function (p) { return el('option', { value: String(p[0]), text: p[1], selected: p[0] === t[key] }); }));
        s.addEventListener('change', function () { t[key] = Number(s.value); if (key === 'phase') draw(); else paint(); });
        return s;
      }
      var name = el('b'), note = el('small'), price = el('b', { class: 'pke-price' }), box = el('div', { class: 'pke-box' }), open = tkOpen[ev.id] === t;
      function paint() {
        name.textContent = t.name || 'New package';
        note.textContent = [t.note, t.qty > 1 ? 'Lets in ' + t.qty + ' people' : '', t.sold ? t.sold + ' sold' : '', t.active ? '' : 'Not on sale'].filter(Boolean).join(' · ') || 'Tap to add the details';
        price.textContent = t.price ? '$' + t.price : 'No price';
        box.classList.toggle('off', !t.active);
      }
      box.appendChild(el('button', { type: 'button', class: 'pke-row', 'aria-expanded': String(open), onclick: function () { tkOpen[ev.id] = open ? null : t; draw(); } }, [el('span', null, [name, note]), price]));
      if (open) {
        var on = el('input', { type: 'checkbox', checked: t.active });
        on.addEventListener('change', function () { t.active = on.checked; paint(); });
        box.appendChild(el('div', { class: 'pke-edit' }, [
          field('Name', text('name', t.audience === 'vendor' ? 'e.g. Food stall' : 'e.g. VIP')),
          field('Price in $', text('price', '0', 'decimal', 10)),
          field('Lets in', pickOne('qty', [1, 2, 3, 4, 5, 6, 8, 10].map(function (n) { return [n, n === 1 ? '1 person' : n + ' people']; }))),
          t.audience === 'guest' ? field('Sold in', pickOne('phase', [[0, 'Every phase'], [1, 'Phase 1'], [2, 'Phase 2'], [3, 'Phase 3']])) : null,
          field('How many to sell', text('stock', 'No limit', 'numeric', 6)),
          field('What it includes', text('note', 'e.g. Welcome drink, front row', '', 300), 'full'),
          el('div', { class: 'pkg-foot' }, [
            el('label', { class: 'check' }, [on, ' On sale']),
            el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Remove', onclick: function () { draft.splice(draft.indexOf(t), 1); tkOpen[ev.id] = null; draw(); } })
          ])
        ]));
      }
      paint();
      return box;
    }
    function draw() {
      card.textContent = '';
      var who = tkSide[ev.id] || 'guest', ph = phases(), spare = ev.available;
      var list = draft.filter(function (t) { return t.audience === who; });
      card.appendChild(el('div', { class: 'pke-media' }, [
        el('div', { class: 'pke-photo', style: ev.cover_media_id ? "background-image:url('" + media(ev.cover_media_id) + "')" : '' }),
        el('label', { class: 'pke-from' }, [el('span', null, [el('b', { text: 'Tickets on sale from' }), el('small', { text: ph.ok ? 'Prices move to the next phase by themselves. Guests only see the prices on sale that day.' : 'Choose a day before the event.' })]), from])
      ]));
      var info = el('div', { class: 'pke-info' }, [
        el('h4', { text: ev.title }),
        el('div', { class: 'pke-facts' }, [['pin', ev.venue || 'No venue yet'], ['cal', fmtDate(ev.starts_at)], ['clock', fmtTime(ev.starts_at)]].map(function (f) { return el('span', null, [pkeIcon(f[0]), f[1]]); })),
        el('div', { class: 'pke-tabs', role: 'tablist' }, [['guest', 'Tickets'], ['vendor', 'Vendors']].map(function (s) {
          return el('button', { type: 'button', role: 'tab', 'aria-selected': String(who === s[0]), text: s[1], onclick: function () { tkSide[ev.id] = s[0]; tkOpen[ev.id] = null; draw(); } });
        }))
      ]);
      function part(title, tag, rows) {
        if (!rows.length) return;
        info.appendChild(el('div', { class: 'pke-part' }, [el('b', { text: title }), tag ? el('span', { class: 'pke-tag ' + tag[1], text: tag[0] }) : null]));
        info.appendChild(el('div', { class: 'pke-rows' }, rows.map(pack)));
      }
      if (who === 'guest') {
        [1, 2, 3].forEach(function (k) {
          part('Phase ' + k + (ph.ok ? ', from ' + short(ph.start(k)) : ''), !ph.ok ? null : k === ph.now ? ['On sale now', 'on'] : k < ph.now ? ['Ended', ''] : ['Coming', ''], list.filter(function (t) { return t.phase === k; }));
        });
        part('Every phase', ['On sale now', 'on'], list.filter(function (t) { return !t.phase; }));
      } else part('Stalls and trading spots', null, list);
      if (!list.length) info.appendChild(el('p', { class: 'hint', text: who === 'vendor' ? 'No vendor packages yet.' : 'No ticket packages yet.' }));
      var msg = el('span', { class: 'pkg-msg', role: 'status' });
      var save = el('button', { type: 'button', class: 'pke-save', text: 'Save packages' });
      save.addEventListener('click', function () {
        msg.textContent = '';
        busy(save, true, 'Saving…');
        call('PUT', '/api/admin/tickets/events/' + ev.id + '/tiers', { from: from.value, tiers: draft.filter(function (t) { return t.name.trim(); }) }).then(function () {
          busy(save, false); toast('Packages saved. They are on the website now.'); tkDraft[ev.id] = tkOpen[ev.id] = null; loadTickets();
        }).catch(function (err) { busy(save, false); msg.textContent = err.message; });
      });
      info.appendChild(el('button', { type: 'button', class: 'btn btn-light btn-sm pke-add', text: 'Add package', onclick: function () { var t = tkBlank(who); if (who === 'guest') t.phase = ph.now; draft.push(t); tkOpen[ev.id] = t; draw(); } }));
      info.appendChild(save);
      info.appendChild(msg);
      info.appendChild(el('div', { class: 'pke-links' }, [
        el('a', { class: 'btn btn-ghost btn-sm', href: '/events/' + ev.id + '?tickets=1', target: '_blank', rel: 'noopener', text: 'See it on the website' }),
        spare ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm danger', text: 'Delete ' + plural(spare, 'unsold code'), onclick: function () {
          if (!RnbUI.sure('Delete ' + plural(spare, 'unsold ticket code') + ' for ' + ev.title + '? Sold and held tickets stay. This cannot be undone.')) return;
          call('DELETE', '/api/admin/tickets/events/' + ev.id + '/unsold').then(function (r) { toast(plural(r.deleted, 'unsold code') + ' deleted'); loadTickets(); }).catch(function (err) { toast(err.message); });
        } }) : null
      ]));
      card.appendChild(info);
    }
    draw();
    return card;
  }
  function tkQR(code) {
    try {
      if (!window.qrcode) return el('code', { class: 'tk-code-text', text: code });
      var q = window.qrcode(0, 'M'); q.addData(ticketCheckUrl(code)); q.make();
      var img = el('img', { class: 'tk-qr', alt: 'QR code for ' + code });
      img.src = q.createDataURL(6, 2);
      return img;
    } catch (e) { return el('code', { class: 'tk-code-text', text: code }); }
  }
  // The ticket-code tags: statuses filter the list; "Codes & links" and
  // "Ticket links" swap it for the printable QR tables (one card, one table).
  function renderTicketView() {
    var f = tkState.filter;
    var dbTab = f === 'codes' ? 'codes' : (f === 'links' ? 'events' : null);
    dbState.visible = !!dbTab;
    $('tkList').hidden = !!dbTab;
    $('tkDbWrap').hidden = !dbTab;
    $('dbNote').hidden = !dbTab;
    $('dbEmpty').hidden = !dbTab;
    if (dbTab) {
      if (dbState.tab !== dbTab) { dbState.tab = dbTab; dbState.open = null; }
      if (dbState.loaded) renderDatabase(); else loadDatabase();
    } else {
      renderTicketList();
    }
  }
  segment('tkSeg', function (v) { tkState.filter = v; renderTicketView(); });
  function renderTicketList() {
    var d = tkState.data, box = $('tkList');
    box.textContent = '';
    if (!d) { box.appendChild(el('p', { class: 'empty', text: 'Loading ticket codes…' })); return; }
    var list = d.tickets.filter(function (t) { return !tkState.filter || t.status === tkState.filter; });
    if (!list.length) { box.appendChild(el('p', { class: 'empty', text: 'No ticket codes yet. Set a price and print some above.' })); return; }
    list.slice(0, 200).forEach(function (tk) {
      var evThumb = null;
      var evRow = (d.events || []).filter(function (e) { return e.id === tk.event_id; })[0];
      if (evRow && evRow.cover_media_id) evThumb = el('span', { class: 'tk-row-thumb', style: "background-image:url('" + media(evRow.cover_media_id, true) + "')" });
      var row = el('div', { class: 'tk-row' + (tkState.open[tk.id] ? ' open' : '') });
      var head = el('button', { type: 'button', class: 'tk-row-head', 'aria-expanded': tkState.open[tk.id] ? 'true' : 'false' }, [
        evThumb,
        el('code', { class: 'tk-code-text', text: tk.code }),
        el('span', { class: 'tk-row-ev', text: tk.event_title }),
        tk.buyer_name ? el('span', { class: 'tk-row-who', text: tk.buyer_name }) : null,
        el('span', { class: 'tk-status ' + tk.status, text: (d.words || TK_WORDS)[tk.status] || tk.status }),
        tk.order_ref ? el('span', { class: 'muted', text: tk.order_ref }) : null
      ]);
      head.addEventListener('click', function () { tkState.open[tk.id] = !tkState.open[tk.id]; renderTicketList(); });
      row.appendChild(head);
      if (tkState.open[tk.id]) {
        var acts = [];
        function st(label, status, cls, ask) {
          acts.push(el('button', { class: 'btn btn-sm ' + (cls || 'btn-light'), type: 'button', text: label, onclick: function () {
            if (ask && !RnbUI.sure(ask)) return;
            call('POST', '/api/admin/tickets/' + tk.id + '/status', { status: status }).then(function () { toast('Ticket ' + tk.code + ' → ' + ((d.words || TK_WORDS)[status] || status)); loadTickets(); })
              .catch(function (err) { toast(err.message); });
          } }));
        }
        if (tk.status !== 'used') st('Checked in', 'used', 'btn-green');
        if (tk.status !== 'sold') st('Mark sold', 'sold', 'btn-light');
        if (tk.status !== 'available') st('Back to available', 'available', 'btn-light');
        if (tk.status !== 'void') st('Void', 'void', 'btn-ghost', 'Void ticket ' + tk.code + '? It will stop working at the door.');
        if (tk.status === 'void') st('Restore', 'available', 'btn-light');
        // A code held for a cash reservation is approved or declined through
        // its order: paid releases the QR to the buyer, cancelled returns the
        // code to the pool (shop.syncTickets does both).
        if (tk.status === 'reserved' && tk.order_ref) {
          acts.push(el('button', { class: 'btn btn-green btn-sm', type: 'button', text: 'Approve and release tickets', onclick: function () { tkOrderAction(tk, 'paid'); } }));
          acts.push(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Decline', onclick: function () {
            if (!RnbUI.sure('Decline order ' + tk.order_ref + '? The held codes go back to available.')) return;
            tkOrderAction(tk, 'cancelled');
          } }));
        }
        if (tk.status !== 'sold' && tk.status !== 'used') acts.push(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Delete', onclick: function () {
          if (!RnbUI.sure('Delete ticket ' + tk.code + ' for good? This cannot be undone.')) return;
          call('DELETE', '/api/admin/tickets/' + tk.id).then(function () { toast('Ticket ' + tk.code + ' deleted'); loadTickets(); loadDatabase(); })
            .catch(function (err) { toast(err.message); });
        } }));
        row.appendChild(el('div', { class: 'tk-detail' }, [
          el('div', { class: 'tk-pass' }, [tkQR(tk.code)]),
          el('div', null, [
            el('div', null, [el('b', { text: 'Code: ' }), tk.code]),
            el('div', null, [el('b', { text: 'Event: ' }), tk.event_title + (tk.order_ref ? ' · order ' + tk.order_ref : '')]),
            tk.buyer_name ? el('div', null, [el('b', { text: 'Buyer: ' }), tk.buyer_name + (tk.buyer_phone ? ' · ' + tk.buyer_phone : '')]) : el('div', { class: 'muted', text: 'Not sold yet' }),
            tk.status === 'reserved' && tk.order_ref ? el('div', { class: 'muted', text: 'Held for order ' + tk.order_ref + '. Approve releases the QR codes to the buyer, decline returns them to the pool.' }) : null,
            tk.sold_at ? el('div', null, [el('b', { text: 'Sold: ' }), fmtDate(tk.sold_at) + ' ' + fmtTime(tk.sold_at)]) : null,
            tk.used_at ? el('div', null, [el('b', { text: 'Checked in: ' }), fmtDate(tk.used_at) + ' ' + fmtTime(tk.used_at) + (tk.used_by ? ' by ' + tk.used_by : '')]) : null,
            tk.price_cents > 0 ? el('div', null, [el('b', { text: 'Price: ' }), dollars(tk.price_cents)]) : null
          ]),
          el('div', { class: 'btn-row', style: 'margin-top:8px' }, acts)
        ]));
      }
      box.appendChild(row);
    });
    if (list.length > 200) box.appendChild(el('p', { class: 'hint', text: 'Showing the newest 200. Use the filters to narrow it down.' }));
  }
  // Approve or decline a cash ticket reservation from the ticket itself: find
  // the order by its reference, then move it paid/cancelled so the held codes
  // flip sold or go back to the pool.
  function tkOrderAction(tk, status) {
    get('/api/admin/shop/orders').then(function (r) {
      var o = (r.orders || []).filter(function (x) { return x.ref === tk.order_ref; })[0];
      if (!o) { toast('Order ' + tk.order_ref + ' not found.'); return; }
      call('PUT', '/api/admin/shop/orders/' + o.id, { status: status }).then(function () {
        toast(status === 'paid' ? 'Order ' + tk.order_ref + ' approved, tickets released' : 'Order ' + tk.order_ref + ' declined, codes back in the pool');
        loadTickets();
        if (typeof checkOrders === 'function') checkOrders();
      }).catch(function (err) { toast(err.message); });
    }).catch(function (err) { toast(err.message); });
  }
  function tkNext() { return el('button', { class: 'btn btn-dark tk-in', type: 'button', text: 'Scan next ticket', onclick: function () { $('tkCheckResult').textContent = ''; $('tkScanBtn').click(); } }); }
  // Our QR codes hold the ticket's link (…/ticket/CODE); a plain code works too.
  function scanned(text) {
    var m = String(text || '').trim().match(/(?:^|\/ticket\/)([A-Za-z0-9][A-Za-z0-9-]{3,39})(?:[?#].*)?$/);
    stopScan();
    if (!m) { $('tkCheckResult').textContent = ''; $('tkCheckResult').appendChild(el('div', { class: 'tk-check bad' }, [el('b', { text: 'Do not let in: this is not one of our tickets' })])); $('tkCheckResult').appendChild(tkNext()); return; }
    $('tkCheckInput').value = m[1].toUpperCase();
    $('tkCheckForm').requestSubmit();
  }
  $('tkCheckForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var code = $('tkCheckInput').value.trim().toUpperCase();
    var out = $('tkCheckResult');
    if (!code) return;
    out.textContent = 'Checking…';
    get('/api/admin/tickets/check/' + encodeURIComponent(code)).then(function (r) {
      out.textContent = '';
      if (!r.found) { out.appendChild(el('p', { class: 'tk-check-bad', text: 'No ticket with that code. It was never printed here.' })); return; }
      var ok = r.valid;
      out.appendChild(el('div', { class: 'tk-check ' + (ok ? 'ok' : 'bad') }, [
        el('b', { text: ok ? 'Good ticket' : 'Do not let in: ' + r.words }),
        el('span', { text: r.event.title + (r.event.venue ? ' · ' + r.event.venue : '') + ' · ' + fmtDate(r.event.starts_at) }),
        r.buyer ? el('span', { text: 'Buyer: ' + r.buyer + (r.phone ? ' · ' + r.phone : '') }) : null,
        r.order_ref ? el('span', { text: 'Order ' + r.order_ref }) : null,
        r.used_at ? el('span', { text: 'Checked in ' + fmtDate(r.used_at) + ' ' + fmtTime(r.used_at) + (r.used_by ? ' by ' + r.used_by : '') }) : null
      ]));
      if (ok) out.appendChild(el('button', { class: 'btn btn-green tk-in', type: 'button', text: 'Let in', onclick: function (ev) {
        ev.target.disabled = true;
        call('POST', '/api/admin/tickets/check/' + encodeURIComponent(r.code) + '/in').then(function () {
          out.textContent = '';
          out.appendChild(el('div', { class: 'tk-check ok' }, [el('b', { text: 'Checked in. Let them in.' }), el('span', { text: r.code + (r.buyer ? ' · ' + r.buyer : '') })]));
          out.appendChild(tkNext()); $('tkCheckInput').value = ''; loadTickets();
        }).catch(function (err) {
          out.textContent = '';
          out.appendChild(el('div', { class: 'tk-check bad' }, [el('b', { text: err.message })])); out.appendChild(tkNext());
        });
      } }));
      else out.appendChild(tkNext());
    }).catch(function (err) { out.textContent = err.message; });
  });

  // ---------- QR scanner at the door ----------
  // Camera scan fills the same code box and runs the same check. Uses the
  // browser's built-in BarcodeDetector where it exists (Android/Chrome) and
  // falls back to jsQR (vendored) everywhere else.
  var scanStream = null, scanTimer = null;
  function stopScan() {
    if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
    if (scanStream) { scanStream.getTracks().forEach(function (t) { t.stop(); }); scanStream = null; }
    var v = $('tkScanVideo'); if (v) { v.srcObject = null; v.hidden = true; }
    $('tkScanIdle').hidden = false;
    $('tkScanLive').hidden = true;
  }
  function scanFrame(detector, canvas, ctx, video) {
    if (video.readyState !== video.HAVE_ENOUGH_DATA) return;
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    var code = detector
      ? null // BarcodeDetector path is promise-based, handled below
      : (window.jsQR ? window.jsQR(img.data, img.width, img.height) : null);
    if (code && code.data) scanned(code.data);
  }
  $('tkScanBtn').addEventListener('click', function () {
    var video = $('tkScanVideo'), canvas = $('tkScanCanvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
    $('tkScanIdle').hidden = true;
    video.hidden = false;
    $('tkScanLive').hidden = false;
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }).then(function (stream) {
      scanStream = stream;
      video.srcObject = stream;
      video.play().catch(function () {});
      var detector = ('BarcodeDetector' in window) ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;
      scanTimer = setInterval(function () {
        if (detector) {
          detector.detect(video).then(function (codes) {
            // one answer a scan: a second frame may still be on its way
            if (scanStream && codes && codes.length && codes[0].rawValue) scanned(codes[0].rawValue);
          }).catch(function () {});
        } else {
          scanFrame(null, canvas, ctx, video);
        }
      }, 250);
    }).catch(function () {
      stopScan();
      toast('Camera not available. Type the code instead.');
    });
  });
  $('tkScanStop').addEventListener('click', stopScan);


  // ---------- start ----------
  try { $('loginEmail').value = localStorage.getItem('rnbLoginEmail') || ''; } catch (e) { /* ignore */ }
  var startTab = location.hash.slice(1);
  fetch('/api/admin/session', { credentials: 'same-origin' }).then(function (r) { return r.json(); })
    .then(function (s) {
      if (!s.loggedIn) return showLogin();
      setMe(s);
      if (s.mustChange) return showSetPassword(false);
      showApp();
      if (['events', 'photos', 'details', 'shop', 'tickets', 'finance', 'database', 'contacts', 'legal', 'account'].indexOf(startTab) >= 0) goTo(startTab);
    }, showLogin);
})();

// ---------- button icons (admin) ----------
// A line icon in front of buttons and tabs, picked from what the button says.
// Runs on whatever is on the page, including buttons added later. Fixed
// markup from IC below only.
(function () {
  'use strict';
  if (!window.MutationObserver) return;
  var IC = {
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
    sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    type: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
    bag: '<path d="M6 7h12l1 14H5z"/><path d="M9 7V6a3 3 0 0 1 6 0v1"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/>',
    save: '<path d="M5 3h11l3 3v15H5z"/><path d="M8 3v5h7V3M8 21v-7h8v7"/>',
    login: '<path d="M10 17l5-5-5-5M15 12H3"/><path d="M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5"/>',
    logout: '<path d="M14 17l5-5-5-5M19 12H7"/><path d="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    store: '<path d="M4 9l1-5h14l1 5M4 9v11h16V9M4 9a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0A2.7 2.7 0 0 0 20 9M10 20v-6h4v6"/>',
    pulse: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5M5 20h14"/>',
    folder: '<path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
    swap: '<path d="M4 8h13l-3-3M20 16H7l3 3"/>',
    down: '<path d="M6 9l6 6 6-6"/>',
    external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    wa: '<path d="M4.2 19.8l1.1-3.9a8.2 8.2 0 1 1 3 2.9z"/><path d="M9.5 8.5c0 3 2.5 6 6 6"/>',
    back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    wand: '<path d="M4 20 15 9M14 4v3M19 9h-3M18 5l-2 2"/><path d="M8 4l.5 1.5L10 6l-1.5.5L8 8l-.5-1.5L6 6l1.5-.5z"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M15 8l2 2"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    unlink: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l1.6-1.6M14 10a4.5 4.5 0 0 0-6.4 0L6 11.6M4 4l16 16"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    card: '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M2.5 10h19M6 15h4"/>',
    drive: '<path d="M8 3h8l6 10-4 7H6l-4-7z"/><path d="M8 3l6 10h8M2 13h12l-4 7"/>',
    shield: '<path d="M12 3l7 3v6c0 4.4-3 7.4-7 9-4-1.6-7-4.6-7-9V6z"/><path d="m9 12 2 2 4-4"/>',
    chat: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    data: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
    ticket: '<path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z"/><path d="M14 6v12" stroke-dasharray="2 2"/>',
    cash: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/><path d="M6 12h.01M18 12h.01"/>',
  };
  var TAB = { overview: 'grid', events: 'calendar', photos: 'image', details: 'sliders', text: 'type', shop: 'bag', tickets: 'ticket', finance: 'card', database: 'data', contacts: 'users', vendors: 'store', ops: 'pulse', legal: 'shield', account: 'key' };
  var RULES = [
    [/log ?in\b/, 'login'], [/log out/, 'logout'], [/password/, 'key'],
    [/google drive/, 'drive'], [/folder/, 'folder'],
    [/remove|delete/, 'trash'], [/cancel|^×$/, 'x'], [/stop linking/, 'unlink'],
    [/fill in the form/, 'wand'], [/see it on the website/, 'external'], [/whatsapp/, 'wa'],
    [/email/, 'mail'], [/payments/, 'card'], [/save|^update/, 'save'], [/edit|change/, 'edit'],
    [/make cover/, 'star'], [/replace/, 'swap'], [/check/, 'refresh'], [/load more/, 'down'],
    [/upload|add photos|bring in/, 'upload'], [/photos/, 'image'],
    [/^\+|^add|different event/, 'plus'], [/go back/, 'back'], [/got it|dashboard/, 'arrow'], [/^show$|^hide$/, 'eye']
  ];
  var SEL = '.btn, .link-btn, .nav-pill [role="tab"]';
  function pick(n) {
    if (n.getAttribute('role') === 'tab') return TAB[n.getAttribute('data-tab')] || '';
    var x = (n.textContent || '').trim().toLowerCase();
    for (var i = 0; i < RULES.length; i++) if (RULES[i][0].test(x)) return RULES[i][1];
    return '';
  }
  function apply(n) {
    var cur = n.querySelector(':scope > .bi');
    if (!cur && n.querySelector('svg, img')) return;
    var name = pick(n);
    if (cur && cur.getAttribute('data-n') === name) return;
    if (cur) cur.remove();
    if (!name) return;
    var s = document.createElement('span');
    s.className = 'bi'; s.setAttribute('aria-hidden', 'true'); s.setAttribute('data-n', name);
    s.innerHTML = '<svg viewBox="0 0 24 24">' + IC[name] + '</svg>';
    n.insertBefore(s, n.firstChild);
  }
  function scan(root) {
    if (root.matches && root.matches(SEL)) apply(root);
    if (root.querySelectorAll) root.querySelectorAll(SEL).forEach(apply);
  }
  new MutationObserver(function (list) {
    list.forEach(function (m) {
      var tg = m.target.nodeType === 1 ? m.target : m.target.parentNode;
      if (tg && tg.closest) { var b = tg.closest(SEL); if (b) apply(b); }
      m.addedNodes.forEach(function (n) { if (n.nodeType === 1) scan(n); });
    });
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  scan(document.body);
})();
