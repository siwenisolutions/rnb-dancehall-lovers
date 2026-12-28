/* Two-step login: the card for turning it on, in the admin panel (Account) and on the
   customer's account page. RnbTwoStep.show(box, { on, codesLeft, required }, call, changed)
   where call(what, body) talks to the server and resolves with its answer. */
(function () {
  'use strict';
  function el(tag, props, kids) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === 'text') n.textContent = props[k]; else if (k === 'onclick') n.addEventListener('click', props[k]);
      else if (props[k] === true) n.setAttribute(k, ''); else if (props[k] !== false) n.setAttribute(k, props[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }
  // The QR maker is only fetched when someone sets this up.
  function qrReady() {
    if (window.qrcode) return Promise.resolve();
    return new Promise(function (ok) {
      var s = el('script', { src: '/js/qrcode.js' });
      s.onload = s.onerror = ok;
      document.head.appendChild(s);
    });
  }

  function show(box, state, call, changed) {
    var admin = !!document.getElementById('appView');
    var MAIN = 'btn ' + (admin ? 'btn-dark' : 'btn-primary'), PLAIN = 'btn ' + (admin ? 'btn-light' : 'btn-outline');
    function msgBox() { return el('p', { class: 'ts2-msg', role: 'alert', hidden: true }); }
    function put(kids) { box.textContent = ''; box.className = 'ts2'; kids.forEach(function (k) { if (k) box.appendChild(k); }); }
    function tell(m, text) { m.textContent = text; m.hidden = false; }

    // One box and one button: used for the password and for the first code.
    function ask(intro, label, attrs, button, go, extra) {
      var m = msgBox(), input = el('input', attrs), b = el('button', { class: MAIN, type: 'submit', text: button });
      var f = el('form', { class: 'ts2-form', novalidate: true }, [el('label', {}, [el('span', { text: label }), input]), m,
        el('div', { class: 'ts2-row' }, [b, el('button', { class: PLAIN, type: 'button', text: 'Cancel', onclick: home })])]);
      f.addEventListener('submit', function (e) {
        e.preventDefault(); m.hidden = true; b.disabled = true;
        go(input.value).catch(function (err) { tell(m, err.message); b.disabled = false; });
      });
      put([intro ? el('p', { text: intro }) : null].concat(extra || [], [f]));
      if (!extra) input.focus();
    }
    function withPassword(intro, button, go) {
      ask(intro, 'Your password', { type: 'password', autocomplete: 'current-password' }, button, go);
    }
    function start() {
      withPassword('First, type your password.', 'Continue', function (pw) {
        return call('start', { password: pw }).then(function (r) { return qrReady().then(function () { scan(r); }); });
      });
    }
    function scan(r) {
      var pic = el('div', { class: 'ts2-qr' });
      try { var q = window.qrcode(0, 'M'); q.addData(r.link); q.make(); pic.innerHTML = q.createSvgTag({ cellSize: 4, margin: 8, scalable: true, alt: 'Code to scan with your authenticator app' }); } catch (e) { pic.hidden = true; }
      ask('', 'Type the 6 numbers the app shows', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '7' }, 'Turn it on', function (code) {
        return call('on', { code: code }).then(function (a) { state = { on: true, codesLeft: a.codes.length, required: state.required }; codes(a.codes); if (changed) changed(state); });
      }, [
        el('ol', { class: 'ts2-steps' }, [
          el('li', { text: 'Get Google Authenticator or Microsoft Authenticator on your phone.' }),
          el('li', { text: 'In the app, add an account and scan this picture.' })]),
        pic,
        el('p', { class: 'ts2-small', text: 'Setting this up on the same phone? Type this key into the app instead:' }),
        el('code', { class: 'ts2-key', text: r.secret.replace(/(.{4})/g, '$1 ').trim() }),
        el('p', {}, [el('a', { class: 'ts2-link', href: r.link, text: 'Or open my authenticator app' })])
      ]);
    }
    function codes(list) {
      var text = 'RnB Dancehall Lovers recovery codes. Each works once.\n\n' + list.join('\n');
      put([
        el('p', {}, [el('b', { text: 'Keep these recovery codes safe' })]),
        el('p', { text: 'If you lose your phone, each code logs you in once. Print them or write them down. We cannot show them again.' }),
        el('ul', { class: 'ts2-codes' }, list.map(function (c) { return el('li', { text: c }); })),
        el('div', { class: 'ts2-row' }, [
          el('button', { class: MAIN, type: 'button', text: 'Save as a file', onclick: function () {
            var url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
            var a = el('a', { href: url, download: 'rnb-recovery-codes.txt' });
            document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
          } }),
          el('button', { class: PLAIN, type: 'button', text: 'I have saved them', onclick: home })])
      ]);
    }
    function home() {
      if (!state.on) {
        return put([el('p', { text: state.required
          ? 'Staff logins need this. After your password, you type a code from your phone, so a stolen password is not enough.'
          : 'After your password, you type a code from your phone, so a stolen password is not enough.' }),
          el('div', { class: 'ts2-row' }, [el('button', { class: MAIN, type: 'button', text: 'Turn on', onclick: start })])]);
      }
      put([
        el('p', {}, [el('b', { text: 'Two-step login is on.' })]),
        el('p', { text: state.codesLeft + (state.codesLeft === 1 ? ' recovery code left.' : ' recovery codes left.') }),
        el('div', { class: 'ts2-row' }, [
          el('button', { class: PLAIN, type: 'button', text: 'Make new recovery codes', onclick: function () {
            withPassword('The old codes stop working.', 'Make new codes', function (pw) { return call('codes', { password: pw }).then(function (a) { state.codesLeft = a.codes.length; codes(a.codes); }); });
          } }),
          el('button', { class: PLAIN, type: 'button', text: 'Turn off', onclick: function () {
            withPassword(state.required ? 'Do this to move to a new phone. You will be asked to turn it on again straight away.' : 'Your password alone will be enough to log in again.', 'Turn off', function (pw) {
              return call('off', { password: pw }).then(function () { state.on = false; home(); if (changed) changed(state); });
            });
          } })])
      ]);
    }
    home();
  }
  window.RnbTwoStep = { show: show };
})();
