/* Shared by every public page: header, footer, data helpers, event cards, lightbox. */
(function () {
  'use strict';

  var TZ = 'Africa/Harare';
  var DEFAULTS = {
    contact_email: 'rnbdancehalllovers@rnbdancehalllovers.co.zw',
    phone: '077 167 4200',
    address: '383 Glen Helen Way, Glen Lorne, Harare, Zimbabwe',
    instagram_url: 'https://www.instagram.com/rnbdancehalllovers/',
    facebook_url: '', tiktok_url: '', youtube_url: '',
    whatsapp_url: 'https://whatsapp.com/channel/0029Vb6xj0D47Xe6bVFhv92q',
    ticket1_label: 'Get Tickets', ticket1_url: '',
    ticket2_label: '', ticket2_url: ''
  };

  // The admin panel's Website text preview (see edit-mode.js).
  // The server marks the preview with <meta name="rnb-edit"> (no inline scripts: see the Content Security Policy).
  var EDIT = !!document.querySelector('meta[name="rnb-edit"]');
  window.RNB_EDIT = EDIT;

  // An invite link carries ?ref=<handle> (see Invite friends on the account
  // page). Keep it so a later sign-up can credit the member who sent the link.
  try {
    var ref = new URLSearchParams(location.search).get('ref');
    if (ref) localStorage.setItem('rnb_ref', String(ref).slice(0, 40));
  } catch (e) { /* invite tracking is optional */ }

  // Count this page view (no cookies; see visits.js on the server).
  if (!EDIT) try {
    var hit = JSON.stringify({ p: location.pathname, r: document.referrer });
    if (navigator.sendBeacon) navigator.sendBeacon('/api/hit', hit);
    else fetch('/api/hit', { method: 'POST', body: hit, keepalive: true });
  } catch (e) { /* counting is optional */ }

  // Report a page error to the Operations Centre (Admin → Operations), so a
  // broken script or failed request shows up without opening a console. At
  // most a handful per page view, each message once, and never in the preview.
  if (!EDIT) (function () {
    var sent = 0, seen = {};
    function report(level, message, detail) {
      if (sent >= 5) return;
      var msg = String(message || '').slice(0, 300);
      if (!msg) return;
      var key = level + '|' + msg;
      if (seen[key]) return;
      seen[key] = 1; sent++;
      try {
        var body = JSON.stringify({ level: level, message: msg, page: location.pathname, detail: String(detail || '').slice(0, 600) });
        if (navigator.sendBeacon) navigator.sendBeacon('/api/report', body);
        else fetch('/api/report', { method: 'POST', body: body, keepalive: true });
      } catch (e) { /* reporting is optional */ }
    }
    window.addEventListener('error', function (e) {
      // A failed image or script has no message, only a target.
      if (e && e.message) report('error', e.message, (e.filename || '') + ':' + (e.lineno || 0) + ':' + (e.colno || 0));
      else if (e && e.target && e.target.tagName) report('error', 'Failed to load ' + e.target.tagName.toLowerCase(), String(e.target.src || e.target.href || '').slice(-140));
    }, true);
    window.addEventListener('unhandledrejection', function (e) {
      var r = e && e.reason;
      report('error', (r && r.message) || String(r || 'Unhandled promise rejection'), (r && r.stack) || '');
    });
  })();

  // Website words set in the admin panel (Website text). The server puts them
  // in the page as JSON; t(key) returns one.
  var TEXT = {};
  try { TEXT = JSON.parse((document.getElementById('rnb-text') || {}).textContent || '{}'); } catch (e) { TEXT = {}; }
  // In the preview each word comes with invisible markers naming its key,
  // so edit-mode.js can make it tappable wherever the scripts put it.
  function t(key) {
    var v = TEXT[key] !== undefined ? TEXT[key] : '';
    return EDIT && v ? '\uE000' + key + '\uE001' + v + '\uE002' : v;
  }

  // Tiny DOM builder. Text is always set with textContent, never innerHTML,
  // so anything typed in the admin panel is shown as plain text.
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'style') node.setAttribute('style', v);
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v === true ? '' : v);
      });
    }
    (children || []).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  // Emojis (often pasted from Instagram captions) are left out of event and
  // photo text on the website; the admin panel keeps the words as typed.
  var EMOJI = /(?:[\u2600-\u27BF\u2B00-\u2BFF\u2300-\u23FF\uFE0F\u200D\u20E3]|\uD83C[\uDDE6-\uDDFF]|[\uD83C-\uD83E][\uDC00-\uDFFF])/g;
  var PLAIN_KEYS = { title: 1, venue: 1, description: 1, caption: 1, event_title: 1, name: 1 };
  function plain(v) {
    return String(v).replace(EMOJI, '').replace(/[ \t]{2,}/g, ' ').replace(/^[ \t]+|[ \t]+$/gm, '').replace(/^\s*[*•\-–]+\s*|\s*[*]+\s*$/g, '').trim();
  }
  function cleanData(o) {
    if (Array.isArray(o)) return o.map(cleanData);
    if (o && typeof o === 'object') {
      Object.keys(o).forEach(function (k) {
        o[k] = PLAIN_KEYS[k] && typeof o[k] === 'string' ? plain(o[k]) : cleanData(o[k]);
      });
    }
    return o;
  }
  function api(path) {
    return fetch(path, { headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok) throw new Error('Request failed: ' + r.status);
      return r.json();
    }).then(cleanData);
  }

  // The visitor's own profile: set when they joined "Get event updates" or
  // bought tickets, kept in a signed cookie on this browser. Checkout fills
  // itself in from it and the Account page offers to make it a real account.
  var visitorP = api('/api/visitor').then(function (d) { return d && d.profile ? d.profile : null; }).catch(function () { return null; });
  // A logged-in buyer's own account details come first, then what this browser remembers.
  function fillFromVisitor() {
    return fetch('/api/buyer', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }).then(function (d) {
      var a = d && d.account;
      return a && a.name ? { name: a.name, phone: a.phone, email: a.email } : fromVisitor();
    });
  }
  function fromVisitor() {
    return visitorP.then(function (v) {
      if (!v) return null;
      return { name: v.name || '', phone: v.phone || '', email: v.email || '' };
    });
  }

  function mediaUrl(id, thumb) {
    // The home page's own photos are plain paths (/img/p1.jpg …); anything
    // else is a media id served from /media. Pass the paths straight through.
    if (typeof id === 'string' && id.charAt(0) === '/') return id;
    return '/media/' + encodeURIComponent(id) + '.webp' + (thumb ? '?size=thumb' : '');
  }

  function fmt(iso, opts) {
    var o = { timeZone: TZ };
    Object.keys(opts).forEach(function (k) { o[k] = opts[k]; });
    return new Intl.DateTimeFormat('en-GB', o).format(new Date(iso));
  }
  function fmtDay(iso) { return fmt(iso, { day: '2-digit' }); }
  function fmtMonth(iso) { return fmt(iso, { month: 'short' }); }
  function fmtLong(iso) {
    return fmt(iso, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }) +
      ' · ' + fmt(iso, { hour: 'numeric', minute: '2-digit', hour12: true });
  }

  function safeLink(url) {
    try {
      var u = new URL(url);
      return (u.protocol === 'https:' || u.protocol === 'http:') ? u.toString() : '';
    } catch (e) { return ''; }
  }

  // Line icons shown to the left of each menu item.
  var NAV_ICONS = {
    home: '<path d="M3 11l9-8 9 8v10h-6v-6H9v6H3z"/>',
    ticket: '<path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z"/><path d="M14 6v12" stroke-dasharray="2 2"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
    bag: '<path d="M6 7h12l1 14H5z"/><path d="M9 7V6a3 3 0 0 1 6 0v1"/>',
    user: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
    star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>'
  };

  // ---------- header ----------
  function renderHeader() {
    var header = document.querySelector('header[data-site]');
    if (!header) return;
    var links = [['/', t('nav_home') || 'Home', 'home'], ['/events', t('nav_events'), 'calendar'], ['/gallery', t('nav_gallery'), 'image'], ['/shop', t('nav_shop'), 'bag'], ['/account', 'Account', 'user']];
    // The page you are on is marked in the menu (an event's own page counts
    // as Events, a product page as Shop).
    var path = location.pathname.replace(/\/index\.html$/, '/').replace(/\.html$/, '').replace(/\/+$/, '') || '/';
    function isHere(href) {
      if (href === '/') return path === '/';
      if (href === '/events') return path === '/events' || path === '/event' || path.indexOf('/events/') === 0;
      if (href === '/gallery') return path === '/gallery' || path === '/explore' || path === '/reels';
      if (href === '/account') return path === '/account' || path === '/settings';
      return path === href || path.indexOf(href + '/') === 0;
    }
    var nav = el('nav', { class: 'nav-links', id: 'navLinks' }, links.map(function (l) {
      var ic = el('span', { class: 'nav-ic', 'aria-hidden': 'true' });
      ic.innerHTML = '<svg viewBox="0 0 24 24">' + NAV_ICONS[l[2]] + '</svg>';
      var a = el('a', { href: l[0] }, [ic, el('span', { text: l[1] })]);
      if (isHere(l[0])) { a.classList.add('is-active'); a.setAttribute('aria-current', 'page'); }
      return a;
    }));
    // The panel opens with the RNB logo, then the links, then the visitor's
    // own profile at the foot.
    nav.insertBefore(el('a', { class: 'nav-brand', href: '/', 'aria-label': t('site_name') }, [
      el('img', { src: '/img/logo.png', alt: '', width: '42', height: '34' })
    ]), nav.firstChild);
    // The phone menu closes with the visitor's own profile. It is filled in the
    // first time the menu opens (GET /api/buyer), so the page load stays light.
    var profile = el('a', { class: 'nav-profile', href: '/account' }, [
      el('span', { class: 'np-av', 'aria-hidden': 'true' }),
      el('span', { class: 'np-txt' }, [
        el('b', { class: 'np-name', text: 'Sign in' }),
        el('span', { class: 'np-sub', text: 'Your tickets & orders' })
      ])
    ]);
    profile.querySelector('.np-av').innerHTML = '<svg viewBox="0 0 24 24">' + NAV_ICONS.user + '</svg>';
    nav.appendChild(profile);

    var burger = el('button', { class: 'burger', id: 'burgerBtn', 'aria-label': 'Toggle menu', 'aria-expanded': 'false' },
      [el('span'), el('span'), el('span')]);
    var scrim = el('div', { class: 'nav-scrim', 'aria-hidden': 'true' });
    header.appendChild(el('div', { class: 'nav' }, [
      el('a', { class: 'logo', href: '/' }, [el('img', { src: '/img/logo.png', alt: t('site_name'), width: '60', height: '49' })]),
      nav,
      el('div', { class: 'nav-cta' }),
      burger
    ]));
    document.body.appendChild(scrim);

    var profileLoaded = false;
    function loadProfile() {
      if (profileLoaded) return;
      profileLoaded = true;
      api('/api/buyer').then(function (d) {
        var acct = d && d.account;
        if (!d || !d.known || !acct) return;
        var name = String(acct.name || '').trim();
        var email = String(acct.email || '').trim();
        profile.querySelector('.np-name').textContent = name || email || 'My account';
        profile.querySelector('.np-sub').textContent = name && email ? email : (email || 'Signed in');
        var av = profile.querySelector('.np-av');
        av.classList.add('has-user');
        av.textContent = (name || email || '?').trim().charAt(0).toUpperCase();
      }).catch(function () { /* the menu still works without it */ });
    }
    function setMenu(open) {
      nav.classList.toggle('is-open', open);
      burger.classList.toggle('is-open', open);
      burger.setAttribute('aria-expanded', open ? 'true' : 'false');
      scrim.classList.toggle('is-open', open);
      document.body.classList.toggle('menu-open', open);
      if (open) loadProfile();
    }
    burger.addEventListener('click', function () { setMenu(!nav.classList.contains('is-open')); });
    scrim.addEventListener('click', function () { setMenu(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setMenu(false); });
    nav.querySelectorAll('a').forEach(function (a) {
      a.addEventListener('click', function (e) {
        // Move the marker to the tapped item straight away, so it shows where
        // you are going while the next page loads.
        if (!(e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1)) {
          nav.querySelectorAll('a').forEach(function (b) { b.classList.toggle('is-active', b === a); });
        }
        setMenu(false);
      });
    });

    // A live countdown to the next event, in a red bar above the header. The
    // bar is built only when there is an upcoming event, so with nothing on the
    // calendar the header and every page look exactly as they do without it.
    api('/api/events').then(function (d) {
      var ev = (d.upcoming || [])[0];
      if (!ev || !ev.starts_at) return;
      var target = Date.parse(ev.starts_at);
      if (isNaN(target)) return;
      var nums = {};
      function unit(key, label) {
        var b = el('b', { text: '00' });
        nums[key] = b;
        return el('span', { class: 'pb-unit' }, [b, el('i', { text: label })]);
      }
      var bar = el('div', { class: 'promo-bar' }, [
        el('div', { class: 'pb-shade' }),
        el('div', { class: 'pb-in' }, [
          el('span', { class: 'pb-title', text: ev.title || 'Next event' }),
          el('span', { class: 'pb-count' }, [
            unit('d', 'Days'), unit('h', 'Hours'), unit('m', 'Minutes'), unit('s', 'Seconds')
          ]),
          el('a', { class: 'pb-btn', href: '/events/' + ev.id, text: 'Get tickets' })
        ])
      ]);
      // The bar wears the event's own banner, under a dark shade so the text reads.
      if (ev.cover_media_id) bar.style.backgroundImage = "url('" + mediaUrl(ev.cover_media_id) + "')";
      document.body.insertBefore(bar, header);
      document.body.classList.add('has-promo');
      function pad(n) { return (n < 10 ? '0' : '') + n; }
      function tick() {
        var ms = Math.max(0, target - Date.now());
        nums.d.textContent = pad(Math.floor(ms / 864e5));
        nums.h.textContent = pad(Math.floor(ms / 36e5) % 24);
        nums.m.textContent = pad(Math.floor(ms / 6e4) % 60);
        nums.s.textContent = pad(Math.floor(ms / 1e3) % 60);
      }
      tick();
      setInterval(tick, 1000);
      // On phones the bar is narrow, so the event title and the countdown take
      // turns, swapping every few seconds (see the ≤700px rules in site.css).
      setInterval(function () { bar.classList.toggle('is-alt'); }, 4000);
    }).catch(function () { /* the countdown is a bonus, never break the page */ });

    var hero = document.querySelector('.hero');
    function onScroll() {
      var threshold = hero ? hero.offsetHeight - 80 : 40;
      header.classList.toggle('is-scrolled', window.scrollY > threshold);
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  // ---------- social icons ----------
  var SOCIALS = [
    ['instagram_url', 'ig', 'Instagram'], ['facebook_url', 'fb', 'Facebook'], ['tiktok_url', 'tt', 'TikTok'],
    ['whatsapp_url', 'wa', 'WhatsApp channel'], ['youtube_url', 'yt', 'YouTube']
  ];
  var ICONS = {
    ig: '<rect x="3" y="3" width="18" height="18" rx="5.5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="17.4" cy="6.6" r="1.3" fill="currentColor"/>',
    fb: '<path fill="currentColor" d="M13.6 21v-7.7h2.6l.4-3h-3V8.4c0-.9.3-1.5 1.5-1.5h1.6V4.2c-.3 0-1.2-.1-2.3-.1-2.3 0-3.9 1.4-3.9 4v2.2H7.9v3h2.6V21z"/>',
    tt: '<path fill="currentColor" d="M16.2 3c.4 2.2 1.8 3.7 4.1 3.9v3.2a7.4 7.4 0 0 1-4.1-1.3v6.1a6 6 0 1 1-6-6c.3 0 .7 0 1 .1v3.3a2.8 2.8 0 1 0 2 2.6V3z"/>',
    wa: '<path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M4.2 19.8l1.1-3.9a8.2 8.2 0 1 1 3 2.9z"/><path fill="currentColor" d="M9.3 7.6c.2-.4.4-.4.7-.4h.5c.2 0 .4.1.5.4l.7 1.6c.1.2 0 .4-.1.6l-.5.6c-.1.1-.1.3 0 .5a6 6 0 0 0 2.6 2.4c.2.1.3.1.5-.1l.6-.7c.1-.2.3-.2.5-.1l1.6.8c.2.1.3.2.3.4v.5c0 .3-.1.6-.4.8a2.5 2.5 0 0 1-2.1.4 7.6 7.6 0 0 1-5.3-5.1c-.2-.8 0-1.5.4-2z"/>',
    yt: '<rect x="2.5" y="5.5" width="19" height="13" rx="4" fill="currentColor"/><path fill="#fff" d="M10.2 9.2v5.6l4.8-2.8z"/>'
  };
  function icon(name) {
    var span = document.createElement('span');
    span.className = 'soc-ic';
    span.setAttribute('aria-hidden', 'true');
    // Fixed markup from ICONS above, never from the admin panel.
    span.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20">' + ICONS[name] + '</svg>';
    return span;
  }

  // ---------- footer ----------
  function renderFooter(s) {
    var footer = document.querySelector('footer[data-site]');
    if (!footer) return;
    s = Object.assign({}, DEFAULTS, s || {});
    footer.textContent = '';

    var socials = SOCIALS
      .filter(function (x) { return safeLink(s[x[0]]); })
      .map(function (x) {
        return el('a', { class: 'soc soc-' + x[1], href: safeLink(s[x[0]]), target: '_blank', rel: 'noopener', 'aria-label': x[2], title: x[2] }, [icon(x[1])]);
      });

    var tel = s.phone ? '+263' + s.phone.replace(/\D/g, '').replace(/^(263|0)/, '') : '';
    if (s.phone) sitePhone = s.phone;
    var contact = [el('h4', { text: t('footer_contact') })];
    if (s.contact_email) {
      // mailto: only works when the device has an email app set up, so also
      // offer Gmail in the browser and a copy button.
      var email = s.contact_email;
      var copyBtn = el('button', { type: 'button', class: 'mail-opt', text: 'Copy' });
      copyBtn.addEventListener('click', function () {
        var done = function () { copyBtn.textContent = 'Copied!'; setTimeout(function () { copyBtn.textContent = 'Copy'; }, 2000); };
        if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(email).then(done, function () { RnbUI.copyBox('Copy this email address', email); });
        else RnbUI.copyBox('Copy this email address', email);
      });
      contact.push(el('a', { href: 'mailto:' + email, text: email, style: 'word-break:break-all;' }));
      contact.push(el('div', { class: 'mail-opts' }, [
        el('a', { class: 'mail-opt', href: 'mailto:' + email, text: 'Email app' }),
        el('a', { class: 'mail-opt', href: 'https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(email), target: '_blank', rel: 'noopener', text: 'Gmail' }),
        copyBtn
      ]));
    }
    if (s.phone) contact.push(el('a', { href: 'tel:' + tel, text: s.phone }));
    var buttons = [];
    if (safeLink(s.instagram_url)) {
      buttons.push(el('a', { class: 'btn btn-cta', href: safeLink(s.instagram_url), target: '_blank', rel: 'noopener', text: '@rnbdancehalllovers →' }));
    }
    // Only tickets still on sale (the home page passes them in), each saying
    // where it is so people pick the right country.
    (s.ticket_links || []).forEach(function (tk) {
      var url = safeLink(tk.url);
      if (!url) return;
      var where = [tk.place || tk.title, tk.when].filter(Boolean).join(' · ');
      buttons.push(el('a', { class: 'btn btn-outline btn-ticket', href: url, target: '_blank', rel: 'noopener', 'data-ticket': '' }, [
        (tk.flag || tk.country) ? el('span', { class: 'flag', 'aria-hidden': 'true' }, [biEl('pin')]) : null,
        el('span', { class: 'bt-txt' }, [
          el('b', { text: tk.label + (tk.country ? ' · ' + tk.country : '') }),
          where ? el('small', { text: where }) : null
        ]),
        el('span', { class: 'bt-arrow', 'aria-hidden': 'true', text: '→' })
      ]));
      var tables = safeLink(tk.tables_url);
      if (tables) {
        buttons.push(el('a', { class: 'btn btn-outline btn-ticket btn-tables', href: tables, target: '_blank', rel: 'noopener', 'data-ticket': '' }, [
          (tk.flag || tk.country) ? el('span', { class: 'flag', 'aria-hidden': 'true' }, [biEl('pin')]) : null,
          el('span', { class: 'bt-txt' }, [
            el('b', { text: (t('tables_btn') || 'Book a table') + (tk.country ? ' · ' + tk.country : '') }),
            where ? el('small', { text: where }) : null
          ]),
          el('span', { class: 'bt-arrow', 'aria-hidden': 'true', text: '→' })
        ]));
      }
    });
    contact.push(el('div', { class: 'footer-buttons', style: 'margin-top:14px;' }, buttons));
    if (!EDIT) contact.push(el('button', { type: 'button', class: 'updates-link', text: 'Get event updates on WhatsApp', onclick: function () { openUpdates(true); } }));

    footer.appendChild(el('div', { class: 'wrap' }, [
      el('div', { class: 'footer-grid' }, [
        el('div', { class: 'footer-col footer-brand' }, [
          el('div', { class: 'logo' }, [el('img', { src: '/img/logo.png', alt: t('site_name'), style: 'width:60px;' })]),
          el('div', { class: 'footer-socials' }, socials),
          el('p', { text: t('site_name') + (s.address ? ' · ' + s.address : '') })
        ]),
        el('div', { class: 'footer-col' }, [
          el('h4', { text: t('footer_events') }),
          el('a', { href: '/events#upcoming', text: t('footer_upcoming') }),
          el('a', { href: '/gallery', text: t('footer_gallery') }),
          el('a', { href: '/shop', text: t('footer_shop') }),
          el('a', { href: '/gallery?category=experience', text: t('footer_experience') })
        ]),
        el('div', { class: 'footer-col' }, [
          el('h4', { text: t('footer_visit') }),
          el('a', { href: 'https://maps.google.com/?q=' + encodeURIComponent(s.address || ''), target: '_blank', rel: 'noopener', text: s.address || 'Harare, Zimbabwe' })
        ]),
        el('div', { class: 'footer-col' }, contact)
      ]),
      el('div', { class: 'footer-bottom' }, [
        el('span', { text: '© ' + new Date().getFullYear() + ' ' + t('site_name') + '. All rights reserved.' + (t('footer_place') ? ' · ' + t('footer_place') : '') }),
        el('nav', { class: 'footer-legal', 'aria-label': 'Policies' }, [
          el('a', { href: '/terms', 'data-link': 'lnk_footer_terms', text: 'Terms of Use' }),
          el('a', { href: '/privacy', 'data-link': 'lnk_footer_privacy', text: 'Privacy & Cookies' }),
          el('a', { href: '/returns', 'data-link': 'lnk_footer_returns', text: 'Tickets, Returns & Refunds' })
        ])
      ])
    ]));
    applyLinkOverrides(s);
  }

  // Admin → Details: tapping a link on the live page and typing a new address
  // stores it under link_overrides ({"lnk_home_hero1": "https://…"}); every
  // element marked data-link picks its address up from here.
  function applyLinkOverrides(s) {
    var raw = s && s.link_overrides;
    if (!raw) return;
    var map;
    try { map = JSON.parse(raw); } catch (e) { return; }
    if (!map || typeof map !== 'object') return;
    document.querySelectorAll('[data-link]').forEach(function (a) {
      var k = a.getAttribute('data-link');
      if (map[k]) a.setAttribute('href', String(map[k]));
    });
  }

  // The event's flyers: its poster, plus the tickets and tables flyers when
  // it has them. Tapping a flyer goes where it says (event page, ticket site,
  // table booking).
  function flyersOf(ev) {
    var ticket = safeLink(ev.ticket_url), tables = safeLink(ev.tables_url);
    var out = [{ kind: 'main', id: ev.cover_media_id, href: '/events/' + ev.id }];
    if (ev.tickets_flyer_id) out.push({ kind: 'tickets', id: ev.tickets_flyer_id, href: ticket || '/events/' + ev.id, out: !!ticket, tag: t('flyer_tag_tickets') || 'Tickets' });
    if (ev.tables_flyer_id) out.push({ kind: 'tables', id: ev.tables_flyer_id, href: tables || '/events/' + ev.id, out: !!tables, tag: t('flyer_tag_tables') || 'Tables' });
    return out;
  }
  function flyerStrip(ev, thumb) {
    var flyers = flyersOf(ev);
    var strip = el('div', { class: 'flyer-strip' });
    flyers.forEach(function (f) {
      var a = el('a', { class: 'poster flyer ' + (f.id ? 'ph media' : 'empty'), href: f.href, 'aria-label': ev.title + (f.tag ? ': ' + f.tag : '') },
        f.id ? [] : [el('span', { text: ev.title })]);
      if (f.out) { a.target = '_blank'; a.rel = 'noopener'; a.setAttribute('data-ticket', ''); }
      if (f.id) a.style.backgroundImage = "url('" + mediaUrl(f.id, thumb) + "')";
      if (f.tag) a.appendChild(el('span', { class: 'flyer-tag', text: f.tag + (f.out ? ' →' : '') }));
      strip.appendChild(a);
    });
    var wrap = el('div', { class: 'flyers' + (flyers.length > 1 ? ' many' : '') }, [strip]);
    if (flyers.length > 1) {
      var dots = el('div', { class: 'flyer-dots', 'aria-hidden': 'true' }, flyers.map(function (f, i) { return el('span', { class: i ? '' : 'on' }); }));
      wrap.appendChild(dots);
      strip.addEventListener('scroll', function () {
        var i = Math.round(strip.scrollLeft / Math.max(1, strip.clientWidth));
        [].forEach.call(dots.children, function (d, j) { d.className = j === i ? 'on' : ''; });
      }, { passive: true });
    }
    return wrap;
  }
  // The event's own page: the full set of actions (tickets, pay, table, copy),
  // plus the date and venue the paywall shows.
  function eventButtons(ev, cls, ticketText) {
    return ticketActions({ url: ev.ticket_url, tablesUrl: ev.tables_url, eventId: ev.id, title: ev.title,
      onsite: ev.ticket_price_cents > 0, door: ev.door_options || '', photo: ev.cover_media_id,
      when: ev.starts_at ? fmtDay(ev.starts_at) + ' ' + fmtMonth(ev.starts_at) : '',
      dateLine: ev.starts_at ? fmtLong(ev.starts_at) : '', venue: ev.venue || '',
      tiers: ev.tiers || null,
      ticketText: ticketText, detail: true }, cls);
  }

  // ---------- event card ----------
  function eventCard(ev) {
    var upcoming = new Date(ev.starts_at) > new Date(Date.now() - 12 * 3600e3);
    return photoCard({
      url: upcoming ? ev.ticket_url : '', tablesUrl: upcoming ? ev.tables_url : '', eventId: ev.id, title: ev.title,
      onsite: upcoming && ev.ticket_price_cents > 0,
      when: fmtDay(ev.starts_at) + ' ' + fmtMonth(ev.starts_at), photo: ev.cover_media_id, link: '/events/' + ev.id,
      fallbackText: upcoming ? 'See details' : 'See photos',
      tags: [upcoming && safeLink(ev.ticket_url) ? { text: 'Tickets on sale', cls: 'new', ic: 'ticket' } : null],
      meta: [['clock', timeOf(ev.starts_at)], ['pin', ev.venue]],
      pill: fmtDay(ev.starts_at) + ' ' + fmtMonth(ev.starts_at)
    });
  }

  // ---------- lightbox ----------
  var lb, lbImg, lbCap, lbDl, lbShare, lbNote, lbItems = [], lbIndex = 0;
  var IC_DL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>';
  var IC_SHARE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8 15.8 6.2M8.2 13.2l7.6 4.6"/></svg>';
  function jpgUrl(id, download) { return '/media/' + encodeURIComponent(id) + '.jpg' + (download ? '?dl=1' : ''); }
  function photoPage(p) { return location.origin + '/gallery'; } // event pages close once the event ends
  // Share: the photo itself where the phone allows it (WhatsApp, Instagram,
  // etc.), otherwise a link to the event's page, otherwise copy the link.
  function sharePhoto() {
    var p = lbItems[lbIndex];
    if (!p) return;
    var title = p.event_title || t('site_name');
    var link = photoPage(p);
    function note(text) { lbNote.textContent = text; lbNote.hidden = false; setTimeout(function () { lbNote.hidden = true; }, 2500); }
    function shareLink() {
      if (navigator.share) return navigator.share({ title: title, text: title, url: link });
      if (navigator.clipboard) return navigator.clipboard.writeText(link).then(function () { note('Link copied'); });
      note(link);
      return Promise.resolve();
    }
    var go = (window.File && navigator.canShare)
      ? fetch(jpgUrl(p.id)).then(function (r) { return r.blob(); }).then(function (blob) {
        var file = new File([blob], 'RnB-Dancehall-Lovers-' + p.id + '.jpg', { type: 'image/jpeg' });
        if (navigator.canShare({ files: [file] })) return navigator.share({ files: [file], title: title, text: title + ' · ' + link });
        return shareLink();
      })
      : shareLink();
    go.catch(function (err) { if (!err || err.name !== 'AbortError') shareLink().catch(function () {}); });
  }
  function ensureLightbox() {
    if (lb) return;
    lbImg = el('img', { alt: '' });
    lbCap = el('figcaption');
    lb = el('div', { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Photo viewer' }, [
      el('figure', null, [lbImg, lbCap, el('div', { class: 'lb-actions' }, [
        lbDl = el('a', { class: 'lb-act', href: '#', download: '' }),
        lbShare = el('button', { class: 'lb-act', type: 'button', onclick: sharePhoto }),
        lbNote = el('span', { class: 'lb-note', hidden: true, 'aria-live': 'polite' })
      ])]),
      el('button', { class: 'lb-close', 'aria-label': 'Close', text: '×', onclick: closeLightbox }),
      el('button', { class: 'lb-prev', 'aria-label': 'Previous photo', text: '‹', onclick: function () { showLightbox(lbIndex - 1); } }),
      el('button', { class: 'lb-next', 'aria-label': 'Next photo', text: '›', onclick: function () { showLightbox(lbIndex + 1); } })
    ]);
    lb.addEventListener('click', function (e) { if (e.target === lb) closeLightbox(); });
    // Swipe left/right to move between photos on phones.
    var touchX = null;
    lb.addEventListener('touchstart', function (e) { touchX = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
    lb.addEventListener('touchend', function (e) {
      if (touchX === null) return;
      var dx = e.changedTouches[0].clientX - touchX;
      touchX = null;
      if (Math.abs(dx) > 50) showLightbox(lbIndex + (dx < 0 ? 1 : -1));
    }, { passive: true });
    document.addEventListener('keydown', function (e) {
      if (!lb.classList.contains('open')) return;
      if (e.key === 'Escape') closeLightbox();
      if (e.key === 'ArrowLeft') showLightbox(lbIndex - 1);
      if (e.key === 'ArrowRight') showLightbox(lbIndex + 1);
    });
    lbDl.innerHTML = IC_DL + '<span></span>';
    lbDl.querySelector('span').textContent = t('photo_download') || 'Download';
    lbShare.innerHTML = IC_SHARE + '<span></span>';
    lbShare.querySelector('span').textContent = t('photo_share') || 'Share';
    document.body.appendChild(lb);
  }
  function showLightbox(i) {
    if (!lbItems.length) return;
    lbIndex = (i + lbItems.length) % lbItems.length;
    var p = lbItems[lbIndex];
    lbImg.src = mediaUrl(p.id);
    lbDl.href = jpgUrl(p.id, true);
    lbDl.setAttribute('download', 'RnB-Dancehall-Lovers-' + p.id + '.jpg');
    lbImg.alt = p.caption || t('site_name') + ' photo';
    lbCap.textContent = [p.caption, p.event_title, (lbIndex + 1) + ' / ' + lbItems.length].filter(Boolean).join(' · ');
    // Load the next photo early so swiping feels instant.
    var next = lbItems[(lbIndex + 1) % lbItems.length];
    if (next) { var pre = new Image(); pre.src = mediaUrl(next.id); }
  }
  function openLightbox(items, i) {
    ensureLightbox();
    lbItems = items;
    showLightbox(i);
    lb.classList.add('open');
    document.body.style.overflow = 'hidden';
    lb.querySelector('.lb-close').focus();
  }
  function closeLightbox() {
    lb.classList.remove('open');
    document.body.style.overflow = '';
  }

  // Photo grid used by the gallery and event pages.
  function galleryItem(items, i) {
    var p = items[i];
    return el('button', { class: 'gallery-item', type: 'button', 'aria-label': 'Open photo' + (p.caption ? ': ' + p.caption : ''), onclick: function () { openLightbox(items, i); } }, [
      el('img', { src: mediaUrl(p.id, true), alt: p.caption || '', loading: 'lazy', width: p.width, height: p.height }),
      p.caption ? el('span', { class: 'gcap', text: p.caption }) : null
    ]);
  }

  // ---------- "Get event updates" (visitors share their contact, with consent) ----------
  var UPD_KEY = 'rnb-updates';
  function updState() { try { return JSON.parse(localStorage.getItem(UPD_KEY) || '{}'); } catch (e) { return {}; } }
  function setUpd(v) { try { localStorage.setItem(UPD_KEY, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  var updOpen = false;
  function openUpdates(force) {
    if (updOpen || EDIT) return;
    var st = updState();
    if (!force && (st.done || (st.later && Date.now() - st.later < 7 * 864e5))) return;
    updOpen = true;
    var msg = el('p', { class: 'upd-msg', role: 'status' });
    var name = el('input', { type: 'text', name: 'name', maxlength: '80', autocomplete: 'name', placeholder: 'Your name', required: true, 'aria-label': 'Your name' });
    var phone = el('input', { type: 'tel', name: 'phone', autocomplete: 'tel', placeholder: 'WhatsApp number, e.g. 0771 234 567', 'aria-label': 'WhatsApp number' });
    var email = el('input', { type: 'email', name: 'email', autocomplete: 'email', placeholder: 'Email (optional)', 'aria-label': 'Email' });
    var trap = el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', class: 'upd-trap', 'aria-hidden': 'true' });
    var consent = el('input', { type: 'checkbox', name: 'consent' });
    var picks = ['events', 'tickets', 'merch'].map(function (k) {
      return el('label', { class: 'upd-chip' }, [el('input', { type: 'checkbox', value: k, checked: true }), el('span', { text: { events: 'New events', tickets: 'Ticket drops', merch: 'Merch' }[k] })]);
    });
    var send = el('button', { type: 'submit', class: 'upd-send', text: 'Keep me posted' });
    function close(later) {
      if (later) setUpd({ later: Date.now() });
      box.classList.remove('show');
      setTimeout(function () { box.remove(); updOpen = false; }, 250);
    }
    var tsBox = el('div', { class: 'ts-box' });
    var form = el('form', { class: 'upd-form', novalidate: true }, [
      name, phone, email, trap,
      el('div', { class: 'upd-chips' }, picks),
      el('label', { class: 'upd-consent' }, [consent, el('span', { text: 'I agree to receive event news and offers from RnB Dancehall Lovers by WhatsApp or email. I can ask to stop at any time.' })]),
      tsBox, msg, send
    ]);
    var check = window.RnbCheck ? window.RnbCheck.attach(tsBox, 'signup') : null;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      msg.textContent = ''; msg.className = 'upd-msg';
      if (!name.value.trim()) { msg.textContent = 'Please add your name.'; name.focus(); return; }
      if (!phone.value.trim() && !email.value.trim()) { msg.textContent = 'Add a WhatsApp number or an email so we can reach you.'; phone.focus(); return; }
      if (!consent.checked) { msg.textContent = 'Please tick the box to agree to receive updates.'; return; }
      send.disabled = true; send.textContent = 'Saving…';
      (check ? check.token(6000) : Promise.resolve('')).then(function (t) {
        return fetch('/api/contacts', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: name.value, phone: phone.value, email: email.value, website: trap.value, consent: true, page: location.pathname, turnstile: t,
            interests: picks.map(function (p) { var i = p.querySelector('input'); return i.checked ? i.value : null; }).filter(Boolean) })
        });
      }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; }); })
        .then(function () {
          setUpd({ done: Date.now() });
          form.replaceWith(el('div', { class: 'upd-thanks' }, [el('b', { text: 'You’re on the list.' }), el('p', { text: 'We’ll let you know about the next event first.' })]));
          setTimeout(function () { close(false); }, 3500);
        })
        .catch(function (err) { msg.textContent = err.message; msg.className = 'upd-msg err'; send.disabled = false; send.textContent = 'Keep me posted'; if (check) check.reset(); });
    });
    var box = el('aside', { class: 'upd', role: 'dialog', 'aria-label': 'Get event updates' }, [
      el('button', { type: 'button', class: 'upd-x', 'aria-label': 'Not now', text: '×', onclick: function () { close(true); } }),
      el('p', { class: 'upd-kicker', text: 'Don’t miss the next one' }),
      el('h3', { text: 'Get event updates' }),
      el('p', { class: 'upd-sub', text: 'Line-ups, early tickets and merch drops, straight to your WhatsApp.' }),
      form
    ]);
    document.body.appendChild(box);
    requestAnimationFrame(function () { box.classList.add('show'); });
    setTimeout(function () { (force ? name : send).focus({ preventScroll: true }); }, 50);
  }
  // Ask once people have shown interest: after 25 seconds, or after reading most of a page.
  if (!EDIT && !/^\/admin/.test(location.pathname)) {
    setTimeout(function () { openUpdates(false); }, 25000);
    window.addEventListener('scroll', function onScroll() {
      var h = document.documentElement;
      if (h.scrollTop + window.innerHeight > h.scrollHeight * 0.65) { window.removeEventListener('scroll', onScroll); openUpdates(false); }
    }, { passive: true });
  }

  // ---------- Merch card (shop page and home page) ----------
  // A full-bleed photo card: tags on top, then name, details and a price pill
  // over a dark fade. The card itself links into the product's own sheet, where
  // the buy/pay actions live, so list cards don't carry a pay button.
  var MC_ICONS = {
    tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5"/>',
    size: '<path d="M4 7h16v10H4z"/><path d="M8 7v3M12 7v4M16 7v3"/>',
    truck: '<path d="M3 6h11v10H3z"/><path d="M14 9h4l3 3.5V16h-7z"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
    cal: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
    star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    pin: '<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'
  };
  function mcIcon(n) { var s = document.createElement('span'); s.className = 'mc-ic'; s.setAttribute('aria-hidden', 'true'); s.innerHTML = '<svg viewBox="0 0 24 24">' + MC_ICONS[n] + '</svg>'; return s; }
  var MC_CATS = { clothing: 'Clothing', headwear: 'Caps & hats', accessories: 'Accessories', drinkware: 'Cups & bottles' };
  function mcMoney(c) { var v = c / 100; return '$' + (v % 1 ? v.toFixed(2) : String(v)); }
  function merchCard(p, o) {
    o = o || {};
    var priced = p.price_cents > 0, sold = p.in_stock === false;
    var href = '/shop?item=' + p.id;
    var isNew = o.newest === p.id;
    // No button on the card: tapping it opens the product's own sheet (link
    // below), which holds the buy/pay actions.
    var link = el('a', { class: 'mcard-link', href: href, 'aria-label': p.name + ', ' + (priced ? mcMoney(p.price_cents) : 'price coming soon') + (sold ? ', sold out' : '') });
    if (o.onOpen) link.addEventListener('click', function (e) { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); o.onOpen(p); });
    var meta = [];
    if (p.category && MC_CATS[p.category]) meta.push(el('span', null, [mcIcon('tag'), MC_CATS[p.category]]));
    meta.push(el('span', null, [mcIcon('size'), p.sizes.length ? p.sizes.join(' · ') : 'One size']));
    if (o.delivery) meta.push(el('span', null, [mcIcon('truck'), o.delivery]));
    return el('article', { class: 'mcard' + (sold ? ' is-sold' : '') + (p.photo_ids.length ? '' : ' no-photo') }, [
      p.photo_ids.length ? el('div', { class: 'mcard-img', style: "background-image:url('" + mediaUrl(p.photo_ids[0], true) + "')" })
        : el('div', { class: 'mcard-img empty', 'aria-hidden': 'true' }, [el('span', { text: p.name })]),
      el('div', { class: 'mcard-tags' }, [
        sold ? el('span', { class: 'mtag sold', text: 'Sold out' }) : isNew ? el('span', { class: 'mtag new', text: 'New drop' }) : null
      ]),
      el('div', { class: 'mcard-body' }, [
        el('h3', { text: p.name }),
        el('div', { class: 'mcard-meta' }, meta),
        el('div', { class: 'mcard-foot' }, [
          el('span', { class: 'mcard-price' + (priced ? '' : ' soon') }, priced ? [mcMoney(p.price_cents)] : [biEl('clock'), el('span', { class: 'mp-long', text: 'Price\u00a0' }), 'soon'])
        ])
      ]),
      link
    ]);
  }

  // Ticket and event cards in the same style as the merch cards: the photo or
  // flyer fills the card; tickets in a white button, tables and copy-link as
  // small glass buttons; tapping anywhere else opens the event.
  function photoCard(o) {
    var acts = ticketActions(o);
    var primary = acts[0] && acts[0].hasAttribute('data-ticket') && /btn-primary/.test(acts[0].className) ? acts.shift() : null;
    if (primary) { primary.className = 'mcard-btn'; }
    else if (o.link) primary = el('a', { class: 'mcard-btn', href: o.link, text: o.fallbackText || 'See details' });
    acts.forEach(function (b) { b.className = 'mcard-chip' + (/btn-pay/.test(b.className) ? ' btn-pay' : '') + (/btn-copy/.test(b.className) ? ' btn-copy' : ''); });
    var bg = o.bg || el('div', { class: 'mcard-img empty', 'aria-hidden': 'true' }, [el('span', { text: o.title })]);
    if (o.photo) bg = el('div', { class: 'mcard-img', style: "background-image:url('" + mediaUrl(o.photo, true) + "')" });
    var meta = (o.meta || []).filter(function (m) { return m && m[1]; }).map(function (m) { return el('span', null, [mcIcon(m[0]), m[1]]); });
    return el('article', { class: 'mcard ecard' + (o.cls ? ' ' + o.cls : '') }, [
      bg,
      el('div', { class: 'mcard-tags' }, (o.tags || []).filter(Boolean).map(function (tg) { return el('span', { class: 'mtag' + (tg.cls ? ' ' + tg.cls : '') }, [tg.ic ? biEl(tg.ic) : null, tg.text]); })),
      el('div', { class: 'mcard-body' }, [
        el('h3', { text: o.title }),
        meta.length ? el('div', { class: 'mcard-meta' }, meta) : null,
        el('div', { class: 'mcard-foot' }, [o.pill ? el('span', { class: 'mcard-price', text: o.pill }) : null, primary]),
        acts.length ? el('div', { class: 'mcard-chips' }, acts) : null
      ]),
      o.link ? el('a', { class: 'mcard-link', href: o.link, 'aria-label': o.title + ': event details' }) : null
    ]);
  }
  function timeOf(iso) {
    try { return new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Harare' }).format(new Date(iso)); } catch (e) { return ''; }
  }

  // ---------- Opening the ticket site ----------
  // Tickets are sold on Megaticket and the other ticket sites. A link to one of
  // them opens in a window on this site so the buyer never has to leave; a link
  // to any other site opens as usual. Paying on this site's own checkout is the
  // "Pay" button (the paywall further down).
  var TK_KEY = 'rnb-ticket-buyer';
  var TICKET_HOSTS = /megaticket|quicket|computicket|webtickets|tixafrica|eventbrite|howler|sahwigate|ticketpro|ticketbox/i;
  function isTicketLink(a) {
    if (!a || !a.href || a.hasAttribute('data-no-gate')) return false;
    if (a.hasAttribute('data-ticket')) return true;
    try { var u = new URL(a.href, location.href); return u.host !== location.host && TICKET_HOSTS.test(u.host); } catch (e) { return false; }
  }
  function goTo(href) {
    var w = window.open(href, '_blank');
    if (w) { try { w.opener = null; } catch (e) { /* cross-origin */ } } else location.href = href;
  }
  function phoneOk(v) {
    var p = String(v || '').replace(/[\s()-]/g, '');
    if (/^\+?263/.test(p)) p = '0' + p.replace(/^\+?263/, '');
    return /^07\d{8}$/.test(p) || /^\+\d{8,15}$/.test(p);
  }
  var sitePhone = '077 167 4200';

  // A ticket link goes straight to the ticket window (no details form first).
  function openReady(href) {
    if (isTicketSite(href)) openTicketWindow(href);
    else goTo(href);
  }

  // ---------- Ticket window ----------
  // The ticket site (Megaticket and the other known ticket sites) opens in a
  // window on this site: people pick their tickets and pay there (EcoCash,
  // InnBucks, card…) without leaving. The server first checks that the ticket
  // site allows being shown inside another site; when it doesn't, the window
  // offers a button that opens it in a new tab instead.
  function isTicketSite(href) {
    try { var u = new URL(href, location.href); return u.protocol === 'https:' && u.host !== location.host && TICKET_HOSTS.test(u.host); } catch (e) { return false; }
  }
  var LOCK = '<svg viewBox="0 0 24 24"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>';
  var twOpen = false;
  function openTicketWindow(href) {
    if (twOpen) return;
    twOpen = true;
    var u = new URL(href, location.href);
    var host = u.host.replace(/^www\./, '');
    var label = /megaticket/i.test(host) ? 'Megaticket' : /sahwigate/i.test(host) ? 'Sahwigate' : host;
    var loads = 0;
    var lock = el('span', { class: 'tw-lock', 'aria-hidden': 'true' });
    lock.innerHTML = LOCK;
    var newTab = el('a', { class: 'tw-open', href: u.href, target: '_blank', rel: 'noopener', 'data-no-gate': '', text: 'New tab ↗', title: 'Open ' + label + ' in a new tab' });
    var body = el('div', { class: 'tw-body' }, [
      el('div', { class: 'tw-load', role: 'status' }, [el('span', { class: 'tw-spin', 'aria-hidden': 'true' }), 'Opening ' + label + '…'])
    ]);
    var box = el('div', { class: 'tw-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Tickets on ' + label }, [
      el('div', { class: 'tw-bar' }, [
        lock,
        el('div', { class: 'tw-title' }, [el('b', { text: 'Tickets · ' + label }), el('small', { text: 'Secure checkout on ' + host })]),
        newTab,
        el('button', { type: 'button', class: 'tw-x', 'aria-label': 'Close tickets', text: '×', onclick: function () { close(true); } })
      ]),
      body,
      el('p', { class: 'tw-foot' }, ['You’re buying on ' + label + ', the official ticket seller. Payment page not showing? ',
        el('a', { href: u.href, target: '_blank', rel: 'noopener', 'data-no-gate': '', text: 'Open it in a new tab' }), '.'])
    ]);
    var bg = el('div', { class: 'tw-bg' });
    var wrapEl = el('div', { class: 'tw-wrap' }, [bg, box]);
    function onKey(e) { if (e.key === 'Escape') close(true); }
    function onPop() { close(false); }
    function close(fromButton) {
      if (!twOpen) return;
      twOpen = false;
      window.removeEventListener('popstate', onPop);
      document.removeEventListener('keydown', onKey);
      // Take back the history step added on opening, unless the ticket site
      // has moved on to other pages (then "back" would move inside it).
      if (fromButton && loads <= 1 && history.state && history.state.rnbTickets) history.back();
      wrapEl.classList.remove('show');
      document.body.style.overflow = '';
      setTimeout(function () { wrapEl.remove(); }, 220);
    }
    bg.addEventListener('click', function () { close(true); });
    document.addEventListener('keydown', onKey);
    // The phone's back button closes the window instead of leaving the site.
    try { history.pushState({ rnbTickets: true }, ''); window.addEventListener('popstate', onPop); } catch (e) { /* old browser */ }
    document.body.appendChild(wrapEl);
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(function () { wrapEl.classList.add('show'); });

    function fallback() {
      body.textContent = '';
      body.appendChild(el('div', { class: 'tw-fall' }, [
        el('b', { text: label + ' opens in a new tab' }),
        el('p', { text: 'This ticket site can’t be shown inside our website. Tap below to choose your tickets and pay there.' }),
        el('a', { class: 'btn btn-primary', href: u.href, target: '_blank', rel: 'noopener', 'data-no-gate': '', text: 'Continue to ' + label + ' →', onclick: function () { setTimeout(function () { close(true); }, 150); } })
      ]));
    }
    api('/api/ticket-frame?url=' + encodeURIComponent(u.href)).then(function (r) {
      if (!twOpen) return;
      if (!r || !r.frame) return fallback();
      var frame = el('iframe', { class: 'tw-frame', src: u.href, title: 'Tickets on ' + label, allow: 'clipboard-write', referrerpolicy: 'strict-origin-when-cross-origin' });
      frame.addEventListener('load', function () { loads += 1; body.classList.add('ready'); });
      body.appendChild(frame);
    }).catch(fallback);
  }

  // ---------- Ticket buttons: tickets, tables, copy link ----------
  // A shared link points at this website (not straight at the ticket site), so
  // whoever opens it still goes through the quick details step first.
  function shareLinkFor(o) {
    if (o.eventId) return location.origin + '/events/' + o.eventId + '?tickets=1';
    return location.origin + '/?tickets=' + encodeURIComponent(o.card || '1') + '#tickets';
  }
  function copyText(text, btn) {
    var label = btn.textContent;
    var done = function () { btn.textContent = 'Link copied!'; btn.classList.add('copied'); setTimeout(function () { btn.textContent = label; btn.classList.remove('copied'); }, 2200); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, function () { RnbUI.copyBox('Copy this link', text); });
    else RnbUI.copyBox('Copy this link', text);
  }
  function tableLink(o) {
    var mine = safeLink(o.tablesUrl);
    if (mine) return { href: mine, ticket: true };
    // No table booking page yet: book on WhatsApp with the business number.
    var digits = String(sitePhone).replace(/\D/g, '').replace(/^0/, '263');
    var msg = 'Hi! How much is each table for ' + (o.title || t('site_name')) + (o.when ? ' on ' + o.when : '') + '?';
    return { href: 'https://wa.me/' + digits + '?text=' + encodeURIComponent(msg), ticket: false };
  }
  function ticketActions(o, cls) {
    var out = [];
    var ticket = safeLink(o.url);
    var onsite = !!o.onsite;
    // Tickets sold on this site: the admin prints codes, the buyer pays here
    // and gets a QR code and barcode for the door. This is the main button
    // whenever the event sells tickets here; an outside ticket link becomes
    // the second choice.
    var tiered = !!(o.tiers && o.tiers.length);
    if (onsite && !tiered) {
      var buy = el('button', { type: 'button', class: 'btn btn-primary btn-buy ' + (cls || ''), 'data-ticket': '', text: o.buyText || 'Checkout', 'aria-label': 'Checkout for tickets to ' + (o.title || t('site_name')) });
      buy.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); openTicketSale(o); });
      out.push(buy);
    }
    // "Get Tickets" never leaves the site: it opens the package picker
    // (openTicketTiers). Online checkout is deactivated for now, every card
    // offers Pay in cash, Book a Table and Copy link. Ticket cards without an
    // event behind them (the settings' ticket1/ticket2) keep the outside link.
    if (ticket && !o.eventId) out.push(el('a', { class: 'btn ' + (onsite ? 'btn-outline' : 'btn-primary') + ' ' + (cls || ''), href: ticket, target: '_blank', rel: 'noopener', 'data-ticket': '', text: o.ticketText || t('ticket_btn') || 'Get Tickets' }));
    else if (ticket || tiered || o.eventId) {
      var gt = el('button', { type: 'button', class: 'btn ' + (onsite && !tiered ? 'btn-outline' : 'btn-primary') + ' ' + (cls || ''), 'data-ticket': '', text: o.ticketText || t('ticket_btn') || 'Get Tickets', 'aria-label': 'Get tickets to ' + (o.title || t('site_name')) });
      gt.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); openTicketTiers(o); });
      out.push(gt);
    }
    // Physical tickets sold at the venue/stockists: the buyer picks an option
    // and WhatsApp opens with a ready-made message (openDoorSale below).
    if (o.detail && o.door) {
      var door = el('button', { type: 'button', class: 'btn btn-outline ' + (cls || ''), text: o.doorText || 'Pay cash in person', 'aria-label': 'Buy physical tickets for ' + (o.title || t('site_name')) });
      door.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); openDoorSale(o); });
      out.push(door);
    }
    // List cards keep it simple: the poster, the date and one "Get Tickets"
    // button. The extra actions (pay, book a table, copy the link) belong on
    // the event's own page, so they only appear when the caller asks for the
    // full set with o.detail.
    if (!o.detail) return out;
    if (ticket || safeLink(o.tablesUrl)) {
      var tb = tableLink(o);
      var a = el('a', { class: 'btn btn-orange ' + (cls || ''), href: tb.href, target: '_blank', rel: 'noopener', text: t('tables_btn') || 'Book a Table' });
      if (tb.ticket) a.setAttribute('data-ticket', '');
      out.push(a);
    }
    if (ticket) {
      var share = el('button', { type: 'button', class: 'btn btn-outline btn-copy ' + (cls || ''), text: 'Copy link', 'aria-label': 'Copy a link to share these tickets' });
      share.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        var link = shareLinkFor(o);
        // Phones: the share sheet (WhatsApp, Instagram…); computers: copy.
        if (navigator.share && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
          navigator.share({ title: o.title || t('site_name'), text: (o.title || t('site_name')) + ': get your tickets', url: link }).catch(function () {});
        } else copyText(link, share);
      });
      out.push(share);
    }
    return out;
  }

  // ---------- "Pay": our own ticket checkout ----------
  // Tapping "Pay" keeps the buyer on this website instead of sending them to
  // the ticket site: an order summary, how they want to pay (EcoCash, O'mari,
  // InnBucks, OneMoney, ZimSwitch or Visa / Mastercard) and their details, then
  // a Thank-you slip in the same style as the app's. Ticket money is collected
  // by our ticket partner, so the last step confirms on WhatsApp - it never
  // says a payment went through by itself.
  var pwOpen = false, payCfg = null;
  // Real brand artwork, the same files the app ships (public/pay/*). OneMoney
  // has no official artwork, so it shows as letters.
  var PAY_LOGOS = { ecocash: ['/pay/ecocash.svg'], innbucks: ['/pay/innbucks.svg'], omari: ['/pay/omari.webp'], zimswitch: ['/pay/zimswitch.svg'], card: ['/pay/visa.svg', '/pay/mastercard.webp'], onemoney: [] };
  var PAY_METHODS = [
    { id: 'card', name: 'Visa / Mastercard', kind: 'card', hint: 'You type your card on the secure payment page' }
  ];
  function payIcon(id) {
    var b = el('span', { class: 'ckx-badge', 'aria-hidden': 'true' });
    var files = PAY_LOGOS[id] || [];
    if (files.length) files.forEach(function (f) { b.appendChild(el('img', { src: f, alt: '', loading: 'lazy', decoding: 'async' })); });
    else b.appendChild(el('span', { class: 'bx', text: id === 'onemoney' ? '1M' : id.slice(0, 2).toUpperCase() }));
    return b;
  }
  function checkIc() {
    var s = el('span', { class: 'ckx-ic', 'aria-hidden': 'true' });
    s.innerHTML = '<svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
    return s;
  }
  function loadPayCfg() {
    if (payCfg) return Promise.resolve(payCfg);
    function json(path) { return fetch(path, { headers: { Accept: 'application/json' } }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }); }
    // The shop carries the payment methods the site offers; the settings carry
    // the business WhatsApp number to confirm the payment on.
    return Promise.all([json('/api/shop'), json('/api/settings')]).then(function (res) {
      var list = ((res[0] || {}).pay_methods || []).filter(function (m) { return m && m.id && m.name; });
      payCfg = { methods: list.length ? list : PAY_METHODS, phone: (res[1] || {}).phone || sitePhone };
      return payCfg;
    });
  }
  function waLink(phone, text) {
    return 'https://wa.me/' + String(phone || sitePhone).replace(/\D/g, '').replace(/^0/, '263') + '?text=' + encodeURIComponent(text);
  }
  // QR + barcode for issued tickets, from the vendored libs, loaded once,
  // only when a buyer actually gets codes.
  var tkLibs = null;
  function ticketLibs() {
    if (tkLibs) return tkLibs;
    function one(src) {
      return new Promise(function (resolve) {
        var s = document.createElement('script');
        s.src = src; s.onload = resolve; s.onerror = resolve;
        document.head.appendChild(s);
      });
    }
    tkLibs = Promise.all([one('/js/qrcode.js'), one('/js/vendor/JsBarcode.all.min.js')]);
    return tkLibs;
  }
  // The QR on a ticket opens its public check page (/ticket/CODE) so anyone
  // scanning it sees the status; the barcode stays the raw code for door
  // scanners that type it into the check box.
  function ticketCheckUrl(code) { return location.origin + '/ticket/' + encodeURIComponent(code); }
  function qrImg(code) {
    try {
      if (!window.qrcode) return null;
      var q = window.qrcode(0, 'M');
      q.addData(code); q.make();
      var img = el('img', { class: 'tk-qr', alt: 'QR code for ticket ' + code });
      img.src = q.createDataURL(5, 2);
      return img;
    } catch (e) { return null; }
  }
  function barcodeSvg(code) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'tk-barcode');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Barcode for ticket ' + code);
    try { if (window.JsBarcode) window.JsBarcode(svg, code, { format: 'CODE128', displayValue: false, margin: 0, height: 48, width: 1.8 }); } catch (e) { /* no barcode */ }
    return svg;
  }

  function openPaywall(o, ord) {
    if (pwOpen || EDIT) return;
    pwOpen = true;
    o = o || {};
    var when = o.dateLine || o.when || '';
    var qty = 1, method = o.method || 'card';
    var timerId = null;
    // Merchandise (the shop) reuses this same checkout: the order comes in as
    // bag lines priced in cents, plus the delivery address. Tickets use the
    // event's own Megaticket tiers instead.
    var isMerch = o.mode === 'merch';
    var isReserve = !!o.reserve; // shop item with no price yet: reserve, pay later
    var merchCents = isMerch ? (Number(o.totalCents) || 0) : 0;
    // A price for the tickets when one is known (the event page sends the
    // Megaticket tiers); otherwise the amount shows as a dash.
    var priceNum = 0, cur = 'USD';
    if (o.tiers && o.tiers.length) {
      var t0 = o.tiers.filter(function (x) { return x && !x.sold_out && isFinite(Number(x.price)); })[0] || o.tiers[0];
      if (t0) { priceNum = Number(t0.price) || 0; cur = t0.currency || 'USD'; }
    }
    function money(n) {
      var v = Number(n) || 0;
      if (isMerch) { v = v / 100; return '$' + (v % 1 ? v.toFixed(2) : String(v)); }
      return (cur === 'USD' ? '$' : cur === 'ZAR' ? 'R' : cur === 'GBP' ? '£' : '') + (v % 1 ? v.toFixed(2) : String(v));
    }
    var msg = el('p', { class: 'upd-msg', role: 'status' });
    var where = [o.title, when, o.venue].filter(Boolean).join(' · ');
    var bg = el('div', { class: 'tk-bg' });
    var box = el('div', { class: 'tk-box tk-box-ck', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'pwTitle' });
    var wrapEl = el('div', { class: 'tk-wrap' }, [bg, box]);
    var tkPoll = null, saleInfo = null;
    function xBtn() { return el('button', { type: 'button', class: 'upd-x', 'aria-label': 'Close', text: '×', onclick: close }); }
    function close() {
      if (timerId) { clearInterval(timerId); timerId = null; }
      if (tkPoll) { clearTimeout(tkPoll); tkPoll = null; }
      wrapEl.classList.remove('show');
      document.body.style.overflow = '';
      document.removeEventListener('keydown', onKey);
      setTimeout(function () { wrapEl.remove(); pwOpen = false; }, 220);
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    function stamp() {
      try {
        return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
      } catch (e) { return new Date().toISOString().slice(0, 16).replace('T', ' '); }
    }
    function ticketRef() {
      var s = String(o.title || 'RNB') + '|' + qty;
      var h = 0;
      for (var i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
      return String(h % 100000000).padStart(8, '0') + String(Date.now() % 1000).padStart(3, '0');
    }
    function fieldEl(label, input) { return el('label', { class: 'ckx-field' }, [el('span', { text: label }), input]); }
    function iconSpan(markup, cls) { var s = el('span', { class: cls || null, 'aria-hidden': 'true' }); s.innerHTML = markup; return s; }
    // The checkout: the reference's two-column design - the brand bar, your
    // ticket, how you pay and your details on the left; a live card preview and
    // the order summary on the right, one black Pay button - rebranded with our
    // own colours. The details are collected exactly as before.
    function checkout(cfg) {
      var LOCK_SVG = '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
      var SHIELD_SVG = '<svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6l8-3z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg>';
      var INFO_SVG = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>';

      var name = el('input', { class: 'ckx-input', type: 'text', name: 'name', maxlength: '80', autocomplete: 'name', required: true, placeholder: 'e.g. Tariro Moyo' });
      var phone = el('input', { class: 'ckx-input', type: 'tel', name: 'phone', autocomplete: 'tel', required: true, placeholder: '0771 234 567' });
      var email = el('input', { class: 'ckx-input', type: 'email', name: 'email', autocomplete: 'email', placeholder: 'you@example.com' });
      // Merch orders need somewhere to deliver to; tickets do not.
      var city = el('input', { class: 'ckx-input', type: 'text', name: 'city', autocomplete: 'address-level2', maxlength: '100', placeholder: 'Harare' });
      var addr = el('textarea', { class: 'ckx-input ckx-area', name: 'address', autocomplete: 'street-address', rows: '2', maxlength: '500', placeholder: 'House number, street, suburb' });
      var note = el('input', { class: 'ckx-input', type: 'text', name: 'note', maxlength: '500', placeholder: 'e.g. call before delivering' });
      if (o.saved) {
        if (o.saved.name) name.value = o.saved.name;
        if (o.saved.phone) phone.value = o.saved.phone;
        if (o.saved.email) email.value = o.saved.email;
        if (o.saved.city) city.value = o.saved.city;
        if (o.saved.address) addr.value = o.saved.address;
      }
      fillFromVisitor().then(function (v) {
        if (!v) return;
        if (v.name && !name.value) name.value = v.name;
        if (v.phone && !phone.value) phone.value = v.phone;
        if (v.email && !email.value) email.value = v.email;
      });
      var trap = el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', class: 'upd-trap', 'aria-hidden': 'true' });
      var tsBox = el('div', { class: 'ts-box' });
      var check = window.RnbCheck ? window.RnbCheck.attach(tsBox, isMerch ? 'checkout' : 'tickets') : null;
      var methods = cfg.methods || PAY_METHODS;
      // The merch shop only offers the methods it is set up to collect (and none
      // at all when it takes orders without online payment). Tickets show all.
      if (isMerch) {
        var allowed = (o.methods || []).map(function (x) { return typeof x === 'string' ? x : x.id; });
        methods = o.online === false ? [] : methods.filter(function (m) { return allowed.indexOf(m.id) !== -1; });
      }
      // Nothing to collect now for a reservation: we confirm the price first.
      if (isReserve) methods = [];
      if (!methods.filter(function (m) { return m.id === method; }).length) method = methods[0] ? methods[0].id : 'card';
      function methodOf(id) { return methods.filter(function (m) { return m.id === id; })[0] || {}; }

      // The ticket tiers from the event page become the selectable plan cards.
      // With no tiers the price simply shows as a dash, exactly as before.
      var tierList = (o.tiers || []).filter(function (x) {
        return x && x.price !== undefined && x.price !== null && String(x.price) !== '' && isFinite(Number(x.price));
      });
      var selTier = tierList.filter(function (x) { return !x.sold_out; })[0] || tierList[0] || null;
      if (selTier) { priceNum = Number(selTier.price) || 0; cur = selTier.currency || cur; }

      // Top bar with the offer countdown (skipped when reduced motion is on).
      var mmEl = el('span', { class: 'ckx-box', text: '15' });
      var ssEl = el('span', { class: 'ckx-box', text: '00' });
      var secs = 899;
      function pad2(n) { return (n < 10 ? '0' : '') + n; }
      function drawTimer() { mmEl.textContent = pad2(Math.floor(secs / 60)); ssEl.textContent = pad2(secs % 60); }
      drawTimer();
      var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!reduce) timerId = setInterval(function () { secs = secs > 0 ? secs - 1 : 899; drawTimer(); }, 1000);
      var topbar = el('div', { class: 'ckx-topbar' }, [
        el('div', { class: 'ckx-brand' }, [el('img', { class: 'ckx-logo', src: '/img/logo.png', alt: t('site_name') || 'Logo', width: '34', height: '34' })]),
        el('div', { class: 'ckx-timer' }, [
          el('span', { text: isMerch ? 'Held for you' : 'Tickets held for' }),
          el('div', { class: 'ckx-digits', role: 'timer', 'aria-label': 'Offer countdown' }, [mmEl, el('span', { class: 'ckx-colon', text: ':' }), ssEl])
        ])
      ]);
      var head = el('div', {}, [
        el('h1', { class: 'ckx-h1', text: o.title || t('site_name') || (isMerch ? 'Checkout' : 'Get your tickets') }),
        el('p', { class: 'ckx-sub', text: [when, o.venue].filter(Boolean).join(' · ') || (isMerch ? 'Where should we deliver your order?' : 'Choose your tickets and pay securely.') })
      ]);

      var planWrap = null, planBtns = [];
      if (tierList.length) {
        planWrap = el('div', { class: 'ckx-plans', role: 'group', 'aria-label': 'Choose a ticket' });
        tierList.forEach(function (t) {
          var b = el('button', { type: 'button', class: 'ckx-plan', 'aria-pressed': t === selTier ? 'true' : 'false' }, [
            el('span', { class: 'ckx-plan-row' }, [
              el('span', { class: 'ckx-plan-name', text: t.name || 'Ticket' }),
              t.sold_out ? el('span', { class: 'ckx-tag', text: 'Sold out' }) : null
            ]),
            el('span', { class: 'ckx-plan-price', text: money(Number(t.price) || 0) }),
            t.note ? el('span', { class: 'ckx-plan-note', text: t.note }) : null
          ]);
          if (t.sold_out) b.disabled = true;
          else b.addEventListener('click', function () {
            selTier = t; priceNum = Number(t.price) || 0; cur = t.currency || cur;
            planBtns.forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
            refresh();
          });
          planBtns.push(b);
          planWrap.appendChild(b);
        });
      }

      var qtyN = el('span', { class: 'qty-n', text: '1' });
      var qtyRow = el('div', { class: 'ckx-qty' }, [
        el('b', { text: 'How many tickets?' }),
        el('div', { class: 'shop-qty' }, [
          el('button', { type: 'button', 'aria-label': 'One less', text: '\u2212', onclick: function () { qty = Math.max(1, Math.min(20, qty - 1)); refresh(); } }),
          qtyN,
          el('button', { type: 'button', 'aria-label': 'One more', text: '+', onclick: function () { qty = Math.min(20, qty + 1); refresh(); } })
        ])
      ]);

      var secure = el('div', { class: 'ckx-secure' }, [
        iconSpan(SHIELD_SVG),
        el('div', {}, [
          el('b', { text: 'Your payment is secure with us' }),
          el('span', { text: 'We never share your details, and you are charged only once our team confirms your payment.' })
        ])
      ]);

      // A live ticket/receipt preview in exactly the style of the slip the buyer
      // receives after paying - so what they see here is what they get.
      function pvAmount() {
        if (isReserve) return o.priceText || 'POA';
        return isMerch ? money(merchCents) : (priceNum ? money(priceNum * qty) : (o.priceText || ''));
      }
      function buildPv() {
        var bought = isMerch ? (o.items || []) : [];
        var one = bought.length === 1 ? bought[0] : null;
        var count = bought.reduce(function (n, i) { return n + (i.qty || 1); }, 0);
        return receipt({
          photo: isMerch ? (one && one.photo) : slipPhoto,
          idLabel: isMerch ? 'ORDER ID' : 'TICKET ID',
          id: '',
          amountText: pvAmount() || '-',
          whenText: when || stamp(),
          payer: (name.value || '').trim() || 'Your name',
          payLine: methodOf(method).name || (methods.length ? '' : 'Pay cash on delivery'),
          code: 'RNB',
          // The slip names what is being bought: the event, or the item itself.
          title: isMerch ? (one ? one.name : count + ' items') : (o.title || t('site_name') || 'Your ticket'),
          sub: one ? [one.detail, one.about].filter(Boolean).join('. ') : isMerch ? 'Official RnB Dancehall Lovers merch' : [when, o.venue].filter(Boolean).join(' · ') || 'Review your tickets',
          items: one ? null : bought.map(function (i) { return { photo: i.photo, name: i.name, detail: i.detail, amount: i.price_cents ? money(i.price_cents * i.qty) : '' }; })
        });
      }
      // The event's own picture leads the ticket slip.
      var slipPhoto = o.photo ? (typeof o.photo === 'number' ? mediaUrl(o.photo, true) : o.photo) : '';
      var ticketPv = el('div', { class: 'ckx-pvwrap' }, [buildPv()]);
      if (!isMerch && !slipPhoto && o.eventId) {
        api('/api/events/' + o.eventId).then(function (r) {
          var ev = r.event || r, id = ev.cover_media_id || (ev.photo_ids || [])[0] || (ev.flyer_ids || [])[0];
          if (id) { slipPhoto = mediaUrl(id, true); refreshPv(); }
        }, function () { /* the slip still works without a picture */ });
      }
      function refreshPv() {
        ticketPv.textContent = '';
        ticketPv.appendChild(buildPv());
      }

      var opts = el('div', { class: 'ckx-methods', role: 'radiogroup', 'aria-label': 'Payment method' });
      var noteText = el('span');
      var noteBox = el('div', { class: 'ckx-methodnote' }, [iconSpan(INFO_SVG), noteText]);
      // No card boxes here on purpose: the card is typed on the payment company's own page.
      var cardGroup = el('div', { class: 'ckx-brands' }, [
        el('span', { text: 'We accept' }),
        el('img', { src: '/pay/visa.svg', alt: 'Visa', height: '18' }), el('img', { src: '/pay/mastercard.webp', alt: 'Mastercard', height: '22' }),
        el('span', { text: 'from any country' })
      ]);
      var detailFields = el('div', { class: 'ckx-fields' }, [
        fieldEl('Your name', name),
        fieldEl('WhatsApp number', phone),
        fieldEl('Email (optional)', email)
      ]);
      var deliveryFields = isMerch ? el('div', { class: 'ckx-fields' }, [
        fieldEl('City / town', city),
        fieldEl('Delivery address', addr),
        fieldEl('Note (optional)', note)
      ]) : null;

      var sumName = el('b');
      var sumQty = el('b');
      var sumMethod = el('b');
      var totalVal = el('strong');
      var sum = el('div', { class: 'ckx-sum' }, [
        el('div', { class: 'ckx-sum-head' }, [el('h2', { text: 'Order summary' }), el('span', { class: 'ckx-orderno', text: when || '' })])
      ]);
      if (isMerch) {
        (o.items || []).forEach(function (it) {
          sum.appendChild(el('div', { class: 'ckx-line' }, [
            el('span', { text: (it.name || 'Item') + (it.size ? ' · ' + it.size : '') + (it.qty > 1 ? ' × ' + it.qty : '') }),
            el('b', { text: isReserve ? (o.priceText || 'POA') : money((it.price_cents || 0) * (it.qty || 1)) })
          ]));
        });
        sum.appendChild(el('div', { class: 'ckx-line' }, [el('span', { text: 'Delivery' }), el('b', { text: 'Included' })]));
        sum.appendChild(el('div', { class: 'ckx-line' }, [el('span', { text: isReserve ? 'Price' : 'Pay with' }), sumMethod]));
      } else {
        sum.appendChild(el('div', { class: 'ckx-line' }, [el('span', { text: 'Ticket' }), sumName]));
        sum.appendChild(el('div', { class: 'ckx-line' }, [el('span', { text: 'Quantity' }), sumQty]));
        sum.appendChild(el('div', { class: 'ckx-line' }, [el('span', { text: 'Pay with' }), sumMethod]));
      }
      sum.appendChild(el('div', { class: 'ckx-dash' }));
      sum.appendChild(el('div', { class: 'ckx-due' }, [el('span', { text: 'Due today' }), totalVal]));

      var payLabel = el('span', { text: 'Checkout' });
      // Deactivated until the buyer's required details are in - for security the
      // button cannot be triggered before a name and a valid WhatsApp number exist.
      var payBtn = el('button', { type: 'submit', class: 'ckx-pay', disabled: true }, [iconSpan(LOCK_SVG), payLabel]);
      var cancelBtn = el('button', { type: 'button', class: 'ckx-cancel', text: 'Cancel', onclick: close });
      var fine = el('p', { class: 'ckx-fine' }, [checkIc(), ' You are charged only once our team confirms your payment. See our ', el('a', { href: '/privacy', target: '_blank', text: 'Privacy Policy' }), '.']);

      function payReady() { return !!name.value.trim() && phoneOk(phone.value); }
      function syncPay() { payBtn.disabled = !payReady(); }

      function refresh() {
        qtyN.textContent = String(qty);
        sumName.textContent = selTier ? (selTier.name || o.title || t('site_name')) : (o.title || t('site_name'));
        sumQty.textContent = String(qty);
        sumMethod.textContent = isReserve ? (o.priceText || 'To be confirmed') : (methodOf(method).name || (methods.length ? '' : 'Pay cash on delivery'));
        var total = pvAmount();
        totalVal.textContent = total || '-';
        payLabel.textContent = isReserve ? 'Reserve now' : (total ? 'Checkout · ' + total : 'Checkout');
        syncPay();
        // Keep the live ticket/order preview in step with the choices above.
        refreshPv();
      }
      function applyMethod() {
        var m = methodOf(method);
        var isCard = m.kind === 'card';
        noteText.textContent = isCard
          ? 'Next you go to the secure payment page to type your card. We never see your card number.'
          : (m.hint || 'Approve the payment on your phone when the prompt arrives.');
        cardGroup.hidden = !isCard;
        refresh();
      }
      function select(id) {
        method = id;
        Array.prototype.forEach.call(opts.children, function (x) { x.setAttribute('aria-checked', x.getAttribute('data-m') === id ? 'true' : 'false'); });
        applyMethod();
      }
      methods.forEach(function (m) {
        var b = el('button', { type: 'button', role: 'radio', class: 'ckx-method', 'data-m': m.id, 'aria-checked': m.id === method ? 'true' : 'false' }, [
          payIcon(m.id),
          el('span', { class: 'ckx-mn', text: m.name }),
          el('span', { class: 'ckx-ms', text: m.hint || 'Pay securely online' })
        ]);
        b.addEventListener('click', function () { select(m.id); });
        opts.appendChild(b);
      });

      function onDetailInput() {
        syncPay();
        var pb = ticketPv.querySelector('.rc-pay b');
        if (pb) pb.textContent = (name.value || '').trim() || 'Your name';
      }
      name.addEventListener('input', onDetailInput);
      phone.addEventListener('input', onDetailInput);

      var leftKids = [
        topbar,
        el('div', { class: 'ckx-section' }, [
          el('h2', { class: 'ckx-h2', text: 'Your details' }),
          detailFields
        ])
      ];
      if (deliveryFields) leftKids.push(el('div', { class: 'ckx-section' }, [el('h2', { class: 'ckx-h2', text: 'Delivery' }), deliveryFields]));
      leftKids.push(head);
      if (!isMerch) leftKids.push(planWrap, qtyRow);
      leftKids.push(secure);
      leftKids.push(el('div', { class: 'ckx-section' }, [
        el('h2', { class: 'ckx-h2', text: methods.length ? 'Pay with' : 'Finish your order' }),
        methods.length ? opts : el('div', { class: 'ckx-methodnote' }, [iconSpan(INFO_SVG), el('span', { text: 'Send your order and we’ll confirm the payment details with you on WhatsApp.' })]),
        methods.length ? noteBox : null,
        methods.length ? cardGroup : null,
        trap, tsBox
      ]));
      var useCredit = false, creditBtn = el('button', { type: 'button', class: 'btn btn-outline btn-block ckx-credit', hidden: true });
      var form = el('form', { class: 'ckx', novalidate: true, autocomplete: 'on' }, [
        el('div', { class: 'ckx-left' }, leftKids),
        el('div', { class: 'ckx-right' }, [
          ticketPv, sum,
          el('div', { class: 'ckx-actions' }, [msg, creditBtn, payBtn, cancelBtn, fine])
        ])
      ]);
      if (isMerch && !isReserve) myCredit().then(function (cents) {
        if (!(merchCents > 0) || cents < merchCents) return;
        creditBtn.textContent = 'Checkout with my credit (' + money(cents) + ')';
        creditBtn.hidden = false;
      });
      // Same checks as the pay button, only the way of paying differs.
      creditBtn.addEventListener('click', function () { useCredit = true; form.requestSubmit(); useCredit = false; });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        msg.textContent = '';
        if (!name.value.trim()) { msg.textContent = 'Please add your name.'; name.focus(); return; }
        if (!phoneOk(phone.value)) { msg.textContent = 'Please type a valid WhatsApp number, e.g. 0771 234 567.'; phone.focus(); return; }
        if (email.value.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { msg.textContent = 'Please check your email address, or leave it empty.'; email.focus(); return; }
        var m = methodOf(method);
        if (isMerch) {
          if (!city.value.trim()) { msg.textContent = 'Please add your city or town.'; city.focus(); return; }
          if (!addr.value.trim()) { msg.textContent = 'Please add your delivery address.'; addr.focus(); return; }
          submitOrder();
          return;
        }
        payBtn.disabled = true; payLabel.textContent = 'Working…';
        // Saved in the background; the buyer never waits for it and is never stopped by it.
        var body = { name: name.value, phone: phone.value, email: email.value, website: trap.value, consent: false, source: 'tickets', page: location.pathname, turnstile: check ? check.now() : '' };
        try { fetch('/api/contacts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true }).catch(function () {}); } catch (err) { /* old browser */ }
        try { localStorage.setItem(TK_KEY, JSON.stringify({ name: name.value.trim(), phone: phone.value.trim(), at: Date.now() })); } catch (err) { /* private mode */ }
        done(m, cfg, name.value.trim(), phone.value.trim());
      });
      // Merchandise: the same checkout, but the order goes to the shop's own
      // orders endpoint (delivery details and all), and the caller shows the
      // result (the shop's order status screen).
      function submitOrder() {
        payBtn.disabled = true; payLabel.textContent = 'Working…';
        var data = {
          name: name.value.trim(), phone: phone.value.trim(), email: email.value.trim(),
          city: city.value.trim(), address: addr.value.trim(), note: note.value.trim(),
          method: useCredit ? 'credit' : method, website: trap.value,
          items: (o.items || []).map(function (it) { return { product_id: it.product_id, size: it.size, qty: it.qty }; })
        };
        if (isReserve) data.reserve = true;
        (check ? check.token(8000) : Promise.resolve('')).then(function (tk) {
          data.turnstile = tk;
          return fetch('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(data) });
        }).then(function (r) {
          return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; });
        }).then(function (order) {
          try { localStorage.setItem(TK_KEY, JSON.stringify({ name: data.name, phone: data.phone, at: Date.now() })); } catch (err) { /* private mode */ }
          if (check) check.reset();
          if (goPay(order)) return;
          if (o.onOrder) { close(); o.onOrder(order); return; }
          orderDone(order);
        }).catch(function (err) {
          msg.textContent = err.message;
          if (check) check.reset();
          payBtn.disabled = false;
          refresh();
        });
      }
      // A fallback slip when the caller does not take over the result.
      function orderDone(order) {
        var amount = money(order.total_cents);
        box.textContent = '';
        box.classList.remove('tk-box-ck');
        box.classList.add('tk-box-wide');
        box.appendChild(xBtn());
        box.appendChild(receipt({
          idLabel: 'ORDER ID', id: order.ref, amountText: amount, whenText: stamp(order.created_at),
          payer: order.name, payLine: order.method_name || 'We’ll confirm on WhatsApp', code: order.ref,
          title: 'Order received', sub: 'We’ll deliver within 14 days. Use ' + order.ref + ' as your payment reference.'
        }));
        box.appendChild(el('button', { type: 'button', class: 'btn btn-outline btn-block', text: 'Close', onclick: close }));
      }
      applyMethod();
      box.textContent = '';
      box.classList.remove('tk-box-wide');
      box.appendChild(xBtn());
      box.appendChild(form);
      setTimeout(function () { name.focus({ preventScroll: true }); }, 40);
    }
    // The Thank-you slip, in the same style as the app's ticket receipt.
    function done(m, cfg, buyerName, buyerPhone) {
      var id = ticketRef();
      var amount = priceNum ? money(priceNum * qty) : (o.priceText || '');
      var text = 'Hi! I’d like to pay for ' + qty + (qty === 1 ? ' ticket' : ' tickets') + ' to ' + (o.title || 'your event') + (when ? ' on ' + when : '') + ' by ' + (m.name || 'mobile money') + '. My name is ' + buyerName + '. My ticket ID is ' + id + '.';
      box.textContent = '';
      box.classList.remove('tk-box-ck');
      box.classList.add('tk-box-wide');
      box.appendChild(xBtn());
      box.appendChild(receipt({
        idLabel: 'TICKET ID', id: id,
        amountText: amount,
        whenText: stamp(),
        payer: buyerName,
        payLine: m.name || buyerPhone,
        code: id,
        title: 'Thank you!',
        sub: 'Your ticket has been issued successfully'
      }));
      box.appendChild(el('p', { class: 'pw-note', text: 'Tap below to confirm your ' + (m.name || 'mobile money') + ' payment and we’ll send your entry on WhatsApp.' }));
      var go = el('a', { class: 'btn btn-dark btn-block', href: waLink(cfg.phone, text), target: '_blank', rel: 'noopener', text: 'Confirm on WhatsApp' });
      box.appendChild(go);
      box.appendChild(el('p', { class: 'pw-ref', text: 'Keep ticket ID ' + id + '. Quote it if you contact us about these tickets.' }));
      box.appendChild(el('button', { type: 'button', class: 'btn btn-outline btn-block', text: 'Close', onclick: close }));
      setTimeout(function () { go.focus({ preventScroll: true }); }, 40);
    }
    loadPayCfg().then(checkout, function () { checkout({ methods: PAY_METHODS, phone: sitePhone }); });
    bg.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(wrapEl);
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(function () { wrapEl.classList.add('show'); });
  }

  // ---------- Tickets sold on this site ----------
  // When the admin puts a price on an event (Admin → Tickets), "Buy tickets"
  // sells real codes from the printed batches: the buyer picks how many and
  // how to pay (Paynow or cash at the door), and each code comes back as a QR
  // code and a barcode for the door.
  function tkSheet(onClose) {
    var timers = [];
    var bg = el('div', { class: 'tk-bg' });
    var box = el('div', { class: 'tk-box tk-box-wide', role: 'dialog', 'aria-modal': 'true' });
    var wrapEl = el('div', { class: 'tk-wrap' }, [bg, box]);
    function onKey(e) { if (e.key === 'Escape') close(); }
    function close() {
      timers.forEach(clearTimeout);
      wrapEl.classList.remove('show');
      document.body.style.overflow = '';
      document.removeEventListener('keydown', onKey);
      if (onClose) onClose();
      setTimeout(function () { wrapEl.remove(); pwOpen = false; }, 220);
    }
    return {
      wrap: wrapEl, box: box, close: close,
      x: function () { return el('button', { type: 'button', class: 'upd-x', 'aria-label': 'Close', text: '×', onclick: close }); },
      later: function (fn, ms) { var id = setTimeout(fn, ms); timers.push(id); return id; },
      open: function () {
        document.addEventListener('keydown', onKey);
        bg.addEventListener('click', close);
        document.body.appendChild(wrapEl);
        document.body.style.overflow = 'hidden';
        requestAnimationFrame(function () { wrapEl.classList.add('show'); });
      }
    };
  }
  function tkDollars(cents) { var v = (Number(cents) || 0) / 100; return '$' + (v % 1 ? v.toFixed(2) : String(v)); }
  var TK_TICKET_WORDS = { available: 'Valid', reserved: 'Held', sold: 'Sold', used: 'Checked in', void: 'Void' };

  function openTicketSale(o) {
    if (pwOpen || EDIT || !o || !o.eventId) return;
    pwOpen = true;
    var sh = tkSheet();
    sh.box.appendChild(sh.x());
    sh.box.appendChild(el('h3', { class: 'display', text: o.title || 'Tickets' }));
    sh.box.appendChild(el('p', { class: 'upd-msg', text: 'Checking what is left…' }));
    sh.open();
    api('/api/tickets/event/' + o.eventId).then(function (info) {
      sh.box.textContent = '';
      sh.box.appendChild(sh.x());
      if (!info.on_sale || !(info.available > 0)) {
        sh.box.appendChild(el('h3', { class: 'display', text: 'Sold out' }));
        sh.box.appendChild(el('p', { class: 'pw-note', text: info.on_sale ? 'Sorry, tickets for this event just sold out.' : 'Tickets for this event are not on sale here.' }));
        sh.box.appendChild(el('button', { type: 'button', class: 'btn btn-outline btn-block', text: 'Close', onclick: sh.close }));
        return;
      }
      saleForm(info);
    }, function () {
      sh.box.textContent = '';
      sh.box.appendChild(sh.x());
      sh.box.appendChild(el('p', { class: 'upd-msg', text: 'We couldn’t check the tickets just now. Please close this and try again.' }));
      sh.box.appendChild(el('button', { type: 'button', class: 'btn btn-outline btn-block', text: 'Close', onclick: sh.close }));
    });

    function saleForm(info) {
      var ev = info.event || {};
      var tiers = (info.tiers || []).filter(function (x) { return x && !x.sold_out; });
      var allTiers = info.tiers || [];
      var selTier = tiers[0] || allTiers[0] || null;
      function tierMax() { return selTier ? Math.max(0, Math.min(info.max_per_order || 10, Math.floor((selTier.left || 0) / (selTier.qty || 1)))) : 0; }
      var maxQty = selTier ? Math.max(1, tierMax()) : Math.max(1, Math.min(info.max_per_order || 10, info.available));
      var qty = 1;
      var unitCents = function () { return selTier ? selTier.price_cents : info.price_cents; };
      var methods = info.methods && info.methods.length ? info.methods : [{ id: 'cash', name: 'Cash' }];
      var method = (methods.filter(function (m) { return m.id === 'card'; })[0] || methods[0]).id;
      var when = ev.starts_at ? fmtLong(ev.starts_at) : (o.dateLine || o.when || '');

      var qtyN = el('span', { class: 'qty-n', text: '1' });
      var totalEl = el('b');
      var msg = el('p', { class: 'upd-msg', role: 'status' });
      var name = el('input', { class: 'ckx-input', type: 'text', name: 'name', maxlength: '80', autocomplete: 'name', required: true, placeholder: 'e.g. Tariro Moyo' });
      var phone = el('input', { class: 'ckx-input', type: 'tel', name: 'phone', autocomplete: 'tel', required: true, placeholder: '0771 234 567' });
      var email = el('input', { class: 'ckx-input', type: 'email', name: 'email', autocomplete: 'email', placeholder: 'you@example.com' });
      var trap = el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', class: 'upd-trap', 'aria-hidden': 'true' });
      var tsBox = el('div', { class: 'ts-box' });
      var check = window.RnbCheck ? window.RnbCheck.attach(tsBox, 'tickets') : null;
      fillFromVisitor().then(function (v) {
        if (!v) return;
        if (v.name && !name.value) name.value = v.name;
        if (v.phone && !phone.value) phone.value = v.phone;
        if (v.email && !email.value) email.value = v.email;
        refresh();
      });
      var lockIc = el('span', { class: 'ckx-ic', 'aria-hidden': 'true' });
      lockIc.innerHTML = '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
      var payLabel = el('span', { text: 'Get tickets' });
      var payBtn = el('button', { type: 'submit', class: 'ckx-pay', disabled: true }, [lockIc, payLabel]);

      // Ticket types (VIP, packages, general): pick one, then how many.
      var tierWrap = null;
      if (allTiers.length) {
        tierWrap = el('div', { class: 'tk-tiers', role: 'radiogroup', 'aria-label': 'Ticket type' });
        allTiers.forEach(function (t) {
          var b = el('button', { type: 'button', class: 'tk-tier', role: 'radio', 'aria-checked': t === selTier ? 'true' : 'false', disabled: t.sold_out || t.left < (t.qty || 1) }, [
            el('span', { class: 'tk-tier-main' }, [
              el('b', { text: t.name || 'Ticket' }),
              t.note ? el('small', { text: t.note }) : null,
              (t.qty || 1) > 1 ? el('small', { text: 'Includes ' + t.qty + ' tickets' }) : null
            ]),
            el('span', { class: 'tk-tier-side' }, [
              el('b', { text: tkDollars(t.price_cents) }),
              el('small', { text: t.sold_out || t.left < (t.qty || 1) ? 'Sold out' : t.left + ' left' })
            ])
          ]);
          b.addEventListener('click', function () {
            selTier = t; qty = 1;
            Array.prototype.forEach.call(tierWrap.children, function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); });
            refresh();
          });
          tierWrap.appendChild(b);
        });
      }
      var priceNote = el('p', { class: 'pw-price' });
      function drawPriceNote() {
        if (selTier) {
          priceNote.textContent = tkDollars(selTier.price_cents) + (selTier.qty > 1 ? ' for ' + selTier.qty + ' tickets' : ' each') + ' · ' + selTier.left + ' codes left · up to ' + Math.max(1, tierMax()) + ' per order';
        } else {
          priceNote.textContent = tkDollars(info.price_cents) + ' each · ' + info.available + ' left · up to ' + maxQty + ' per order';
        }
      }

      function methodOf(id) { return methods.filter(function (m) { return m.id === id; })[0] || {}; }
      function refresh() {
        qtyN.textContent = String(qty);
        totalEl.textContent = tkDollars(unitCents() * qty);
        var pack = !!(selTier && selTier.qty > 1);
        var qt = form.querySelector('#tkQtyTitle'), ql = form.querySelector('#tkQtyLabel');
        if (qt) qt.textContent = pack ? 'How many packs?' : 'How many tickets?';
        if (ql) ql.textContent = pack ? 'Packs' : 'Tickets';
        drawPriceNote();
        payBtn.disabled = !(name.value.trim() && phoneOk(phone.value));
      }
      var opts = el('div', { class: 'ckx-methods', role: 'radiogroup', 'aria-label': 'Payment method' });
      methods.forEach(function (m) {
        var b = el('button', { type: 'button', role: 'radio', class: 'ckx-method', 'data-m': m.id, 'aria-checked': m.id === method ? 'true' : 'false' }, [
          payIcon(m.id),
          el('span', { class: 'ckx-mn', text: m.name }),
          el('span', { class: 'ckx-ms', text: m.id === 'cash' ? 'Pay cash on the night' : 'Approve the prompt on your phone' })
        ]);
        b.addEventListener('click', function () {
          method = m.id;
          Array.prototype.forEach.call(opts.children, function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); });
        });
        opts.appendChild(b);
      });
      name.addEventListener('input', refresh);
      phone.addEventListener('input', refresh);

      var form = el('form', { class: 'ckx', novalidate: true, autocomplete: 'on' }, [
        el('div', { class: 'ckx-left' }, [
          tierWrap ? el('div', { class: 'ckx-section' }, [
            el('h2', { class: 'ckx-h2', text: 'Choose your tickets' }),
            tierWrap
          ]) : null,
          el('div', { class: 'ckx-section' }, [
            el('h2', { class: 'ckx-h2', id: 'tkQtyTitle', text: 'How many tickets?' }),
            el('div', { class: 'ckx-qty' }, [
              el('b', { id: 'tkQtyLabel', text: 'Tickets' }),
              el('div', { class: 'shop-qty' }, [
                el('button', { type: 'button', 'aria-label': 'One less', text: '−', onclick: function () { qty = Math.max(1, qty - 1); refresh(); } }),
                qtyN,
                el('button', { type: 'button', 'aria-label': 'One more', text: '+', onclick: function () { qty = Math.min(selTier ? Math.max(1, tierMax()) : maxQty, qty + 1); refresh(); } })
              ])
            ]),
            priceNote
          ]),
          el('div', { class: 'ckx-section' }, [
            el('h2', { class: 'ckx-h2', text: 'Your details' }),
            el('div', { class: 'ckx-fields' }, [
              el('label', { class: 'ckx-field' }, [el('span', { text: 'Your name' }), name]),
              el('label', { class: 'ckx-field' }, [el('span', { text: 'WhatsApp number' }), phone]),
              el('label', { class: 'ckx-field' }, [el('span', { text: 'Email (for your receipt)' }), email])
            ])
          ]),
          el('div', { class: 'ckx-section' }, [
            el('h2', { class: 'ckx-h2', text: 'Pay with' }),
            opts,
            trap, tsBox
          ])
        ]),
        el('div', { class: 'ckx-right' }, [
          el('div', { class: 'ckx-sum' }, [
            el('div', { class: 'ckx-sum-head' }, [el('h2', { text: 'Order summary' }), el('span', { class: 'ckx-orderno', text: when || '' })]),
            el('div', { class: 'ckx-line' }, [el('span', { class: 'sum-name', text: ev.title || o.title || 'Tickets' }), el('b', { class: 'sum-qty', text: '× 1' })]),
            el('div', { class: 'ckx-line' }, [el('span', { text: 'Pay with' }), el('b', { class: 'sum-method' })]),
            el('div', { class: 'ckx-dash' }),
            el('div', { class: 'ckx-due' }, [el('span', { text: 'Due today' }), totalEl])
          ]),
          el('div', { class: 'ckx-actions' }, [msg, payBtn, el('button', { type: 'button', class: 'ckx-cancel', text: 'Cancel', onclick: sh.close })]),
          el('p', { class: 'ckx-fine' }, [checkIc(), ' Cash tickets are paid at the door. Online payments are confirmed by Paynow before your codes appear.'])
        ])
      ]);
      // Keep the summary's quantity and method in step.
      var sumQty = form.querySelector('.sum-qty'), sumMethod = form.querySelector('.sum-method'), sumName = form.querySelector('.sum-name');
      var baseRefresh = refresh;
      refresh = function () {
        baseRefresh();
        sumQty.textContent = '× ' + qty + (selTier && selTier.qty > 1 ? ' (' + (qty * selTier.qty) + ' codes)' : '');
        if (sumName) sumName.textContent = (selTier ? selTier.name + ' · ' : '') + (ev.title || o.title || 'Tickets');
        sumMethod.textContent = methodOf(method).name || method;
      };
      Array.prototype.forEach.call(opts.children, function (x) {
        x.addEventListener('click', refresh);
      });
      refresh();

      form.addEventListener('submit', function (e) {
        e.preventDefault();
        msg.textContent = '';
        if (!name.value.trim()) { msg.textContent = 'Please add your name.'; name.focus(); return; }
        if (!phoneOk(phone.value)) { msg.textContent = 'Please type a valid WhatsApp number, e.g. 0771 234 567.'; phone.focus(); return; }
        if (email.value.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { msg.textContent = 'Please check your email address, or leave it empty.'; email.focus(); return; }
        payBtn.disabled = true; payLabel.textContent = 'Working…';
        (check ? check.token(8000) : Promise.resolve('')).then(function (tk) {
          return fetch('/api/ticket-orders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              event_id: info.event.id, qty: qty, tier_id: selTier ? selTier.id : undefined,
              name: name.value.trim(), phone: phone.value.trim(), email: email.value.trim(),
              method: method, turnstile: tk
            })
          });
        }).then(function (r) {
          return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; });
        }).then(function (ord) {
          if (check) check.reset();
          try { localStorage.setItem(TK_KEY, JSON.stringify({ name: name.value.trim(), phone: phone.value.trim(), at: Date.now() })); } catch (err) { /* private mode */ }
          showTicketOrder(ord, sh, function () { sh.close(); openTicketSale(o); });
        }).catch(function (err) {
          msg.textContent = err.message;
          if (check) check.reset();
          payBtn.disabled = false;
          payLabel.textContent = 'Get tickets';
          refresh();
        });
      });

      sh.box.textContent = '';
      sh.box.appendChild(sh.x());
      sh.box.appendChild(el('h3', { class: 'display', text: ev.title || o.title || 'Tickets' }));
      sh.box.appendChild(el('p', { class: 'pw-price', text: [when, ev.venue || o.venue].filter(Boolean).join(' · ') }));
      sh.box.appendChild(el('p', { class: 'pw-note', text: 'Sold out on Megaticket? These tickets are sold exclusively by ' + t('site_name') + ', with no third-party queues.' }));
      sh.box.appendChild(form);
      setTimeout(function () { name.focus({ preventScroll: true }); }, 40);
    }
  }

  // "Get Tickets" opens the package picker: one card per ticket type (our own
  // tiers when the admin printed them, the event's Megaticket packages
  // otherwise). One action per package: pay by card. Until a card gateway is
  // connected the same button holds a real code and we send a payment link.
  function tierCardsOf(o, info, mtTiers) {
    var cards = [];
    var own = info && info.tiers ? info.tiers.filter(function (x) { return x && x.name; }) : [];
    if (own.length) {
      own.forEach(function (t) {
        cards.push({ key: 't' + t.id, name: t.name, note: t.note || '', pack: t.qty || 1,
          priceCents: t.price_cents, left: t.left, soldOut: !!t.sold_out, tierId: t.id });
      });
    } else if (mtTiers && mtTiers.length) {
      mtTiers.forEach(function (t, i) {
        var m = /(\d+)\s*tickets?/i.exec(t.note || '');
        cards.push({ key: 'm' + i, name: t.name, note: t.note || '', pack: m ? parseInt(m[1], 10) : 1,
          priceCents: Math.round((Number(t.price) || 0) * 100), soldOut: !!t.sold_out, tierName: t.name });
      });
    } else if (info && info.price_cents > 0) {
      cards.push({ key: 'single', name: 'General admission', note: '', pack: 1, priceCents: info.price_cents, left: info.available });
    }
    return cards;
  }
  function tierPrice(c) { return c.priceCents > 0 ? '$' + (c.priceCents % 100 ? (c.priceCents / 100).toFixed(2) : String(c.priceCents / 100)) : 'See details'; }
  function tierSlug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }

  // The tick that leads each "Includes" line in the package cards.
  var TT_ICONS = {
    check: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.6-4.8"/></svg>'
  };
  // The photos the home page shows (see .ph p1…p13 in site.css). The package
  // cards use these same shots.
  var HOME_PHOTOS = ['/img/p1.jpg', '/img/p2.jpg', '/img/p3.jpg', '/img/p4.jpg', '/img/p5.jpg',
    '/img/p6.jpg', '/img/p7.jpg', '/img/p8.jpg', '/img/p9.jpg', '/img/p10.jpg',
    '/img/p11.jpg', '/img/p12.jpg', '/img/p13.jpg'];
  function ttIcon(n) {
    var s = document.createElement('span');
    s.className = 'tt-ic';
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + TT_ICONS[n] + '</svg>';
    return s;
  }
  // Text-only action button. The card actions are words, not icon-over-label
  // pills, so a row of four still reads cleanly instead of feeling cramped.
  function ttBtn(cls, label) {
    var b = el('button', { type: 'button', class: 'tt-btn ' + cls }, [el('span', { text: label })]);
    return b;
  }
  // Perk bullets for the card body. Everything the ticket type's note lists
  // (VIP perks, what's included, and so on) is shown in full, nothing gets
  // trimmed away, and the essentials every ticket on this site carries are
  // added, so the "Includes" list is never thin.
  function tierPerks(c) {
    var out = [];
    String(c.note || '').split(/[\n·•|;]+/).map(function (x) { return x.trim(); })
      .filter(function (x) { return x && !/^\d+\s*tickets?$/i.test(x); })
      .forEach(function (x) { if (out.indexOf(x) < 0) out.push(x); });
    var pack = c.pack > 1 ? c.pack + ' tickets included' : '1 ticket included';
    [pack,
      'Instant QR e-ticket, just scan it at the gate',
      'Reserved in your name, confirmed with you on WhatsApp',
      'Pay with Visa or Mastercard from any country'
    ].forEach(function (x) { if (out.indexOf(x) < 0) out.push(x); });
    return out.slice(0, 8);
  }

  function openTicketTiers(o) {
    if (pwOpen || EDIT || !o) return;
    pwOpen = true;
    var sh = tkSheet(function () { document.body.classList.remove('tk-page'); });
    // A full page rather than a popup: the packages take over the whole screen,
    // from just under the site header down, so the header and its menu stay put.
    sh.wrap.classList.add('tk-full');
    sh.box.classList.add('tk-box-page');
    document.body.classList.add('tk-page');
    var hd = document.querySelector('header[data-site]');
    if (hd) sh.wrap.style.top = Math.round(hd.getBoundingClientRect().bottom) + 'px';
    // ← Back, in the page's top-right corner: it steps out of the cash form
    // back to the packages, and out of the page when the packages are showing.
    var inCash = false;
    sh.box.appendChild(el('div', { class: 'tk-pagebar' }, [
      el('button', { type: 'button', class: 'tk-back', text: '← Back', onclick: function () {
        if (inCash) { inCash = false; drawCards(); } else sh.close();
      } })
    ]));
    sh.box.appendChild(el('h3', { class: 'display', text: 'Get your tickets' }));
    sh.box.appendChild(el('p', { class: 'pw-price', text: [o.title, o.dateLine || o.when, o.venue].filter(Boolean).join(' · ') }));
    var pickWrap = el('div', { class: 'tt-pick' });
    sh.box.appendChild(pickWrap);
    // The cash notice sits above the cards (all of them), so it reads first.
    // It is reworded once we know whether this event has codes to reserve here.
    var noteText = el('span');
    var note = el('p', { class: 'pw-note tt-note' }, [payIcon('card'), noteText]);
    pickWrap.appendChild(note);
    // True when the site holds printed codes for this event, so a cash click can
    // reserve a real code. When it is false (the packages only exist on
    // Megaticket) the click still works: it sends the details on WhatsApp.
    var canReserve = false, byCard = false, evPhoto = '';
    // Only truly sold out when this site is the one selling. Otherwise the buyer
    // can still send their details on WhatsApp and have a ticket held.
    function gone(c) { return !!c.soldOut && canReserve; }
    function buyText(c) { return byCard ? 'Checkout · ' + tierPrice(c) : 'Reserve my ticket'; }
    var grid = el('div', { class: 'tt-grid' });
    pickWrap.appendChild(grid);
    sh.box.appendChild(el('button', { type: 'button', class: 'btn btn-outline btn-block', text: 'Close', onclick: sh.close }));
    sh.open();

    var when = o.dateLine || o.when || '';
    // The page's own address for a package: what Copy link copies and what the
    // WhatsApp messages carry, so a tapped link lands on that package.
    function packLink(c) { return location.origin + location.pathname + '#' + (tierSlug(c.name) || 'tickets'); }
    // One card per package, laid out like the tier-card mockup: a framed photo
    // at the top, name, price, a full "Includes" list, then all four word-only
    // action on a single line. The middle card is the "Most popular" one: same
    // row as the others, just outlined in violet with a soft glow so it leans
    // forward a little.
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    function cardEl(c, i, count, images) {
      var featured = count >= 3 && i === Math.floor(count / 2);
      var kids = [];
      // Photo band with a slideshow: this card starts on its own shot, then
      // every card fades through the event's other photos on a gentle loop.
      if (images && images.length) {
        var start = i % images.length;
        var order = images.slice(start).concat(images.slice(0, start));
        var top = el('div', { class: 'tt-photo-l on' });
        var bot = el('div', { class: 'tt-photo-l' });
        top.style.backgroundImage = "url('" + mediaUrl(order[0], true) + "')";
        var photo = el('div', { class: 'tt-photo', role: 'img', 'aria-label': (o.title || 'Event') + ' photo' }, [top, bot]);
        kids.push(photo);
        if (order.length > 1 && !reduce) {
          var k = 0;
          var adv = function () {
            k = (k + 1) % order.length;
            bot.style.backgroundImage = "url('" + mediaUrl(order[k], true) + "')";
            bot.classList.add('on'); top.classList.remove('on');
            var t = top; top = bot; bot = t;
            sh.later(adv, 4400);
          };
          sh.later(adv, 3200 + i * 700);
        }
      }
      if (featured) kids.push(el('span', { class: 'tt-badge', text: 'Most popular' }));
      var body = [
        el('h4', { class: 'tt-name', text: c.name }),
        el('p', { class: 'tt-price' }, [el('b', { text: tierPrice(c) }), el('span', { text: c.pack > 1 ? ' / ' + c.pack + ' tickets' : ' / 1 ticket' })])
      ];
      var perks = tierPerks(c);
      if (perks.length) {
        body.push(el('div', { class: 'tt-divider', 'aria-hidden': 'true' }));
        body.push(el('div', { class: 'tt-perks' }, [
          el('p', { class: 'tt-perks-label', text: 'Includes' }),
          el('ul', { class: 'tt-list' }, perks.map(function (p) {
            return el('li', null, [ttIcon('check'), el('span', { text: p })]);
          }))
        ]));
      }
      var buy = ttBtn('tt-cash tt-one', gone(c) ? 'Sold out' : buyText(c));
      buy.disabled = gone(c);
      buy.addEventListener('click', function () { buyForm(c, canReserve); });
      body.push(buy);
      kids.push(el('div', { class: 'tt-body' }, body));
      return el('article', { class: 'tt-card' + (featured ? ' tt-featured' : '') }, kids);
    }

    // Phones get the package-chooser layout (the same shape as the Mukoto shop
    // page): one photo with thumbnails, the Includes list for the selected
    // package, then a "Choose your package" list of rows and the buy actions.
    function mobilePicker(cards, images) {
      var m = el('div', { class: 'ttm' });
      var shots = (images || []).slice();
      var pick = cards.length >= 3 ? Math.floor(cards.length / 2) : 0;

      var main = el('div', { class: 'ttm-main', role: 'img', 'aria-label': (o.title || 'Event') + ' photo' });
      var thumbs = el('div', { class: 'ttm-thumbs' });
      function paint(k) {
        if (!shots.length) return;
        main.style.backgroundImage = "url('" + mediaUrl(shots[k], false) + "')";
        Array.prototype.forEach.call(thumbs.children, function (b, j) { b.classList.toggle('on', j === k); });
      }
      shots.forEach(function (id, k) {
        var b = el('button', { type: 'button', class: 'ttm-thumb', 'aria-label': 'Photo ' + (k + 1) });
        b.style.backgroundImage = "url('" + mediaUrl(id, true) + "')";
        b.addEventListener('click', function () { paint(k); });
        thumbs.appendChild(b);
      });
      var gal = [main];
      if (shots.length > 1) gal.push(thumbs);
      m.appendChild(el('div', { class: 'ttm-gal' }, gal));
      paint(0);
      m.appendChild(el('h3', { class: 'display ttm-title', text: o.title || 'Tickets' }));
      var sub = [o.dateLine || o.when, o.venue].filter(Boolean).join(' · ');
      if (sub) m.appendChild(el('p', { class: 'ttm-sub', text: sub }));

      var perks = el('div', { class: 'ttm-perks' });
      m.appendChild(perks);
      var rows = el('div', { class: 'ttm-packs' });
      var radios = [];
      var buys = el('div', { class: 'ttm-buy' });

      function select(i) {
        var c = cards[i];
        if (radios[i]) radios[i].checked = true;
        Array.prototype.forEach.call(rows.children, function (row, j) { row.classList.toggle('on', j === i); });
        perks.textContent = '';
        perks.appendChild(el('div', { class: 'ttm-perks-head' }, [
          el('b', { text: 'Includes' }), el('span', { text: c.name })
        ]));
        perks.appendChild(el('div', { class: 'ttm-perks-grid' }, tierPerks(c).map(function (p) {
          return el('div', { class: 'ttm-perk' }, [ttIcon('check'), el('span', { text: p })]);
        })));
        buys.textContent = '';
        var buy = ttBtn('tt-cash tt-one ttm-act', gone(c) ? 'Sold out' : buyText(c));
        buy.disabled = gone(c);
        buy.addEventListener('click', function () { buyForm(c, canReserve); });
        buys.appendChild(buy);
      }

      cards.forEach(function (c, i) {
        var radio = el('input', { type: 'radio', name: 'ttm', value: String(i), 'aria-label': c.name });
        radio.addEventListener('change', function () { if (radio.checked) select(i); });
        radios.push(radio);
        var sw = el('span', { class: 'ttm-sw' });
        if (shots.length) sw.style.backgroundImage = "url('" + mediaUrl(shots[i % shots.length], true) + "')";
        var txt = [
          el('b', { class: 'ttm-pack-name', text: c.name }),
          el('span', { class: 'ttm-pack-sub', text: c.pack > 1 ? c.pack + ' tickets' : '1 ticket' })
        ];
        if (i === pick && cards.length >= 3) txt.push(el('span', { class: 'ttm-pill', text: 'Most popular' }));
        rows.appendChild(el('label', { class: 'ttm-pack' }, [
          radio, sw, el('span', { class: 'ttm-pack-txt' }, txt),
          el('b', { class: 'ttm-pack-price', text: tierPrice(c) })
        ]));
      });
      m.appendChild(el('div', { class: 'ttm-head' }, [
        el('b', { text: 'Choose your package' }),
        el('span', { class: 'ttm-save', text: 'Visa and Mastercard' })
      ]));
      m.appendChild(rows);
      m.appendChild(buys);
      select(pick);
      return m;
    }

    // Your details: name + WhatsApp number, then the card page, or (until card
    // payments are connected) a real reservation when the
    // site holds codes for this event, the order keeps those codes 'reserved'
    // until the admin marks it paid, and the message carries the order
    // reference. When the codes are not ours (the packages only exist on
    // Megaticket) the click still works: the details go straight to WhatsApp so
    // we can hold the ticket by hand.
    function buyForm(c, reserve) {
      inCash = true;
      pickWrap.textContent = '';
      sh.box.scrollTop = 0; sh.wrap.scrollTop = 0;
      pickWrap.appendChild(el('h3', { class: 'display', text: 'Your details' }));
      pickWrap.appendChild(receipt({
        photo: evPhoto, title: o.title || 'Your ticket', sub: [when, o.venue].filter(Boolean).join(' · '),
        idLabel: 'Package', id: c.name + (c.pack > 1 ? ' · ' + c.pack + ' tickets' : ''), amountText: tierPrice(c), code: 'RNB'
      }));
      var msg = el('p', { class: 'upd-msg', role: 'status' });
      var name = el('input', { class: 'ckx-input', type: 'text', name: 'name', maxlength: '80', autocomplete: 'name', required: true, placeholder: 'e.g. Tariro Moyo' });
      var phone = el('input', { class: 'ckx-input', type: 'tel', name: 'phone', autocomplete: 'tel', required: true, placeholder: '0771 234 567' });
      var email = el('input', { class: 'ckx-input', type: 'email', name: 'email', autocomplete: 'email', placeholder: 'you@example.com (optional)' });
      var trap = el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', class: 'upd-trap', 'aria-hidden': 'true' });
      var tsBox = el('div', { class: 'ts-box' });
      var check = reserve && window.RnbCheck ? window.RnbCheck.attach(tsBox, 'tickets') : null;
      var back = el('button', { type: 'button', class: 'btn btn-outline btn-pill', text: '← All tickets', onclick: function () { drawCards(); } });
      var payLabel = el('span', { text: byCard ? 'Checkout · ' + tierPrice(c) : 'Reserve my ticket' });
      var payBtn = el('button', { type: 'submit', class: 'ckx-pay' }, [payLabel]);
      var creditBtn = el('button', { type: 'button', class: 'btn btn-outline btn-block ckx-credit', hidden: true });
      var form = el('form', { class: 'ckx', novalidate: true, autocomplete: 'on' }, [
        el('div', { class: 'ckx-fields' }, [
          el('label', { class: 'ckx-field' }, [el('span', { text: 'Your name' }), name]),
          el('label', { class: 'ckx-field' }, [el('span', { text: 'WhatsApp number' }), phone]),
          el('label', { class: 'ckx-field' }, [el('span', { text: 'Email (optional)' }), email])
        ]),
        trap, tsBox,
        el('div', { class: 'ckx-actions' }, [
          msg,
          // The package being bought, right where the send button is.
          el('p', { class: 'ckx-pack' }, [
            el('b', { text: c.name }),
            el('span', { text: ' · ' + tierPrice(c) + (c.pack > 1 ? ' · ' + c.pack + ' tickets' : ' · 1 ticket') })
          ]),
          creditBtn,
          el('div', { class: 'ckx-cashrow' }, [payBtn, back])
        ])
      ]);
      function refresh() { creditBtn.disabled = payBtn.disabled = !(name.value.trim() && phoneOk(phone.value)); }
      name.addEventListener('input', refresh); phone.addEventListener('input', refresh);
      if (reserve) myCredit().then(function (cents) {
        if (!(c.priceCents > 0) || cents < c.priceCents) return;
        creditBtn.textContent = 'Checkout with my credit (' + tkDollars(cents) + ')';
        creditBtn.hidden = false;
      });
      creditBtn.addEventListener('click', function () {
        creditBtn.disabled = payBtn.disabled = true;
        remember();
        (check ? check.token(8000) : Promise.resolve('')).then(function (tk) { return placeOrder('credit', tk); }).then(function (ord) {
          showTicketOrder(ord, sh, null);
        }).catch(function (err) { msg.textContent = err.message; if (check) check.reset(); refresh(); });
      });
      fillFromVisitor().then(function (v) {
        if (!v) return;
        if (v.name && !name.value) name.value = v.name;
        if (v.phone && !phone.value) phone.value = v.phone;
        if (v.email && !email.value) email.value = v.email;
        refresh();
      });
      refresh();
      function remember() {
        try { localStorage.setItem(TK_KEY, JSON.stringify({ name: name.value.trim(), phone: phone.value.trim(), at: Date.now() })); } catch (err) { /* private mode */ }
      }
      // The WhatsApp message: the event, the exact package and the buyer's
      // details. With a reference it also says the code is already held.
      function cashText(ref) {
        return 'Hi! I would like to reserve a ticket and pay by card.\n' +
          'Event: ' + (o.title || '') + (when ? ', ' + when : '') + (o.venue ? ' at ' + o.venue : '') + '\n' +
          'Package: ' + c.name + ' (' + tierPrice(c) + (c.pack > 1 ? ', ' + c.pack + ' tickets' : ', 1 ticket') + ')\n' +
          (ref ? 'Ticket reference: ' + ref + '\n' : '') +
          'My name: ' + name.value.trim() + '\n' +
          'My WhatsApp number: ' + phone.value.trim() + '\n' +
          (ref
            ? 'My ticket is reserved in your system. Please send me the card payment link.\n'
            : 'Please hold my ticket and send me the card payment link.\n') +
          'Package link: ' + packLink(c);
      }
      function placeOrder(method, tk) {
        return fetch('/api/ticket-orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ event_id: o.eventId, qty: 1, tier_id: c.tierId || undefined, tier: c.tierName || undefined,
            name: name.value.trim(), phone: phone.value.trim(), email: email.value.trim(), method: method, turnstile: tk })
        }).then(function (r) {
          return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; });
        });
      }
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        msg.textContent = '';
        if (!name.value.trim()) { msg.textContent = 'Please add your name.'; name.focus(); return; }
        if (!phoneOk(phone.value)) { msg.textContent = 'Please type a valid WhatsApp number, e.g. 0771 234 567.'; phone.focus(); return; }
        remember();
        if (!reserve) {
          // Nothing of ours to hold: open WhatsApp with the details right away
          // (straight from the tap, so the browser never treats it as a pop-up).
          payBtn.disabled = true; payLabel.textContent = 'Opening WhatsApp…';
          var href = waLink('', cashText(''));
          var tab = window.open(href, '_blank');
          if (tab) { try { tab.opener = null; } catch (err) { /* cross-origin */ } }
          sentPanel(href);
          return;
        }
        if (byCard) {
          payBtn.disabled = true; payLabel.textContent = 'Opening the secure payment page…';
          (check ? check.token(8000) : Promise.resolve('')).then(function (tk) { return placeOrder('card', tk); }).then(function (ord) {
            if (check) check.reset();
            showTicketOrder(ord, sh, function () { sh.close(); openTicketTiers(o); });
          }).catch(function (err) {
            msg.textContent = err.message;
            if (check) check.reset();
            payBtn.disabled = false; payLabel.textContent = 'Checkout · ' + tierPrice(c);
          });
          return;
        }
        // Reserve for real. Open the WhatsApp tab now, before the request, so
        // the browser keeps it; it gets its address once the order is saved.
        var waTab = window.open('about:blank', '_blank');
        if (waTab) { try { waTab.opener = null; } catch (err) { /* cross-origin */ } }
        payBtn.disabled = true; payLabel.textContent = 'Reserving…';
        (check ? check.token(8000) : Promise.resolve('')).then(function (tk) {
          return placeOrder('cash', tk);
        }).then(function (ord) {
          if (check) check.reset();
          var href = waLink('', cashText(ord.ref));
          if (waTab && !waTab.closed) waTab.location.href = href;
          else window.open(href, '_blank', 'noopener');
          showTicketOrder(ord, sh, function () { sh.close(); openTicketTiers(o); });
        }).catch(function (err) {
          if (waTab && !waTab.closed) { try { waTab.close(); } catch (e2) { /* already gone */ } }
          msg.textContent = err.message;
          if (check) check.reset();
          payBtn.disabled = false;
          payLabel.textContent = 'Reserve my ticket';
          refresh();
        });
      });
      pickWrap.appendChild(form);
      setTimeout(function () { name.focus({ preventScroll: true }); }, 40);

      // After a plain WhatsApp hand-off: a short confirmation and a second way
      // to open WhatsApp, in case the first tab was refused.
      function sentPanel(href) {
        pickWrap.textContent = '';
        pickWrap.appendChild(el('h3', { class: 'display', text: 'Almost done' }));
        pickWrap.appendChild(el('p', { class: 'pw-note', text: 'WhatsApp should have opened with your details and the ' + c.name + ' package. Send that message and we will hold your ticket and send you the card payment link.' }));
        pickWrap.appendChild(el('a', { class: 'btn btn-orange btn-block', href: href, target: '_blank', rel: 'noopener', text: 'Open WhatsApp again' }));
        pickWrap.appendChild(el('button', { type: 'button', class: 'btn btn-outline btn-block', text: '← All tickets', onclick: function () { drawCards(); } }));
      }
    }

    function drawCards() {
      inCash = false;
      pickWrap.textContent = '';
      pickWrap.appendChild(note);
      pickWrap.appendChild(grid);
      var info = null, mt = o.tiers || null;
      var jobs = [];
      if (o.eventId) {
        jobs.push(api('/api/tickets/event/' + o.eventId).then(function (d) { info = d; }, function () { /* keep going */ }));
        jobs.push(api('/api/events/' + o.eventId).then(function (d) {
          var ev = (d && d.event) || d || {}, pid = ev.cover_media_id || (ev.photo_ids || [])[0] || (ev.flyer_ids || [])[0];
          if (pid) evPhoto = mediaUrl(pid, true);
          mt = mt || (d && d.event && d.event.tiers) || (d && d.tiers) || mt;
        }, function () { /* keep going */ }));
      }
      Promise.all(jobs).then(function () {
        var cards = tierCardsOf(o, info, mt);
        // Only promise a reservation when the site actually holds codes for
        // this event (its own tiers, or a single ticket price). Events sold
        // purely on Megaticket still work, the details go to WhatsApp.
        canReserve = !!(info && info.on_sale);
        byCard = !!(info && info.online) && canReserve;
        noteText.textContent = canReserve
          ? (byCard ? 'Pay with Visa or Mastercard from any country. Your QR ticket opens here as soon as you have paid.'
            : 'Reserve now and we send you a Visa or Mastercard payment link on WhatsApp. Your QR ticket opens once you have paid.')
          : 'Send your details on WhatsApp and we will hold your ticket.';
        grid.textContent = '';
        // Card photos: the same shots the home page uses, so the packages
        // look like the night itself. Each card starts on a different one.
        var images = HOME_PHOTOS.slice();
        if (!cards.length) {
          // Nothing we can sell here: keep the old outside link as a last resort.
          var link = safeLink(o.url);
          if (link) {
            grid.appendChild(el('a', { class: 'tt-card tt-out', href: link, target: '_blank', rel: 'noopener', 'data-no-gate': '', 'aria-label': 'Buy tickets for ' + (o.title || '') }, [
              el('h4', { class: 'tt-name', text: o.title || 'Tickets' }),
              el('p', { class: 'tt-desc', text: 'Tickets for this event are sold on our ticket partner’s site.' }),
              el('span', { class: 'tt-btn tt-cash', text: 'Get Tickets ↗' })
            ]));
            return;
          }
          grid.appendChild(el('p', { class: 'pw-note', text: 'Tickets for this event are not on sale here yet.' }));
          return;
        }
        // Phones get the package-chooser layout instead of the three-card row.
        if (window.matchMedia && window.matchMedia('(max-width:760px)').matches) {
          grid.className = 'tt-grid tt-mobile';
          grid.appendChild(mobilePicker(cards, images));
          return;
        }
        grid.className = 'tt-grid' + (cards.length === 3 ? ' tt-three' : cards.length === 2 ? ' tt-two' : '');
        cards.forEach(function (c, i) { grid.appendChild(cardEl(c, i, cards.length, images)); });
      });
    }
    drawCards();
  }

  // "Buy in person": physical tickets sold at the venue or stockists. The admin
  // lists the options on the event (Admin → Physical tickets, one per line);
  // the buyer picks one and WhatsApp opens with a message already naming the
  // event and the ticket they want, so the chat starts halfway done.
  function openDoorSale(o) {
    if (pwOpen || EDIT) return;
    var options = String(o.door || '').split(/\r?\n/).map(function (s) { return s.replace(/^[\s•\-–\u2014*]+/, '').trim(); }).filter(Boolean);
    if (!options.length) return;
    pwOpen = true;
    var sh = tkSheet();
    sh.box.appendChild(sh.x());
    sh.box.appendChild(el('h3', { class: 'display', text: 'Pay cash in person' }));
    sh.box.appendChild(el('p', { class: 'pw-price', text: [o.title, o.when || o.dateLine, o.venue].filter(Boolean).join(' · ') }));
    sh.box.appendChild(el('p', { class: 'pw-note', text: 'Pick your ticket. WhatsApp opens with the message ready to send.' }));
    var list = el('div', { class: 'ckx-methods', role: 'radiogroup', 'aria-label': 'Ticket options' });
    options.forEach(function (opt) {
      var b = el('button', { type: 'button', role: 'radio', class: 'ckx-method', 'aria-checked': 'false' }, [
        el('span', { class: 'ckx-mn', text: opt }),
        el('span', { class: 'ckx-ms', text: 'Ask on WhatsApp' })
      ]);
      b.addEventListener('click', function () {
        var when = o.dateLine || o.when || '';
        var msg = 'Hi! I would like to buy a ' + opt + ' for ' + (o.title || t('site_name')) + (when ? ' on ' + when : '') + (o.venue ? ' at ' + o.venue : '') + '. Is it available?';
        location.href = waLink('', msg);
        sh.close();
      });
      list.appendChild(b);
    });
    sh.box.appendChild(list);
    sh.box.appendChild(el('button', { type: 'button', class: 'btn btn-outline btn-block', text: 'Close', onclick: sh.close }));
    sh.open();
  }

  // The order view: passes with QR + barcode once the codes are the buyer's,
  // or a "approve the payment" screen that polls until Paynow confirms.
  // Sends the buyer to the payment company's card page. The server only ever
  // hands out an address it has checked; this checks again before leaving.
  function goPay(order) {
    var u = safeLink(order && order.status === 'pending' ? order.pay_url : '');
    if (!u || !/^https:\/\/([a-z0-9-]+\.)*paynow\.co\.zw\//i.test(u)) return false;
    location.href = u;
    return true;
  }
  function showTicketOrder(ord, sh, retry, back) {
    if (!back && goPay(ord)) return;
    sh.box.textContent = '';
    sh.box.appendChild(sh.x());
    var ev = ord.event || {};
    var when = ev.starts_at ? fmtLong(ev.starts_at) : '';
    var where = [ev.title, when, ev.venue].filter(Boolean).join(' · ');

    function shell(title, note) {
      sh.box.appendChild(el('h3', { class: 'display', text: title }));
      if (where) sh.box.appendChild(el('p', { class: 'pw-price', text: where }));
      if (note) sh.box.appendChild(el('p', { class: 'pw-note', text: note }));
    }
    function closeBtn(label) {
      sh.box.appendChild(el('button', { type: 'button', class: 'btn btn-outline btn-block', text: label || 'Close', onclick: sh.close }));
    }
    function passCard(tk) {
      var word = TK_TICKET_WORDS[tk.status] || tk.status || '';
      var kids = [barcodeSvg(tk.code), el('code', { class: 'tk-code-text', text: tk.code })];
      var qr = qrImg(ticketCheckUrl(tk.code));
      if (qr) {
        kids.unshift(qr);
        kids.push(el('a', { class: 'tk-dl', href: qr.src, download: tk.code + '.png', text: 'Download ticket' }));
      }
      if (word) kids.push(el('small', { class: 'muted', text: word }));
      return el('div', { class: 'tk-pass' + (tk.status === 'used' || tk.status === 'void' ? ' used' : '') }, kids);
    }
    function codesView() {
      shell(ord.cash ? 'Your tickets' : 'Thank you!',
        ord.cash
          ? 'Payment confirmed. ' + tkDollars(ord.total_cents) + '. Show these codes to get in.'
          : 'Payment confirmed. ' + tkDollars(ord.total_cents) + '. Show these codes at the door.');
      var passes = el('div', { class: 'tk-passes' });
      sh.box.appendChild(passes);
      ticketLibs().then(function () {
        (ord.tickets || []).forEach(function (tk) { passes.appendChild(passCard(tk)); });
      });
      sh.box.appendChild(el('p', { class: 'pw-ref', text: 'Order ' + ord.ref + ' · ' + (ord.tickets || []).length + ((ord.tickets || []).length === 1 ? ' ticket' : ' tickets') + '. Keep this page handy on the night.' }));
      closeBtn();
    }
    // Cash reservation waiting on the admin: the codes are held, not issued.
    // Poll slowly, confirmation usually happens long after the buyer leaves.
    function cashWaiting() {
      shell('Ticket reserved',
        'Your ' + tkDollars(ord.total_cents) + ' ticket' + ((ord.tickets || []).length === 1 ? ' is' : 's are') +
        ' held for you. We send you the card payment link on WhatsApp. The QR ticket unlocks here and in your account as soon as we confirm your payment.');
      var marker = el('span');
      sh.box.appendChild(marker);
      sh.box.appendChild(el('p', { class: 'pw-ref', text: 'Reservation ' + ord.ref + ' · keep this reference for WhatsApp' }));
      closeBtn('Close');
      var tries = 0;
      function tick() {
        if (!marker.isConnected || ++tries > 240) return;
        api('/api/ticket-orders/' + ord.ref).then(function (n) {
          if (!marker.isConnected) return;
          if ((n.tickets && n.tickets.length) || n.status !== 'pending') { showTicketOrder(n, sh, retry); return; }
          sh.later(tick, 30000);
        }, function () { if (marker.isConnected) sh.later(tick, 60000); });
      }
      sh.later(tick, 15000);
    }
    function waitingView() {
      shell('Almost there',
        ord.pay_url ? 'Your tickets are held. Finish paying ' + tkDollars(ord.total_cents) + ' with your Visa or Mastercard, and your QR ticket opens here.' :
        'We sent a payment request for ' + tkDollars(ord.total_cents) + (ord.pay_method ? ' by ' + (ord.method_name || ord.pay_method) : '') + '. Approve it on your phone. This page updates by itself once Paynow confirms.' +
        (ord.auth_code ? ' Payment code: ' + ord.auth_code : ''));
      var marker = el('span');
      sh.box.appendChild(marker);
      sh.box.appendChild(el('p', { class: 'pw-ref', text: 'Order ' + ord.ref }));
      if (ord.pay_url) sh.box.appendChild(el('button', { type: 'button', class: 'btn btn-primary btn-block', text: 'Checkout', onclick: function () { goPay(ord); } }));
      closeBtn('Close, I’ll check later');
      var tries = 0;
      function tick() {
        if (!marker.isConnected || ++tries > 90) return;
        api('/api/ticket-orders/' + ord.ref).then(function (n) {
          if (!marker.isConnected) return;
          if ((n.tickets && n.tickets.length) || n.status !== 'pending') { showTicketOrder(n, sh, retry); return; }
          sh.later(tick, 4000);
        }, function () { if (marker.isConnected) sh.later(tick, 8000); });
      }
      sh.later(tick, 4000);
    }
    function badView(title, note) {
      shell(title, note + (ord.error ? ' (' + ord.error + ')' : ''));
      sh.box.appendChild(el('p', { class: 'pw-ref', text: 'Order ' + ord.ref }));
      if (retry) sh.box.appendChild(el('button', { type: 'button', class: 'btn btn-dark btn-block', text: 'Try again', onclick: retry }));
      closeBtn();
    }

    if (ord.tickets && ord.tickets.length) return codesView();
    if (ord.status === 'failed') return badView('Payment failed', 'The payment did not go through, so no tickets were issued.');
    if (ord.status === 'cancelled') return badView('Order cancelled', 'This order was cancelled.');
    if (ord.cash && ord.status === 'pending') return cashWaiting();
    if (ord.waiting || ord.status === 'pending') return waitingView();
    badView('Order ' + (ord.status || ''), 'Something went wrong with this order.');
  }

  // Reopen an order from the Paynow return link (?order=REF on the event page).
  function openTicketOrder(ord, back) {
    if (pwOpen || EDIT || !ord) return;
    pwOpen = true;
    var sh = tkSheet();
    sh.box.appendChild(sh.x());
    sh.open();
    showTicketOrder(ord, sh, null, back);
  }
  // Opened from a shared link: go straight to that event's tickets.
  function ticketIntent(href) {
    if (!href || EDIT) return;
    if (!/[?&]tickets=/.test(location.search)) return;
    setTimeout(function () { openReady(href); }, 400);
  }

  if (!EDIT && !/^\/admin/.test(location.pathname)) {
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target.closest && e.target.closest('a[href]');
      if (!isTicketLink(a)) return;
      if (!isTicketSite(a.href)) return; // another site opens in a new tab as usual
      e.preventDefault();
      openTicketWindow(a.href);
    });
  }

  // Coming back from Paynow lands on the event page with ?order=REF: fetch the
  // ticket order and reopen the paywall on its codes (the shop page handles
  // its own ?order= for merch).
  if (!EDIT && !/^\/(admin|shop)/.test(location.pathname)) {
    var wantOrder = new URLSearchParams(location.search).get('order');
    if (wantOrder && /^RDL[0-9A-F]{8,64}$/.test(wantOrder)) {
      setTimeout(function () {
        api('/api/ticket-orders/' + wantOrder).then(function (ord) { openTicketOrder(ord, true); }, function () { /* not a ticket order */ });
      }, 600);
    }
  }


  // ---------- button icons ----------
  // A line icon in front of buttons and action links across the site, picked
  // from where the link goes or what it says (the wording can be changed in
  // the admin panel, so this runs on whatever is on the page, including
  // buttons added later). Fixed markup from BI below, never from the admin panel.
  var BI = {
    ticket: '<path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z"/><path d="M14 6v12" stroke-dasharray="2 2"/>',
    table: '<path d="M3 9h18M5 9l-1 11M19 9l1 11M8 9v6h8V9"/><path d="M12 9V5"/><circle cx="12" cy="4" r="1"/>',
    link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
    bag: '<path d="M6 7h12l1 14H5z"/><path d="M9 7V6a3 3 0 0 1 6 0v1"/>',
    bagplus: '<path d="M6 7h12l1 14H5z"/><path d="M9 7V6a3 3 0 0 1 6 0v1M12 11v6M9 14h6"/>',
    lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    home: '<path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10M10 20v-6h4v6"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    phone: '<path d="M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A18 18 0 0 1 3 5a2 2 0 0 1 2-2z"/>',
    chat: '<path d="M4 5h16v11H9l-5 4z"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
    share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8 15.8 6.2M8.2 13.2l7.6 4.6"/>',
    download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
    filter: '<path d="M4 5h16l-6 8v6l-4-2v-4z"/>',
    app: '<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/>',
    ig: '<rect x="3" y="3" width="18" height="18" rx="5.5"/><circle cx="12" cy="12" r="4.2"/><circle cx="17.4" cy="6.6" r=".6"/>',
    wa: '<path d="M4.2 19.8l1.1-3.9a8.2 8.2 0 1 1 3 2.9z"/><path d="M9.5 8.5c0 3 2.5 6 6 6"/>',
    pin: '<path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    chev: '<path d="M6 9l6 6 6-6"/>',
    userplus: '<circle cx="10" cy="8" r="4"/><path d="M3 20c0-4 3-6 7-6M18 9v6M15 12h6"/>'
  };
  var BI_RULES = [
    [function (h) { return /^tel:/.test(h); }, 'phone'],
    [function (h) { return /^mailto:|mail\.google\.com/.test(h); }, 'mail'],
    [function (h, x) { return /copied/.test(x); }, 'check'],
    [function (h, x) { return /^[^\s@]+@[^\s@]+\.[a-z]+$/.test(x); }, 'mail'],
    [function (h, x) { return /maps\.|goo\.gl/.test(h) || /zimbabwe$|harare|bulawayo/.test(x); }, 'pin'],
    [function (h, x) { return /keep me posted|notify/.test(x); }, 'bell'],
    [function (h, x) { return /copy the code|^copy$/.test(x); }, 'copy'],
    [function (h, x) { return /copy/.test(x); }, 'link'],
    [function (h, x) { return /table/.test(x); }, 'table'],
    [function (h, x) { return /ticket/.test(x); }, 'ticket'],
    [function (h, x) { return /whatsapp|updates/.test(x) || /wa\.me|whatsapp\.com/.test(h); }, 'wa'],
    [function (h, x) { return /^@|instagram/.test(x) || /instagram\.com/.test(h); }, 'ig'],
    [function (h, x) { return /innbucks|open.*app/.test(x) || /^com\.innbucks/.test(h); }, 'app'],
    [function (h, x) { return /add to bag/.test(x); }, 'bagplus'],
    [function (h, x) { return /checkout|^pay\b/.test(x); }, 'lock'],
    [function (h, x) { return /keep shopping|back to the shop|^back|go back/.test(x); }, 'back'],
    [function (h, x) { return /home/.test(x) || h === '/'; }, 'home'],
    [function (h, x) { return /clear/.test(x); }, 'x'],
    [function (h, x) { return /try again/.test(x); }, 'refresh'],
    [function (h, x) { return /load more|more photos/.test(x); }, 'plus'],
    [function (h, x) { return /change/.test(x); }, 'edit'],
    [function (h, x) { return /enquire|ask|message|contact/.test(x); }, 'chat'],
    [function (h, x) { return /history|past/.test(x) || /#past/.test(h); }, 'history'],
    [function (h, x) { return /experience/.test(x) || /#experience|category=experience/.test(h); }, 'star'],
    [function (h, x) { return /photo|gallery/.test(x) || /\/gallery/.test(h); }, 'image'],
    [function (h, x) { return /shop|merch|bag/.test(x) || /\/shop/.test(h); }, 'bag'],
    [function (h, x) { return /event|upcoming/.test(x) || /#upcoming|\/events/.test(h); }, 'calendar'],
    [function (h, x) { return /share/.test(x); }, 'share'],
    [function (h, x) { return /download/.test(x); }, 'download'],
    [function (h, x) { return /filter/.test(x); }, 'filter'],
    [function (h, x) { return /details|view|see/.test(x); }, 'eye']
  ];
  var BI_SEL = '.btn, .mcard-btn, .mcard-chip, .view-all, .back-link, .mail-opt, .updates-link, .upd-send, .shop-filter-btn, .footer-col a';
  function biEl(name, cls) {
    var span = document.createElement('span');
    span.className = 'bi' + (cls ? ' ' + cls : ''); span.setAttribute('aria-hidden', 'true'); span.setAttribute('data-n', name);
    span.innerHTML = '<svg viewBox="0 0 24 24">' + (BI[name] || '') + '</svg>';
    return span;
  }
  function biPick(node) {
    var x = (node.textContent || '').trim().toLowerCase();
    var h = node.getAttribute('href') || '';
    for (var i = 0; i < BI_RULES.length; i++) if (BI_RULES[i][0](h, x)) return BI_RULES[i][1];
    return '';
  }
  function biApply(node) {
    if (node.closest('.admin, .tk-pick, [data-no-ic]')) return;
    var cur = node.querySelector(':scope > .bi');
    // Buttons that bring their own icon or flag keep it.
    if (!cur && node.querySelector('svg, .flag, .ic, img')) return;
    var name = biPick(node);
    if (cur && cur.getAttribute('data-n') === name) return;
    if (cur) cur.remove();
    if (!name) return;
    var span = document.createElement('span');
    span.className = 'bi'; span.setAttribute('aria-hidden', 'true'); span.setAttribute('data-n', name);
    span.innerHTML = '<svg viewBox="0 0 24 24">' + BI[name] + '</svg>';
    node.insertBefore(span, node.firstChild);
  }
  function biScan(root) {
    if (root.matches && root.matches(BI_SEL)) biApply(root);
    if (root.querySelectorAll) root.querySelectorAll(BI_SEL).forEach(biApply);
  }
  if (!EDIT && !/^\/admin/.test(location.pathname) && window.MutationObserver) {
    var biBusy = false;
    var biObs = new MutationObserver(function (list) {
      if (biBusy) return;
      biBusy = true;
      list.forEach(function (m) {
        var tgt = m.target.nodeType === 1 ? m.target : m.target.parentNode;
        if (tgt && tgt.closest) { var b = tgt.closest(BI_SEL); if (b) biApply(b); }
        m.addedNodes.forEach(function (n) { if (n.nodeType === 1) biScan(n); });
      });
      biBusy = false;
    });
    biObs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    document.addEventListener('DOMContentLoaded', function () { biScan(document.body); });
    if (document.body) biScan(document.body);
  }

  // The buyer's account credit, when they are logged in (0 otherwise).
  function myCredit() {
    return fetch('/api/buyer/credits', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (c) { return c ? c.balance_cents : 0; }).catch(function () { return 0; });
  }

  // ---------- receipt ----------
  // The slip shown after a payment (the shop) and after a ticket request (the
  // ticket step): confetti heading, a dashed tear line, the ID / amount / date,
  // who paid, and a barcode. Built here so the shop, the account page and the
  // ticket step all show the same thing. It never says anything was paid unless
  // the caller passes that wording.
  function seeded(text) {
    var h = 2166136261;
    for (var i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return function () { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h; };
  }
  function barcode(text) {
    var src = String(text || 'RNB');
    var rnd = seeded(src);
    var bars = [];
    for (var i = 0; i < 54; i += 1) bars.push(el('i', { style: 'width:' + (1 + rnd() % 3) + 'px' }));
    return el('div', { class: 'rc-barcode' }, [
      el('div', { class: 'rc-bars', 'aria-hidden': 'true' }, bars),
      /\d/.test(src) ? el('span', { class: 'rc-digits', text: src.replace(/\D/g, '').slice(0, 14) }) : null
    ]);
  }
  function receipt(o) {
    o = o || {};
    function cell(label, value, cls) {
      if (!value) return null;
      return el('div', { class: 'rc-cell ' + (cls || '') }, [
        el('span', { class: 'rc-label', text: label }),
        el('b', { class: 'rc-value', text: value })
      ]);
    }
    // What is being bought, one line each, with its own photo (merch orders).
    var items = (o.items || []).length ? el('div', { class: 'rc-items' }, o.items.map(function (i) {
      return el('div', { class: 'rc-item' }, [
        i.photo ? el('img', { src: i.photo, alt: '' }) : null,
        el('span', {}, [el('b', { text: i.name }), i.detail ? el('small', { text: i.detail }) : null]),
        i.amount ? el('b', { text: i.amount }) : null
      ]);
    })) : null;
    var grid = el('div', { class: 'rc-grid' }, [
      cell(o.idLabel || 'ORDER ID', o.id),
      cell('Amount', o.amountText, o.id ? 'end' : 'wide'),
      cell(o.whenLabel || 'DATE & TIME', o.whenText, 'wide')
    ]);
    var pay = o.payer ? el('div', { class: 'rc-pay' }, [
      /master/i.test(o.payLine || '') ? el('span', { class: 'rc-dots', 'aria-hidden': 'true' }, [el('i'), el('i')]) : null,
      el('div', { class: 'rc-pay-txt' }, [el('b', { text: o.payer }), o.payLine ? el('small', { text: o.payLine }) : null])
    ]) : null;
    return el('div', { class: 'rc' + (o.tone ? ' rc-' + o.tone : '') }, [
      el('div', { class: 'rc-top' }, [
        o.photo ? el('img', { class: 'rc-photo', src: o.photo, alt: '' }) : null,
        el('h3', { class: 'rc-thanks', text: o.title || 'Thank you!' }),
        o.sub ? el('p', { class: 'rc-sub', text: o.sub }) : null
      ]),
      el('div', { class: 'rc-tear', 'aria-hidden': 'true' }),
      el('div', { class: 'rc-body' }, [items, grid, pay]),
      el('div', { class: 'rc-tear', 'aria-hidden': 'true' }),
      el('div', { class: 'rc-foot' }, [barcode(o.code || o.id || 'RNB')])
    ]);
  }

  window.RNB = {
    t: t, el: el, api: api, mediaUrl: mediaUrl, fmtLong: fmtLong, fmtDay: fmtDay, fmtMonth: fmtMonth,
    icon2: biEl, safeLink: safeLink, eventCard: eventCard, flyerStrip: flyerStrip, eventButtons: eventButtons, galleryItem: galleryItem, merchCard: merchCard, money: mcMoney, ticketActions: ticketActions, ticketIntent: ticketIntent, photoCard: photoCard, renderFooter: renderFooter, openUpdates: openUpdates, receipt: receipt, checkout: openPaywall, visitor: visitorP, waLink: waLink
  };

  renderHeader();
  renderFooter(null);
  if (!document.body.hasAttribute('data-no-settings')) {
    api('/api/settings').then(renderFooter).catch(function () { /* keep defaults */ });
  }
})();
