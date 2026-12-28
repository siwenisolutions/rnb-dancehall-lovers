/* The vendor workspace. The server only ever sends this vendor's own rows. */
(function () {
  'use strict';
  var UI = window.RnbUI, W = null, tab = 'home';
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, a, kids) {
    var n = document.createElement(tag);
    Object.keys(a || {}).forEach(function (k) {
      var v = a[k]; if (v === null || v === undefined || v === false) return;
      if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k === 'value') n.value = v;
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v);
    });
    [].concat.apply([], kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function call(method, path, body) {
    return fetch('/api/vendor' + path, { method: method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-RNB-Vendor': '1' }, body: body ? JSON.stringify(body) : undefined })
      .catch(function () { throw new Error('No connection. Please check your internet and try again.'); })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401 && W) { W = null; gate('login'); }
        if (!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.');
        return j;
      }); });
  }
  var money = function (c) { return '$' + (c % 100 ? (c / 100).toFixed(2) : c / 100); };
  function toCents(t) { var v = String(t || '').replace(/[$,\s]/g, ''); return /^\d+(\.\d{1,2})?$/.test(v) ? Math.round(v * 100) : NaN; }
  function day(iso) { return new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Harare', weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso)); }
  function clock(iso) { return new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Harare', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso)); }
  function take(w) { W = w; render(); return w; }
  function run(btn, job, done) {
    btn.disabled = true;
    job.then(function (w) { if (w && w.vendor) take(w); if (done) UI.toast(done); }).catch(function (e) { UI.toast(e.message, 'bad'); }).then(function () { btn.disabled = false; });
  }
  var WORD = { requested: ['Waiting for an answer', 'wait'], confirmed: ['Confirmed', 'info'], arrived: ['Done', 'ok'], cancelled: ['Cancelled', 'bad'] };

  // ---------- getting in ----------
  var FIELD = { mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>', lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>' };
  function boxed(input, icon) { var d = el('div', { class: 'in-ic' }); d.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + FIELD[icon] + '</svg>'; d.appendChild(input); return d; }
  function pw(id, fresh) {
    var i = el('input', { type: 'password', id: id, autocomplete: fresh ? 'new-password' : 'current-password', required: true });
    var b = el('button', { type: 'button', class: 'pw-toggle', text: 'Show', 'aria-label': 'Show password', onclick: function () { var s = i.type === 'password'; i.type = s ? 'text' : 'password'; b.textContent = s ? 'Hide' : 'Show'; } });
    var d = boxed(i, 'lock'); d.className = 'pw-field in-ic'; d.appendChild(b); return d;
  }
  function gate(mode, invite) {
    $('app').hidden = true; $('gate').hidden = false;
    var c = $('gateCard'); c.textContent = '';
    var kinds = (W && W.kinds) || gate.kinds || [];
    var join = mode === 'join', inv = mode === 'invite';
    var ts = el('div', { class: 'ts-box' }), msg = el('div', { class: 'msg err', hidden: true });
    var trap = el('input', { type: 'text', class: 'hp-trap', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' });
    var L = function (f, t) { return el('label', { for: f, text: t }); };
    var email = el('input', { type: 'email', id: 'vEmail', autocomplete: 'username', placeholder: 'you@example.com', required: true, value: invite && invite.email || '' });
    if (invite && invite.email) email.readOnly = true;
    var kids = [];
    if (join) kids = [
      L('vName', 'Business name'), el('input', { type: 'text', id: 'vName', maxlength: '120', required: true }),
      el('div', { class: 'two' }, [el('div', {}, [L('vKind', 'What you sell or do'), el('select', { id: 'vKind' }, kinds.map(function (k) { return el('option', { value: k, text: k }); }))]),
        el('div', {}, [L('vCity', 'City'), el('input', { type: 'text', id: 'vCity', maxlength: '80' })]),
        el('div', {}, [L('vContact', 'Your name'), el('input', { type: 'text', id: 'vContact', maxlength: '120', autocomplete: 'name' })]),
        el('div', {}, [L('vPhone', 'WhatsApp number'), el('input', { type: 'text', inputmode: 'tel', id: 'vPhone', maxlength: '30', autocomplete: 'tel', placeholder: '0771 234 567' })])])];
    kids = kids.concat([L('vEmail', 'Email'), boxed(email, 'mail'), L('vPass', inv || join ? 'Choose a password' : 'Password'), pw('vPass', inv || join),
      inv || join ? el('p', { class: 'hint', text: 'At least 10 characters. A short sentence is easy to remember.' }) : null, trap, ts,
      el('button', { class: 'btn btn-dark btn-block', type: 'submit', text: join ? 'Send my application' : inv ? 'Open my workspace' : 'Log in' }), msg]);
    var form = el('form', { novalidate: true }, kids);
    c.appendChild(el('img', { src: '/img/logo.png', alt: 'RnB Dancehall Lovers', class: 'login-logo' }));
    c.appendChild(el('h1', { class: 'display', text: join ? 'Trade at our nights' : inv ? 'Welcome, ' + invite.name : 'Vendor workspace' }));
    c.appendChild(el('p', { class: 'muted', text: join ? 'Tell us about your business. We look at every application.' : inv ? 'Choose a password and your workspace is ready.' : 'Your bookings, your items and your money in one place.' }));
    c.appendChild(form);
    if (!inv) c.appendChild(el('p', { class: 'swap' }, [join ? 'Already with us? ' : 'New here? ', el('button', { type: 'button', text: join ? 'Log in' : 'Apply to be a vendor', onclick: function () { gate(join ? 'login' : 'join'); } })]));
    var check = window.RnbCheck ? window.RnbCheck.attach(ts, join ? 'vendor_join' : inv ? 'vendor_invite' : 'vendor_login') : null;
    form.addEventListener('submit', function (e) {
      e.preventDefault(); msg.hidden = true;
      var btn = form.querySelector('[type=submit]'), b = { email: email.value, password: $('vPass').value, website: trap.value };
      if (join) { b.name = $('vName').value; b.kind = $('vKind').value; b.city = $('vCity').value; b.contact_name = $('vContact').value; b.phone = $('vPhone').value; }
      if (inv) b.token = invite.token;
      btn.disabled = true;
      (check ? check.token(8000) : Promise.resolve('')).then(function (t) { if (t) b.turnstile = t; return call('POST', join ? '/join' : inv ? '/invite/accept' : '/login', b); })
        .then(function (w) { if (!w.vendor) return; if (inv) history.replaceState(null, '', '/vendor'); tab = 'home'; take(w); if (join) UI.toast('Application sent'); })
        .catch(function (err) { msg.textContent = err.message; msg.hidden = false; if (check) check.reset(); }).then(function () { btn.disabled = false; });
    });
  }

  // ---------- pages ----------
  var TABS = [['home', 'Home', '<path d="M4 11l8-7 8 7v9H4z"/><path d="M10 20v-6h4v6"/>'], ['events', 'My events', '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>'],
    ['items', 'My items', '<path d="M6 7h12l1 14H5z"/><path d="M9 7V6a3 3 0 0 1 6 0v1"/>'], ['money', 'Payments', '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/>'],
    ['me', 'My details', '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>']];
  function live() { return W.bookings.filter(function (b) { return b.status !== 'cancelled'; }); }
  function coming() { return live().filter(function (b) { return new Date(b.starts_at) > Date.now() - 432e5; }).sort(function (a, b) { return new Date(a.starts_at) - new Date(b.starts_at); }); }
  function left() { return live().filter(function (b) { return b.status !== 'requested'; }).reduce(function (n, b) { return n + b.fee_cents - b.paid_cents; }, 0); }
  function stat(label, value, note, svg) { var s = el('div', { class: 'crm-stat' }, [el('span'), el('b', { text: value }), el('small', { text: note })]); s.firstChild.innerHTML = '<svg viewBox="0 0 24 24">' + svg + '</svg>'; s.firstChild.appendChild(document.createTextNode(label)); return s; }
  function booking(b) {
    var pays = W.vendor.money === 'in', word = WORD[b.status];
    return el('div', { class: 'card bk' }, [
      el('div', { class: 'pic', style: b.cover_media_id ? "background-image:url('/media/" + Number(b.cover_media_id) + ".webp?size=thumb')" : "background-image:url('/img/p6.jpg')" }),
      el('div', { class: 'in' }, [el('span', { class: 'crm-badge ' + word[1], text: word[0] }), el('h3', { text: b.title }), el('p', { class: 'muted', text: day(b.starts_at) + ', ' + clock(b.starts_at) }), el('p', { class: 'muted', text: b.venue }),
        el('div', { class: 'facts2' }, [el('div', {}, [el('small', { text: 'Your spot' }), el('b', { text: b.stall || 'Not given yet' })]), el('div', {}, [el('small', { text: pays ? 'Stall fee' : 'We pay you' }), el('b', { text: b.fee_cents ? money(b.fee_cents) : 'To be agreed' })])]),
        b.fee_cents ? el('div', { class: 'bar', title: money(b.paid_cents) + ' of ' + money(b.fee_cents) }, [el('i', { style: 'width:' + Math.round(b.paid_cents / b.fee_cents * 100) + '%' })]) : null,
        b.fee_cents ? el('p', { class: 'hint', text: b.paid_cents >= b.fee_cents ? 'Fully paid' : money(b.paid_cents) + ' paid, ' + money(b.fee_cents - b.paid_cents) + ' left' }) : null,
        b.ask ? el('p', { class: 'hint', text: 'You asked: ' + b.ask }) : null,
        b.status === 'requested' ? el('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Take back my request', onclick: function () {
          var btn = this; UI.ask('Remove your request for ' + b.title + '?').then(function (y) { if (y) run(btn, call('DELETE', '/bookings/' + b.id), 'Request removed'); });
        } }) : null])]);
  }
  var PAGES = {
    home: function (p) {
      var v = W.vendor, next = coming()[0], owe = left();
      p.appendChild(el('div', { class: 'vn-hello' }, [el('div', { class: 'ini', text: v.name.charAt(0).toUpperCase() }), el('div', {}, [el('h2', { text: v.name }), el('p', { text: next ? 'Next up: ' + next.title + ', ' + day(next.starts_at) : v.status === 'approved' ? 'No events booked yet. Ask for a spot under My events.' : 'Welcome to your workspace.' })])]));
      if (v.status === 'pending') p.appendChild(el('div', { class: 'wait', text: 'We are looking at your application. You can already add your items and details. We will contact you on ' + v.phone + '.' }));
      p.appendChild(el('div', { class: 'crm-stats' }, [
        stat('Coming events', String(coming().length), coming().length ? 'Booked or asked for' : 'Nothing booked', TABS[1][2]), stat('Events done', String(W.bookings.filter(function (b) { return b.status === 'arrived'; }).length), 'With us so far', '<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
        stat('My items', String(W.items.length), W.items.filter(function (i) { return i.available; }).length + ' on sale', TABS[2][2]), stat(v.money === 'in' ? 'You still owe' : 'We still owe you', money(owe), owe ? 'See Payments' : 'All settled', TABS[3][2])]));
      if (next) p.appendChild(el('div', { class: 'cards' }, coming().slice(0, 3).map(booking)));
    },
    events: function (p) {
      if (W.open_events.length) {
        var ev = el('select', { id: 'askEv' }, W.open_events.map(function (e) { return el('option', { value: String(e.id), text: e.title + ', ' + day(e.starts_at) }); }));
        var ask = el('textarea', { id: 'askText', rows: '2', maxlength: '500', placeholder: 'For example: a corner spot, power for two fryers' });
        p.appendChild(el('div', { class: 'card' }, [el('h2', { text: 'Ask for a spot' }), el('form', { class: 'plain', onsubmit: function (e) { e.preventDefault(); run(this.querySelector('button'), call('POST', '/bookings', { event_id: Number(ev.value), ask: ask.value }), 'Request sent'); } }, [
          el('div', { class: 'wide' }, [el('label', { for: 'askEv', text: 'Event' }), ev]), el('div', { class: 'wide' }, [el('label', { for: 'askText', text: 'What you need' }), ask]), el('div', { class: 'wide' }, [el('button', { class: 'btn btn-dark', type: 'submit', text: 'Send request' })])])]));
      } else p.appendChild(el('div', { class: 'card none', text: W.vendor.status === 'approved' ? 'You have asked for every coming event. New ones show up here.' : 'You can ask for a spot as soon as we have approved you.' }));
      if (W.bookings.length) p.appendChild(el('div', { class: 'cards' }, W.bookings.map(booking)));
    },
    items: function (p) {
      var box = el('div', { class: 'card' }, [el('h2', { text: 'What you sell' }), el('p', { class: 'hint', text: 'The R&B team sees this list when they plan the night.' })]);
      function line(i) {
        var name = el('input', { type: 'text', maxlength: '100', value: i ? i.name : '', placeholder: 'Item name', 'aria-label': 'Item name' });
        var price = el('input', { type: 'text', inputmode: 'decimal', value: i ? String(i.price_cents / 100) : '', placeholder: 'Price $', 'aria-label': 'Price in dollars' });
        function send(btn, on) {
          var c = toCents(price.value); if (!name.value.trim() || isNaN(c)) { UI.toast('Please type a name and a price, for example 5 or 5.50.', 'bad'); return; }
          run(btn, call(i ? 'PUT' : 'POST', '/items' + (i ? '/' + i.id : ''), { name: name.value, price_cents: c, available: on }), i ? 'Saved' : 'Item added');
        }
        return el('div', { class: 'item' }, [name, price, el('button', { class: 'btn btn-sm ' + (i ? 'btn-light' : 'btn-dark'), type: 'button', text: i ? 'Save' : 'Add item', onclick: function () { send(this, i ? i.available : true); } }),
          i ? el('span', { class: 'btn-row' }, [el('button', { class: 'btn btn-sm ' + (i.available ? 'btn-green' : 'btn-light'), type: 'button', text: i.available ? 'On sale' : 'Sold out', onclick: function () { send(this, !i.available); } }),
            el('button', { class: 'btn btn-danger btn-sm', type: 'button', text: 'Remove', onclick: function () { var b = this; UI.ask('Remove ' + i.name + '?').then(function (y) { if (y) run(b, call('DELETE', '/items/' + i.id), 'Removed'); }); } })]) : el('span')]);
      }
      box.appendChild(line(null)); W.items.forEach(function (i) { box.appendChild(line(i)); }); p.appendChild(box);
    },
    money: function (p) {
      var rows = W.bookings.filter(function (b) { return b.fee_cents > 0; }), pays = W.vendor.money === 'in';
      var total = rows.reduce(function (n, b) { return n + b.paid_cents; }, 0);
      p.appendChild(el('div', { class: 'crm-stats' }, [stat(pays ? 'You still owe' : 'We still owe you', money(left()), left() ? 'Across confirmed events' : 'All settled', TABS[3][2]), stat(pays ? 'You have paid' : 'We have paid you', money(total), 'Since you joined', '<path d="M5 12.5l4.5 4.5L19 7.5"/>')]));
      var t = el('tbody', {}, rows.map(function (b) { var l = b.fee_cents - b.paid_cents; return el('tr', {}, [el('td', {}, [el('b', { text: b.title }), el('small', { class: 'vn-dir', text: day(b.starts_at) })]), el('td', { text: money(b.fee_cents) }), el('td', { text: money(b.paid_cents) }), el('td', {}, [el('span', { class: 'crm-badge ' + (l > 0 ? 'wait' : 'ok'), text: l > 0 ? money(l) + ' left' : 'Paid' })])]); }));
      p.appendChild(el('div', { class: 'crm-card' }, [rows.length ? el('div', { class: 'ct-table-wrap' }, [el('table', { class: 'ct-table' }, [el('thead', {}, [el('tr', {}, ['Event', pays ? 'Stall fee' : 'Agreed', 'Paid', 'Status'].map(function (h) { return el('th', { text: h }); }))]), t])]) : el('div', { class: 'none', text: 'No payments yet. Fees show up here once a spot is confirmed.' })]));
    },
    me: function (p) {
      var v = W.vendor, f = {};
      function row(k, label, max, area, wide) { f[k] = el(area ? 'textarea' : 'input', { id: 'm_' + k, type: area ? null : 'text', rows: area ? '3' : null, maxlength: max, value: v[k] || '' }); return el('div', { class: wide ? 'wide' : '' }, [el('label', { for: 'm_' + k, text: label }), f[k]]); }
      f.kind = el('select', { id: 'm_kind' }, W.kinds.map(function (k) { return el('option', { value: k, text: k }); })); f.kind.value = v.kind;
      p.appendChild(el('div', { class: 'card' }, [el('h2', { text: 'My business' }), el('form', { class: 'plain', onsubmit: function (e) { e.preventDefault(); var b = {}; Object.keys(f).forEach(function (k) { b[k] = f[k].value; }); run(this.querySelector('button'), call('PUT', '/details', b), 'Saved'); } }, [
        row('name', 'Business name', '120'), el('div', {}, [el('label', { for: 'm_kind', text: 'What you sell or do' }), f.kind]), row('contact_name', 'Your name', '120'), row('phone', 'WhatsApp number', '30'), row('city', 'City', '80'),
        el('div', {}, [el('label', { text: 'Email you log in with' }), el('input', { type: 'text', value: v.email, readonly: true })]), row('about', 'About your business', '1000', true, true), el('div', { class: 'wide' }, [el('button', { class: 'btn btn-dark', type: 'submit', text: 'Save' })])])]));
      var cur = el('input', { type: 'password', id: 'pwNow', autocomplete: 'current-password' }), nw = el('input', { type: 'password', id: 'pwNew', autocomplete: 'new-password' });
      p.appendChild(el('div', { class: 'card' }, [el('h2', { text: 'Change my password' }), el('form', { class: 'plain', onsubmit: function (e) { e.preventDefault(); var fm = this; run(fm.querySelector('button'), call('PUT', '/password', { current: cur.value, password: nw.value }).then(function (r) { fm.reset(); return r; }), 'Password changed. Other devices are logged out.'); } }, [
        el('div', {}, [el('label', { for: 'pwNow', text: 'Current password' }), cur]), el('div', {}, [el('label', { for: 'pwNew', text: 'New password' }), nw]), el('div', { class: 'wide' }, [el('button', { class: 'btn btn-dark', type: 'submit', text: 'Change password' })])])]));
    }
  };
  function render() {
    $('gate').hidden = true; $('app').hidden = false; $('brandName').textContent = W.vendor.name;
    var nav = $('nav'); nav.textContent = '';
    TABS.forEach(function (t) { var b = el('button', { role: 'tab', 'data-tab': t[0], 'aria-selected': t[0] === tab ? 'true' : 'false', type: 'button', onclick: function () { tab = t[0]; render(); window.scrollTo(0, 0); } }, [el('span', { class: 'bi', 'aria-hidden': 'true' }), t[1]]); b.firstChild.innerHTML = '<svg viewBox="0 0 24 24">' + t[2] + '</svg>'; nav.appendChild(b); });
    var name = TABS.filter(function (t) { return t[0] === tab; })[0][1]; $('title').textContent = name; $('crumb').textContent = name;
    var p = $('page'); p.textContent = ''; PAGES[tab](p);
  }
  $('logout').addEventListener('click', function () { call('POST', '/logout').then(function () { W = null; gate('login'); }).catch(function (e) { UI.toast(e.message, 'bad'); }); });

  // ---------- start ----------
  var m = /^#invite=([A-Za-z0-9_-]{40,50})$/.exec(location.hash);
  call('GET', '/session').then(function (s) {
    gate.kinds = s.kinds;
    if (m) { history.replaceState(null, '', '/vendor'); return call('POST', '/invite/look', { token: m[1] }).then(function (v) { gate('invite', { token: m[1], name: v.name, email: v.email }); }, function (e) { if (s.vendor) take(s); else gate('login'); UI.toast(e.message, 'bad'); }); }
    if (s.vendor) take(s); else gate('login');
  }).catch(function (e) { gate('login'); UI.toast(e.message, 'bad'); });
})();
