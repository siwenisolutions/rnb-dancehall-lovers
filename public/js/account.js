/* Your account: log in, or create one. Keeps your details ready for tickets
   and merch, and lists your orders. Talks to buyers.js on the server. */
(function () {
  'use strict';
  var R = window.RNB, el = R.el, t = R.t;
  var main = document.getElementById('accountMain');
  var account = null;
  var authMode = 'login';
  try { if (new URLSearchParams(location.search).get('mode') === 'register') authMode = 'register'; } catch (e) { /* old browser */ }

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
  function authCard(mode) {
    var login = mode !== 'register';
    var saved = {};
    try { saved = JSON.parse(localStorage.getItem('rnbBuyer') || '{}') || {}; } catch (e) { saved = {}; }
    var msg = el('p', { class: 'shop-msg', hidden: true });
    var form = el('form', { class: 'co-form', novalidate: true });
    var nameField = field('Your name', 'name', { autocomplete: 'name', maxlength: '120', required: true });
    var email = field('Email', 'email', { type: 'email', autocomplete: 'email', maxlength: '200', required: true }, saved);
    var phoneField = field('WhatsApp number', 'phone', { type: 'tel', autocomplete: 'tel', placeholder: '0771 234 567' }, saved);
    var password = field('Password', 'password', { type: 'password', autocomplete: login ? 'current-password' : 'new-password', required: true, minlength: '10' });
    var trap = el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', class: 'upd-trap', 'aria-hidden': 'true' });
    var tsBox = el('div', { class: 'ts-box' });
    var check = window.RnbCheck ? window.RnbCheck.attach(tsBox, login ? 'buyer_login' : 'buyer_register') : null;
    if (!login) {
      form.appendChild(nameField);
      form.appendChild(el('p', { class: 'co-hint', text: 'We only use your number for delivery and event updates you ask for.' }));
    }
    form.appendChild(email);
    if (!login) form.appendChild(phoneField);
    form.appendChild(password);
    if (!login) form.appendChild(el('p', { class: 'co-hint', text: 'Use at least 10 characters. A short sentence is easiest to remember.' }));
    form.appendChild(trap);
    form.appendChild(tsBox);
    form.appendChild(msg);
    var submit = el('button', { class: 'btn btn-primary btn-block', type: 'submit', text: login ? 'Log in' : 'Create my account' });
    form.appendChild(submit);
    form.appendChild(el('p', { class: 'account-switch' }, [
      login ? "New here? " : 'Already have an account? ',
      el('button', { type: 'button', class: 'account-link', text: login ? 'Create one' : 'Log in', onclick: function () { authCard(login ? 'register' : 'login'); } })
    ]));

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      msg.hidden = true;
      var data = { email: form.elements.email.value.trim(), password: form.elements.password.value };
      if (!login) { data.name = form.elements.name.value.trim(); data.phone = form.elements.phone.value.trim(); data.website = trap.value; }
      if (!login && !data.name) { msg.textContent = 'Please add your name.'; msg.hidden = false; return; }
      submit.disabled = true;
      submit.textContent = login ? 'Logging in…' : 'Creating…';
      (check ? check.token(8000) : Promise.resolve('')).then(function (token) {
        if (token) data.turnstile = token;
        return post(login ? '/api/buyer/login' : '/api/buyer/register', data);
      }).then(function (j) {
        account = j.account;
        render();
      }).catch(function (err) {
        msg.textContent = err.message; msg.hidden = false;
        submit.disabled = false;
        submit.textContent = login ? 'Log in' : 'Create my account';
        if (check) check.reset();
      });
    });

    main.textContent = '';
    main.appendChild(el('div', { class: 'account-card' }, [
      el('h2', { class: 'account-h', text: login ? 'Log in' : 'Create your account' }),
      el('p', { class: 'account-sub', text: login
        ? 'Your details and orders are waiting for you.'
        : 'One account for tickets and merch. Your details are then always ready.' }),
      form
    ]));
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

  function passwordCard() {
    var msg = el('p', { class: 'shop-msg', hidden: true });
    var okMsg = el('p', { class: 'account-ok', hidden: true, text: 'Password changed. Your other devices are now signed out.' });
    var form = el('form', { class: 'co-form', novalidate: true });
    form.appendChild(field('Current password', 'current_password', { type: 'password', autocomplete: 'current-password' }));
    form.appendChild(field('New password', 'new_password', { type: 'password', autocomplete: 'new-password', minlength: '10' }));
    form.appendChild(msg);
    form.appendChild(okMsg);
    var submit = el('button', { class: 'btn btn-outline', type: 'submit', text: 'Change password' });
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
    var box = el('div', { class: 'account-card account-accordion' });
    var body = el('div', { class: 'account-acc-body', hidden: true }, [form]);
    var head = el('button', { type: 'button', class: 'account-acc-head', 'aria-expanded': 'false' }, [
      el('span', { text: 'Change your password' }), el('span', { class: 'account-chev', 'aria-hidden': 'true', text: '⌄' })
    ]);
    head.addEventListener('click', function () {
      var open = body.hidden;
      body.hidden = !open;
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
      box.classList.toggle('open', open);
    });
    box.appendChild(head);
    box.appendChild(body);
    return box;
  }

  function render() {
    main.textContent = '';
    if (!account) { authCard(authMode); return; }
    var first = (account.name || '').split(/\s+/)[0] || 'there';
    var head = el('div', { class: 'account-welcome' }, [
      el('div', {}, [
        el('p', { class: 'account-hi', text: 'Welcome back, ' + first }),
        el('small', { text: account.email })
      ]),
      el('button', { type: 'button', class: 'btn btn-outline btn-pill', text: 'Sign out', onclick: signOut })
    ]);
    main.appendChild(head);
    main.appendChild(detailsCard());
    var ordersWrap = el('div', { class: 'account-card' }, [
      el('h2', { class: 'account-h', text: 'Your orders' }),
      el('p', { class: 'account-sub', text: 'Loading…' })
    ]);
    main.appendChild(ordersWrap);
    main.appendChild(passwordCard());
    R.api('/api/buyer/orders').then(function (d) {
      var fresh = ordersCard(d.orders || []);
      ordersWrap.parentNode.replaceChild(fresh, ordersWrap);
    }).catch(function () {
      ordersWrap.textContent = '';
      ordersWrap.appendChild(el('h2', { class: 'account-h', text: 'Your orders' }));
      ordersWrap.appendChild(el('p', { class: 'account-sub', text: 'Your orders could not load. Please refresh.' }));
    });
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
})();
