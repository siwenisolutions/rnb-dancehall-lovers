/* Your account: log in, or create one. Keeps your details ready for tickets
   and merch, and lists your orders. Talks to buyers.js on the server. */
(function () {
  'use strict';
  var R = window.RNB, el = R.el, t = R.t;
  var main = document.getElementById('accountMain');
  var account = null;
  var visitor = null;
  var orders = null;
  var ready = false; // true once /api/buyer has answered (no sign-in flash before then)
  var authMode = 'login';
  // The emailed "choose a new password" link. Taken out of the address straight away.
  var resetToken = (/^#reset=([\w.-]+)$/.exec(location.hash) || [])[1] || '';
  if (resetToken) history.replaceState(null, '', location.pathname);
  try { var asked = new URLSearchParams(location.search); if (asked.get('mode') === 'register') authMode = 'register'; if (asked.get('forgot')) authMode = 'forgot'; } catch (e) { /* old browser */ }

  // /settings serves this same page; label it as Settings in the menu.
  if (/^\/settings\/?$/.test(location.pathname)) {
    document.title = 'Settings · RnB Dancehall Lovers';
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
    }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw Object.assign(new Error(j.error || 'Something went wrong.'), { code: j.code }); return j; }); });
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
  // form. No admin sign-in is ever shown here, that lives at its own address
  // and is not linked.
  var STEPS = [
    ['1', 'Register your account'],
    ['2', 'Set up your profile information'],
    ['3', 'Tickets and merch, ready to go']
  ];

  // The other ways in, Google, Apple, phone, appear only for the methods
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

  // Forgot password: ask for the email, or (from the emailed link) choose the new password.
  function passwordCard(token, typed) {
    var msg = el('p', { class: 'shop-msg', hidden: true });
    var form = el('form', { class: 'co-form auth-form', novalidate: true, 'data-reset': '1' });
    form.appendChild(token
      ? field('New password', 'password', { type: 'password', autocomplete: 'new-password', required: true, minlength: '10' })
      : field('Email', 'email', { type: 'email', autocomplete: 'email', maxlength: '200', required: true }, { email: typed || '' }));
    if (token) form.appendChild(el('p', { class: 'co-hint', text: 'At least 10 characters. A short sentence is easiest to remember.' }));
    var tsBox = el('div', { class: 'ts-box' });
    var check = window.RnbCheck ? window.RnbCheck.attach(tsBox, 'buyer_login') : null;
    var submit = el('button', { class: 'btn btn-primary btn-block auth-go', type: 'submit', text: token ? 'Save password' : 'Email me a link' });
    [tsBox, msg, submit].forEach(function (n) { form.appendChild(n); });
    var title = el('h2', { class: 'auth-h', text: token ? 'Choose a new password' : 'Forgot password' });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      msg.hidden = true; submit.disabled = true;
      (check ? check.token(8000) : Promise.resolve('')).then(function (t) {
        var data = token ? { token: token, password: form.elements.password.value } : { email: form.elements.email.value.trim() };
        if (t) data.turnstile = t;
        return post(token ? '/api/buyer/reset' : '/api/buyer/forgot', data);
      }).then(function (j) {
        if (token && j.login) { authCard('login'); return; } // two-step login still asks for its code
        if (token) { account = j.account; render(); return; }
        title.textContent = 'Check your email';
        form.textContent = '';
        form.appendChild(el('p', { text: 'If that email has an account, a link to choose a new password is on its way. It works for one hour.' }));
      }).catch(function (err) {
        msg.textContent = err.message; msg.hidden = false; submit.disabled = false;
        if (check) check.reset();
      });
    });
    main.textContent = '';
    main.appendChild(headerVideo());
    main.appendChild(el('div', { class: 'account-auth solo' }, [el('div', { class: 'auth-panel' }, [title, form,
      el('p', { class: 'auth-alt' }, [el('button', { type: 'button', class: 'auth-link', text: 'Back to log in', onclick: function () { authCard('login'); } })])])]));
    window.scrollTo({ top: 0, behavior: 'instant' });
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
    // An icon in each box, and a way to check the password before sending it.
    var ICON = { email: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>', name: '<circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/>', phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>', password: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>' };
    [[nameField, 'name'], [email, 'email'], [phoneField, 'phone'], [password, 'password']].forEach(function (x) {
      var input = x[0].querySelector('input'), box = document.createElement('div');
      box.className = 'auth-ic' + (x[1] === 'password' ? ' pw' : '');
      box.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICON[x[1]] + '</svg>';
      input.parentNode.insertBefore(box, input);
      box.appendChild(input);
      if (x[1] !== 'password') return;
      var show = el('button', { type: 'button', class: 'auth-show', text: 'Show', 'aria-label': 'Show password' });
      show.addEventListener('click', function () {
        var on = input.type === 'password';
        input.type = on ? 'text' : 'password';
        show.textContent = on ? 'Hide' : 'Show';
        show.setAttribute('aria-label', on ? 'Hide password' : 'Show password');
      });
      box.appendChild(show);
    });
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
    // Shown only once the website can send email (see /api/buyer/providers).
    var forgot = el('p', { class: 'auth-alt', hidden: true }, [el('button', { type: 'button', class: 'auth-link', text: 'Forgot password?', onclick: function () { passwordCard('', form.elements.email.value.trim()); } })]);
    if (login) form.appendChild(forgot);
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
    // Under 16: a parent or guardian is asked by email first (buyers.js).
    var young = null, parent = null;
    if (!login) {
      young = el('input', { type: 'checkbox', id: 'ac_young' });
      parent = el('div', { hidden: true }, [
        el('p', { class: 'co-hint', text: 'We will email your parent or guardian. You can log in once they say yes.' }),
        field('Parent or guardian’s name', 'guardian_name', { autocomplete: 'off', maxlength: '100' }),
        field('Parent or guardian’s email', 'guardian_email', { type: 'email', autocomplete: 'off', maxlength: '200' })]);
      young.addEventListener('change', function () { parent.hidden = !young.checked; });
      form.appendChild(el('label', { class: 'auth-check', for: 'ac_young' }, [young, el('span', { text: 'I am under 16' })]));
      form.appendChild(parent);
    }
    // Two-step login: shown once the password was right and the account asks for a code.
    var codeBox = el('div', { class: 'auth-code', hidden: true }, [
      field('Code from your authenticator app, or a recovery code', 'code', { autocomplete: 'one-time-code', maxlength: '12' }),
      el('p', { class: 'auth-alt' }, [el('button', { type: 'button', class: 'auth-link', text: 'Email me a code instead', onclick: function () { send(true); } })])]);
    if (login) form.appendChild(codeBox);
    form.appendChild(trap);
    form.appendChild(tsBox);
    form.appendChild(msg);
    var submit = el('button', { class: 'btn btn-primary btn-block auth-go', type: 'submit', text: login ? 'Log in' : 'Continue' });
    form.appendChild(submit);

    form.addEventListener('submit', function (e) { e.preventDefault(); send(false); });
    function send(emailCode) {
      msg.hidden = true;
      var data = { email: form.elements.email.value.trim(), password: form.elements.password.value };
      if (login && !codeBox.hidden) data.code = form.elements.code.value.trim();
      if (emailCode) data.send_code = true;
      if (!login) {
        data.name = form.elements.name.value.trim();
        data.phone = form.elements.phone.value.trim();
        data.website = trap.value;
        data.news = newsBox && newsBox.checked === true;
        if (young.checked) { data.under16 = true; data.guardian_name = form.elements.guardian_name.value.trim(); data.guardian_email = form.elements.guardian_email.value.trim(); }
        try { var ref = localStorage.getItem('rnb_ref'); if (ref) data.ref = ref; } catch (e2) { /* no invite */ }
      }
      if (!login && !data.name) { msg.textContent = 'Please add your name.'; msg.hidden = false; return; }
      submit.disabled = true;
      submit.textContent = login ? 'Logging in…' : 'Creating…';
      (check ? check.token(8000) : Promise.resolve('')).then(function (token) {
        if (token) data.turnstile = token;
        return post(login ? '/api/buyer/login' : '/api/buyer/register', data);
      }).then(function (j) {
        if (j.waiting) { form.textContent = ''; form.appendChild(el('p', { text: j.message })); return; }
        account = j.account;
        try { localStorage.setItem('rnbBuyer', JSON.stringify({ name: account.name, email: account.email, phone: account.phone })); } catch (err) { /* private mode */ }
        render(); goWallet();
      }).catch(function (err) {
        if (login) { codeBox.hidden = err.code !== 'need_2fa'; form.elements.code.value = ''; if (!codeBox.hidden) form.elements.code.focus(); }
        msg.textContent = err.message; msg.hidden = false;
        submit.disabled = false;
        submit.textContent = login ? 'Log in' : 'Continue';
        if (check) check.reset();
      });
    }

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
        render(); goWallet();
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
        forgot.hidden = !p.reset;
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
      var ERRORS = { expired: 'That sign-in link expired. Please try again.', cancelled: 'Sign-in was cancelled.', password: 'This account uses its email and password to log in.', google: 'Google sign-in did not finish. Please try again.', apple: 'Apple sign-in did not finish. Please try again.' };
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
    main.appendChild(headerVideo());
    main.appendChild(el('div', { class: 'account-auth' }, [side, panel]));
  }
  // The home page's header video, playing behind the login card.
  var authBg = null;
  function headerVideo() {
    if (authBg) return authBg; // kept between Log in and Join Us, so it never restarts
    authBg = el('div', { class: 'auth-bg', 'aria-hidden': 'true' });
    if (window.matchMedia('(prefers-reduced-motion:reduce)').matches) return authBg;
    R.api('/api/home').then(function (d) {
      var hero = ((d.slots || {}).hero || []).filter(function (m) { return /^video\//.test(m.mime || ''); })[0];
      if (!hero) return;
      var v = el('video', { autoplay: true, loop: true, playsinline: true, preload: 'auto', disablepictureinpicture: true });
      v.muted = true; v.setAttribute('muted', '');
      v.src = window.matchMedia('(min-width:1025px)').matches ? '/video/home-desktop.mp4' : (d.video_base || '') + '/media/' + hero.id;
      v.addEventListener('playing', function () { v.classList.add('on'); });
      authBg.appendChild(v);
      function play() { var p = v.play(); if (p && p.catch) p.catch(function () { document.addEventListener('pointerdown', play, { once: true }); }); }
      play();
    }).catch(function () { /* the photo stays */ });
    return authBg;
  }

  // ---------- signed in: your details, orders, password, sign out ----------
  // The contact fields, the same in the profile form and under My credit.
  // Changing the email asks for the password, as the server does.
  function contactFields() {
    var email = field('Email', 'email', { type: 'email', autocomplete: 'email', maxlength: '200' }, account);
    var pass = field('Your current password', 'current_password', { type: 'password', autocomplete: 'current-password' });
    pass.hidden = true;
    email.querySelector('input').addEventListener('input', function () { pass.hidden = this.value.trim().toLowerCase() === (account.email || '').toLowerCase(); });
    return [email, pass, field('WhatsApp number', 'phone', { type: 'tel', autocomplete: 'tel', placeholder: '0771 234 567' }, account),
      field('City / town', 'city', { autocomplete: 'address-level2', maxlength: '100' }, account),
      field('Delivery address', 'address', { autocomplete: 'street-address', rows: '2', maxlength: '500' }, account)];
  }
  function contactOf(form) {
    var c = {};
    ['name', 'email', 'phone', 'city', 'address'].forEach(function (k) { c[k] = form.elements[k].value.trim(); });
    c.current_password = form.elements.current_password.value;
    return c;
  }

  // The profile (photo, username, category, bio, link) and the delivery details
  // are saved together: PUT /api/buyer/profile then PUT /api/buyer/account.
  // The profile is the same one the RNB app shows, one account, both places.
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
    // Public or private profile: private hides the account from the Explore
    // member row and its /u/ page (only the owner can still open it).
    var pubInput = el('input', { type: 'checkbox', name: 'is_public' });
    pubInput.checked = account.is_public !== false;
    form.appendChild(el('label', { class: 'sf-toggle profile-vis' }, [
      el('span', {}, [
        el('b', { text: 'Public profile' }),
        el('small', { text: 'Let people find you in Explore and follow you. Turn off to go private.' })
      ]),
      pubInput,
      el('i', { 'aria-hidden': 'true' })
    ]));
    form.appendChild(el('p', { class: 'account-divider', text: 'Delivery details' }));
    contactFields().forEach(function (f) { form.appendChild(f); });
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
      if (form.elements.is_public) profile.is_public = form.elements.is_public.checked;
      var contact = contactOf(form);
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

  // The member's avatar: their photo when they have one, otherwise their
  // initials. The site logo is never used here - it stands for the brand, not
  // for the person signed in.
  function avatarNode(a) {
    if (a.photo) return el('img', { src: a.photo, alt: '' });
    return el('span', { class: 'av-init', text: initialsOf(a.name || a.email) });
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
      list.appendChild(el('a', { class: 'account-order', href: orderLink(o) || null }, [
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

  function twoStepCard() {
    var box = el('div');
    window.RnbTwoStep.show(box, account.two_step || {}, function (what, body) { return post('/api/buyer/two-step/' + what, body); }, function (s) { account.two_step = s; });
    return el('div', { class: 'account-card' }, [el('h2', { class: 'account-h', text: 'Two-step login' }), box]);
  }
  function dataCard() {
    return el('div', { class: 'account-card' }, [
      el('h2', { class: 'account-h', text: 'Your information' }),
      el('p', { class: 'account-sub', text: 'Everything we hold about you, in one file: your details, orders, tickets, photos and comments.' }),
      el('a', { class: 'btn btn-outline', href: '/api/buyer/my-data', download: '', text: 'Download my information' })
    ]);
  }
  // A gentle reminder until the email is confirmed. Nothing is blocked.
  function confirmNote() {
    if (!account || account.email_ok !== false) return null;
    var words = el('span', { text: 'Please confirm your email so your tickets reach you.' });
    var b = el('button', { type: 'button', class: 'btn btn-outline', text: 'Send the email again' });
    b.addEventListener('click', function () {
      b.disabled = true;
      post('/api/buyer/confirm').then(function () { words.textContent = 'Sent to ' + account.email + '. Tap the button in it.'; b.hidden = true; })
        .catch(function (err) { words.textContent = err.message; b.disabled = false; });
    });
    return el('div', { class: 'mail-note' }, [words, b]);
  }

  // ---------- signed in: an app-style profile with a menu sheet ----------
  // The profile (photo, name, category, bio, link) is the same one the RNB app
  // shows, one account, both places. Editing, orders and password open in a
  // sheet from the menu, the way the app's bottom sheet works.

  // Line icons used only on this page (the shared set lives in common.js).
  var SVG = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    chev: '<path d="M6 9l6 6 6-6"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
    share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8 15.8 6.2M8.2 13.2l7.6 4.6"/>',
    userplus: '<circle cx="10" cy="8" r="4"/><path d="M3 20c0-4 3-6 7-6M18 9v6M15 12h6"/>',
    sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.2 19.8l1.6-1.6M18.2 5.8l1.6-1.6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
    bookmark: '<path d="M7 3h10a1 1 0 0 1 1 1v17l-6-4-6 4V4a1 1 0 0 1 1-1z"/>',
    ticket: '<path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z"/><path d="M14 6v12" stroke-dasharray="2 2"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
    wallet: '<path d="M4 7h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12v3"/><path d="M16 13.500h1"/>',
    card: '<rect x="3" y="5" width="18" height="14" rx="2.500"/><path d="M3 10h18M7 15h4"/>',
    undo: '<path d="M9 7L4 12l5 5"/><path d="M4 12h11a5 5 0 0 1 0 10h-2"/>',
    lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>',
    flag: '<path d="M6 3v18"/><path d="M6 4h12l-2.5 4L18 12H6"/>',
    logout: '<path d="M15 12H4M8 8l-4 4 4 4"/><path d="M13 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5"/>',
    camera: '<path d="M4 8h3l2-2.5h6L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.4"/>',
    grid: '<rect x="4" y="4" width="7" height="7" rx="1.4"/><rect x="13" y="4" width="7" height="7" rx="1.4"/><rect x="4" y="13" width="7" height="7" rx="1.4"/><rect x="13" y="13" width="7" height="7" rx="1.4"/>',
    reel: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18M8.5 4 7 9M14 4l-1.5 5"/><path d="M11 12.4v5.2l4.3-2.6z"/>',
    tag: '<path d="M4 12.5V5a1 1 0 0 1 1-1h7.5L20 11.5a1.5 1.5 0 0 1 0 2.1l-6.4 6.4a1.5 1.5 0 0 1-2.1 0z"/><circle cx="8.5" cy="8.5" r="1.3"/>'
  };
  function ico(name, cls) {
    var s = document.createElement('span');
    s.className = 'bi' + (cls ? ' ' + cls : '');
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = '<svg viewBox="0 0 24 24">' + (SVG[name] || '') + '</svg>';
    return s;
  }

  function loadingCard() {
    return el('div', { class: 'account-card' }, [
      el('h2', { class: 'account-h', text: 'Your orders' }),
      el('p', { class: 'account-sub', text: 'Loading…' })
    ]);
  }

  function shareUrl(url, title) {
    if (navigator.share) { navigator.share({ title: title, url: url }).catch(function () {}); return; }
    if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(url).then(function () { RnbUI.toast('Link copied'); }, function () {}); return; }
    RnbUI.copyBox('Copy this link', url);
  }
  // The member's own invite link: it carries their handle as ?ref=, so anyone
  // who joins through it is credited to them (see common.js and buyers.js).
  function inviteLink(path) {
    return location.origin + (path || '/') + '?ref=' + encodeURIComponent(handleOf(account));
  }
  function shareProfile() { shareUrl(inviteLink('/account'), 'RnB Dancehall Lovers'); }
  function copyText(text, okNode) {
    function done() { if (okNode) { okNode.hidden = false; setTimeout(function () { okNode.hidden = true; }, 2500); } }
    if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(text).then(done, function () { RnbUI.copyBox('Copy this link', text); }); return; }
    RnbUI.copyBox('Copy this link', text);
  }
  // Invite friends: the member's own link, ready to copy or share, so it is
  // clear who is inviting who.
  function inviteCard() {
    var link = inviteLink('/');
    var ok = el('p', { class: 'invite-ok', hidden: true, text: 'Link copied.' });
    var input = el('input', { class: 'invite-link', type: 'text', readonly: true, 'aria-label': 'Your invite link', value: link });
    return el('div', { class: 'account-card' }, [
      el('h2', { class: 'account-h', text: 'Invite friends' }),
      el('p', { class: 'account-sub', text: 'Share your personal link. Anyone who joins through it is credited to you, so you can see who you brought in.' }),
      el('div', { class: 'invite-row' }, [
        input,
        el('button', { type: 'button', class: 'btn btn-primary', 'data-no-ic': '', onclick: function () { copyText(link, ok); }, text: 'Copy' })
      ]),
      el('div', { class: 'invite-row', style: 'margin-top:10px' }, [
        el('button', { type: 'button', class: 'btn btn-outline', 'data-no-ic': '', onclick: function () { shareUrl(link, 'RnB Dancehall Lovers'); }, text: 'Share' })
      ]),
      ok
    ]);
  }
  function inviteFriends() { openCard('Invite friends', el('div', { class: 'sheet-stack' }, [inviteCard()])); }

  // The bottom sheet: the account menu, and the edit/activity/settings cards.
  var overlay = null, sheetPanel = null, sheetOpen = false, sheetTitle = '';

  function buildSheet() {
    if (overlay) return;
    var scrim = el('div', { class: 'sheet-scrim' });
    sheetPanel = el('div', { class: 'sheet-panel', role: 'dialog', 'aria-modal': 'true' });
    overlay = el('div', { class: 'sheet-wrap', hidden: true }, [scrim, sheetPanel]);
    scrim.addEventListener('click', closeSheet);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && sheetOpen) closeSheet(); });
    document.body.appendChild(overlay);
  }
  function showSheet() {
    buildSheet();
    overlay.hidden = false;
    sheetOpen = true;
    document.body.classList.add('sheet-on');
    requestAnimationFrame(function () { sheetPanel.classList.add('is-open'); });
  }
  function closeSheet() {
    if (!overlay || !sheetOpen) return;
    sheetOpen = false;
    sheetPanel.classList.remove('is-open');
    document.body.classList.remove('sheet-on');
    setTimeout(function () { if (!sheetOpen && overlay) overlay.hidden = true; }, 260);
  }

  function openMenu() {
    buildSheet();
    sheetTitle = '';
    sheetPanel.textContent = '';
    sheetPanel.appendChild(el('span', { class: 'sheet-grab' }));
    sheetPanel.appendChild(el('div', { class: 'sheet-title', text: handleOf(account) }));
    var list = el('div', { class: 'sheet-rows' });
    MENU.forEach(function (m) {
      var kids = [ico(m.icon), el('span', { class: 'sheet-label', text: m.label })];
      var node;
      if (m.href) {
        node = el('a', { class: 'sheet-row', href: m.href }, kids);
        node.addEventListener('click', function () { closeSheet(); });
      } else {
        node = el('button', { type: 'button', class: 'sheet-row' }, kids);
        node.addEventListener('click', function () { closeSheet(); if (m.act) m.act(); });
      }
      list.appendChild(node);
    });
    sheetPanel.appendChild(list);
    showSheet();
  }

  function openCard(title, node) {
    buildSheet();
    sheetTitle = title;
    sheetPanel.textContent = '';
    sheetPanel.appendChild(el('span', { class: 'sheet-grab' }));
    sheetPanel.appendChild(el('div', { class: 'sheet-head' }, [
      el('b', { class: 'sheet-title', text: title }),
      el('button', { type: 'button', class: 'sheet-close', 'aria-label': 'Close', onclick: closeSheet }, [ico('x')])
    ]));
    sheetPanel.appendChild(el('div', { class: 'sheet-body' }, [node]));
    showSheet();
  }

  function openSettings() { openCard('Settings and privacy', el('div', { class: 'sheet-stack' }, [detailsCard(), securityCard(), twoStepCard(), dataCard()])); }
  function openActivity() { openCard('Your activity', orders === null ? loadingCard() : ordersCard(orders)); }
  // ---------- tickets and payments ----------
  // One place for tickets, credit, payments and refunds, laid out like the
  // overview in the CRM. It takes the place of the feed; Back returns to it.
  var PAID = ['paid', 'sent', 'delivered'];
  var KIND = { ticket: 'Tickets', merch: 'Merch', credit: 'Credit' };
  var HOW = { card: 'Visa or Mastercard', credit: 'My credit', cash: 'Cash', manual: 'Agreed with the team', reserve: 'Reserved' };
  function orderLink(o) { return o.kind === 'credit' ? '' : (o.kind === 'ticket' && o.event_id ? '/events/' + o.event_id : '/shop') + '?order=' + encodeURIComponent(o.ref); }
  function orderName(o) {
    var items = Array.isArray(o.items) ? o.items : [];
    return (items[0] ? items[0].name : 'Order') + (items.length > 1 ? ' +' + (items.length - 1) + ' more' : '');
  }
  // A link straight to this section works before and after logging in.
  function goWallet() { if (account && /[?&]view=payments/.test(location.search)) openWallet(); }
  function openWallet() {
    var box = main.querySelector('.ig-main') || main.querySelector('.account-app');
    if (!box || box.dataset.wallet) return;
    var before = Array.prototype.slice.call(box.childNodes);
    box.dataset.wallet = '1';
    var body = el('div', { class: 'wl' }, [el('p', { class: 'account-sub', text: 'Loading…' })]);
    function back() { delete box.dataset.wallet; box.textContent = ''; before.forEach(function (n) { box.appendChild(n); }); history.replaceState(null, '', '/account'); window.scrollTo(0, 0); }
    box.textContent = '';
    box.appendChild(el('div', { class: 'wl-page' }, [
      el('div', { class: 'wl-head' }, [
        el('button', { type: 'button', class: 'wl-back', 'data-no-ic': '', 'aria-label': 'Back to your profile', onclick: back }, [ico('back')]),
        el('h1', { text: 'Tickets and payments' })
      ]), body]));
    history.replaceState(null, '', '/account?view=payments');
    window.scrollTo(0, 0);
    function get(url) { return fetch(url, { credentials: 'same-origin' }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; }); }); }
    Promise.all([get('/api/buyer/orders'), get('/api/buyer/credits')]).then(function (r) {
      orders = r[0].orders || [];
      drawWallet(body, orders, r[0].tickets || [], r[1]);
    }).catch(function (err) { body.textContent = ''; body.appendChild(el('p', { class: 'account-sub', text: err.message || 'This could not load. Please try again.' })); });
  }
  // Name, number and address for payments and deliveries, edited in place.
  function myDetails() {
    var box = el('div', { class: 'cr-me' });
    function look() {
      box.textContent = '';
      box.appendChild(el('div', { class: 'wl-row' }, [el('b', { text: 'My details' }), el('button', { type: 'button', class: 'cr-more', 'data-no-ic': '', text: 'Edit', onclick: edit })]));
      [['Name', account.name], ['Email', account.email], ['WhatsApp number', account.phone], ['Delivery address', [account.address, account.city].filter(Boolean).join(', ')]].forEach(function (r) {
        box.appendChild(el('div', { class: 'cr-line' }, [el('span', { text: r[0] }), el('b', { text: r[1] || 'Not added' })]));
      });
    }
    function edit() {
      var msg = el('p', { class: 'shop-msg', hidden: true }), save = el('button', { type: 'submit', class: 'btn btn-primary', text: 'Save' });
      var form = el('form', { class: 'co-form', novalidate: true }, [field('Name', 'name', { autocomplete: 'name', maxlength: '120' }, account)].concat(contactFields(), [msg, save,
        el('button', { type: 'button', class: 'btn btn-outline', text: 'Cancel', onclick: look })]));
      form.addEventListener('submit', function (e) {
        e.preventDefault(); msg.hidden = true; save.disabled = true;
        put('/api/buyer/account', contactOf(form)).then(function (j) { account = j.account; look(); RnbUI.toast('Saved'); })
          .catch(function (err) { msg.textContent = err.message; msg.hidden = false; save.disabled = false; });
      });
      box.textContent = ''; box.appendChild(el('b', { text: 'My details' })); box.appendChild(form);
    }
    look();
    return box;
  }
  function drawWallet(body, list, tickets, credit) {
    var coming = tickets.filter(function (t) { return t.coming && t.status === 'sold'; });
    var spent = list.filter(function (o) { return o.kind !== 'credit' && PAID.indexOf(o.status) >= 0; }).reduce(function (n, o) { return n + o.total_cents; }, 0);
    var back = credit.history.filter(function (h) { return h.kind === 'refund'; }).reduce(function (n, h) { return n + h.cents; }, 0);
    function tile(icon, label, value, foot) {
      return el('div', { class: 'wl-tile' }, [el('div', { class: 'wl-th' }, [el('span', { text: label }), ico(icon, 'wl-ic')]), el('b', { text: value }), el('small', { text: foot })]);
    }
    function card(cls, icon, title, kids) { return el('section', { class: 'wl-card ' + cls }, [el('h2', {}, [ico(icon), el('span', { text: title })])].concat(kids)); }

    // ---- the next night, with the way to its QR code ----
    var nights = [];
    coming.forEach(function (t) {
      var n = nights.filter(function (x) { return x.ref === t.ref; })[0];
      if (!n) nights.push(n = { ref: t.ref, event_id: t.event_id, title: t.title, venue: t.venue, starts_at: t.starts_at, tiers: {} });
      n.tiers[t.tier_name || 'Ticket'] = (n.tiers[t.tier_name || 'Ticket'] || 0) + 1;
    });
    var mine = card('wl-tickets', 'ticket', 'Your tickets', nights.length ? nights.map(function (n) {
      var days = Math.max(0, Math.ceil((new Date(n.starts_at) - Date.now()) / 864e5));
      return el('div', { class: 'wl-night' }, [
        el('div', { class: 'wl-row' }, [el('b', { text: n.title }), el('span', { class: 'wl-chip', text: days ? 'In ' + days + (days === 1 ? ' day' : ' days') : 'Today' })]),
        el('p', { text: when(n.starts_at) + (n.venue ? ' · ' + n.venue : '') }),
        el('p', { text: Object.keys(n.tiers).map(function (k) { return n.tiers[k] + ' x ' + k; }).join(', ') }),
        el('a', { class: 'btn btn-primary', href: '/events/' + n.event_id + '?order=' + encodeURIComponent(n.ref), text: 'Show my QR code' })
      ]);
    }) : [
      el('p', { class: 'wl-none', text: 'No tickets for a coming night.' }),
      el('a', { class: 'btn btn-primary', href: '/events', text: 'Get tickets' }),
      el('a', { class: 'btn btn-outline', href: '/tickets', text: 'Check a ticket' })
    ]);

    // ---- credit: how much there is, any amount to add, and whose account it is ----
    var bal = credit.balance_cents, min = credit.min_cents, top = Math.min(credit.max_cents, credit.max_balance_cents - bal);
    var amount = el('input', { type: 'text', inputmode: 'decimal', id: 'crAmount', value: '20', autocomplete: 'off', 'aria-label': 'Amount in dollars' });
    var after = el('b'), go = el('button', { type: 'submit', class: 'btn btn-primary' }), limit = el('p', { class: 'cr-limit' });
    var picks = el('div', { class: 'cr-picks', role: 'group', 'aria-label': 'Quick amounts' }, [500, 1000, 2000, 5000, 10000, 20000].map(function (c) {
      return el('button', { type: 'button', 'data-no-ic': '', 'data-c': String(c), text: money(c), onclick: function () { setCents(c); } });
    }));
    function cents() { var v = amount.value.replace(/[$,\s]/g, ''); return /^\d+(\.\d{1,2})?$/.test(v) ? Math.round(Number(v) * 100) : NaN; }
    function setCents(c) { amount.value = String(c / 100); paint(); }
    function step(by) { return function () { var c = cents(); setCents(Math.max(min, Math.min(top, (isNaN(c) ? 0 : c) + by))); }; }
    function paint() {
      amount.style.width = Math.max(1, amount.value.length) + 'ch';
      var c = cents(), fine = c >= min && c <= top;
      after.textContent = fine ? money(bal + c) : money(bal);
      go.textContent = fine ? (credit.cards ? 'Add ' : 'Ask the team to add ') + money(c) : 'Choose an amount';
      go.disabled = !fine;
      limit.textContent = top < min ? 'Your account is full. Spend some credit first.' : 'From ' + money(min) + ' to ' + money(top);
      limit.classList.toggle('bad', !fine);
      Array.prototype.forEach.call(picks.children, function (b) { b.setAttribute('aria-pressed', Number(b.dataset.c) === c ? 'true' : 'false'); b.disabled = Number(b.dataset.c) > top; });
    }
    amount.addEventListener('input', paint);
    var add = el('form', { class: 'cr-add', novalidate: true }, [
      el('div', { class: 'cr-amount' }, [
        el('button', { type: 'button', 'data-no-ic': '', 'aria-label': 'Less', onclick: step(-500) }, [ico('minus')]),
        el('label', { for: 'crAmount' }, [el('span', { text: '$' }), amount]),
        el('button', { type: 'button', 'data-no-ic': '', 'aria-label': 'More', onclick: step(500) }, [ico('plus')])
      ]), limit, picks,
      el('div', { class: 'cr-line' }, [el('span', { text: 'Your credit after this' }), after]),
      credit.cards ? el('div', { class: 'cr-line' }, [el('span', { text: 'Pay with' }), el('span', { class: 'cr-cards' }, [el('img', { src: '/pay/visa.svg', alt: 'Visa' }), el('img', { src: '/pay/mastercard.webp', alt: 'Mastercard' })])]) : null, go
    ]);
    add.addEventListener('submit', function (e) {
      e.preventDefault();
      var c = cents(); if (!(c >= min && c <= top)) return;
      if (!credit.cards) { window.open(R.waLink('', 'Hello, please add ' + money(c) + ' credit to my account: ' + (account.email || account.phone)), '_blank', 'noopener'); return; }
      go.disabled = true;
      post('/api/buyer/credits/topup', { cents: c }).then(function (r) {
        if (!/^https:\/\/([a-z0-9-]+\.)*(paynow\.co\.zw|pesepay\.com)\//i.test(r.pay_url || '')) throw new Error('The payment page could not open. Please try again.');
        location.href = r.pay_url;
      }).catch(function (err) { RnbUI.toast(err.message, 'bad'); go.disabled = false; });
    });
    paint();
    var WORDS = { topup: 'Added by card', spend: 'Spent', refund: 'Given back', team: 'From the R&B team' };
    var past = el('div', { class: 'cr-list' });
    function drawPast(all) {
      past.textContent = '';
      credit.history.slice(0, all ? 50 : 4).forEach(function (h) {
        past.appendChild(el('div', {}, [el('span', {}, [el('b', { text: h.kind === 'spend' && h.item ? h.item : WORDS[h.kind] || 'Credit' }), el('small', { text: [when(h.created_at), h.note].filter(Boolean).join(' · ') })]), el('b', { class: h.cents > 0 ? 'in' : '', text: (h.cents > 0 ? '+' : '-') + money(Math.abs(h.cents)) })]));
      });
      if (!all && credit.history.length > 4) past.appendChild(el('button', { type: 'button', class: 'cr-more', 'data-no-ic': '', text: 'Show all ' + credit.history.length, onclick: function () { drawPast(true); } }));
    }
    drawPast(false);
    var creditCard = card('wl-credit', 'wallet', 'My credit', [
      el('div', { class: 'cr-top' }, [el('small', { text: 'Balance' }), el('b', { text: money(bal) }), el('span', { text: account.name || account.email || account.phone })]),
      add, myDetails(), credit.history.length ? past : null]);

    // ---- every payment ----
    var rows = el('div', { class: 'wl-list' });
    var pick = el('div', { class: 'wl-tabs', role: 'group', 'aria-label': 'Show' });
    function show(kind) {
      var shown = list.filter(function (o) { return !kind || o.kind === kind; });
      Array.prototype.forEach.call(pick.children, function (b) { b.setAttribute('aria-pressed', b.dataset.k === kind ? 'true' : 'false'); });
      rows.textContent = '';
      if (!shown.length) { rows.appendChild(el('p', { class: 'wl-none', text: 'Nothing here yet.' })); return; }
      shown.forEach(function (o) {
        var link = orderLink(o), kids = [
          el('span', { class: 'wl-what' }, [el('b', { text: orderName(o) }), el('small', { text: HOW[o.pay_method] || 'Mobile money' })]),
          el('span', { class: 'wl-date', text: when(o.created_at) }),
          el('span', { class: 'ao-status ' + (o.status || ''), text: STATUS[o.status] || o.status }), el('b', { class: 'wl-sum', text: money(o.total_cents) })];
        rows.appendChild(link ? el('a', { class: 'wl-pay', href: link }, kids) : el('div', { class: 'wl-pay' }, kids));
      });
    }
    [['', 'All']].concat(Object.keys(KIND).map(function (k) { return [k, KIND[k]]; })).forEach(function (k) {
      pick.appendChild(el('button', { type: 'button', 'data-no-ic': '', 'data-k': k[0], text: k[1], onclick: function () { show(k[0]); } }));
    });
    show('');

    // ---- refunds: ask about one paid order ----
    var can = list.filter(function (o) { return o.kind !== 'credit' && PAID.indexOf(o.status) >= 0; });
    var which = el('select', { 'aria-label': 'Which order' }, can.map(function (o) { return el('option', { value: o.ref, text: orderName(o) + ' · ' + money(o.total_cents) }); }));
    var ask = el('button', { type: 'button', class: 'btn btn-primary', text: 'Ask for a refund', onclick: function () { window.open(R.waLink('', 'Hello, I would like a refund for order ' + which.value + '.'), '_blank', 'noopener'); } });
    var refunds = card('wl-refund', 'undo', 'Refunds', [
      can.length ? which : el('p', { class: 'wl-none', text: 'No paid orders to refund.' }), can.length ? ask : null,
      el('a', { class: 'btn btn-outline', href: '/returns', text: 'Refund policy' })]);

    body.textContent = '';
    body.appendChild(el('div', { class: 'wl-tiles' }, [
      tile('wallet', 'My credit', money(credit.balance_cents), 'For tickets and merch'),
      tile('ticket', 'Tickets', String(coming.length), coming.length ? 'For coming nights' : tickets.length + ' used before'),
      tile('card', 'Payments', money(spent), can.length + (can.length === 1 ? ' paid order' : ' paid orders')),
      tile('undo', 'Refunds', money(back), back ? 'Given back as credit' : 'None yet')
    ]));
    body.appendChild(el('div', { class: 'wl-grid' }, [
      el('div', { class: 'wl-side' }, [creditCard, mine]),
      el('div', { class: 'wl-side' }, [card('wl-pays', 'card', 'Payments', [pick, rows]), refunds])
    ]));
  }

  function openNotifications() { if (R.openUpdates) R.openUpdates(); }

  // The menu rows, in the same order as the app: some open a sheet, some link
  // out to the tickets, photos and events pages.
  var MENU = [
    { icon: 'sun', label: 'Settings and privacy', act: openSettings },
    { icon: 'clock', label: 'Your activity', act: openActivity },
    { icon: 'archive', label: 'Archive', href: '/gallery' },
    { icon: 'bookmark', label: 'Saved', href: '/events' },
    { icon: 'ticket', label: 'Tickets and payments', act: openWallet },
    { icon: 'bell', label: 'Notifications', act: openNotifications },
    { icon: 'userplus', label: 'Invite friends', act: inviteFriends },
    { icon: 'flag', label: 'About', href: '/' },
    { icon: 'logout', label: 'Log out', act: signOut }
  ];

  // ---- signed in: the profile, ported from the RNB app ----------------------
  // Same markup and class names as the app's profile screen (the cover with the
  // logo, handle and round buttons; the avatar and stats; the name block and the
  // action row; the New highlight; the Posts / Reels / Tagged tabs and the empty
  // state). The app's edit / orders / password sheets open from the menu.
  var EMPTY = {
    posts: ['camera', 'Share photos', 'When you share photos, they appear on your profile.'],
    reels: ['reel', 'Share reels', 'Short videos you share appear here.'],
    tagged: ['tag', 'Photos and videos of you', 'When people tag you in photos and videos, they appear here.']
  };
  var TABS = [['posts', 'grid', 'Posts'], ['reels', 'reel', 'Reels'], ['tagged', 'tag', 'Tagged']];
  // The cover photos the hero cycles through, like the app's hero slideshow.
  var HERO_IMAGES = ['/img/p1.jpg', '/img/p3.jpg', '/img/p5.jpg', '/img/p8.jpg', '/img/p11.jpg'];

  function render() {
    if (!ready) return; // still checking: keep the "Loading your account…" line
    main.textContent = '';
    if (resetToken) { var once = resetToken; resetToken = ''; passwordCard(once); return; }
    if (!account && authMode === 'forgot') { passwordCard(''); return; } // from the apps
    if (!account) { authCard(authMode); return; }
    // On a computer the account wears the same app shell as the gallery (a
    // profile rail on the left, the feed column on the right). Phones keep the
    // app-style profile cover.
    if (window.matchMedia('(min-width:881px)').matches) { renderRail(); placeNote(); return; }
    renderProfile();
    placeNote();
  }
  function placeNote() {
    var n = confirmNote(), col = main.querySelector('.ig-main'), cover = main.querySelector('.phero');
    if (n && col) col.insertBefore(n, col.firstChild); else if (n && cover) cover.parentNode.insertBefore(n, cover.nextSibling);
  }

  function renderProfile() {
    var handle = handleOf(account);

    function circ(name, label, onclick) {
      return el('button', { type: 'button', class: 'circ', 'data-no-ic': '', 'aria-label': label, title: label, onclick: onclick }, [ico(name)]);
    }

    // ---- the cover: the photo, the dark overlay, the logo and handle (which
    // opens the menu) on the left, the round + / menu buttons on the right ----
    var hero = el('div', { class: 'phero' }, [
      el('div', { class: 'phl', style: 'background:#0A0A0F' }, [
        el('div', { class: 'hss' }, HERO_IMAGES.map(function (src, i) {
          return el('img', { class: 'phimg', src: src, alt: '', decoding: 'async', loading: i ? 'lazy' : 'eager', style: 'animation-delay:' + (i * 5) + 's' });
        }))
      ]),
      el('div', { class: 'phl', style: 'background:rgba(10,10,15,.42)' }),
      el('div', { class: 'row between' }, [
        el('div', { class: 'row', style: 'gap:10px;min-width:0' }, [
          el('img', { class: 'plogo', src: '/img/logo.png', alt: '' }),
          el('button', { type: 'button', class: 'phd', 'data-no-ic': '', 'aria-label': 'Account', onclick: openMenu }, [
            el('b', { text: handle }), ico('chev')
          ])
        ]),
        el('div', { class: 'row', style: 'gap:6px' }, [
          circ('plus', 'Create', openSettings),
          circ('menu', 'Menu', openMenu)
        ])
      ]),
      // ---- avatar with its "add a photo" badge, then the stats ----
      el('div', { class: 'row', style: 'gap:22px;margin-top:16px;align-items:center' }, [
        el('button', { type: 'button', class: 'pavbtn', 'data-no-ic': '', 'aria-label': 'Edit your profile photo', onclick: openSettings }, [
          el('span', { class: 'pav2', style: 'width:86px;height:86px' }, [
            el('span', { class: 'pnn' }, [avatarNode(account)])
          ]),
          el('i', { class: 'pplus' }, [ico('plus')])
        ]),
        el('div', { class: 'row', style: 'flex:1;justify-content:space-around' }, [
          pstat('0', 'posts'),
          pstat('0', 'followers'),
          pstat('0', 'following')
        ])
      ]),
      // ---- name, category, bio, link ----
      el('div', { style: 'margin-top:12px' }, [
        el('div', { class: 'pname', text: account.name || account.email || 'Your profile' }),
        el('div', { class: 'mute pcat', text: account.category || 'Music · Live events' }),
        el('div', { class: 'pbio', text: account.bio || 'R&B and dancehall.' }),
        account.link ? el('a', { class: 'plinkt', 'data-no-ic': '', href: /^https?:/i.test(account.link) ? account.link : 'https://' + account.link, target: '_blank', rel: 'noopener nofollow', text: account.link.replace(/^https?:\/\//, '') }) : null
      ]),
      // ---- edit / share / discover ----
      el('div', { class: 'row', style: 'gap:8px;margin-top:16px' }, [
        el('button', { type: 'button', class: 'pbtn dk', 'data-no-ic': '', onclick: openSettings }, [ico('edit'), el('span', { text: 'Edit profile' })]),
        el('button', { type: 'button', class: 'pbtn', 'data-no-ic': '', onclick: shareProfile }, [ico('share'), el('span', { text: 'Share profile' })]),
        el('button', { type: 'button', class: 'pbtn sq1', 'data-no-ic': '', 'aria-label': 'Discover people', title: 'Discover people', onclick: inviteFriends }, [ico('userplus')])
      ]),
      el('div', { class: 'ovedge' })
    ]);

    // ---- the New highlight ----
    var hs = el('div', { class: 'hs' }, [
      el('button', { type: 'button', class: 'hl', 'data-no-ic': '', onclick: openSettings }, [
        el('span', { class: 'hlc new' }, [ico('plus')]),
        el('span', { text: 'New' })
      ])
    ]);

    // ---- Posts / Reels / Tagged tabs, each with its own empty state ----
    var body = el('div', { class: 'pempty' });
    var tabs = el('div', { class: 'ptabs' });
    function setTab(key) {
      var e = EMPTY[key] || EMPTY.posts;
      body.textContent = '';
      body.appendChild(el('span', { class: 'pcirc', 'data-no-ic': '' }, [ico(e[0])]));
      body.appendChild(el('b', { text: e[1] }));
      body.appendChild(el('span', { text: e[2] }));
      var btns = tabs.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        if (TABS[i][0] === key) btns[i].classList.add('on'); else btns[i].classList.remove('on');
      }
    }
    TABS.forEach(function (tab) {
      var on = tab[0] === 'posts';
      var b = el('button', { type: 'button', class: on ? 'on' : '', 'data-no-ic': '', 'aria-label': tab[2], title: tab[2] }, [ico(tab[1])]);
      b.addEventListener('click', function () { setTab(tab[0]); });
      tabs.appendChild(b);
    });
    setTab('posts');

    main.appendChild(el('div', { class: 'account-app' }, [hero, hs, tabs, body]));

    // Orders feed the "Your activity" sheet; load them once.
    R.api('/api/buyer/orders').then(function (d) {
      orders = d.orders || [];
    }).catch(function () { orders = []; });
  }

  function pstat(value, label) {
    return el('button', { type: 'button', class: 'pst', 'data-no-ic': '' }, [
      el('b', { text: value }),
      el('span', { text: label })
    ]);
  }

  // ---- computers: the same app shell the gallery uses ----------------------
  // A sticky profile rail (avatar, handle, stats, bio, the menu, the profile
  // actions) beside the feed column, so the account reads like the gallery
  // rather than the narrow phone profile. The rail markup reuses the gallery's
  // ig-* classes; the tabs and empty state are the app's own.
  function renderRail() {
    var handle = handleOf(account);
    function stat(v, label) {
      return el('span', { class: 'ig-stat' }, [el('b', { text: v }), el('span', { text: label })]);
    }

    var rail = el('aside', { class: 'ig-rail', 'aria-label': 'Account' }, [
      el('div', { class: 'ig-profile' }, [
        el('button', { type: 'button', class: 'ig-avatar ig-avatar-xl acct-avbt', 'data-no-ic': '', title: 'Edit your profile photo', 'aria-label': 'Edit your profile photo', onclick: openSettings }, [
          avatarNode(account)
        ]),
        el('b', { class: 'ig-name', text: account.name || account.email || 'Your profile' }),
        el('button', { type: 'button', class: 'ig-handle acct-handle', 'data-no-ic': '', text: '@' + handle, onclick: shareProfile })
      ]),
      el('div', { class: 'ig-stats' }, [
        stat('0', 'Posts'), el('i', { 'aria-hidden': 'true' }),
        stat('0', 'Followers'), el('i', { 'aria-hidden': 'true' }),
        stat('0', 'Following')
      ]),
      el('div', { class: 'ig-bio' }, [
        el('b', { text: account.name || account.email || 'Your profile' }),
        el('span', { class: 'ig-role', text: [account.category, account.bio].filter(Boolean).join(' · ') || 'RnB Dancehall Lovers member' })
      ]),
      el('div', { class: 'acct-rail-act' }, [
        el('button', { type: 'button', class: 'btn btn-primary btn-block', 'data-no-ic': '', onclick: openSettings, text: 'Edit profile' }),
        el('button', { type: 'button', class: 'btn btn-outline btn-block', 'data-no-ic': '', onclick: shareProfile, text: 'Share profile' })
      ]),
      el('div', { class: 'ig-highlights' }, [
        el('div', { class: 'ig-hl-head', text: 'Story Highlights' }),
        el('div', { class: 'ig-hl-row' }, [
          el('button', { type: 'button', class: 'ig-hl', 'data-no-ic': '', onclick: openSettings }, [
            el('span', { class: 'ig-hl-new' }, [ico('plus', 'ig-i')]),
            el('span', { class: 'ig-hl-name', text: 'New' })
          ])
        ])
      ]),
      el('nav', { class: 'ig-nav', 'aria-label': 'Account menu' }, MENU.map(function (m) {
        var kids = [ico(m.icon, 'ig-i'), el('span', { text: m.label })];
        if (m.href) return el('a', { class: 'ig-nav-item', href: m.href }, kids);
        return el('button', { type: 'button', class: 'ig-nav-item', onclick: m.act }, kids);
      }))
    ]);

    // The feed column: the Posts / Reels / Tagged views, the gallery's own
    // filter pills driving the app's empty state.
    var feedTitle = el('h2', { class: 'ig-h2', text: 'Posts' });
    var filters = el('div', { class: 'ig-filters', role: 'group', 'aria-label': 'Profile views' });
    var feedBody = el('div', { class: 'pempty' });
    function setTab(key) {
      var e = EMPTY[key] || EMPTY.posts;
      feedBody.textContent = '';
      feedBody.appendChild(el('span', { class: 'pcirc', 'data-no-ic': '' }, [ico(e[0])]));
      feedBody.appendChild(el('b', { text: e[1] }));
      feedBody.appendChild(el('span', { text: e[2] }));
      var btns = filters.querySelectorAll('button');
      var label = 'Posts';
      for (var i = 0; i < btns.length; i++) {
        var on = TABS[i][0] === key;
        btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
        if (on) label = TABS[i][2];
      }
      feedTitle.textContent = label;
    }
    TABS.forEach(function (tab) {
      var b = el('button', { type: 'button', 'aria-pressed': tab[0] === 'posts' ? 'true' : 'false', text: tab[2] });
      b.addEventListener('click', function () { setTab(tab[0]); });
      filters.appendChild(b);
    });
    setTab('posts');

    var col = el('main', { class: 'ig-main' }, [
      el('section', { class: 'ig-sec' }, [
        el('div', { class: 'ig-feedhead' }, [feedTitle, filters]),
        feedBody
      ])
    ]);

    main.appendChild(el('div', { class: 'ig-app acct-ig' }, [rail, col]));

    // Orders feed the "Your activity" sheet; load them once.
    R.api('/api/buyer/orders').then(function (d) {
      orders = d.orders || [];
    }).catch(function () { orders = []; });
  }

  function signOut() {
    post('/api/buyer/logout', {}).then(function () {
      account = null;
      try { localStorage.removeItem('rnb-ticket-buyer'); } catch (e) { /* private mode */ }
      authCard('login');
    }).catch(function () { /* stay put */ });
  }

  // Swap between the rail layout and the phone profile as the window crosses
  // the breakpoint (only ever fires on the crossing, not on every resize).
  var wide = window.matchMedia('(min-width:881px)');
  function onWide() { if (!account) return; var open = !!main.querySelector('.wl'); render(); if (open) openWallet(); }
  if (wide.addEventListener) wide.addEventListener('change', onWide);
  else if (wide.addListener) wide.addListener(onWide);

  R.api('/api/buyer').then(function (d) {
    account = d && d.account ? d.account : null;
    ready = true;
    render();
    // Back from the card page after adding credit.
    if (account && /[?&]credit=/.test(location.search)) history.replaceState(null, '', '/account?view=payments');
    goWallet();
  }).catch(function () { ready = true; render(); });
  // Signed visitor cookie → their updates-signup profile (welcome-back card,
  // prefilled register form). Absent for brand-new browsers.
  Promise.resolve(R.visitor || R.api('/api/visitor')).then(function (v) {
    visitor = v && v.profile !== undefined ? v.profile : (v || null);
    if (ready && !account && !main.querySelector('.auth-panel form[data-reset]')) render();
  }).catch(function () { /* no profile */ });
})();
