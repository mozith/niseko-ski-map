/* Record tab: start, pause and stop a ski day, the live numbers, pocket mode, the day's track on the map.
   Uses SkiRecord (record-core.js) for the counting and SkiLogbook (logbook.js, if it is there) for keeping days.
   A day in progress is saved every minute and whenever the page is hidden, so a reload or crash loses at most a minute. */
(function () {
  'use strict';
  if (!window.Ski) return;
  var Ski = window.Ski;

  var KEY = 'easyway.recording';          // the day in progress (and a finished day not yet in the logbook)
  var LAST = 'easyway.lastday';           // the last finished day, kept only when there is no logbook to hold it
  var BROKEN = 'easyway.recording.broken';
  var MAX_AGE = 12 * 3600 * 1000;         // older than this is not "today" any more
  var SAVE_EVERY = 60000;
  var DRAW_EVERY = 5000;
  var Q = new URLSearchParams(location.search);
  var TEST = Q.get('rectest') === '1';
  var EMPTY = { type: 'FeatureCollection', features: [] };
  var COLORS = ['#1faa59', '#e5343a', '#20232a', '#20232a'];

  function native() {
    var n = window.__easywayNative;
    return n && n.isNative && typeof n.startRecording === 'function' ? n : null;
  }

  var rec = null;          // the SkiRecord of the day in progress
  var meta = null;         // { startedAt, sport, resort, wins: [[t0, t1 or null]] } wall-clock windows for the time shown
  var recovery = null;     // a saved day waiting for "carry on" or "end it"
  var ready = false;
  var lastSample = 0;      // wall time the last position went into the recorder
  var nativeFed = false;   // the iPhone app has handed over positions, so it is the only source
  var nativeSince = 0;     // when the page asked the app for them
  var logBusy = false, logFailed = false, storeWarned = false;
  var lastEmit = 0, emitTimer = null;
  var lastDraw = 0, drawTimer = null, drawDirty = false, layersOn = false;
  var pocketEl = null, modalEl = null;

  /* ------------------------------------------------------------ small helpers */
  var esc = Ski.esc;
  /* every text a person reads goes through T (English is the key; js/i18n/zh-record.js has the Chinese) */
  var T = Ski.t || (window.SkiI18n && SkiI18n.t) || function (e, v) { return v ? e.replace(/\{(\w+)\}/g, function (m, k) { return v[k] === undefined ? m : String(v[k]); }) : e; };
  function isZh() { return !!(window.SkiI18n && SkiI18n.isZh && SkiI18n.isZh()); }
  var LEVEL_EN = ['green', 'red', 'black', 'expert'];
  function icon(n, s, c) { return Ski.icon(n, s, c); }
  function int(n) { return String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function km(m) { var k = (m || 0) / 1000; return k < 10 ? k.toFixed(1) : String(Math.round(k)); }
  function kmh(mps) { return Math.round((mps || 0) * 3.6); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function durHtml(ms) {
    var m = Math.floor(Math.max(0, ms) / 60000);
    if (m < 60) return m + '<small>' + T('min') + '</small>';
    return T('{h}<small>h</small> {m}<small>min</small>', { h: Math.floor(m / 60), m: pad(m % 60) });   // one key, so Chinese can word it to fit the tile
  }
  function clock(t) { return Ski.fmt.clock(t); }
  function levelCls(d) { return d === 0 ? 'is-green' : d === 1 ? 'is-red' : d === 2 || d === 3 ? 'is-black' : ''; }
  /* the level word on its own ('Green'), in the reader's language */
  function levelName(d) { return d === null || d === undefined || !LEVEL_EN[d] ? '' : T(['Green', 'Red', 'Black', 'Expert'][d]); }
  function readJSON(k) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
  function writeJSON(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) {
      if (!storeWarned) { storeWarned = true; Ski.toast(T('This phone is out of space for the page. Your day may not be kept if the page closes.'), 6000); }
      return false;
    }
  }
  function drop(k) { try { localStorage.removeItem(k); } catch (e) { /* nothing to do */ } }
  function logbook() { var L = window.SkiLogbook; return L && typeof L.save === 'function' ? L : null; }
  function data() { return Ski.state.data; }
  function elapsed() {
    if (!meta) return 0;
    var sum = 0, now = Date.now();
    meta.wins.forEach(function (w) { sum += Math.max(0, (w[1] === null ? now : w[1]) - w[0]); });
    return sum;
  }
  function status() { return rec ? rec.state().status : 'idle'; }
  function live() { var s = status(); return s === 'recording' || s === 'paused'; }

  var liftKind = null;
  function liftIcon(name) {
    if (!liftKind) {
      liftKind = {};
      ((data() && data().lifts) || []).forEach(function (l) { liftKind[l.name] = l.type; });
    }
    var t = liftKind[name];
    return t === 'gondola' || t === 'mixed_lift' || t === 'cable_car' ? 'gondola' : 'chairlift';
  }

  function recOpts(sport) {
    var d = data();
    return { lifts: d.lifts, runs: d.runs, locate: Ski.locate, sport: sport };
  }

  /* ------------------------------------------------------------ saving: never lose a day */
  function resortOf() {
    if (meta.resort) return meta.resort;
    var d = data(), found = null;
    if (!d) return null;
    rec.segments().some(function (s) {
      if (s.type !== 'lift') return false;
      var l = d.lifts.filter(function (x) { return String(x.id) === String(s.liftId); })[0];
      if (l && l.resort) found = l.resort;
      return !!found;
    });
    if (!found) {
      var tr = rec.track();
      if (tr.length) {
        var loc = Ski.locate(tr[0][0], tr[0][1]), it = loc && (loc.run || loc.lift || loc.nearRun);
        if (it && it.resort) found = it.resort;
      }
    }
    if (found) meta.resort = found;
    return found;
  }

  function buildDay(endedAt) {
    return {
      id: 'd' + meta.startedAt, startedAt: meta.startedAt, endedAt: endedAt || null, sport: meta.sport,
      resort: resortOf() || 'Niseko', totals: rec.totals(), segments: rec.segments(), rec: rec.toJSON()
    };
  }

  /* The day in progress: always in localStorage, and in the logbook when there is one. */
  function saveNow() {
    if (!rec || !live()) return;
    var day;
    try { day = buildDay(null); } catch (e) { if (window.console) console.error('record: could not pack the day', e); return; }
    writeJSON(KEY, { v: 1, savedAt: Date.now(), meta: meta, day: day });
    var L = logbook();
    if (!L || logBusy) return;
    logBusy = true;
    Promise.resolve().then(function () { return L.save(day); })
      .then(function () { logBusy = false; logFailed = false; }, function (e) {
        logBusy = false;
        if (!logFailed && window.console) console.warn('record: logbook save failed, the copy on this phone is kept', e);
        logFailed = true;
      });
  }

  /* A finished day: into the logbook, else kept on this phone as the last day. The working copy goes only once it is safe. */
  function fileDay(day) {
    writeJSON(KEY, { v: 1, savedAt: Date.now(), meta: null, day: day });
    var L = logbook();
    if (!L) {
      writeJSON(LAST, day);
      drop(KEY);
      return Promise.resolve(false);
    }
    return Promise.resolve().then(function () { return L.save(day); }).then(function () {
      drop(KEY);
      return true;
    }, function (e) {
      if (window.console) console.warn('record: logbook save failed, kept on this phone', e);
      writeJSON(LAST, day);
      drop(KEY);
      return false;
    });
  }

  /* ------------------------------------------------------------ positions in */
  function take(p) {
    if (!rec || !live()) return;
    var q = p.raw || p;       // the phone's own reading: the recorder does its own cleaning up
    var n = rec.add({ t: q.t, lat: q.lat, lon: q.lon, acc: q.acc, alt: q.alt, speed: q.speed });
    if (n) { lastSample = Date.now(); scheduleDraw(); }
  }

  Ski.on('pos', function (p) {
    if (!rec || !p) return;
    if (p.source === 'pretend' && !TEST) return;
    if (p.source !== 'gps' && p.source !== 'pretend') return;
    // In the iPhone app every position also reaches the page through onSamples, in order, even after a sleep.
    // Taking the live ones too could jump ahead of a backlog, so they are used only if the app never sends any.
    if (native() && (nativeFed || Date.now() - nativeSince < 15000)) return;
    take(p);
  });

  function onSamples(list) {
    if (!rec || !live() || !list || !list.length) return;
    nativeFed = true;
    var n = rec.add(list.map(function (s) { return { t: s.t, lat: s.lat, lon: s.lon, acc: s.acc, alt: s.alt, speed: s.speed }; }));
    if (n) { lastSample = Date.now(); scheduleDraw(); }
  }

  function nativeOn(resend) {
    var N = native();
    if (!N) return;
    nativeSince = Date.now();
    try {
      N.onSamples = onSamples;
      if (!N.recording) N.startRecording();
      N.keepAwake(true);
      if (resend && typeof N.resend === 'function') N.resend();
    } catch (e) { if (window.console) console.error('record: native start', e); }
  }
  function nativeOff() {
    var N = native();
    if (!N) return;
    try { N.stopRecording(); N.keepAwake(false); N.onSamples = null; } catch (e) { if (window.console) console.error('record: native stop', e); }
  }

  /* ------------------------------------------------------------ the day's track on the map */
  function ensureLayers() {
    if (layersOn || !Ski.map) return;
    var mv = Ski.mapview, W = function (a, b) { return ['interpolate', ['linear'], ['zoom'], 12, a, 16, b]; };
    mv.addSource('rec-track', EMPTY);
    mv.addLayer({ id: 'rec-case', type: 'line', source: 'rec-track', filter: ['!=', ['get', 'k'], 'lift'],
      layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': W(5, 10), 'line-opacity': 0.92 } }, 'route-dots');
    mv.addLayer({ id: 'rec-base', type: 'line', source: 'rec-track', filter: ['==', ['get', 'k'], 'base'],
      layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#5a697e', 'line-width': W(2, 4), 'line-opacity': 0.75 } }, 'route-dots');
    mv.addLayer({ id: 'rec-lifts', type: 'line', source: 'rec-track', filter: ['==', ['get', 'k'], 'lift'],
      layout: { 'line-join': 'round' }, paint: { 'line-color': '#7b8494', 'line-width': W(2.5, 4.5), 'line-dasharray': [1.6, 1.2] } }, 'route-dots');
    mv.addLayer({ id: 'rec-runs', type: 'line', source: 'rec-track', filter: ['==', ['get', 'k'], 'run'],
      layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': W(3.5, 7) } }, 'route-dots');
    layersOn = true;
  }

  function trackGeo(R) {
    var tr = R.track(), feats = [], line = [], i;
    function ll(p) { return [p[1], p[0]]; }
    for (i = 0; i < tr.length; i++) {
      // a long gap (a pause, a page that slept) is a break in the line
      if (line.length && tr[i][2] - tr[i - 1][2] > 300000) {
        if (line.length > 1) feats.push({ type: 'Feature', properties: { k: 'base' }, geometry: { type: 'LineString', coordinates: line } });
        line = [];
      }
      line.push(ll(tr[i]));
    }
    if (line.length > 1) feats.push({ type: 'Feature', properties: { k: 'base' }, geometry: { type: 'LineString', coordinates: line } });
    R.segments().forEach(function (s) {
      if (s.type === 'idle' || !(s.to > s.from)) return;
      var c = tr.slice(s.from, s.to + 1).map(ll);
      if (c.length < 2) return;
      feats.push({ type: 'Feature', properties: { k: s.type, c: s.type === 'run' ? (COLORS[s.diff] || '#1667e0') : '#7b8494' },
        geometry: { type: 'LineString', coordinates: c } });
    });
    return { type: 'FeatureCollection', features: feats };
  }

  function drawNow(R) {
    drawTimer = null;
    lastDraw = Date.now();
    drawDirty = false;
    try { ensureLayers(); Ski.mapview.setData('rec-track', R ? trackGeo(R) : EMPTY); } catch (e) { if (window.console) console.error('record: track', e); }
  }
  /* At most once every 5 seconds, and not at all while pocket mode shows or the page is hidden. */
  function scheduleDraw() {
    drawDirty = true;
    if (pocketEl || document.visibilityState === 'hidden' || drawTimer) return;
    var wait = DRAW_EVERY - (Date.now() - lastDraw);
    if (wait <= 0) drawNow(rec);
    else drawTimer = setTimeout(function () { if (rec && !pocketEl) drawNow(rec); else drawTimer = null; }, wait);
  }
  function clearTrack() {
    if (drawTimer) { clearTimeout(drawTimer); drawTimer = null; }
    if (layersOn) Ski.mapview.setData('rec-track', EMPTY);
  }

  /* ------------------------------------------------------------ telling the other screens */
  function emitState(force) {
    if (!rec) return;
    var wait = 1000 - (Date.now() - lastEmit);
    if (wait > 0) {
      if (force && !emitTimer) emitTimer = setTimeout(function () { emitTimer = null; emitState(true); }, wait);
      return;
    }
    lastEmit = Date.now();
    var st = rec.state();
    Ski.emit('record:state', { status: st.status, mode: st.mode, name: st.name, diff: st.diff, speed: st.speed, totals: st.totals });
  }

  /* ------------------------------------------------------------ start, pause, carry on, stop */
  function begin(t, sport) {
    rec = SkiRecord.create(recOpts(sport));
    rec.start(t);
    meta = { startedAt: t, sport: sport, resort: null, wins: [[t, null]] };
    nativeFed = false;
    lastSample = 0;
  }

  function afterStart(resend) {
    Ski.keepAwake(true);
    nativeOn(resend);
    Ski.setBadge('record', true);
    drawNow(rec);
    saveNow();
    emitState(true);
    if (Ski.state.tab === 'record') Ski.sheet.rerender();
  }

  function start(atT) {
    if (rec) return;
    if (!data() || !window.SkiRecord) { Ski.toast(T('The map is still loading. Try again in a moment.')); return; }
    if (!TEST && (!Ski.pos || Ski.pos.source !== 'gps')) Ski.startGPS();
    begin(typeof atT === 'number' ? atT : Date.now(), Ski.state.ride === 'board' ? 'board' : 'ski');
    afterStart(false);
  }

  function pause() {
    if (!rec || status() !== 'recording') return;
    var t = Date.now();
    rec.pause(t);
    meta.wins[meta.wins.length - 1][1] = t;
    saveNow();
    emitState(true);
    updateLive(rec.state());
    if (pocketEl) updatePocket();
  }

  function resume() {
    if (!rec || status() !== 'paused') return;
    var t = Date.now();
    rec.resume(t);
    meta.wins.push([t, null]);
    Ski.keepAwake(true);
    saveNow();
    emitState(true);
    updateLive(rec.state());
  }

  function stop() {
    if (!rec || !live()) return;
    var t = Date.now();
    rec.stop(t);
    var w = meta.wins[meta.wins.length - 1];
    if (w[1] === null) w[1] = t;
    finish(t);
  }

  /* Shared by Stop and "End it": file the day, switch everything off, show the summary. */
  function finish(endT) {
    var day;
    try { day = buildDay(endT); } catch (e) {
      if (window.console) console.error('record: could not pack the day', e);
      Ski.toast(T('Something went wrong saving this day. It is kept on this phone.'), 5000);
      return;
    }
    nativeOff();
    Ski.keepAwake(false);
    closePocket();
    closeModal();
    lastEmit = 0;
    emitState(false);
    rec = null; meta = null; recovery = null;
    Ski.setBadge('record', false);
    fileDay(day).then(function (inLog) {
      var L = logbook();
      if (inLog && L && typeof L.showDay === 'function') {
        clearTrack();
        try { L.showDay(day); return; } catch (e) { if (window.console) console.error('record: showDay', e); }
      }
      showSummary(day, inLog);
    });
  }

  /* ------------------------------------------------------------ after a reload or crash */
  function restore(saved) {
    var R = SkiRecord.fromJSON(saved.day.rec, recOpts(saved.day.sport));
    var m = saved.meta;
    if (!m || !m.wins) {
      var j = saved.day.rec;
      m = { startedAt: saved.day.startedAt, sport: saved.day.sport, resort: saved.day.resort || null,
        wins: (j.windows || [[saved.day.startedAt, null]]).map(function (w) { return [w[0], w[1]]; }) };
    }
    return { rec: R, meta: m };
  }

  function carryOn() {
    var saved = recovery;
    recovery = null;
    closeModal();
    if (saved && saved.nativeOnly) {
      begin(saved.since, Ski.state.ride === 'board' ? 'board' : 'ski');
      afterStart(true);
      return;
    }
    try { var r = restore(saved); rec = r.rec; meta = r.meta; } catch (e) {
      if (window.console) console.error('record: restore', e);
      writeJSON(BROKEN, saved);
      drop(KEY);
      Ski.toast(T('That recording could not be opened. A copy is kept on this phone.'), 5000);
      Ski.setBadge('record', false);
      Ski.sheet.rerender();
      return;
    }
    nativeFed = false;
    lastSample = 0;
    if (!TEST && (!Ski.pos || Ski.pos.source !== 'gps')) Ski.startGPS();
    afterStart(true);
    Ski.toast(T('Carrying on with today’s recording.'));
  }

  function endOld() {
    var saved = recovery;
    recovery = null;
    closeModal();
    if (!saved) return;
    if (saved.nativeOnly) {
      // only the iPhone app has the positions: take them all, then end
      begin(saved.since, Ski.state.ride === 'board' ? 'board' : 'ski');
      nativeOn(true);
      Ski.toast(T('Saving your day…'));
      setTimeout(function () { if (rec) { rec.stop(lastT()); meta.wins[0][1] = lastT(); finish(lastT()); } }, 2500);
      return;
    }
    try { var r = restore(saved); rec = r.rec; meta = r.meta; } catch (e) {
      writeJSON(BROKEN, saved);
      drop(KEY);
      Ski.toast(T('That recording could not be opened. A copy is kept on this phone.'), 5000);
      Ski.setBadge('record', false);
      Ski.sheet.rerender();
      return;
    }
    var N = native();
    if (N && N.recording) {
      // the app may hold positions from after the last save: take them first
      nativeOn(true);
      Ski.toast(T('Saving your day…'));
      setTimeout(function () { endRestored(); }, 2500);
    } else endRestored();
  }
  function lastT() {
    var j = rec.toJSON();
    return j.end || (meta && meta.startedAt) || Date.now();
  }
  function endRestored() {
    if (!rec) return;
    var t = lastT();
    rec.stop(t);
    meta.wins.forEach(function (w) { if (w[1] === null) w[1] = t; });
    finish(t);
  }

  /* An old day (more than 12 hours) is ended quietly at its last known time and filed. */
  function endQuietly(saved) {
    try {
      var r = restore(saved);
      var j = r.rec.toJSON(), t = j.end || saved.savedAt;
      r.rec.stop(t);
      rec = r.rec; meta = r.meta;
      meta.wins.forEach(function (w) { if (w[1] === null) w[1] = t; });
      var day = buildDay(t);
      rec = null; meta = null;
      fileDay(day);
    } catch (e) {
      rec = null; meta = null;
      writeJSON(BROKEN, saved);
      drop(KEY);
    }
  }

  function checkSaved() {
    var saved = readJSON(KEY), N = native();
    if (saved && saved.day && saved.day.endedAt) { fileDay(saved.day); saved = null; }   // finished, not yet filed
    if (saved && saved.day && saved.day.rec) {
      if (Date.now() - (saved.savedAt || 0) > MAX_AGE) { endQuietly(saved); saved = null; }
    } else saved = null;
    if (!saved && N && N.recording && N.recordingSince && Date.now() - N.recordingSince < MAX_AGE) {
      saved = { nativeOnly: true, since: N.recordingSince };
    }
    // switching language reloads the page: a day in progress just carries on, no question asked
    var langSwitch = false;
    try { langSwitch = sessionStorage.getItem('easyway.langSwitch') === '1'; if (langSwitch) sessionStorage.removeItem('easyway.langSwitch'); } catch (e) { /* no session storage */ }
    if (!saved) return;
    recovery = saved;
    Ski.setBadge('record', true);
    if (langSwitch) { carryOn(); return; }
    showRecoveryModal();
    if (Ski.state.tab === 'record') Ski.sheet.rerender();
  }

  /* ------------------------------------------------------------ the tab */
  function render(el) {
    var root = document.createElement('div');
    root.className = 'rec';
    root.id = 'rec-root';
    el.innerHTML = '';
    el.appendChild(root);
    root.addEventListener('click', onClick);
    if (!rec) clearTrack();
    if (rec && live()) {
      var st = rec.state();
      root.setAttribute('data-status', st.status);
      root.innerHTML = liveHtml(st);
      fillLive(root, st);
    } else {
      root.setAttribute('data-status', 'idle');
      root.innerHTML = recovery ? recoveryHtml() : idleHtml();
    }
  }

  function idleHtml() {
    var board = Ski.state.ride === 'board', h = '';
    h += '<div class="rec-intro"><h2 class="k-title">' + T('Record your day') + '</h2>' +
      '<p class="k-sub">' + T('Counts your runs, lifts, metres down and top speed, and draws your day on the map.') + '</p></div>';
    h += '<div class="k-record-wrap rec-start"><button type="button" class="k-record" data-rec="start" aria-label="' + T('Start recording') + '"><span class="k-record-dot"></span></button>' +
      '<span class="k-record-label"><b>' + T('Start') + '</b></span></div>';
    h += '<div class="rec-sport"><span class="k-chip">' + icon(board ? 'snowboard' : 'ski', 18) + (board ? T('On a snowboard') : T('On skis')) + '</span>' +
      '<button type="button" class="k-chip is-action" data-rec="sport">' + T('Change') + '</button></div>';
    h += '<p class="k-fine rec-note">' + T('Keep this page open while you ski. Your phone can sleep in pocket mode.') + '</p>';
    if (!native()) h += '<p class="k-fine rec-note">' + T('In a web browser, recording stops if you close this page or lock the phone.') + '</p>';
    if (Ski.state.practice && !TEST) h += practiceNote();
    var L = logbook();
    if (L && typeof L.open === 'function') {
      h += '<div class="k-list rec-more"><button type="button" class="k-item" data-rec="days"><span class="k-item-lead">' + icon('logbook', 22) + '</span>' +
        '<span class="k-item-body"><span class="k-item-title">' + T('Your days') + '</span><span class="k-item-sub">' + T('Every day you recorded') + '</span></span>' +
        '<span class="k-item-go">' + icon('chevron-right', 20) + '</span></button></div>';
    } else if (readJSON(LAST)) {
      var d = readJSON(LAST);
      h += '<div class="k-list rec-more"><button type="button" class="k-item" data-rec="last"><span class="k-item-lead">' + icon('logbook', 22) + '</span>' +
        '<span class="k-item-body"><span class="k-item-title">' + T('Your last day') + '</span><span class="k-item-sub">' + esc(dayLine(d)) + '</span></span>' +
        '<span class="k-item-go">' + icon('chevron-right', 20) + '</span></button></div>';
    }
    return h;
  }

  function practiceNote() {
    return '<div class="verdict bad rec-verdict">' + T('Practice mode is on, so your real position is not used.') + ' ' +
      '<button type="button" class="k-btn is-small is-danger" data-rec="settings">' + T('Turn it off') + '</button></div>';
  }

  function recoveryHtml() {
    var r = recovery;
    var h = '<div class="rec-intro"><h2 class="k-title">' + T('Today’s recording') + '</h2></div><div class="k-card is-tint rec-recover">';
    if (r.nativeOnly) h += '<p class="k-sub">' + T('The app was recording since {time} but this page lost its copy. The app still has your positions.', { time: '<b>' + clock(r.since) + '</b>' }) + '</p>';
    else {
      var t = r.day.totals || {};
      h += '<p class="k-sub">' + T(t.runs === 1 ? 'You started at {start}. Last saved at {saved}: 1 run, {vert} m down.' : 'You started at {start}. Last saved at {saved}: {n} runs, {vert} m down.',
        { start: '<b>' + clock(r.day.startedAt) + '</b>', saved: clock(r.savedAt), n: t.runs || 0, vert: int(t.vertical) }) + '</p>';
    }
    h += '<div class="k-stack"><button type="button" class="k-btn is-primary is-block" data-rec="carry">' + T('Carry on with today’s recording') + '</button>' +
      '<button type="button" class="k-btn is-block" data-rec="endold">' + T('End it') + '</button></div></div>';
    return h;
  }

  function stat(f, label, ic) {
    return '<div class="k-stat"><span class="k-stat-value" data-f="' + f + '"></span><span class="k-stat-label">' + icon(ic, 15) + label + '</span></div>';
  }

  function liveHtml(st) {
    var paused = st.status === 'paused', h = '';
    h += '<div class="k-spread rec-top"><span class="k-live' + (paused ? ' is-paused' : '') + '">' + (paused ? T('Paused') : T('Recording')) + '</span>' +
      '<span class="rec-since" data-f="since"></span></div>';
    h += '<div class="rec-now" data-f="now"></div>';
    h += '<div class="k-stats rec-stats">' + stat('runs', T('Runs'), 'run-down') + stat('vert', T('Down'), 'vertical') + stat('dist', T('Distance'), 'distance') +
      stat('top', T('Top speed'), 'speed') + stat('time', T('Time'), 'clock') + stat('lifts', T('Lifts'), 'chairlift') + '</div>';
    h += '<div class="k-record-row rec-controls">' +
      '<div class="k-record-wrap"><button type="button" class="rec-round" data-rec="' + (paused ? 'resume' : 'pause') + '" aria-label="' + (paused ? T('Carry on') : T('Pause')) + '">' +
        icon(paused ? 'play' : 'pause', 28) + '</button><span class="k-record-label">' + (paused ? T('Carry on') : T('Pause')) + '</span></div>' +
      '<div class="k-record-wrap"><button type="button" class="k-record is-recording' + (paused ? ' rec-calm' : '') + '" data-rec="stop" aria-label="' + T('Stop and end the day') + '"><span class="k-record-dot"></span></button>' +
        '<span class="k-record-label">' + T('Stop') + '</span></div>' +
      '<div class="k-record-wrap"><button type="button" class="rec-round" data-rec="pocket" aria-label="' + T('Pocket mode') + '">' + icon('lock', 26) + '</button>' +
        '<span class="k-record-label">' + T('Pocket') + '</span></div>' +
      '</div>';
    h += '<div class="rec-notes" data-f="notes"></div>';
    return h;
  }

  function nowHtml(st) {
    var title, sub, lead, cls = '', trail = '';
    var speed = Ski.fmt.speed(st.speed), height = st.alt !== null && st.alt !== undefined ? T('height {n} m', { n: int(st.alt) }) : '';
    var waiting = !lastSample && Date.now() - meta.wins[meta.wins.length - 1][0] < 600000;
    if (st.status === 'paused') {
      title = T('Taking a break'); sub = T('Nothing is counted until you carry on'); lead = icon('pause', 22); cls = 'is-paused';
    } else if (Ski.state.practice && !TEST) {
      title = T('Practice mode is on'); sub = T('Your real position is not used'); lead = icon('warning', 22); cls = 'is-warn';
      trail = '<button type="button" class="k-btn is-small is-danger" data-rec="settings">' + T('Turn off') + '</button>';
    } else if (Ski.state.gpsFail === 1 || Ski.state.gpsFail === 9) {
      title = T('Location is off'); sub = T('Nothing is counted'); lead = icon('warning', 22); cls = 'is-warn';
      trail = '<button type="button" class="k-btn is-small is-danger" data-rec="gps">' + T('Fix it') + '</button>';
    } else if (waiting) {
      title = T('Looking for you…'); sub = T('Stand outside for a moment so the phone finds the GPS'); lead = icon('signal', 22); cls = 'is-wait';
    } else if (st.mode === 'lift') {
      title = st.name ? T('On the {lift}', { lift: esc(st.name) }) : T('On the lift'); sub = T('Lift · {speed}', { speed: speed }) + (height ? ' · ' + height : '');
      lead = icon(liftIcon(st.name), 24); cls = 'is-lift';
    } else if (st.mode === 'run') {
      var lw = LEVEL_EN[st.diff];   // the English key is built from fixed words, never from translated text
      if (st.name) title = lw ? T('On {name}, ' + lw + ' run', { name: esc(st.name) }) : T('On {name}', { name: esc(st.name) });
      else title = meta.sport === 'board' ? (lw ? T('Riding, ' + lw + ' run') : T('Riding')) : (lw ? T('Skiing, ' + lw + ' run') : T('Skiing'));
      sub = speed + (height ? ' · ' + height : '');
      lead = icon(meta.sport === 'board' ? 'snowboard' : 'ski', 24); cls = 'is-run ' + levelCls(st.diff);
    } else {
      title = T('Stopped'); sub = T('Not moving') + (height ? ' · ' + height : ''); lead = icon('person', 22); cls = 'is-idle';
    }
    return '<span class="rec-now-lead ' + cls + '">' + lead + '</span><span class="k-grow"><b class="rec-now-title">' + title + '</b>' +
      '<span class="rec-now-sub">' + sub + '</span></span>' + trail;
  }

  /* top right: when the day began, or a warning that GPS is weak right now */
  function sinceHtml(st) {
    var p = Ski.pos;
    if (st.status === 'recording' && p && p.source === 'gps' && p.acc > 40 && Date.now() - p.t < 60000) {
      return '<span class="k-chip is-warn">' + T('Weak GPS, about {n} m off', { n: Math.round(p.acc) }) + '</span>';
    }
    return T('Since {time}', { time: clock(meta.startedAt) });
  }

  function notesHtml() {
    var h = '';
    if (Ski.state.practice && !TEST) h += '<p class="verdict bad rec-verdict">' + T('Practice mode is on, so your real position is not used. Turn it off in Settings.') + '</p>';
    else if (Ski.state.gpsFail === 1 || Ski.state.gpsFail === 9) {
      h += '<p class="verdict bad rec-verdict">' + T('The phone is not sharing your location, so nothing is counted. Tap Fix it for the steps.') + '</p>';
    }
    if (!native()) h += '<p class="k-fine rec-note">' + T('Recording stops if you close this page or lock the phone. Use Pocket to keep it going.') + '</p>';
    return h;
  }

  function fillLive(root, st) {
    var t = st.totals, f = function (k) { return root.querySelector('[data-f="' + k + '"]'); };
    // Compare the source we wrote, not the browser's normalized SVG/entities.
    var set = function (k, html) { var e = f(k); if (e && e.__recHtml !== html) { e.innerHTML = html; e.__recHtml = html; } };
    set('runs', String(t.runs));
    set('vert', int(t.vertical) + '<small>' + T('m') + '</small>');
    set('dist', km(t.distance) + '<small>' + T('km') + '</small>');
    set('top', kmh(t.topSpeed) + '<small>' + T('km/h') + '</small>');
    set('time', durHtml(elapsed()));
    set('lifts', String(t.lifts));
    set('now', nowHtml(st));
    set('since', sinceHtml(st));
    set('notes', notesHtml());
  }

  function updateLive(st) {
    if (Ski.state.tab !== 'record' || Ski.state.view !== 'idle') return;
    var root = document.getElementById('rec-root');
    if (!root) return;
    if (root.getAttribute('data-status') !== st.status) {
      var paused = st.status === 'paused', b = root.querySelector('[data-rec="pause"], [data-rec="resume"]');
      root.setAttribute('data-status', st.status);
      var badge = root.querySelector('.k-live');
      badge.classList.toggle('is-paused', paused);
      badge.textContent = paused ? T('Paused') : T('Recording');
      if (b) {
        b.setAttribute('data-rec', paused ? 'resume' : 'pause');
        b.setAttribute('aria-label', paused ? T('Carry on') : T('Pause'));
        b.innerHTML = icon(paused ? 'play' : 'pause', 28);
        b.nextElementSibling.textContent = paused ? T('Carry on') : T('Pause');
      }
      root.querySelector('[data-rec="stop"]').classList.toggle('rec-calm', paused);
    }
    fillLive(root, st);
  }

  function onClick(ev) {
    var b = ev.target.closest('[data-rec]');
    if (!b) return;
    act(b.getAttribute('data-rec'));
  }

  function act(a) {
    switch (a) {
      case 'start': start(); break;
      case 'pause': pause(); break;
      case 'resume': resume(); break;
      case 'stop': askStop(); break;
      case 'stop-yes': closeModal(); stop(); break;
      case 'stop-no': closeModal(); break;
      case 'pocket': openPocket(); break;
      case 'carry': carryOn(); break;
      case 'endold': endOld(); break;
      case 'later': closeModal(); break;
      case 'sport': case 'settings': Ski.open('settings'); break;
      case 'gps': Ski.startGPS(); break;
      case 'days': var L = logbook(); if (L && L.open) L.open(); break;
      case 'last': var d = readJSON(LAST); if (d) showSummary(d, false, true); break;
    }
  }

  /* ------------------------------------------------------------ pop-ups: stop and recovery */
  function openModal(html) {
    closeModal();
    modalEl = document.createElement('div');
    modalEl.className = 'k-modal rec-modal';
    modalEl.setAttribute('role', 'dialog');
    modalEl.setAttribute('aria-modal', 'true');
    modalEl.innerHTML = '<div class="k-modal-card">' + html + '</div>';
    modalEl.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-rec]');
      if (b) { act(b.getAttribute('data-rec')); return; }
      if (ev.target === modalEl && modalEl.getAttribute('data-soft') === '1') closeModal();
    });
    document.body.appendChild(modalEl);
    return modalEl;
  }
  function closeModal() { if (modalEl) { modalEl.remove(); modalEl = null; } }

  function askStop() {
    var t = rec ? rec.totals() : { runs: 0, vertical: 0 };
    var m = openModal('<div class="k-modal-icon is-danger">' + icon('stop', 26) + '</div>' +
      '<h2 class="k-modal-title">' + T('End your day?') + '</h2>' +
      '<p class="k-modal-text">' + T(t.runs === 1 ? '1 run and {vert} m down so far. Your day will be saved on this phone.' : '{n} runs and {vert} m down so far. Your day will be saved on this phone.',
        { n: t.runs, vert: int(t.vertical) }) + '</p>' +
      '<div class="k-modal-actions is-row"><button type="button" class="k-btn" data-rec="stop-no">' + T('Keep going') + '</button>' +
      '<button type="button" class="k-btn is-danger is-primary" data-rec="stop-yes">' + T('End day') + '</button></div>');
    m.setAttribute('data-soft', '1');
  }

  function showRecoveryModal() {
    var r = recovery, text;
    if (r.nativeOnly) text = T('The app has been recording since {time}. Carry on, or end the day and save it.', { time: clock(r.since) });
    else {
      var t = r.day.totals || {};
      text = T(t.runs === 1 ? 'You started at {start} and it was last saved at {saved}: 1 run, {vert} m down.' : 'You started at {start} and it was last saved at {saved}: {n} runs, {vert} m down.',
        { start: clock(r.day.startedAt), saved: clock(r.savedAt), n: t.runs || 0, vert: int(t.vertical) });
    }
    openModal('<div class="k-modal-icon">' + icon('record', 28) + '</div>' +
      '<h2 class="k-modal-title">' + T('Your recording was cut off') + '</h2>' +
      '<p class="k-modal-text">' + text + '</p>' +
      '<div class="k-modal-actions"><button type="button" class="k-btn is-primary is-large" data-rec="carry">' + T('Carry on with today’s recording') + '</button>' +
      '<button type="button" class="k-btn" data-rec="endold">' + T('End it') + '</button>' +
      '<button type="button" class="k-btn is-quiet" data-rec="later">' + T('Decide later') + '</button></div>');
  }

  /* ------------------------------------------------------------ pocket mode */
  function openPocket() {
    if (pocketEl || !rec) return;
    pocketEl = document.createElement('div');
    pocketEl.className = 'k-pocket rec-pocket';
    pocketEl.setAttribute('role', 'dialog');
    pocketEl.setAttribute('aria-label', T('Pocket mode. Press and hold the lock for one second to unlock.'));
    pocketEl.innerHTML =
      '<div class="k-pocket-top"><div class="k-pocket-clock" data-p="clock"></div><div class="k-pocket-state" data-p="state"></div></div>' +
      '<div class="k-pocket-stats">' +
        '<div class="k-pocket-stat"><b data-p="runs"></b><span>' + T('Runs') + '</span></div>' +
        '<div class="k-pocket-stat"><b data-p="vert"></b><span>' + T('Down') + '</span></div>' +
        '<div class="k-pocket-stat"><b data-p="time"></b><span>' + T('Time') + '</span></div>' +
      '</div>' +
      '<div class="k-pocket-bottom"><button type="button" class="k-pocket-hold" aria-label="' + T('Hold to unlock') + '">' + icon('lock', 32) + '</button>' +
        '<div class="k-pocket-hint">' + T('Hold to unlock') + '</div></div>';
    document.body.appendChild(pocketEl);
    document.body.classList.add('rec-in-pocket');
    // every touch in a pocket does nothing, except a steady hold on the lock
    var block = function (e) { if (e.cancelable) e.preventDefault(); e.stopPropagation(); };
    ['touchstart', 'touchmove', 'touchend', 'click', 'dblclick', 'contextmenu', 'gesturestart', 'wheel'].forEach(function (n) {
      pocketEl.addEventListener(n, block, { passive: false });
    });
    holdTo(pocketEl.querySelector('.k-pocket-hold'), 1000, closePocket);
    updatePocket();
  }

  function holdTo(btn, ms, done) {
    var t0 = 0, raf = 0, id = null;
    function set(v) { pocketEl && pocketEl.style.setProperty('--k-hold', String(v)); }
    function reset() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0; t0 = 0; id = null;
      btn.classList.remove('is-holding');
      set(0);
    }
    function frame() {
      var v = Math.min(1, (performance.now() - t0) / ms);
      set(v);
      if (v >= 1) { reset(); done(); return; }
      raf = requestAnimationFrame(frame);
    }
    btn.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      if (id !== null) return;
      id = e.pointerId;
      try { btn.setPointerCapture(id); } catch (x) { /* fine without */ }
      t0 = performance.now();
      btn.classList.add('is-holding');
      raf = requestAnimationFrame(frame);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (n) {
      btn.addEventListener(n, function (e) { if (id === null || e.pointerId === id) reset(); });
    });
  }

  function closePocket() {
    if (!pocketEl) return;
    pocketEl.remove();
    pocketEl = null;
    document.body.classList.remove('rec-in-pocket');
    if (rec && drawDirty) drawNow(rec);
    if (rec) { var st = rec.state(); updateLive(st); }
  }

  function updatePocket(st) {
    if (!pocketEl || !rec) return;
    st = st || rec.state();
    var t = st.totals, q = function (k) { return pocketEl.querySelector('[data-p="' + k + '"]'); };
    var set = function (k, html) { var e = q(k); if (e && e.__recHtml !== html) { e.innerHTML = html; e.__recHtml = html; } };
    set('clock', clock(Date.now()));
    var s = q('state');
    s.classList.toggle('is-paused', st.status === 'paused');
    set('state', st.status === 'paused' ? T('Paused') : T('Recording'));
    set('runs', String(t.runs));
    set('vert', int(t.vertical) + '<small>' + T('m') + '</small>');
    var m = Math.floor(elapsed() / 60000);
    set('time', m < 60 ? m + '<small>' + T('min') + '</small>' : Math.floor(m / 60) + ':' + pad(m % 60) + '<small>' + T('h') + '</small>');
  }

  /* ------------------------------------------------------------ the day summary (when there is no logbook) */
  function dayLine(d) {
    var a = new Date(d.startedAt), date;
    if (isZh()) date = (a.getMonth() + 1) + '月' + a.getDate() + '日 周' + '日一二三四五六'.charAt(a.getDay());
    else {
      var days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      date = days[a.getDay()] + ' ' + a.getDate() + ' ' + months[a.getMonth()];
    }
    return d.endedAt ? T('{date}, {start} to {end}', { date: date, start: clock(d.startedAt), end: clock(d.endedAt) }) : T('{date}, {start}', { date: date, start: clock(d.startedAt) });
  }

  function showSummary(day, inLog, fromLast) {
    var t = day.totals || {}, runs = (day.segments || []).filter(function (s) { return s.type === 'run'; });
    var time = day.endedAt ? (t.duration || day.endedAt - day.startedAt) : t.duration || 0;
    var cell = function (v, label, ic) { return '<div class="k-stat"><span class="k-stat-value">' + v + '</span><span class="k-stat-label">' + icon(ic, 15) + label + '</span></div>'; };
    var h = '<p class="k-sub rec-sum-when">' + esc(dayLine(day)) + ' · ' + (day.sport === 'board' ? T('on snowboard') : T('on skis')) + (day.resort ? ' · ' + esc(day.resort) : '') + '</p>';
    h += '<div class="k-stats rec-stats">' +
      cell(String(t.runs || 0), T('Runs'), 'run-down') + cell(int(t.vertical) + '<small>' + T('m') + '</small>', T('Down'), 'vertical') +
      cell(km(t.distance) + '<small>' + T('km') + '</small>', T('Distance'), 'distance') + cell(kmh(t.topSpeed) + '<small>' + T('km/h') + '</small>', T('Top speed'), 'speed') +
      cell(durHtml(time), T('Time'), 'clock') + cell(String(t.lifts || 0), T('Lifts'), 'chairlift') + '</div>';
    h += '<h3 class="k-h">' + T('Runs') + '</h3>';
    if (!runs.length) h += '<p class="k-fine rec-sum-none">' + T('No runs were counted. A run needs some time moving downhill with GPS on.') + '</p>';
    else {
      h += '<div class="k-list">' + runs.map(function (s, i) {
        var lv = levelName(s.diff), mins = Math.max(1, Math.round((s.end - s.start) / 60000));
        return '<div class="k-item"><span class="k-item-lead is-bare"><i class="k-mark is-large ' + (levelCls(s.diff) || '') + '"></i></span>' +
          '<span class="k-item-body"><span class="k-item-title">' + esc(s.name || T('Run {n}', { n: i + 1 })) + '</span>' +
          '<span class="k-item-sub">' + (lv ? lv + ' · ' : '') + Ski.fmt.km(s.distance) + ' · ' + T('{n} min', { n: mins }) + '</span></span>' +
          '<span class="k-item-trail">' + T('{n} m', { n: int(s.vertical) }) + '<small>' + T('down') + '</small></span></div>';
      }).join('') + '</div>';
    }
    h += '<p class="k-fine">' + (inLog ? T('Saved in your logbook.') : T('Saved on this phone.')) + '</p>';
    Ski.sheet.show('<div class="rec rec-sum">' + h + '</div>', { id: 'rec-day', title: fromLast ? T('Your last day') : T('Your day'), closeLabel: T('Done') });
    // the day's track, so the summary has a picture
    try {
      if (day.rec && window.SkiRecord) {
        var R = SkiRecord.fromJSON(day.rec, recOpts(day.sport));
        drawNow(R);
        var c = R.track().map(function (p) { return [p[1], p[0]]; });
        if (c.length > 1) Ski.mapview.fit(c);
      }
    } catch (e) { if (window.console) console.error('record: summary track', e); }
  }

  /* ------------------------------------------------------------ page life */
  Ski.on('tick', function () {
    if (!rec || !live()) return;
    var st = rec.state();
    emitState(false);
    if (pocketEl) updatePocket(st); else updateLive(st);
  });

  /* closing a panel or switching tabs: the summary's track goes once the day is over */
  Ski.on('tab', function () { if (!rec) clearTrack(); });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') { saveNow(); return; }
    if (!rec) return;
    if (drawDirty && !pocketEl) drawNow(rec);
    var st = rec.state();
    if (pocketEl) updatePocket(st); else updateLive(st);
  });
  window.addEventListener('pagehide', saveNow);
  setInterval(function () { if (rec && live()) saveNow(); }, SAVE_EVERY);

  function addStyles() {
    if (document.querySelector('link[href*="css/record.css"]')) return;
    var l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'css/record.css?v=1';
    document.head.appendChild(l);
  }
  addStyles();

  Ski.feature({
    id: 'record',
    tab: { id: 'record', label: T('Record'), icon: 'record', order: 30, render: render },
    init: function () {
      ready = true;
      try { checkSaved(); } catch (e) { if (window.console) console.error('record: check saved day', e); }
    }
  });

  /* for tests only (?rectest=1): start at a chosen time, save now, open pocket mode */
  if (TEST) {
    window.__recui = {
      start: function (t) { start(t); },
      save: saveNow,
      pocket: openPocket,
      stop: function () { stop(); },
      rec: function () { return rec; },
      ready: function () { return ready; }
    };
  }
})();
