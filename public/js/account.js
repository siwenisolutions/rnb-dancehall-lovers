/* Your account: log in, or create one. Keeps your details ready for tickets
   and merch, and lists your orders. Talks to buyers.js on the server. */
(function () {
  'use strict';
  var R = window.RNB, el = R.el, t = R.t;
  var main = document.getElementById('accountMain');
  var account = null;
  var visitor = null;
  var authMode = 'login';
  try { if (new URLSearchParams(location.search).get('mode') === 'register') authMode = 'register'; } catch (e) { /* old browser */ }

  // /settings serves this same page; label it as Settings in the menu.
  if (/^\/settings\/?$/.test(location.pathname)) {
    document.title = 'Settings · RnB Dancehall Lovers';
    var settingsH1 = document.querySelector('.account-head .display');
    if (settingsH1) settingsH1.innerHTML = '<span class="outline">YOUR</span> SETTINGS';
    var settingsCrumb = document.querySelector('.account-head .crumbs b');
    if (settingsCrumb) settingsCrumb.textContent = 'Settings';
    var settingsIntro = document.querySelector('.account-head .account-intro');
    if (settingsIntro) settingsIntro.textContent = 'Your account settings: details, orders and password, all in one place.';
  }

  function money(c) { return R.money ? R.money(c) : '$' + (c / 100).toFixed(2); }
  function when(iso) {
    try { return new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Harare', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso)); }
    catch (e) { return ''; }
  }
  var STATUS = { pending: 'Awaiting payment', paid: 'Paid', failed: 'Failed', cancelled: 'Cancelled', sent: 'On the way', delivered: 'Delivered' };

  function post(path, body) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body || {}),
    }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; }); });
  }

  function field(label, name, attrs, saved) {
    var input = el(attrs && attrs.rows ? 'textarea' : 'input', Object.assign({ name: name, id: 'ac_' + name }, attrs || {}));
    if (saved && saved[name] !== undefined) input.value = saved[name];
    return el('div', { class: 'co-field' }, [el('label', { for: 'ac_' + name, text: label }), input]);
  }

  // ---------- signed out: log in or create an account ----------
  // Two panels: the brand side (theme colours, with the three steps) and the
  // form. No admin sign-in is ever shown here — that lives at its own address
  // and is not linked.
  var STEPS = [
    ['1', 'Register your account'],
    ['2', 'Set up your profile information'],
    ['3', 'Tickets and merch, ready to go']
  ];
  function authCard(mode) {
    var login = mode !== 'register';
    function go(next) { return function () { authCard(next); }; }
    var saved = {};
    try { saved = JSON.parse(localStorage.getItem('rnbBuyer') || '{}') || {}; } catch (e) { saved = {}; }
    // Their updates-signup / ticket details fill the form too.
    if (visitor) ['name', 'phone', 'email'].forEach(function (k) { if (visitor[k] && !saved[k]) saved[k] = visitor[k]; });
    var msg = el('p', { class: 'shop-msg', hidden: true });
    var form = el('form', { class: 'co-form auth-form', novalidate: true });
    var nameField = field('Your name', 'name', { autocomplete: 'name', maxlength: '120', required: true });
    var email = field('Email', 'email', { type: 'email', autocomplete: 'email', maxlength: '200', required: true }, saved);
    var phoneField = field('WhatsApp number', 'phone', { type: 'tel', autocomplete: 'tel', inputmode: 'tel', placeholder: '0771 234 567' }, saved);
    var password = field('Password', 'password', { type: 'password', autocomplete: login ? 'current-password' : 'new-password', required: true, minlength: '10' });
    var trap = el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', class: 'upd-trap', 'aria-hidden': 'true' });
    var tsBox = el('div', { class: 'ts-box' });
    var check = window.RnbCheck ? window.RnbCheck.attach(tsBox, login ? 'buyer_login' : 'buyer_register') : null;
    var newsBox = null;
    if (!login) {
      form.appendChild(nameField);
      form.appendChild(phoneField);
      form.appendChild(el('p', { class: 'co-hint', text: 'Used for delivery and event news only, never shared.' }));
    }
    form.appendChild(email);
    form.appendChild(password);
    form.appendChild(el('p', { class: 'co-hint', text: login
      ? 'Use the email and password you signed up with.'
      : 'At least 10 characters. A short sentence is easiest to remember.' }));
    if (!login) {
      newsBox = el('input', { type: 'checkbox', name: 'news', id: 'ac_news', value: 'yes' });
      form.appendChild(el('label', { class: 'auth-check', for: 'ac_news' }, [
        newsBox,
        el('span', { text: 'Send me event news and offers on WhatsApp or email. I can ask to stop at any time.' })
      ]));
    }
    form.appendChild(trap);
    form.appendChild(tsBox);
    form.appendChild(msg);
    var submit = el('button', { class: 'btn btn-primary btn-block auth-go', type: 'submit', text: login ? 'Log in' : 'Continue' });
    form.appendChild(submit);

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      msg.hidden = true;
      var data = { email: form.elements.email.value.trim(), password: form.elements.password.value };
      if (!login) {
        data.name = form.elements.name.value.trim();
        data.phone = form.elements.phone.value.trim();
        data.website = trap.value;
        data.news = newsBox && newsBox.checked === true;
      }
      if (!login && !data.name) { msg.textContent = 'Please add your name.'; msg.hidden = false; return; }
      submit.disabled = true;
      submit.textContent = login ? 'Logging in…' : 'Creating…';
      (check ? check.token(8000) : Promise.resolve('')).then(function (token) {
        if (token) data.turnstile = token;
        return post(login ? '/api/buyer/login' : '/api/buyer/register', data);
      }).then(function (j) {
        account = j.account;
        try { localStorage.setItem('rnbBuyer', JSON.stringify({ name: account.name, email: account.email, phone: account.phone })); } catch (err) { /* private mode */ }
        render();
      }).catch(function (err) {
        msg.textContent = err.message; msg.hidden = false;
        submit.disabled = false;
        submit.textContent = login ? 'Log in' : 'Continue';
        if (check) check.reset();
      });
    });

    var side = el('aside', { class: 'auth-side' }, [
      el('span', { class: 'auth-pill', text: 'RnB Dancehall Lovers' }),
      el('h2', { class: 'auth-side-h', text: login ? 'Welcome back to the floor.' : 'Start your Journey' }),
      el('p', { class: 'auth-side-p', text: login ? 'Log in to pick up where you left off.' : 'Follow these simple steps to set up your account.' }),
      el('div', { class: 'auth-steps' }, STEPS.map(function (s, i) {
        return el('div', { class: 'auth-step' + (i === 0 ? ' on' : '') }, [
          el('span', { class: 'auth-step-n', text: s[0] }),
          el('span', { class: 'auth-step-t', text: s[1] })
        ]);
      }))
    ]);
    var panel = el('div', { class: 'auth-panel' }, [
      el('h2', { class: 'auth-h', text: login ? 'Welcome back' : 'Join Us' }),
      el('p', { class: 'auth-sub', text: login
        ? 'Log in with the email and password you signed up with.'
        : 'One account for tickets and merch. Your details stay ready.' }),
      visitor && login ? el('div', { class: 'auth-visitor' }, [
        el('b', { text: 'Welcome back' + (visitor.name ? ', ' + visitor.name.split(' ')[0] : '') + '.' }),
        el('span', { text: visitor.email
          ? 'You joined the event updates list. Create your account to keep your tickets and orders in one place.'
          : 'You joined the event updates list. Add your email and a password to create your account.' }),
        el('button', { type: 'button', class: 'btn btn-primary btn-block', text: 'Create my account', onclick: go('register') })
      ]) : null,
      form,
      el('p', { class: 'auth-alt' }, [
        el('span', { text: login ? 'New here? ' : 'Already have an account? ' }),
        el('button', { type: 'button', class: 'auth-link', text: login ? 'Create an account' : 'Log in', onclick: go(login ? 'register' : 'login') })
      ]),
      el('p', { class: 'auth-terms' }, ['By continuing you agree to our ', el('a', { href: '/terms', target: '_blank', text: 'Terms' }), ' and ', el('a', { href: '/privacy', target: '_blank', text: 'Privacy Policy' }), '.'])
    ]);

    main.textContent = '';
    main.appendChild(el('div', { class: 'account-auth' }, [side, panel]));
  }

  // ---------- signed in: your details, orders, password, sign out ----------
  function detailsCard() {
    var msg = el('p', { class: 'shop-msg', hidden: true });
    var okMsg = el('p', { class: 'account-ok', hidden: true, text: 'Saved.' });
    var form = el('form', { class: 'co-form', novalidate: true });
    form.appendChild(field('Full name', 'name', { autocomplete: 'name', maxlength: '120' }, account));
    form.appendChild(field('Email', 'email', { type: 'email', autocomplete: 'email', maxlength: '200' }, account));
    form.appendChild(field('WhatsApp number', 'phone', { type: 'tel', autocomplete: 'tel', placeholder: '0771 234 567' }, account));
    form.appendChild(field('City / town', 'city', { autocomplete: 'address-level2', maxlength: '100' }, account));
    form.appendChild(field('Delivery address', 'address', { autocomplete: 'street-address', rows: '2', maxlength: '500' }, account));
    form.appendChild(msg);
    form.appendChild(okMsg);
    var submit = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Save my details' });
    form.appendChild(submit);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      msg.hidden = true; okMsg.hidden = true;
      var data = {};
      ['name', 'email', 'phone', 'city', 'address'].forEach(function (k) { if (form.elements[k]) data[k] = form.elements[k].value.trim(); });
      submit.disabled = true; submit.textContent = 'Saving…';
      fetch('/api/buyer/account', { method: 'PUT', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(data) })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; }); })
        .then(function (j) { account = j.account; okMsg.hidden = false; })
        .catch(function (err) { msg.textContent = err.message; msg.hidden = false; })
        .then(function () { submit.disabled = false; submit.textContent = 'Save my details'; });
    });
    return el('div', { class: 'account-card' }, [
      el('h2', { class: 'account-h', text: 'Your details' }),
      el('p', { class: 'account-sub', text: 'These fill in by themselves when you buy a ticket or order merch.' }),
      form
    ]);
  }

  function ordersCard(orders) {
    var card = el('div', { class: 'account-card' }, [
      el('h2', { class: 'account-h', text: 'Your orders' })
    ]);
    if (!orders || !orders.length) {
      card.appendChild(el('p', { class: 'account-sub', text: 'No orders yet. Anything you buy from the merch shop shows up here.' }));
      card.appendChild(el('a', { class: 'btn btn-outline', href: '/shop', text: 'Visit the shop' }));
      return card;
    }
    var list = el('div', { class: 'account-orders' });
    orders.forEach(function (o) {
      var items = Array.isArray(o.items) ? o.items : [];
      var count = items.reduce(function (n, i) { return n + (i.qty || 0); }, 0);
      var first = items[0] ? items[0].name : 'Order';
      list.appendChild(el('a', { class: 'account-order', href: '/shop?order=' + encodeURIComponent(o.ref) }, [
        el('div', { class: 'ao-main' }, [
          el('b', { text: first + (items.length > 1 ? ' +' + (items.length - 1) + ' more' : '') }),
          el('small', { text: o.ref + ' · ' + when(o.created_at) + (count ? ' · ' + count + ' item' + (count === 1 ? '' : 's') : '') })
        ]),
        el('div', { class: 'ao-side' }, [
          el('b', { text: money(o.total_cents) }),
          el('span', { class: 'ao-status ' + (o.status || ''), text: STATUS[o.status] || o.status })
        ])
      ]));
    });
    card.appendChild(list);
    return card;
  }

  function securityCard() {
    var msg = el('p', { class: 'shop-msg', hidden: true });
    var okMsg = el('p', { class: 'account-ok', hidden: true, text: 'Password changed. Your other devices are now signed out.' });
    var form = el('form', { class: 'co-form', novalidate: true });
    form.appendChild(field('Current password', 'current_password', { type: 'password', autocomplete: 'current-password' }));
    form.appendChild(field('New password', 'new_password', { type: 'password', autocomplete: 'new-password', minlength: '10' }));
    form.appendChild(el('p', { class: 'co-hint', text: 'At least 10 characters. A short sentence is easiest to remember.' }));
    form.appendChild(msg);
    form.appendChild(okMsg);
    var submit = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Change password' });
    form.appendChild(submit);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      msg.hidden = true; okMsg.hidden = true;
      submit.disabled = true; submit.textContent = 'Changing…';
      post('/api/buyer/password', { current_password: form.elements.current_password.value, new_password: form.elements.new_password.value })
        .then(function () { okMsg.hidden = false; form.reset(); })
        .catch(function (err) { msg.textContent = err.message; msg.hidden = false; })
        .then(function () { submit.disabled = false; submit.textContent = 'Change password'; });
    });
    return el('div', { class: 'account-card' }, [
      el('h2', { class: 'account-h', text: 'Password & security' }),
      el('p', { class: 'account-sub', text: 'Change the password you use to log in. Your other devices are signed out when you do.' }),
      form
    ]);
  }

  // Orders load from the server, so show the card straight away and swap it in.
  function ordersPane() {
    var wrap = el('div', { class: 'account-card' }, [
      el('h2', { class: 'account-h', text: 'Your orders' }),
      el('p', { class: 'account-sub', text: 'Loading…' })
    ]);
    R.api('/api/buyer/orders').then(function (d) {
      if (wrap.parentNode) wrap.parentNode.replaceChild(ordersCard(d.orders || []), wrap);
    }).catch(function () {
      if (!wrap.parentNode) return;
      wrap.textContent = '';
      wrap.appendChild(el('h2', { class: 'account-h', text: 'Your orders' }));
      wrap.appendChild(el('p', { class: 'account-sub', text: 'Your orders could not load. Please refresh.' }));
    });
    return wrap;
  }

  // ---------- signed in: a sidebar of sections beside the content ----------
  var SECTIONS = [
    { id: 'details', label: 'Your details', icon: 'edit', build: detailsCard },
    { id: 'orders', label: 'Your orders', icon: 'bag', build: null },
    { id: 'password', label: 'Password & security', icon: 'lock', build: securityCard }
  ];

  function render() {
    main.textContent = '';
    if (!account) { authCard(authMode); return; }
    var initials = (account.name || 'You').split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0); }).join('').toUpperCase();

    var pane = el('section', { class: 'account-pane', 'aria-live': 'polite' });
    var list = el('nav', { class: 'account-nav-list', 'aria-label': 'Account sections' });
    var buttons = {};
    function show(id) {
      Object.keys(buttons).forEach(function (k) {
        buttons[k].classList.toggle('is-on', k === id);
        buttons[k].setAttribute('aria-current', k === id ? 'true' : 'false');
      });
      pane.textContent = '';
      var s = null;
      SECTIONS.forEach(function (x) { if (x.id === id) s = x; });
      if (!s) return;
      pane.appendChild(s.build ? s.build() : ordersPane());
    }
    SECTIONS.forEach(function (s) {
      var b = el('button', { type: 'button', class: 'account-nav-item' }, [
        R.icon2 ? R.icon2(s.icon, 'account-nav-ico') : null,
        el('span', { text: s.label })
      ]);
      b.addEventListener('click', function () { show(s.id); });
      buttons[s.id] = b;
      list.appendChild(b);
    });

    var nav = el('aside', { class: 'account-nav' }, [
      el('span', { class: 'account-nav-brand', text: 'My account' }),
      list,
      el('div', { class: 'account-nav-user' }, [
        el('span', { class: 'account-avatar', 'aria-hidden': 'true', text: initials }),
        el('div', { class: 'account-nav-who' }, [
          el('b', { text: account.name || 'You' }),
          el('small', { text: account.email })
        ]),
        el('button', { type: 'button', class: 'account-signout', title: 'Sign out', onclick: signOut }, [
          R.icon2 ? R.icon2('back') : null,
          el('span', { class: 'account-signout-t', text: 'Sign out' })
        ])
      ])
    ]);

    main.appendChild(el('div', { class: 'account-app' }, [nav, pane]));
    show('details');
  }

  function signOut() {
    post('/api/buyer/logout', {}).then(function () {
      account = null;
      try { localStorage.removeItem('rnb-ticket-buyer'); } catch (e) { /* private mode */ }
      authCard('login');
    }).catch(function () { /* stay put */ });
  }

  R.api('/api/buyer').then(function (d) {
    account = d && d.account ? d.account : null;
    render();
  }).catch(function () { render(); });
  // Signed visitor cookie → their updates-signup profile (welcome-back card,
  // prefilled register form). Absent for brand-new browsers.
  Promise.resolve(R.visitor || R.api('/api/visitor')).then(function (v) {
    visitor = v && v.profile !== undefined ? v.profile : (v || null);
    if (!account) render();
  }).catch(function () { /* no profile */ });
})();
