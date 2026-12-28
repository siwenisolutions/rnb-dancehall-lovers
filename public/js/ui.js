/* Our own toasts, questions and copy box, used on every page instead of the
   browser's grey ones. Toasts slide in from the top and leave by themselves;
   anything that needs an answer sits in the centre. */
(function () {
  'use strict';
  if (window.RnbUI) return;
  var link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = '/css/ui.css';
  document.head.appendChild(link);

  var ICON = {
    ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    bad: '<path d="M12 7v6M12 16.5h.01"/><circle cx="12" cy="12" r="9"/>',
    ask: '<path d="M9.5 9a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1 1-1.1 1.8M12 16.5h.01"/><circle cx="12" cy="12" r="9"/>',
    bin: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'
  };
  function node(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; }
  function icon(name) { var s = node('span', 'ui-ic ui-' + name); s.setAttribute('aria-hidden', 'true'); s.innerHTML = '<svg viewBox="0 0 24 24">' + ICON[name] + '</svg>'; return s; }

  var tray;
  function toast(text, kind) {
    if (!text) return;
    if (!tray || !tray.isConnected) { tray = node('div', 'ui-tray'); tray.setAttribute('role', 'status'); tray.setAttribute('aria-live', 'polite'); document.body.appendChild(tray); }
    while (tray.children.length > 2) tray.firstChild.remove();
    var t = node('div', 'ui-toast'); t.appendChild(icon(kind === 'bad' ? 'bad' : 'ok')); t.appendChild(node('span', '', String(text)));
    tray.appendChild(t);
    requestAnimationFrame(function () { requestAnimationFrame(function () { t.classList.add('on'); }); });
    var gone = function () { t.classList.remove('on'); setTimeout(function () { t.remove(); }, 260); };
    t.addEventListener('click', gone);
    setTimeout(gone, Math.max(3200, String(text).length * 60));
  }

  // A pop-up in the centre. Answers true or false for its buttons, null when
  // it is closed with Escape or by tapping outside.
  function popup(o) {
    return new Promise(function (done) {
      var before = document.activeElement;
      var back = node('div', 'ui-back'), box = node('div', 'ui-box');
      box.setAttribute('role', 'alertdialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', o.title);
      box.appendChild(icon(o.icon || 'ask'));
      box.appendChild(node('h3', '', o.title));
      if (o.text) box.appendChild(node('p', '', o.text));
      if (o.body) box.appendChild(o.body);
      var row = node('div', 'ui-row'); box.appendChild(row);
      function close(answer) {
        document.removeEventListener('keydown', key, true);
        back.classList.remove('on'); setTimeout(function () { back.remove(); }, 180);
        if (before && before.focus && before.isConnected) before.focus();
        done(answer);
      }
      function key(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); }
        if (e.key !== 'Tab') return;
        var f = box.querySelectorAll('button, input'), a = f[0], z = f[f.length - 1];
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
        else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
      }
      if (o.no) { var no = node('button', 'ui-btn', o.no); no.type = 'button'; no.onclick = function () { close(false); }; row.appendChild(no); }
      var yes = node('button', 'ui-btn ui-main' + (o.danger ? ' ui-danger' : ''), o.yes || 'OK'); yes.type = 'button';
      yes.onclick = function () { if (o.onYes && o.onYes() === false) return; close(true); }; row.appendChild(yes);
      back.addEventListener('mousedown', function (e) { if (e.target === back) close(null); });
      document.addEventListener('keydown', key, true);
      back.appendChild(box); document.body.appendChild(back);
      requestAnimationFrame(function () { back.classList.add('on'); });
      (o.focus || (o.danger ? row.firstChild : yes)).focus();
    });
  }

  // ask('Delete this photo? This cannot be undone.') → true or false, later.
  function ask(message) {
    var m = String(message), i = m.indexOf('? '), title = i > 0 ? m.slice(0, i + 1) : m, text = i > 0 ? m.slice(i + 2) : '';
    var word = (/^(delete|remove|decline|stop|log out|close|cancel|void|approve|mark|send)/i.exec(m) || ['Yes'])[0];
    var danger = /^(delete|remove|decline|stop|void)/i.test(m);
    return popup({ title: title, text: text, yes: word, no: /^cancel/i.test(word) ? 'Go back' : 'Cancel', danger: danger, icon: danger ? 'bin' : 'ask' });
  }

  // Drop-in for "if (!sure('Delete?')) return;" inside a click, change or submit
  // handler: the first time it asks and stops; a yes runs the same action again.
  function sure(message) {
    var e = window.event, at = e && e.target;
    if (!at) return false;
    var el = e.type === 'click' ? (at.closest('button, a, [role="button"], label') || at) : at;
    if (el.__uiYes === message) { el.__uiYes = null; return true; }
    ask(message).then(function (yes) {
      if (!yes) return;
      if (!el.isConnected) { toast('The page changed while you were deciding. Please try again.', 'bad'); return; }
      el.__uiYes = message;
      if (e.type === 'click') el.click();
      else if (e.type === 'submit' && el.requestSubmit) el.requestSubmit();
      else el.dispatchEvent(new (e.type.slice(0, 3) === 'key' ? KeyboardEvent : Event)(e.type, { key: e.key, bubbles: true, cancelable: true }));
      el.__uiYes = null;
    });
    return false;
  }

  // For phones and browsers that won't copy by themselves.
  function copyBox(title, text) {
    var input = node('input', 'ui-copy'); input.type = 'text'; input.readOnly = true; input.value = text;
    popup({ title: title, body: input, yes: 'Copy', no: 'Close', icon: 'link', focus: input, onYes: function () {
      input.focus(); input.select(); input.setSelectionRange(0, 99999);
      var ok = false; try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      toast(ok ? 'Copied' : 'Press and hold the text to copy it', ok ? 'ok' : 'bad');
      return ok;
    } });
    input.select();
  }
  function copy(text, title) {
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(function () { toast('Copied'); }, function () { copyBox(title || 'Copy this', text); });
    else copyBox(title || 'Copy this', text);
  }
  window.RnbUI = { toast: toast, ask: ask, sure: sure, popup: popup, copy: copy, copyBox: copyBox };
})();
