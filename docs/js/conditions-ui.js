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
  var t = Ski.t;                    // every word a person reads goes through this (English is the key)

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
  function degC(n) { return n == null || isNaN(n) ? t('no reading') : deg(n) + 'C'; }
  function cm(n) { return t('{n} cm', { n: n == null || isNaN(n) ? 0 : n }); }
  /* Wind numbers are whole km/h already; Ski.fmt.speed takes m/s and gives the same words back. */
  function kmh(n) { return n == null || isNaN(n) ? t('{n} km/h', { n: '?' }) : Ski.fmt.speed(n / 3.6); }
  /* Ski.fmt.metres rounds to 10 m and shows 1.0 km, which would change these numbers, so they keep their own unit words. */
  function mtr(n) { return t('{n} m', { n: n }); }
  function kms(n) { return t('{n} km', { n: n }); }
  function see(m) {
    if (m == null || isNaN(m)) return '';
    return m < 1000 ? mtr(m) : kms(Math.round(m / 1000));
  }
  function ago(ms) {
    var min = Math.max(0, Math.round((Date.now() - ms) / 60000));
    if (min < 1) return t('just now');
    if (min < 60) return t('{n} min ago', { n: min });
    var h = Math.round(min / 60);
    if (h < 24) return h === 1 ? t('1 hour ago') : t('{n} hours ago', { n: h });
    var d = Math.round(h / 24);
    return d === 1 ? t('1 day ago') : t('{n} days ago', { n: d });
  }
  /* Two sentences side by side: a space in English, nothing in Chinese. */
  function two(a, b) { return t('{first} {second}', { first: a, second: b }); }
  /* 'a, b, c.' as one sentence. */
  function listOf(bits, stop) {
    var k = bits.length === 1 ? '{a}' : bits.length === 2 ? '{a}, {b}' : '{a}, {b}, {c}';
    return t(k + (stop ? '.' : ''), { a: bits[0], b: bits[1], c: bits[2] });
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
  var enOf = {};                    // a line in the reader's language -> the same line in English, for its colour and icon
  function plainLine(r) {
    var tc = r.base.tempC, cold = tc <= -10 ? 'Very cold' : tc <= -2 ? 'Cold' : tc <= 3 ? 'Chilly' : 'Mild';
    var s = r.snow, snow, v = null;
    if (s.todayCm >= 1) { snow = 'About {n} cm of snow today.'; v = { n: s.todayCm }; }
    else if (s.last24Cm >= 1) { snow = 'About {n} cm of snow in the last day.'; v = { n: s.last24Cm }; }
    else snow = 'No new snow.';
    /* One key per pair, like 'Cold and snowing.' (all 44 are in the word list), then the snow sentence. */
    var sky = cold + ' and ' + (SKY[r.base.icon] || 'cloudy') + '.';
    var en = sky + ' ' + (v ? snow.replace('{n}', v.n) : snow);
    var line = two(t(sky), t(snow, v));
    enOf[line] = en;
    return line;
  }
  function headline(r) { return (r.callouts && r.callouts[0]) || plainLine(r); }
  /* Colour and icon come from the English words. The weather's own warnings arrive already in the
     reader's language, so their Chinese key words are listed next to the English ones
     (the clear-day line says 风小, "little wind", so it is caught first). */
  function tone(line) {
    line = enOf[line] || line;
    if (/适合滑雪/.test(line)) return 'good';
    if (/wind|gust|cold|visibility|rain|stop|风|冷|能见度|雨|停/i.test(line)) return 'bad';
    if (/snow|clear and calm|good day|雪/i.test(line) && !/no new snow|没有新雪/i.test(line)) return 'good';
    return 'note';
  }
  function lineIcon(line, r) {
    line = enOf[line] || line;
    if (/适合滑雪/.test(line)) return r.base.icon || 'cloud';
    if (/wind|gust|风/i.test(line)) return 'wind';
    if (/cold|冷/i.test(line) && /feels|skin|体感/i.test(line)) return 'temperature';
    if (/visibility|能见度/i.test(line)) return 'fog';
    if (/rain|雨/i.test(line)) return 'rain';
    if (/snow|雪/i.test(line) && !/no new snow|没有新雪/i.test(line)) return 'snowflake';
    return r.base.icon || 'cloud';
  }

  /* ---------------------------------------------------------------- the parts */
  function pickerHtml() {
    return '<div class="seg cx-pick" role="group" aria-label="' + esc(t('Resort')) + '">' + RESORTS.map(function (name) {
      return '<button type="button" data-cx="pick" data-cx-resort="' + esc(name) + '" aria-label="' + esc(t(name)) + '"' +
        (name === cur ? ' class="on" aria-pressed="true"' : ' aria-pressed="false"') + '>' + esc(t(SHORT[name])) + '</button>';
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
    return '<div class="verdict note cx-old"><span>' + two('<b>' + t('This is an old forecast, from {ago}.', { ago: esc(ago(r.updated)) }) + '</b>', t('A new one could not be loaded. Check your signal.')) + '</span>' +
      '<button type="button" class="cx-btn" data-cx="retry">' + (busy[cur] ? t('Trying…') : t('Try again')) + '</button></div>';
  }

  function placeHtml(label, ele, p, withSee) {
    var v = withSee ? see(p.visibilityM) : '';
    return '<div class="cx-place">' +
      '<div class="cx-place-name"><b>' + label + '</b>' + (ele != null ? '<span>' + mtr(Math.round(ele)) + '</span>' : '') + '</div>' +
      '<div class="cx-place-main"><span class="cx-place-icon">' + ic(p.icon || 'cloud', 34) + '</span><span class="cx-temp">' + degC(p.tempC) + '</span></div>' +
      '<div class="cx-sky">' + esc(p.text || '') + '</div>' +
      '<dl class="cx-dl">' +
      '<div><dt>' + t('Feels like') + '</dt><dd>' + degC(p.feelsC) + '</dd></div>' +
      '<div><dt>' + t('Wind') + '</dt><dd>' + kmh(p.windKmh) + '</dd></div>' +
      '<div><dt>' + t('Gusts') + '</dt><dd>' + kmh(p.gustKmh) + '</dd></div>' +
      (v ? '<div><dt>' + t('You can see') + '</dt><dd>' + v + '</dd></div>' : '') +
      '</dl></div>';
  }
  function nowHtml(r) {
    var pts = null;
    try { pts = W().points(Ski.state.data)[r.resort]; } catch (e) { /* heights are a nicety */ }
    return '<h3>' + t('Now') + '</h3><div class="cx-now">' +
      placeHtml(t('Bottom'), pts && pts.base && pts.base.ele, r.base, true) +
      placeHtml(t('Top'), pts && pts.top && pts.top.ele, r.top, false) + '</div>' +
      (r.base.icon === 'fog' || r.top.icon === 'fog' ? '<p class="fine cx-fine">' + t('The fog reading is rough. Fog often sits low in the valley while the top is clear.') + '</p>' : '');
  }

  function snowHtml(r) {
    var s = r.snow, cells = [['Last 24 hours', s.last24Cm], ['Today', s.todayCm], ['Tonight', s.tonightCm],
      ['Tomorrow', s.tomorrowCm], ['Next 3 days', s.next3DaysCm], ['Next 7 days', s.next7DaysCm]];
    return '<h3>' + t('Snow') + '</h3><div class="cx-snow">' + cells.map(function (c) {
      return '<div' + (c[1] >= 1 ? ' class="has"' : '') + '><b>' + cm(c[1]) + '</b>' + t(c[0]) + '</div>';
    }).join('') + '</div><p class="fine cx-fine">' + t('Snow at the top, from the forecast. It is not measured on the mountain.') + '</p>';
  }

  function hoursHtml(r) {
    var hs = r.hours || [];
    if (!hs.length) return '';
    return '<h3>' + t('Next hours') + '</h3><div class="cx-hours" tabindex="0" aria-label="' + esc(t('The next hours, scroll sideways')) + '">' + hs.map(function (h, i) {
      return '<div class="cx-hour' + (i === 0 ? ' is-now' : '') + '">' +
        '<span class="cx-hour-t">' + (i === 0 ? t('Now') : esc(h.hourLabel)) + '</span>' +
        '<span class="cx-hour-i">' + ic(h.icon || 'cloud', 26) + '</span>' +
        '<span class="cx-hour-temp">' + deg(h.tempTopC) + '</span>' +
        '<span class="cx-hour-snow' + (h.snowCm >= 1 ? ' has' : '') + '">' + (h.snowCm >= 1 ? ic('snowflake', 13) + cm(h.snowCm) : t('no snow')) + '</span>' +
        '<span class="cx-hour-gust' + (h.gustKmh >= 50 ? ' is-strong' : '') + '">' + ic('wind', 13) + (h.gustKmh == null ? '?' : h.gustKmh) + '</span>' +
        '</div>';
    }).join('') + '</div><p class="fine cx-fine">' + t('Slide sideways for later. Temperature and gusts (km/h) are for the top.') + '</p>';
  }

  function daysHtml(r) {
    var ds = r.days || [];
    if (!ds.length) return '';
    var max = 10;
    ds.forEach(function (d) { if (d.snowCm > max) max = d.snowCm; });
    return '<h3>' + t('Next 7 days') + '</h3><div class="cx-days">' + ds.map(function (d, i) {
      var w = d.snowCm >= 1 ? Math.max(6, Math.round(d.snowCm / max * 100)) : 0;
      return '<div class="cx-day">' +
        '<span class="cx-day-i">' + ic(d.icon || 'cloud', 26) + '</span>' +
        '<span class="cx-day-name"><b>' + (i === 0 ? t('Today') : esc(d.dayLabel)) + '</b><span>' + esc(d.text || '') + '</span></span>' +
        '<span class="cx-day-temp"><b>' + t('{low} to {high}', { low: deg(d.minTopC), high: deg(d.maxBaseC) }) + '</b><span>' + t('gusts {speed}', { speed: kmh(d.gustKmh) }) + '</span></span>' +
        '<span class="cx-day-snow"><i class="cx-bar"><i style="width:' + w + '%"></i></i><b' + (d.snowCm >= 1 ? ' class="has"' : '') + '>' + cm(d.snowCm) + '</b></span>' +
        '</div>';
    }).join('') + '</div><p class="fine cx-fine">' + t('Coldest at the top to warmest at the bottom. The bar is new snow. Gusts are for lift hours.') + '</p>';
  }

  function liftsHtml() {
    var c = null;
    try { c = (Ski.liftCounts() || {})[cur]; } catch (e) { /* no data yet */ }
    var main, sub;
    if (!c || !c.total) { main = t('Lift board'); sub = t('See every lift'); }
    else if (c.unknown >= c.total) { main = t('{n} lifts', { n: c.total }); sub = t('No live lift status right now. Tap to see the board.'); }
    else {
      main = t('{open} of {total} lifts running', { open: c.open, total: c.total });
      var bits = [];
      if (c.closed) bits.push(t('{n} closed', { n: c.closed }));
      if (c.waiting) bits.push(t('{n} on standby', { n: c.waiting }));
      if (c.unknown) bits.push(t('{n} with no status', { n: c.unknown }));
      sub = bits.length ? two(listOf(bits, true), t('Tap to see each lift.')) : t('Tap to see each lift.');
    }
    return '<div data-cx-part="lifts"><h3>' + t('Lifts right now') + '</h3><div class="rows"><button type="button" class="row" data-cx="lifts">' +
      '<span class="k-row-icon">' + ic('gondola', 22) + '</span><span class="t"><b>' + esc(main) + '</b><span>' + esc(sub) + '</span></span>' +
      '<span class="m cx-chev">' + ic('chevron-right', 20) + '</span></button></div></div>';
  }

  function factsHtml() {
    var f = null;
    try { f = W().facts(Ski.state.data)[cur]; } catch (e) { /* no facts */ }
    if (!f) return '';
    /* '10 runs' here counts trails, while the Record screen's '10 runs' counts laps, so these keys carry an
       always-empty {trails} gap to keep the two apart. The English is unchanged. */
    function run(cls, word, x) {
      return '<div class="cx-run"><i class="sw ' + cls + '"></i><span class="cx-run-name">' + t(word) + '</span>' +
        '<span class="cx-run-n">' + (x.count === 1 ? t('1 run{trails}', { trails: '' }) : t('{n} runs{trails}', { n: x.count, trails: '' })) + '</span><b>' + kms(x.km) + '</b></div>';
    }
    var liftSub = [];
    if (f.gondolas) liftSub.push(f.gondolas === 1 ? t('1 gondola') : t('{n} gondolas', { n: f.gondolas }));
    if (f.carpets) liftSub.push(f.carpets === 1 ? t('1 beginner carpet extra') : t('{n} beginner carpets extra', { n: f.carpets }));
    var html = '<h3>' + t('About {resort}', { resort: esc(t(cur)) }) + '</h3><div class="facts">' +
      '<div><b>' + t('{n} lifts', { n: f.lifts }) + '</b>' + (liftSub.length ? esc(listOf(liftSub, false)) : t('Chairlifts')) + '</div>' +
      '<div><b>' + mtr(f.verticalM) + '</b>' + t('Top to bottom') + '</div>' +
      '<div><b>' + mtr(f.topM) + '</b>' + t('Highest lift') + '</div>' +
      '<div><b>' + mtr(f.bottomM) + '</b>' + t('Lowest lift') + '</div></div>' +
      '<div class="cx-runs">' + run('d0', 'Green, easy', f.runs.green) + run('d1', 'Red, medium', f.runs.red) + run('d2', 'Black, hard', f.runs.black) + '</div>';
    if (f.longestRun && f.longestRun.name) html += '<p class="sub cx-long">' + t('Longest named run: <b>{name}</b>, {dist}', { name: esc(f.longestRun.name), dist: kms(f.longestRun.km) }) + '</p>';
    var counted = t('Only runs that have a name on our map are counted.');
    html += '<p class="fine cx-fine">' + (f.unnamedKm > 0 ? two(counted, t('Another {dist} of runs have no name on the map and are left out, so the real totals are higher.', { dist: kms(f.unnamedKm) })) : counted) + '</p>';
    return html;
  }

  function footHtml(r) {
    var html = '<div class="cx-foot">';
    if (r) {
      if (r.sun && (r.sun.rise || r.sun.set)) {
        html += '<div class="cx-sun"><span>' + ic('sun', 18) + t('Sunrise <b>{time}</b>', { time: esc(r.sun.rise || '?') }) + '</span><span>' + ic('moon', 18) + t('Sunset <b>{time}</b>', { time: esc(r.sun.set || '?') }) + '</span></div>';
      }
      var upd = two(t('Updated {time} ({ago}).', { time: esc(Ski.fmt.clock(r.updated)), ago: esc(ago(r.updated)) }),
        t('A forecast can be wrong. If a lift stops for wind, the lift board is right, not this page.'));
      html += '<p class="fine cx-fine">' + (busy[cur] ? two(t('Updating…'), upd) : upd) + '</p>';
    }
    var credit = (W() && W().credit) || t('Weather data by Open-Meteo.com (CC BY 4.0)');
    html += '<p class="fine cx-fine"><a class="cx-credit" href="' + CREDIT_URL + '" target="_blank" rel="noopener">' + esc(credit) + '</a></p></div>';
    return html;
  }

  function waitHtml() {
    return '<div class="k-empty cx-wait" role="status"><span class="cx-wait-icon">' + ic('snowflake', 34) + '</span><b>' + t('Getting the weather…') + '</b><p>' + t('This takes a few seconds.') + '</p></div>';
  }
  function failHtml(msg) {
    return '<div class="k-empty cx-fail" role="alert"><b>' + t('No weather right now') + '</b><p>' + esc(msg || t('Could not get the weather. Check your signal and try again.')) + '</p>' +
      '<button type="button" class="big" data-cx="retry">' + t('Try again') + '</button></div>';
  }

  /* ---------------------------------------------------------------- draw */
  function weatherKey(n) {
    return n.nodeType === 1 ? n.tagName + ':' + (n.getAttribute('data-cx-part') || n.getAttribute('data-cx-resort') ||
      n.getAttribute('data-cx') || (n.getAttribute('class') || '').split(' ')[0]) : String(n.nodeType);
  }
  function draw() {
    var el = document.getElementById('cx');
    if (!el || Ski.state.view !== VIEW) return;
    var r = got[cur], html = pickerHtml();
    if (!W()) html += failHtml(t('The weather part of the app did not load. Reload the page and try again.'));
    else if (r) html += answerHtml(r) + oldHtml(r) + nowHtml(r) + snowHtml(r) + hoursHtml(r) + daysHtml(r);
    else if (busy[cur] || !failed[cur]) html += waitHtml();
    else html += failHtml(failed[cur]);
    if (Ski.state.data) html += liftsHtml() + (W() ? factsHtml() : '');
    html += footHtml(r);
    var next = document.createElement('div');
    next.innerHTML = html;
    Ski.sheet.patchChildren(el, next, weatherKey);
  }
  function drawLifts() {
    var part = document.querySelector('#cx [data-cx-part="lifts"]');
    if (part && Ski.state.view === VIEW) {
      var next = document.createElement('div');
      next.innerHTML = liftsHtml();
      Ski.sheet.patchChildren(part, next.firstElementChild, weatherKey);
    }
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
      failed[resort] = (e && e.message) || t('Could not get the weather. Check your signal and try again.');
      // A failed refresh must not leave a previous success looking current.
      if (got[resort]) got[resort] = Object.assign({}, got[resort], { stale: true });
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
    var body = Ski.sheet.show('<div id="cx" class="cx"></div>', { id: VIEW, title: t('Snow and weather') });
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
    actions: [{ id: 'snow', label: t('Snow'), icon: 'snow', order: 30, run: open }],
    more: [{ id: 'conditions', label: t('Snow and weather'), sub: t('Fresh snow, wind and the next 7 days'), icon: 'snow', order: 30, run: open }]
  });
})();
