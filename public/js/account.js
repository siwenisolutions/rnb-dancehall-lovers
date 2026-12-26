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

  function put(path, body) {
    return fetch(path, {
      method: 'PUT',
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

  // The other ways in — Google, Apple, phone — appear only for the methods
  // switched on for this site (the Worker's settings; see buyers.js), so the
  // page looks exactly as before until they are. Fixed, hand-written marks:
  // innerHTML is safe here (never anything a visitor typed).
  var MARKS = {
    google: '<svg viewBox="0 0 48 48" width="18" height="18"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.3 9 3.8l6.7-6.7C35.6 2.5 30.1 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.3 13.3 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.6 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.2 5.5-4.8 7.2l7.4 5.8c4.3-4.1 7.3-10 7.3-17.5z"/><path fill="#FBBC05" d="M10.5 28.4c-.5-1.4-.8-2.8-.8-4.4s.3-3 .8-4.4l-7.9-6.1C.9 16.7 0 20.3 0 24s.9 7.3 2.6 10.5l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.1 0 11.3-2 15-5.5l-7.4-5.8c-2 1.4-4.7 2.3-7.6 2.3-6.3 0-11.7-3.8-13.6-9.1l-7.9 6.1C6.5 42.6 14.6 48 24 48z"/></svg>',
    apple: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M16.4 12.9c0-2.2 1.8-3.3 1.9-3.4-1-1.5-2.6-1.7-3.2-1.7-1.4-.1-2.7.8-3.4.8-.7 0-1.8-.8-3-.8-1.5 0-3 .9-3.8 2.3-1.6 2.8-.4 7 1.2 9.3.8 1.1 1.7 2.4 2.9 2.3 1.2 0 1.6-.7 3-.7s1.8.7 3 .7 2-1.1 2.8-2.2c.9-1.3 1.2-2.5 1.3-2.6-.1 0-2.5-1-2.5-3.9zM14.3 6.3c.6-.8 1.1-1.9 1-3-.9 0-2 .6-2.7 1.4-.6.7-1.1 1.8-1 2.9 1 .1 2.1-.5 2.7-1.3z"/></svg>',
    phone: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M6.6 3.5h-2A1.6 1.6 0 0 0 3 5.2C3 13.4 10.6 21 18.8 21a1.6 1.6 0 0 0 1.7-1.6v-2a1.6 1.6 0 0 0-1.3-1.6l-2.3-.5a1.6 1.6 0 0 0-1.6.6l-.9 1.1a12.4 12.4 0 0 1-5.4-5.4l1.1-.9a1.6 1.6 0 0 0 .6-1.6l-.5-2.3a1.6 1.6 0 0 0-1.5-1.3z"/></svg>'
  };
  function mark(name) {
    var s = document.createElement('span');
    s.className = 'auth-mark';
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = MARKS[name] || MARKS.phone;
    return s;
  }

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

    // ---- the other ways in: Google, Apple, phone ----
    var methods = el('div', { class: 'auth-methods', hidden: true });
    var divider = el('div', { class: 'auth-divider' }, [el('span', { text: 'or' })]);
    var buttons = el('div', { class: 'auth-providers' });
    methods.appendChild(divider);
    methods.appendChild(buttons);

    var phoneBox = el('div', { class: 'auth-phone', hidden: true });
    var phoneMsg = el('p', { class: 'shop-msg', hidden: true });
    var phoneNote = el('p', { class: 'co-hint', text: '' });
    var otpPhone = el('input', { type: 'tel', id: 'ac_otp_phone', autocomplete: 'tel', inputmode: 'tel', placeholder: '0771 234 567', maxlength: '30' });
    var otpCode = el('input', { type: 'text', id: 'ac_otp_code', autocomplete: 'one-time-code', inputmode: 'numeric', placeholder: '123456', maxlength: '6' });
    var phoneTrap = el('input', { type: 'text', tabindex: '-1', autocomplete: 'off', class: 'upd-trap', 'aria-hidden': 'true' });
    var phoneTs = el('div', { class: 'ts-box' });
    var phoneCheck = null;
    function ensurePhoneCheck() {
      if (phoneCheck || !window.RnbCheck || !phoneTs.isConnected) return;
      phoneCheck = window.RnbCheck.attach(phoneTs, 'buyer_login');
    }
    var sendBtn = el('button', { type: 'button', class: 'btn btn-primary btn-block', text: 'Send code' });
    var verifyBtn = el('button', { type: 'button', class: 'btn btn-primary btn-block', text: 'Verify & sign in' });
    var stepPhone = el('div', { class: 'auth-phone-step' }, [
      el('label', { class: 'auth-phone-label', for: 'ac_otp_phone', text: 'Mobile number' }),
      otpPhone,
      el('p', { class: 'co-hint', text: 'We text you a 6-digit code. Standard message rates may apply.' })
    ]);
    stepPhone.appendChild(sendBtn);
    var stepCode = el('div', { class: 'auth-phone-step', hidden: true }, [
      el('label', { class: 'auth-phone-label', for: 'ac_otp_code', text: 'Enter the 6-digit code' }),
      otpCode,
      phoneNote
    ]);
    stepCode.appendChild(verifyBtn);
    function showPhone(on) {
      form.hidden = on;
      methods.hidden = on;
      phoneBox.hidden = !on;
      if (on) { phoneMsg.hidden = true; ensurePhoneCheck(); otpPhone.focus(); }
      else { stepPhone.hidden = false; stepCode.hidden = true; phoneMsg.hidden = true; }
    }
    var backBtn = el('button', { type: 'button', class: 'auth-link', text: login ? 'Use email and password instead' : 'Use email instead' });
    backBtn.addEventListener('click', function () { showPhone(false); });
    phoneBox.appendChild(stepPhone);
    phoneBox.appendChild(stepCode);
    phoneBox.appendChild(phoneTrap);
    phoneBox.appendChild(phoneTs);
    phoneBox.appendChild(phoneMsg);
    phoneBox.appendChild(el('p', { class: 'auth-alt' }, [backBtn]));

    sendBtn.addEventListener('click', function () {
      phoneMsg.hidden = true;
      var entered = otpPhone.value.trim();
      if (!entered) { phoneMsg.textContent = 'Please enter your mobile number.'; phoneMsg.hidden = false; otpPhone.focus(); return; }
      sendBtn.disabled = true; sendBtn.textContent = 'Sending…';
      ensurePhoneCheck();
      (phoneCheck ? phoneCheck.token(8000) : Promise.resolve('')).then(function (token) {
        var data = { phone: entered, website: phoneTrap.value };
        if (token) data.turnstile = token;
        return post('/api/buyer/phone/start', data);
      }).then(function () {
        stepPhone.hidden = true;
        stepCode.hidden = false;
        phoneNote.textContent = 'Code sent to ' + entered + '. It lasts 10 minutes.';
        otpCode.focus();
      }).catch(function (err) {
        phoneMsg.textContent = err.message; phoneMsg.hidden = false;
      }).then(function () {
        sendBtn.disabled = false; sendBtn.textContent = 'Send code';
        if (phoneCheck) phoneCheck.reset();
      });
    });

    verifyBtn.addEventListener('click', function () {
      phoneMsg.hidden = true;
      var code = otpCode.value.replace(/\D/g, '');
      if (code.length !== 6) { phoneMsg.textContent = 'Please enter the 6-digit code.'; phoneMsg.hidden = false; otpCode.focus(); return; }
      verifyBtn.disabled = true; verifyBtn.textContent = 'Checking…';
      (phoneCheck ? phoneCheck.token(8000) : Promise.resolve('')).then(function (token) {
        var data = { phone: otpPhone.value.trim(), code: code };
        if (token) data.turnstile = token;
        return post('/api/buyer/phone/verify', data);
      }).then(function (j) {
        account = j.account;
        try { localStorage.setItem('rnbBuyer', JSON.stringify({ name: account.name, email: account.email, phone: account.phone })); } catch (err) { /* private mode */ }
        render();
      }).catch(function (err) {
        phoneMsg.textContent = err.message; phoneMsg.hidden = false;
        verifyBtn.disabled = false; verifyBtn.textContent = 'Verify & sign in';
        if (phoneCheck) phoneCheck.reset();
      });
    });

    function providerButton(name, label) {
      var b = el('button', { type: 'button', class: 'btn btn-outline btn-block auth-provider' }, [
        mark(name),
        el('span', { text: label })
      ]);
      return b;
    }
    fetch('/api/buyer/providers', { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (p) {
        if (!p) return;
        var any = false;
        if (p.google) {
          any = true;
          var g = providerButton('google', 'Continue with Google');
          g.addEventListener('click', function () { location.href = '/api/buyer/oauth/google/start?next=' + encodeURIComponent(location.pathname); });
          buttons.appendChild(g);
        }
        if (p.apple) {
          any = true;
          var a = providerButton('apple', 'Continue with Apple');
          a.addEventListener('click', function () { location.href = '/api/buyer/oauth/apple/start?next=' + encodeURIComponent(location.pathname); });
          buttons.appendChild(a);
        }
        if (p.phone) {
          any = true;
          var ph = providerButton('phone', 'Continue with phone number');
          ph.addEventListener('click', function () { showPhone(true); });
          buttons.appendChild(ph);
        }
        if (any) methods.hidden = false;
      })
      .catch(function () { /* leave the email form on its own */ });

    // A provider that sent the buyer back with a problem (see buyers.js).
    var back = '';
    try { back = new URLSearchParams(location.search).get('error') || ''; } catch (e) { /* old browser */ }
    if (back) {
      var ERRORS = { expired: 'That sign-in link expired. Please try again.', cancelled: 'Sign-in was cancelled.', google: 'Google sign-in did not finish. Please try again.', apple: 'Apple sign-in did not finish. Please try again.' };
      msg.textContent = ERRORS[back] || 'That sign-in did not finish. Please try again.';
      msg.hidden = false;
    }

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
      methods,
      phoneBox,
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
  // The profile (photo, username, category, bio, link) and the delivery details
  // are saved together: PUT /api/buyer/profile then PUT /api/buyer/account.
  // The profile is the same one the RNB app shows — one account, both places.
  function detailsCard() {
    var msg = el('p', { class: 'shop-msg', hidden: true });
    var okMsg = el('p', { class: 'account-ok', hidden: true, text: 'Saved.' });
    var form = el('form', { class: 'co-form', novalidate: true });
    var photo = account.photo || '';

    form.appendChild(photoRow(function (v) { photo = v; }));
    form.appendChild(el('div', { class: 'profile-form-grid' }, [
      field('Name', 'name', { autocomplete: 'name', maxlength: '120', required: true }, account),
      field('Username', 'handle', { autocomplete: 'username', maxlength: '30', placeholder: 'yourname' }, account)
    ]));
    form.appendChild(field('Category', 'category', { maxlength: '60', placeholder: 'Music · Live events' }, account));
    form.appendChild(field('Bio', 'bio', { rows: '3', maxlength: '300', placeholder: 'Tell people a little about you' }, account));
    form.appendChild(field('Link', 'link', { maxlength: '200', placeholder: 'yourwebsite.com', inputmode: 'url' }, account));
    form.appendChild(el('p', { class: 'account-divider', text: 'Delivery details' }));
    form.appendChild(field('Email', 'email', { type: 'email', autocomplete: 'email', maxlength: '200' }, account));
    form.appendChild(field('WhatsApp number', 'phone', { type: 'tel', autocomplete: 'tel', placeholder: '0771 234 567' }, account));
    form.appendChild(field('City / town', 'city', { autocomplete: 'address-level2', maxlength: '100' }, account));
    form.appendChild(field('Delivery address', 'address', { autocomplete: 'street-address', rows: '2', maxlength: '500' }, account));
    form.appendChild(msg);
    form.appendChild(okMsg);
    var submit = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Save profile' });
    form.appendChild(submit);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      msg.hidden = true; okMsg.hidden = true;
      var profile = {};
      ['name', 'handle', 'category', 'bio', 'link'].forEach(function (k) { if (form.elements[k]) profile[k] = form.elements[k].value.trim(); });
      profile.photo = photo;
      var contact = {};
      ['name', 'email', 'phone', 'city', 'address'].forEach(function (k) { if (form.elements[k]) contact[k] = form.elements[k].value.trim(); });
      submit.disabled = true; submit.textContent = 'Saving…';
      put('/api/buyer/profile', profile)
        .then(function (j) { account = j.account; return put('/api/buyer/account', contact); })
        .then(function (j) { account = j.account; okMsg.hidden = false; })
        .catch(function (err) { msg.textContent = err.message; msg.hidden = false; })
        .then(function () { submit.disabled = false; submit.textContent = 'Save profile'; });
    });
    return el('div', { class: 'account-card' }, [
      el('h2', { class: 'account-h', text: 'Edit profile' }),
      el('p', { class: 'account-sub', text: 'Your photo, username and bio appear on your profile. Your delivery details fill in by themselves at checkout.' }),
      form
    ]);
  }

  // The avatar with its photo picker: a square crop resized in the browser
  // (like the RNB app), so a large camera photo never leaves the device whole.
  function photoRow(onChange) {
    var inner = el('span', { class: 'profile-av-in' });
    function paint(src) {
      inner.textContent = '';
      if (src) inner.appendChild(el('img', { src: src, alt: '' }));
      else inner.appendChild(el('span', { class: 'profile-av-ini', text: initialsOf(account.name) }));
    }
    paint(account.photo);
    var file = el('input', { type: 'file', accept: 'image/*', id: 'ac_photo', hidden: true });
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      if (!f) return;
      resizeSquare(f, 256, function (dataUrl) { onChange(dataUrl); paint(dataUrl); });
    });
    return el('div', { class: 'profile-photo-row' }, [
      el('span', { class: 'profile-av sm' }, [inner]),
      el('div', { class: 'profile-photo-side' }, [
        el('b', { text: 'Profile photo' }),
        el('small', { text: 'A square picture looks best. JPG or PNG.' }),
        el('label', { class: 'profile-photo-btn', for: 'ac_photo', text: 'Change photo' })
      ]),
      file
    ]);
  }

  function resizeSquare(file, size, cb) {
    var url = URL.createObjectURL(file);
    var im = new Image();
    im.onload = function () {
      var s = Math.min(im.width, im.height);
      var c = document.createElement('canvas');
      c.width = c.height = size;
      c.getContext('2d').drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(url);
      try { cb(c.toDataURL('image/jpeg', 0.82)); } catch (e) { cb(''); }
    };
    im.onerror = function () { URL.revokeObjectURL(url); cb(''); };
    im.src = url;
  }

  function initialsOf(name) {
    return (name || 'You').split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0); }).join('').toUpperCase();
  }

  // A username always shows: one they saved, or one worked out from their
  // email/name until they pick their own.
  function handleOf(a) {
    if (a.handle) return a.handle;
    var base = String(a.email || a.name || 'you').split('@')[0].replace(/[^a-zA-Z0-9._]/g, '').toLowerCase();
    return base.slice(0, 30) || 'you';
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

  // ---------- signed in: an Instagram-style profile with sections ----------
  var SECTIONS = [
    { id: 'details', label: 'Your details', tab: 'Details', icon: 'edit', build: detailsCard },
    { id: 'orders', label: 'Your orders', tab: 'Orders', icon: 'bag', build: null },
    { id: 'password', label: 'Password & security', tab: 'Security', icon: 'lock', build: securityCard }
  ];

  function sinceOf(iso) {
    if (!iso) return '—';
    var y = new Date(iso).getFullYear();
    return isNaN(y) ? '—' : String(y);
  }
  function itemsIn(list) {
    return (list || []).reduce(function (n, o) {
      var it = Array.isArray(o.items) ? o.items : [];
      return n + it.reduce(function (m, i) { return m + (i.qty || 0); }, 0);
    }, 0);
  }
  function loadingCard() {
    return el('div', { class: 'account-card' }, [
      el('h2', { class: 'account-h', text: 'Your orders' }),
      el('p', { class: 'account-sub', text: 'Loading…' })
    ]);
  }
  function shareProfile() {
    var url = location.origin + '/account';
    if (navigator.share) { navigator.share({ title: 'RnB Dancehall Lovers', url: url }).catch(function () {}); return; }
    if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(url).then(function () { alert('Profile link copied.'); }, function () {}); return; }
    window.prompt('Copy this link:', url);
  }

  function render() {
    main.textContent = '';
    if (!account) { authCard(authMode); return; }
    var current = 'details';
    var orders = null; // the buyer's orders load once per visit and feed the stats

    var pane = el('section', { class: 'account-pane', 'aria-live': 'polite' });
    var navBtns = {}, tabBtns = {};
    function select(id) {
      current = id;
      Object.keys(navBtns).forEach(function (k) {
        navBtns[k].classList.toggle('is-on', k === id);
        navBtns[k].setAttribute('aria-current', k === id ? 'true' : 'false');
      });
      Object.keys(tabBtns).forEach(function (k) {
        tabBtns[k].classList.toggle('is-on', k === id);
        tabBtns[k].setAttribute('aria-selected', k === id ? 'true' : 'false');
      });
      fill();
    }
    function fill() {
      pane.textContent = '';
      var s = null;
      SECTIONS.forEach(function (x) { if (x.id === current) s = x; });
      if (!s) return;
      if (!s.build) { pane.appendChild(orders === null ? loadingCard() : ordersCard(orders)); return; }
      pane.appendChild(s.build());
    }

    // ---- the profile header, laid out like the app's profile ----
    // The RNB logo and the handle sit on the cover with round buttons on the
    // right; the avatar carries the little "add a photo" badge; the stats read
    // Orders / Items / Since (the account's own numbers, not a social graph).
    var avInner = el('span', { class: 'profile-av-in' }, [
      account.photo ? el('img', { src: account.photo, alt: '' })
        : el('span', { class: 'profile-av-ini', text: initialsOf(account.name) })
    ]);
    var avatar = el('button', { type: 'button', class: 'profile-av', 'aria-label': 'Edit your profile photo', onclick: function () { select('details'); } }, [
      avInner,
      R.icon2 ? el('i', { class: 'pplus' }, [R.icon2('plus')]) : null
    ]);
    var ordersStat = pstat('0', 'Orders', function () { select('orders'); });
    var itemsStat = pstat('0', 'Items', null);
    var stats = el('div', { class: 'profile-stats' }, [ordersStat, itemsStat, pstat(sinceOf(account.created_at), 'Since', null)]);
    var meta = el('div', { class: 'profile-meta' }, [
      el('div', { class: 'profile-name', text: account.name || 'You' }),
      el('div', { class: 'profile-handle', text: '@' + handleOf(account) }),
      account.category ? el('div', { class: 'profile-cat', text: account.category }) : null,
      account.bio ? el('div', { class: 'profile-bio', text: account.bio }) : null,
      account.link ? el('div', { class: 'profile-link' }, [
        el('a', { href: account.link, target: '_blank', rel: 'noopener nofollow', text: account.link.replace(/^https?:\/\//, '') })
      ]) : null
    ]);
    var actions = el('div', { class: 'profile-actions' }, [
      el('button', { type: 'button', class: 'btn btn-dark btn-pill', onclick: function () { select('details'); } }, [
        R.icon2 ? R.icon2('edit') : null, el('span', { text: 'Edit profile' })
      ]),
      el('button', { type: 'button', class: 'btn btn-outline btn-pill', onclick: shareProfile }, [
        R.icon2 ? R.icon2('share') : null, el('span', { text: 'Share profile' })
      ])
    ]);
    function circ(name, label, onclick) {
      return el('button', { type: 'button', class: 'circ', 'aria-label': label, title: label, onclick: onclick }, [R.icon2 ? R.icon2(name) : null]);
    }
    var coverTop = el('div', { class: 'phero-top' }, [
      el('div', { class: 'phero-id' }, [
        el('img', { class: 'phero-logo', src: '/img/logo.png', alt: '' }),
        el('button', { type: 'button', class: 'phd', 'aria-label': 'Account menu', onclick: focusNav }, [
          el('b', { text: '@' + handleOf(account) }),
          R.icon2 ? R.icon2('chev') : null
        ])
      ]),
      el('div', { class: 'phero-btns' }, [
        circ('share', 'Share profile', shareProfile),
        circ('menu', 'Account menu', focusNav)
      ])
    ]);
    var hero = el('div', { class: 'profile-card' }, [
      el('div', { class: 'profile-cover' }, [coverTop]),
      el('div', { class: 'profile-body' }, [el('div', { class: 'profile-top' }, [avatar, stats]), meta, actions])
    ]);

    // ---- tabs, Instagram style ----
    var tabs = el('div', { class: 'profile-tabs', role: 'tablist' });
    SECTIONS.forEach(function (s) {
      var b = el('button', { type: 'button', class: 'profile-tab', role: 'tab' }, [
        R.icon2 ? R.icon2(s.icon) : null, el('span', { text: s.tab })
      ]);
      b.addEventListener('click', function () { select(s.id); });
      tabBtns[s.id] = b;
      tabs.appendChild(b);
    });

    // ---- the section menu: narrower, on the right, with the RNB logo ----
    var list = el('nav', { class: 'account-nav-list', 'aria-label': 'Account sections' });
    SECTIONS.forEach(function (s) {
      var b = el('button', { type: 'button', class: 'account-nav-item' }, [
        R.icon2 ? R.icon2(s.icon, 'account-nav-ico') : null, el('span', { text: s.label })
      ]);
      b.addEventListener('click', function () { select(s.id); });
      navBtns[s.id] = b;
      list.appendChild(b);
    });
    var nav = el('aside', { class: 'account-nav' }, [
      el('div', { class: 'account-nav-brand' }, [
        el('img', { class: 'account-nav-logo', src: '/img/logo.png', alt: '' }),
        el('span', { class: 'account-nav-cap', text: 'My account' })
      ]),
      list,
      el('div', { class: 'account-nav-user' }, [
        el('span', { class: 'account-avatar', 'aria-hidden': 'true', text: initialsOf(account.name) }),
        el('div', { class: 'account-nav-who' }, [
          el('b', { text: account.name || 'You' }),
          el('small', { text: account.email || ('@' + handleOf(account)) })
        ]),
        el('button', { type: 'button', class: 'account-signout', title: 'Sign out', onclick: signOut }, [
          R.icon2 ? R.icon2('back') : null,
          el('span', { class: 'account-signout-t', text: 'Sign out' })
        ])
      ])
    ]);

    // The cover's handle and menu buttons point at the section menu: bring it
    // into view and flash it, so on a phone (where the menu sits at the top)
    // tapping the handle shows where the sections are.
    function focusNav() {
      var box = nav || document.querySelector('.account-nav');
      if (!box) return;
      try { box.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { box.scrollIntoView(); }
      box.classList.add('is-flash');
      setTimeout(function () { box.classList.remove('is-flash'); }, 1200);
    }

    main.appendChild(el('div', { class: 'account-app' }, [
      el('div', { class: 'account-col' }, [hero, tabs, pane]),
      nav
    ]));
    select('details');

    // Orders feed the stats and the orders section; load them once.
    R.api('/api/buyer/orders').then(function (d) {
      orders = d.orders || [];
    }).catch(function () { orders = []; }).then(function () {
      ordersStat.querySelector('b').textContent = String(orders.length);
      itemsStat.querySelector('b').textContent = String(itemsIn(orders));
      if (current === 'orders') fill();
    });
  }

  function pstat(value, label, onclick) {
    var b = el(onclick ? 'button' : 'div', { type: onclick ? 'button' : null, class: 'pstat', onclick: onclick });
    b.appendChild(el('b', { text: value }));
    b.appendChild(el('span', { text: label }));
    return b;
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
