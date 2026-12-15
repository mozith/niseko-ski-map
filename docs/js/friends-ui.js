/* Friends screen. Feature 'friends'.
   The Friends tab (set up, join, share switch, the family list, invite) and one marker per person on the map.
   All the sending, listening and scrambling is SkiFriends (friends-core.js); this file only decides when to call it
   and shows what it says. Sharing is opt-in: nothing is sent until this person switches "Share my location" on.

   Kept in Ski.store:
     'friendsId'  a random id for this phone, made once and kept for good
     'friends'    { code, name, color, sharing }   (code is null after leaving; name and colour stay as defaults)

   Test hooks (URL):
     ?friendsmock=1        an in-page fake relay with Sam and Mika who move every few seconds (no network)
     ?friendsmock=stale    the same, but Mika's last news is 13 minutes old
     ?friendsmock=limit    the fake relay says the daily limit is used up on every send
     ?friendsmock=offline  the fake relay cannot be reached at all
     ?friendstest=1        allow sending a practice position (?at=...), which is never sent otherwise */
(function () {
  'use strict';
  if (!window.Ski || !Ski.feature || !window.SkiFriends) return;

  var F = window.SkiFriends;
  var esc = Ski.esc;
  var t = Ski.t;   // every word a person reads goes through this (English is the key)
  var Q = new URLSearchParams(location.search);
  var TEST_SEND = Q.get('friendstest') === '1';
  var MOCK = Q.get('friendsmock');                 // null in real use
  var NATIVE = !!window.__easywayNative;
  var relayMeta = document.querySelector('meta[name="easyway-live-relay"]');
  var relay = relayMeta && relayMeta.content.trim();
  var VIEW = 'friends';

  /* The styles are in their own small file. Link it here so the page needs no change. */
  (function () {
    if (document.querySelector('link[href*="css/friends.css"]')) return;
    var l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'css/friends.css?v=1';
    document.head.appendChild(l);
  })();

  /* The six person colours of the design kit. Only these tokens are ever sent or read, so nothing from
     another phone goes into HTML or CSS as a colour. */
  var COLORS = [['p1', 'Purple'], ['p2', 'Orange'], ['p3', 'Teal'], ['p4', 'Pink'], ['p5', 'Blue'], ['p6', 'Gold']];

  /* ---------------------------------------------------------------- what we remember */
  var myId = Ski.store.get('friendsId', null);
  if (typeof myId !== 'string' || myId.length < 8) { myId = randomId(); Ski.store.set('friendsId', myId); }
  var saved = Ski.store.get('friends', null) || {};
  var me = { name: cleanName(saved.name || ''), color: colorToken(saved.color) || '' };

  var g = null;              // the SkiFriends group while in one
  var code = null;           // its tidy code
  var sharing = false;       // "Share my location" is on
  var people = [];           // g.members()
  var st = null;             // g.state()
  var heldPretend = false;   // sharing is on but the position is a practice one, so it was not sent
  var rec = null;            // last 'record:state' and when it came
  var marks = {};            // person id -> signature of the marker on the map
  var badge = false;
  var lastSig = '';

  function save() {
    Ski.store.set('friends', { code: code, name: me.name, color: me.color, sharing: !!(code && sharing) });
  }

  /* ---------------------------------------------------------------- small helpers */
  function randomId() {
    var a = new Uint8Array(12), s = '';
    try { crypto.getRandomValues(a); } catch (e) { for (var i = 0; i < 12; i++) a[i] = Math.floor(Math.random() * 256); }
    for (var j = 0; j < a.length; j++) s += (a[j] < 16 ? '0' : '') + a[j].toString(16);
    return 'p' + s;
  }
  function cleanName(s) { return Array.from(String(s || '').replace(/\s+/g, ' ').trim()).slice(0, 20).join(''); }
  function colorToken(c) {
    for (var i = 0; i < COLORS.length; i++) if (COLORS[i][0] === c) return c;
    return null;
  }
  function hash(s) { var h = 0; s = String(s || ''); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }
  /* 'is-1' .. 'is-6' for k-avatar. An unknown colour gets a steady one from the id. */
  function colorClass(c, id) {
    for (var i = 0; i < COLORS.length; i++) if (COLORS[i][0] === c) return 'is-' + (i + 1);
    return 'is-' + (hash(id) % COLORS.length + 1);
  }
  function initial(name) { return esc((Array.from(String(name || '?').trim())[0] || '?').toUpperCase()); }
  function ago(ms) {
    var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 45) return t('just now');
    var m = Math.max(1, Math.round(s / 60));
    if (m < 60) return t('{n} min ago', { n: m });
    var h = Math.round(m / 60);
    return h === 1 ? t('1 hour ago') : t('{n} hours ago', { n: h });
  }
  /* The screen reader's "120 m, to the north-east", one whole phrase per direction. */
  var WIND = ['{dist}, to the north', '{dist}, to the north-east', '{dist}, to the east', '{dist}, to the south-east',
    '{dist}, to the south', '{dist}, to the south-west', '{dist}, to the west', '{dist}, to the north-west'];
  /* Two sentences side by side: a space in English, nothing in Chinese. */
  function two(a, b) { return t('{first} {second}', { first: a, second: b }); }
  function onFriendsTab() { return Ski.state.tab === 'friends' && Ski.state.view === 'idle'; }
  /* Keep the buttons, selected invite link and scroll container alive during news. */
  function rerender() {
    if (!onFriendsTab()) return;
    var b = document.getElementById('sheet-body'), top = b ? b.scrollTop : 0;
    if (!b) return;
    var next = document.createElement('div');
    next.innerHTML = g ? groupHtml() : setupHtml();
    patchGroup(b, next);
    if (b && top) b.scrollTop = top;
  }
  function patchGroup(el, next) {
    function key(n) { return n.nodeType === 1 ? n.tagName + ':' + (n.id || n.getAttribute('data-fr-person') || n.getAttribute('data-fr') || n.getAttribute('data-fr-part') || '') : String(n.nodeType); }
    Array.from(next.childNodes).forEach(function (want, i) {
      var old = el.childNodes[i];
      if (!old || key(old) !== key(want)) {
        var match = Array.from(el.childNodes).slice(i + 1).filter(function (n) { return key(n) === key(want); })[0];
        if (match) { el.insertBefore(match, old || null); old = match; }
        else { el.insertBefore(want.cloneNode(true), old || null); return; }
      }
      if (old.isEqualNode(want) || old.id === 'fr-linkbox') return;
      if (old.nodeType !== 1) { old.nodeValue = want.nodeValue; return; }
      Array.from(old.attributes).forEach(function (a) { if (!want.hasAttribute(a.name)) old.removeAttribute(a.name); });
      Array.from(want.attributes).forEach(function (a) { if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value); });
      patchGroup(old, want);
    });
    while (el.childNodes.length > next.childNodes.length) el.lastChild.remove();
  }
  function setHtml(el, html) {
    if (el && el.__frHtml !== html) { el.innerHTML = html; el.__frHtml = html; }
  }
  function avatar(name, color, id, dot, extra) {
    return '<span class="k-avatar ' + colorClass(color, id) + (extra ? ' ' + extra : '') + '" aria-hidden="true">' + initial(name) +
      (dot ? '<i class="k-avatar-dot is-' + dot + '"></i>' : '') + '</span>';
  }

  /* ---------------------------------------------------------------- what a person is doing */
  /* The run's level as 0 green, 1 red, 2 black, 3 expert, or null. */
  function levelOf(p) {
    if (p.status !== 'run' || !p.where || !Ski.state.data) return null;
    var loc = Ski.locate(p.lat, p.lon), diff = null;
    if (loc && loc.run && loc.run.name === p.where) diff = loc.run.diff;
    else {
      var runs = Ski.state.data.runs || [];
      for (var i = 0; i < runs.length; i++) if (runs[i].name === p.where) { diff = runs[i].diff; break; }
    }
    return ON_LEVEL[diff] ? diff : null;
  }
  var ON_LEVEL = ['On {name}, green run', 'On {name}, red run', 'On {name}, black run', 'On {name}, expert run'];
  function doing(p) {
    var w = p.where ? esc(p.where) : '';
    if (p.stale) return w ? t('Last seen near {name}', { name: w }) : t('No news for a while');
    if (p.status === 'run') { var lv = levelOf(p); return w ? t(lv == null ? 'On {name}' : ON_LEVEL[lv], { name: w }) : t('Skiing'); }
    if (p.status === 'lift') return w ? t('On the {lift}', { lift: w }) : t('On a lift');
    if (p.status === 'paused') return t('Paused');
    return w ? t('Stopped near {name}', { name: w }) : t('Stopped');
  }
  function dotOf(p) { return p.stale ? 'stale' : (p.status === 'run' || p.status === 'lift' || p.status === 'paused' ? p.status : 'idle'); }
  function subText(p) { return doing(p) + ' \u00b7 ' + ago(p.seen); }
  function trailHtml(p) {
    var here = Ski.pos;
    if (!here) return '';
    var d = Ski.R.dist(here.lat, here.lon, p.lat, p.lon);
    var b = Ski.R.bearing(here.lat, here.lon, p.lat, p.lon);
    var turn = b - (Ski.map && Ski.map.getBearing ? Ski.map.getBearing() : 0);
    var dist = Ski.fmt.metres(d);
    return '<span aria-label="' + esc(t(WIND[Math.round(b / 45) % 8], { dist: dist })) + '">' + dist + '</span>' +
      '<small class="fr-dir"><span style="transform:rotate(' + Math.round(turn) + 'deg)">' + Ski.icon('arrow-up', 15) + '</span>' + t('away') + '</small>';
  }

  /* ---------------------------------------------------------------- my own updates */
  /* What I am doing: the Record screen knows best while it records; otherwise work it out from the map. */
  function myStatus(p) {
    var r = rec && Date.now() - rec.at < 20000 && (rec.s.status === 'recording' || rec.s.status === 'paused') ? rec.s : null;
    var loc = Ski.locate(p.lat, p.lon);
    var near = '';
    if (loc) {
      if (loc.run) near = loc.run.name || '';
      else if (loc.lift && loc.liftDist < 150) near = loc.lift.name;
      else if (loc.nearRun && loc.runDist < 150) near = loc.nearRun.name || '';
    }
    if (r) {
      if (r.status === 'paused') return { status: 'paused', where: near };
      if (r.mode === 'run' || r.mode === 'lift') return { status: r.mode, where: r.name || near };
      return { status: 'idle', where: near };
    }
    if (!loc) return { status: 'idle', where: '' };
    var lt = Ski.state.liftTrack;
    if (loc.lift && lt && lt.on && lt.id === loc.lift.id) return { status: 'lift', where: loc.lift.name };
    var still = typeof p.speed === 'number' && p.speed < 1;
    if (loc.run && !still) return { status: 'run', where: loc.run.name || '' };
    return { status: 'idle', where: near };
  }
  function send(p) {
    if (!g || !sharing || !p) return;
    if (p.source === 'pretend' && !TEST_SEND) {
      if (!heldPretend) { heldPretend = true; rerender(); }
      return;
    }
    if (heldPretend) { heldPretend = false; rerender(); }
    var s = myStatus(p);
    var hd = typeof Ski.state.heading === 'number' ? Ski.state.heading : (typeof p.moveHeading === 'number' ? p.moveHeading : null);
    g.update({ lat: p.lat, lon: p.lon, acc: p.acc, heading: hd, speed: p.speed, status: s.status, where: s.where, t: p.t });
  }

  /* ---------------------------------------------------------------- joining and leaving */
  function joinGroup(newCode, opts) {
    opts = opts || {};
    var tidy = F.normalise(newCode);
    var o = { code: tidy, me: { id: myId, name: me.name || 'Me', color: me.color } };
    if (MOCK) {
      if (window.__friendsMock) window.__friendsMock.stop();
      var m = mockRelay(tidy, MOCK); o.fetch = m.fetch; o.EventSource = m.EventSource;
    } else if (relay) {
      o.liveEndpoint = relay;
    }
    var made;
    try { made = F.create(o); } catch (e) { Ski.toast(e.message || t('This phone cannot join a family group.')); return false; }
    var old = g;
    g = made; code = tidy; people = []; st = g.state();
    if (old) old.stop();
    g.on('members', function (list) { if (g !== made) return; people = list; afterNews(); });
    g.on('state', function (s) { if (g !== made) return; st = s; afterNews(); });
    g.start();
    sharing = !!opts.sharing;
    heldPretend = false;
    save();
    if (sharing) send(Ski.pos);
    afterNews();
    return true;
  }
  function leaveGroup() {
    var old = g;
    g = null; code = null; sharing = false; people = []; st = null; heldPretend = false;
    save();
    afterNews();
    if (old) old.stop();
  }
  /* The core has no way to change name or colour in place, so the group is joined again with the new ones. */
  function changeMe(name, color) {
    me.name = name; me.color = color;
    if (code) joinGroup(code, { sharing: sharing }); else save();
  }
  function setSharing(on) {
    if (!g) return;
    sharing = on;
    save();
    if (on) {
      if (Ski.pos) { send(Ski.pos); Ski.toast(t('Sharing is on. Your family can see where you are.')); }
      else { Ski.startGPS(); Ski.toast(t('Sharing is on. Finding you first\u2026')); }
    } else {
      heldPretend = false;
      g.update(null);
      Ski.toast(t('Sharing is off. Nobody sees you now. You can still see your family.'));
    }
    rerender();
  }

  /* ---------------------------------------------------------------- news in: list, markers, badge */
  function afterNews() {
    drawMarkers();
    var on = people.some(function (p) { return !p.stale; });
    if (on !== badge) { badge = on; Ski.setBadge('friends', on); }
    var sig = JSON.stringify([code, sharing, heldPretend, !!Ski.pos, st && [st.connected, st.sending, st.error, st.live, !!st.lastSentAt],
      people.map(function (p) { return [p.id, p.name, p.color, p.status, p.where, p.stale]; })]);
    if (sig !== lastSig) { lastSig = sig; rerender(); }
  }

  function pinHtml(p) {
    return '<div class="fr-pin-in">' + avatar(p.name, p.color, p.id, dotOf(p), 'is-small is-pin') +
      '<span class="fr-pin-name">' + esc(p.name) + '</span></div>';
  }
  function drawMarkers() {
    if (!Ski.state.ready || !Ski.mapview) return;
    var seen = {};
    people.forEach(function (p) {
      seen[p.id] = 1;
      var html = pinHtml(p), cls = 'fr-pin' + (p.stale ? ' is-stale' : ''), sig = cls + html;
      if (marks[p.id] === sig) { Ski.mapview.moveMarker('fr-' + p.id, p.lat, p.lon); return; }
      var mk = Ski.mapview.marker('fr-' + p.id, p.lat, p.lon, html, { cls: cls });
      marks[p.id] = sig;
      var el = mk && mk.getElement && mk.getElement();
      if (el) {
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', p.name + ': ' + doing(p).replace(/<[^>]*>/g, ''));
        el.addEventListener('click', function (ev) { ev.stopPropagation(); Ski.tab('friends'); });
      }
    });
    Object.keys(marks).forEach(function (id) {
      if (!seen[id]) { Ski.mapview.marker('fr-' + id, null); delete marks[id]; }
    });
  }

  /* Once a second while the tab shows: fresh "2 min ago" and distances, without redrawing the rows. */
  function tick() {
    if (!g || !onFriendsTab()) return;
    var body = document.getElementById('sheet-body');
    if (!body) return;
    people = g.members();
    people.forEach(function (p) {
      var sub = body.querySelector('[data-fr-sub="' + cssId(p.id) + '"]');
      setHtml(sub, subText(p));
      var tr = body.querySelector('[data-fr-trail="' + cssId(p.id) + '"]');
      setHtml(tr, trailHtml(p));
    });
    var mine = body.querySelector('[data-fr-sub="me"]');
    setHtml(mine, mySub());
  }
  function cssId(id) { return String(id).replace(/["\\]/g, ''); }

  /* ---------------------------------------------------------------- the tab */
  function render(el) {
    bind(el);
    el.innerHTML = g ? groupHtml() : setupHtml();
  }

  function privacy() { return t('Only people with your family code can see you. Positions are scrambled before they leave the phone.'); }

  function setupHtml() {
    return '<div class="k-empty fr-intro"><span class="k-empty-icon">' + Ski.icon('friends', 38) + '</span>' +
      '<b>' + t('See your family on the map') + '</b>' +
      '<p>' + t('Everyone in your family group shows on this map, with what they are doing. Your place is only shared when you switch it on.') + '</p></div>' +
      '<div class="k-stack">' +
      '<button type="button" class="k-btn is-primary is-large is-block" data-fr="start">' + Ski.icon('plus', 22) + t('Start a family group') + '</button>' +
      '<button type="button" class="k-btn is-tint is-large is-block" data-fr="join">' + Ski.icon('link', 22) + t('Join with a code') + '</button>' +
      '</div>' +
      '<p class="k-fine">' + privacy() + '</p>';
  }

  function mySub() {
    if (!sharing) return t('Not sharing. Nobody sees you.');
    if (heldPretend) return t('Sharing is on, but a practice spot is not sent');
    if (!Ski.pos) return t('Sharing is on. Waiting for your location');
    if (st && st.lastSentAt) return t('Sharing \u00b7 last sent {ago}', { ago: ago(st.lastSentAt) });
    if (st && st.error) return t('Sharing \u00b7 not sent yet');
    return t('Sharing \u00b7 sending\u2026');
  }

  function noticesHtml() {
    var out = '', err = st && !st.live && st.error, T = F.TEXT;
    if (err) {
      var bad = err === T.relayDay || err === T.ownDay;
      var more = err === T.noSignal ? (people.length ? t('The places below are the last ones we heard.') : '') :
        err === T.relayDay ? t('Switching between Wi-Fi and mobile data may help.') : '';
      out += '<p class="verdict ' + (bad ? 'bad' : 'note') + '">' + (more ? two(esc(err), more) : esc(err)) + '</p>';
    } else if (st && !st.connected && !st.live) {
      out += '<p class="verdict note">' + t('Connecting to your family\u2026') + '</p>';
    }
    if (sharing && heldPretend) out += '<p class="verdict note">' + t('You are on a practice spot, so your place is not shared.') + '</p>';
    if (sharing && !Ski.pos) {
      out += '<div class="verdict note fr-need">' + t('Waiting for your location before sharing.') +
        '<button type="button" class="k-btn is-small is-tint" data-fr="gps">' + t('Show where I am') + '</button></div>';
    }
    return out;
  }

  function shareSwitchHtml() {
    var line = sharing && st && st.live
      ? t('Moving locations can update every few seconds while this map is open.')
      : sharing
      ? (NATIVE ? t('Your family sees where you are. It updates every few minutes, not live.')
                : t('Your family sees where you are. It updates every few minutes, not live, and only while this map is open.'))
      : t('When on, your family sees where you are, updated every few minutes while this map is open.');
    return '<button type="button" class="fr-share" role="switch" aria-checked="' + sharing + '" data-fr="share">' +
      '<span class="fr-share-t">' + t('Share my location') + '<small>' + line + '</small></span><span class="k-switch"></span></button>';
  }

  function personRow(p) {
    return '<button type="button" class="k-item' + (p.stale ? ' is-dim' : '') + '" data-fr-person="' + esc(p.id) + '">' +
      avatar(p.name, p.color, p.id, dotOf(p)) +
      '<span class="k-item-body"><span class="k-item-title">' + esc(p.name) + '</span>' +
      '<span class="k-item-sub" data-fr-sub="' + esc(cssId(p.id)) + '">' + subText(p) + '</span></span>' +
      '<span class="k-item-trail" data-fr-trail="' + esc(cssId(p.id)) + '">' + trailHtml(p) + '</span></button>';
  }

  function groupHtml() {
    var html = '<div data-fr-part="notices">' + noticesHtml() + '</div>' + shareSwitchHtml();
    html += '<h3 class="k-h">' + t('Your family') + '</h3><div class="k-list">' +
      '<button type="button" class="k-item" data-fr="me">' + avatar(me.name || 'Me', me.color, myId, sharing ? 'idle' : null) +
      '<span class="k-item-body"><span class="k-item-title">' + (me.name ? t('You ({name})', { name: esc(me.name) }) : t('You')) + '</span>' +
      '<span class="k-item-sub" data-fr-sub="me">' + mySub() + '</span></span>' +
      '<span class="k-item-go">' + Ski.icon('edit', 18) + '</span></button>' +
      people.map(personRow).join('') + '</div>';
    if (!people.length && st && st.error === F.TEXT.noSignal) {
      html += '<p class="k-fine">' + t('Your family shows here once there is signal.') + '</p>';
    } else if (!people.length) {
      html += '<p class="k-fine">' + t('Nobody else here yet. Share the code below so your family can join. If they have joined, check the code matches.') + '</p>';
    } else if (!sharing) {
      html += '<p class="k-fine">' + t('You can see them while sharing is off. Tap a name to find them on the map.') + '</p>';
    } else {
      html += '<p class="k-fine">' + t('Tap a name to find them on the map. Faded means no news for over 10 minutes.') + '</p>';
    }
    html += '<h3 class="k-h">' + t('Invite your family') + '</h3>' + inviteHtml(!people.length) +
      '<h3 class="k-h">' + t('Group') + '</h3><div class="k-list">' +
      '<button type="button" class="k-item" data-fr="me"><span class="k-item-lead">' + Ski.icon('edit', 20) + '</span><span class="k-item-body"><span class="k-item-title">' + t('Change my name or colour') + '</span></span></button>' +
      '<button type="button" class="k-item" data-fr="share"' + (sharing ? '' : ' hidden') + '><span class="k-item-lead">' + Ski.icon('close', 20) + '</span><span class="k-item-body"><span class="k-item-title">' + t('Stop sharing my location') + '</span></span></button>' +
      '<button type="button" class="k-item" data-fr="leave"><span class="k-item-lead fr-red">' + Ski.icon('close', 20) + '</span><span class="k-item-body"><span class="k-item-title">' + t('Leave the family group') + '</span><span class="k-item-sub">' + t('Tells the others you left') + '</span></span></button>' +
      '</div><p class="k-fine">' + privacy() + '</p>';
    return html;
  }

  function inviteHtml(big) {
    var canShare = typeof navigator.share === 'function';
    return '<div class="k-card is-tint fr-invite' + (big ? ' is-big' : '') + '">' +
      '<span class="fr-code-label">' + t('Family code') + '</span>' +
      '<div class="fr-code" aria-label="' + esc(t('Family code {code}', { code: code.split('-').join(' ') })) + '">' + esc(code) + '</div>' +
      '<p class="fr-invite-note">' + t('Read it out, or send the invite link in your family chat.') + '</p>' +
      '<div class="k-btns">' +
      '<button type="button" class="k-btn is-tint" data-fr="copy">' + Ski.icon('link', 20) + t('Copy invite link') + '</button>' +
      (canShare ? '<button type="button" class="k-btn is-tint" data-fr="sharesheet">' + Ski.icon('share', 20) + t('Share') + '</button>' : '') +
      '</div><input class="fr-input fr-linkbox" id="fr-linkbox" readonly hidden aria-label="' + esc(t('Invite link')) + '"></div>';
  }

  /* ---------------------------------------------------------------- panels: start, join, me, leave */
  function colorsHtml(picked) {
    return '<div class="fr-colors" role="radiogroup" aria-label="' + esc(t('Your colour')) + '">' + COLORS.map(function (c, i) {
      return '<button type="button" class="fr-color" role="radio" aria-checked="' + (c[0] === picked) + '" aria-label="' + esc(t(c[1])) + '" data-fr-color="' + c[0] + '">' +
        '<span class="k-avatar is-' + (i + 1) + '">' + initial(me.name || '?') + '</span></button>';
    }).join('') + '</div>';
  }
  function nameField() {
    return '<div class="field"><label class="label" for="fr-name">' + t('Your first name') + '</label>' +
      '<input class="fr-input" id="fr-name" maxlength="20" autocomplete="off" autocapitalize="words" enterkeyhint="done" value="' + esc(me.name) + '" placeholder="' + esc(t('For example Sam')) + '"></div>';
  }
  function pickedColor() { return me.color || COLORS[hash(myId) % COLORS.length][0]; }

  function showStart() {
    var body = Ski.sheet.show(
      '<p class="sub">' + t('You get a family code. Share it with your family so they can join.') + '</p>' +
      '<form data-fr-form="make" novalidate>' + nameField() +
      '<div class="field"><div class="label">' + t('Your colour') + '</div>' + colorsHtml(pickedColor()) + '</div>' +
      '<p class="fr-err" id="fr-err" role="alert"></p>' +
      '<button type="submit" class="k-btn is-primary is-large is-block">' + t('Make the group') + '</button></form>' +
      '<p class="k-fine">' + privacy() + '</p>', { id: VIEW + '-start', title: t('Start a family group'), closeLabel: t('Back') });
    bind(body);
  }

  function showJoin(preset) {
    var body = Ski.sheet.show(
      (g ? '<p class="verdict note">' + t('You are in a family group now. Joining another one leaves it.') + '</p>' : '') +
      '<form data-fr-form="join" novalidate>' +
      (preset
        ? '<div class="k-card is-tint fr-invite"><span class="fr-code-label">' + t('You were invited with this code') + '</span><div class="fr-code">' + esc(preset) + '</div>' +
          '<input type="hidden" id="fr-code" value="' + esc(preset) + '"></div>' +
          '<button type="button" class="k-btn is-quiet is-small" data-fr="join-type">' + t('Type a different code') + '</button>'
        : '<div class="field"><label class="label" for="fr-code">' + t('Family code') + '</label>' +
          '<input class="fr-input fr-code-in" id="fr-code" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="next" placeholder="PINE-FOX-LAKE-48213">' +
          '<p class="k-fine" id="fr-code-hint">' + t('Three words and five numbers. Small letters, spaces and dashes are fine.') + '</p></div>') +
      nameField() +
      (preset ? '' : '<div class="field"><div class="label">' + t('Your colour') + '</div>' + colorsHtml(pickedColor()) + '</div>') +
      '<p class="fr-err" id="fr-err" role="alert"></p>' +
      '<button type="submit" class="k-btn is-primary is-large is-block">' + t('Join') + '</button></form>' +
      '<p class="k-fine">' + privacy() + '</p>', { id: VIEW + '-join', title: t('Join a family group'), closeLabel: t('Back') });
    bind(body);
  }

  function showMe() {
    var body = Ski.sheet.show(
      '<form data-fr-form="me" novalidate>' + nameField() +
      '<div class="field"><div class="label">' + t('Your colour') + '</div>' + colorsHtml(pickedColor()) + '</div>' +
      '<p class="fr-err" id="fr-err" role="alert"></p>' +
      '<button type="submit" class="k-btn is-primary is-large is-block">' + t('Save') + '</button></form>', { id: VIEW + '-me', title: t('Your name and colour'), closeLabel: t('Back') });
    bind(body);
  }

  function showLeave() {
    var body = Ski.sheet.show(
      '<p class="sub">' + t('You stop sharing and stop seeing your family. The others see that you left. You can join again with the same code.') + '</p>' +
      '<div class="k-stack"><button type="button" class="k-btn is-danger is-primary is-large is-block" data-fr="leave-yes">' + t('Leave the group') + '</button>' +
      '<button type="button" class="k-btn is-large is-block" data-act="close">' + t('Stay in the group') + '</button></div>', { id: VIEW + '-leave', title: t('Leave the family group?'), closeLabel: t('Back') });
    bind(body);
  }

  /* ---------------------------------------------------------------- taps and typing */
  function bind(el) {
    if (!el || el.__frBound) return;
    el.__frBound = true;
    el.addEventListener('click', onClick);
    el.addEventListener('submit', onSubmit);
    el.addEventListener('input', onInput);
  }

  function onClick(ev) {
    var b = ev.target.closest('[data-fr], [data-fr-person], [data-fr-color]');
    if (!b) return;
    if (b.hasAttribute('data-fr-color')) {
      var form = b.closest('form'), c = b.getAttribute('data-fr-color');
      if (!form) return;
      form.querySelectorAll('[data-fr-color]').forEach(function (x) { x.setAttribute('aria-checked', String(x === b)); });
      form.setAttribute('data-picked', c);
      return;
    }
    if (b.hasAttribute('data-fr-person')) {
      var id = b.getAttribute('data-fr-person'), p = people.filter(function (x) { return x.id === id; })[0];
      if (p) Ski.mapview.flyTo({ lat: p.lat, lon: p.lon, zoom: 15.5 });
      return;
    }
    switch (b.getAttribute('data-fr')) {
      case 'start': showStart(); break;
      case 'join': showJoin(null); break;
      case 'join-type': showJoin(null); break;
      case 'me': showMe(); break;
      case 'leave': showLeave(); break;
      case 'leave-yes': leaveGroup(); Ski.sheet.close(); Ski.toast(t('You left the family group. The others are told.')); break;
      case 'share': setSharing(!sharing); break;
      case 'gps': Ski.startGPS(); Ski.toast(t('Finding you\u2026')); break;
      case 'copy': copyLink(); break;
      case 'sharesheet': shareLink(); break;
    }
  }

  function onInput(ev) {
    if (ev.target.id === 'fr-name') {
      var n = ev.target.value.trim();
      var box = ev.target.closest('form');
      if (box) box.querySelectorAll('.fr-color .k-avatar').forEach(function (a) { a.textContent = (Array.from(n)[0] || '?').toUpperCase(); });
    }
    if (ev.target.id === 'fr-code') {
      var hint = document.getElementById('fr-code-hint'), raw = ev.target.value;
      if (!hint) return;
      hint.textContent = F.valid(raw) ? t('Reads as: {code}', { code: F.normalise(raw) }) : t('Three words and five numbers. Small letters, spaces and dashes are fine.');
    }
  }

  function onSubmit(ev) {
    var form = ev.target.closest('[data-fr-form]');
    if (!form) return;
    ev.preventDefault();
    var kind = form.getAttribute('data-fr-form');
    var err = form.querySelector('#fr-err');
    var nameIn = form.querySelector('#fr-name');
    var name = cleanName(nameIn ? nameIn.value : '');
    var color = colorToken(form.getAttribute('data-picked')) || pickedColor();
    function fail(t, focus) { if (err) err.textContent = t; if (focus) focus.focus(); }
    if (!name) return fail(t('Type your first name, so your family knows it is you.'), nameIn);
    if (kind === 'make') {
      var fresh;
      try { fresh = F.newCode(); } catch (e) { return fail(t('This browser cannot make a family code. Try Safari or Chrome.')); }
      me.name = name; me.color = color;
      if (joinGroup(fresh, { sharing: false })) { Ski.sheet.close(); Ski.toast(t('Your family group is ready. Share the code with your family.'), 5000); }
      return;
    }
    if (kind === 'join') {
      var codeIn = form.querySelector('#fr-code'), raw = codeIn ? codeIn.value : '';
      if (!F.valid(raw)) return fail(t('That code is too short. It has three words and five numbers.'), codeIn && codeIn.type !== 'hidden' ? codeIn : null);
      me.name = name; me.color = color;
      var tidy = F.normalise(raw);
      if (tidy === code) { save(); Ski.sheet.close(); Ski.toast(t('You are already in this family group.')); return; }
      if (joinGroup(tidy, { sharing: false })) { Ski.sheet.close(); Ski.toast(t('You joined. Switch on sharing when you want your family to see you.'), 5000); }
      return;
    }
    if (kind === 'me') {
      changeMe(name, color);
      Ski.sheet.close();
      Ski.toast(t('Saved.'));
    }
  }

  /* ---------------------------------------------------------------- invite link */
  function link() { return F.inviteLink(location.origin + location.pathname, code); }
  function copyLink() {
    if (!code) return;
    var url = link();
    var done = function () { Ski.toast(t('Invite link copied. Paste it in your family chat.')); };
    var fallback = function () {
      var box = document.getElementById('fr-linkbox');
      if (!box) return;
      box.hidden = false; box.value = url; box.focus(); box.select();
      try { if (document.execCommand('copy')) { done(); return; } } catch (e) { /* not allowed */ }
      Ski.toast(t('Press and hold the link to copy it.'));
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, fallback);
    else fallback();
  }
  function shareLink() {
    if (!code || typeof navigator.share !== 'function') return;
    navigator.share({ title: t('Our family on the ski map'), text: t('Join our family group on the ski map. The code is {code}.', { code: code }), url: link() })
      .catch(function () { /* closed without sharing */ });
  }

  /* An invite link opened while the page is already open, or as the page opens. */
  function takeInvite() {
    var inv = F.readInvite(location.hash);
    if (!inv) return;
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* old browser: harmless */ }
    if (inv === code) { Ski.tab('friends'); Ski.toast(t('You are already in this family group.')); return; }
    Ski.tab('friends');
    showJoin(inv);
  }

  /* ---------------------------------------------------------------- start up */
  Ski.feature({
    id: 'friends',
    tab: { id: 'friends', label: t('Friends'), icon: 'friends', order: 40, render: render },
    init: function () {
      if (saved.code && F.valid(saved.code)) {
        joinGroup(saved.code, { sharing: !!saved.sharing });
        if (saved.sharing) Ski.toast(t('Family sharing is back on. You can switch it off in Friends.'), 7000);
      }
      takeInvite();
      drawMarkers();
    }
  });
  Ski.on('pos', function (p) { send(p); if (g) afterNews(); });
  Ski.on('record:state', function (s) { if (s) rec = { s: s, at: Date.now() }; });
  Ski.on('tick', tick);
  Ski.on('tab', function (id) { if (id === 'friends' && g) g.tick(); });
  window.addEventListener('hashchange', function () { if (Ski.state.ready) takeInvite(); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && g) { g.tick(); if (sharing) send(Ski.pos); }
  });

  /* ==================================================================================================
     TEST ONLY. A fake relay that lives in this page, used only when the address has ?friendsmock=...
     It speaks just enough of ntfy.sh (poll, live line, publish) for SkiFriends, and plays two people,
     Sam and Mika, who move a little every few seconds. Nothing leaves the page.
     ================================================================================================== */
  function mockRelay(groupCode, mode) {
    var lines = [], subs = [], n = 0, keys = null, pace = null;
    var cast = [
      { id: 'mock-sam', n: 'Sam', c: 'p2', la: 42.8627, lo: 140.6935, st: 'run', sp: 6.2 },
      { id: 'mock-mika', n: 'Mika', c: 'p3', la: 42.8700, lo: 140.6840, st: 'lift', sp: 4.1 }
    ];
    function whereOf(p) {
      var loc = Ski.state.net ? Ski.locate(p.la, p.lo) : null;
      if (!loc) return '';
      if (p.st === 'lift') return loc.lift ? loc.lift.name : '';
      return loc.run ? loc.run.name || '' : '';
    }
    function push(body) {
      var line = JSON.stringify({ id: 'mock' + (++n), time: Math.floor(Date.now() / 1000), event: 'message', topic: keys ? keys.topic : '', message: body });
      lines.push(line);
      subs.slice().forEach(function (s) { s._line(line); });
    }
    function say(p, ts) {
      if (p.gone) return F.seal(keys, { v: 1, id: p.id, st: 'off', ts: ts }).then(push);
      return F.seal(keys, { v: 1, id: p.id, n: p.n, c: p.c, la: p.la, lo: p.lo, ac: 8, hd: 120, sp: p.sp, st: p.st, w: whereOf(p), t: ts, ts: ts }).then(push);
    }
    function step() {
      cast.forEach(function (p, i) {
        if (p.gone || (mode === 'stale' && i === 1)) return;
        p.la += (Math.random() - 0.6) * 0.00012; p.lo += (Math.random() - 0.4) * 0.00012;
        say(p, Date.now());
      });
    }
    var ready = F.derive(groupCode).then(function (k) {
      keys = k;
      var now = Date.now();
      return Promise.all(cast.map(function (p, i) { return say(p, mode === 'stale' && i === 1 ? now - 13 * 60000 : now - 50000 * (i + 1)); }));
    }).then(function () { pace = setInterval(step, 4000); });

    function fetchFake(url, init) {
      if (mode === 'offline') return Promise.reject(new TypeError('test: no signal'));
      return ready.then(function () {
        if (init && init.method === 'POST') {
          if (mode === 'limit') return new Response('{"code":42908,"http":429,"error":"limit reached: daily message quota reached"}', { status: 429 });
          push(String(init.body));
          return new Response('{}', { status: 200 });
        }
        return new Response(lines.join('\n') + '\n', { status: 200 });
      });
    }
    function FakeES(url) {
      var self = this;
      this.url = url; this.readyState = 0; this._on = {};
      setTimeout(function () {
        if (self._closed) return;
        if (mode === 'offline') { if (self.onerror) self.onerror({}); return; }
        ready.then(function () {
          if (self._closed) return;
          self.readyState = 1; subs.push(self);
          if (self.onopen) self.onopen({});
        });
      }, 250);
    }
    FakeES.prototype.addEventListener = function (name, fn) { (this._on[name] = this._on[name] || []).push(fn); };
    FakeES.prototype.close = function () { this._closed = true; this.readyState = 2; var me2 = this; subs = subs.filter(function (s) { return s !== me2; }); };
    FakeES.prototype._line = function (line) { if (this.onmessage) this.onmessage({ data: line }); };

    window.__friendsMock = {
      lines: lines,
      leave: function (id) { cast.forEach(function (p) { if (p.id === id) { p.gone = true; say(p, Date.now()); } }); },
      inject: function (obj) { return ready.then(function () { return F.seal(keys, obj).then(push); }); },
      stop: function () { clearInterval(pace); }
    };
    return { fetch: fetchFake, EventSource: FakeES };
  }
})();
