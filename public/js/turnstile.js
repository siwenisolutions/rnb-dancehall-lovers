/* Cloudflare Turnstile: the bot check on the admin login, checkout and sign-up
   forms (see SECURITY.md). Most people never see it; when Cloudflare is
   unsure, a small "Verify you are human" box appears in the form.

   var check = RnbCheck.attach(boxElement, 'checkout');
   check.token(4000).then(function (t) { send({ ..., turnstile: t }); });
   check.now();    // the token if ready, without waiting
   check.reset();  // after each send: a token works once

   While the site has no Turnstile key (/api/turnstile answers ''), nothing
   loads and token() gives ''. */
(function () {
  'use strict';
  var SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  var keyP = null;
  var libP = null;

  function siteKey() {
    if (!keyP) {
      keyP = fetch('/api/turnstile', { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : {}; })
        .then(function (j) { return (j && typeof j.siteKey === 'string') ? j.siteKey : ''; })
        .catch(function () { return ''; });
    }
    return keyP;
  }

  function lib() {
    if (!libP) {
      libP = new Promise(function (resolve, reject) {
        if (window.turnstile) { resolve(window.turnstile); return; }
        var s = document.createElement('script');
        s.src = SCRIPT;
        s.async = true;
        s.onload = function () { window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile missing')); };
        s.onerror = function () { libP = null; reject(new Error('Turnstile did not load')); };
        document.head.appendChild(s);
      });
    }
    return libP;
  }

  function attach(box, action) {
    var st = { token: '', id: null, off: false, waiting: [] };
    function settle() {
      var w = st.waiting; st.waiting = [];
      w.forEach(function (f) { f(st.token); });
    }
    siteKey().then(function (key) {
      if (!key) { st.off = true; settle(); return null; }
      return lib().then(function (ts) {
        if (!box.isConnected) return;
        st.id = ts.render(box, {
          sitekey: key,
          action: action,
          appearance: 'interaction-only',
          size: 'flexible',
          theme: 'light',
          callback: function (t) { st.token = t; settle(); },
          'expired-callback': function () { st.token = ''; },
          'error-callback': function () { st.token = ''; settle(); return true; }
        });
      });
    }).catch(function () { settle(); });

    return {
      // Resolves with the token ('' if the check is off, failed, or took
      // longer than `ms`). The server says what to do when one is missing.
      token: function (ms) {
        if (st.token || st.off) return Promise.resolve(st.token);
        return new Promise(function (resolve) {
          var done = false;
          function finish(t) { if (!done) { done = true; resolve(t || ''); } }
          st.waiting.push(finish);
          setTimeout(function () { finish(st.token); }, ms || 4000);
        });
      },
      // The token if the check has already finished, else '' (for forms
      // that must not wait, such as the ticket step that opens a new tab).
      now: function () { return st.token; },
      reset: function () {
        st.token = '';
        if (st.id != null && window.turnstile) {
          try { window.turnstile.reset(st.id); } catch (e) { /* widget gone */ }
        }
      }
    };
  }

  window.RnbCheck = { attach: attach };
})();
