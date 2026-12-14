/* Niseko Easy Way: the screen. Draws the map, follows your location, and shows the way. */
(function () {
  'use strict';
  var R = window.SkiRoute;
  var DIFF = ['Green', 'Red', 'Black', 'Expert'];
  var COLOR = ['#17884a', '#d1272c', '#15130f', '#15130f'];
  var LIFT_COLOR = '#27355f';
  var LEVEL_NAME = { 0: 'Green only', 1: 'Green + red', 3: 'All runs' };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var store = {
    get: function (k, def) {
      try { var v = localStorage.getItem('ski.' + k); return v === null ? def : JSON.parse(v); } catch (e) { return def; }
    },
    set: function (k, v) { try { localStorage.setItem('ski.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  };
  function today() { var d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function loadClosed() {
    var c = store.get('closed', null);
    if (!c || c.day !== today()) c = { day: today(), lifts: {}, runs: {} };
    return c;
  }

  var S = {
    data: null, net: null,
    level: store.get('level', 0), ride: store.get('ride', 'ski'),
    practice: store.get('practice', false), started: store.get('started', false),
    home: store.get('home', null), closed: loadClosed(),
    pos: null, heading: null, follow: false, route: null, offCount: 0,
    liftTrack: null, keepOn: false, wakeLock: null, view: 'idle', small: false, compassOn: false,
    live: { ok: false, at: 0, lifts: {}, runs: {} }, useLive: store.get('useLive', true), blockedLifts: null
  };
  window.__ski = S;

  function opts() { return { level: S.level, board: S.ride === 'board', closedLifts: S.blockedLifts || S.closed.lifts, closedRuns: S.closed.runs }; }
  function metres(m) { return m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.max(10, Math.round(m / 10) * 10) + ' m'; }

  /* ------------------------------------------------------------------ live lift status
     Read from the public feed behind Niseko United's own lift-status page. It only ever says more
     is closed, never less: without it the app plans as if every lift runs. */
  var LIVE_URL = 'https://web-api.yukiyama.biz/web-api/latest-facility/backward?lang=en&facilityType=';
  var AREA = { 'Grand Hirafu': 390, 'Hanazono': 379, 'Niseko Village': 394, 'Annupuri': 393 };
  var ALIAS = { yoteisunset: 'youteisunset', daininokabe: 'nikabe', snowkel: 'snorkel' };
  function norm(name) {
    var n = String(name || '');
    if (n.normalize) n = n.normalize('NFKC');
    n = n.toLowerCase().replace(/[^a-z0-9]/g, '');
    return ALIAS[n] || n;
  }
  function jstMinutes() { var d = new Date(); return ((d.getUTCHours() + 9) % 24) * 60 + d.getUTCMinutes(); }
  function hm(t) { var m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m ? (+m[1]) * 60 + (+m[2]) : null; }
  function inHours(row) {
    var a = hm(row.start_time), b = hm(row.end_time), now = jstMinutes();
    return a !== null && b !== null && now >= a && now < b;
  }
  function liveOn() {
    if (S.live.ok && Date.now() - S.live.at > 30 * 60000) S.live.ok = false;   // too old to trust
    return S.useLive && S.live.ok;
  }
  function liftState(l) {
    if (S.closed.lifts[l.id]) return { code: 'closed', text: 'You marked it closed' };
    var row = liveOn() && l.live ? S.live.lifts[l.live[0] + ':' + l.live[1]] : null;
    if (!row) return { code: 'unknown', text: '' };
    var c = row.comment || '', note = c.length > 3 && norm(c) !== norm(row.name) && norm(c) !== norm(l.name) ? c : '';
    if (row.status === 'OPEN') return { code: 'open', text: 'Open' + (row.end_time ? ' until ' + row.end_time : ''), note: note };
    if (row.status === 'SUSPENDED') return { code: 'off', text: 'Not running', note: note };
    if (inHours(row)) return { code: 'closed', text: 'Closed right now', note: note };
    return { code: 'night', text: 'Closed for the day' + (row.start_time ? ', opens ' + row.start_time : ''), note: note };
  }
  /* Works out which lifts the way-finder must avoid, and today's notes on runs. */
  function recheck() {
    var blocked = {};
    S.data.lifts.forEach(function (l) {
      l._state = liftState(l);
      if (l._state.code === 'closed' || l._state.code === 'off') blocked[l.id] = 1;
    });
    S.blockedLifts = blocked;
    var on = liveOn();
    function one(item) {
      if (item.baseDiff == null) item.baseDiff = item.diff;
      var row = on && AREA[item.resort] && item.name ? S.live.runs[AREA[item.resort] + ':' + norm(item.name)] : null;
      item.live = row || null;
      item.liveHard = !!(row && /advanced/i.test(row.comment || ''));       // e.g. "For advanced users only"
      item.liveClosed = !!(row && row.status !== 'OPEN' && inHours(row));
      item.diff = item.liveHard ? Math.max(item.baseDiff, 2) : item.baseDiff;
    }
    S.data.runs.forEach(one);
    S.data.areas.forEach(one);
    checkLiftTops();
  }
  function liveSignature() {
    return Object.keys(S.blockedLifts || {}).sort().join(',') + '|' +
      S.data.runs.map(function (r) { return r.liveHard ? 1 : 0; }).join('');
  }
  function getJSON(url) {
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 12000);
    return fetch(url, { cache: 'no-store', signal: ctl ? ctl.signal : undefined }).then(function (r) {
      clearTimeout(timer);
      if (!r.ok) throw new Error('status ' + r.status);
      return r.json();
    });
  }
  function fetchLive() {
    if (!S.useLive || !S.data || document.visibilityState === 'hidden') return;
    var jobs = [];
    [390, 379, 394, 393].forEach(function (a) {
      jobs.push(getJSON(LIVE_URL + 'lift&skiareaId=' + a).then(function (j) { return { area: a, type: 'lift', rows: j.results || [] }; }));
      // run status is only kept up to date for Grand Hirafu and Hanazono
      if (a === 390 || a === 379) jobs.push(getJSON(LIVE_URL + 'course&skiareaId=' + a).then(function (j) { return { area: a, type: 'course', rows: j.results || [] }; }));
    });
    Promise.all(jobs.map(function (p) { return p.catch(function () { return null; }); })).then(function (list) {
      var lifts = {}, runs = {}, got = 0;
      list.forEach(function (x) {
        if (!x) return;
        if (x.type === 'lift') got++;
        x.rows.forEach(function (r) {
          if (x.type === 'lift') lifts[x.area + ':' + r.id] = r;
          else if (r.name) runs[x.area + ':' + norm(r.name)] = r;
        });
      });
      var before = liveSignature();
      if (got) S.live = { ok: true, at: Date.now(), lifts: Object.assign({}, S.live.lifts, lifts), runs: Object.assign({}, S.live.runs, runs) };
      recheck();
      restyle();
      if (liveSignature() !== before) {
        buildRunLabels();
        updateStatus();
        if (S.route && goTo(S.route.goal, true)) toast('Lift status changed: your way was worked out again.');
      }
    });
  }
  function liveLine() {
    if (!S.useLive) return 'Live lift status is switched off in settings.';
    if (!liveOn()) return 'Live lift status is not available right now, so every lift is treated as running. Check the lift boards.';
    var d = new Date(S.live.at), mm = d.getMinutes();
    return 'Lift status: Niseko United feed, checked ' + d.getHours() + ':' + (mm < 10 ? '0' : '') + mm + '.';
  }
  setInterval(fetchLive, 4 * 60000);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && Date.now() - S.live.at > 2 * 60000) fetchLive();
  });

  /* ------------------------------------------------------------------ map */
  var map = L.map('map', {
    zoomControl: false, preferCanvas: true, minZoom: 12, maxZoom: 18, zoomSnap: 0.25,
    attributionControl: false, bounceAtZoomLimits: false
  });
  L.control.attribution({ position: 'bottomleft', prefix: false })
    .addAttribution('&copy; OpenStreetMap contributors &middot; GSI Japan &middot; unofficial').addTo(map);
  function pane(name, z) { var p = map.createPane(name); p.style.zIndex = z; p.style.pointerEvents = 'none'; return name; }
  pane('hill', 150); pane('areas', 250); pane('roads', 260); pane('under', 350);
  pane('runs', 400); pane('lifts', 420); pane('over', 440);
  var rnd = {};
  ['areas', 'roads', 'under', 'runs', 'lifts', 'over'].forEach(function (p) { rnd[p] = L.canvas({ pane: p, padding: 0.4 }); });
  map.setView([42.862, 140.698], 14);

  var runLayers = [], liftLayers = [], areaLayers = [];
  var labelRuns = L.layerGroup(), labelLifts = L.layerGroup(), labelResorts = L.layerGroup(), poiLayer = L.layerGroup();
  var roadLayer = L.layerGroup(), routeLayer = L.layerGroup().addTo(map), pinLayer = L.layerGroup().addTo(map);

  function alongLine(pts, frac) {
    var total = 0, i, seg = [];
    for (i = 0; i + 1 < pts.length; i++) { seg.push(R.dist(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1])); total += seg[i]; }
    var want = total * frac, run = 0;
    for (i = 0; i < seg.length; i++) {
      if (run + seg[i] >= want || i === seg.length - 1) {
        var t = seg[i] ? (want - run) / seg[i] : 0;
        var a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 2)];
        return {
          lat: pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, lon: pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t,
          bearing: R.bearing(a[0], a[1], b[0], b[1]), total: total
        };
      }
      run += seg[i];
    }
    return { lat: pts[0][0], lon: pts[0][1], bearing: 0, total: total };
  }

  function label(lat, lon, text, cls, bearing) {
    var html;
    if (bearing === null) {
      html = '<span style="transform:translate(-50%,-50%)">' + esc(text) + '</span>';
    } else {
      var a = bearing - 90, flip = false;
      if (a > 90) { a -= 180; flip = true; } else if (a < -90) { a += 180; flip = true; }
      html = '<span style="transform:rotate(' + a.toFixed(0) + 'deg) translate(-50%,-50%)">' +
        (flip ? '‹ ' + esc(text) : esc(text) + ' ›') + '</span>';
    }
    return L.marker([lat, lon], { icon: L.divIcon({ className: 'lbl ' + cls, html: html, iconSize: [0, 0] }), interactive: false, keyboard: false });
  }

  function drawBase(hill) {
    var d = S.data;
    if (hill) {
      L.imageOverlay('hillshade.png', [[hill.south, hill.west], [hill.north, hill.east]],
        { pane: 'hill', className: 'hill', opacity: 0.9, interactive: false }).addTo(map);
    }
    d.roads.forEach(function (r) {
      L.polyline(r.pts, { renderer: rnd.roads, color: '#b3ab9a', weight: r.major ? 2.4 : 1.2, opacity: 0.9, interactive: false }).addTo(roadLayer);
    });
    d.areas.forEach(function (a) {
      areaLayers.push(L.polygon(a.ring, { renderer: rnd.areas, stroke: false, fillColor: COLOR[a.diff], fillOpacity: a.diff === 0 ? 0.16 : 0.1, interactive: false }).addTo(map));
    });
    d.runs.forEach(function (r) {
      var casing = L.polyline(r.pts, { renderer: rnd.runs, color: '#fffdf8', weight: 6, opacity: 0.95, interactive: false, lineCap: 'round', lineJoin: 'round' }).addTo(map);
      runLayers.push({ casing: casing, line: null });
    });
    d.runs.forEach(function (r, i) {
      runLayers[i].line = L.polyline(r.pts, { renderer: rnd.runs, color: COLOR[r.diff], weight: 4, interactive: false, lineCap: 'round', lineJoin: 'round' }).addTo(map);
    });
    d.lifts.forEach(function (l) {
      var big = l.type === 'gondola' || l.type === 'mixed_lift';
      var line = L.polyline(l.pts, { renderer: rnd.lifts, color: LIFT_COLOR, weight: big ? 3.5 : 2.4, interactive: false }).addTo(map);
      var b = l.pts[0], t = l.pts[l.pts.length - 1];
      var mb = L.circleMarker(b, { renderer: rnd.lifts, radius: 5, color: LIFT_COLOR, weight: 2, fillColor: LIFT_COLOR, fillOpacity: 1, interactive: false }).addTo(map);
      var mt = L.circleMarker(t, { renderer: rnd.lifts, radius: 4, color: LIFT_COLOR, weight: 2, fillColor: '#fffdf8', fillOpacity: 1, interactive: false }).addTo(map);
      liftLayers.push({ line: line, b: mb, t: mt });
      if (l.len > 120) {
        var m = alongLine(l.pts, 0.5);
        label(m.lat, m.lon, l.name, 'lift', m.bearing).addTo(labelLifts);
      }
    });
    var resorts = {};
    d.lifts.forEach(function (l) {
      var r = resorts[l.resort] = resorts[l.resort] || { lat: 0, lon: 0, n: 0 };
      l.pts.forEach(function (p) { r.lat += p[0]; r.lon += p[1]; r.n++; });
    });
    Object.keys(resorts).forEach(function (name) {
      var r = resorts[name];
      label(r.lat / r.n, r.lon / r.n, name === 'Moiwa' ? 'Moiwa (other ticket)' : name, 'resort', null).addTo(labelResorts);
    });
    d.places.forEach(function (p) {
      var text = p.kind === 'toilets' ? 'WC' : p.kind === 'food' ? p.name : p.name;
      if (p.kind !== 'toilets' && p.kind !== 'food') return;
      L.marker([p.lat, p.lon], { icon: L.divIcon({ className: 'poi', html: '<span>' + esc(text) + '</span>', iconSize: [0, 0] }), interactive: false, keyboard: false }).addTo(poiLayer);
    });
    buildRunLabels();
    restyle();
    var hb = [];
    d.lifts.forEach(function (l) { if (l.resort === 'Grand Hirafu') hb = hb.concat(l.pts); });
    map.fitBounds(L.latLngBounds(hb), { paddingTopLeft: [20, 90], paddingBottomRight: [20, 110] });
    var box = d.meta.box;
    map.setMaxBounds([[box[0] - 0.03, box[1] - 0.05], [box[2] + 0.03, box[3] + 0.05]]);
  }

  function buildRunLabels() {
    labelRuns.clearLayers();
    var d = S.data, placed = [];
    var order = d.runs.map(function (r, i) { return i; }).sort(function (a, b) { return d.runs[b].len - d.runs[a].len; });
    order.forEach(function (i) {
      var r = d.runs[i];
      if (!r.name || r.len < 170) return;
      var m = alongLine(r.pts, 0.5);
      for (var k = 0; k < placed.length; k++) {
        if (placed[k].name === r.name && R.dist(placed[k].lat, placed[k].lon, m.lat, m.lon) < 380) return;
      }
      placed.push({ name: r.name, lat: m.lat, lon: m.lon });
      label(m.lat, m.lon, r.name, 'd' + r.diff + (r.diff > S.level ? ' dim' : ''), m.bearing).addTo(labelRuns);
    });
  }

  function restyle() {
    var z = map.getZoom();
    var w = z >= 17 ? 7.5 : z >= 16 ? 6 : z >= 15 ? 4.6 : z >= 14 ? 3.4 : z >= 13 ? 2.4 : 1.8;
    S.data.runs.forEach(function (r, i) {
      var ok = r.diff <= S.level, closed = !!S.closed.runs[r.id];
      runLayers[i].line.setStyle({
        color: COLOR[r.diff], weight: ok ? w : Math.max(1.4, w * 0.6), opacity: closed ? 0.35 : ok ? 1 : 0.72,
        dashArray: closed ? '2 9' : r.diff === 3 ? '9 7' : null
      });
      runLayers[i].casing.setStyle({ weight: ok && !closed ? w + 3 : 0, opacity: ok && !closed ? 0.95 : 0 });
    });
    S.data.lifts.forEach(function (l, i) {
      var closed = !!(S.blockedLifts && S.blockedLifts[l.id]), trap = S.liftSafe && S.liftSafe[i] && !S.liftSafe[i].ok;
      liftLayers[i].line.setStyle({ opacity: closed ? 0.35 : 1, dashArray: closed ? '3 8' : null });
      liftLayers[i].t.setStyle({ color: trap ? '#d1272c' : LIFT_COLOR, fillColor: trap ? '#d1272c' : '#fffdf8', radius: trap ? 5.5 : 4 });
    });
    S.data.areas.forEach(function (a, i) { areaLayers[i].setStyle({ fillColor: COLOR[a.diff], fillOpacity: a.diff === 0 ? 0.16 : 0.1 }); });
    function show(layer, on) { if (on && !map.hasLayer(layer)) map.addLayer(layer); if (!on && map.hasLayer(layer)) map.removeLayer(layer); }
    show(labelRuns, z >= 14.75);
    show(labelLifts, z >= 14);
    show(labelResorts, z < 14);
    show(poiLayer, z >= 15.5);
    show(roadLayer, z >= 13.5);
  }
  map.on('zoomend', function () { if (S.data) restyle(); });
  map.on('dragstart', function () { setFollow(false); });

  /* ------------------------------------------------------------------ you */
  var me = L.marker([0, 0], { icon: L.divIcon({ className: 'me', html: '<div class="cone"></div><div class="dot"></div>', iconSize: [0, 0] }), interactive: false, keyboard: false, zIndexOffset: 2000 });
  var accRing = L.circle([0, 0], { renderer: rnd.over, radius: 10, color: '#1f6fe0', weight: 1, opacity: 0.5, fillColor: '#1f6fe0', fillOpacity: 0.08, interactive: false });

  function setFollow(on) {
    S.follow = on;
    $('btn-locate').classList.toggle('on', on);
  }

  function setPos(p) {
    S.pos = p;
    me.setLatLng([p.lat, p.lon]);
    accRing.setLatLng([p.lat, p.lon]).setRadius(Math.max(5, Math.min(p.acc || 10, 300)));
    if (!map.hasLayer(me)) { me.addTo(map); accRing.addTo(map); }
    var el = me.getElement();
    if (el) { el.classList.toggle('pretend', p.source === 'pretend'); el.classList.remove('stale'); }
    if (S.follow) map.panTo([p.lat, p.lon], { animate: true, duration: 0.4 });
    drawHeading();
    updateStatus();
    updateRouteProgress();
  }

  function drawHeading() {
    var el = me.getElement();
    if (!el) return;
    var h = S.heading;
    if (h === null && S.pos && S.pos.moveHeading != null) h = S.pos.moveHeading;
    el.classList.toggle('has-heading', h !== null && h !== undefined);
    if (h !== null && h !== undefined) el.querySelector('.cone').style.transform = 'rotate(' + h.toFixed(0) + 'deg)';
  }

  function onFix(g) {
    if (S.practice && S.pos && S.pos.source === 'pretend') return;
    var c = g.coords;
    setPos({
      lat: c.latitude, lon: c.longitude, acc: c.accuracy, source: 'gps', t: Date.now(),
      speed: c.speed, moveHeading: (c.speed > 1.5 && c.heading != null && !isNaN(c.heading)) ? c.heading : null
    });
  }
  function onFixError(e) {
    if (e.code === 1) {
      toast('Location is switched off for this page. On iPhone: Settings, Privacy, Location Services, Safari Websites, "While Using". Then reload.', 9000);
      $('status').innerHTML = 'Location is off<small>Tap for how to turn it on</small>';
    } else if (!S.pos) {
      $('status').innerHTML = 'Still looking for you…<small>Works best outside, away from buildings</small>';
    }
  }
  function startGPS() {
    if (!('geolocation' in navigator)) { toast('This browser cannot read your location.'); return; }
    if (S.watch != null) return;
    S.watch = navigator.geolocation.watchPosition(onFix, onFixError, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
    updateStatus();
  }

  var lastOri = 0;
  function onOrientation(e) {
    var h = null;
    if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading)) h = e.webkitCompassHeading;
    else if (e.absolute === true && typeof e.alpha === 'number') h = 360 - e.alpha;
    if (h === null) return;
    var turn = (window.screen && screen.orientation && screen.orientation.angle) || window.orientation || 0;
    h = (h + turn + 360) % 360;
    if (S.heading === null) S.heading = h;
    else { var diff = ((h - S.heading + 540) % 360) - 180; S.heading = (S.heading + diff * 0.25 + 360) % 360; }
    var now = Date.now();
    if (now - lastOri > 90) { lastOri = now; drawHeading(); }
  }
  /* Must run straight from a tap: iPhones only hand out the compass after a touch. */
  function startCompass() {
    if (S.compassOn) return;
    var D = window.DeviceOrientationEvent;
    if (!D) return;
    function listen() {
      S.compassOn = true;
      window.addEventListener('deviceorientationabsolute', onOrientation, true);
      window.addEventListener('deviceorientation', onOrientation, true);
    }
    if (typeof D.requestPermission === 'function') {
      D.requestPermission().then(function (r) { if (r === 'granted') listen(); }).catch(function () { /* asked outside a tap */ });
    } else listen();
  }

  function setKeepOn(on) {
    S.keepOn = on;
    if (on && navigator.wakeLock) {
      navigator.wakeLock.request('screen').then(function (l) { S.wakeLock = l; }).catch(function () { toast('This phone would not keep the screen on.'); S.keepOn = false; });
    } else if (S.wakeLock) { S.wakeLock.release(); S.wakeLock = null; }
    if (on && !navigator.wakeLock) { toast('Keeping the screen on is not supported here.'); S.keepOn = false; }
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && S.keepOn) setKeepOn(true);
  });

  /* ------------------------------------------------------------------ status bar */
  function detectLift(loc) {
    var p = S.pos;
    if (p.source !== 'gps' || !loc.lift || loc.liftDist > 30) { S.liftTrack = null; return null; }
    var tr = S.liftTrack;
    if (!tr || tr.id !== loc.lift.id) { S.liftTrack = { id: loc.lift.id, at: loc.liftAt, t: p.t, on: false }; return null; }
    var moved = (loc.liftAt - tr.at) * loc.lift.len;
    if (moved > 25) { tr.on = 'up'; tr.at = loc.liftAt; tr.t = p.t; }
    else if (moved < -25) { tr.on = loc.lift.down && (!loc.run || loc.runDist > 20) ? 'down' : false; tr.at = loc.liftAt; tr.t = p.t; }
    else if (p.t - tr.t > 45000) { tr.on = false; tr.at = loc.liftAt; tr.t = p.t; }
    return tr.on ? loc.lift : null;
  }

  function updateStatus() {
    var el = $('status'), p = S.pos;
    if (!S.net) return;
    if (!p) {
      el.className = 'pill';
      el.innerHTML = S.watch != null ? 'Finding you…<small>Works best outside, away from buildings</small>'
        : (S.practice ? 'Practice mode<small>Tap the map to stand there</small>' : 'Map only<small>Tap the round target button to show where you are</small>');
      return;
    }
    var loc = R.locate(S.net, p.lat, p.lon), lift = detectLift(loc), cls = 'pill', main, sub = '';
    S.loc = loc;
    var weak = p.source === 'gps' && p.acc > 45 ? ' · GPS weak (±' + Math.round(p.acc) + ' m)' : '';
    var tag = p.source === 'pretend' ? 'Practice · ' : '';
    if (lift) {
      var warnTop = S.liftTrack.on === 'up' ? topWarning(S.data.lifts.indexOf(lift)) : '';
      cls += warnTop ? ' d1 alarm' : ' lift'; main = 'On ' + esc(lift.name);
      sub = (S.liftTrack.on === 'down' ? 'Riding down' : warnTop ? warnTop.toUpperCase() : 'Riding up to ' + lift.topEle + ' m') + weak;
    } else if (loc.run) {
      var r = loc.run, above = r.diff > S.level;
      cls += ' d' + r.diff + (above ? ' alarm' : '');
      main = esc(r.name || 'Unnamed trail');
      sub = tag + DIFF[r.diff] + ' run' + (above ? ' · ABOVE YOUR LEVEL' : '') + weak;
    } else if (loc.nearRun && loc.runDist < 400) {
      main = 'Not on a marked run';
      sub = tag + 'Nearest: ' + esc(loc.nearRun.name || 'a trail') + ' (' + DIFF[loc.nearRun.diff].toLowerCase() + '), ' + metres(loc.runDist) + weak;
    } else {
      main = 'Away from the runs';
      sub = tag + (loc.nearRun && loc.runDist < 20000 ? 'Nearest run is ' + metres(loc.runDist) + ' away' : 'Outside the Niseko map') + weak;
    }
    el.className = cls;
    el.innerHTML = main + '<small>' + sub + '</small>';
  }

  /* ------------------------------------------------------------------ way-finding */
  var nodeDiff = null;
  function buildNodeDiff() {
    var d = S.data, n = d.graph.nodes.length;
    nodeDiff = new Int8Array(n).fill(9);
    d.graph.edges.forEach(function (e) {
      if (e[2] === R.T_RUN) {
        var df = d.runs[e[3]].diff;
        if (df < nodeDiff[e[0]]) nodeDiff[e[0]] = df;
        if (df < nodeDiff[e[1]]) nodeDiff[e[1]] = df;
      } else if (e[2] === R.T_UP) { nodeDiff[e[0]] = 0; nodeDiff[e[1]] = Math.min(nodeDiff[e[1]], 0); }
    });
  }
  /* The network point that stands for a spot on the map; it prefers points on runs within your level. */
  function snap(lat, lon, maxDist) {
    var N = S.data.graph.nodes, best = null, bestScore = Infinity;
    for (var i = 0; i < N.length; i++) {
      if (Math.abs(N[i][0] - lat) > 0.008 || Math.abs(N[i][1] - lon) > 0.011) continue;
      var dd = R.dist(lat, lon, N[i][0], N[i][1]);
      if (dd > maxDist) continue;
      var score = dd + (nodeDiff[i] > S.level ? 30 : 0);
      if (score < bestScore) { bestScore = score; best = { node: i, d: dd }; }
    }
    return best;
  }
  function startPoint() {
    if (!S.pos) return null;
    return snap(S.pos.lat, S.pos.lon, 700);
  }

  /* For every lift: once you are at the top, is there a way back down to a base within your level?
     A lift you can reach on green is a trap if the only ways down from its top are red or black. */
  function checkLiftTops() {
    var d = S.data, o = opts(), bases = [];
    d.lifts.forEach(function (l) { if (l.resort !== 'Moiwa' && l.bottomEle < 460) bases.push(l.b); });
    S.liftSafe = d.lifts.map(function (l) {
      if (R.search(S.net, l.t, bases, Object.assign({}, o, { strict: true, noDown: false }))) return { ok: true };
      var loose = R.plan(S.net, l.t, bases, o), worst = 3;
      if (loose) {
        worst = 0;
        loose.steps.forEach(function (s) { if (s.above && s.diff > worst) worst = s.diff; });
      }
      return { ok: false, worst: worst };
    });
  }
  function topWarning(i) {
    var s = S.liftSafe && S.liftSafe[i];
    if (!s || s.ok) return '';
    return 'From the top, the only ways down are ' + DIFF[s.worst].toLowerCase() + ' or harder';
  }

  function drawRoute() {
    routeLayer.clearLayers();
    if (!S.route) return;
    var N = S.data.graph.nodes, all = [];
    S.route.plan.steps.forEach(function (s) {
      var pts = s.nodes.map(function (n) { return [N[n][0], N[n][1]]; });
      all = all.concat(pts);
      L.polyline(pts, { renderer: rnd.under, color: s.above ? '#d1272c' : '#1f6fe0', weight: 17, opacity: s.above ? 0.5 : 0.42, interactive: false, lineCap: 'round', lineJoin: 'round' }).addTo(routeLayer);
      L.polyline(pts, { renderer: rnd.over, color: '#ffffff', weight: 2.2, opacity: 0.95, dashArray: '1 9', interactive: false, lineCap: 'round' }).addTo(routeLayer);
    });
    var end = N[S.route.plan.path.end];
    L.marker([end[0], end[1]], { icon: L.divIcon({ className: 'pin', html: '<span></span>', iconSize: [0, 0] }), interactive: false, keyboard: false }).addTo(routeLayer);
    S.route.bounds = L.latLngBounds(all.concat([[end[0], end[1]]]));
  }
  function fitRoute() {
    if (!S.route || !S.route.bounds) return;
    setFollow(false);
    var h = $('sheet').offsetHeight || 200;
    map.fitBounds(S.route.bounds, { paddingTopLeft: [36, 96], paddingBottomRight: [36, window.innerWidth >= 760 ? 36 : h + 24], maxZoom: 16.5 });
  }

  function goTo(goal, quiet) {
    var st = startPoint();
    if (!st) { needLocation(); return false; }
    var plan = R.plan(S.net, st.node, goal.nodes, opts());
    if (!plan || !plan.steps.length) {
      if (plan && !plan.steps.length) toast('You are already there.');
      else toast('No way found from here to ' + goal.name + '.');
      return false;
    }
    S.route = { goal: goal, plan: plan, step: 0, left: null, walkIn: st.d > 70 ? st.d : 0 };
    S.offCount = 0;
    pinLayer.clearLayers();
    drawRoute();
    S.small = false;
    showRoute();
    if (!quiet) setTimeout(fitRoute, 60);
    updateRouteProgress();
    return true;
  }
  function endRoute() { S.route = null; routeLayer.clearLayers(); showIdle(); }

  function updateRouteProgress() {
    if (!S.route || !S.pos) return;
    var N = S.data.graph.nodes, end = N[S.route.plan.path.end], p = S.pos;
    if (R.dist(p.lat, p.lon, end[0], end[1]) < 35) {
      toast('You have arrived: ' + S.route.goal.name);
      endRoute();
      return;
    }
    var pr = R.progress(S.net, S.route.plan, p.lat, p.lon);
    var sure = p.source === 'pretend' || (p.acc || 0) < 50;
    if (pr.off > 85 && sure) {
      S.offCount++;
      if (S.offCount >= (p.source === 'pretend' ? 1 : 3)) {
        S.offCount = 0;
        if (goTo(S.route.goal, true)) toast('New way worked out from where you are now.');
        return;
      }
    } else S.offCount = 0;
    if (pr.step !== S.route.step || pr.left !== S.route.left) {
      S.route.step = pr.step; S.route.left = pr.left;
      if (S.view === 'route') showRoute();
    }
  }

  /* ------------------------------------------------------------------ the sheet */
  function sheet(html, view) {
    S.view = view;
    $('sheet-idle').hidden = view !== 'idle';
    var body = $('sheet-body');
    body.hidden = view === 'idle';
    body.innerHTML = view === 'idle' ? '' : html;
    body.scrollTop = 0;
    $('side').style.bottom = '';
    requestAnimationFrame(function () {
      if (window.innerWidth < 760) $('side').style.bottom = ($('sheet').offsetHeight + 12) + 'px';
    });
  }
  function head(title, closeLabel) {
    return '<div class="head"><h2>' + title + '</h2><button class="x" data-act="close" type="button">' + (closeLabel || 'Close') + '</button></div>';
  }
  function showIdle() {
    sheet('', 'idle');
    $('btn-level').innerHTML = 'Showing<b>' + LEVEL_NAME[S.level] + '</b>';
  }
  function needLocation() {
    sheet(head('Where are you?') +
      '<p class="sub">I need to know where you are standing to work out the way.</p>' +
      '<div class="btns"><button class="big" data-act="locate" type="button">Use my location</button>' +
      '<button class="big ghost" data-act="practice-on" type="button">Practice: I’ll tap the map</button></div>', 'need');
  }

  function stepText(s) {
    if (s.kind === 'run') {
      var turn = s.turn && s.turn !== 'straight' ? 'Turn ' + s.turn + ' onto ' : s.turn === 'straight' ? 'Carry on along ' : 'Ski down ';
      var notes = [];
      var rr = s.run != null ? S.data.runs[s.run] : null;
      if (s.above) notes.push('<span class="w">' + DIFF[s.diff] + ' run: above your level</span>');
      if (rr && rr.liveClosed) notes.push('<span class="w">The resort feed says this run is closed right now</span>');
      if (s.flat >= 60) notes.push('<span' + (S.ride === 'board' ? ' class="w"' : '') + '>About ' + metres(s.flat) + ' is flat' + (S.ride === 'board' ? ': keep your speed up' : '') + '</span>');
      return { t: turn + '<b>' + esc(s.name) + '</b> <i class="tag d' + s.diff + '">' + DIFF[s.diff].toUpperCase() + '</i>' + notes.join(''), m: metres(s.len) };
    }
    if (s.kind === 'up') return { t: 'Ride <b>' + esc(s.name) + '</b> up <i class="tag lift">LIFT</i>', m: Math.round(s.seconds / 60) + ' min' };
    if (s.kind === 'down') return { t: 'Ride <b>' + esc(s.name) + '</b> down <i class="tag lift">LIFT</i><span>No easy run from here, so take the gondola down</span>', m: Math.round(s.seconds / 60) + ' min' };
    return { t: 'Walk or slide across', m: metres(s.len) };
  }

  function verdict(plan) {
    if (!plan.clean) {
      var bad = plan.steps.filter(function (s) { return s.above; });
      var worst = Math.max.apply(null, bad.map(function (s) { return s.diff; }));
      return '<p class="verdict bad">No ' + LEVEL_NAME[S.level].toLowerCase() + ' way from here. This uses ' + bad.length + ' harder ' +
        (bad.length === 1 ? 'run' : 'runs') + ' (' + DIFF[worst].toLowerCase() + '). Think about a different lift, or ask ski patrol.</p>';
    }
    if (plan.rideDown) return '<p class="verdict note">' + LEVEL_NAME[S.level] + ', but only by riding a gondola down part of the way.</p>';
    return '<p class="verdict good">' + (S.level === 0 ? 'Green runs all the way.' : S.level === 1 ? 'Green and red runs only.' : 'Way found.') + '</p>';
  }

  function showRoute() {
    var r = S.route, plan = r.plan, html;
    var title = 'To ' + esc(r.goal.name);
    var list = '';
    plan.steps.forEach(function (s, i) {
      if (S.small && (i < r.step || i > r.step + 1)) return;
      var x = stepText(s), cls = (i === r.step && S.pos ? 'now' : i < r.step ? 'done' : '') + (s.above ? ' above' : '');
      var left = i === r.step && S.pos && r.left != null && s.kind !== 'up' && s.kind !== 'down' ? metres(r.left) + ' left' : x.m;
      list += '<li class="' + cls + '"><span class="n">' + (i + 1) + '</span><span class="t">' + x.t + '</span><span class="m">' + left + '</span></li>';
    });
    html = '<div class="head"><h2>' + title + '</h2><button class="x" data-act="end" type="button">End</button></div>' +
      '<p class="sub">About ' + plan.minutes + ' min · ' + metres(plan.skiMetres) + ' of skiing · ' + (plan.steps.length === 1 ? '1 step' : plan.steps.length + ' steps') +
      (r.walkIn ? ' · starts ' + metres(r.walkIn) + ' from you' : '') + '</p>' +
      verdict(plan) +
      (r.goal.lift != null && topWarning(r.goal.lift) ? '<p class="verdict bad">Careful: ' + topWarning(r.goal.lift).toLowerCase() + '. Getting to this lift is fine; riding it is not.</p>' : '') +
      '<ol class="steps">' + list + '</ol>' +
      '<div class="btns" style="margin-top:8px"><button class="big ghost" data-act="toggle-small" type="button">' + (S.small ? 'Show all steps' : 'Show less') + '</button>' +
      '<button class="big ghost" data-act="fit" type="button">See whole way</button></div>';
    var keep = $('sheet-body').scrollTop;
    sheet(html, 'route');
    $('sheet-body').scrollTop = keep;
  }

  function showDestinations() {
    var st = startPoint();
    if (!st) { needLocation(); return; }
    var d = S.data, o = opts(), good = [], trap = [], hard = [], none = [], off = [];
    d.lifts.forEach(function (l, i) {
      if (l.resort === 'Moiwa') return;
      if (S.blockedLifts && S.blockedLifts[l.id]) { off.push({ i: i, lift: l }); return; }
      var plan = R.plan(S.net, st.node, [l.b], o);
      var item = { i: i, lift: l, plan: plan };
      if (!plan) none.push(item);
      else if (!plan.clean) hard.push(item);
      else if (S.liftSafe && !S.liftSafe[i].ok) trap.push(item);
      else good.push(item);
    });
    function byTime(a, b) { return a.plan.minutes - b.plan.minutes; }
    good.sort(byTime); hard.sort(byTime); trap.sort(byTime);
    function row(x, bad, isTrap) {
      var p = x.plan, l = x.lift, here = p && !p.steps.length;
      var via = here ? 'You are at this lift' : p ? p.steps.filter(function (s) { return s.kind !== 'walk'; }).slice(0, 3).map(function (s) {
        return s.kind === 'run' ? s.name : (s.kind === 'up' ? '↑ ' : '↓ ') + s.name;
      }).join(', ') : '';
      var sub = bad ? 'Needs a harder run: ' + p.steps.filter(function (s) { return s.above; }).map(function (s) { return s.name + ' (' + DIFF[s.diff].toLowerCase() + ')'; }).slice(0, 2).join(', ')
        : (p && p.rideDown ? 'Includes a gondola ride down · ' : '') + 'via ' + via;
      if (here) sub = via;
      if (isTrap) { sub = topWarning(x.i); bad = true; }
      else if (!bad && l._state && (l._state.code === 'open' || l._state.code === 'night')) sub += ' \u00b7 ' + l._state.text;
      return '<button class="row' + (bad ? ' bad' : '') + '" data-lift="' + x.i + '" type="button"><i class="sw lift"></i><span class="t"><b>' + esc(l.name) + '</b><span>' + esc(sub) + '</span></span>' +
        '<span class="m">' + (here ? '' : p.minutes + ' min') + '<span>' + esc(l.resort) + '</span></span></button>';
    }
    var html = head('Where to?') + '<p class="sub">From where you are' + (S.pos.source === 'pretend' ? ' (practice spot)' : '') + ', showing ' + LEVEL_NAME[S.level].toLowerCase() + '. Or close this and tap any spot on the map.</p>';
    if (S.home) html += '<div class="rows"><button class="row" data-act="go-home" type="button"><i class="sw" style="background:#8a5a14"></i><span class="t"><b>Back to my lodge</b><span>The spot you saved</span></span></button></div>';
    html += '<h3>Lifts you can reach (' + LEVEL_NAME[S.level].toLowerCase() + ')</h3><div class="rows">' +
      (good.length ? good.map(function (x) { return row(x, false); }).join('') : '<p class="verdict bad">No lift can be reached within your level from here.</p>') + '</div>';
    if (trap.length) html += '<h3>Don’t ride these: no easy way down from the top</h3><div class="rows">' + trap.map(function (x) { return row(x, false, true); }).join('') + '</div>';
    if (hard.length) html += '<h3>Only by a harder run</h3><div class="rows">' + hard.map(function (x) { return row(x, true); }).join('') + '</div>';
    var eats = d.places.filter(function (p) { return p.kind === 'food' || p.kind === 'toilets'; }).map(function (p, i) {
      return { p: p, dist: R.dist(S.pos.lat, S.pos.lon, p.lat, p.lon) };
    }).sort(function (a, b) { return a.dist - b.dist; }).slice(0, 8);
    if (eats.length) {
      html += '<h3>Food and toilets nearby</h3><div class="rows">' + eats.map(function (x) {
        return '<button class="row" data-place="' + d.places.indexOf(x.p) + '" type="button"><span class="t"><b>' + esc(x.p.kind === 'toilets' ? 'Toilets' : x.p.name) + '</b><span>' +
          (x.p.kind === 'food' ? 'Food' : 'WC') + ' · ' + x.p.ele + ' m up</span></span><span class="m">' + metres(x.dist) + '<span>straight line</span></span></button>';
      }).join('') + '</div>';
    }
    if (off.length) {
      html += '<h3>Not running now</h3><div class="rows">' + off.map(function (x) {
        var stt = x.lift._state || {};
        return '<button class="row dim" data-liftinfo="' + x.i + '" type="button"><i class="sw lift"></i><span class="t"><b>' + esc(x.lift.name) + '</b><span>' + esc((stt.text || '') + (stt.note ? ': ' + stt.note : '')) + '</span></span><span class="m"><span>' + esc(x.lift.resort) + '</span></span></button>';
      }).join('') + '</div>';
    }
    html += '<p class="fine">' + liveLine() + '</p>';
    if (none.length) html += '<p class="fine">No way at all to: ' + none.map(function (x) { return esc(x.lift.name); }).join(', ') + '.</p>';
    sheet(html, 'dest');
  }

  function goalForPoint(lat, lon, name) {
    var s = snap(lat, lon, 350);
    return s ? { name: name, nodes: [s.node], lat: lat, lon: lon } : null;
  }

  function showInfo(f) {
    S.info = f;
    pinLayer.clearLayers();
    L.marker([f.lat, f.lon], { icon: L.divIcon({ className: 'pin', html: '<span></span>', iconSize: [0, 0] }), interactive: false, keyboard: false }).addTo(pinLayer);
    var html, btns = '';
    if (f.kind === 'run') {
      var r = f.run, closed = !!S.closed.runs[r.id];
      html = head('<i class="tag d' + r.diff + '">' + DIFF[r.diff].toUpperCase() + '</i> ' + esc(r.name || 'Unnamed trail')) +
        (r.diff > S.level ? '<p class="verdict bad">Above your level (' + LEVEL_NAME[S.level].toLowerCase() + ').</p>' : '') +
        runNotes(r) +
        '<div class="facts"><div>Length<b>' + (r.len ? metres(r.len) : '–') + '</b></div><div>Drops<b>' + (r.top != null ? (r.top - r.bottom) + ' m' : '–') + '</b></div>' +
        '<div>Average slope<b>' + (r.avgDeg != null ? 'about ' + Math.round(r.avgDeg) + '°' : '–') + '</b></div>' +
        '<div>Flat parts<b>' + (r.flat >= 60 ? 'about ' + metres(r.flat) : 'none found') + '</b></div></div>' +
        '<p class="fine" style="margin:0 2px 8px">' + esc(r.resort || '') + (r.lit ? ' · lit at night' : '') + '. Slope and flat parts are worked out from height data, so treat them as a guide.</p>';
      if (r.id) btns += '<button class="big ghost" data-act="close-run" type="button">' + (closed ? 'Mark open again' : 'Closed today') + '</button>';
    } else if (f.kind === 'lift') {
      var l = f.lift, lc = !!S.closed.lifts[l.id], li = S.data.lifts.indexOf(l), tw = topWarning(li);
      html = head('<i class="tag lift">LIFT</i> ' + esc(l.name)) +
        (l.resort === 'Moiwa' ? '' : tw ? '<p class="verdict bad">' + tw + '. Don’t ride it at your level.</p>'
          : '<p class="verdict good">From the top there is a way down within your level (' + LEVEL_NAME[S.level].toLowerCase() + ').</p>') +
        liftLive(l) +
        '<div class="facts"><div>Ride<b>about ' + Math.round(l.minutes) + ' min</b></div><div>Climbs<b>' + (l.topEle - l.bottomEle) + ' m</b></div>' +
        '<div>Type<b>' + esc(l.type === 'gondola' ? 'Gondola' : l.type === 'mixed_lift' ? 'Chair + gondola' : l.type === 'magic_carpet' ? 'Magic carpet' : 'Chairlift') + (l.seats ? ', ' + esc(l.seats) + ' seats' : '') + '</b></div>' +
        '<div>Top at<b>' + l.topEle + ' m</b></div></div>' +
        '<p class="fine" style="margin:0 2px 8px">' + esc(l.resort) + (l.resort === 'Moiwa' ? ' is a separate resort: the Niseko United pass does not cover it.' : '') + (l.down ? ' You can ride this one down as well.' : '') + '</p>';
      btns += '<button class="big ghost" data-act="close-lift" type="button">' + (lc ? 'Mark open again' : 'Closed today') + '</button>';
    } else {
      html = head('This spot') + '<p class="sub">Not on a marked run or lift.</p>';
      btns += '<button class="big ghost" data-act="save-home" type="button">Save as my lodge</button>';
    }
    html += '<div class="btns"><button class="big" data-act="go-info" type="button">' + (f.kind === 'lift' ? 'Take me to this lift' : 'Take me here') + '</button>' + btns +
      (S.practice ? '<button class="big ghost" data-act="pretend" type="button">Pretend I’m here</button>' : '') + '</div>';
    sheet(html, 'info');
  }

  function liftLive(l) {
    var st = l._state || { code: 'unknown' };
    if (l.resort === 'Moiwa') return '';
    if (st.code === 'unknown') return '<p class="verdict note">No live status for this lift right now. Check the lift boards.</p>';
    var cls = st.code === 'open' ? 'good' : st.code === 'night' ? 'note' : 'bad';
    return '<p class="verdict ' + cls + '">' + esc(st.text) + (st.note ? '. ' + esc(st.note) : '') + '</p>';
  }
  function runNotes(r) {
    var html = '';
    if (r.liveHard) html += '<p class="verdict bad">Resort note today: “' + esc(r.live.comment) + '”. Treated as black.</p>';
    if (r.liveClosed) html += '<p class="verdict bad">The resort feed says this run is closed right now.</p>';
    else if (r.live && r.live.status === 'OPEN') html += '<p class="verdict good">Open' + (r.live.comment && !r.liveHard ? ' · ' + esc(r.live.comment) : '') + '</p>';
    if (r.note) html += '<p class="fine" style="margin:0 2px 8px">' + esc(r.note) + '</p>';
    return html;
  }

  function seg(id, value, items) {
    return '<div class="seg" id="' + id + '">' + items.map(function (it) {
      return '<button type="button" data-v="' + it[0] + '" class="' + (String(it[0]) === String(value) ? 'on' : '') + '">' + it[1] + '</button>';
    }).join('') + '</div>';
  }
  function toggle(act, on, title, sub) {
    return '<button class="toggle' + (on ? ' on' : '') + '" data-act="' + act + '" type="button"><span class="t">' + title + '<span>' + sub + '</span></span><span class="k"></span></button>';
  }
  function showSettings() {
    var nClosed = Object.keys(S.closed.lifts).length + Object.keys(S.closed.runs).length;
    sheet(head('Settings', 'Done') +
      '<div class="field"><div class="label">Runs I’m happy on</div>' + seg('s-level', S.level, [[0, '<i class="sw d0"></i>Green only'], [1, '<i class="sw d0"></i><i class="sw d1"></i>Green + red'], [3, 'All']]) + '</div>' +
      '<div class="field"><div class="label">I’m on</div>' + seg('s-ride', S.ride, [['ski', 'Skis'], ['board', 'Snowboard']]) + '</div>' +
      '<div class="rows">' +
      toggle('t-practice', S.practice, 'Practice mode', 'Tap the map to pretend you are standing there. Good for planning indoors.') +
      toggle('t-keepon', S.keepOn, 'Keep the screen on', 'Uses more battery. Cold drains it faster.') +
      toggle('t-live', S.useLive, 'Use live lift status', liveLine()) +
      (nClosed ? '<button class="row" data-act="clear-closed" type="button"><span class="t"><b>Clear “closed today” marks</b><span>' + nClosed + ' marked</span></span></button>' : '') +
      (S.home ? '<button class="row" data-act="forget-home" type="button"><span class="t"><b>Forget my lodge</b><span>Removes the saved spot</span></span></button>' : '') +
      '<button class="row" data-act="reload" type="button"><span class="t"><b>Check for a newer version</b><span>Map built ' + esc(S.data.meta.built) + '</span></span></button>' +
      '</div>' +
      '<p class="fine">Unofficial. Runs and lifts come from OpenStreetMap volunteers; heights from GSI Japan. Lift status is read from the public Niseko United feed and can lag, so check the lift boards too. Your location never leaves this phone.</p>', 'settings');
  }
  function showKey() {
    sheet(head('What the map shows') +
      '<div class="key">' +
      '<i style="border-color:#17884a"></i><span><b>Green</b>: beginner runs</span>' +
      '<i style="border-color:#d1272c"></i><span><b>Red</b>: intermediate</span>' +
      '<i style="border-color:#15130f"></i><span><b>Black</b>: advanced (dashed = expert)</span>' +
      '<i style="border-color:#27355f;border-top-width:3px"></i><span><b>Lifts</b>: filled dot is the bottom, open dot the top</span>' +
      '<i style="border-color:#1f6fe0;border-top-width:9px;opacity:.5"></i><span><b>Your way</b>, once you pick somewhere to go</span>' +
      '<i style="border-color:#d1272c;border-top-width:9px;width:9px;border-radius:50%;margin-left:17px"></i><span><b>Red dot at a lift top</b>: no way down from there within your level</span>' +
      '</div>' +
      '<p class="fine">Thin, faded runs are above the level you chose. The arrow in a run’s name points downhill. The blue dot is you; the blue fan shows which way the phone is pointing. A purple dot is a practice spot. North is up, so at Grand Hirafu the mountain top is to the left.</p>' +
      '<p class="fine">Tap any run or lift for its details. Tap <b>Where to?</b> for the easy way to a lift.</p>', 'key');
  }

  var toastTimer = null;
  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, ms || 3800);
  }

  function setLevel(v) { S.level = Number(v); store.set('level', S.level); recheck(); restyle(); buildRunLabels(); updateStatus(); if (S.route) goTo(S.route.goal, true); }
  function setRide(v) { S.ride = v; store.set('ride', v); if (S.route) goTo(S.route.goal, true); }
  function setPractice(on) {
    S.practice = on; store.set('practice', on);
    if (!on && S.pos && S.pos.source === 'pretend') { S.pos = null; map.removeLayer(me); map.removeLayer(accRing); }
    updateStatus();
    if (on) toast('Practice mode: tap the map, then “Pretend I’m here”.', 5000);
  }
  function locateMe() {
    startCompass();
    if (S.practice && S.pos && S.pos.source === 'pretend') { setFollow(true); map.setView([S.pos.lat, S.pos.lon], Math.max(map.getZoom(), 16)); return; }
    startGPS();
    if (S.pos) { setFollow(true); map.setView([S.pos.lat, S.pos.lon], Math.max(map.getZoom(), 16)); }
    else { setFollow(true); toast('Finding you…'); }
  }

  /* ------------------------------------------------------------------ taps */
  $('sheet').addEventListener('click', function (ev) {
    var b = ev.target.closest('button');
    if (!b) return;
    var act = b.getAttribute('data-act'), f = S.info, parentSeg = b.parentNode && b.parentNode.id;
    if (parentSeg === 's-level') { setLevel(b.getAttribute('data-v')); showSettings(); return; }
    if (parentSeg === 's-ride') { setRide(b.getAttribute('data-v')); showSettings(); return; }
    if (b.hasAttribute('data-lift')) { var l = S.data.lifts[+b.getAttribute('data-lift')]; goTo({ name: l.name, nodes: [l.b], lift: +b.getAttribute('data-lift') }); return; }
    if (b.hasAttribute('data-liftinfo')) { var li2 = S.data.lifts[+b.getAttribute('data-liftinfo')]; showInfo({ kind: 'lift', lift: li2, lat: li2.pts[0][0], lon: li2.pts[0][1] }); return; }
    if (b.hasAttribute('data-place')) {
      var p = S.data.places[+b.getAttribute('data-place')], g = goalForPoint(p.lat, p.lon, p.kind === 'toilets' ? 'toilets' : p.name);
      if (g) goTo(g); else toast('That place is too far from the runs to plan a way.');
      return;
    }
    switch (act) {
      case 'close': pinLayer.clearLayers(); if (S.route) showRoute(); else showIdle(); break;
      case 'end': endRoute(); break;
      case 'fit': fitRoute(); break;
      case 'toggle-small': S.small = !S.small; showRoute(); break;
      case 'locate': locateMe(); showIdle(); break;
      case 'practice-on': setPractice(true); showIdle(); break;
      case 'go-home': goTo(goalForPoint(S.home.lat, S.home.lon, 'my lodge') || { name: 'my lodge', nodes: [] }); break;
      case 'go-info':
        if (f.kind === 'lift') goTo({ name: f.lift.name, nodes: [f.lift.b], lift: S.data.lifts.indexOf(f.lift) });
        else {
          var goal = goalForPoint(f.lat, f.lon, f.kind === 'run' ? (f.run.name || 'that trail') : 'that spot');
          if (goal) goTo(goal); else toast('That spot is too far from the runs to plan a way.');
        }
        break;
      case 'pretend':
        setPos({ lat: f.lat, lon: f.lon, acc: 5, source: 'pretend', t: Date.now() });
        pinLayer.clearLayers();
        if (S.route) showRoute(); else showIdle();
        break;
      case 'save-home': S.home = { lat: f.lat, lon: f.lon }; store.set('home', S.home); drawHome(); toast('Saved. Find it under Where to?'); showIdle(); pinLayer.clearLayers(); break;
      case 'forget-home': S.home = null; store.set('home', null); drawHome(); showSettings(); break;
      case 'close-run': S.closed.runs[f.run.id] ? delete S.closed.runs[f.run.id] : (S.closed.runs[f.run.id] = 1); store.set('closed', S.closed); recheck(); restyle(); showInfo(f); if (S.route) goTo(S.route.goal, true); break;
      case 'close-lift': S.closed.lifts[f.lift.id] ? delete S.closed.lifts[f.lift.id] : (S.closed.lifts[f.lift.id] = 1); store.set('closed', S.closed); recheck(); restyle(); showInfo(f); if (S.route) goTo(S.route.goal, true); break;
      case 'clear-closed': S.closed = { day: today(), lifts: {}, runs: {} }; store.set('closed', S.closed); recheck(); restyle(); showSettings(); break;
      case 't-practice': setPractice(!S.practice); showSettings(); break;
      case 't-live': S.useLive = !S.useLive; store.set('useLive', S.useLive); recheck(); restyle(); buildRunLabels(); if (S.useLive) fetchLive(); if (S.route) goTo(S.route.goal, true); showSettings(); break;
      case 't-keepon': setKeepOn(!S.keepOn); setTimeout(showSettings, 250); break;
      case 'reload': location.reload(); break;
    }
  });
  $('btn-whereto').addEventListener('click', function () { startCompass(); showDestinations(); });
  $('btn-level').addEventListener('click', showSettings);
  $('btn-settings').addEventListener('click', function () { S.view === 'settings' ? (S.route ? showRoute() : showIdle()) : showSettings(); });
  $('btn-key').addEventListener('click', function () { S.view === 'key' ? (S.route ? showRoute() : showIdle()) : showKey(); });
  $('btn-locate').addEventListener('click', locateMe);
  $('status').addEventListener('click', function () {
    startCompass();
    if (S.pos) { setFollow(true); map.setView([S.pos.lat, S.pos.lon], Math.max(map.getZoom(), 16)); if (S.loc && S.loc.run) showInfo({ kind: 'run', run: S.loc.run, lat: S.pos.lat, lon: S.pos.lon }); }
    else locateMe();
  });

  var homeMarker = null;
  function drawHome() {
    if (homeMarker) { map.removeLayer(homeMarker); homeMarker = null; }
    if (S.home) homeMarker = L.marker([S.home.lat, S.home.lon], { icon: L.divIcon({ className: 'pin home', html: '<span></span>', iconSize: [0, 0] }), interactive: false, keyboard: false }).addTo(map);
  }

  map.on('click', function (e) {
    if (!S.net) return;
    var lat = e.latlng.lat, lon = e.latlng.lng, loc = R.locate(S.net, lat, lon);
    var mpp = 156543.03 * Math.cos(lat * Math.PI / 180) / Math.pow(2, map.getZoom());
    var tol = Math.max(18, 26 * mpp);
    var f = { kind: 'spot', lat: lat, lon: lon };
    var runHit = loc.nearRun && loc.runDist <= tol, liftHit = loc.lift && loc.liftDist <= tol;
    if (liftHit && (!runHit || loc.liftDist < loc.runDist * 0.7)) f = { kind: 'lift', lift: loc.lift, lat: lat, lon: lon };
    else if (runHit) f = { kind: 'run', run: loc.nearRun, lat: lat, lon: lon };
    else if (loc.run) f = { kind: 'run', run: loc.run, lat: lat, lon: lon };
    showInfo(f);
  });

  /* ------------------------------------------------------------------ welcome */
  function pick(id, value) {
    Array.prototype.forEach.call($(id).querySelectorAll('button'), function (b) { b.classList.toggle('on', b.getAttribute('data-v') === String(value)); });
  }
  $('w-level').addEventListener('click', function (ev) { var b = ev.target.closest('button'); if (b) { S.level = Number(b.getAttribute('data-v')); store.set('level', S.level); pick('w-level', S.level); } });
  $('w-ride').addEventListener('click', function (ev) { var b = ev.target.closest('button'); if (b) { S.ride = b.getAttribute('data-v'); store.set('ride', S.ride); pick('w-ride', S.ride); } });
  function closeWelcome(withLocation) {
    $('welcome').hidden = true;
    S.started = true; store.set('started', true);
    if (S.data) { recheck(); restyle(); buildRunLabels(); }
    showIdle();
    if (withLocation) { startCompass(); startGPS(); setFollow(true); }
    updateStatus();
  }
  $('btn-start').addEventListener('click', function () { closeWelcome(true); });
  $('btn-browse').addEventListener('click', function () { closeWelcome(false); });

  /* ------------------------------------------------------------------ start up */
  pick('w-level', S.level); pick('w-ride', S.ride);
  showIdle();
  var query = new URLSearchParams(location.search);
  if (S.started || query.has('at')) $('welcome').hidden = true;

  Promise.all([
    fetch('data.json').then(function (r) { return r.json(); }),
    fetch('hillshade.json').then(function (r) { return r.json(); }).catch(function () { return null; })
  ]).then(function (res) {
    S.data = res[0];
    S.net = R.prepare(S.data);
    buildNodeDiff();
    recheck();
    drawBase(res[1]);
    fetchLive();
    drawHome();
    updateStatus();
    if (query.has('at')) {                       // for testing: ?at=42.86,140.70
      var at = query.get('at').split(',').map(Number);
      S.practice = true;
      setPos({ lat: at[0], lon: at[1], acc: 5, source: 'pretend', t: Date.now() });
      map.setView([at[0], at[1]], 16);
    } else if (S.started) {
      startGPS();
      setFollow(true);
      document.addEventListener('touchend', function once() { document.removeEventListener('touchend', once, true); startCompass(); }, true);
      document.addEventListener('click', function once2() { document.removeEventListener('click', once2, true); startCompass(); }, true);
    }
  }).catch(function (err) {
    $('status').innerHTML = 'The map did not load<small>Check your signal and reload</small>';
    if (window.console) console.error(err);
  });

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(function () { /* offline copy is a bonus */ });
  }
})();
