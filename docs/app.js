/* Niseko Easy Way: the screen. Draws the map, follows your location, and shows the way.
   The map is drawn with MapLibre: real satellite or street tiles, tilted over 3D terrain so it
   reads like the resort's trail map (uphill at the top), with pinch, turn and tilt like Google Maps. */
(function () {
  'use strict';
  var R = window.SkiRoute;
  var DIFF = ['Green', 'Red', 'Black', 'Expert'];
  var COLOR = ['#1faa59', '#e5343a', '#20232a', '#20232a'];
  var TEXT = ['#0d6b36', '#b3151b', '#20232a', '#20232a'];
  var LIFT_COLOR = '#3a3f4b';
  /* your way on the map: blue where you ski, violet where you ride a lift, grey where you walk, red above your level */
  var ROUTE_SKI = '#2f86ff', ROUTE_LIFT = '#8b5cf6', ROUTE_WALK = '#8a94a6', ROUTE_ABOVE = '#ff3b30';
  var LEVEL_NAME = { 0: 'Green only', 1: 'Green + red', 3: 'All runs' };
  /* Text a person reads, in the chosen language (js/i18n.js). The English text is the key. */
  function tr(e, v) {
    if (window.SkiI18n) return SkiI18n.t(e, v);
    return v ? e.replace(/\{(\w+)\}/g, function (m, k) { return v[k] === undefined ? m : String(v[k]); }) : e;
  }
  /* For an English word that means two things on different screens: Chinese comes from its own key. */
  function trAs(key, en, v) { return window.SkiI18n && SkiI18n.lang() !== 'en' ? tr(key, v) : tr(en, v); }
  var DIFF_RUN = ['Green run', 'Red run', 'Black run', 'Expert run'];
  var DIFF_TAG = ['GREEN', 'RED', 'BLACK', 'EXPERT'];
  var DIFF_LOW = ['green', 'red', 'black', 'expert'];
  function runWord(d) { return tr(DIFF_RUN[d]); }                  // 'Green run'
  function diffTag(d) { return tr(DIFF_TAG[d]); }                  // 'GREEN'
  function diffLow(d) { return tr(DIFF_LOW[d]); }                  // 'green'
  function levelLow() { return tr(LEVEL_NAME[S.level].toLowerCase()); }   // 'green only'
  function resName(n) { return n ? tr(n) : n; }                    // resort names have Chinese in the word list
  /* Unnamed runs are called 'Connecting trail' in route.js; show that in the chosen language. */
  function trailName(n) { return n === 'Connecting trail' ? tr('Connecting trail') : n; }
  var LIST_SEP = trAs('list separator', ', ');
  function placeName(p) { return p.kind === 'toilets' ? tr('Toilets') : p.kind === 'firstaid' ? tr(p.name) : p.kind === 'ticket' ? tr('Lift tickets · {name}', { name: p.note }) : p.name; }
  var SUMMIT = { lat: 42.8750, lon: 140.6590 };          // top of Mt Niseko Annupuri
  var BASE = location.origin + location.pathname.replace(/[^\/]*$/, '');
  var UA = navigator.userAgent || '';
  var IS_IOS = /iPhone|iPad|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var IS_MAC = /Macintosh/.test(UA) && !IS_IOS;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  /* Map labels can only use letters we carry a font for (Latin) or that the phone draws itself (Japanese). */
  function clean(s) { return String(s || '').replace(/[^\u0020-\u007e\u00a0-\u00ff\u3041-\u3096\u30a1-\u30fa\u30fc\u4e00-\u9fff]/g, '').trim(); }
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
    data: null, net: null, ready: false,
    level: store.get('level', 0), ride: store.get('ride', 'ski'),
    practice: store.get('practice', false), started: store.get('started', false),
    home: store.get('home', null), closed: loadClosed(),
    look: (function () { var l = store.get('look', 'trail'); return l === 'plain' ? 'trail' : l; })(), tilt: store.get('tilt2', false), tab: 'map', scene: null, steep: false, slopeBands: null,
    showStay: store.get('showStay', false), showShop: store.get('showShop', false),
    pos: null, heading: null, follow: false, route: null, offCount: 0, gpsFail: null, watch: null,
    liftTrack: null, keepOn: false, wakeLock: null, view: 'idle', small: false, compassOn: false,
    live: { ok: false, at: 0, lifts: {}, runs: {} }, useLive: store.get('useLive', true), blockedLifts: null
  };
  S.plan = { from: null, via: null, to: null };     // the From / To card on the Go tab (from null = where I am)
  S.pick = null;                                    // 'from', 'to' or 'via' while choosing a place for the card
  window.__ski = S;

  function opts() { return { level: S.level, board: S.ride === 'board', closedLifts: S.blockedLifts || S.closed.lifts, closedRuns: S.closed.runs }; }
  function metres(m) { return m >= 1000 ? tr('{n} km', { n: (m / 1000).toFixed(1) }) : tr('{n} m', { n: Math.max(10, Math.round(m / 10) * 10) }); }
  /* Distances while navigating: to 10 m close up, 50 m under 500 m, 100 m beyond, so the words don't change every second. */
  function navMetres(m) {
    if (m == null) return '';
    var q = m < 100 ? 10 : m < 500 ? 50 : 100;
    return metres(Math.round(m / q) * q);
  }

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
  /* The resort's own notes come in English. In Chinese, turn the ones we know into Chinese, and mark any
     other note as the resort's own words so a reader knows why it is in English. */
  var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  function feedNote(c) {
    if (!c || !window.SkiI18n || window.SkiI18n.lang() !== 'zh') return c;
    var s = String(c).trim();
    s = s.replace(/scheduled to begin operations on\s+([a-z]+)\.?\s*(\d{1,2})\.?/ig, function (m, mon, d) {
      var n = MONTHS[mon.slice(0, 3).toLowerCase()];
      return n ? '计划 ' + n + '月' + d + '日开始运行' : m;
    });
    s = s.replace(/opening date:\s*to be confirmed\.?/ig, '开放日期待定');
    s = s.replace(/\(?\s*subject to snow and course conditions\s*\)?\.?/ig, '（视雪况和雪道状况而定）');
    s = s.replace(/(\d{1,2}:\d{2})\s*[～~\-]\s*(\d{1,2}:\d{2}),\s*download\s*(\d{1,2}:\d{2})/ig, '运行 $1～$2，$3 前可乘缆车下山');
    s = s.replace(/for advanced users only/ig, '仅限高级滑雪者');
    s = s.replace(/advanced only/ig, '仅限高级滑雪者');
    s = s.replace(/ungroomed/ig, '未压雪').replace(/groomed/ig, '已压雪');
    s = s.replace(/\s*\/\s*/g, '，').replace(/\s+（/g, '（').trim();
    if (/[A-Za-z]{3,}/.test(s)) return '雪场原文：' + c;
    return s;
  }

  function liftState(l) {
    if (S.closed.lifts[l.id]) return { code: 'closed', text: tr('You marked it closed') };
    var row = liveOn() && l.live ? S.live.lifts[l.live[0] + ':' + l.live[1]] : null;
    if (!row) return { code: 'unknown', text: '' };
    var c = row.comment || '', note = c.length > 3 && norm(c) !== norm(row.name) && norm(c) !== norm(l.name) ? feedNote(c) : '';
    // The feed's words for lifts (seen 15 Dec 2026): OPERATING, STANDBY, SUSPENDED, TODAY_CLOSED; OPEN and CLOSED too.
    // Only a lift the feed clearly calls closed is left out of routes. A word we do not know never blocks a route.
    var st = String(row.status || '').toUpperCase();
    if (st === 'OPEN' || st === 'OPERATING' || st === 'RUNNING') return { code: 'open', text: row.end_time ? tr('Running until {time}', { time: row.end_time }) : tr('Running'), note: note };
    if (st === 'SUSPENDED') return { code: 'off', text: tr('Not running'), note: note };
    if (st === 'STANDBY' || st === 'HOLD' || st === 'PREPARING') return { code: 'wait', text: row.start_time ? tr('On standby, not moving yet (due {time})', { time: row.start_time }) : tr('On standby, not moving yet'), note: note };
    if (st === 'TODAY_CLOSED' || st === 'CLOSED') {
      if (inHours(row)) return { code: 'closed', text: tr('Closed today'), note: note };
      return { code: 'night', text: row.start_time ? tr('Closed for the day, opens {time}', { time: row.start_time }) : tr('Closed for the day'), note: note };
    }
    return { code: 'unknown', text: '' };
  }
  /* Works out which lifts the way-finder must avoid, and today's notes on runs. */
  function recheck(previous) {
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
    var changed = previous === undefined || liveSignature() !== previous;
    if (changed) checkLiftTops();
    return changed;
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
    if (!S.useLive || !S.data || S.liveLoading || document.visibilityState === 'hidden') return;
    S.liveLoading = true;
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
      var areaDiffs = S.data.areas.map(function (a) { return a.diff; });
      if (got) S.live = { ok: true, at: Date.now(), lifts: Object.assign({}, S.live.lifts, lifts), runs: Object.assign({}, S.live.runs, runs) };
      S.liveLoading = false;
      var changed = recheck(before);
      if (changed || S.data.areas.some(function (a, i) { return a.diff !== areaDiffs[i]; })) refresh();
      emit('live', S.live);
      if (S.view === 'lifts') updateLiftBoard();
      if (changed) {
        updateStatus();
        if (S.route && goTo(S.route.goal, true)) toast(tr('Lift status changed: your way was worked out again.'));
      }
    });
  }
  function liveLine() {
    if (!S.useLive) return tr('Live lift status is switched off in settings.');
    if (!liveOn() && S.liveLoading) return tr('Checking live lift status\u2026');
    if (!liveOn()) return tr('Live lift status is not available right now, so every lift is treated as running. Check the lift boards.');
    var d = new Date(S.live.at), mm = d.getMinutes();
    return tr('Lift status: Niseko United feed, checked {time}.', { time: d.getHours() + ':' + (mm < 10 ? '0' : '') + mm });
  }
  setInterval(fetchLive, 4 * 60000);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && Date.now() - S.live.at > 2 * 60000) fetchLive();
  });

  /* ------------------------------------------------------------------ map */
  var map;
  try {
    var probe = document.createElement('canvas');
    if (!(probe.getContext('webgl2') || probe.getContext('webgl'))) throw new Error('no WebGL');
  } catch (e) { location.replace('classic/'); return; }
  map = new maplibregl.Map({
    container: 'map',
    style: {
      version: 8,
      glyphs: BASE + 'fonts/{fontstack}/{range}.pbf',
      sources: {
        photo: { type: 'raster', tiles: ['https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg'], tileSize: 256, minzoom: 14, maxzoom: 18, attribution: 'Photo: GSI Japan' },
        street: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '&copy; OpenStreetMap contributors' }
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#f1efe8' } },
        { id: 'photo', type: 'raster', source: 'photo', layout: { visibility: 'none' }, paint: { 'raster-saturation': -0.72, 'raster-contrast': 0.12, 'raster-brightness-min': 0.3, 'raster-brightness-max': 1, 'raster-fade-duration': 120 } },
        { id: 'street', type: 'raster', source: 'street', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 120 } }
      ]
    },
    center: [140.693, 42.862], zoom: 13.1, bearing: S.tilt ? 298 : 0, pitch: S.tilt ? 52 : 0,
    minZoom: 10.5, maxZoom: 18.5, maxPitch: 68,
    pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    fadeDuration: 150,
    maxBounds: [[140.40, 42.70], [140.92, 43.02]],
    attributionControl: false,
    // Chinese and Japanese characters on the map come from the phone's own fonts; ask for the simplified Chinese ones
    localIdeographFontFamily: "'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Microsoft YaHei', sans-serif"
  });
  window.__map = map;
  map.once('load', function () { var at = document.querySelector('.maplibregl-ctrl-attrib'); if (at) { at.classList.remove('maplibregl-compact-show'); at.removeAttribute('open'); } });
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: 'Runs: &copy; OpenStreetMap contributors &middot; heights: GSI Japan &middot; unofficial' }), 'top-right');
  map.on('error', function (e) { if (window.console) console.warn('map', e && e.error && e.error.message); });

  var EMPTY = { type: 'FeatureCollection', features: [] };
  /* Only places that belong on a ski map (17 Dec, Charlie: "remove all of the places, ex restaurants, irrelevant to the
     ski locations such as restaurants in Hirafu. Cafes or restaurants on the mountain can be included; don't include
     any off the mountain except important places like bathrooms, ticketing booths"). A cafe or restaurant shows only
     when it is on the slopes: within 150 m of a run or lift and at least 100 m above the lowest lift of its resort.
     So the huts up the hill stay and every village and base-lodge restaurant goes, at all four resorts (16 Dec it
     was only a box round Hirafu town). Toilets, ski patrol and ticket counters always show. Search still finds
     any place by its name. */
  var resortBase = null;
  function onSlopes(lat, lon, ele) {
    if (!S.net) return false;
    var d = S.data;
    if (!resortBase) {
      resortBase = {};
      d.lifts.forEach(function (l) { if (!(l.resort in resortBase) || l.bottomEle < resortBase[l.resort]) resortBase[l.resort] = l.bottomEle; });
    }
    var loc = R.locate(S.net, lat, lon);
    if (!(Math.min(loc.runDist, loc.liftDist) <= 150)) return false;
    var res = null, bd = Infinity;          // its resort: the one with the nearest lift station
    d.lifts.forEach(function (l) {
      [l.pts[0], l.pts[l.pts.length - 1]].forEach(function (q) { var dd = R.dist(lat, lon, q[0], q[1]); if (dd < bd) { bd = dd; res = l.resort; } });
    });
    if (ele == null) { var nn = R.nearestNode(S.net, lat, lon, 150); ele = nn ? d.graph.nodes[nn.node][2] : null; }
    return res !== null && ele != null && ele >= resortBase[res] + 100;
  }
  function lonlat(pts) { return pts.map(function (p) { return [p[1], p[0]]; }); }
  function zoomW(k, a, b, c, d) {
    return ['interpolate', ['linear'], ['zoom'], 11, ['*', k, a], 13, ['*', k, b], 15, ['*', k, c], 17, ['*', k, d]];
  }
  var OK = ['==', ['get', 'ok'], 1];

  function addArrow() {
    var c = document.createElement('canvas'), n = 40;
    c.width = n; c.height = n;
    var x = c.getContext('2d');
    x.lineWidth = 7; x.lineCap = 'round'; x.lineJoin = 'round'; x.strokeStyle = '#ffffff';
    x.beginPath(); x.moveTo(13, 9); x.lineTo(27, 20); x.lineTo(13, 31); x.stroke();
    map.addImage('arrow', x.getImageData(0, 0, n, n), { pixelRatio: 2 });
  }

  /* A small tile of snow-tipped trees, repeated to fill the forests in the Trail map look. */
  function addTrees() {
    var c = document.createElement('canvas'), n = 48;
    c.width = n; c.height = n;
    var x = c.getContext('2d');
    [[6, 7, 1.7], [22, 4, 1.3], [38, 9, 1.8], [14, 19, 1.4], [30, 22, 1.7], [44, 26, 1.3], [5, 33, 1.5], [20, 36, 1.8], [36, 38, 1.4], [12, 45, 1.3], [28, 46, 1.6], [43, 44, 1.5]].forEach(function (t) {
      x.fillStyle = 'rgba(255,255,255,0.78)';
      x.beginPath(); x.arc(t[0], t[1], t[2], 0, Math.PI * 2); x.fill();
    });
    map.addImage('trees', x.getImageData(0, 0, n, n), { pixelRatio: 2 });
    var p = document.createElement('canvas');
    p.width = 28; p.height = 28;
    var y = p.getContext('2d');
    y.fillStyle = '#1c1b19'; y.strokeStyle = '#ffffff'; y.lineWidth = 3; y.lineJoin = 'round';
    y.beginPath(); y.moveTo(14, 4); y.lineTo(25, 23); y.lineTo(3, 23); y.closePath(); y.stroke(); y.fill();
    map.addImage('peak', y.getImageData(0, 0, 28, 28), { pixelRatio: 2 });
  }
  /* Scenery for the Trail map look: forests, water, buildings and named places, all from real map data. */
  function loadScene() {
    fetch('scene.json').then(function (r) { return r.json(); }).then(function (sc) {
      function polys(list) {
        return { type: 'FeatureCollection', features: list.map(function (rings) { return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: rings } }; }) };
      }
      S.scene = sc;
      map.getSource('forest').setData(polys(sc.forest));
      map.getSource('water').setData(polys(sc.water));
      map.getSource('streams').setData({ type: 'FeatureCollection', features: sc.streams.map(function (w) {
        return { type: 'Feature', properties: { big: w.big ? 1 : 0 }, geometry: { type: 'LineString', coordinates: w.pts } };
      }) });
      map.getSource('buildings').setData({ type: 'FeatureCollection', features: sc.buildings.map(function (b) {
        return { type: 'Feature', properties: { h: b.h }, geometry: { type: 'Polygon', coordinates: [b.ring] } };
      }) });
      var mine = {};
      S.data.places.forEach(function (p) { mine[norm(p.name)] = 1; });
      map.getSource('pois').setData({ type: 'FeatureCollection', features: sc.pois.filter(function (p) { return !(p.k === 'food' && (mine[norm(p.n)] || !onSlopes(p.p[1], p.p[0], null))); }).map(function (p) {
        return { type: 'Feature', properties: { kind: p.k, name: clean(p.n) }, geometry: { type: 'Point', coordinates: p.p } };
      }) });
      // street-block names ("Niseko-Hirafu-1-jo 3-chome") mean nothing on skis
      map.getSource('towns').setData({ type: 'FeatureCollection', features: sc.towns.filter(function (t) { return !/-jo\b|chome|条|丁目/i.test(t.n); }).map(function (t) {
        return { type: 'Feature', properties: { name: clean(t.n), big: t.big ? 1 : 0 }, geometry: { type: 'Point', coordinates: t.p } };
      }) });
      map.getSource('peaks').setData({ type: 'FeatureCollection', features: sc.peaks.map(function (t) {
        return { type: 'Feature', properties: { name: clean(t.n) + (t.e ? '\n' + tr('{n} m', { n: t.e }) : '') }, geometry: { type: 'Point', coordinates: t.p } };
      }) });
    }).catch(function () { /* the map still works without scenery */ });
  }

  function addLayers() {
    var d = S.data, font = ['Noto Sans Medium'];
    addArrow();
    addTrees();
    var dem = { type: 'raster-dem', tiles: [BASE + 'terrain/{z}/{x}/{y}.png'], tileSize: 256, minzoom: 11, maxzoom: 13, encoding: 'terrarium', bounds: [140.50, 42.76, 140.82, 42.96] };
    map.addSource('dem', dem);
    map.addSource('dem-shade', dem);
    map.addLayer({ id: 'shade', type: 'hillshade', source: 'dem-shade',
      paint: { 'hillshade-exaggeration': 0.42, 'hillshade-shadow-color': '#4d483c', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#7d786a' } }, 'photo');
    map.addLayer({ id: 'shade-top', type: 'hillshade', source: 'dem-shade', layout: { visibility: 'none' },
      paint: { 'hillshade-exaggeration': 0.3, 'hillshade-shadow-color': '#4d483c', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#7d786a' } });

    // Scenery is cut into map tiles only down to zoom 14 (buildings 15) and simply enlarged beyond that: the same look
    // close up, less work each time you zoom in (17 Dec: a pinch zoom over Hirafu town, computer slowed 10 times, had
    // 0 slow frames in 8 tries this way against 7 in 6 before). Runs, lifts, the route and you keep full detail.
    var DETAIL = { roads: 14, areas: 14, forest: 14, water: 14, streams: 14, buildings: 15, pois: 14, towns: 14, peaks: 14 };
    ['roads', 'areas', 'acc', 'route', 'runs', 'lifts', 'liftpts', 'places', 'resorts', 'forest', 'water', 'streams', 'buildings', 'pois', 'towns', 'peaks'].forEach(function (id) {
      map.addSource(id, DETAIL[id] ? { type: 'geojson', data: EMPTY, maxzoom: DETAIL[id] } : { type: 'geojson', data: EMPTY });
    });

    var SCENE_OFF = { visibility: 'none' };
    map.addLayer({ id: 'water', type: 'fill', source: 'water', layout: SCENE_OFF, paint: { 'fill-color': '#9fc3e6' } });
    map.addLayer({ id: 'streams', type: 'line', source: 'streams', layout: { visibility: 'none', 'line-cap': 'round' },
      paint: { 'line-color': '#9fc3e6', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['==', ['get', 'big'], 1], 2, 0.6], 16, ['case', ['==', ['get', 'big'], 1], 7, 2.2]] } });
    map.addLayer({ id: 'forest', type: 'fill', source: 'forest', layout: SCENE_OFF, paint: { 'fill-color': '#4c7f6c', 'fill-opacity': 0.86 } });
    map.addLayer({ id: 'forest-trees', type: 'fill', source: 'forest', minzoom: 11.5, layout: SCENE_OFF, paint: { 'fill-pattern': 'trees', 'fill-opacity': 0.9 } });
    map.addLayer({ id: 'roads-case', type: 'line', source: 'roads', layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#a39c8e', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, ['case', ['==', ['get', 'major'], 1], 2, 1], 17, ['case', ['==', ['get', 'major'], 1], 13, 8]] } });
    map.addLayer({ id: 'roads', type: 'line', source: 'roads', layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#fbfaf7', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, ['case', ['==', ['get', 'major'], 1], 1.2, 0.5], 17, ['case', ['==', ['get', 'major'], 1], 10.5, 6]] } });
    // pistes read as white swaths cut through the trees, about 46 m wide on the ground
    map.addLayer({ id: 'areas-snow', type: 'fill', source: 'areas', layout: SCENE_OFF, paint: { 'fill-color': '#ffffff', 'fill-opacity': 0.96 } });
    map.addLayer({ id: 'runs-snow', type: 'line', source: 'runs', layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-opacity': 0.96, 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 10, 0.82, 20, 840] } });
    map.addLayer({ id: 'areas', type: 'fill', source: 'areas', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.2 } });
    map.addLayer({ id: 'acc-fill', type: 'fill', source: 'acc', paint: { 'fill-color': '#1f6fe0', 'fill-opacity': 0.12 } });
    map.addLayer({ id: 'acc-line', type: 'line', source: 'acc', paint: { 'line-color': '#1f6fe0', 'line-width': 1, 'line-opacity': 0.6 } });

    map.addLayer({ id: 'route-halo', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['case', ['==', ['get', 'above'], 1], ROUTE_ABOVE, ['==', ['get', 'kind'], 'lift'], ROUTE_LIFT, ['==', ['get', 'kind'], 'walk'], ROUTE_WALK, ROUTE_SKI], 'line-opacity': 0.6,
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 9, 14, 17, 17, 28] } });

    var kOk = ['case', OK, 1, 0.55];
    var kCase = ['case', ['all', OK, ['==', ['get', 'closed'], 0]], 1, 0];
    map.addLayer({ id: 'runs-casing', type: 'line', source: 'runs', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-opacity': 0.95, 'line-width': zoomW(kCase, 3.2, 5.6, 9, 14) } });
    map.addLayer({ id: 'runs-line', type: 'line', source: 'runs', filter: ['==', ['get', 'dash'], 0], layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-opacity': ['case', OK, 1, 0.8], 'line-width': zoomW(kOk, 1.6, 3.2, 5.6, 9.5) } });
    map.addLayer({ id: 'runs-dash', type: 'line', source: 'runs', filter: ['==', ['get', 'dash'], 1],
      paint: { 'line-color': ['get', 'color'], 'line-opacity': ['case', ['==', ['get', 'closed'], 1], 0.5, ['case', OK, 1, 0.8]],
        'line-width': zoomW(kOk, 1.6, 3.2, 5.6, 9.5), 'line-dasharray': [1.6, 1.3] } });
    map.addLayer({ id: 'runs-arrows', type: 'symbol', source: 'runs', minzoom: 12.2, filter: ['all', OK, ['==', ['get', 'closed'], 0]],
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 95, 'icon-image': 'arrow',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 13.2, 0.42, 16, 0.8],
        'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map' } });

    map.addLayer({ id: 'lifts-casing', type: 'line', source: 'lifts', filter: ['==', ['get', 'closed'], 0],
      paint: { 'line-color': '#ffffff', 'line-opacity': 0.85, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 2.4, 14, 5, 17, 8] } });
    map.addLayer({ id: 'lifts-line', type: 'line', source: 'lifts', filter: ['==', ['get', 'closed'], 0],
      paint: { 'line-color': LIFT_COLOR, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['*', ['get', 'w'], 1], 14, ['*', ['get', 'w'], 2.2], 17, ['*', ['get', 'w'], 3.6]] } });
    map.addLayer({ id: 'lifts-off', type: 'line', source: 'lifts', filter: ['==', ['get', 'closed'], 1],
      paint: { 'line-color': LIFT_COLOR, 'line-opacity': 0.55, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1, 14, 2, 17, 3.2], 'line-dasharray': [1.2, 2.2] } });
    map.addLayer({ id: 'lift-ends', type: 'circle', source: 'liftpts',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['==', ['get', 'trap'], 1], 3.2, 2.2], 14, ['case', ['==', ['get', 'trap'], 1], 6.5, 4.6], 17, 8],
        'circle-color': ['case', ['==', ['get', 'trap'], 1], '#e02b30', ['==', ['get', 'end'], 'b'], LIFT_COLOR, '#ffffff'],
        'circle-stroke-color': ['case', ['==', ['get', 'trap'], 1], '#ffffff', ['==', ['get', 'end'], 'b'], '#ffffff', LIFT_COLOR],
        'circle-stroke-width': 2, 'circle-pitch-alignment': 'map'
      } });

    map.addLayer({ id: 'route-dots', type: 'line', source: 'route', layout: { 'line-cap': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 2, 16, 3.4], 'line-dasharray': [0.1, 2.6] } });
    // the step numbers, the same as in the list of steps (16 Dec)
    map.addSource('routepts', { type: 'geojson', data: EMPTY });
    map.addLayer({ id: 'route-num-bg', type: 'circle', source: 'routepts',
      paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 7, 15, 11], 'circle-color': ['case', ['==', ['get', 'above'], 1], ROUTE_ABOVE, ['==', ['get', 'kind'], 'lift'], ROUTE_LIFT, ['==', ['get', 'kind'], 'walk'], ROUTE_WALK, ROUTE_SKI],
        'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2, 'circle-pitch-alignment': 'map' } });
    map.addLayer({ id: 'route-num', type: 'symbol', source: 'routepts',
      layout: { 'text-field': ['to-string', ['get', 'n']], 'text-font': ['Noto Sans Medium'], 'text-size': ['interpolate', ['linear'], ['zoom'], 11, 9, 15, 13], 'text-allow-overlap': true, 'text-ignore-placement': true },
      paint: { 'text-color': '#ffffff' } });

    map.addLayer({ id: 'buildings', type: 'fill-extrusion', source: 'buildings', minzoom: 12, layout: SCENE_OFF,
      paint: { 'fill-extrusion-color': '#e7dfd0', 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-base': 0, 'fill-extrusion-opacity': 0.96 } });
    var kindColor = ['match', ['get', 'kind'], 'stay', '#6b4fa3', 'food', '#b45309', '#0f766e'];
    // Layers start at the zoom where they show. A see-through label below that is still placed and collided on every
    // frame of a turn (Mapbox: rotation re-places labels), which cost time for nothing (16 Dec evening)
    map.addLayer({ id: 'pois-dot', type: 'circle', source: 'pois', minzoom: 14.9,
      paint: { 'circle-radius': 3.6, 'circle-color': kindColor, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5 } });
    map.addLayer({ id: 'towns-small', type: 'symbol', source: 'towns', minzoom: 15.6, filter: ['==', ['get', 'big'], 0],
      layout: { 'text-field': ['get', 'name'], 'text-font': font, 'text-size': 10.5, 'text-letter-spacing': 0.05, 'text-max-width': 9 },
      paint: { 'text-color': '#7a756a', 'text-halo-color': '#ffffff', 'text-halo-width': 1.6, 'text-opacity': 0.9 } });
    map.addLayer({ id: 'pois-label', type: 'symbol', source: 'pois', minzoom: 15.2,
      layout: { 'text-field': ['get', 'name'], 'text-font': font, 'text-size': 11.5, 'text-anchor': 'top', 'text-offset': [0, 0.5], 'text-max-width': 8, 'text-optional': true, 'text-padding': 4 },
      paint: { 'text-color': kindColor, 'text-halo-color': '#ffffff', 'text-halo-width': 2 } });
    map.addLayer({ id: 'runs-label', type: 'symbol', source: 'runs', minzoom: 12, filter: ['!=', ['get', 'name'], ''],
      layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': font, 'symbol-spacing': 240, 'text-max-angle': 45,
        'text-size': ['interpolate', ['linear'], ['zoom'], 12.8, 11.5, 16, 16], 'text-offset': [0, -1.05], 'text-letter-spacing': 0.02, 'text-padding': 3 },
      paint: { 'text-color': ['get', 'tcolor'], 'text-halo-color': '#ffffff', 'text-halo-width': 2.2, 'text-opacity': ['case', OK, 1, 0.78] } });
    map.addLayer({ id: 'lifts-label', type: 'symbol', source: 'lifts', minzoom: 12,
      layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Italic'], 'symbol-spacing': 320, 'text-max-angle': 45,
        'text-size': ['interpolate', ['linear'], ['zoom'], 12.4, 11, 16, 15], 'text-offset': [0, 1.05], 'text-padding': 3 },
      paint: { 'text-color': '#1b2750', 'text-halo-color': '#ffffff', 'text-halo-width': 2.2, 'text-opacity': ['case', ['==', ['get', 'closed'], 1], 0.6, 1] } });
    map.addLayer({ id: 'towns-big', type: 'symbol', source: 'towns', minzoom: 11, maxzoom: 15.5, filter: ['==', ['get', 'big'], 1],
      layout: { 'text-field': ['get', 'name'], 'text-font': font, 'text-size': 13, 'text-transform': 'uppercase', 'text-letter-spacing': 0.1 },
      paint: { 'text-color': '#3a362f', 'text-halo-color': '#ffffff', 'text-halo-width': 2.2 } });
    map.addLayer({ id: 'peaks', type: 'symbol', source: 'peaks', minzoom: 11,
      layout: { 'icon-image': 'peak', 'icon-size': 0.9, 'icon-allow-overlap': true, 'text-field': ['get', 'name'], 'text-font': font, 'text-size': 12.5, 'text-anchor': 'top', 'text-offset': [0, 0.7], 'text-optional': true },
      paint: { 'text-color': '#1c1b19', 'text-halo-color': '#ffffff', 'text-halo-width': 2.2 } });
    map.addLayer({ id: 'places-dot', type: 'circle', source: 'places', minzoom: 14.2,
      paint: { 'circle-radius': 4.2, 'circle-color': ['match', ['get', 'kind'], 'toilets', '#1f6fe0', 'firstaid', '#e5343a', 'ticket', '#2f55b5', '#b45309'], 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.8,
        'circle-opacity': 1, 'circle-stroke-opacity': 1 } });
    map.addLayer({ id: 'places-label', type: 'symbol', source: 'places', minzoom: 15.5,
      layout: { 'text-field': ['get', 'label'], 'text-font': font, 'text-size': 12, 'text-anchor': 'top', 'text-offset': [0, 0.55], 'text-max-width': 8, 'text-optional': true },
      paint: { 'text-color': '#1c1b19', 'text-halo-color': '#fffdf8', 'text-halo-width': 2 } });
    map.addLayer({ id: 'resorts-label', type: 'symbol', source: 'resorts', maxzoom: 13.2,
      layout: { 'text-field': ['get', 'name'], 'text-font': font, 'text-size': 15, 'text-transform': 'uppercase', 'text-letter-spacing': 0.14, 'text-allow-overlap': true },
      paint: { 'text-color': '#1c1b19', 'text-halo-color': '#ffffff', 'text-halo-width': 2.4 } });

    // things that never change
    d.runs.forEach(function (r) { r.coords = lonlat(r.pts); });
    d.areas.forEach(function (a) { a.coords = lonlat(a.ring); });
    d.lifts.forEach(function (l) { l.coords = lonlat(l.pts); });
    map.getSource('roads').setData({ type: 'FeatureCollection', features: d.roads.map(function (r) {
      return { type: 'Feature', properties: { major: r.major ? 1 : 0 }, geometry: { type: 'LineString', coordinates: lonlat(r.pts) } };
    }) });
    map.getSource('places').setData({ type: 'FeatureCollection', features: d.places.filter(function (p) { return (p.kind === 'food' && onSlopes(p.lat, p.lon, p.ele)) || p.kind === 'toilets' || p.kind === 'firstaid' || p.kind === 'ticket'; }).map(function (p) {
      return { type: 'Feature', properties: { kind: p.kind, label: p.kind === 'toilets' ? tr('WC') : p.kind === 'firstaid' ? tr('Ski patrol') : p.kind === 'ticket' ? tr('Lift tickets') : clean(p.name) }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } };
    }) });
    var resorts = {};
    d.lifts.forEach(function (l) {
      var r = resorts[l.resort] = resorts[l.resort] || { lat: 0, lon: 0, n: 0 };
      l.pts.forEach(function (p) { r.lat += p[0]; r.lon += p[1]; r.n++; });
    });
    map.getSource('resorts').setData({ type: 'FeatureCollection', features: Object.keys(resorts).map(function (name) {
      var r = resorts[name];
      return { type: 'Feature', properties: { name: name === 'Moiwa' ? tr('Moiwa (other ticket)') : resName(name) }, geometry: { type: 'Point', coordinates: [r.lon / r.n, r.lat / r.n] } };
    }) });
    S.ready = true;
    loadScene();
    applyLook();
    applyTilt(true);
    refresh();
    drawHome();
    if (S.pos) setPos(S.pos);
    if (S.route) drawRoute();
  }

  /* Redraw everything whose look depends on your level, closures or today's notes. */
  function refresh() {
    if (!S.ready) return;
    var d = S.data;
    map.getSource('runs').setData({ type: 'FeatureCollection', features: d.runs.map(function (r, i) {
      var closed = S.closed.runs[r.id] ? 1 : 0;
      return { type: 'Feature', properties: { i: i, name: clean(r.name), color: COLOR[r.diff], tcolor: TEXT[r.diff], ok: r.diff <= S.level ? 1 : 0, closed: closed, dash: closed || r.diff === 3 ? 1 : 0 },
        geometry: { type: 'LineString', coordinates: r.coords } };
    }) });
    map.getSource('areas').setData({ type: 'FeatureCollection', features: d.areas.map(function (a) {
      return { type: 'Feature', properties: { color: COLOR[a.diff] }, geometry: { type: 'Polygon', coordinates: [a.coords] } };
    }) });
    var ends = [];
    map.getSource('lifts').setData({ type: 'FeatureCollection', features: d.lifts.map(function (l, i) {
      var closed = S.blockedLifts && S.blockedLifts[l.id] ? 1 : 0, trap = S.liftSafe && S.liftSafe[i] && !S.liftSafe[i].ok ? 1 : 0;
      ends.push({ type: 'Feature', properties: { end: 'b', trap: 0 }, geometry: { type: 'Point', coordinates: l.coords[0] } });
      ends.push({ type: 'Feature', properties: { end: 't', trap: trap }, geometry: { type: 'Point', coordinates: l.coords[l.coords.length - 1] } });
      var kind = l.type === 'gondola' || l.type === 'mixed_lift' || l.type === 'cable_car' ? 'gondola' : l.type === 'magic_carpet' ? 'carpet' : 'chair';
      return { type: 'Feature', properties: { name: clean(l.name), closed: closed, kind: kind, w: kind === 'gondola' ? 1.5 : 1 },
        geometry: { type: 'LineString', coordinates: l.coords } };
    }) });
    map.getSource('liftpts').setData({ type: 'FeatureCollection', features: ends });
  }

  /* The calm look: pale ground, thin lines, bold lift names. One place for all its numbers. */
  function restyle() {
    var k = ['case', OK, 1, 0.6];
    var kc = ['case', ['all', OK, ['==', ['get', 'closed'], 0]], 1, 0];
    var trap = ['==', ['get', 'trap'], 1];
    map.setPaintProperty('runs-line', 'line-width', zoomW(k, 1.2, 2.2, 3.4, 5.6));
    map.setPaintProperty('runs-dash', 'line-width', zoomW(k, 1.2, 2.2, 3.4, 5.6));
    map.setPaintProperty('runs-casing', 'line-width', zoomW(kc, 2.4, 3.8, 5.6, 8.6));
    map.setPaintProperty('runs-snow', 'line-width', ['interpolate', ['exponential', 2], ['zoom'], 10, 0.34, 20, 350]);
    map.setPaintProperty('runs-snow', 'line-opacity', 0.85);
    map.setLayoutProperty('runs-arrows', 'icon-size', ['interpolate', ['linear'], ['zoom'], 13.2, 0.3, 16, 0.55]);
    map.setLayoutProperty('runs-arrows', 'symbol-spacing', 110);
    map.setLayoutProperty('runs-label', 'text-size', ['interpolate', ['linear'], ['zoom'], 12.8, 10.5, 16, 14]);
    map.setPaintProperty('lifts-line', 'line-width', ['interpolate', ['linear'], ['zoom'], 11, ['*', ['get', 'w'], 0.8], 14, ['*', ['get', 'w'], 1.5], 17, ['*', ['get', 'w'], 2.4]]);
    map.setPaintProperty('lifts-casing', 'line-width', ['interpolate', ['linear'], ['zoom'], 11, 1.8, 14, 3.4, 17, 5.2]);
    map.setLayoutProperty('lifts-label', 'text-font', ['Noto Sans Medium']);
    map.setLayoutProperty('lifts-label', 'text-transform', 'uppercase');
    map.setLayoutProperty('lifts-label', 'text-letter-spacing', 0.06);
    map.setLayoutProperty('lifts-label', 'text-size', ['interpolate', ['linear'], ['zoom'], 12, 9.5, 16, 13]);
    map.setPaintProperty('lifts-label', 'text-color', '#24468f');
    map.setPaintProperty('lift-ends', 'circle-radius', ['interpolate', ['linear'], ['zoom'], 11, ['case', trap, 2.6, 1.6], 14, ['case', trap, 5, 3.2], 17, 6]);
    map.setPaintProperty('forest', 'fill-color', '#cde2da');
    map.setPaintProperty('forest', 'fill-opacity', 1);
    map.setPaintProperty('forest-trees', 'fill-opacity', 0.85);
    map.setPaintProperty('water', 'fill-color', '#a6d0ee');
    map.setPaintProperty('streams', 'line-color', '#a6d0ee');
    map.setPaintProperty('roads-case', 'line-color', '#c3ccd4');
    map.setPaintProperty('roads-case', 'line-width', ['interpolate', ['linear'], ['zoom'], 12, 0.8, 17, ['case', ['==', ['get', 'major'], 1], 6.6, 3.8]]);
    map.setPaintProperty('roads', 'line-color', '#ffffff');
    map.setPaintProperty('roads', 'line-width', ['interpolate', ['linear'], ['zoom'], 12, 0.4, 17, ['case', ['==', ['get', 'major'], 1], 5, 2.6]]);
    map.setPaintProperty('buildings', 'fill-extrusion-color', '#d3d9df');
    map.setPaintProperty('buildings', 'fill-extrusion-opacity', 0.92);
    map.setPaintProperty('areas-snow', 'fill-opacity', 0.92);
    map.addSource('contours', { type: 'geojson', data: EMPTY, maxzoom: 14 });
    map.addLayer({ id: 'contours', type: 'line', source: 'contours', layout: { visibility: 'none' },
      paint: { 'line-color': '#9fbcc0', 'line-opacity': 0.75,
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['==', ['get', 'main'], 1], 0.7, 0.3], 14, ['case', ['==', ['get', 'main'], 1], 1.2, 0.6], 17, ['case', ['==', ['get', 'main'], 1], 1.8, 1]] } }, 'roads-case');
    map.addSource('slope', { type: 'raster', tiles: [BASE + 'slope/{z}/{x}/{y}.png'], tileSize: 256, minzoom: 12, maxzoom: 14, bounds: [140.60, 42.82, 140.72, 42.90] });
    map.addLayer({ id: 'slope', type: 'raster', source: 'slope', layout: { visibility: S.steep ? 'visible' : 'none' },
      paint: { 'raster-opacity': 0.9, 'raster-resampling': 'linear', 'raster-fade-duration': 150 } }, 'roads-case');
    fetch('slope/legend.json').then(function (r) { return r.json(); }).then(function (j) { S.slopeBands = j.bands; }).catch(function () { /* the key just stays hidden */ });
    fetch('contours.json').then(function (r) { return r.json(); }).then(function (lines) {
      map.getSource('contours').setData({ type: 'FeatureCollection', features: lines.map(function (l) {
        return { type: 'Feature', properties: { main: l.e % 250 === 0 ? 1 : 0 }, geometry: { type: 'LineString', coordinates: l.pts } };
      }) });
    }).catch(function () { /* contours are decoration */ });
  }
  /* Facility pictograms on the map, once the icon set has loaded. Until then the plain dots stay. */
  function mapIcons() {
    if (!window.SkiIcons || !SkiIcons.image || map.getLayer('places-icon')) return;
    var want = [['food', '#20232a'], ['wc', '#20232a'], ['firstaid', '#e5343a'], ['ticket', '#2f55b5'], ['gondola', LIFT_COLOR], ['chairlift', LIFT_COLOR]];
    Promise.all(want.map(function (w) { return SkiIcons.image(w[0], { size: 44, bg: w[1], fg: '#ffffff' }); })).then(function (imgs) {
      imgs.forEach(function (img, i) { if (!map.hasImage('pin-' + want[i][0])) map.addImage('pin-' + want[i][0], img, { pixelRatio: 2 }); });
      // which kind of lift each line is: a gondola cabin or a chair, a few times along the line (16 Dec)
      if (!map.getLayer('lifts-icon')) map.addLayer({ id: 'lifts-icon', type: 'symbol', source: 'lifts', minzoom: 12.4, filter: ['!=', ['get', 'kind'], 'carpet'],
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 260, 'icon-image': ['match', ['get', 'kind'], 'gondola', 'pin-gondola', 'pin-chairlift'],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 12.4, 0.36, 16, 0.55], 'icon-rotation-alignment': 'viewport', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
        paint: { 'icon-opacity': ['case', ['==', ['get', 'closed'], 1], 0.5, 1] } }, 'lifts-label');
      map.addLayer({ id: 'places-icon', type: 'symbol', source: 'places', minzoom: 12.6,
        layout: { 'icon-image': ['match', ['get', 'kind'], 'toilets', 'pin-wc', 'firstaid', 'pin-firstaid', 'ticket', 'pin-ticket', 'pin-food'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 13, 0.4, 16, 0.6], 'icon-allow-overlap': true, 'icon-ignore-placement': true },
        paint: { 'icon-opacity': ['step', ['zoom'], 0, 13.6, ['case', ['==', ['get', 'kind'], 'food'], 0, 1], 14.5, 1] } }, 'places-label');   // food huts from zoom 14.5
      show('places-dot', false);
      map.setLayoutProperty('places-label', 'text-field', ['match', ['get', 'kind'], ['food', 'ticket'], ['get', 'label'], '']);
      map.setLayoutProperty('places-label', 'text-offset', [0, 0.9]);
    }).catch(function () { /* dots are fine */ });
  }

  function show(id, on) { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); }
  function applyPlaces() {
    var kinds = ['food'];
    if (S.showStay) kinds.push('stay');
    if (S.showShop) kinds.push('shop');
    var f = ['in', ['get', 'kind'], ['literal', kinds]];
    if (map.getLayer('pois-dot')) map.setFilter('pois-dot', f);
    if (map.getLayer('pois-label')) map.setFilter('pois-label', f);
  }
  function applyLook() {
    if (!S.ready) return;
    var trail = S.look !== 'photo' && S.look !== 'street';
    show('photo', S.look === 'photo');
    show('street', S.look === 'street');
    show('shade-top', S.look === 'street');
    ['water', 'streams', 'forest', 'forest-trees', 'contours', 'roads-case', 'roads', 'areas-snow', 'runs-snow', 'buildings'].forEach(function (id) { show(id, trail); });
    map.setPaintProperty('bg', 'background-color', trail ? '#f2f7f7' : '#f1efe8');
    map.setPaintProperty('shade', 'hillshade-shadow-color', trail ? '#5f8ba3' : '#4d483c');
    map.setPaintProperty('shade', 'hillshade-accent-color', trail ? '#a7c3cf' : '#7d786a');
    map.setPaintProperty('shade', 'hillshade-exaggeration', trail ? 0.4 : 0.42);
    emit('look', S.look);
    map.setPaintProperty('areas', 'fill-opacity', S.look === 'photo' ? 0.26 : 0.14);
  }
  function summitBearing(lat, lon) {
    if (R.dist(lat, lon, SUMMIT.lat, SUMMIT.lon) < 500) return map.getBearing();
    return R.bearing(lat, lon, SUMMIT.lat, SUMMIT.lon);
  }
  /* Flat is the everyday view. 3D tilts the same map over real ground. Uphill is at the top in both. */
  function applyTilt(instant) {
    if (!S.ready) return;
    $('btn-view').textContent = S.tilt ? '2D' : '3D';
    try { map.setTerrain(S.tilt ? { source: 'dem', exaggeration: 1.25 } : null); } catch (e) { /* older phones: stay flat */ }
    var c = map.getCenter();
    var nb = navBearing();
    var bearing = nb !== null && S.follow ? nb : !navigating() && S.follow === 'compass' && S.heading !== null ? S.heading : summitBearing(c.lat, c.lng);
    var cam = { pitch: S.tilt ? 50 : 0, bearing: bearing, duration: instant ? 0 : 420 };
    map.easeTo(cam);
  }

  /* ------------------------------------------------------------------ you */
  function el(cls, html) { var e = document.createElement('div'); e.className = cls; e.innerHTML = html || ''; return e; }
  var meEl = el('me', '<div class="cone"></div><div class="dot"></div>');
  var me = new maplibregl.Marker({ element: meEl, rotationAlignment: 'map', pitchAlignment: 'map', subpixelPositioning: true });
  var meOn = false;
  var accuracyFix = null, cameraFix = null, markerHeading = null, dotFix = null, lastSaved = 0, lastSeen = null;
  /* Steadier dot and compass (js/motion.js, 16 Dec): every GPS reading is smoothed, the dot sits on the cable while
     you ride a lift, the run name holds through a wobble, and the dot, arrow and map move every screen frame. */
  var MO = window.SkiMotion, smoother = new MO.Smoother(), runHold = new MO.RunHold(), headingF = new MO.Heading(), liftLock = null;
  var wayUp = new MO.WayUp();      // while navigating: the way ahead at the top of the map (17 Dec)
  var shown = null, tween = null, anim = 0, userTouch = false, camBusyUntil = 0, hasHeadingCls = null, lastCalTip = 0, lookAgain = 0;
  var pins = {};
  function pin(kind, lat, lon) {
    if (pins[kind]) { pins[kind].remove(); pins[kind] = null; }
    if (lat == null) return;
    pins[kind] = new maplibregl.Marker({ element: el('pin ' + kind, '<span></span>') }).setLngLat([lon, lat]).addTo(map);
  }
  function drawHome() { if (S.home) pin('home', S.home.lat, S.home.lon); else pin('home', null); }

  function ring(lat, lon, radius) {
    var pts = [], kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110540;
    for (var i = 0; i <= 48; i++) {
      var a = i / 48 * 2 * Math.PI;
      pts.push([lon + Math.cos(a) * radius / kx, lat + Math.sin(a) * radius / ky]);
    }
    return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [pts] } };
  }

  /* While navigating, the top of the map points the way you are going (17 Dec, Charlie: "stop auto rotating the
     navigation, set me in the direction where I'm supposed to be going, like Google Maps"). The direction comes from
     the route, never the compass: turning the phone turns only the cone on your dot. null when not navigating. */
  function navigating() { return !!(S.route && !S.route.preview); }
  function navBearing() {
    if (!navigating()) return null;
    if (S.northUp) return 0;
    return S.route.view != null ? S.route.view : null;
  }
  /* The whole way at a glance: the start at the bottom of the screen, the far end at the top. */
  function routeBearing() {
    var c = S.route && S.route.coords;
    if (S.northUp) return 0;
    if (!c || c.length < 2) return map.getBearing();
    var far = c[0], fd = -1;
    c.forEach(function (p) { var d = R.dist(c[0][1], c[0][0], p[1], p[0]); if (d > fd) { fd = d; far = p; } });
    return fd > 30 ? R.bearing(c[0][1], c[0][0], far[1], far[0]) : map.getBearing();
  }
  function setFollow(mode) {
    if (S.follow !== mode) cameraFix = null;
    S.follow = mode;
    var b = $('btn-locate');
    b.classList.toggle('on', !!mode);
    b.classList.toggle('compass', mode === 'compass');
  }
  function dotAt() { return S.lock ? { lat: S.lock.lat, lon: S.lock.lon } : S.pos ? { lat: S.pos.lat, lon: S.pos.lon } : null; }
  function centerOnMe(zoomIn) {
    var d = (meOn && (tween ? tween.b : shown)) || dotAt();
    if (!d) return;
    var cam = { center: [d.lon, d.lat], duration: 600, offset: visibleOffset() };
    if (zoomIn && map.getZoom() < 14.8) cam.zoom = 15.3;
    var nb = navBearing();
    if (navigating()) { if (nb !== null) cam.bearing = nb; }
    else if (S.follow === 'compass' && headingF.shown !== null) cam.bearing = headingF.shown;
    else if (S.tilt) cam.bearing = summitBearing(d.lat, d.lon);
    cameraFix = S.pos;
    camBusyUntil = performance.now() + 650;
    map.easeTo(cam);
    kick();
  }

  /* The map's centre point sits behind the bottom panel on a phone. Shift the camera so "you" land in the
     middle of the part of the map that can actually be seen, between the status bar and the panel. */
  function visibleOffset() {
    var h = window.innerHeight, topEl = $('top'), sheetEl = $('sheet');
    // fixed numbers, not where things happen to be mid-animation: the status bar is 58 px tall, the panel's top
    // is where it rests (a pull or a longer status line no longer shifts the map)
    var top = topEl ? topEl.getBoundingClientRect().top + 58 : 0;
    var bottom = sheetEl ? sheetRestTop() : h;
    if (!(bottom > top + 40)) return [0, 0];
    return [0, Math.round((top + bottom) / 2 - h / 2)];
  }

  function movedFrom(fix, pos) {
    return !fix || R.dist(fix.lat, fix.lon, pos.lat, pos.lon) >= 3;
  }

  /* Which lift the route says to ride down right now, if any: riding down over a run looks like skiing it. */
  function routeDownLift() {
    if (!S.route) return undefined;
    var st = S.route.plan.steps;
    for (var k = S.route.step; k < Math.min(st.length, S.route.step + 2); k++) {
      if (st[k].kind === 'down') return st[k].lift;
      if (st[k].kind === 'run' || st[k].kind === 'up') break;
    }
    return undefined;
  }
  function setPos(p) {
    var first = !S.pos;
    if (p.alt === undefined) p.alt = null;
    S.lock = null; S.locFor = null;
    if (p.source === 'gps') {
      // what the phone said is kept in p.raw (the day recorder uses it); the dot uses the smoothed position
      var sm = smoother.push({ lat: p.lat, lon: p.lon, acc: p.acc, t: p.t, speed: p.speed, course: p.course });
      p.raw = { lat: p.lat, lon: p.lon, acc: p.acc, t: p.t, speed: p.speed, alt: p.alt };
      p.lat = sm.lat; p.lon = sm.lon; p.sAcc = sm.acc; p.sSpeed = sm.speed;
      if (p.moveHeading == null && sm.course != null && sm.speed > 1.5) p.moveHeading = sm.course;
      if (S.net) {
        if (!liftLock) liftLock = new MO.LiftLock(S.data.lifts);
        var loc0 = R.locate(S.net, p.lat, p.lon);
        S.lock = liftLock.update({ lat: p.lat, lon: p.lon, acc: p.acc, t: p.t, fresh: sm.fresh }, loc0, { onRunNear: !!(loc0.run && loc0.runDist < 20), downLift: routeDownLift() });
        S.locFor = p; S.locAt = loc0;
      }
      // a reading far from where we expected is held back as a likely glitch; if the phone then goes quiet
      // (standing still after a real jump), look at the same reading again shortly, so the dot does move there
      clearTimeout(lookAgain);
      if (sm.outlier) {
        var again = Object.assign({}, p.raw);
        lookAgain = setTimeout(function () { if (S.pos && S.pos.raw && S.pos.raw.t === again.t) setPos(Object.assign({}, again, { source: 'gps', t: Date.now(), course: null, moveHeading: null })); }, 2500);
      }
    } else { smoother.reset(); runHold.reset(); if (liftLock) liftLock.reset(); }
    S.liftTrack = S.lock ? { id: S.lock.lift.id, on: S.lock.on, at: S.lock.at } : null;
    S.pos = p;
    if (p.source === 'gps' && Date.now() - lastSaved > 15000) { lastSaved = Date.now(); store.set('last', { lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6), t: Date.now() }); }
    if (lastSeen && p.source === 'gps') { lastSeen.remove(); lastSeen = null; }
    if (S.ready) {
      var d = dotAt();
      // standing still, the dot holds its place through small GPS wander (under 2.5 m), so the map is not drawn
      // again every second for nothing; walking, skiing or riding, it moves with every reading
      var still = !first && dotFix && meOn && p.source === 'gps' && !S.lock && (p.sSpeed || 0) < 0.5 && R.dist(dotFix.lat, dotFix.lon, d.lat, d.lon) < 2.5;
      if (still) d = dotFix;
      else { dotFix = d; moveDot(d, first); }
      var radius = Math.max(6, Math.min(p.acc || 10, 400));
      if (first || movedFrom(accuracyFix, d) || Math.abs(radius - accuracyFix.radius) >= 3) {
        accuracyFix = { lat: d.lat, lon: d.lon, radius: radius };
        map.getSource('acc').setData({ type: 'FeatureCollection', features: [ring(d.lat, d.lon, radius)] });
      }
      meEl.classList.toggle('pretend', p.source === 'pretend');
      meEl.classList.toggle('riding', !!S.lock);
      if (S.follow && first) centerOnMe(true);
    }
    updateStatus();
    updateRouteProgress();
    if (first && S.ready && S.tab === 'go' && S.view === 'idle') rerender();
    emit('pos', p);
  }

  /* The dot glides to each new reading instead of jumping (a reading comes about once a second). */
  function moveDot(d, instant) {
    if (!shown || !meOn || instant || R.dist(shown.lat, shown.lon, d.lat, d.lon) > 150) {
      shown = { lat: d.lat, lon: d.lon }; tween = null; me.setLngLat([d.lon, d.lat]);
    } else tween = { a: { lat: shown.lat, lon: shown.lon }, b: { lat: d.lat, lon: d.lon }, t0: performance.now(), dur: 850 };
    if (!meOn) { me.addTo(map); meOn = true; }      // a marker needs its place before it goes on the map
    kick();
  }
  function kick() { if (!anim) anim = requestAnimationFrame(frame); }
  /* One screen frame: glide the dot, turn the arrow, and keep the camera on the dot (turning with the phone in
     compass mode). Stops asking for frames once everything has caught up, so a still phone costs nothing. */
  function frame(now) {
    anim = 0;
    if (!S.ready) return;
    var more = false;
    if (tween) {
      var u = Math.min(1, (now - tween.t0) / tween.dur), e = u * (2 - u);
      shown = { lat: tween.a.lat + (tween.b.lat - tween.a.lat) * e, lon: tween.a.lon + (tween.b.lon - tween.a.lon) * e };
      me.setLngLat([shown.lon, shown.lat]);
      if (u >= 1) tween = null; else more = true;
    }
    var hs = headingF.step(now), h = hs.h;
    if (!hs.settled) more = true;
    if (h === null && S.pos && S.pos.moveHeading != null) h = S.pos.moveHeading;
    var has = h !== null && h !== undefined;
    if (has !== hasHeadingCls) { meEl.classList.toggle('has-heading', has); hasHeadingCls = has; }
    if (has && meOn && (markerHeading === null || Math.abs(MO.angDiff(markerHeading, h)) > 0.3)) { me.setRotation(h); markerHeading = h; }
    // while another camera move plays out (a tap on locate or north), keep the frames coming so the map carries on
    // from where it ends, instead of waiting for the next GPS reading
    if (S.follow && shown && !userTouch && now <= camBusyUntil) more = true;
    if (S.follow && shown && !userTouch && now > camBusyUntil) {
      var off = visibleOffset(), pt = map.project([shown.lon, shown.lat]), cv = map.getCanvas();
      var wantX = cv.clientWidth / 2 + off[0], wantY = cv.clientHeight / 2 + off[1];
      var nb = navBearing(), bear = null;
      if (nb !== null) {
        var g = wayUp.step(map.getBearing(), nb, now);
        if (Math.abs(MO.angDiff(map.getBearing(), g.b)) > 0.01) bear = g.b;
        if (!g.settled) more = true;
      } else if (!navigating() && S.follow === 'compass' && has && Math.abs(MO.angDiff(map.getBearing(), h)) > 0.4) bear = h;
      if (bear !== null || Math.abs(pt.x - wantX) > 0.5 || Math.abs(pt.y - wantY) > 0.5) {
        var cam = { center: [shown.lon, shown.lat], offset: off, duration: 0 };
        if (bear !== null) cam.bearing = bear;
        map.easeTo(cam);
        cameraFix = S.pos;
      }
    }
    if (more) kick();
  }

  function onFix(g) {
    if (S.practice && S.pos && S.pos.source === 'pretend') return;
    var c = g.coords;
    S.gpsFail = null;
    if (S.view === 'lochelp') { back(); toast(tr('Found you.')); }
    setPos({
      lat: c.latitude, lon: c.longitude, acc: c.accuracy, source: 'gps', t: g.timestamp || Date.now(), alt: (c.altitude == null || isNaN(c.altitude)) ? null : c.altitude,
      speed: (c.speed == null || isNaN(c.speed)) ? null : c.speed, course: (c.heading == null || isNaN(c.heading)) ? null : c.heading,
      moveHeading: (c.speed > 1.5 && c.heading != null && !isNaN(c.heading)) ? c.heading : null
    });
  }
  function onFixError(e) {
    S.gpsFail = e.code;
    // refused: open the help, unless the person is in the middle of something else (joining the family, say);
    // the status bar then says location is off, and tapping it opens the same help
    if (e.code === 1) { updateStatus(); if (S.view === 'idle' || S.view === 'need' || S.view === 'lochelp') locationHelp(); }
    else if (!S.pos) updateStatus();
  }
  /* force = true starts over, so a second press asks the phone again instead of doing nothing. */
  function startGPS(force) {
    if (!('geolocation' in navigator)) { S.gpsFail = 9; locationHelp(); return; }
    if (S.watch != null) {
      if (!force && !S.gpsFail) return;
      navigator.geolocation.clearWatch(S.watch);
      S.watch = null;
    }
    S.gpsFail = null;
    S.watch = navigator.geolocation.watchPosition(onFix, onFixError, { enableHighAccuracy: true, maximumAge: 2000, timeout: 25000 });
    // a rough first fix arrives sooner than a GPS one, so the dot shows up quickly
    navigator.geolocation.getCurrentPosition(function (g) { if (!S.pos) onFix(g); }, function () { /* the watch reports problems */ },
      { enableHighAccuracy: false, maximumAge: 60000, timeout: 9000 });
    updateStatus();
  }
  function locationHelp() {
    var steps;
    if (S.gpsFail === 9) steps = '<p class="sub">' + tr('This browser cannot read a location at all. Open the page in Safari.') + '</p>';
    else if (IS_IOS) steps =
      '<ol class="how"><li>' + tr('Use <b>Safari</b>. Other iPhone browsers (Arc, Chrome and so on) often do not pass your location to a web page.') + '</li>' +
      '<li>' + tr('iPhone <b>Settings</b>, Privacy &amp; Security, <b>Location Services</b>: on. In that list tap <b>Safari Websites</b> and choose <b>While Using the App</b>, with Precise Location on.') + '</li>' +
      '<li>' + tr('Back in Safari: tap the button at the left of the address bar, <b>Website Settings</b>, Location, <b>Allow</b>.') + '</li>' +
      '<li>' + tr('Tap <b>Try again</b> below and choose Allow when the iPhone asks.') + '</li></ol>';
    else if (IS_MAC) steps =
      '<ol class="how"><li>' + tr('Mac <b>System Settings</b>, Privacy &amp; Security, <b>Location Services</b>: switch it on for this browser.') + '</li>' +
      '<li>' + tr('Click the icon at the left of the address bar, set <b>Location</b> to Allow, then reload the page.') + '</li>' +
      '<li>' + tr('A Mac only knows roughly where it is. The real test is on the phone.') + '</li></ol>';
    else steps = '<ol class="how"><li>' + tr('Turn on Location on the device.') + '</li><li>' + tr('Allow location for this browser and this page, then tap Try again.') + '</li></ol>';
    var refused = IS_MAC ? (S.gpsFail === 1 ? 'The Mac refused to give this page your location.' : 'The Mac refused to give this page your location, or has not found you yet.')
      : (S.gpsFail === 1 ? 'The phone refused to give this page your location.' : 'The phone refused to give this page your location, or has not found you yet.');
    sheet(head(tr('Location is not coming through')) +
      '<p class="sub">' + tr(refused) + '</p>' + steps +
      '<div class="btns"><button class="big" data-act="locate-retry" type="button">' + tr('Try again') + '</button>' +
      '<button class="big ghost" data-act="practice-on" type="button">' + tr('Practice: I’ll tap the map') + '</button></div>', 'lochelp');
  }

  function onOrientation(e) {
    var h = null;
    if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading)) h = e.webkitCompassHeading;
    else if (e.absolute === true && typeof e.alpha === 'number') h = 360 - e.alpha;
    if (h === null) return;
    var turn = (window.screen && screen.orientation && screen.orientation.angle) || window.orientation || 0;
    h = (h + turn + 360) % 360;
    var acc = typeof e.webkitCompassAccuracy === 'number' ? e.webkitCompassAccuracy : null;
    var changed = headingF.push(h, performance.now(), acc);
    S.heading = headingF.raw;
    S.compassAcc = acc;
    // the iPhone says how sure its compass is (in degrees; below zero means it needs calibrating)
    if (acc !== null && (acc < 0 || acc > 25) && Date.now() - lastCalTip > 600000) {
      lastCalTip = Date.now();
      toast(tr('The compass is unsure. Wave the phone in a figure of 8 to fix it.'), 5000);
    }
    // a shake of the hand changes nothing on screen, so it costs no drawing (v18 redrew the map 57 times a second)
    if (changed) kick();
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
      D.requestPermission().then(function (r) { S.compassNo = r !== 'granted'; if (r === 'granted') listen(); }).catch(function () { /* asked outside a tap */ });
    } else listen();
  }

  var wakeRequest = 0;
  function syncKeepOn() {
    var button = $('sheet-body').querySelector('[data-act="t-keepon"]');
    if (button) {
      button.classList.toggle('on', S.keepOn);
      button.setAttribute('aria-checked', String(S.keepOn));
    }
  }
  function setKeepOn(on) {
    var request = ++wakeRequest;
    S.keepOn = on;
    syncKeepOn();
    if (!on) {
      if (S.wakeLock) { S.wakeLock.release().catch(function () {}); S.wakeLock = null; }
      return;
    }
    if (S.wakeLock && !S.wakeLock.released) return;
    if (!navigator.wakeLock) {
      S.keepOn = false;
      syncKeepOn();
      toast(tr('Keeping the screen on is not supported here.'));
      return;
    }
    navigator.wakeLock.request('screen').then(function (lock) {
      if (request !== wakeRequest) { lock.release().catch(function () {}); return; }
      S.wakeLock = lock;
    }, function () {
      if (request !== wakeRequest) return;
      S.keepOn = false;
      syncKeepOn();
      toast(tr('This phone would not keep the screen on.'));
    });
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && S.keepOn) setKeepOn(true);
  });

  /* ------------------------------------------------------------------ status bar */
  var statusMarkup = '';
  function paintStatus(bar, cls, main, sub, extra) {
    if (bar.className !== cls) bar.className = cls;
    var html = '<span class="pm">' + main + '</span><small>' + sub + '</small>' + (extra || '');
    if (html !== statusMarkup) { bar.innerHTML = html; statusMarkup = html; }
  }

  function updateStatus() {
    var bar = $('status'), p = S.pos;
    drawGps();
    if (!S.net) return;
    if (!p) {
      if (S.gpsFail === 1 || S.gpsFail === 9) paintStatus(bar, 'pill', tr('Location is off'), tr('Tap here for how to turn it on'));
      else if (S.watch != null) paintStatus(bar, 'pill', tr('Finding you…'), tr('Works best outside, away from buildings'));
      else if (S.practice) paintStatus(bar, 'pill', tr('Practice mode'), tr('Tap the map to stand there'));
      else paintStatus(bar, 'pill', tr('Map only'), tr('Tap the round target button to show where you are'));
      return;
    }
    var loc = S.locFor === p ? S.locAt : R.locate(S.net, p.lat, p.lon);
    if (p.source === 'gps') loc = Object.assign({}, loc, { run: runHold.update({ lat: p.lat, lon: p.lon, acc: p.acc }, loc) });
    var lk = S.lock, lift = lk ? lk.lift : null, cls = 'pill', main, sub = '', extra = '';
    S.loc = loc;
    var weak = p.source === 'gps' && p.acc > 45 ? ' · ' + tr('GPS weak (±{n} m)', { n: Math.round(p.acc) }) : '';
    var tag = p.source === 'pretend' ? tr('Practice') + ' · ' : '';
    if (lift) {
      var warnTop = lk.on === 'up' ? topWarning(S.data.lifts.indexOf(lift)) : '';
      var done = Math.round((lk.on === 'up' ? lk.at : 1 - lk.at) * 100), mins = Math.max(1, Math.round(lk.secsLeft / 60));
      cls += warnTop ? ' d1 alarm' : ' lift'; main = tr('On {name}', { name: esc(lift.name) });
      sub = (warnTop ? warnTop.toUpperCase() : lk.arrived ? tr(lk.on === 'up' ? 'At the top' : 'At the bottom')
        : lk.on === 'down' ? tr('Riding down · {pct}% of the way · about {n} min to the bottom', { pct: done, n: mins })
        : tr('{pct}% of the way up · about {n} min to the top ({ele} m)', { pct: done, n: mins, ele: lift.topEle })) + weak;
      extra = '<i class="ride-bar" aria-hidden="true"><b style="width:' + done + '%"></b></i>';
    } else if (loc.run) {
      var r = loc.run, above = r.diff > S.level;
      cls += ' d' + r.diff + (above ? ' alarm' : '');
      main = esc(r.name || tr('Unnamed trail'));
      sub = tag + runWord(r.diff) + (above ? ' · ' + tr('ABOVE YOUR LEVEL') : '') + (loc.also && loc.also.length && !r.byArea ? ' · ' + tr('shared with {name}', { name: esc(loc.also[0]) }) : '') + weak;
    } else if (loc.nearRun && loc.runDist < 400) {
      main = tr('Not on a marked run');
      sub = tag + tr('Nearest: {name} ({level}), {dist}', { name: esc(loc.nearRun.name || tr('a trail')), level: diffLow(loc.nearRun.diff), dist: metres(loc.runDist) }) + weak;
    } else {
      main = tr('Away from the runs');
      sub = tag + (loc.nearRun && loc.runDist < 20000 ? tr('Nearest run is {dist} away', { dist: metres(loc.runDist) }) : tr('Outside the Niseko map')) + weak;
    }
    paintStatus(bar, cls, main, sub, extra);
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
    return tr('From the top, the only ways down are {level} or harder', { level: diffLow(s.worst) });
  }

  function drawRoute() {
    if (!S.ready) return;
    if (!S.route) { map.getSource('route').setData(EMPTY); map.getSource('routepts').setData(EMPTY); pin('dest', null); return; }
    var N = S.data.graph.nodes, all = [], nums = [];
    var feats = S.route.plan.steps.map(function (s, i) {
      var pts = s.nodes.map(function (n) { return [N[n][1], N[n][0]]; });
      all = all.concat(pts);
      var kind = s.kind === 'up' || s.kind === 'down' ? 'lift' : s.kind;
      nums.push({ type: 'Feature', properties: { n: i + 1, kind: kind, above: s.above ? 1 : 0 }, geometry: { type: 'Point', coordinates: pts[0] } });
      return { type: 'Feature', properties: { above: s.above ? 1 : 0, kind: kind }, geometry: { type: 'LineString', coordinates: pts } };
    });
    map.getSource('route').setData({ type: 'FeatureCollection', features: feats });
    map.getSource('routepts').setData({ type: 'FeatureCollection', features: nums });
    var end = N[S.route.plan.path.end];
    pin('dest', end[0], end[1]);
    all.push([end[1], end[0]]);
    S.route.coords = all;
  }
  function fitRoute() {
    if (!S.route || !S.route.coords || !S.ready) return;
    setFollow(false);
    var b = new maplibregl.LngLatBounds(S.route.coords[0], S.route.coords[0]);
    S.route.coords.forEach(function (c) { b.extend(c); });
    var h = ($('sheet').offsetHeight || 200) + $('tabs').offsetHeight, wide = window.innerWidth >= 760;
    map.fitBounds(b, {
      padding: { top: 110, left: wide ? 460 : 44, right: 44, bottom: wide ? 44 : h + 30 }, maxZoom: 16, duration: 700,
      bearing: routeBearing(), pitch: S.tilt ? 45 : 0
    });
  }

  function goTo(goal, quiet) {
    var st = startPoint();
    if (!st) { needLocation(); return false; }
    var plan = R.plan(S.net, st.node, goal.nodes, opts());
    if (!plan || !plan.steps.length) {
      if (plan && !plan.steps.length) toast(tr('You are already there.'));
      else toast(tr('No way found from here to {name}.', { name: goal.name }));
      return false;
    }
    return startRoute({ goal: goal, plan: plan, step: 0, left: null, walkIn: st.d > 70 ? st.d : 0 }, quiet);
  }
  function startRoute(r, quiet) {
    S.route = r;
    S.offCount = 0;
    wayUp.reset(); S.northUp = false;
    if (S.follow === 'compass') setFollow('fixed');
    pin('info', null);
    drawRoute();
    S.small = false;
    if (!quiet) { S.tab = 'go'; drawTabs(); }
    if (!quiet || S.tab === 'go') showRoute(); else rerender();
    emit('route', S.route);
    if (!quiet) setTimeout(fitRoute, 60);
    updateRouteProgress();
    return true;
  }

  /* ---- From / To (16 Dec, Charlie: "map everything from places to places, ex how to take the gondola to the top
     but still take the green lane down"). spec: { name, title?, stops: [[node], ...], from: place or null (where I am),
     ride: lift index that must be ridden (a lap), goalLift }. */
  function goPlan(spec, quiet) {
    var st = spec.from ? { node: spec.from.nodes[0], d: 0 } : startPoint();
    if (!st) { needLocation(); return false; }
    var plan = R.planVia(S.net, st.node, spec.stops, opts());
    if (!plan) { toast(tr('No way found from here to {name}.', { name: spec.name })); return false; }
    if (spec.ride != null && !plan.steps.some(function (x) { return x.kind === 'up' && x.lift === spec.ride; })) {
      toast(tr('{name} is not running, so this lap is not possible now.', { name: S.data.lifts[spec.ride].name }));
      return false;
    }
    if (!plan.steps.length) { toast(tr('You are already there.')); return false; }
    return startRoute({ goal: { name: spec.name, nodes: spec.stops[spec.stops.length - 1], lift: spec.goalLift }, plan: plan, step: 0, left: null,
      walkIn: !spec.from && st.d > 70 ? st.d : 0, spec: spec, preview: !!spec.from }, quiet);
  }
  /* After going off the way: plan again from here, keeping the stops not reached yet. */
  function replanRest() {
    var r = S.route, legs = r.plan.legs || [], k = 0;
    while (k < legs.length - 1 && legs[k].to < r.step) k++;
    var rest = Object.assign({}, r.spec, { from: null, stops: r.spec.stops.slice(k) });
    if (k > 1) delete rest.ride;
    return goPlan(rest, true);
  }
  function planFromCard(quiet) {
    var P = S.plan;
    if (!P.to) return false;
    return goPlan({ name: P.via ? tr('{to}, via {via}', { to: P.to.name, via: P.via.name }) : P.to.name,
      stops: (P.via ? [P.via.nodes] : []).concat([P.to.nodes]), from: P.from, goalLift: P.to.lift }, quiet);
  }
  function lapSpec(i) {
    var l = S.data.lifts[i];
    return { name: l.name, title: tr('Up {name} and back down', { name: l.name }), stops: [[l.b], [l.t], [l.b]], from: S.plan.from, ride: i };
  }
  /* A place chosen for the card, from a search result. Null when it is too far from the runs to plan. */
  function placeFromHit(hit) {
    var d = S.data, n;
    if (hit.kind === 'home') { n = snap(S.home.lat, S.home.lon, 400); return n && { name: tr('My lodge'), nodes: [n.node], lat: S.home.lat, lon: S.home.lon }; }
    if (hit.kind === 'lift') { var l = d.lifts[hit.i]; return { name: l.name, nodes: [l.b], lat: l.pts[0][0], lon: l.pts[0][1], lift: hit.i }; }
    if (hit.kind === 'top') { var t = d.lifts[hit.i]; return { name: hit.name, nodes: [t.t], lat: hit.lat, lon: hit.lon }; }
    if (hit.kind === 'run') { var p0 = hit.run.pts[0], nn = R.nearestNode(S.net, p0[0], p0[1], 150); return nn && { name: hit.name, nodes: [nn.node], lat: p0[0], lon: p0[1] }; }
    n = snap(hit.lat, hit.lon, 350);
    return n && { name: hit.name, nodes: [n.node], lat: hit.lat, lon: hit.lon };
  }
  function choosePlace(field, place, me) {
    if (me && field !== 'from') {
      var st = startPoint();
      if (!st) { needLocation(); return; }
      place = { name: tr('Where I am now'), nodes: [st.node], lat: S.pos.lat, lon: S.pos.lon };
    }
    if (!me && !place) { toast(tr('That spot is too far from the runs to plan a way.')); return; }
    S.plan[field] = me && field === 'from' ? null : place;
    S.pick = null;
    if (S.route) endRouteQuiet();
    if (S.plan.to && (S.plan.from || S.pos)) planFromCard();
    else setTab('go');
  }
  function endRouteQuiet() { S.route = null; drawRoute(); emit('route', null); }

  var SWAP_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 4v15m0 0-4-4m4 4 4-4M16 20V5m0 0-4 4m4-4 4 4"/></svg>';
  function planCardHtml() {
    var P = S.plan;
    var field = function (act, label, value, empty) {
      return '<button type="button" class="plan-f' + (empty ? ' is-empty' : '') + '" data-act="' + act + '"><span class="plan-l">' + label + '</span><b>' + esc(value) + '</b></button>';
    };
    var html = '<div class="plan-card" id="plan-card"><div class="plan-fields">' +
      field('pick-from', tr('From'), P.from ? P.from.name : tr('My location'), false) +
      (P.via ? '<div class="plan-via">' + field('pick-via', trAs('Stop (a place on the way)', 'Stop'), P.via.name, false) +
        '<button type="button" class="plan-x" data-act="plan-clear-via" aria-label="' + esc(tr('Remove the stop')) + '">×</button></div>' : '') +
      field('pick-to', tr('To'), P.to ? P.to.name : tr('Choose where to go'), !P.to) +
      '</div><button type="button" class="plan-swap" data-act="plan-swap" aria-label="' + esc(tr('Swap start and end')) + '">' + SWAP_SVG + '</button></div>';
    if (P.to) html += '<div class="btns plan-btns">' + (P.via ? '' : '<button type="button" class="big ghost" data-act="pick-via">' + tr('Add a stop') + '</button>') +
      '<button type="button" class="big" data-act="plan-go">' + tr('Show the way') + '</button></div>';
    return html;
  }
  /* "Up and back": ride a lift up, then the easy way back down to its bottom. The ride up and the way down do not
     depend on where you are, so they are kept; only getting to each lift is worked out again. */
  var lapParts = { key: '', up: null, down: null };
  function lapsHtml() {
    var st = S.plan.from ? { node: S.plan.from.nodes[0] } : startPoint();
    if (!st) return '';
    var d = S.data, o = opts(), key = JSON.stringify(o);
    if (lapParts.key !== key) {
      lapParts = { key: key, up: d.lifts.map(function (l) { return R.plan(S.net, l.b, [l.t], o); }), down: d.lifts.map(function (l) { return R.plan(S.net, l.t, [l.b], o); }) };
    }
    var to = R.planMany(S.net, st.node, d.lifts.map(function (l) { return l.b; }), o), list = [];
    d.lifts.forEach(function (l, i) {
      if (l.resort === 'Moiwa' || l.type === 'magic_carpet' || (S.blockedLifts && S.blockedLifts[l.id])) return;
      var a = to[i], up = lapParts.up[i], down = lapParts.down[i];
      if (!a || !a.clean || !up || !down || !down.clean) return;
      if (!up.steps.some(function (x) { return x.kind === 'up' && x.lift === i; })) return;
      var secs = 0;
      [a, up, down].forEach(function (p) { p.steps.forEach(function (x) { secs += x.seconds || 0; }); });
      list.push({ i: i, l: l, mins: Math.max(1, Math.round(secs / 60)), rideDown: down.rideDown, ski: down.skiMetres, gondola: /gondola|mixed_lift|cable_car/.test(l.type) ? 1 : 0, drop: l.topEle - l.bottomEle });
    });
    if (!list.length) return '';
    list.sort(function (a, b) { return (b.gondola - a.gondola) || (b.drop - a.drop); });
    return '<h3>' + tr('Up and back down ({level})', { level: levelLow() }) + '</h3><p class="sub">' + tr('Ride a lift up, then the easy way back down to its bottom.') + '</p><div class="rows" id="laps">' +
      list.slice(0, 12).map(function (x) {
        var sub = x.rideDown ? tr('Up {up} m, back down by gondola', { up: x.drop }) : tr('Up {up} m, then {dist} of skiing down', { up: x.drop, dist: metres(x.ski) });
        return '<button class="row" data-lap="' + x.i + '" type="button"><i class="sw lift"></i><span class="t"><b>' + esc(x.l.name) + '</b><span>' + esc(sub) + '</span></span>' +
          '<span class="m">' + tr('{n} min', { n: x.mins }) + '<span>' + esc(resName(x.l.resort)) + '</span></span></button>';
      }).join('') + '</div>';
  }
  function endRoute() { S.route = null; drawRoute(); showIdle(); emit('route', null); }

  function updateRouteProgress() {
    if (!S.route || !S.pos || S.route.preview) return;
    var N = S.data.graph.nodes, end = N[S.route.plan.path.end], p = S.pos, legs = S.route.plan.legs, multi = legs && legs.length > 1;
    if ((!multi || S.route.step >= legs[legs.length - 1].from) && R.dist(p.lat, p.lon, end[0], end[1]) < 35) {
      toast(tr('You have arrived: {name}', { name: S.route.goal.name }));
      endRoute();
      return;
    }
    var pr = multi ? R.progress(S.net, S.route.plan, p.lat, p.lon, S.route.step, S.route.step + 3) : R.progress(S.net, S.route.plan, p.lat, p.lon);
    var sure = p.source === 'pretend' || (p.acc || 0) < 50;
    if (pr.off > 85 && sure) {
      S.offCount++;
      if (S.offCount >= (p.source === 'pretend' ? 1 : 3)) {
        S.offCount = 0;
        if (S.route.spec ? replanRest() : goTo(S.route.goal, true)) toast(tr('New way worked out from where you are now.'));
        return;
      }
    } else S.offCount = 0;
    if (wayUp.push(pr.ahead)) { S.route.view = wayUp.target; kick(); }
    // the panel only changes when what it says changes (a distance shown to the nearest 10, 50 or 100 m)
    var said = navMetres(pr.left);
    if (pr.step !== S.route.step || said !== S.route.said) {
      S.route.step = pr.step; S.route.left = pr.left; S.route.said = said;
      if (S.view === 'route') showRoute(); else if (S.view === 'idle' && S.tab === 'map') rerender();
    } else S.route.left = pr.left;
  }

  /* ------------------------------------------------------------------ the sheet */
  /* The bottom sheet shows one of two things: the current tab's own content, or a panel pushed on
     top of it (directions, a run's details, settings). Feature files add tabs, tiles and "More" rows
     through Ski.feature(). */
  var tabs = [], tiles = [], moreItems = [], features = [], listeners = {};
  function on(name, fn) { (listeners[name] = listeners[name] || []).push(fn); }
  function emit(name, payload) {
    (listeners[name] || []).slice().forEach(function (fn) {
      try { fn(payload); } catch (e) { if (window.console) console.error('listener for ' + name, e); }
    });
  }
  function icon(name, size, color) {
    if (window.SkiIcons && SkiIcons.svg) { try { return SkiIcons.svg(name, size || 22, color || 'currentColor') || ''; } catch (e) { /* no icon */ } }
    return '';
  }
  function upsert(list, item) {
    for (var i = 0; i < list.length; i++) if (list[i].id === item.id) { list[i] = item; return list; }
    list.push(item);
    return list;
  }
  function byOrder(a, b) { return (a.order || 50) - (b.order || 50); }
  function drawTabs() {
    $('tabs').innerHTML = tabs.map(function (t) {
      return '<button type="button" class="k-tab' + (t.id === S.tab ? ' is-active' : '') + '" data-tab="' + t.id + '"' + (t.id === S.tab ? ' aria-current="page"' : '') + '>' +
        '<span class="k-tab-icon">' + icon(t.icon, 24) + (t.badge ? '<i class="k-tab-badge"></i>' : '') + '</span><span class="k-tab-label">' + esc(t.label) + '</span></button>';
    }).join('');
  }
  function setBadge(id, on) {
    var tab = tabs.find(function (t) { return t.id === id; });
    if (!tab || !!tab.badge === !!on) return;
    tab.badge = !!on;
    var button = $('tabs').querySelector('[data-tab="' + id + '"] .k-tab-icon');
    if (!button) return;
    var badge = button.querySelector('.k-tab-badge');
    if (on && !badge) {
      badge = document.createElement('i');
      badge.className = 'k-tab-badge';
      button.appendChild(badge);
    }
    if (!on && badge) badge.remove();
  }
  function addTab(t) { upsert(tabs, t); tabs.sort(byOrder); drawTabs(); }
  function setTab(id) {
    if (!tabs.some(function (t) { return t.id === id; })) return;
    S.tab = id;
    pin('info', null);
    drawTabs();
    showIdle();
    emit('tab', id);
  }
  /* The panel (rebuilt 16 Dec evening after "the windows keep bouncing up and down" and "a delay pulling the bar
     down"; research in projects/ski-map/research/2026-12-16-smooth-phone-map-research.md):
     - it rests at two fixed heights (Apple's "detents") and never changes size because its content changed;
     - a pull moves it with a transform that follows the finger, one update per screen frame (Vaul, Nolan Lawson);
     - past either end it resists; on release a flick or a pull of 28 px decides, with Apple's sheet ease;
     - Safari's own bars changing the height never re-size it or cancel a pull (WebKit bugs 226689, 266835). */
  var sheetKey = '', sheetSizes = Object.create(null), sheetDrag = null, sheetRender = 0;
  var sheetLimits = { small: 126, large: 360 }, sheetClickSuppressed = false, sheetBottom = 0, sheetVW = 0, sheetVH = 0;
  var sheetMax = 360, sheetHome = 0;     // at most half the phone; what the Map tab's own content needs (measured once)
  var sheetFrame = null, sheetCameraOffset = null;
  function sheetIsSmall() { return $('sheet').classList.contains('is-small'); }
  /* where the panel's top edge sits when it is at rest */
  function sheetRestTop(small) {
    if (small === undefined) small = sheetIsSmall();
    return window.innerHeight - sheetBottom - (small ? sheetLimits.small : sheetLimits.large);
  }
  function sideAt(top) {
    var h = (window.innerHeight - top + 10) + 'px';
    $('side').style.bottom = h;
    $('sideL').style.bottom = h;
  }
  function sizeSide() {
    if (sheetFrame !== null) return;
    sheetFrame = requestAnimationFrame(function () {
      sheetFrame = null;
      if (sheetDrag && sheetDrag.moved) return;          // the pull places the buttons itself
      sideAt(sheetRestTop());
      // only a change of resting height moves the map, gliding together with the panel
      var offset = visibleOffset(), changed = sheetCameraOffset !== offset[1];
      sheetCameraOffset = offset[1];
      var d = (meOn && (tween ? tween.b : shown)) || dotAt();
      if (changed && S.follow && d && S.ready) {
        camBusyUntil = performance.now() + 520;
        map.easeTo({ center: [d.lon, d.lat], duration: 500, offset: offset });
      }
    });
  }
  function setSheetSmall(small) {
    sheetSizes[sheetKey] = small;
    $('sheet').classList.toggle('is-small', small);
    $('sheet-grab').setAttribute('aria-expanded', String(!small));
    $('sheet-grab-label').textContent = tr(small ? 'More' : 'Show less');
    sizeSide();
  }
  function sheetShift(small) { return small ? sheetLimits.large - sheetLimits.small : 0; }
  function startSheetDrag(y, id, fromBody) {
    var small = sheetIsSmall();
    sheetDrag = { id: id, startY: y, y: y, small: small, base: sheetShift(small), moved: false, body: !!fromBody, hist: [[performance.now(), y]], raf: 0 };
  }
  function moveSheetDrag(y) {
    var d = sheetDrag;
    if (!d) return;
    d.y = y;
    var now = performance.now();
    d.hist.push([now, y]);
    while (d.hist.length > 2 && now - d.hist[0][0] > 100) d.hist.shift();
    if (!d.moved) {
      if (Math.abs(y - d.startY) < 6) return;
      d.moved = true;
      $('sheet').classList.add('is-dragging');
      document.body.classList.add('sheet-dragging');
    }
    if (d.raf) return;
    d.raf = requestAnimationFrame(function () {
      d.raf = 0;
      if (sheetDrag !== d) return;
      var want = d.base + (d.y - d.startY), max = sheetShift(true);
      if (want < 0) want = -Math.pow(-want, 0.7);                  // past either end it resists, as on an iPhone
      else if (want > max) want = max + Math.pow(want - max, 0.7);
      $('sheet').style.transform = 'translate3d(0,' + want.toFixed(1) + 'px,0)';
      sideAt(sheetRestTop(false) + want);
    });
  }
  function finishSheetDrag(cancelled) {
    var d = sheetDrag;
    if (!d) return;
    sheetDrag = null;
    if (d.raf) cancelAnimationFrame(d.raf);
    var small = d.small;
    if (!cancelled && d.moved) {
      var h0 = d.hist[0], h1 = d.hist[d.hist.length - 1];
      var v = h1[0] - h0[0] > 8 ? (h1[1] - h0[1]) / (h1[0] - h0[0]) : 0, delta = d.y - d.startY;   // px per ms
      if (Math.abs(v) > 0.45) small = v > 0;                    // a flick
      else if (Math.abs(delta) >= 28) small = delta > 0;        // a deliberate pull, even a short one
    }
    $('sheet').style.removeProperty('transform');
    $('sheet').classList.remove('is-dragging');
    document.body.classList.remove('sheet-dragging');
    if (!d.body) sheetClickSuppressed = d.moved;
    setSheetSmall(small);
    var grab = $('sheet-grab');
    if (!d.body && typeof d.id === 'number' && grab.hasPointerCapture && grab.hasPointerCapture(d.id)) grab.releasePointerCapture(d.id);
  }
  function sizeSheet() {
    var vw = window.innerWidth, vh = window.innerHeight;
    if (sheetVH && vw === sheetVW && Math.abs(vh - sheetVH) < 90) { sizeSide(); return; }   // Safari's bars moving
    sheetVW = vw; sheetVH = vh;
    sheetBottom = parseFloat(getComputedStyle($('sheet')).bottom) || 0;
    // The sheet and tab bar together occupy at most half a phone, including its safe area.
    sheetMax = Math.round(Math.max(60, Math.min(420, vh / 2 - sheetBottom)));
    sheetHome = 0;
    applySheetLimits();
    if (S.tab === 'map' && S.view === 'idle') measureHome();
  }
  function applySheetLimits() {
    sheetLimits.large = sheetHome ? Math.min(sheetMax, sheetHome) : sheetMax;
    sheetLimits.small = Math.round(Math.min(126, sheetLimits.large * 0.6));
    var st = $('sheet').style;
    st.setProperty('--sheet-large', sheetLimits.large + 'px');
    st.setProperty('--sheet-small', sheetLimits.small + 'px');
    st.setProperty('--sheet-shift', (sheetLimits.large - sheetLimits.small) + 'px');
    sizeSide();
  }
  /* The one open height is what the Map tab needs (no empty band under it), measured the first time it shows and
     after the phone turns, never again because content changed. Longer panels scroll inside it. */
  function measureHome() {
    if (sheetHome) return;
    var body = $('sheet-body'), cs = getComputedStyle($('sheet'));
    var need = Math.ceil(body.scrollHeight + $('sheet-grab').offsetHeight + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + 4);
    if (!(need > 100)) return;
    sheetHome = Math.max(200, need);
    applySheetLimits();
  }
  function sheet(html, view) {
    var key = S.tab + ':' + view, same = key === sheetKey;
    if (!same && sheetDrag) finishSheetDrag(true);
    var body = $('sheet-body'), scroll = same ? body.scrollTop : 0, render = ++sheetRender;
    sheetKey = key;
    S.view = view;
    body.innerHTML = html;
    body.scrollLeft = 0;           // panels never sit pushed sideways
    body.scrollTop = scroll;
    // Tab renderers fill the returned body after this call. Restore after that fill as well.
    requestAnimationFrame(function () { if (render === sheetRender) body.scrollTop = scroll; });
    setSheetSmall(!!sheetSizes[key]);
    document.body.classList.toggle('sheet-open', view !== 'idle');
    document.body.setAttribute('data-view', view);
    sizeSide();
    return body;
  }
  function head(title, closeLabel) {
    return '<div class="head"><h2>' + title + '</h2><button class="x" data-act="close" type="button">' + (closeLabel || tr('Close')) + '</button></div>';
  }
  /* Update a live panel while keeping the existing buttons and scroll containers. */
  function patchSheetChildren(parent, next, key, keep) {
    Array.from(next.childNodes).forEach(function (want, i) {
      var old = parent.childNodes[i];
      if (!old || key(old) !== key(want)) {
        var match = old && old.nextSibling, wanted = key(want);
        while (match && key(match) !== wanted) match = match.nextSibling;
        if (!match) { parent.insertBefore(want.cloneNode(true), old || null); return; }
        parent.insertBefore(match, old);
        old = match;
      }
      if (old.isEqualNode(want) || (keep && keep(old))) return;
      if (old.nodeType !== 1) { old.nodeValue = want.nodeValue; return; }
      Array.from(old.attributes).forEach(function (a) { if (!want.hasAttribute(a.name)) old.removeAttribute(a.name); });
      Array.from(want.attributes).forEach(function (a) { if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value); });
      patchSheetChildren(old, want, key, keep);
    });
    while (parent.childNodes.length > next.childNodes.length) parent.lastChild.remove();
  }
  /* Show the same panel again without rebuilding it: only what changed is touched, so nothing flickers or jumps and
     the phone does a fraction of the work (17 Dec: while navigating, the whole panel was rebuilt once a second). */
  function coreKey(n) {
    return n.nodeType === 1 ? n.tagName + ':' + (n.id || n.getAttribute('data-act') || n.getAttribute('data-tile') || n.getAttribute('data-more') || '') : '#' + n.nodeType;
  }
  function samePanel(view) { return S.view === view && sheetKey === S.tab + ':' + view && !sheetDrag; }
  function patchSheet(fill) {
    var next = document.createElement('div');
    if (typeof fill === 'string') next.innerHTML = fill; else fill(next);
    patchSheetChildren($('sheet-body'), next, coreKey);
  }
  /* Show the current tab's own content. */
  function showIdle() {
    S.pick = null;                 // leaving the place chooser, however it happens
    var t = tabs.filter(function (x) { return x.id === S.tab; })[0] || tabs[0];
    document.body.setAttribute('data-tab', t ? t.id : 'map');
    if (t && t.id === 'go' && S.route) { showRoute(); return; }
    // the app's own tabs fill their panel with plain markup (buttons answer through the panel's one tap handler),
    // so the same tab shown again can be patched; feature tabs that wire up their own buttons are drawn afresh
    if (t && t.patch && samePanel('idle')) {
      try { patchSheet(t.render); } catch (e) { if (window.console) console.error(e); }
      return;
    }
    var body = sheet('', 'idle');
    if (!t) return;
    try { t.render(body); } catch (e) { body.innerHTML = '<p class="sub">' + tr('This part did not load. Try again in a moment.') + '</p>'; if (window.console) console.error(e); }
    if (t.id === 'map') measureHome();
    sizeSide();
  }
  function rerender() { if (S.view === 'idle') showIdle(); }

  function legendHtml() {
    return '<div class="k-legend" aria-label="' + tr('What the lines mean') + '">' +
      '<span class="k-chip"><i class="k-line" style="background:' + COLOR[0] + '"></i>' + tr('Green: easy') + '</span>' +
      '<span class="k-chip"><i class="k-line" style="background:' + COLOR[1] + '"></i>' + tr('Red: medium') + '</span>' +
      '<span class="k-chip"><i class="k-line" style="background:' + COLOR[2] + '"></i>' + tr('Black: hard') + '</span>' +
      '<span class="k-chip"><i class="k-line is-lift" style="background:' + LIFT_COLOR + '"></i>' + tr('Lift') + '</span>' +
      '<button type="button" class="k-chip is-action" data-act="key">' + tr('Full key') + '</button>' +
      '<button type="button" class="k-chip is-action" data-act="settings">' + tr('Showing: {level}', { level: levelLow() }) + '</button></div>';
  }
  function renderMapTab(body) {
    var html = '';
    if (S.route) {
      var nt = nextTurn(S.route);
      html += '<button type="button" class="turn is-small" data-act="open-go" style="--turn:' + nt.color + '"><span class="turn-arrow">' + arrowSvg(nt.arrow) + '</span><span class="turn-text"><b>' + esc(nt.main) + '</b><small>' + tr('To {name} \u00b7 tap for all steps', { name: esc(S.route.goal.name) }) + '</small></span></button>';
    }
    html += '<button type="button" class="k-search" data-act="search"><span class="k-search-icon">' + icon('search', 20) + '</span><span class="k-search-text">' + tr('Where is…? What’s open…?') + '</span></button>';
    html += '<div class="k-tiles">' + tiles.slice().sort(byOrder).map(function (t) {
      return '<button type="button" class="k-tile' + (t.tone ? ' is-' + t.tone : '') + '" data-tile="' + t.id + '"><span class="k-tile-icon">' + icon(t.icon, 26) + '</span><span class="k-tile-label">' + esc(t.label) + '</span></button>';
    }).join('') + '</div>';
    html += legendHtml();
    body.innerHTML = html;
  }
  function renderGoTab(body) {
    var html = destHtml(), card = planCardHtml();
    if (html === null) {
      body.innerHTML = card + (S.plan.from ? lapsHtml() : '') + '<div class="k-empty"><b>' + tr('Where are you?') + '</b><p>' + tr('I need to know where you are standing to work out the easy way.') + '</p>' +
        '<div class="btns"><button class="big" data-act="locate" type="button">' + tr('Use my location') + '</button>' +
        '<button class="big ghost" data-act="practice-on" type="button">' + tr('Practice: I’ll tap the map') + '</button></div></div>';
    } else body.innerHTML = card + lapsHtml() + html;
  }
  function renderMoreTab(body) {
    var rows = moreItems.slice().sort(byOrder).map(function (m) {
      return '<button type="button" class="row" data-more="' + m.id + '"><span class="k-row-icon">' + icon(m.icon, 22) + '</span><span class="t"><b>' + esc(m.label) + '</b><span>' + esc(m.sub || '') + '</span></span></button>';
    }).join('');
    body.innerHTML = '<div class="rows">' + rows + '</div>' +
      '<p class="fine">' + tr('Unofficial. Runs and lifts come from OpenStreetMap volunteers; heights and photos from GSI Japan; lift status from the public Niseko United feed. It can be wrong: follow the signs and ski patrol.') + '</p>';
  }
  function placeholder(what) {
    return function (body) { body.innerHTML = '<div class="k-empty"><b>' + tr(what) + '</b><p>' + tr('Coming later today. The map, the easy way, lift status and snow work now.') + '</p></div>'; };
  }

  /* ---- search: one box for runs, lifts and places */
  var searchItems = null;
  function buildSearch() {
    var d = S.data, items = [], seen = {};
    d.lifts.forEach(function (l, i) {
      items.push({ kind: 'lift', name: l.name, sub: resName(l.resort), i: i, lat: l.pts[0][0], lon: l.pts[0][1], key: norm(l.name + l.resort) });
      var e = l.pts[l.pts.length - 1];
      items.push({ kind: 'top', pickOnly: true, name: tr('Top of {name}', { name: l.name }), sub: resName(l.resort), i: i, lat: e[0], lon: e[1], key: norm(l.name + l.resort + 'top') });
    });
    d.runs.slice().sort(function (a, b) { return b.len - a.len; }).forEach(function (r) {
      if (!r.name) return;
      var k = norm(r.name) + '|' + r.resort + '|' + r.diff;
      if (seen[k]) return;
      seen[k] = 1;
      var mid = r.pts[Math.floor(r.pts.length / 2)];
      items.push({ kind: 'run', name: r.name, sub: resName(r.resort), diff: r.diff, run: r, lat: mid[0], lon: mid[1], key: norm(r.name + r.resort) });
    });
    d.places.forEach(function (p, i) {
      items.push({ kind: p.kind, name: placeName(p), sub: p.kind === 'toilets' ? tr('WC') : p.kind === 'firstaid' ? tr('Ski patrol') : p.kind === 'ticket' ? tr('Lift tickets') : tr('Food'), place: i, lat: p.lat, lon: p.lon, key: norm(p.name + p.kind + (p.note || '')) });
    });
    ((S.scene && S.scene.pois) || []).forEach(function (p) {
      items.push({ kind: p.k, name: p.n, sub: p.k === 'stay' ? tr('Place to stay') : p.k === 'food' ? tr('Food') : tr('Shop'), lat: p.p[1], lon: p.p[0], key: norm(p.n) });
    });
    searchItems = items;
  }
  var searchFilter = 'all';
  function searchRows(q) {
    if (!searchItems || (S.scene && !searchItems.scened)) { buildSearch(); searchItems.scened = !!S.scene; }
    var nq = norm(q), here = S.pos || (function () { var c = map.getCenter(); return { lat: c.lat, lon: c.lng }; })();
    var list = searchItems.filter(function (it) {
      if (it.pickOnly && !S.pick) return false;
      if (searchFilter === 'lift' && it.kind !== 'lift' && it.kind !== 'top') return false;
      if (searchFilter === 'open' && !(it.kind === 'lift' && S.data.lifts[it.i]._state && S.data.lifts[it.i]._state.code === 'open')) return false;
      if (searchFilter === 'green' && !(it.kind === 'run' && it.diff === 0)) return false;
      if (searchFilter === 'food' && it.kind !== 'food') return false;
      if (searchFilter === 'toilets' && it.kind !== 'toilets') return false;
      if (searchFilter === 'stay' && it.kind !== 'stay') return false;
      return !nq || it.key.indexOf(nq) >= 0;
    });
    list.forEach(function (it) { it.d = R.dist(here.lat, here.lon, it.lat, it.lon); it.rank = nq && it.key.indexOf(nq) === 0 ? 0 : 1; });
    list.sort(function (a, b) { return a.rank - b.rank || a.d - b.d; });
    return list.slice(0, 40);
  }
  function searchHtml(q) {
    var rows = searchRows(q);
    if (!rows.length) return '<div class="k-empty"><b>' + tr('Nothing found') + '</b><p>' + tr('Try part of a name, like “fam” for Family.') + '</p></div>';
    S.hits = rows;
    return rows.map(function (it, n) {
      var lead = it.kind === 'run' ? '<i class="sw d' + it.diff + '"></i>' : it.kind === 'lift' || it.kind === 'top' ? '<i class="sw lift"></i>' : '<span class="k-row-icon">' + icon(it.kind === 'toilets' ? 'wc' : it.kind === 'firstaid' ? 'firstaid' : it.kind === 'ticket' ? 'ticket' : it.kind === 'stay' ? 'stay' : it.kind === 'shop' ? 'shop' : 'food', 20) + '</span>';
      var sub = it.sub;
      if (it.kind === 'run') sub = runWord(it.diff) + ' · ' + it.sub;
      if (it.kind === 'lift') { var st = S.data.lifts[it.i]._state; sub = (S.pick ? tr('Bottom of the lift') + ' · ' : st && st.text ? st.text + ' · ' : tr('Lift') + ' · ') + it.sub; }
      if (it.kind === 'top') sub = tr('Top station') + ' · ' + it.sub;
      if (it.kind === 'run' && S.pick) sub = tr('The top of the run') + ' · ' + sub;
      return '<button type="button" class="row" data-hit="' + n + '">' + lead + '<span class="t"><b>' + esc(it.name) + '</b><span>' + esc(sub) + '</span></span><span class="m">' + metres(it.d) + '</span></button>';
    }).join('');
  }
  function showSearch(q) {
    var chips = [['all', trAs('All (search filter)', 'All')], ['open', tr('Open lifts')], ['lift', trAs('Lifts (search filter)', 'Lifts')], ['green', tr('Green runs')], ['food', tr('Food')], ['toilets', tr('Toilets')], ['stay', tr('Stay')]];
    var pickHead = { from: tr('Start from…'), to: tr('Where to?'), via: tr('Add a stop on the way') }[S.pick];
    var special = S.pick ? '<div class="rows">' +
      (S.pick === 'from' || S.pos ? '<button type="button" class="row" data-pickme="1"><span class="k-row-icon">' + icon('locate', 22) + '</span><span class="t"><b>' + tr(S.pick === 'from' ? 'My location' : 'Where I am now') + '</b><span>' + tr('Where the phone says you are') + '</span></span></button>' : '') +
      (S.home ? '<button type="button" class="row" data-pickhome="1"><span class="k-row-icon">' + icon('home', 22) + '</span><span class="t"><b>' + tr('My lodge') + '</b><span>' + tr('The spot you saved') + '</span></span></button>' : '') + '</div>' : '';
    var body = sheet(head(pickHead || tr('Search')) + special +
      '<div class="k-search is-input"><span class="k-search-icon">' + icon('search', 20) + '</span><input id="q" type="search" inputmode="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="' + esc(tr('Where is…? What’s open…?')) + '" value="' + esc(q || '') + '"></div>' +
      '<div class="k-chips" id="q-chips">' + chips.map(function (c) { return '<button type="button" class="k-chip is-filter' + (c[0] === searchFilter ? ' is-on' : '') + '" data-filter="' + c[0] + '">' + c[1] + '</button>'; }).join('') + '</div>' +
      '<div class="rows" id="q-rows">' + searchHtml(q || '') + '</div>', 'search');
    var input = body.querySelector('#q');
    input.addEventListener('input', function () { body.querySelector('#q-rows').innerHTML = searchHtml(input.value); });
    if (!IS_IOS || q) { try { input.focus(); } catch (e) { /* not focusable yet */ } }
  }

  /* ---- lift board: every lift and whether it is running */
  var LIFT_BADGES = { open: 'Running', wait: 'Standby', night: 'Closed for the day', unknown: 'No status', off: 'Not running', closed: 'Closed' };
  function liftBoardCopy(lift, i) {
    var st = lift._state || { code: 'unknown', text: '' }, warn = !!topWarning(i);
    var scheduled = st.code === 'open' || st.code === 'night' || st.code === 'wait';
    var detail = scheduled ? st.text : st.note || st.text || tr('Check the lift boards');
    if (warn && lift._state && st.code !== 'off') detail += ' · ' + tr('no easy way down from the top');
    var tone = st.code === 'open' ? ' is-open' : st.code === 'closed' || st.code === 'off' ? ' is-closed' : '';
    return { warn: warn, detail: detail, cls: 'k-chip' + tone, badge: tr(LIFT_BADGES[st.code] || 'Closed') };
  }
  function updateLiftBoard() {
    var body = $('sheet-body');
    body.querySelector('#lift-board-status').textContent = liveLine();
    body.querySelectorAll('[data-liftinfo]').forEach(function (button) {
      var i = Number(button.getAttribute('data-liftinfo'));
      var copy = liftBoardCopy(S.data.lifts[i], i), detail = button.querySelector('.t > span'), badge = button.querySelector('.k-chip');
      button.classList.toggle('bad', copy.warn);
      if (detail.textContent !== copy.detail) detail.textContent = copy.detail;
      if (badge.textContent !== copy.badge) badge.textContent = copy.badge;
      if (badge.className !== copy.cls) badge.className = copy.cls;
    });
  }
  function showLifts() {
    var d = S.data, order = ['Grand Hirafu', 'Hanazono', 'Niseko Village', 'Annupuri'], html = head(trAs('Lifts (lift status board)', 'Lifts'));
    html += '<p class="sub" id="lift-board-status">' + liveLine() + '</p>';
    order.forEach(function (res) {
      var rows = '';
      d.lifts.forEach(function (l, i) {
        if (l.resort !== res) return;
        var copy = liftBoardCopy(l, i);
        rows += '<button type="button" class="row' + (copy.warn ? ' bad' : '') + '" data-liftinfo="' + i + '"><span class="k-row-icon">' + icon(l.type === 'gondola' || l.type === 'mixed_lift' ? 'gondola' : 'chairlift', 22) + '</span><span class="t"><b>' + esc(l.name) + '</b><span>' + esc(copy.detail) + '</span></span><span class="m"><i class="' + copy.cls + '">' + esc(copy.badge) + '</i></span></button>';
      });
      html += '<h3>' + resName(res) + '</h3><div class="rows">' + rows + '</div>';
    });
    sheet(html, 'lifts');
  }

  /* ---- nearest food, toilets, ski patrol */
  function showNearby(kind) {
    var d = S.data, here = S.pos || (function () { var c = map.getCenter(); return { lat: c.lat, lon: c.lng }; })();
    var title = kind === 'food' ? tr('Food nearby') : kind === 'toilets' ? tr('Toilets nearby') : tr('Ski patrol');
    var list = d.places.map(function (p, i) { return { p: p, i: i, dist: R.dist(here.lat, here.lon, p.lat, p.lon) }; })
      .filter(function (x) { return x.p.kind === kind; }).sort(function (a, b) { return a.dist - b.dist; }).slice(0, 12);
    var html = head(title);
    if (kind === 'firstaid') html += '<p class="verdict bad">' + tr('Emergency: call 119 (ambulance in Japan). Any lift attendant can also call ski patrol for you.') + '</p>';
    html += '<p class="sub">' + (S.pos ? tr('Nearest to you first. Tap one for the way there.') : tr('Nearest to the middle of the map first. Tap one for the way there.')) + '</p><div class="rows">' +
      (list.length ? list.map(function (x) {
        return '<button type="button" class="row" data-place="' + x.i + '"><span class="k-row-icon">' + icon(kind === 'toilets' ? 'wc' : kind === 'firstaid' ? 'firstaid' : 'food', 22) + '</span><span class="t"><b>' + esc(placeName(x.p)) + '</b><span>' + esc(x.p.note || tr('{ele} m up', { ele: x.p.ele })) + '</span></span><span class="m">' + metres(x.dist) + '<span>' + tr('straight line') + '</span></span></button>';
      }).join('') : '<p class="sub">' + tr('None marked on the map near here.') + '</p>') + '</div>';
    if (kind === 'firstaid') html += '<p class="fine">' + tr('Patrol huts are placed from the resort’s own trail map, at the lift stations it names. Positions are approximate.') + '</p>';
    sheet(html, 'nearby');
  }

  /* ---- compass and GPS signal */
  function drawCompass() {
    var n = $('btn-compass').querySelector('.needle');
    if (n) n.style.transform = 'rotate(' + (-map.getBearing()).toFixed(0) + 'deg)';
  }
  function drawGps() {
    var g = $('gps'), p = S.pos, cls = 'none', text = tr('No GPS');
    if (p && p.source === 'pretend') { cls = 'good'; text = tr('Practice'); }
    else if (p) { cls = p.acc <= 15 ? 'good' : p.acc <= 40 ? 'ok' : 'weak'; text = 'GPS'; }
    else if (S.watch != null && !S.gpsFail) text = tr('Finding…');
    g.className = 'gps ' + cls;
    g.querySelector('span').textContent = text;
  }

  /* ---- what feature files see */
  var I18N = window.SkiI18n || { t: function (e, v) { return e; }, lang: function () { return 'en'; }, setLang: function () {}, isZh: function () { return false; } };
  function setLanguage(l) {
    if (l === I18N.lang()) return;
    I18N.setLang(l);
    try { sessionStorage.setItem('easyway.langSwitch', '1'); } catch (e) { /* fine */ }
    emit('lang:before', l);
    location.reload();
  }
  var Ski = window.Ski = {
    t: I18N.t, lang: function () { return I18N.lang(); }, setLanguage: setLanguage,
    state: S, store: store, esc: esc, toast: function (t, ms) { toast(t, ms); }, on: on, emit: emit, icon: icon, R: R,
    map: map,
    feature: function (def) {
      upsert(features, def);
      if (def.tab) addTab({ id: def.tab.id || def.id, label: def.tab.label, icon: def.tab.icon, order: def.tab.order, render: def.tab.render });
      (def.actions || []).forEach(function (a) { upsert(tiles, a); });
      (def.more || []).forEach(function (m) { upsert(moreItems, m); });
      if (S.ready && def.init && !def._done) { def._done = true; try { def.init(Ski); } catch (e) { if (window.console) console.error('feature ' + def.id, e); } }
      rerender();
    },
    sheet: {
      show: function (html, o) { o = o || {}; return sheet((o.title ? head(esc(o.title), o.closeLabel) : '') + html, o.id || 'feature'); },
      close: function () { back(); },
      rerender: function () { rerender(); },
      patchChildren: patchSheetChildren
    },
    tab: function (id) { setTab(id); },
    setBadge: setBadge,
    fmt: {
      metres: metres,
      km: function (m) { return tr('{n} km', { n: (m / 1000).toFixed(m < 10000 ? 1 : 0) }); },
      speed: function (mps) { return tr('{n} km/h', { n: Math.round((mps || 0) * 3.6) }); },
      dur: function (ms) { var m = Math.round(ms / 60000); return m < 60 ? tr('{n} min', { n: m }) : tr('{h} h {m} min', { h: Math.floor(m / 60), m: (m % 60 < 10 ? '0' : '') + (m % 60) }); },
      clock: function (ms) { var d = new Date(ms), mm = d.getMinutes(); return d.getHours() + ':' + (mm < 10 ? '0' : '') + mm; },
      level: function (diff) { return DIFF[diff] ? tr(DIFF[diff]) : ''; },
      levelColor: function (diff) { return COLOR[diff] || COLOR[2]; }
    },
    mapview: {
      addSource: function (id, geojson) { if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: geojson || EMPTY }); },
      setData: function (id, geojson) { var src = map.getSource(id); if (src) src.setData(geojson || EMPTY); },
      addLayer: function (layer, beforeId) { if (!map.getLayer(layer.id)) map.addLayer(layer, beforeId && map.getLayer(beforeId) ? beforeId : undefined); },
      removeLayer: function (id) { if (map.getLayer(id)) map.removeLayer(id); },
      flyTo: function (o) { setFollow(false); map.easeTo({ center: [o.lon, o.lat], zoom: o.zoom || Math.max(map.getZoom(), 15), duration: 700, offset: visibleOffset() }); },
      fit: function (coords, pad) {
        if (!coords || !coords.length) return;
        var b = new maplibregl.LngLatBounds(coords[0], coords[0]);
        coords.forEach(function (c) { b.extend(c); });
        setFollow(false);
        map.fitBounds(b, { padding: { top: 110, left: 44, right: 44, bottom: ($('sheet').offsetHeight + $('tabs').offsetHeight + 30) }, maxZoom: 16, duration: 700, bearing: map.getBearing(), pitch: map.getPitch() });
      },
      marker: function (id, lat, lon, html, opts) {
        if (pins['f-' + id]) { pins['f-' + id].remove(); pins['f-' + id] = null; }
        if (lat == null) return null;
        var m = new maplibregl.Marker({ element: el('fmark ' + ((opts && opts.cls) || ''), html), anchor: (opts && opts.anchor) || 'center' }).setLngLat([lon, lat]).addTo(map);
        pins['f-' + id] = m;
        return m;
      },
      moveMarker: function (id, lat, lon) { var m = pins['f-' + id]; if (m) m.setLngLat([lon, lat]); return !!m; }
    },
    locate: function (lat, lon) { return S.net ? R.locate(S.net, lat, lon) : null; },
    goTo: function (goal) { return goTo(goal); },
    keepAwake: function (on) { setKeepOn(!!on); },
    startGPS: function () { startCompass(); startGPS(); },
    info: function (f) { showInfo(f); },
    open: function (what, arg) {
      var fn = { lifts: showLifts, search: function () { showSearch(arg || ''); }, look: showLook, settings: showSettings, key: showKey,
        food: function () { showNearby('food'); }, toilets: function () { showNearby('toilets'); }, patrol: function () { showNearby('firstaid'); } }[what];
      if (fn) fn();
    },
    liftCounts: function () {
      var out = {};
      S.data.lifts.forEach(function (l) {
        if (l.resort === 'Moiwa') return;
        var r = out[l.resort] = out[l.resort] || { total: 0, open: 0, closed: 0, waiting: 0, unknown: 0 }, c = (l._state || {}).code;
        r.total++;
        if (c === 'open') r.open++; else if (c === 'closed' || c === 'off' || c === 'night') r.closed++; else if (c === 'wait') r.waiting++; else r.unknown++;
      });
      return out;
    },
    test: { pos: function (p) { setPos(Object.assign({ acc: 5, source: 'gps', t: Date.now(), alt: null, speed: null }, p)); },
      dot: function () { return shown ? { lat: shown.lat, lon: shown.lon, heading: markerHeading, moving: !!tween } : null; },
      way: function () { return { turns: wayUp.turns, track: wayUp.track, target: wayUp.target, view: S.route ? S.route.view : null }; } }
  };
  Object.defineProperty(Ski, 'pos', { get: function () { return S.pos; } });
  setInterval(function () { if (document.visibilityState !== 'hidden') emit('tick', Date.now()); }, 1000);

  addTab({ id: 'map', label: tr('Map'), icon: 'map', order: 10, render: renderMapTab, patch: true });
  addTab({ id: 'go', label: tr('Go'), icon: 'go', order: 20, render: renderGoTab, patch: true });
  addTab({ id: 'record', label: tr('Record'), icon: 'record', order: 30, render: placeholder('Record your day') });
  addTab({ id: 'friends', label: tr('Friends'), icon: 'friends', order: 40, render: placeholder('Family on the map') });
  addTab({ id: 'more', label: tr('More'), icon: 'more', order: 50, render: renderMoreTab, patch: true });
  upsert(tiles, { id: 'go', label: tr('Easy way'), icon: 'go', order: 10, tone: 'primary', run: function () { setTab('go'); } });
  upsert(tiles, { id: 'lifts', label: trAs('Lifts (lift status board)', 'Lifts'), icon: 'gondola', order: 20, run: function () { showLifts(); } });
  upsert(tiles, { id: 'food', label: tr('Food'), icon: 'food', order: 40, run: function () { showNearby('food'); } });
  upsert(tiles, { id: 'wc', label: tr('Toilets'), icon: 'wc', order: 50, run: function () { showNearby('toilets'); } });
  upsert(tiles, { id: 'patrol', label: tr('Ski patrol'), icon: 'firstaid', order: 60, tone: 'alert', run: function () { showNearby('firstaid'); } });
  upsert(moreItems, { id: 'lifts', label: tr('Lift status'), sub: tr('Every lift and whether it is running'), icon: 'gondola', order: 10, run: function () { showLifts(); } });
  upsert(moreItems, { id: 'look', label: tr('Map look'), sub: tr('Flat or 3D, trail map, satellite, street map'), icon: 'layers', order: 60, run: function () { showLook(); } });
  upsert(moreItems, { id: 'key', label: tr('What the map shows'), sub: tr('Colours, dots and symbols'), icon: 'info', order: 70, run: function () { showKey(); } });
  upsert(moreItems, { id: 'lang', label: I18N.lang() === 'zh' ? '语言 Language' : 'Language 语言', sub: I18N.lang() === 'zh' ? '中文。点此改为 English' : 'English. Tap for 中文', icon: 'info', order: 75, run: function () { setLanguage(I18N.lang() === 'zh' ? 'en' : 'zh'); } });
  upsert(moreItems, { id: 'settings', label: tr('Settings'), sub: tr('Your level, skis or board, practice mode'), icon: 'settings', order: 80, run: function () { showSettings(); } });
  upsert(moreItems, { id: 'older', label: tr('Earlier versions'), sub: tr('The 3D version and the first flat map'), icon: 'clock', order: 95, run: function () {
    sheet(head(tr('Earlier versions')) + '<div class="rows"><a class="row" href="v2/"><span class="t"><b>' + tr('3D trail map') + '</b><span>' + tr('The tilted version from the first night') + '</span></span></a><a class="row" href="classic/"><span class="t"><b>' + tr('First flat map') + '</b><span>' + tr('The very first version: simplest, lightest') + '</span></span></a></div>', 'older');
  } });

  function needLocation() {
    sheet(head(tr('Where are you?')) +
      '<p class="sub">' + tr('I need to know where you are standing to work out the way.') + '</p>' +
      '<div class="btns"><button class="big" data-act="locate" type="button">' + tr('Use my location') + '</button>' +
      '<button class="big ghost" data-act="practice-on" type="button">' + tr('Practice: I’ll tap the map') + '</button></div>', 'need');
  }

  function stepText(s) {
    if (s.kind === 'run') {
      var turn = s.turn && s.turn !== 'straight' ? 'Turn ' + s.turn + ' onto {name}' : s.turn === 'straight' ? 'Carry on along {name}' : 'Ski down {name}';
      var notes = [];
      var rr = s.run != null ? S.data.runs[s.run] : null;
      if (s.above) notes.push('<span class="w">' + tr(DIFF_RUN[s.diff] + ': above your level') + '</span>');
      if (rr && rr.liveClosed) notes.push('<span class="w">' + tr('The resort feed says this run is closed right now') + '</span>');
      if (s.flat >= 60) notes.push('<span' + (S.ride === 'board' ? ' class="w"' : '') + '>' + tr(S.ride === 'board' ? 'About {dist} is flat: keep your speed up' : 'About {dist} is flat', { dist: metres(s.flat) }) + '</span>');
      return { t: tr(turn, { name: '<b>' + esc(trailName(s.name)) + '</b>' }) + ' <i class="tag d' + s.diff + '">' + diffTag(s.diff) + '</i>' + notes.join(''), m: metres(s.len) };
    }
    if (s.kind === 'up') return { t: tr('Ride {name} up', { name: '<b>' + esc(s.name) + '</b>' }) + ' <i class="tag lift">' + tr('LIFT') + '</i>', m: tr('{n} min', { n: Math.round(s.seconds / 60) }) };
    if (s.kind === 'down') return { t: tr('Ride {name} down', { name: '<b>' + esc(s.name) + '</b>' }) + ' <i class="tag lift">' + tr('LIFT') + '</i><span>' + tr('No easy run from here, so take the gondola down') + '</span>', m: tr('{n} min', { n: Math.round(s.seconds / 60) }) };
    return { t: tr('Walk or slide across'), m: metres(s.len) };
  }

  var ARROWS = {
    left: '<path d="M20 34V20a6 6 0 0 0-6-6H8m0 0 6-6M8 14l6 6" />',
    right: '<path d="M20 34V20a6 6 0 0 1 6-6h6m0 0-6-6m6 6-6 6" />',
    straight: '<path d="M20 34V8m0 0-8 8m8-8 8 8" />',
    lift: '<path d="M6 12 34 6M20 9v8m-8 0h16v11a3 3 0 0 1-3 3H15a3 3 0 0 1-3-3V17Zm0 6h16" />',
    arrive: '<path d="M12 34V8m0 2h16l-4 6 4 6H12" />',
    walk: '<path d="M20 6a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Zm-5 28 4-9-3-5 1-7 5 3 4 2m-9 2 5 5 2 9" />'
  };
  function arrowSvg(kind) {
    return '<svg viewBox="0 0 40 40" width="40" height="40" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ARROWS[kind] || ARROWS.straight) + '</svg>';
  }
  function thenStep(s) {
    if (s.kind === 'run') return tr('Then ski {name}', { name: trailName(s.name) });
    if (s.kind === 'up') return tr('Then ride {name} up', { name: s.name });
    if (s.kind === 'down') return tr('Then ride {name} down', { name: s.name });
    return tr('Then walk across');
  }
  /* What to do next, in one line, with how far away it is when we know where you are. */
  function nextTurn(r) {
    var steps = r.plan.steps, cur = steps[r.step] || steps[0], nxt = steps[r.step + 1];
    var hasIn = S.pos && r.left != null && cur.kind !== 'up' && cur.kind !== 'down';
    // one whole sentence per case, with or without 'In 120 m, ' in front
    function say(rest, vars) {
      vars.dist = navMetres(r.left);
      return tr(hasIn ? 'In {dist}, ' + rest : rest.charAt(0).toUpperCase() + rest.slice(1), vars);
    }
    if (cur.kind === 'up' || cur.kind === 'down') {
      return { arrow: 'lift', color: LIFT_COLOR, main: tr(cur.kind === 'up' ? 'Ride {name} up' : 'Ride {name} down', { name: cur.name }), sub: nxt ? thenStep(nxt) : tr('Then you are there') };
    }
    var now = cur.kind === 'run' ? tr('Now on {name}', { name: trailName(cur.name) }) : tr('Now walking across');
    if (!nxt) return { arrow: 'arrive', color: '#1667e0', main: say('you arrive at {name}', { name: r.goal.name }), sub: now };
    if (nxt.kind === 'run') {
      var t = nxt.turn || '', dir = t.indexOf('left') >= 0 ? 'left' : t.indexOf('right') >= 0 ? 'right' : 'straight';
      var verb = dir === 'straight' ? 'carry on along {name}' : 'turn ' + t + ' onto {name}';
      return { arrow: dir, color: COLOR[nxt.diff], warn: nxt.above, main: say(verb, { name: trailName(nxt.name) }), sub: now };
    }
    if (nxt.kind === 'walk') return { arrow: 'walk', color: '#5b6b85', main: say('walk across', {}), sub: now };
    return { arrow: 'lift', color: LIFT_COLOR, main: say('get on {name}', { name: nxt.name }), sub: now };
  }
  function turnHtml(r) {
    var t = nextTurn(r);
    return '<div class="turn' + (t.warn ? ' is-warn' : '') + '" style="--turn:' + t.color + '"><span class="turn-arrow">' + arrowSvg(t.arrow) + '</span>' +
      '<span class="turn-text"><b>' + esc(t.main) + '</b><small>' + esc(t.sub) + (t.warn ? ' · ' + tr('above your level') : '') + '</small></span></div>';
  }

  function verdict(plan) {
    if (!plan.clean) {
      var bad = plan.steps.filter(function (s) { return s.above; });
      var worst = Math.max.apply(null, bad.map(function (s) { return s.diff; }));
      return '<p class="verdict bad">' + tr(bad.length === 1 ? 'No {level} way from here. This uses 1 harder run ({worst}). Think about a different lift, or ask ski patrol.'
        : 'No {level} way from here. This uses {n} harder runs ({worst}). Think about a different lift, or ask ski patrol.', { level: levelLow(), n: bad.length, worst: diffLow(worst) }) + '</p>';
    }
    if (plan.rideDown) return '<p class="verdict note">' + tr('{level}, but only by riding a gondola down part of the way.', { level: tr(LEVEL_NAME[S.level]) }) + '</p>';
    return '<p class="verdict good">' + tr(S.level === 0 ? 'Green runs all the way.' : S.level === 1 ? 'Green and red runs only.' : 'Way found.') + '</p>';
  }

  function showRoute() {
    var r = S.route, plan = r.plan, html;
    var title = r.spec && r.spec.title ? esc(r.spec.title) : tr('To {name}', { name: esc(r.goal.name) });
    var list = '';
    plan.steps.forEach(function (s, i) {
      if (S.small && (i < r.step || i > r.step + 1)) return;
      var x = stepText(s), cls = (i === r.step && S.pos ? 'now' : i < r.step ? 'done' : '') + (s.above ? ' above' : '');
      var left = i === r.step && S.pos && r.left != null && s.kind !== 'up' && s.kind !== 'down' ? tr('{dist} left', { dist: navMetres(r.left) }) : x.m;
      var kc = s.above ? ROUTE_ABOVE : s.kind === 'up' || s.kind === 'down' ? ROUTE_LIFT : s.kind === 'walk' ? ROUTE_WALK : ROUTE_SKI;
      list += '<li class="' + cls + '"><span class="n" style="background:' + kc + '">' + (i + 1) + '</span><span class="t">' + x.t + '</span><span class="m">' + left + '</span></li>';
    });
    html = '<div class="head"><h2>' + title + '</h2><button class="x" data-act="end" type="button">' + tr('End') + '</button></div>' +
      turnHtml(r) +
      '<p class="sub">' + tr('About {n} min', { n: plan.minutes }) + ' · ' + tr('{dist} of skiing', { dist: metres(plan.skiMetres) }) + ' · ' + (plan.steps.length === 1 ? tr('1 step') : tr('{n} steps', { n: plan.steps.length })) +
      (r.walkIn ? ' · ' + tr('starts {dist} from you', { dist: metres(r.walkIn) }) : '') + '</p>' +
      verdict(plan) +
      (r.preview ? '<p class="verdict note">' + tr('Planned from {from}. Turn-by-turn starts when you plan from where you are.', { from: esc(r.spec.from.name) }) +
        '</p><div class="btns"><button class="big ghost" data-act="plan-from-me" type="button">' + tr('Plan from where I am') + '</button></div>' : '') +
      (r.goal.lift != null && topWarning(r.goal.lift) ? '<p class="verdict bad">' + tr('Careful: {warning}. Getting to this lift is fine; riding it is not.', { warning: topWarning(r.goal.lift).toLowerCase() }) + '</p>' : '') +
      '<ol class="steps">' + list + '</ol>' +
      '<div class="btns" style="margin-top:8px"><button class="big ghost" data-act="toggle-small" type="button">' + (S.small ? tr('Show all steps') : tr('Show less')) + '</button>' +
      '<button class="big ghost" data-act="fit" type="button">' + tr('See whole way') + '</button></div>';
    if (samePanel('route')) { patchSheet(html); return; }
    var keep = $('sheet-body').scrollTop;
    sheet(html, 'route');
    $('sheet-body').scrollTop = keep;
  }

  function showDestinations() { setTab('go'); }
  function destHtml() {
    var st = startPoint();
    if (!st) return null;
    var d = S.data, o = opts(), good = [], trap = [], hard = [], none = [], off = [];
    var open = [];
    d.lifts.forEach(function (l, i) {
      if (l.resort === 'Moiwa') return;
      var item = { i: i, lift: l };
      if (S.blockedLifts && S.blockedLifts[l.id]) off.push(item);
      else open.push(item);
    });
    var plans = R.planMany(S.net, st.node, open.map(function (x) { return x.lift.b; }), o);
    open.forEach(function (item, i) {
      var plan = item.plan = plans[i];
      if (!plan) none.push(item);
      else if (!plan.clean) hard.push(item);
      else if (S.liftSafe && !S.liftSafe[item.i].ok) trap.push(item);
      else good.push(item);
    });
    function byTime(a, b) { return a.plan.minutes - b.plan.minutes; }
    good.sort(byTime); hard.sort(byTime); trap.sort(byTime);
    function row(x, bad, isTrap) {
      var p = x.plan, l = x.lift, here = p && !p.steps.length;
      var via = here ? tr('You are at this lift') : p ? p.steps.filter(function (s) { return s.kind !== 'walk'; }).slice(0, 3).map(function (s) {
        return s.kind === 'run' ? trailName(s.name) : (s.kind === 'up' ? '↑ ' : '↓ ') + s.name;
      }).join(LIST_SEP) : '';
      var sub = bad ? tr('Needs a harder run: {list}', { list: p.steps.filter(function (s) { return s.above; }).map(function (s) { return tr('{name} ({level})', { name: trailName(s.name), level: diffLow(s.diff) }); }).slice(0, 2).join(LIST_SEP) })
        : (p && p.rideDown ? tr('Includes a gondola ride down') + ' · ' : '') + tr('via {list}', { list: via });
      if (here) sub = via;
      if (isTrap) { sub = topWarning(x.i); bad = true; }
      else if (!bad && l._state && (l._state.code === 'open' || l._state.code === 'night' || l._state.code === 'wait')) sub += ' · ' + l._state.text;
      return '<button class="row' + (bad ? ' bad' : '') + '" data-lift="' + x.i + '" type="button"><i class="sw lift"></i><span class="t"><b>' + esc(l.name) + '</b><span>' + esc(sub) + '</span></span>' +
        '<span class="m">' + (here ? '' : tr('{n} min', { n: p.minutes })) + '<span>' + esc(resName(l.resort)) + '</span></span></button>';
    }
    var html = '<div class="head"><h2>' + tr('Easy way to…') + '</h2></div><p class="sub">' + tr(S.pos.source === 'pretend' ? 'From where you are (practice spot), showing {level}. You can also tap any spot on the map.' : 'From where you are, showing {level}. You can also tap any spot on the map.', { level: levelLow() }) + '</p>';
    if (S.home) html += '<div class="rows"><button class="row" data-act="go-home" type="button"><i class="sw" style="background:#8a5a14"></i><span class="t"><b>' + tr('Back to my lodge') + '</b><span>' + tr('The spot you saved') + '</span></span></button></div>';
    html += '<h3>' + tr('Lifts you can reach ({level})', { level: levelLow() }) + '</h3><div class="rows">' +
      (good.length ? good.map(function (x) { return row(x, false); }).join('') : '<p class="verdict bad">' + tr('No lift can be reached within your level from here.') + '</p>') + '</div>';
    if (trap.length) html += '<h3>' + tr('Don’t ride these: no easy way down from the top') + '</h3><div class="rows">' + trap.map(function (x) { return row(x, false, true); }).join('') + '</div>';
    if (hard.length) html += '<h3>' + tr('Only by a harder run') + '</h3><div class="rows">' + hard.map(function (x) { return row(x, true); }).join('') + '</div>';
    var eats = d.places.filter(function (p) { return p.kind === 'food' || p.kind === 'toilets'; }).map(function (p) {
      return { p: p, dist: R.dist(S.pos.lat, S.pos.lon, p.lat, p.lon) };
    }).sort(function (a, b) { return a.dist - b.dist; }).slice(0, 8);
    if (eats.length) {
      html += '<h3>' + tr('Food and toilets nearby') + '</h3><div class="rows">' + eats.map(function (x) {
        return '<button class="row" data-place="' + d.places.indexOf(x.p) + '" type="button"><span class="t"><b>' + esc(x.p.kind === 'toilets' ? tr('Toilets') : x.p.name) + '</b><span>' +
          (x.p.kind === 'food' ? tr('Food') : tr('WC')) + ' · ' + tr('{ele} m up', { ele: x.p.ele }) + '</span></span><span class="m">' + metres(x.dist) + '<span>' + tr('straight line') + '</span></span></button>';
      }).join('') + '</div>';
    }
    if (off.length) {
      html += '<h3>' + tr('Not running now') + '</h3><div class="rows">' + off.map(function (x) {
        var stt = x.lift._state || {};
        return '<button class="row dim" data-liftinfo="' + x.i + '" type="button"><i class="sw lift"></i><span class="t"><b>' + esc(x.lift.name) + '</b><span>' + esc(stt.note ? tr('{status}: {note}', { status: stt.text || '', note: stt.note }) : (stt.text || '')) + '</span></span><span class="m"><span>' + esc(resName(x.lift.resort)) + '</span></span></button>';
      }).join('') + '</div>';
    }
    html += '<p class="fine">' + liveLine() + '</p>';
    if (none.length) html += '<p class="fine">' + tr('No way at all to: {list}.', { list: none.map(function (x) { return esc(x.lift.name); }).join(LIST_SEP) }) + '</p>';
    return html;
  }

  function goalForPoint(lat, lon, name) {
    var s = snap(lat, lon, 350);
    return s ? { name: name, nodes: [s.node], lat: lat, lon: lon } : null;
  }

  function liftLive(l) {
    var st = l._state || { code: 'unknown' };
    if (l.resort === 'Moiwa') return '';
    if (st.code === 'unknown') return '<p class="verdict note">' + tr('No live status for this lift right now. Check the lift boards.') + '</p>';
    var cls = st.code === 'open' ? 'good' : st.code === 'night' || st.code === 'wait' ? 'note' : 'bad';
    return '<p class="verdict ' + cls + '">' + (st.note ? tr('{status}. {note}', { status: esc(st.text), note: esc(st.note) }) : esc(st.text)) + '</p>';
  }
  function runNotes(r) {
    var html = '';
    if (r.liveHard) html += '<p class="verdict bad">' + tr('Resort note today: “{comment}”. Treated as black.', { comment: esc(feedNote(r.live.comment)) }) + '</p>';
    if (r.liveClosed) html += '<p class="verdict bad">' + tr('The resort feed says this run is closed right now.') + '</p>';
    else if (r.live && r.live.status === 'OPEN') html += '<p class="verdict good">' + tr('Open') + (r.live.comment && !r.liveHard ? ' · ' + esc(feedNote(r.live.comment)) : '') + '</p>';
    if (r.note) html += '<p class="fine" style="margin:0 2px 8px">' + esc(tr(r.note)) + '</p>';   // notes written for the app in tools/build_data.py
    return html;
  }

  var COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
  /* Which way a run faces: the direction you ski towards, from its top to its bottom. */
  function facing(r) {
    if (!r.pts || r.pts.length < 2) return '';
    var a = r.pts[0], b = r.pts[r.pts.length - 1];
    return COMPASS[Math.round(R.bearing(a[0], a[1], b[0], b[1]) / 45) % 8];
  }
  /* The runs you can start on from the top of a lift, hardest last. */
  function runsFromTop(l) {
    var E = S.data.graph.edges, seen = {}, out = [], start = [l.t];
    S.net.adj[l.t].forEach(function (ei) { if (E[ei][2] === R.T_LINK) start.push(E[ei][1]); });
    start.forEach(function (n) {
      S.net.adj[n].forEach(function (ei) {
        var e = E[ei];
        if (e[2] !== R.T_RUN) return;
        var r = S.data.runs[e[3]], key = (r.name || 'Connecting trail') + '|' + r.diff;
        if (seen[key]) return;
        seen[key] = 1;
        out.push({ name: r.name || 'Connecting trail', diff: r.diff });
      });
    });
    return out.sort(function (a, b) { return a.diff - b.diff || (a.name === 'Connecting trail') - (b.name === 'Connecting trail'); });
  }

  function showInfo(f) {
    S.info = f;
    pin('info', f.lat, f.lon);
    var html, btns = '';
    if (f.kind === 'run') {
      var r = f.run, closed = !!S.closed.runs[r.id];
      html = head('<i class="tag d' + r.diff + '">' + diffTag(r.diff) + '</i> ' + esc(r.name || tr('Unnamed trail'))) +
        (r.diff > S.level ? '<p class="verdict bad">' + tr('Above your level ({level}).', { level: levelLow() }) + '</p>' : '') +
        runNotes(r) +
        '<div class="facts"><div>' + tr('Length') + '<b>' + (r.len ? metres(r.len) : '–') + '</b></div><div>' + tr('Drops') + '<b>' + (r.top != null ? tr('{n} m', { n: r.top - r.bottom }) : '–') + '</b></div>' +
        '<div>' + tr('Average slope') + '<b>' + (r.avgDeg != null ? tr('about {n}°', { n: Math.round(r.avgDeg) }) : '–') + '</b></div>' +
        '<div>' + tr('Flat parts') + '<b>' + (r.flat >= 60 ? tr('about {dist}', { dist: metres(r.flat) }) : tr('none found')) + '</b></div>' +
        (facing(r) ? '<div>' + tr('Faces') + '<b>' + tr(facing(r)) + '</b></div>' : '') + (r.resort ? '<div>' + tr('Resort') + '<b>' + esc(resName(r.resort)) + '</b></div>' : '') + '</div>' +
        '<p class="fine" style="margin:0 2px 8px">' + tr(r.lit ? 'Lit at night. Slope and flat parts are worked out from height data, so treat them as a guide.' : 'Slope and flat parts are worked out from height data, so treat them as a guide.') + '</p>';
      if (r.id) btns += '<button class="big ghost" data-act="close-run" type="button">' + (closed ? tr('Mark open again') : trAs('Closed today (button)', 'Closed today')) + '</button>';
    } else if (f.kind === 'lift') {
      var l = f.lift, lc = !!S.closed.lifts[l.id], li = S.data.lifts.indexOf(l), tw = topWarning(li);
      var kind = tr(l.type === 'gondola' ? 'Gondola' : l.type === 'mixed_lift' ? 'Chair + gondola' : l.type === 'magic_carpet' ? 'Magic carpet' : 'Chairlift');
      html = head('<i class="tag lift">' + tr('LIFT') + '</i> ' + esc(l.name)) +
        (l.resort === 'Moiwa' ? '' : tw ? '<p class="verdict bad">' + tr('{warning}. Don’t ride it at your level.', { warning: tw }) + '</p>'
          : '<p class="verdict good">' + tr('From the top there is a way down within your level ({level}).', { level: levelLow() }) + '</p>') +
        liftLive(l) +
        '<div class="facts"><div>' + tr('Ride') + '<b>' + tr('about {n} min', { n: Math.round(l.minutes) }) + '</b></div><div>' + tr('Climbs') + '<b>' + tr('{n} m', { n: l.topEle - l.bottomEle }) + '</b></div>' +
        '<div>' + tr('Type') + '<b>' + (l.seats ? tr('{type}, {n} seats', { type: esc(kind), n: esc(l.seats) }) : esc(kind)) + '</b></div>' +
        '<div>' + tr('Top at') + '<b>' + tr('{n} m', { n: l.topEle }) + '</b></div></div>' +
        (function () {
          var list = l.resort === 'Moiwa' ? [] : runsFromTop(l);
          if (!list.length) return '';
          return '<h3>' + tr('From the top you can take') + '</h3><div class="k-chips" style="flex-wrap:wrap">' + list.slice(0, 8).map(function (x) {
            return '<span class="k-chip"><i class="k-line" style="background:' + COLOR[x.diff] + '"></i>' + esc(x.diff > S.level ? tr('{name} (above your level)', { name: trailName(x.name) }) : trailName(x.name)) + '</span>';
          }).join('') + '</div>';
        })() +
        '<p class="fine" style="margin:0 2px 8px">' + (function () {
          var moiwa = l.resort === 'Moiwa';
          if (!moiwa && !l.down) return esc(resName(l.resort));
          return tr(moiwa ? (l.down ? '{resort} is a separate resort: the Niseko United pass does not cover it. You can ride this one down as well.' : '{resort} is a separate resort: the Niseko United pass does not cover it.')
            : '{resort} You can ride this one down as well.', { resort: esc(resName(l.resort)) });
        })() + '</p>';
      btns += '<button class="big ghost" data-act="close-lift" type="button">' + (lc ? tr('Mark open again') : trAs('Closed today (button)', 'Closed today')) + '</button>';
    } else {
      html = head(f.title ? esc(f.title) : tr('This spot')) + '<p class="sub">' + (f.title ? esc(f.sub || '') : tr('Not on a marked run or lift.')) + '</p>';
      btns += '<button class="big ghost" data-act="save-home" type="button">' + tr('Save as my lodge') + '</button>';
    }
    html += '<div class="btns"><button class="big" data-act="go-info" type="button">' + (f.kind === 'lift' ? tr('Take me to this lift') : tr('Take me here')) + '</button>' + btns +
      (S.practice ? '<button class="big ghost" data-act="pretend" type="button">' + tr('Pretend I’m here') + '</button>' : '') + '</div>';
    sheet(html, 'info');
  }

  function seg(id, value, items) {
    return '<div class="seg" id="' + id + '">' + items.map(function (it) {
      return '<button type="button" data-v="' + it[0] + '" class="' + (String(it[0]) === String(value) ? 'on' : '') + '">' + it[1] + '</button>';
    }).join('') + '</div>';
  }
  function toggle(act, on, title, sub) {
    return '<button class="toggle' + (on ? ' on' : '') + '" data-act="' + act + '" type="button" role="switch" aria-checked="' + !!on + '"><span class="t">' + title + '<span>' + sub + '</span></span><span class="k"></span></button>';
  }
  function showSettings() {
    var nClosed = Object.keys(S.closed.lifts).length + Object.keys(S.closed.runs).length;
    sheet(head(tr('Settings'), tr('Done')) +
      '<div class="field"><div class="label">' + tr('Runs I’m happy on') + '</div>' + seg('s-level', S.level, [[0, '<i class="sw d0"></i>' + tr('Green only')], [1, '<i class="sw d0"></i><i class="sw d1"></i>' + tr('Green + red')], [3, tr('All')]]) + '</div>' +
      '<div class="field"><div class="label">' + tr('I’m on') + '</div>' + seg('s-ride', S.ride, [['ski', tr('Skis')], ['board', tr('Snowboard')]]) + '</div>' +
      '<div class="field"><div class="label">Language 语言</div>' + seg('s-lang', I18N.lang(), [['en', 'English'], ['zh', '中文']]) + '</div>' +
      '<div class="rows">' +
      toggle('t-practice', S.practice, tr('Practice mode'), tr('Tap the map to pretend you are standing there. Good for planning indoors.')) +
      toggle('t-keepon', S.keepOn, tr('Keep the screen on'), tr('Uses more battery. Cold drains it faster.')) +
      toggle('t-live', S.useLive, tr('Use live lift status'), liveLine()) +
      (nClosed ? '<button class="row" data-act="clear-closed" type="button"><span class="t"><b>' + tr('Clear “closed today” marks') + '</b><span>' + tr('{n} marked', { n: nClosed }) + '</span></span></button>' : '') +
      (S.home ? '<button class="row" data-act="forget-home" type="button"><span class="t"><b>' + tr('Forget my lodge') + '</b><span>' + tr('Removes the saved spot') + '</span></span></button>' : '') +
      '<button class="row" data-act="reload" type="button"><span class="t"><b>' + tr('Check for a newer version') + '</b><span>' + tr('Map built {date}', { date: esc(S.data.meta.built) }) + '</span></span></button>' +
      '</div>' +
      '<p class="fine">' + tr('Unofficial. Runs and lifts come from OpenStreetMap volunteers; heights and photos from GSI Japan. Lift status is read from the public Niseko United feed and can lag, so check the lift boards too. Your location never leaves this phone.') + '</p>', 'settings');
  }
  function showLook() {
    sheet(head(tr('Map look'), tr('Done')) +
      '<div class="field"><div class="label">' + tr('Background') + '</div>' + seg('s-look', S.look, [['trail', tr('Trail map')], ['photo', tr('Satellite')], ['street', tr('Street map')]]) + '</div>' +
      '<div class="rows">' +
      toggle('t-tilt', S.tilt, tr('3D view'), tr('Tilts the map over the real shape of the mountain. Off: flat, which is easier to read.')) +
      toggle('t-stay', S.showStay, tr('Show places to stay'), tr('Hotels, lodges and apartments by name.')) +
      toggle('t-shop', S.showShop, tr('Show shops'), tr('Convenience stores, rental and sports shops.')) +
      toggle('t-steep', S.steep, tr('Show how steep the ground is'), tr('Tints the slopes by steepness, worked out from height data.')) +
      (S.steep && S.slopeBands ? '<div class="k-bands">' + S.slopeBands.map(function (b) {
        return '<span class="k-band"><i style="background:' + (b.alpha ? b.color : '#fff') + ';opacity:' + (b.alpha ? Math.min(1, b.alpha + 0.35) : 1) + '"></i><b>' + esc(tr(b.label)) + '</b><small>' + esc(tr(b.who)) + '</small></span>';
      }).join('') + '</div>' : '') +
      '<a class="row" href="https://www.niseko.ne.jp/en/wp-content/uploads/2026/09/2026-27_NU_Trail-Map_EN-scaled.jpg" target="_blank" rel="noopener"><span class="t"><b>' + tr('Official Niseko United trail map') + '</b><span>' + tr('Opens the resort’s own picture') + '</span></span></a>' +
      '<a class="row" href="https://www.grand-hirafu.jp/datas/files/2026/10/26/0d915af57aee2e71fb199905daecf53f22856e95.pdf" target="_blank" rel="noopener"><span class="t"><b>' + tr('Official Grand Hirafu trail map') + '</b><span>' + tr('Opens the resort’s own PDF') + '</span></span></a>' +
      '</div>' +
      '<p class="fine">' + tr('Trail map is drawn from real map data and works without signal once it has loaded. Satellite is a summer photo; it and the street map need signal. Steepness is a guide only: narrow tracks cut across a steep hillside read steeper than they ski.') + '</p>', 'look');
  }
  /* The full key: every line, dot and badge drawn the way the map draws it (16 Dec: Charlie asked for a key for
     every kind of line). Opened from the key button on the map, the "All lines and dots" chip, or More. */
  var KEY_BG = '#f2f7f7';
  function keySample(inner) { return '<svg class="key-s" viewBox="0 0 48 20" width="48" height="20" aria-hidden="true"><rect width="48" height="20" rx="6" fill="' + KEY_BG + '"/>' + inner + '</svg>'; }
  function keyLine(color, o) {
    o = o || {};
    var w = o.w || 3.4, d = 'M5 10H43';
    return keySample((o.halo ? '<path d="' + d + '" stroke="' + o.halo + '" stroke-opacity="0.6" stroke-width="12" stroke-linecap="round"/>' : '') +
      (o.casing === false ? '' : '<path d="' + d + '" stroke="' + (o.casing || '#ffffff') + '" stroke-width="' + (w + 3.6) + '" stroke-linecap="round"/>') +
      '<path d="' + d + '" stroke="' + color + '" stroke-width="' + w + '" stroke-linecap="round"' + (o.dash ? ' stroke-dasharray="' + o.dash + '"' : '') + (o.faded ? ' stroke-opacity="0.55"' : '') + '/>' + (o.extra || ''));
  }
  function keyDot(fill, stroke, r) { return keySample('<circle cx="24" cy="10" r="' + (r || 5) + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="2"/>'); }
  function keyBadge(name, bg) { return '<span class="key-b" style="background:' + bg + '">' + (window.SkiIcons ? SkiIcons.svg(name, 15, '#ffffff') : '') + '</span>'; }
  function keyRow(sample, text) { return '<div class="key-row">' + sample + '<span>' + text + '</span></div>'; }
  function showKey() {
    var dots = '<path d="M5 10H43" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="0.1 5"/>';
    var arrows = '<path d="M15 7l4 3-4 3M27 7l4 3-4 3" stroke="#ffffff" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round"/>';
    var html = head(tr('What the map shows')) +
      '<h3 class="key-h">' + tr('Ski runs') + '</h3>' +
      keyRow(keyLine(COLOR[0]), tr('<b>Green</b>: easy, for beginners')) +
      keyRow(keyLine(COLOR[1]), tr('<b>Red</b>: medium')) +
      keyRow(keyLine(COLOR[2]), tr('<b>Black</b>: hard')) +
      keyRow(keyLine(COLOR[2], { dash: '5 4' }), tr('<b>Dashed</b>: expert only, or closed today')) +
      keyRow(keyLine(COLOR[1], { faded: true, w: 2.4 }), tr('<b>Thin and faded</b>: above the level you chose')) +
      keyRow(keyLine(COLOR[0], { extra: arrows }), tr('<b>White arrows</b> point downhill')) +
      '<h3 class="key-h">' + tr('Lifts and gondolas') + '</h3>' +
      keyRow(keyLine(LIFT_COLOR, { w: 3.3 }) + keyBadge('gondola', LIFT_COLOR), tr('<b>Gondola</b>: closed cabins (the cabin badge sits on the line)')) +
      keyRow(keyLine(LIFT_COLOR, { w: 2.2 }) + keyBadge('chairlift', LIFT_COLOR), tr('<b>Chairlift</b> (the chair badge sits on the line)')) +
      keyRow(keyLine(LIFT_COLOR, { w: 2, casing: false, dash: '3 5', faded: true }), tr('<b>Dashed lift</b>: not running right now')) +
      keyRow(keyDot(LIFT_COLOR, '#ffffff'), tr('<b>Filled dot</b>: bottom station, where you get on')) +
      keyRow(keyDot('#ffffff', LIFT_COLOR), tr('<b>Open dot</b>: top station')) +
      keyRow(keyDot('#e02b30', '#ffffff', 6), tr('<b>Red dot at a top</b>: no way down from there at your level')) +
      '<h3 class="key-h">' + tr('Your way, once you pick where to go') + '</h3>' +
      keyRow(keyLine(ROUTE_SKI, { casing: false, w: 0.1, halo: ROUTE_SKI, extra: dots }), tr('<b>Blue</b>: ski this part')) +
      keyRow(keyLine(ROUTE_LIFT, { casing: false, w: 0.1, halo: ROUTE_LIFT, extra: dots }), tr('<b>Violet</b>: ride this lift')) +
      keyRow(keyLine(ROUTE_WALK, { casing: false, w: 0.1, halo: ROUTE_WALK, extra: dots }), tr('<b>Grey</b>: walk or slide across')) +
      keyRow(keyLine(ROUTE_ABOVE, { casing: false, w: 0.1, halo: ROUTE_ABOVE, extra: dots }), tr('<b>Red</b>: harder than your level')) +
      keyRow(keySample('<circle cx="24" cy="10" r="8" fill="' + ROUTE_SKI + '" stroke="#fff" stroke-width="2"/><text x="24" y="14" text-anchor="middle" font-size="11" font-weight="700" fill="#fff">2</text>'), tr('<b>Numbers</b>: the steps, the same as in the list')) +
      '<h3 class="key-h">' + tr('You and your family') + '</h3>' +
      keyRow(keySample('<circle cx="24" cy="10" r="9" fill="#1f6fe0" fill-opacity="0.12" stroke="#1f6fe0" stroke-opacity="0.6"/><path d="M24 10 19 1h10Z" fill="#1f6fe0" fill-opacity="0.55"/><circle cx="24" cy="10" r="4.5" fill="#1f6fe0" stroke="#fff" stroke-width="2"/>'),
        tr('<b>Blue dot</b>: you. The fan shows which way the phone points; the pale circle, how sure the GPS is')) +
      keyRow(keyDot('#8a39c9', '#ffffff'), tr('<b>Purple dot</b>: a practice spot, not your real place')) +
      keyRow(keySample('<circle cx="24" cy="10" r="8" fill="#f59e0b" stroke="#fff" stroke-width="2"/><text x="24" y="14" text-anchor="middle" font-size="10" font-weight="700" fill="#fff">M</text>'), tr('<b>Round letter</b>: a family member who shares their place')) +
      '<h3 class="key-h">' + tr('Places') + '</h3>' +
      keyRow(keyBadge('food', '#20232a'), tr('Food and drink')) +
      keyRow(keyBadge('wc', '#20232a'), tr('Toilets')) +
      keyRow(keyBadge('firstaid', '#e5343a'), tr('First aid and ski patrol')) +
      '<h3 class="key-h">' + tr('Everything else') + '</h3>' +
      keyRow(keyLine('#ffffff', { casing: '#c3ccd4', w: 4 }), tr('<b>Road</b> (white with a grey edge)')) +
      keyRow(keyLine('#9fbcc0', { casing: false, w: 1.1 }), tr('<b>Thin grey-green lines</b>: height, every 50 m (thicker every 250 m)')) +
      keyRow(keyLine('#9fc3e6', { casing: false, w: 2 }), tr('<b>Light blue</b>: stream')) +
      '<p class="fine">' + tr('Tap the target button once to follow yourself, twice to make the map turn with you. Tap any run or lift for its details.') + '</p>';
    sheet(html, 'key');
  }

  var toastTimer = null;
  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, ms || 3800);
  }

  function setLevel(v) { S.level = Number(v); store.set('level', S.level); recheck(); refresh(); updateStatus(); if (S.route) goTo(S.route.goal, true); emit('level', S.level); }
  function setRide(v) { S.ride = v; store.set('ride', v); if (S.route) goTo(S.route.goal, true); }
  function setPractice(on) {
    S.practice = on; store.set('practice', on);
    if (!on && S.pos && S.pos.source === 'pretend') {
      S.pos = null; dotFix = null;
      if (meOn) { me.remove(); meOn = false; }
      if (S.ready) map.getSource('acc').setData(EMPTY);
    }
    updateStatus();
    if (on) toast(tr('Practice mode: tap the map, then “Pretend I’m here”.'), 5000);
  }
  /* First press: show me and follow. Second press: turn the map with the phone. Third: back to follow. */
  function locateMe() {
    startCompass();
    if (S.pos && S.pos.source === 'pretend' && S.practice) { setFollow('fixed'); centerOnMe(true); return; }
    if (!S.pos) { startGPS(true); setFollow('fixed'); toast(tr('Finding you…')); return; }
    if (navigating()) { if (!S.follow) toast(tr(S.northUp ? 'North is at the top.' : 'The way ahead is at the top.')); setFollow('fixed'); centerOnMe(true); return; }
    if (S.follow === 'fixed' && S.heading !== null) { setFollow('compass'); toast(tr('The map now turns with you.')); }
    else {
      if (S.follow === 'fixed') toast(tr(S.compassNo ? 'The phone said no to the compass. Close Easy Way fully, open it again and choose Allow.'
        : 'No compass reading yet. If the phone asks about motion and orientation, choose Allow, then tap again.'), 6000);
      setFollow('fixed');
    }
    centerOnMe(true);
  }

  /* ------------------------------------------------------------------ taps */
  $('sheet').addEventListener('click', function (ev) {
    var b = ev.target.closest('button');
    if (!b) return;
    var act = b.getAttribute('data-act'), f = S.info, parentSeg = b.parentNode && b.parentNode.id;
    if (b.hasAttribute('data-tile')) { var tl = tiles.filter(function (x) { return x.id === b.getAttribute('data-tile'); })[0]; if (tl && tl.run) tl.run(); return; }
    if (b.hasAttribute('data-more')) { var mi = moreItems.filter(function (x) { return x.id === b.getAttribute('data-more'); })[0]; if (mi && mi.run) mi.run(); return; }
    if (b.hasAttribute('data-filter')) { searchFilter = b.getAttribute('data-filter'); showSearch(($('q') || {}).value || ''); return; }
    if (b.hasAttribute('data-pickme')) { choosePlace(S.pick, null, true); return; }
    if (b.hasAttribute('data-pickhome')) { choosePlace(S.pick, placeFromHit({ kind: 'home' })); return; }
    if (b.hasAttribute('data-lap')) { goPlan(lapSpec(+b.getAttribute('data-lap'))); return; }
    if (b.hasAttribute('data-hit')) {
      var hit = S.hits && S.hits[+b.getAttribute('data-hit')];
      if (!hit) return;
      if (S.pick) { choosePlace(S.pick, placeFromHit(hit)); return; }
      Ski.mapview.flyTo({ lat: hit.lat, lon: hit.lon, zoom: 15.5 });
      if (hit.kind === 'lift') showInfo({ kind: 'lift', lift: S.data.lifts[hit.i], lat: hit.lat, lon: hit.lon });
      else if (hit.kind === 'run') showInfo({ kind: 'run', run: hit.run, lat: hit.lat, lon: hit.lon });
      else showInfo({ kind: 'spot', lat: hit.lat, lon: hit.lon, title: hit.name, sub: hit.sub });
      return;
    }
    if (parentSeg === 's-level') { setLevel(b.getAttribute('data-v')); showSettings(); return; }
    if (parentSeg === 's-ride') { setRide(b.getAttribute('data-v')); showSettings(); return; }
    if (parentSeg === 's-lang') { setLanguage(b.getAttribute('data-v')); return; }
    if (parentSeg === 's-look') { S.look = b.getAttribute('data-v'); store.set('look', S.look); applyLook(); showLook(); return; }
    if (b.hasAttribute('data-lift')) { var l = S.data.lifts[+b.getAttribute('data-lift')]; goTo({ name: l.name, nodes: [l.b], lift: +b.getAttribute('data-lift') }); return; }
    if (b.hasAttribute('data-liftinfo')) { var li2 = S.data.lifts[+b.getAttribute('data-liftinfo')]; showInfo({ kind: 'lift', lift: li2, lat: li2.pts[0][0], lon: li2.pts[0][1] }); return; }
    if (b.hasAttribute('data-place')) {
      var p = S.data.places[+b.getAttribute('data-place')], g = goalForPoint(p.lat, p.lon, p.kind === 'toilets' ? tr('toilets') : placeName(p));
      if (g) goTo(g); else toast(tr('That place is too far from the runs to plan a way.'));
      return;
    }
    switch (act) {
      case 'close': pin('info', null); back(); break;
      case 'search': showSearch(''); break;
      case 'settings': showSettings(); break;
      case 'key': showKey(); break;
      case 'open-go': setTab('go'); break;
      case 'end': endRoute(); break;
      case 'pick-from': case 'pick-to': case 'pick-via': S.pick = act.slice(5); searchFilter = 'all'; showSearch(''); break;
      case 'plan-go': planFromCard(); break;
      case 'plan-clear-via': S.plan.via = null; if (S.route && S.route.spec && !S.route.spec.ride) endRouteQuiet(); setTab('go'); break;
      case 'plan-from-me': S.plan.from = null; if (S.route && S.route.spec && S.route.spec.ride != null) goPlan(Object.assign({}, S.route.spec, { from: null })); else planFromCard(); break;
      case 'plan-swap':
        var P = S.plan, here = startPoint();
        var oldFrom = P.from || (here ? { name: tr('Where I am now'), nodes: [here.node], lat: S.pos.lat, lon: S.pos.lon } : null);
        if (!P.to && !P.from) { toast(tr('Choose where to go first.')); break; }
        P.from = P.to || null; P.to = oldFrom;
        if (S.route) endRouteQuiet();
        if (P.to) planFromCard(); else setTab('go');
        break;
      case 'fit': fitRoute(); break;
      case 'toggle-small': S.small = !S.small; showRoute(); break;
      case 'locate': showIdle(); locateMe(); break;
      case 'locate-retry': showIdle(); startCompass(); startGPS(true); setFollow('fixed'); toast(tr('Asking the phone for your location…')); break;
      case 'practice-on': setPractice(true); showIdle(); break;
      case 'go-home': goTo(goalForPoint(S.home.lat, S.home.lon, tr('my lodge')) || { name: tr('my lodge'), nodes: [] }); break;
      case 'go-info':
        if (f.kind === 'lift') goTo({ name: f.lift.name, nodes: [f.lift.b], lift: S.data.lifts.indexOf(f.lift) });
        else {
          var goal = goalForPoint(f.lat, f.lon, f.kind === 'run' ? (f.run.name || tr('that trail')) : tr('that spot'));
          if (goal) goTo(goal); else toast(tr('That spot is too far from the runs to plan a way.'));
        }
        break;
      case 'pretend':
        setPos({ lat: f.lat, lon: f.lon, acc: 5, source: 'pretend', t: Date.now() });
        pin('info', null);
        back();
        break;
      case 'save-home': S.home = { lat: f.lat, lon: f.lon }; store.set('home', S.home); drawHome(); toast(tr('Saved. Find it on the Go tab.')); showIdle(); pin('info', null); break;
      case 'forget-home': S.home = null; store.set('home', null); drawHome(); showSettings(); break;
      case 'close-run': if (S.closed.runs[f.run.id]) delete S.closed.runs[f.run.id]; else S.closed.runs[f.run.id] = 1; store.set('closed', S.closed); recheck(); refresh(); showInfo(f); if (S.route) goTo(S.route.goal, true); break;
      case 'close-lift': if (S.closed.lifts[f.lift.id]) delete S.closed.lifts[f.lift.id]; else S.closed.lifts[f.lift.id] = 1; store.set('closed', S.closed); recheck(); refresh(); showInfo(f); if (S.route) goTo(S.route.goal, true); break;
      case 'clear-closed': S.closed = { day: today(), lifts: {}, runs: {} }; store.set('closed', S.closed); recheck(); refresh(); showSettings(); break;
      case 't-practice': setPractice(!S.practice); showSettings(); break;
      case 't-live': S.useLive = !S.useLive; store.set('useLive', S.useLive); recheck(); refresh(); if (S.useLive) fetchLive(); if (S.route) goTo(S.route.goal, true); showSettings(); break;
      case 't-stay': S.showStay = !S.showStay; store.set('showStay', S.showStay); applyPlaces(); showLook(); break;
      case 't-shop': S.showShop = !S.showShop; store.set('showShop', S.showShop); applyPlaces(); showLook(); break;
      case 't-steep': S.steep = !S.steep; show('slope', S.steep); showLook(); emit('look', S.look); break;
      case 't-keepon': setKeepOn(!S.keepOn); break;
      case 't-tilt': S.tilt = !S.tilt; store.set('tilt2', S.tilt); applyTilt(); showLook(); break;
      case 'reload': location.reload(); break;
    }
  });
  function back() { showIdle(); }
  $('tabs').addEventListener('click', function (ev) {
    var b = ev.target.closest('button[data-tab]');
    if (!b) return;
    startCompass();
    if (b.getAttribute('data-tab') === S.tab && S.view !== 'idle') { back(); return; }
    setTab(b.getAttribute('data-tab'));
  });
  $('sheet-grab').addEventListener('pointerdown', function (ev) {
    if (!ev.isPrimary || ev.button !== 0 || sheetDrag) return;   // a second finger is ignored
    sheetClickSuppressed = false;
    startSheetDrag(ev.clientY, ev.pointerId, false);
    this.setPointerCapture(ev.pointerId);
  });
  $('sheet-grab').addEventListener('pointermove', function (ev) {
    if (!sheetDrag || ev.pointerId !== sheetDrag.id) return;
    moveSheetDrag(ev.clientY);
    if (sheetDrag && sheetDrag.moved) ev.preventDefault();
  });
  $('sheet-grab').addEventListener('pointerup', function (ev) {
    if (!sheetDrag || ev.pointerId !== sheetDrag.id) return;
    if (sheetDrag.moved) ev.preventDefault();
    finishSheetDrag(false);
  });
  ['pointercancel', 'lostpointercapture'].forEach(function (name) {
    $('sheet-grab').addEventListener(name, function (ev) {
      if (sheetDrag && ev.pointerId === sheetDrag.id) finishSheetDrag(name === 'pointercancel');
    });
  });
  /* Dragging the panel's content moves the panel only when the content cannot scroll that way: the list is at its
     top and the finger pulls down, or the panel is small. Otherwise the content scrolls as usual. */
  var bodyTouch = null;
  function touchById(list, id) { for (var i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i]; return null; }
  $('sheet-body').addEventListener('touchstart', function (ev) {
    if (ev.touches.length !== 1 || sheetDrag) { bodyTouch = null; return; }
    var t = ev.touches[0];
    bodyTouch = { id: t.identifier, x: t.clientX, y: t.clientY, decided: false };
  }, { passive: true });
  $('sheet-body').addEventListener('touchmove', function (ev) {
    if (!bodyTouch) return;
    if (ev.touches.length > 1) { if (sheetDrag && sheetDrag.body) finishSheetDrag(true); bodyTouch = null; return; }
    var t = touchById(ev.touches, bodyTouch.id);
    if (!t) return;
    if (!bodyTouch.decided) {
      var dx = t.clientX - bodyTouch.x, dy = t.clientY - bodyTouch.y;
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      bodyTouch.decided = true;
      if (Math.abs(dy) > Math.abs(dx) && (sheetIsSmall() || (dy > 0 && $('sheet-body').scrollTop <= 0))) startSheetDrag(bodyTouch.y, 'touch', true);
      else { bodyTouch = null; return; }
    }
    if (sheetDrag && sheetDrag.body) { ev.preventDefault(); moveSheetDrag(t.clientY); }
  }, { passive: false });
  ['touchend', 'touchcancel'].forEach(function (name) {
    $('sheet-body').addEventListener(name, function () {
      if (sheetDrag && sheetDrag.body) finishSheetDrag(name === 'touchcancel');
      bodyTouch = null;
    });
  });
  $('sheet-grab').addEventListener('click', function (ev) {
    // A drag's compatibility click must not toggle the sheet straight back open.
    if (sheetClickSuppressed && ev.detail !== 0) { sheetClickSuppressed = false; return; }
    setSheetSmall(!$('sheet').classList.contains('is-small'));
  });
  $('sheet-grab').addEventListener('keydown', function (ev) {
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown' && ev.key !== 'Escape') return;
    ev.preventDefault();
    finishSheetDrag(true);
    setSheetSmall(ev.key !== 'ArrowUp');
  });
  window.addEventListener('resize', sizeSheet);
  window.addEventListener('orientationchange', function () { sheetVH = 0; setTimeout(sizeSheet, 250); });
  sizeSheet();
  $('btn-look').addEventListener('click', function () { if (S.view === 'look') back(); else showLook(); });
  $('btn-view').addEventListener('click', function () { S.tilt = !S.tilt; store.set('tilt2', S.tilt); applyTilt(); toast(S.tilt ? tr('3D view. Two fingers turn and tilt.') : tr('Flat view.')); });
  $('btn-compass').addEventListener('click', function () {
    var off = Math.abs(((map.getBearing() + 540) % 360) - 180), c = map.getCenter(), north = off < 5;
    if (S.follow === 'compass') setFollow('fixed');
    if (navigating()) {
      S.northUp = !north;
      var want = north ? (S.route.view != null ? S.route.view : routeBearing()) : 0;
      camBusyUntil = performance.now() + 540;
      map.easeTo({ bearing: want, duration: 500 });
      toast(north ? tr('The way ahead is at the top.') : tr('North is at the top.'));
      return;
    }
    map.easeTo({ bearing: north ? summitBearing(c.lat, c.lng) : 0, duration: 500 });
    toast(north ? tr('Uphill is at the top.') : tr('North is at the top.'));
  });
  $('gps').addEventListener('click', function () { if (S.gpsFail) locationHelp(); else locateMe(); });
  $('btn-key').addEventListener('click', function () { if (S.view === 'key') back(); else showKey(); });
  map.on('rotate', drawCompass);
  $('btn-locate').addEventListener('click', locateMe);
  $('status').addEventListener('click', function () {
    startCompass();
    if (S.pos) {
      setFollow(S.follow || 'fixed'); centerOnMe(true);
      if (S.loc && S.loc.run) showInfo({ kind: 'run', run: S.loc.run, lat: S.pos.lat, lon: S.pos.lon });
    } else if (S.gpsFail) locationHelp();
    else locateMe();
  });

  map.on('dragstart', function () { setFollow(false); });
  map.on('touchstart', function () { userTouch = true; });
  map.on('touchend', function () { userTouch = false; kick(); });
  map.on('touchcancel', function () { userTouch = false; });
  map.on('rotatestart', function (e) {
    if (!e.originalEvent) return;
    if (navigating() && S.follow) setFollow(false);
    else if (S.follow === 'compass') setFollow('fixed');
  });
  map.on('click', function (e) {
    if (!S.net) return;
    var lat = e.lngLat.lat, lon = e.lngLat.lng, loc = R.locate(S.net, lat, lon);
    var side = map.unproject([e.point.x + 28, e.point.y]);
    var tol = Math.max(18, R.dist(lat, lon, side.lat, side.lng));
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
    if (S.data) { recheck(); refresh(); }
    // a panel opened from a link (joining the family group, say) stays open
    if (S.view === 'idle') showIdle();
    if (withLocation) { startCompass(); startGPS(true); setFollow('fixed'); }
    updateStatus();
  }
  $('btn-start').addEventListener('click', function () { closeWelcome(true); });
  $('btn-browse').addEventListener('click', function () { closeWelcome(false); });
  (function () {
    var b = $('btn-lang');
    if (!b) return;
    b.textContent = I18N.lang() === 'zh' ? 'English' : '中文';
    b.setAttribute('lang', I18N.lang() === 'zh' ? 'en' : 'zh-Hans');
    b.addEventListener('click', function () { setLanguage(I18N.lang() === 'zh' ? 'en' : 'zh'); });
  })();

  /* ------------------------------------------------------------------ start up */
  if (window.SkiI18n && SkiI18n.translatePage) SkiI18n.translatePage();
  pick('w-level', S.level); pick('w-ride', S.ride);
  showIdle();
  var query = new URLSearchParams(location.search);
  if (S.started || query.has('at')) $('welcome').hidden = true;

  var mapLoaded = new Promise(function (resolve) { map.on('load', resolve); });
  Promise.all([fetch('data.json').then(function (r) { return r.json(); }), mapLoaded]).then(function (res) {
    S.data = res[0];
    // lifts with no name of their own were given a plain English one when the map was built; show it in the chosen language
    S.data.lifts.forEach(function (l) { if (l.name === 'Magic carpet' || l.name === 'Lift') l.name = tr(l.name); });
    S.net = R.prepare(S.data);
    // ski patrol huts, placed at the lift stations the resort's own map names
    [['Ace Quad Lift #3', tr('{name} station', { name: 'Ace Quad Lift #3' })], ['Hanazono Quad #3', tr('{name} station', { name: 'Hanazono Lift #3' })], ['Hanazono Hooded Lift #1', tr('{name} base', { name: 'Hanazono 308' })]].forEach(function (x) {
      var l = S.data.lifts.filter(function (y) { return y.name === x[0]; })[0];
      if (l) S.data.places.push({ kind: 'firstaid', name: 'Ski patrol', note: x[1], lat: l.pts[0][0], lon: l.pts[0][1], ele: l.bottomEle });
    });
    // lift ticket counters (17 Dec), at the buildings the resorts' own pages name; where the map data has the
    // building, its middle, otherwise the bottom station of the lift it serves
    [['.Base (Grand Hirafu)', 42.862048, 140.698370, 312], ['Mountain Center (Grand Hirafu)', 42.864167, 140.701393, 300],
      ['Ace Family lift (Grand Hirafu)', 42.858556, 140.702205, 259], ['Hanazono 308', 42.893133, 140.699994, 303],
      ['Annupuri gondola station', 42.847593, 140.647960, 404], ['Niseko Gondola base (Niseko Village)', 42.846955, 140.684204, 295]].forEach(function (x) {
      S.data.places.push({ kind: 'ticket', name: 'Lift tickets', note: x[0], lat: x[1], lon: x[2], ele: x[3] });
    });
    buildNodeDiff();
    recheck();
    addLayers();
    restyle();
    applyLook();
    applyPlaces();
    mapIcons();
    drawCompass();
    fetchLive();
    updateStatus();
    var hb = [];
    S.data.lifts.forEach(function (l) { if (l.resort === 'Grand Hirafu') hb = hb.concat(l.coords); });
    var b = new maplibregl.LngLatBounds(hb[0], hb[0]);
    hb.forEach(function (c) { b.extend(c); });
    map.fitBounds(b, { padding: { top: 90, left: 20, right: 20, bottom: 230 }, duration: 0, bearing: 298, pitch: S.tilt ? 50 : 0 });
    if (query.has('at')) {                       // for testing: ?at=42.86,140.70
      var at = query.get('at').split(',').map(Number);
      S.practice = true;
      setPos({ lat: at[0], lon: at[1], acc: 5, source: 'pretend', t: Date.now() });
      map.easeTo({ center: [at[1], at[0]], zoom: 15, bearing: summitBearing(at[0], at[1]), offset: visibleOffset(), duration: 0 });
    } else if (S.started) {
      // open where you were last time, zoomed in, with a grey "last seen" dot, then glide to the real fix when the
      // phone finds you (a first fix on an iPhone can take a while; 16 Dec: "takes a really long time to load into me")
      var last = store.get('last', null);
      if (last && !query.has('cam') && Date.now() - last.t < 3 * 86400000 && last.lat > 42.70 && last.lat < 43.02 && last.lon > 140.40 && last.lon < 140.92) {
        lastSeen = new maplibregl.Marker({ element: el('me stale', '<div class="dot"></div>'), subpixelPositioning: true }).setLngLat([last.lon, last.lat]).addTo(map);
        map.easeTo({ center: [last.lon, last.lat], zoom: 15.3, bearing: summitBearing(last.lat, last.lon), offset: visibleOffset(), duration: 0 });
      }
      startGPS();
      setFollow('fixed');
      document.addEventListener('touchend', function once() { document.removeEventListener('touchend', once, true); startCompass(); }, true);
      document.addEventListener('click', function once2() { document.removeEventListener('click', once2, true); startCompass(); }, true);
    }
    // for testing: ?look=photo  ?cam=lon,lat,zoom,bearing,pitch  ?go=<lift number>  ?open=dest|look|key|settings
    if (query.has('look')) { S.look = query.get('look'); applyLook(); }
    if (query.has('cam')) { var cm = query.get('cam').split(',').map(Number); map.jumpTo({ center: [cm[0], cm[1]], zoom: cm[2], bearing: cm[3] || 0, pitch: cm[4] || 0 }); }
    if (query.has('go') && S.data.lifts[+query.get('go')]) goTo({ name: S.data.lifts[+query.get('go')].name, nodes: [S.data.lifts[+query.get('go')].b], lift: +query.get('go') }, true);
    if (query.has('open')) { var op = { dest: showDestinations, look: showLook, key: showKey, settings: showSettings, lifts: showLifts, search: function () { showSearch(query.get('q') || ''); }, food: function () { showNearby('food'); }, patrol: function () { showNearby('firstaid'); } }[query.get('open')]; if (op) op(); }
    if (query.has('tab')) setTab(query.get('tab'));
    // feature files that loaded before the map was ready start now
    features.forEach(function (def) { if (def.init && !def._done) { def._done = true; try { def.init(Ski); } catch (e) { if (window.console) console.error('feature ' + def.id, e); } } });
    emit('ready', Ski);
    rerender();
  }).catch(function (err) {
    $('status').innerHTML = tr('The map did not load') + '<small>' + tr('Check your signal and reload') + '</small>';
    if (window.console) console.error(err);
  });

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').then(function (reg) {
      // an app on the Home Screen brought back from the background never reloads the page: look for a new version then
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') reg.update().catch(function () { /* offline */ }); });
    }).catch(function () { /* offline copy is a bonus */ });
    var hadWorker = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (hadWorker) toast(tr('Easy Way has updated. The new version opens next time.'), 5000);
      hadWorker = true;
    });
  }
})();
