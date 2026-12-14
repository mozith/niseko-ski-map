/* Snow and weather screen. Feature 'conditions'.
   Shows what SkiWeather (conditions-core.js) works out: the answer first, then now, snow, the next hours,
   the next 7 days, lifts and resort facts. The only network calls are the ones SkiWeather.load makes.
   Emits 'conditions:now' { resort, baseTempC, topTempC, snowTodayCm, icon, text } after each load. */
(function () {
  'use strict';
  if (!window.Ski || !Ski.feature) return;

  var RESORTS = ['Grand Hirafu', 'Hanazono', 'Niseko Village', 'Annupuri'];
  var SHORT = { 'Grand Hirafu': 'Hirafu', 'Hanazono': 'Hanazono', 'Niseko Village': 'Village', 'Annupuri': 'Annupuri' };
  var VIEW = 'conditions';
  var FRESH_MS = 30 * 60000;        // older than this and the panel asks again
  var RETRY_MS = 5 * 60000;         // after a failed try, wait this long before asking again by itself
  var NEAR_M = 8000;                // further than this from every resort: do not guess from the position
  var WARM_ON_START = true;         // one quiet load a few seconds after the map is ready, so other screens get 'conditions:now'
  var CREDIT_URL = 'https://open-meteo.com/';

  var cur = null;                   // resort on show
  var picked = false;               // the person chose a resort by hand since the page loaded
  var got = {};                     // resort -> last result
  var failed = {};                  // resort -> message of the last failed load
  var busy = {};                    // resort -> true while loading
  var tried = {};                   // resort -> time of the last try
  var esc = Ski.esc;

  /* The styles are in their own small file. Link it here so the page needs no change. */
  (function () {
    if (document.querySelector('link[href*="css/conditions.css"]')) return;
    var l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'css/conditions.css?v=1';
    document.head.appendChild(l);
  })();

  /* ---------------------------------------------------------------- small helpers */
  function W() { return window.SkiWeather; }
  function ic(name, size, color) { return Ski.icon(name, size, color); }
  function deg(n) { return n == null || isNaN(n) ? '?' : (n < 0 ? '−' + Math.abs(n) : String(n)) + '°'; }
  function degC(n) { return n == null || isNaN(n) ? 'no reading' : deg(n) + 'C'; }
  function cm(n) { return (n == null || isNaN(n) ? 0 : n) + ' cm'; }
  function kmh(n) { return (n == null || isNaN(n) ? '?' : n) + ' km/h'; }
  function see(m) {
    if (m == null || isNaN(m)) return '';
    return m < 1000 ? m + ' m' : Math.round(m / 1000) + ' km';
  }
  function ago(ms) {
    var min = Math.max(0, Math.round((Date.now() - ms) / 60000));
    if (min < 1) return 'just now';
    if (min < 60) return min + ' min ago';
    var h = Math.round(min / 60);
    if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago');
    var d = Math.round(h / 24);
    return d + (d === 1 ? ' day ago' : ' days ago');
  }
  function dist(aLat, aLon, bLat, bLon) {
    var k = Math.PI / 180, x = (bLon - aLon) * k * Math.cos((aLat + bLat) * k / 2), y = (bLat - aLat) * k;
    return Math.sqrt(x * x + y * y) * 6371000;
  }
  function nearest() {
    var p = Ski.pos, w = W(), best = null, bestD = Infinity;
    if (!p || !w || !Ski.state.data) return null;
    var pts;
    try { pts = w.points(Ski.state.data); } catch (e) { return null; }
    RESORTS.forEach(function (name) {
      var r = pts[name];
      if (!r) return;
      [r.base, r.top].forEach(function (q) {
        if (!q) return;
        var d = dist(p.lat, p.lon, q.lat, q.lon);
        if (d < bestD) { bestD = d; best = name; }
      });
    });
    return bestD <= NEAR_M ? best : null;
  }
  function startResort() {
    if (picked && cur) return cur;
    var saved = Ski.store.get('conditions.resort', null);
    return nearest() || (RESORTS.indexOf(saved) >= 0 ? saved : 'Grand Hirafu');
  }
  var cache = {
    get: function (k) { return Ski.store.get(k, null); },
    set: function (k, v) { Ski.store.set(k, v); }
  };
  function isOpen() { return Ski.state.view === VIEW && !!document.getElementById('cx'); }

  /* ---------------------------------------------------------------- the words at the top */
  var SKY = { 'sun': 'clear', 'cloud-sun': 'partly cloudy', 'cloud': 'cloudy', 'fog': 'foggy', 'drizzle': 'drizzly', 'rain': 'raining',
    'sleet': 'sleet falling', 'snow': 'snowing', 'heavy-snow': 'snowing hard', 'storm': 'stormy', 'wind': 'windy' };
  function plainLine(r) {
    var t = r.base.tempC, cold = t <= -10 ? 'Very cold' : t <= -2 ? 'Cold' : t <= 3 ? 'Chilly' : 'Mild';
    var s = r.snow, snow;
    if (s.todayCm >= 1) snow = 'About ' + s.todayCm + ' cm of snow today.';
    else if (s.last24Cm >= 1) snow = 'About ' + s.last24Cm + ' cm of snow in the last day.';
    else snow = 'No new snow.';
    return cold + ' and ' + (SKY[r.base.icon] || 'cloudy') + '. ' + snow;
  }
  function headline(r) { return (r.callouts && r.callouts[0]) || plainLine(r); }
  function tone(line) {
    if (/wind|gust|cold|visibility|rain|stop/i.test(line)) return 'bad';
    if (/snow|clear and calm|good day/i.test(line) && !/no new snow/i.test(line)) return 'good';
    return 'note';
  }
  function lineIcon(line, r) {
    if (/wind|gust/i.test(line)) return 'wind';
    if (/cold/i.test(line) && /feels|skin/i.test(line)) return 'temperature';
    if (/visibility/i.test(line)) return 'fog';
    if (/rain/i.test(line)) return 'rain';
    if (/snow/i.test(line) && !/no new snow/i.test(line)) return 'snowflake';
    return r.base.icon || 'cloud';
  }

  /* ---------------------------------------------------------------- the parts */
  function pickerHtml() {
    return '<div class="seg cx-pick" role="group" aria-label="Resort">' + RESORTS.map(function (name) {
      return '<button type="button" data-cx="pick" data-cx-resort="' + esc(name) + '" aria-label="' + esc(name) + '"' +
        (name === cur ? ' class="on" aria-pressed="true"' : ' aria-pressed="false"') + '>' + esc(SHORT[name]) + '</button>';
    }).join('') + '</div>';
  }

  function answerHtml(r) {
    var first = headline(r), html = '';
    html += '<p class="verdict ' + tone(first) + ' cx-answer"><span class="cx-answer-icon">' + ic(lineIcon(first, r), 28) + '</span><span>' + esc(first) + '</span></p>';
    var rest = (r.callouts || []).slice(1);
    if (rest.length) {
      html += '<ul class="cx-also">' + rest.map(function (c) {
        return '<li><span class="cx-also-icon">' + ic(lineIcon(c, r), 18) + '</span><span>' + esc(c) + '</span></li>';
      }).join('') + '</ul>';
    }
    return html;
  }

  function oldHtml(r) {
    if (!r.stale) return '';
    return '<div class="verdict note cx-old"><span><b>This is an old forecast, from ' + esc(ago(r.updated)) + '.</b> A new one could not be loaded. Check your signal.</span>' +
      '<button type="button" class="cx-btn" data-cx="retry">' + (busy[cur] ? 'Trying…' : 'Try again') + '</button></div>';
  }

  function placeHtml(label, ele, p, withSee) {
    var v = withSee ? see(p.visibilityM) : '';
    return '<div class="cx-place">' +
      '<div class="cx-place-name"><b>' + label + '</b>' + (ele != null ? '<span>' + Math.round(ele) + ' m</span>' : '') + '</div>' +
      '<div class="cx-place-main"><span class="cx-place-icon">' + ic(p.icon || 'cloud', 34) + '</span><span class="cx-temp">' + degC(p.tempC) + '</span></div>' +
      '<div class="cx-sky">' + esc(p.text || '') + '</div>' +
      '<dl class="cx-dl">' +
      '<div><dt>Feels like</dt><dd>' + degC(p.feelsC) + '</dd></div>' +
      '<div><dt>Wind</dt><dd>' + kmh(p.windKmh) + '</dd></div>' +
      '<div><dt>Gusts</dt><dd>' + kmh(p.gustKmh) + '</dd></div>' +
      (v ? '<div><dt>You can see</dt><dd>' + v + '</dd></div>' : '') +
      '</dl></div>';
  }
  function nowHtml(r) {
    var pts = null;
    try { pts = W().points(Ski.state.data)[r.resort]; } catch (e) { /* heights are a nicety */ }
    return '<h3>Now</h3><div class="cx-now">' +
      placeHtml('Bottom', pts && pts.base && pts.base.ele, r.base, true) +
      placeHtml('Top', pts && pts.top && pts.top.ele, r.top, false) + '</div>' +
      (r.base.icon === 'fog' || r.top.icon === 'fog' ? '<p class="fine cx-fine">The fog reading is rough. Fog often sits low in the valley while the top is clear.</p>' : '');
  }

  function snowHtml(r) {
    var s = r.snow, cells = [['Last 24 hours', s.last24Cm], ['Today', s.todayCm], ['Tonight', s.tonightCm],
      ['Tomorrow', s.tomorrowCm], ['Next 3 days', s.next3DaysCm], ['Next 7 days', s.next7DaysCm]];
    return '<h3>Snow</h3><div class="cx-snow">' + cells.map(function (c) {
      return '<div' + (c[1] >= 1 ? ' class="has"' : '') + '><b>' + cm(c[1]) + '</b>' + c[0] + '</div>';
    }).join('') + '</div><p class="fine cx-fine">Snow at the top, from the forecast. It is not measured on the mountain.</p>';
  }

  function hoursHtml(r) {
    var hs = r.hours || [];
    if (!hs.length) return '';
    return '<h3>Next hours</h3><div class="cx-hours" tabindex="0" aria-label="The next hours, scroll sideways">' + hs.map(function (h, i) {
      return '<div class="cx-hour' + (i === 0 ? ' is-now' : '') + '">' +
        '<span class="cx-hour-t">' + (i === 0 ? 'Now' : esc(h.hourLabel)) + '</span>' +
        '<span class="cx-hour-i">' + ic(h.icon || 'cloud', 26) + '</span>' +
        '<span class="cx-hour-temp">' + deg(h.tempTopC) + '</span>' +
        '<span class="cx-hour-snow' + (h.snowCm >= 1 ? ' has' : '') + '">' + (h.snowCm >= 1 ? ic('snowflake', 13) + h.snowCm + ' cm' : 'no snow') + '</span>' +
        '<span class="cx-hour-gust' + (h.gustKmh >= 50 ? ' is-strong' : '') + '">' + ic('wind', 13) + (h.gustKmh == null ? '?' : h.gustKmh) + '</span>' +
        '</div>';
    }).join('') + '</div><p class="fine cx-fine">Slide sideways for later. Temperature and gusts (km/h) are for the top.</p>';
  }

  function daysHtml(r) {
    var ds = r.days || [];
    if (!ds.length) return '';
    var max = 10;
    ds.forEach(function (d) { if (d.snowCm > max) max = d.snowCm; });
    return '<h3>Next 7 days</h3><div class="cx-days">' + ds.map(function (d, i) {
      var w = d.snowCm >= 1 ? Math.max(6, Math.round(d.snowCm / max * 100)) : 0;
      return '<div class="cx-day">' +
        '<span class="cx-day-i">' + ic(d.icon || 'cloud', 26) + '</span>' +
        '<span class="cx-day-name"><b>' + (i === 0 ? 'Today' : esc(d.dayLabel)) + '</b><span>' + esc(d.text || '') + '</span></span>' +
        '<span class="cx-day-temp"><b>' + deg(d.minTopC) + ' to ' + deg(d.maxBaseC) + '</b><span>gusts ' + kmh(d.gustKmh) + '</span></span>' +
        '<span class="cx-day-snow"><i class="cx-bar"><i style="width:' + w + '%"></i></i><b' + (d.snowCm >= 1 ? ' class="has"' : '') + '>' + cm(d.snowCm) + '</b></span>' +
        '</div>';
    }).join('') + '</div><p class="fine cx-fine">Coldest at the top to warmest at the bottom. The bar is new snow. Gusts are for lift hours.</p>';
  }

  function liftsHtml() {
    var c = null;
    try { c = (Ski.liftCounts() || {})[cur]; } catch (e) { /* no data yet */ }
    var main, sub;
    if (!c || !c.total) { main = 'Lift board'; sub = 'See every lift'; }
    else if (c.unknown >= c.total) { main = c.total + ' lifts'; sub = 'No live lift status right now. Tap to see the board.'; }
    else {
      main = c.open + ' of ' + c.total + ' lifts running';
      var bits = [];
      if (c.closed) bits.push(c.closed + ' closed');
      if (c.waiting) bits.push(c.waiting + ' on standby');
      if (c.unknown) bits.push(c.unknown + ' with no status');
      sub = (bits.length ? bits.join(', ') + '. ' : '') + 'Tap to see each lift.';
    }
    return '<div data-cx-part="lifts"><h3>Lifts right now</h3><div class="rows"><button type="button" class="row" data-cx="lifts">' +
      '<span class="k-row-icon">' + ic('gondola', 22) + '</span><span class="t"><b>' + esc(main) + '</b><span>' + esc(sub) + '</span></span>' +
      '<span class="m cx-chev">' + ic('chevron-right', 20) + '</span></button></div></div>';
  }

  function factsHtml() {
    var f = null;
    try { f = W().facts(Ski.state.data)[cur]; } catch (e) { /* no facts */ }
    if (!f) return '';
    function run(cls, word, x) {
      return '<div class="cx-run"><i class="sw ' + cls + '"></i><span class="cx-run-name">' + word + '</span>' +
        '<span class="cx-run-n">' + x.count + (x.count === 1 ? ' run' : ' runs') + '</span><b>' + x.km + ' km</b></div>';
    }
    var liftSub = [];
    if (f.gondolas) liftSub.push(f.gondolas + (f.gondolas === 1 ? ' gondola' : ' gondolas'));
    if (f.carpets) liftSub.push(f.carpets + (f.carpets === 1 ? ' beginner carpet' : ' beginner carpets') + ' extra');
    var html = '<h3>About ' + esc(cur) + '</h3><div class="facts">' +
      '<div><b>' + f.lifts + ' lifts</b>' + (liftSub.length ? esc(liftSub.join(', ')) : 'Chairlifts') + '</div>' +
      '<div><b>' + f.verticalM + ' m</b>Top to bottom</div>' +
      '<div><b>' + f.topM + ' m</b>Highest lift</div>' +
      '<div><b>' + f.bottomM + ' m</b>Lowest lift</div></div>' +
      '<div class="cx-runs">' + run('d0', 'Green, easy', f.runs.green) + run('d1', 'Red, medium', f.runs.red) + run('d2', 'Black, hard', f.runs.black) + '</div>';
    if (f.longestRun && f.longestRun.name) html += '<p class="sub cx-long">Longest named run: <b>' + esc(f.longestRun.name) + '</b>, ' + f.longestRun.km + ' km</p>';
    html += '<p class="fine cx-fine">Only runs that have a name on our map are counted.' +
      (f.unnamedKm > 0 ? ' Another ' + f.unnamedKm + ' km of runs have no name on the map and are left out, so the real totals are higher.' : '') + '</p>';
    return html;
  }

  function footHtml(r) {
    var html = '<div class="cx-foot">';
    if (r) {
      if (r.sun && (r.sun.rise || r.sun.set)) {
        html += '<div class="cx-sun"><span>' + ic('sun', 18) + 'Sunrise <b>' + esc(r.sun.rise || '?') + '</b></span><span>' + ic('moon', 18) + 'Sunset <b>' + esc(r.sun.set || '?') + '</b></span></div>';
      }
      html += '<p class="fine cx-fine">' + (busy[cur] ? 'Updating… ' : '') + 'Updated ' + esc(Ski.fmt.clock(r.updated)) + ' (' + esc(ago(r.updated)) + ').' +
        ' A forecast can be wrong. If a lift stops for wind, the lift board is right, not this page.</p>';
    }
    var credit = (W() && W().credit) || 'Weather data by Open-Meteo.com (CC BY 4.0)';
    html += '<p class="fine cx-fine"><a class="cx-credit" href="' + CREDIT_URL + '" target="_blank" rel="noopener">' + esc(credit) + '</a></p></div>';
    return html;
  }

  function waitHtml() {
    return '<div class="k-empty cx-wait" role="status"><span class="cx-wait-icon">' + ic('snowflake', 34) + '</span><b>Getting the weather…</b><p>This takes a few seconds.</p></div>';
  }
  function failHtml(msg) {
    return '<div class="k-empty cx-fail" role="alert"><b>No weather right now</b><p>' + esc(msg || 'Could not get the weather. Check your signal and try again.') + '</p>' +
      '<button type="button" class="big" data-cx="retry">Try again</button></div>';
  }

  /* ---------------------------------------------------------------- draw */
  function draw() {
    var el = document.getElementById('cx');
    if (!el || Ski.state.view !== VIEW) return;
    var r = got[cur], html = pickerHtml();
    if (!W()) html += failHtml('The weather part of the app did not load. Reload the page and try again.');
    else if (r) html += answerHtml(r) + oldHtml(r) + nowHtml(r) + snowHtml(r) + hoursHtml(r) + daysHtml(r);
    else if (busy[cur] || !failed[cur]) html += waitHtml();
    else html += failHtml(failed[cur]);
    if (Ski.state.data) html += liftsHtml() + (W() ? factsHtml() : '');
    html += footHtml(r);
    var strip = el.querySelector('.cx-hours'), left = strip ? strip.scrollLeft : 0;
    el.innerHTML = html;
    strip = el.querySelector('.cx-hours');
    if (strip && left) strip.scrollLeft = left;
  }
  function drawLifts() {
    var part = document.querySelector('#cx [data-cx-part="lifts"]');
    if (part && Ski.state.view === VIEW) part.outerHTML = liftsHtml();
  }

  /* ---------------------------------------------------------------- load */
  function load(resort, quiet) {
    var w = W();
    if (!w || !Ski.state.data || busy[resort]) return;
    busy[resort] = true;
    tried[resort] = Date.now();
    if (!quiet && resort === cur) draw();
    var done = function () { busy[resort] = false; if (resort === cur) draw(); };
    var p;
    try { p = w.load({ data: Ski.state.data, resort: resort, store: cache }); }
    catch (e) { p = Promise.reject(e); }
    Promise.resolve(p).then(function (r) {
      got[resort] = r;
      failed[resort] = null;
      try {
        Ski.emit('conditions:now', { resort: r.resort, baseTempC: r.base.tempC, topTempC: r.top.tempC, snowTodayCm: r.snow.todayCm, icon: r.base.icon, text: headline(r) });
      } catch (e) { /* a listener's trouble is not ours */ }
      done();
    }, function (e) {
      failed[resort] = (e && e.message) || 'Could not get the weather. Check your signal and try again.';
      done();
    });
  }
  function needsLoad(resort) {
    var r = got[resort];
    return !r || r.stale || Date.now() - r.updated > FRESH_MS;
  }

  function show(resort) {
    cur = resort;
    draw();
    if (needsLoad(cur)) load(cur, false);
  }
  function open() {
    cur = startResort();
    var body = Ski.sheet.show('<div id="cx" class="cx"></div>', { id: VIEW, title: 'Snow and weather' });
    var el = body && body.querySelector('#cx');
    if (!el) return;
    el.addEventListener('click', function (ev) {
      var b = ev.target.closest ? ev.target.closest('[data-cx]') : null;
      if (!b) return;
      var act = b.getAttribute('data-cx');
      if (act === 'pick') {
        var name = b.getAttribute('data-cx-resort');
        if (RESORTS.indexOf(name) < 0 || name === cur) return;
        picked = true;
        Ski.store.set('conditions.resort', name);
        show(name);
      } else if (act === 'retry') {
        load(cur, false);
      } else if (act === 'lifts') {
        Ski.open('lifts');
      }
    });
    show(cur);
  }

  /* ---------------------------------------------------------------- the feature */
  Ski.feature({
    id: 'conditions',
    init: function () {
      Ski.on('tick', function (now) {
        if (!isOpen() || !cur || busy[cur]) return;
        if (!needsLoad(cur)) return;
        if (now - (tried[cur] || 0) < RETRY_MS) return;
        load(cur, true);
      });
      Ski.on('live', function () { if (isOpen()) drawLifts(); });
      if (WARM_ON_START) {
        setTimeout(function () {
          var name = startResort();
          if (!cur) cur = name;
          if (needsLoad(name) && !busy[name]) load(name, true);
        }, 4000);
      }
    },
    actions: [{ id: 'snow', label: 'Snow', icon: 'snow', order: 30, run: open }],
    more: [{ id: 'conditions', label: 'Snow and weather', sub: 'Fresh snow, wind and the next 7 days', icon: 'snow', order: 30, run: open }]
  });
})();
