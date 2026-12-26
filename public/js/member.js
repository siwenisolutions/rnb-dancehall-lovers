/* Member profile page (/u/:id) — Instagram-style. Phones get the same
   app-style profile the account page uses; computers get the gallery's rail
   layout. Data comes from GET /api/members/:id (public fields only). */
(function () {
  var R = window.RNB, el = R.el, api = R.api;
  var main = document.getElementById('memberMain');

  var id = parseInt((location.pathname.match(/^\/u\/(\d+)/) || [])[1], 10);
  var data = null;

  function initialsOf(name) { return (name || 'Member').split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0); }).join('').toUpperCase(); }
  function handleOf(m) { return m.handle || ('member' + m.id); }
  function avatarInner(m, cls) {
    return m.photo ? el('img', { src: m.photo, alt: '' }) : el('span', { class: cls || 'av-init', text: initialsOf(m.name) });
  }
  function fmtDate(d) {
    if (!d) return '';
    try { return new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }); } catch (e) { return ''; }
  }
  var toastTimer = null;
  function toast(msg) {
    var old = document.querySelector('.mtoast');
    if (old) old.remove();
    var n = el('div', { class: 'mtoast', text: msg });
    document.body.appendChild(n);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { n.remove(); }, 2600);
  }
  function post(path, body) {
    return fetch(path, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e = new Error(d.error || 'Something went wrong.'); e.status = r.status; throw e; }
        return d;
      });
    });
  }
  function shareUrl(url) {
    if (navigator.share) { navigator.share({ title: document.title, url: url }).catch(function () {}); return; }
    if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(url).then(function () { toast('Link copied.'); }, function () {}); return; }
    window.prompt('Copy this link:', url);
  }

  // Line icons (same stroke style as the account page's .bi set).
  var SVG = {
    userplus: '<circle cx="10" cy="8" r="4"/><path d="M3 20c0-4 3-6 7-6M18 9v6M15 12h6"/>',
    share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8 15.8 6.2M8.2 13.2l7.6 4.6"/>',
    camera: '<path d="M4 8h3l2-2.5h6L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.4"/>',
    grid: '<rect x="4" y="4" width="7" height="7" rx="1.4"/><rect x="13" y="4" width="7" height="7" rx="1.4"/><rect x="4" y="13" width="7" height="7" rx="1.4"/><rect x="13" y="13" width="7" height="7" rx="1.4"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
    feed: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
    explore: '<circle cx="12" cy="12" r="9"/><path d="m15.4 8.6-1.7 5.1-5.1 1.7 1.7-5.1z"/>',
    home: '<path d="M4 11.5 12 4l8 7.5"/><path d="M6 10v10h12V10"/>',
    left: '<path d="M15 5l-7 7 7 7"/>'
  };
  function ico(name) {
    var s = el('span', { class: 'bi', 'aria-hidden': 'true' });
    s.innerHTML = '<svg viewBox="0 0 24 24">' + (SVG[name] || '') + '</svg>';
    return s;
  }

  // The follow / unfollow button shared by both layouts. `mobile` picks the
  // account page's pill style; the rail uses the standard button classes.
  var followButtons = [];
  function followBtn(mobile) {
    var cls = mobile
      ? 'pbtn' + (data.viewer.following ? '' : ' dk')
      : 'btn ' + (data.viewer.following ? 'btn-outline' : 'btn-primary') + ' btn-block';
    var b = el('button', {
      type: 'button', class: cls, 'data-no-ic': '',
      text: data.viewer.following ? 'Following' : 'Follow'
    });
    b.addEventListener('click', function () {
      if (data.viewer.self) { location.href = '/account'; return; }
      if (!data.viewer.loggedIn) { toast('Log in to follow people.'); location.href = '/account'; return; }
      b.disabled = true;
      post('/api/members/' + data.member.id + '/follow', {}).then(function (d) {
        data.viewer.following = d.following;
        data.stats.followers = d.followers;
        syncFollowButtons();
        rerenderStats();
      }).catch(function (err) { toast(err.message); })
        .then(function () { b.disabled = false; });
    });
    followButtons.push(b);
    return b;
  }
  function syncFollowButtons() {
    followButtons.forEach(function (b) {
      var mobile = b.classList.contains('pbtn');
      b.textContent = data.viewer.following ? 'Following' : 'Follow';
      b.classList.toggle('dk', mobile && !data.viewer.following);
      if (!mobile) {
        b.classList.toggle('btn-outline', data.viewer.following);
        b.classList.toggle('btn-primary', !data.viewer.following);
      }
    });
  }

  // "Suggested for you" — the Instagram-style follow banner: the brand
  // gradient card with the profile's own Follow button and a row of other
  // members to follow. Shown in the feed column on both layouts.
  function followBanner() {
    var card = el('div', { class: 'mfollow' });
    var copy = el('div', { class: 'mfollow-copy' }, [
      el('h2', { class: 'mfollow-title', text: 'People to follow' }),
      el('p', { class: 'mfollow-sub', text: data.viewer.self
        ? 'This is your profile — share it so people can find you.'
        : 'Follow ' + (data.member.name || 'this member') + ' and the rest of the ' + (R.t('site_name') || 'community') + ' crew.' })
    ]);
    if (!data.viewer.self) {
      copy.appendChild(el('div', { class: 'mfollow-actions' }, [followBtn(true)]));
    } else {
      copy.appendChild(el('div', { class: 'mfollow-actions' }, [
        el('a', { class: 'pbtn dk', 'data-no-ic': '', href: '/account', text: 'Edit profile' })
      ]));
    }
    card.appendChild(copy);
    if (data.suggested && data.suggested.length) {
      var row = el('div', { class: 'mfollow-suggest' });
      row.appendChild(el('span', { class: 'mfollow-suggest-label', text: 'Suggested for you' }));
      var chips = el('div', { class: 'mfollow-chips' });
      data.suggested.forEach(function (s) {
        var chip = el('div', { class: 'mfollow-chip' }, [
          el('a', { class: 'mfollow-chip-av', href: '/u/' + s.id, 'aria-label': s.name }, [avatarInner(s, 'ig-avini')]),
          el('b', { class: 'mfollow-chip-name', text: s.name }),
          s.category ? el('span', { class: 'mfollow-chip-cat', text: s.category }) : null,
          el('button', { type: 'button', class: 'mfollow-chip-btn', text: 'Follow', 'data-no-ic': '' })
        ]);
        var btn = chip.querySelector('.mfollow-chip-btn');
        btn.addEventListener('click', function () {
          if (!data.viewer.loggedIn) { toast('Log in to follow people.'); location.href = '/account'; return; }
          btn.disabled = true;
          post('/api/members/' + s.id + '/follow', {}).then(function (d) {
            btn.textContent = d.following ? 'Following' : 'Follow';
            btn.classList.toggle('on', d.following);
          }).catch(function (err) { toast(err.message); })
            .then(function () { btn.disabled = false; });
        });
        chips.appendChild(chip);
      });
      row.appendChild(chips);
    }
    card.appendChild(row);
    return card;
  }

  // The posts area: a grid when there are posts, the app's empty state when
  // there are none (members cannot post photos yet).
  function postsArea() {
    var box = el('div');
    var posts = data.posts || [];
    if (!posts.length) {
      box.className = 'pempty';
      box.appendChild(el('span', { class: 'pcirc', 'data-no-ic': '' }, [ico('camera')]));
      box.appendChild(el('b', { text: 'No posts yet' }));
      box.appendChild(el('span', { text: data.viewer.self ? 'When you share photos, they appear on your profile.' : 'When they share photos, they appear here.' }));
      return box;
    }
    var grid = el('div', { class: 'mposts' });
    posts.forEach(function (p) {
      var src = p.url || (p.id ? R.mediaUrl(p.id, true) : '');
      if (src) grid.appendChild(el('img', { src: src, alt: p.caption || '', loading: 'lazy' }));
    });
    return grid;
  }

  function rerenderStats() {
    document.querySelectorAll('[data-mstat]').forEach(function (n) {
      n.textContent = String(data.stats[n.getAttribute('data-mstat')] || 0);
    });
  }

  // Back to wherever the member came from (Explore, a shared link, search);
  // falls back to Vibes when there is no history. Sits to the left of the
  // profile photo on both layouts.
  function backBtn() {
    return el('button', {
      type: 'button', class: 'mback', 'data-no-ic': '', 'aria-label': 'Back',
      onclick: function () { if (history.length > 1) history.back(); else location.href = '/gallery'; }
    }, [ico('left'), el('span', { text: 'Back' })]);
  }

  // ---------- phone layout: the account page's app-style profile ----------
  function renderMobile() {
    var m = data.member;
    var hero = el('div', { class: 'phero' }, [
      m.photo
        ? el('div', { class: 'phl', style: 'background:#0A0A0F' }, [el('img', { class: 'phimg on', src: m.photo, alt: '', style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover' })])
        : null,
      el('div', { class: 'phl', style: 'background:rgba(10,10,15,.42)' }),
      el('div', { class: 'row between' }, [
        el('div', { class: 'row', style: 'gap:10px;min-width:0' }, [
          el('img', { class: 'plogo', src: '/img/logo.png', alt: '' }),
          el('span', { class: 'phd', style: 'cursor:default' }, [el('b', { text: handleOf(m) })])
        ])
      ]),
      el('div', { class: 'row', style: 'gap:22px;margin-top:16px;align-items:center' }, [
        el('span', { class: 'pavbtn', style: 'cursor:default' }, [
          el('span', { class: 'pav2', style: 'width:86px;height:86px' }, [
            el('span', { class: 'pnn' }, [avatarInner(m)])
          ])
        ]),
        el('div', { class: 'row', style: 'flex:1;justify-content:space-around' }, [
          pstat(data.stats.posts, 'posts'), pstat(data.stats.followers, 'followers'), pstat(data.stats.following, 'following')
        ])
      ]),
      el('div', { style: 'margin-top:12px' }, [
        el('div', { class: 'row between', style: 'align-items:center;gap:10px' }, [
          el('div', { class: 'pname', text: m.name || 'Member', style: 'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }),
          backBtn()
        ]),
        m.category ? el('div', { class: 'mute pcat', text: m.category }) : null,
        m.bio ? el('div', { class: 'pbio', text: m.bio }) : null,
        m.link ? el('a', { class: 'plinkt', 'data-no-ic': '', href: /^https?:/i.test(m.link) ? m.link : 'https://' + m.link, target: '_blank', rel: 'noopener nofollow', text: m.link.replace(/^https?:\/\//, '') }) : null,
        m.created_at ? el('div', { class: 'mute pcat', text: 'Member since ' + fmtDate(m.created_at) }) : null
      ]),
      el('div', { class: 'row', style: 'gap:8px;margin-top:16px' }, [
        data.viewer.self
          ? el('a', { class: 'pbtn dk', 'data-no-ic': '', href: '/account' }, [ico('edit'), el('span', { text: 'Edit profile' })])
          : followBtn(true),
        el('button', { type: 'button', class: 'pbtn', 'data-no-ic': '', onclick: function () { shareUrl(location.href); } }, [ico('share'), el('span', { text: 'Share profile' })])
      ]),
      el('div', { class: 'ovedge' })
    ]);

    var tabs = el('div', { class: 'ptabs' }, [
      el('button', { type: 'button', class: 'on', 'data-no-ic': '', 'aria-label': 'Posts' }, [ico('grid')])
    ]);
    main.appendChild(el('div', { class: 'account-app' }, [hero, followBanner(), tabs, postsArea()]));
  }

  function pstat(value, label) {
    return el('span', { class: 'pst', 'data-no-ic': '', style: 'cursor:default' }, [
      el('b', { 'data-mstat': label === 'posts' ? 'posts' : label === 'followers' ? 'followers' : 'following', text: String(value || 0) }),
      el('span', { text: label })
    ]);
  }

  // ---------- computer layout: the gallery's rail + feed column ----------
  function renderDesktop() {
    var m = data.member;
    function stat(v, label) {
      var key = label.toLowerCase();
      return el('span', { class: 'ig-stat' }, [
        el('b', { 'data-mstat': key, text: String(v || 0) }), el('span', { text: label })
      ]);
    }
    var rail = el('aside', { class: 'ig-rail', 'aria-label': 'Profile' }, [
      el('div', { class: 'ig-profile' }, [
        el('span', { class: 'mback-wrap' }, [backBtn()]),
        data.viewer.self
          ? el('a', { class: 'ig-avatar ig-avatar-xl', href: '/account', 'aria-label': 'Your profile' }, [avatarInner(m, 'ig-avini')])
          : el('span', { class: 'ig-avatar ig-avatar-xl' }, [avatarInner(m, 'ig-avini')]),
        el('b', { class: 'ig-name', text: m.name || 'Member' }),
        el('span', { class: 'ig-handle', text: '@' + handleOf(m) })
      ]),
      el('div', { class: 'ig-stats' }, [
        stat(data.stats.posts, 'Posts'), el('i', { 'aria-hidden': 'true' }),
        stat(data.stats.followers, 'Followers'), el('i', { 'aria-hidden': 'true' }),
        stat(data.stats.following, 'Following')
      ]),
      el('div', { class: 'ig-bio' }, [
        el('b', { text: m.name || 'Member' }),
        el('span', { class: 'ig-role', text: [m.category, m.bio].filter(Boolean).join(' · ') || 'RnB Dancehall Lovers member' }),
        m.link ? el('a', { class: 'ig-role mlink', 'data-no-ic': '', href: /^https?:/i.test(m.link) ? m.link : 'https://' + m.link, target: '_blank', rel: 'noopener nofollow', text: m.link.replace(/^https?:\/\//, '') }) : null,
        m.created_at ? el('span', { class: 'ig-role', text: 'Member since ' + fmtDate(m.created_at) }) : null
      ]),
      el('div', { class: 'acct-rail-act' }, [
        data.viewer.self
          ? el('a', { class: 'btn btn-primary btn-block', 'data-no-ic': '', href: '/account', text: 'Edit profile' })
          : followBtn(false),
        el('button', { type: 'button', class: 'btn btn-outline btn-block', 'data-no-ic': '', onclick: function () { shareUrl(location.href); }, text: 'Share profile' })
      ]),
      el('nav', { class: 'ig-nav', 'aria-label': 'Browse' }, [
        el('a', { class: 'ig-nav-item', href: '/gallery' }, [igIcon('feed'), el('span', { text: 'Vibes' })]),
        el('a', { class: 'ig-nav-item', href: '/explore' }, [igIcon('explore'), el('span', { text: 'Explore' })]),
        el('a', { class: 'ig-nav-item', href: '/' }, [igIcon('home'), el('span', { text: 'Home' })])
      ])
    ]);

    var col = el('main', { class: 'ig-main' }, [
      el('section', { class: 'ig-sec' }, [
        el('div', { class: 'ig-feedhead' }, [el('h2', { class: 'ig-h2', text: 'Posts' })]),
        followBanner(),
        postsArea()
      ])
    ]);
    main.appendChild(el('div', { class: 'ig-app' }, [rail, col]));
  }

  // ig-nav icons use the gallery's stroke icon set.
  var IG_SVG = {
    feed: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
    explore: '<circle cx="12" cy="12" r="9"/><path d="m15.4 8.6-1.7 5.1-5.1 1.7 1.7-5.1z"/>',
    home: '<path d="M4 11.5 12 4l8 7.5"/><path d="M6 10v10h12V10"/>'
  };
  function igIcon(name) {
    var s = el('span', { class: 'ig-i', 'aria-hidden': 'true' });
    s.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + (IG_SVG[name] || '') + '</svg>';
    return s;
  }

  function render() {
    main.textContent = '';
    followButtons.length = 0;
    document.title = (data.member.name || 'Member') + ' (@' + handleOf(data.member) + ') · ' + (R.t('site_name') || 'RnB Dancehall Lovers');
    if (window.matchMedia('(min-width:881px)').matches) renderDesktop(); else renderMobile();
  }

  var wide = window.matchMedia('(min-width:881px)');
  function onWide() { if (data) render(); }
  if (wide.addEventListener) wide.addEventListener('change', onWide);
  else if (wide.addListener) wide.addListener(onWide);

  if (!id) { main.innerHTML = '<p class="status-msg">Profile not found.</p>'; return; }
  api('/api/members/' + id).then(function (d) {
    data = d;
    render();
  }).catch(function (err) {
    main.textContent = '';
    main.appendChild(el('p', { class: 'status-msg', text: err.message || 'Profile not found.' }));
  });
})();
