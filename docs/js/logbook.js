/* Logbook: everything after a ski day is recorded. Feature 'logbook'. Global SkiLogbook.
   Stores days in IndexedDB (database 'easyway', store 'days'), shows the day summary (numbers, run-by-run
   timeline, best runs, time split, height and speed charts, the track on the map, replay), the list of days
   with season and all-time totals, a share picture and GPX export. Nothing is ever sent anywhere: sharing
   goes through the phone's own share sheet, or a download.

   window.SkiLogbook = {
     save(day)        -> Promise of id. Same id replaces. Keeps a name or note the person gave unless the new copy has its own.
                         Rejects with a plain sentence (err.kept = 'memory') when the phone would not keep it; it then lasts until the page closes.
     list()           -> Promise of light rows newest first: { id, startedAt, endedAt, sport, resort, totals, name, note, demo }
     get(id)          -> Promise of the full day, or null
     remove(id)       -> Promise (the screen asks first; this does not)
     showDay(idOrDay) -> opens the day summary
     open()           -> opens the list of days
     status()         -> { where: 'phone' | 'memory', message }   where days are kept right now, in plain words
     util             -> the pure helpers below (also what Node gets from require)
   }
   A day: { id ('d' + startedAt), startedAt, endedAt (null while in progress), sport, resort, totals, segments, rec, name?, note? }
   Emits 'logbook:changed' { action: 'save' | 'remove', id } after every save or remove.

   Test hook: ?logbookdemo=1 saves three made-up days at Grand Hirafu (marked demo: true) and opens the logbook. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SkiLogbook = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ================================================================ pure helpers (Node tests use these) */

  /* Every text a person reads goes through T: English is the key, js/i18n/zh-record.js has the Chinese. Node gets English. */
  var T = (typeof SkiI18n !== 'undefined' && SkiI18n.t) ? function (e, v) { return SkiI18n.t(e, v); } : function (e, v) { return v ? e.replace(/\{(\w+)\}/g, function (m, k) { return v[k] === undefined ? m : String(v[k]); }) : e; };
  function isZh() { return typeof SkiI18n !== 'undefined' && !!SkiI18n.isZh && SkiI18n.isZh(); }
  var ZH_WEEKDAY = '日一二三四五六';

  var WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var LEVEL = ['Green', 'Red', 'Black', 'Expert'];
  var LEVEL_CLS = ['is-green', 'is-red', 'is-black', 'is-black'];
  var LEVEL_COLOR = ['#1faa59', '#e5343a', '#20232a', '#20232a'];
  var NO_LEVEL_COLOR = '#5a697e';
  var LIFT_COLOR = '#3a3f4b';
  var OTHER_COLOR = '#8795a8';
  var BREAK_MIN = 5 * 60000;          // standing still shorter than this is not listed in the timeline
  var LONG_BREAK = 30 * 60000;        // from here on it is called a long break
  var HOUR = 3600000;

  function num(x) { return typeof x === 'number' && isFinite(x); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------- words and numbers ---------- */
  function group(n) {
    var v = Math.round(num(n) ? n : 0), s = String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (v < 0 ? '-' : '') + s;
  }
  function metres(m) { return T('{n} m', { n: group(m) }); }
  function kmNum(m) { var k = (num(m) ? m : 0) / 1000; return k < 100 ? k.toFixed(1) : String(Math.round(k)); }
  function km(m) { return T('{n} km', { n: kmNum(m) }); }
  function length(m) { m = num(m) ? m : 0; return m < 1000 ? T('{n} m', { n: Math.round(m / 10) * 10 }) : km(m); }
  function kmh(mps) { return Math.round((num(mps) ? mps : 0) * 3.6); }
  function speed(mps) { return T('{n} km/h', { n: kmh(mps) }); }
  function mins(ms) { return Math.round((num(ms) ? Math.max(0, ms) : 0) / 60000); }
  function dur(ms) { var m = mins(ms); return m < 60 ? T('{n} min', { n: m }) : T('{h} h {m} min', { h: Math.floor(m / 60), m: pad2(m % 60) }); }
  /* For big numbers with small units: [['5', 'h'], ['12', 'min']] */
  function durParts(ms) { var m = mins(ms); return m < 60 ? [[String(m), T('min')]] : [[String(Math.floor(m / 60)), T('h')], [pad2(m % 60), T('min')]]; }
  function clock(ms) { var d = new Date(ms); return d.getHours() + ':' + pad2(d.getMinutes()); }
  /* 'Tue 15 Dec' in English, '12月15日 周二' in Chinese */
  function dateLabel(ms) {
    var d = new Date(ms);
    if (isZh()) return (d.getMonth() + 1) + '月' + d.getDate() + '日 周' + ZH_WEEKDAY.charAt(d.getDay());
    return WEEKDAY[d.getDay()] + ' ' + d.getDate() + ' ' + MONTH[d.getMonth()];
  }
  function dateLong(ms) {
    var d = new Date(ms);
    if (isZh()) return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 周' + ZH_WEEKDAY.charAt(d.getDay());
    return dateLabel(ms) + ' ' + d.getFullYear();
  }
  /* the short month under the big day number in the list: 'Dec', or '12月' */
  function monthShort(ms) { var d = new Date(ms); return isZh() ? (d.getMonth() + 1) + '月' : MONTH[d.getMonth()]; }
  /* the level word on its own, in the reader's language ('Green', '绿道') */
  function levelWord(diff) { var n = levelName(diff); return n ? T(n) : ''; }
  /* '1 run' or '3 runs' (each its own key, so Chinese gets its own wording) */
  function countText(n, one, many) { return n === 1 ? T('1 ' + one) : T('{n} ' + many, { n: n }); }
  function dateKey(ms) { var d = new Date(ms); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function levelName(diff) { return num(diff) && LEVEL[diff] ? LEVEL[diff] : ''; }
  function levelCls(diff) { return num(diff) && LEVEL_CLS[diff] ? LEVEL_CLS[diff] : ''; }
  function levelColor(diff) { return num(diff) && LEVEL_COLOR[diff] ? LEVEL_COLOR[diff] : NO_LEVEL_COLOR; }

  /* ---------- seasons: 1 October to 30 September ---------- */
  function seasonYear(ms) { var d = new Date(ms); return d.getMonth() >= 9 ? d.getFullYear() : d.getFullYear() - 1; }
  function seasonLabel(y) { return y + '/' + pad2((y + 1) % 100); }
  function seasonRange(y) { return [new Date(y, 9, 1).getTime(), new Date(y + 1, 9, 1).getTime()]; }

  /* ---------- days and rows ---------- */
  function normalizeDay(day) {
    if (!day || typeof day !== 'object') throw new Error(T('That is not a recorded day.'));
    var out = {}, k;
    for (k in day) if (Object.prototype.hasOwnProperty.call(day, k)) out[k] = day[k];
    var rec = out.rec;
    if (typeof rec === 'string') { try { rec = JSON.parse(rec); } catch (e) { rec = null; } out.rec = rec; }
    if (!num(out.startedAt) && rec && num(rec.start)) out.startedAt = rec.start;
    if (!num(out.startedAt)) throw new Error(T('A recorded day needs a start time.'));
    out.id = out.id ? String(out.id) : 'd' + out.startedAt;
    if (!num(out.endedAt)) out.endedAt = null;
    if (!out.totals && rec && rec.totals) out.totals = rec.totals;
    if (!out.segments && rec && rec.segments) out.segments = rec.segments;
    if (!out.totals || typeof out.totals !== 'object') out.totals = {};
    if (!Array.isArray(out.segments)) out.segments = [];
    out.sport = out.sport === 'board' ? 'board' : 'ski';
    out.resort = out.resort ? String(out.resort) : '';
    if ('name' in out) out.name = String(out.name || '').slice(0, 60);
    if ('note' in out) out.note = String(out.note || '').slice(0, 400);
    return out;
  }
  /* A saved copy keeps the name and note the person gave, unless the new copy brings its own. */
  function mergeDay(old, d) {
    if (old) {
      if (!('name' in d) && old.name) d.name = old.name;
      if (!('note' in d) && old.note) d.note = old.note;
      if (!('demo' in d) && old.demo) d.demo = old.demo;
    }
    return d;
  }
  function lightRow(day) {
    return {
      id: day.id, startedAt: day.startedAt, endedAt: num(day.endedAt) ? day.endedAt : null, sport: day.sport || 'ski',
      resort: day.resort || '', totals: day.totals || {}, name: day.name || '', note: day.note || '', demo: !!day.demo
    };
  }
  function sortRows(rows) { return rows.slice().sort(function (a, b) { return b.startedAt - a.startedAt; }); }
  function openLabel(row, now) {
    if (num(row.endedAt)) return '';
    return (num(now) ? now : Date.now()) - row.startedAt < 24 * HOUR ? 'In progress' : 'Not finished';
  }
  function dayTitle(row) { return row.name || dateLabel(row.startedAt); }

  function emptySum() { return { days: 0, sessions: 0, runs: 0, lifts: 0, vertical: 0, distance: 0, topSpeed: 0, duration: 0, runTime: 0 }; }
  function sumRows(rows) {
    var s = emptySum(), seen = {};
    rows.forEach(function (r) {
      var t = r.totals || {}, k = dateKey(r.startedAt);
      s.sessions++;
      if (!seen[k]) { seen[k] = 1; s.days++; }
      s.runs += t.runs || 0; s.lifts += t.lifts || 0; s.vertical += t.vertical || 0; s.distance += t.distance || 0;
      s.duration += t.duration || 0; s.runTime += t.runTime || 0;
      if ((t.topSpeed || 0) > s.topSpeed) s.topSpeed = t.topSpeed;
    });
    return s;
  }
  function seasonSums(rows, now) {
    var y = seasonYear(num(now) ? now : Date.now());
    return { year: y, label: seasonLabel(y), season: sumRows(rows.filter(function (r) { return seasonYear(r.startedAt) === y; })), all: sumRows(rows) };
  }
  function bySeason(rows) {
    var out = [], at = {};
    sortRows(rows).forEach(function (r) {
      var y = seasonYear(r.startedAt);
      if (!at[y]) { at[y] = { year: y, label: seasonLabel(y), rows: [] }; out.push(at[y]); }
      at[y].rows.push(r);
    });
    return out;
  }

  /* ---------- the day's timeline ---------- */
  function blocks(segments, sport) {
    var merged = [];
    (segments || []).forEach(function (s, i) {
      var end = num(s.end) ? s.end : s.start, prev = merged[merged.length - 1];
      if (s.type === 'idle' && prev && prev.type === 'idle') { prev.end = Math.max(prev.end, end); return; }
      merged.push({ i: i, type: s.type, start: s.start, end: end, s: s });
    });
    var out = [], runNo = 0;
    merged.forEach(function (m) {
      var s = m.s, d = Math.max(0, m.end - m.start), b = { i: m.i, type: m.type, start: m.start, end: m.end, dur: d, open: !!s.open };
      if (m.type === 'idle') {
        if (d < BREAK_MIN) return;
        b.title = d >= LONG_BREAK ? T('Long break') : T('Break');
        b.sub = T('{dur} off the runs and lifts', { dur: dur(d) });
        b.cls = 'lb-step-idle';
      } else if (m.type === 'lift') {
        b.title = s.name || T('Lift');
        b.sub = (s.dir === 'down' ? T('Rode down') : T('Lift up')) + ' · ' + dur(d) + (num(s.vertical) && Math.abs(s.vertical) >= 5 ? ' · ' + T(s.vertical < 0 ? '{m} down' : '{m} up', { m: metres(Math.abs(s.vertical)) }) : '');
        b.cls = 'is-lift';
      } else if (m.type === 'run') {
        runNo++;
        b.runNo = runNo;
        b.title = s.name || T('Off the marked runs');
        b.also = (s.names || []).filter(function (n) { return n && n !== s.name; }).slice(0, 3);
        b.diff = num(s.diff) ? s.diff : null;
        b.level = levelWord(b.diff);
        b.cls = levelCls(b.diff) || 'lb-step-none';
        var bits = [T('{m} down', { m: metres(s.vertical) }), T('{m} long', { m: length(s.distance) }), T('top {speed}', { speed: speed(s.topSpeed) })];
        if (num(s.avgSlopeDeg) && s.avgSlopeDeg > 0) bits.push(T('slope about {n}°', { n: Math.round(s.avgSlopeDeg) }));
        // each bit stays on one line: no break at its spaces, nor (in Chinese) between its characters
        b.sub = bits.map(function (x) { x = x.replace(/ /g, '\u00a0'); return isZh() ? x.split('').join('\u2060') : x; }).join(' · ');
      } else return;
      out.push(b);
    });
    return out;
  }
  function bests(segments) {
    var f = null, t = null, l = null, runNo = 0, nos = {};
    (segments || []).forEach(function (s, i) {
      if (s.type !== 'run') return;
      runNo++; nos[i] = runNo;
      if (f === null || (s.topSpeed || 0) > (segments[f].topSpeed || 0)) f = i;
      if (t === null || (s.vertical || 0) > (segments[t].vertical || 0)) t = i;
      if (l === null || (s.distance || 0) > (segments[l].distance || 0)) l = i;
    });
    if (f === null) return null;
    function one(i, what, value) { var s = segments[i]; return { i: i, runNo: nos[i], what: what, value: value, name: s.name || T('Off the marked runs'), diff: num(s.diff) ? s.diff : null }; }
    return [one(f, 'Fastest', speed(segments[f].topSpeed)), one(t, 'Tallest', T('{m} down', { m: metres(segments[t].vertical) })), one(l, 'Longest', length(segments[l].distance))];
  }
  function timeSplit(totals, sport) {
    var t = totals || {}, run = Math.max(0, t.runTime || 0), lift = Math.max(0, t.liftTime || 0);
    var idle = num(t.idleTime) ? Math.max(0, t.idleTime) : Math.max(0, (t.duration || 0) - run - lift), sum = run + lift + idle;
    function part(key, label, ms) { return { key: key, label: label, ms: ms, share: sum > 0 ? ms / sum : 0 }; }
    return [part('run', sport === 'board' ? T('Riding') : T('Skiing'), run), part('lift', T('On lifts'), lift), part('idle', T('Standing and breaks'), idle)];
  }

  /* ---------- the track ---------- */
  /* Map lines: each lift and run its own line, coloured by level; anything between in grey.
     A long silence (a pause) breaks the line instead of drawing a straight jump. */
  function trackGeo(track, segments) {
    var feats = [];
    track = track || [];
    function line(a, b, props) {
      var c = [];
      for (var k = a; k <= b && k < track.length; k++) {
        if (c.length && track[k][2] - track[k - 1][2] > 180000) {
          if (c.length > 1) feats.push({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: c } });
          c = [];
        }
        c.push([track[k][1], track[k][0]]);
      }
      if (c.length > 1) feats.push({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: c } });
    }
    var last = 0;
    (segments || []).forEach(function (s, i) {
      var a = Math.max(0, s.from | 0), b = Math.min(track.length - 1, s.to | 0);
      if (a > last) line(last, a, { kind: 'other', i: -1, color: OTHER_COLOR });
      if (s.type === 'run') line(a, b, { kind: 'run', i: i, color: levelColor(s.diff) });
      else if (s.type === 'lift') line(a, b, { kind: 'lift', i: i, color: LIFT_COLOR });
      else line(a, b, { kind: 'other', i: i, color: OTHER_COLOR });
      last = Math.max(last, b);
    });
    if (last < track.length - 1) line(last, track.length - 1, { kind: 'other', i: -1, color: OTHER_COLOR });
    return { type: 'FeatureCollection', features: feats };
  }
  function coordsOf(track, a, b) {
    var out = [];
    a = Math.max(0, a | 0); b = Math.min(track.length - 1, b == null ? track.length - 1 : b | 0);
    var step = Math.max(1, Math.floor((b - a) / 300));
    for (var k = a; k <= b; k += step) out.push([track[k][1], track[k][0]]);
    if (b >= a && b >= 0) out.push([track[b][1], track[b][0]]);
    return out;
  }
  /* Where the day was at time t: in between two kept points, the position is drawn on a straight line. */
  function idxAt(track, t) {
    var lo = 0, hi = track.length - 1, at = 0;
    while (lo <= hi) { var mid = (lo + hi) >> 1; if (track[mid][2] <= t) { at = mid; lo = mid + 1; } else hi = mid - 1; }
    return at;
  }
  function posAt(track, t) {
    if (!track || !track.length) return null;
    var i = idxAt(track, t), a = track[i], b = track[i + 1];
    if (!b || t <= a[2]) return { lat: a[0], lon: a[1], alt: a[3], speed: t < a[2] ? 0 : a[4], t: t, i: i };
    var gap = b[2] - a[2], f = gap > 0 ? (t - a[2]) / gap : 0;
    if (gap > 180000) return { lat: a[0], lon: a[1], alt: a[3], speed: 0, t: t, i: i, gap: true };
    return {
      lat: a[0] + f * (b[0] - a[0]), lon: a[1] + f * (b[1] - a[1]),
      alt: num(a[3]) && num(b[3]) ? a[3] + f * (b[3] - a[3]) : (num(a[3]) ? a[3] : b[3]),
      speed: a[4] + f * (b[4] - a[4]), t: t, i: i
    };
  }
  function segAt(segments, t) {
    for (var i = 0; i < (segments || []).length; i++) { var s = segments[i]; if (t >= s.start && t <= (num(s.end) ? s.end : s.start)) return i; }
    return -1;
  }
  function topSpeedPoint(track) {
    var best = -1;
    for (var i = 0; i < (track || []).length; i++) if (best < 0 || track[i][4] > track[best][4]) best = i;
    return best;
  }
  /* The replay skips long breaks so a lunch does not take a minute to watch. */
  function skipTo(bl, t) {
    for (var i = 0; i < (bl || []).length; i++) {
      var b = bl[i];
      if (b.type === 'idle' && t >= b.start && t < b.end - 2000) return b.end - 2000;
    }
    return t;
  }
  function whereText(segments, t, sport) {
    var i = segAt(segments, t);
    if (i < 0) return { text: T('Between runs'), i: -1 };
    var s = segments[i];
    if (s.type === 'lift') return { text: s.name ? T('On {name}', { name: s.name }) : T('On a lift'), i: i, type: 'lift' };
    if (s.type === 'run') {
      var rn = s.name || T('Off the marked runs'), lv = levelName(s.diff);   // the key is built from the fixed English level word
      return { text: lv ? T('{name} (' + lv.toLowerCase() + ' run)', { name: rn }) : rn, i: i, type: 'run', diff: s.diff };
    }
    return { text: T('Standing still'), i: i, type: 'idle' };
  }

  /* ---------- charts: plain inline SVG ---------- */
  function niceStep(span) { var steps = [10, 20, 25, 50, 100, 200, 250, 500, 1000]; for (var i = 0; i < steps.length; i++) if (span / steps[i] <= 4) return steps[i]; return 2000; }
  function chartSvg(track, segments, kind, opt) {
    opt = opt || {};
    track = track || [];
    var W = opt.w || 340, H = opt.h || 160, L = 40, R = 10, TOP = 24, B = 24, PW = W - L - R, PH = H - TOP - B;
    var isAlt = kind === 'alt';
    var pts = track.filter(function (p) { return isAlt ? num(p[3]) : num(p[4]); });
    if (pts.length < 2) return '';
    var t0 = track[0][2], t1 = track[track.length - 1][2];
    if (!(t1 > t0)) return '';
    var N = Math.max(10, Math.min(opt.buckets || 280, pts.length));
    var sum = [], cnt = [], i, b;
    for (i = 0; i < N; i++) { sum.push(0); cnt.push(0); }
    pts.forEach(function (p) {
      var k = Math.min(N - 1, Math.max(0, Math.floor((p[2] - t0) / (t1 - t0) * N)));
      sum[k] += isAlt ? p[3] : p[4] * 3.6; cnt[k]++;
    });
    var vals = sum.map(function (s, k) { return cnt[k] ? s / cnt[k] : null; });
    var lo, hi, real = vals.filter(function (v) { return v !== null; });
    var vmin = Math.min.apply(null, real), vmax = Math.max.apply(null, real);
    if (isAlt) {
      var st = niceStep(Math.max(40, vmax - vmin));
      lo = Math.floor((vmin - 5) / st) * st; hi = Math.ceil((vmax + 5) / st) * st;
    } else {
      var top = num(opt.top) ? opt.top * 3.6 : 0;
      pts.forEach(function (p) { if (p[4] * 3.6 > top) top = p[4] * 3.6; });
      lo = 0; hi = Math.max(10, Math.ceil(top / 10) * 10);
    }
    if (hi <= lo) hi = lo + 10;
    function X(t) { return L + (t - t0) / (t1 - t0) * PW; }
    function Y(v) { return TOP + (1 - (v - lo) / (hi - lo)) * PH; }
    function f1(x) { return Math.round(x * 10) / 10; }
    var tMid = function (k) { return t0 + (k + 0.5) / N * (t1 - t0); };
    var out = [];
    out.push('<svg class="k-chart lb-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + (isAlt ? T('Height through the day') : T('Speed through the day')) + '"' +
      ' data-t0="' + t0 + '" data-t1="' + t1 + '" data-l="' + L + '" data-pw="' + PW + '" data-w="' + W + '">');
    // lifts shaded
    (segments || []).forEach(function (s) {
      if (s.type !== 'lift') return;
      var x0 = X(Math.max(t0, s.start)), x1 = X(Math.min(t1, num(s.end) ? s.end : s.start));
      if (x1 - x0 > 0.3) out.push('<rect x="' + f1(x0) + '" y="' + TOP + '" width="' + f1(x1 - x0) + '" height="' + PH + '" fill="#e3e7ee"/>');
    });
    // grid and labels
    var ticks = isAlt ? [lo, (lo + hi) / 2, hi] : [lo, hi / 2, hi];
    ticks.forEach(function (v) {
      var y = f1(Y(v));
      out.push('<line class="k-chart-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '"/>');
      out.push('<text class="k-chart-axis" x="' + (L - 6) + '" y="' + (y + 4) + '" text-anchor="end">' + Math.round(v) + '</text>');
    });
    out.push('<text class="k-chart-axis" x="' + (L - 6) + '" y="' + (TOP - 10) + '" text-anchor="end">' + (isAlt ? T('m') : T('km/h')) + '</text>');
    var span = t1 - t0, every = span > 7 * HOUR ? 2 * HOUR : span > 2 * HOUR ? HOUR : span > HOUR ? 30 * 60000 : 15 * 60000;
    var d0 = new Date(t0); d0.setMinutes(0, 0, 0);
    for (var tt = d0.getTime(); tt <= t1; tt += every) {
      if (tt < t0) continue;
      var x = f1(X(tt));
      if (x < L + 12 || x > W - R - 12) continue;
      out.push('<text class="k-chart-axis" x="' + x + '" y="' + (H - 6) + '" text-anchor="middle">' + clock(tt) + '</text>');
    }
    // the line: grey for all of it, then each run in its level colour on top
    // a few empty buckets in a row (few points are kept while standing) are bridged; a long silence breaks the line
    var area = '', base = '', lastB = -1, bridge = Math.max(1, Math.floor(180000 / ((t1 - t0) / N))), firstX = null, lastX = null;
    for (b = 0; b < N; b++) {
      if (vals[b] === null) continue;
      var px = f1(X(tMid(b))), py = f1(Y(vals[b]));
      base += (lastB >= 0 && b - lastB <= bridge ? 'L' : 'M') + px + ' ' + py;
      if (firstX === null) firstX = px;
      lastX = px;
      lastB = b;
    }
    if (isAlt && firstX !== null) {
      area = base.replace(/M/g, 'L').replace(/^L/, 'M') + 'L' + lastX + ' ' + (TOP + PH) + 'L' + firstX + ' ' + (TOP + PH) + 'Z';
      out.push('<path class="k-chart-area" d="' + area + '" style="fill:#5a697e;fill-opacity:.07"/>');
    }
    out.push('<path class="k-chart-line" d="' + base + '" style="stroke:#9aa9bb;stroke-width:1.6"/>');
    var runs = {};
    for (b = 0; b < N; b++) {
      if (vals[b] === null) continue;
      var si = segAt(segments, tMid(b));
      if (si < 0 || segments[si].type !== 'run') continue;
      (runs[si] = runs[si] || []).push(b);
    }
    Object.keys(runs).forEach(function (si) {
      var list = runs[si], d = '', prev = -2, s = segments[si];
      list.forEach(function (k) {
        if (k !== prev + 1) d += k > 0 && vals[k - 1] !== null ? 'M' + f1(X(tMid(k - 1))) + ' ' + f1(Y(vals[k - 1])) + 'L' : 'M';
        else d += 'L';
        d += f1(X(tMid(k))) + ' ' + f1(Y(vals[k]));
        prev = k;
      });
      if (list.length === 1) d += 'L' + f1(X(tMid(list[0])) + 0.5) + ' ' + f1(Y(vals[list[0]]));
      out.push('<path class="k-chart-line ' + (levelCls(s.diff) || '') + '" d="' + d + '"' + (levelCls(s.diff) ? '' : ' style="stroke:' + NO_LEVEL_COLOR + '"') + ' stroke-width="2.4"/>');
    });
    if (!isAlt) {
      var tp = topSpeedPoint(track);
      if (tp >= 0) {
        var topV = num(opt.top) && opt.top > 0 ? opt.top : track[tp][4];
        var tx = f1(X(track[tp][2])), ty = f1(Y(topV * 3.6));
        out.push('<circle class="k-chart-dot" cx="' + tx + '" cy="' + ty + '" r="4"/>');
        out.push('<text class="k-chart-label" x="' + Math.min(W - R - 2, Math.max(L + 30, tx)) + '" y="' + Math.max(TOP + 10, ty - 8) + '" text-anchor="middle">' + kmh(topV) + '</text>');
      }
    }
    out.push('<line class="k-chart-cross lb-cross" x1="-20" x2="-20" y1="' + TOP + '" y2="' + (TOP + PH) + '"/>');
    out.push('</svg>');
    return out.join('');
  }

  /* ---------- share picture ---------- */
  function shareStats(day) {
    var t = day.totals || {}, out = [
      { v: group(t.vertical), u: T('m'), l: T('skied down') },
      { v: String(t.runs || 0), u: '', l: (t.runs === 1 ? T('run') : T('runs')) },
      { v: kmNum(t.distance), u: T('km'), l: day.sport === 'board' ? T('ridden') : T('skied') },
      { v: String(kmh(t.topSpeed)), u: T('km/h'), l: T('top speed') }
    ];
    var dp = durParts(t.duration);
    out.push({ v: dp.map(function (p) { return p[0] + ' ' + p[1]; }).join(' '), u: '', l: T('on the snow') });
    return out;
  }
  /* Fit the track into a box, keeping its shape: returns [[x, y], ...] matching the track. */
  function project(track, box) {
    if (!track || !track.length) return [];
    var la0 = Infinity, la1 = -Infinity, lo0 = Infinity, lo1 = -Infinity;
    track.forEach(function (p) { if (p[0] < la0) la0 = p[0]; if (p[0] > la1) la1 = p[0]; if (p[1] < lo0) lo0 = p[1]; if (p[1] > lo1) lo1 = p[1]; });
    var k = Math.cos((la0 + la1) / 2 * Math.PI / 180);
    var w = Math.max(1e-6, (lo1 - lo0) * k), h = Math.max(1e-6, la1 - la0);
    var s = Math.min(box.w / w, box.h / h);
    var ox = box.x + (box.w - w * s) / 2, oy = box.y + (box.h - h * s) / 2;
    return track.map(function (p) { return [ox + (p[1] - lo0) * k * s, oy + (la1 - p[0]) * s]; });
  }
  function fileName(day, ext) { return 'ski-day-' + dateKey(day.startedAt) + (ext || ''); }

  /* ---------- made-up days for the test hook ---------- */
  function rng(seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function mdist(a, b) {
    var la = (a[0] + b[0]) / 2 * Math.PI / 180;
    return Math.sqrt(Math.pow((b[0] - a[0]) * 110540, 2) + Math.pow((b[1] - a[1]) * Math.cos(la) * 111320, 2));
  }
  /* Script steps: ['lift', name], ['run', [run ids], { near, stop }], ['break', minutes], ['walk', lift name]. */
  function demoSamples(data, script, t0, seed, pace) {
    var rnd = rng(seed), out = [], t = t0, pos = null, alt = null, base = pace || 5;
    function liftBy(name) { for (var i = 0; i < data.lifts.length; i++) if (data.lifts[i].name === name) return data.lifts[i]; throw new Error('No lift called ' + name); }
    function runBy(id) { for (var i = 0; i < data.runs.length; i++) if (data.runs[i].id === id) return data.runs[i]; throw new Error('No run ' + id); }
    function emit(lat, lon, a, v, dt) {
      out.push({ t: Math.round(t), lat: lat + (rnd() - 0.5) * 3 / 110540, lon: lon + (rnd() - 0.5) * 3 / 81500,
        alt: a + (rnd() - 0.5) * 2, speed: Math.max(0, v + (rnd() - 0.5) * 0.3), acc: 5 });
      t += dt * 1000;
    }
    function stand(sec, every) { for (var s = 0; s < sec; s += every) emit(pos[0], pos[1], alt, rnd() * 0.15, every); }
    /* Move along a line of [lat, lon, ele] at speeds from vAt(fraction), one sample every dt seconds. */
    function along(pts, vAt, dt, stopAt) {
      var cum = [0], k;
      for (k = 1; k < pts.length; k++) cum.push(cum[k - 1] + mdist(pts[k - 1], pts[k]));
      var Ltot = cum[cum.length - 1], d = 0, j = 0, stopped = false;
      while (d < Ltot) {
        while (j < cum.length - 2 && cum[j + 1] < d) j++;
        var f = cum[j + 1] > cum[j] ? (d - cum[j]) / (cum[j + 1] - cum[j]) : 0, a = pts[j], b = pts[j + 1];
        var p = [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2])];
        if (stopAt && !stopped && d / Ltot > stopAt) {
          stopped = true; pos = p; alt = p[2];
          stand(25 + rnd() * 35, 2);
        }
        var v = vAt(d / Ltot);
        emit(p[0], p[1], p[2], v, dt);
        d += v * dt;
      }
      var e = pts[pts.length - 1];
      pos = [e[0], e[1]]; alt = e[2];
    }
    function goStraight(to, toAlt, v, dt) {
      if (mdist(pos, to) < 12) return;
      along([[pos[0], pos[1], alt], [to[0], to[1], toAlt]], function () { return v; }, dt);
    }
    function runLine(r, near) {
      var pts = r.pts.map(function (p, k) { return [p[0], p[1], 0, k]; });
      if (pos && mdist(pos, pts[pts.length - 1]) < mdist(pos, pts[0])) pts.reverse();
      var cum = [0], k;
      for (k = 1; k < pts.length; k++) cum.push(cum[k - 1] + mdist(pts[k - 1], pts[k]));
      var Ltot = cum[cum.length - 1] || 1;
      pts.forEach(function (p, i) { p[2] = r.top - (r.top - r.bottom) * cum[i] / Ltot; });
      if (near && pos) {
        var best = 0;
        pts.forEach(function (p, i) { if (mdist(pos, p) < mdist(pos, pts[best])) best = i; });
        pts = pts.slice(best);
      }
      return pts;
    }
    script.forEach(function (st) {
      var kind = st[0];
      if (kind === 'lift') {
        var L = liftBy(st[1]), bottom = L.pts[0], top = L.pts[L.pts.length - 1];
        if (!pos) { pos = [bottom[0], bottom[1]]; alt = L.bottomEle; }
        goStraight(bottom, L.bottomEle, 1.2, 3);
        stand(60 + rnd() * 120, 4);
        var v = L.len / ((L.minutes || 5) * 60), cum = [0], k;
        for (k = 1; k < L.pts.length; k++) cum.push(cum[k - 1] + mdist(L.pts[k - 1], L.pts[k]));
        var lp = L.pts.map(function (p, i) { return [p[0], p[1], L.bottomEle + (L.topEle - L.bottomEle) * cum[i] / (cum[cum.length - 1] || 1)]; });
        along(lp, function () { return v; }, 2);
        pos = [top[0], top[1]]; alt = L.topEle;
        stand(30 + rnd() * 40, 3);
      } else if (kind === 'run') {
        var opt = st[2] || {}, pts = [];
        st[1].forEach(function (id, n) {
          var piece = runLine(runBy(id), n === 0 && opt.near);
          if (pts.length) {
            var last = pts[pts.length - 1];
            if (mdist(last, piece[0]) < 3) piece = piece.slice(1);
          }
          pts = pts.concat(piece);
          pos = [pts[pts.length - 1][0], pts[pts.length - 1][1]];
        });
        pos = out.length ? [out[out.length - 1].lat, out[out.length - 1].lon] : pos;
        if (mdist(pos, pts[0]) > 12) pts.unshift([pos[0], pos[1], alt]);
        var phase = rnd() * 6, wob = 0.25 + rnd() * 0.15;
        along(pts, function (f) {
          var ramp = Math.min(1, f / 0.06 + 0.25) * Math.min(1, (1 - f) / 0.04 + 0.3);
          return Math.max(1.2, base * ramp * (1 + wob * Math.sin(phase + f * 19) + 0.08 * Math.sin(f * 61)));
        }, 1, opt.stop ? 0.45 + rnd() * 0.1 : 0);
      } else if (kind === 'break') {
        stand(st[1] * 60, 6);
      } else if (kind === 'walk') {
        var W = liftBy(st[1]);
        goStraight(W.pts[0], W.bottomEle, 1.2, 3);
      }
    });
    stand(20, 4);
    return out;
  }
  function demoDay(Rec, data, script, t0, o) {
    o = o || {};
    var samples = demoSamples(data, script, t0, o.seed || 1, o.pace);
    var rec = Rec.create({ lifts: data.lifts, runs: data.runs, locate: o.locate, sport: o.sport || 'ski' });
    rec.start(samples[0].t);
    rec.add(samples);
    var end = samples[samples.length - 1].t + 1000;
    rec.stop(end);
    var day = { id: 'd' + samples[0].t, startedAt: samples[0].t, endedAt: end, sport: o.sport || 'ski', resort: o.resort || 'Grand Hirafu',
      totals: rec.totals(), segments: rec.segments(), rec: rec.toJSON(), demo: true };
    if (o.name) day.name = o.name;
    if (o.note) day.note = o.note;
    return day;
  }
  var FAMILY = '213542145', GREEN = '213556370', SENNOKI_A = '331223300', SENNOKI_B = '1154735919', ALPEN_RED = '213556357', ALPEN_LOW = '331220620';
  var AFQ = 'Ace Family Quad #1', KING = 'King Gondola';
  function demoScripts() {
    var lap = [['lift', AFQ], ['run', [FAMILY]]];
    var slow = [['lift', AFQ], ['run', [FAMILY], { stop: true }]];
    var first = [].concat(slow, slow, lap, slow, [['break', 50]], slow, lap, [['break', 15]], slow, lap);
    var second = [].concat(lap, lap, [['walk', KING], ['lift', KING], ['run', [GREEN, SENNOKI_A, SENNOKI_B], { stop: true }], ['run', [FAMILY], { near: true }],
      ['break', 45], ['walk', KING], ['lift', KING], ['run', [GREEN, ALPEN_RED, ALPEN_LOW]], ['run', [FAMILY], { near: true }]], lap, lap, [['break', 20]], lap, lap);
    var last = [].concat(lap, lap, lap, [['break', 35]], lap);
    return [
      { script: second, start: [2026, 11, 14, 9, 12], seed: 7, pace: 6.4 },
      { script: first, start: [2026, 11, 12, 9, 48], seed: 3, pace: 4.6, note: 'First day on skis! Lunch at the base.' },
      { script: last, start: [2026, 1, 14, 10, 5], seed: 11, pace: 5.2 }
    ];
  }

  var util = {
    num: num, esc: esc, group: group, metres: metres, km: km, kmNum: kmNum, length: length, kmh: kmh, speed: speed, dur: dur, durParts: durParts,
    clock: clock, dateLabel: dateLabel, dateLong: dateLong, dateKey: dateKey, levelName: levelName, levelCls: levelCls, levelColor: levelColor,
    seasonYear: seasonYear, seasonLabel: seasonLabel, seasonRange: seasonRange,
    normalizeDay: normalizeDay, mergeDay: mergeDay, lightRow: lightRow, sortRows: sortRows, openLabel: openLabel, dayTitle: dayTitle,
    sumRows: sumRows, seasonSums: seasonSums, bySeason: bySeason,
    blocks: blocks, bests: bests, timeSplit: timeSplit, trackGeo: trackGeo, coordsOf: coordsOf, posAt: posAt, segAt: segAt, skipTo: skipTo,
    whereText: whereText, topSpeedPoint: topSpeedPoint, chartSvg: chartSvg, shareStats: shareStats, project: project, fileName: fileName,
    demoSamples: demoSamples, demoDay: demoDay, demoScripts: demoScripts
  };

  /* ================================================================ storage */

  var DB_NAME = 'easyway', STORE = 'days', DB_VERSION = 1;
  var MSG_MEMORY = T('This phone is not letting the app keep days (private browsing can do this). Your days stay only until you close the page.');
  var MSG_FULL = T('The phone is full, so this day could not be kept. Free up some space, then open the day again.');
  var mem = null, dbp = null, health = { where: 'phone', message: '' }, notify = null, lastNote = 0;

  function warn(msg) {
    health = { where: 'memory', message: msg };
    var now = Date.now();
    if (notify && now - lastNote > 10 * 60000) { lastNote = now; try { notify(msg); } catch (e) { /* nothing to show it on */ } }
  }
  function memory() { if (!mem) mem = new Map(); return mem; }
  function openDb() {
    if (dbp) return dbp;
    dbp = new Promise(function (resolve, reject) {
      var idb = null;
      try { idb = typeof indexedDB !== 'undefined' ? indexedDB : null; } catch (e) { idb = null; }
      if (!idb) { reject(new Error('no storage')); return; }
      var req;
      try { req = idb.open(DB_NAME, DB_VERSION); } catch (e) { reject(e); return; }
      var timer = setTimeout(function () { reject(new Error('storage did not answer')); }, 5000);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' }).createIndex('startedAt', 'startedAt');
      };
      req.onsuccess = function () {
        clearTimeout(timer);
        var db = req.result;
        db.onversionchange = function () { db.close(); dbp = null; };
        resolve(db);
      };
      req.onerror = function () { clearTimeout(timer); reject(req.error || new Error('storage failed')); };
      req.onblocked = function () { /* another tab holds an old version; wait for the timer */ };
    }).catch(function () { warn(MSG_MEMORY); return null; });
    return dbp;
  }
  function isFull(err) { return !!err && (err.name === 'QuotaExceededError' || /quota|full|space/i.test(String(err.message || ''))); }
  function tx(db, mode, fn) {
    return new Promise(function (resolve, reject) {
      var t, out;
      try { t = db.transaction(STORE, mode); } catch (e) { reject(e); return; }
      t.oncomplete = function () { resolve(out); };
      t.onerror = function () { reject(t.error || new Error('storage failed')); };
      t.onabort = function () { reject(t.error || new Error('storage stopped')); };
      out = fn(t.objectStore(STORE), function (v) { out = v; });
    });
  }
  function changed(action, id) {
    if (typeof window !== 'undefined' && window.Ski && window.Ski.emit) window.Ski.emit('logbook:changed', { action: action, id: id });
  }

  /* Resolves with the id once the day is kept on the phone. When the phone will not keep it (private browsing,
     a full disk) the day is still shown until the page closes, and the promise rejects with a plain sentence
     (err.kept = 'memory', err.id), so a caller holding its own copy knows to keep it. */
  function save(day) {
    var d;
    try { d = normalizeDay(day); } catch (e) { return Promise.reject(e); }
    function inMemory() { var m = memory(); m.set(d.id, mergeDay(m.get(d.id), d)); return { id: d.id, mem: true }; }
    return openDb().then(function (db) {
      if (!db) return inMemory();
      return tx(db, 'readwrite', function (st) {
        var g = st.get(d.id);
        g.onsuccess = function () { st.put(mergeDay(g.result || (mem && mem.get(d.id)), d)); };
      }).then(function () { if (mem) mem.delete(d.id); return { id: d.id }; }, function (err) {
        warn(isFull(err) ? MSG_FULL : MSG_MEMORY);
        return inMemory();
      });
    }).then(function (r) {
      changed('save', r.id);
      if (r.mem) { var e = new Error(health.message || MSG_MEMORY); e.kept = 'memory'; e.id = r.id; throw e; }
      return r.id;
    });
  }
  function list() {
    return openDb().then(function (db) {
      var rows = {};
      function add(day) { rows[day.id] = lightRow(day); }
      var p = !db ? Promise.resolve() : tx(db, 'readonly', function (st) {
        var c = st.openCursor();
        c.onsuccess = function () { var cur = c.result; if (cur) { add(cur.value); cur.continue(); } };
      }).catch(function () { warn(MSG_MEMORY); });
      return p.then(function () {
        if (mem) mem.forEach(add);
        return sortRows(Object.keys(rows).map(function (k) { return rows[k]; }));
      });
    });
  }
  function get(id) {
    id = String(id);
    if (mem && mem.has(id)) return Promise.resolve(mem.get(id));
    return openDb().then(function (db) {
      if (!db) return null;
      return tx(db, 'readonly', function (st, set) {
        var g = st.get(id);
        g.onsuccess = function () { set(g.result || null); };
      }).catch(function () { return null; });
    });
  }
  function remove(id) {
    id = String(id);
    if (mem) mem.delete(id);
    return openDb().then(function (db) {
      if (!db) return;
      return tx(db, 'readwrite', function (st) { st.delete(id); }).catch(function () { /* already gone */ });
    }).then(function () { changed('remove', id); });
  }
  function status() { return { where: health.where, message: health.message }; }

  var api = {
    save: save, list: list, get: get, remove: remove, status: status,
    showDay: function () { return false; }, open: function () { return false; },
    util: util
  };

  /* ================================================================ screens (browser only) */
  if (typeof document === 'undefined' || typeof window === 'undefined' || !window.Ski || !window.Ski.feature) return api;

  var Ski = window.Ski;
  var VIEW_LIST = 'logbook', VIEW_DAY = 'logbook-day';
  var SRC = 'lb-day', LAYERS = ['lb-day-hi', 'lb-day-case', 'lb-day-other', 'lb-day-lift', 'lb-day-run'];
  var cur = null;             // { day, track, blocks, fromList, sel }
  var rp = { t: 0, playing: false, speed: 120, raf: 0, last: 0, lastFollow: 0 };
  var trackCache = {};
  notify = function (msg) { Ski.toast(msg, 6000); };

  (function () {
    if (document.querySelector('link[href*="css/logbook.css"]')) return;
    var l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'css/logbook.css?v=1';
    document.head.appendChild(l);
  })();

  function ic(name, size, color) { return Ski.icon(name, size || 20, color); }
  function trackOf(day) {
    if (!day || !day.rec) return [];
    var key = day.id + ':' + (day.rec.end || '') + ':' + ((day.rec.track && day.rec.track.n) || 0);
    if (trackCache[key]) return trackCache[key];
    var tr = [];
    try { if (window.SkiRecord && SkiRecord.track) tr = SkiRecord.track(day.rec) || []; } catch (e) { tr = []; }
    trackCache = {};
    trackCache[key] = tr;
    return tr;
  }
  function stat(value, unit, label, iconName, attrs, cls) {
    return '<' + (attrs ? 'button type="button" ' + attrs : 'div') + ' class="k-stat' + (cls ? ' ' + cls : '') + '">' +
      '<span class="k-stat-value">' + value + (unit ? '<small>' + unit + '</small>' : '') + '</span>' +
      '<span class="k-stat-label">' + (iconName ? ic(iconName, 15) : '') + label + '</span></' + (attrs ? 'button' : 'div') + '>';
  }
  /* one key for the hours form, so Chinese can word it to fit a small tile */
  function durValue(ms) { var m = mins(ms); return m < 60 ? m + '<small>' + T('min') + '</small>' : T('{h}<small>h</small> {m}<small>min</small>', { h: Math.floor(m / 60), m: pad2(m % 60) }); }
  function head(title, sub, back) {
    return '<div class="head"><h2>' + title + '</h2>' + (back ? '<button class="x" data-lb="back" type="button">' + T('Back') + '</button>' : '<button class="x" data-act="close" type="button">' + T('Close') + '</button>') + '</div>' +
      (sub ? '<p class="sub lb-sub">' + sub + '</p>' : '');
  }
  function show(html, view) {
    var body = Ski.sheet.show('<div class="lb" id="lb-root">' + html + '</div>', { id: view });
    var root = body.querySelector('#lb-root');
    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    root.addEventListener('pointerdown', function (e) {
      if (e.target.id === 'lb-rp-range') stopReplay();
    });
    return root;
  }
  function storageLine() {
    var s = status();
    return s.where === 'memory' ? '<p class="verdict note lb-store">' + esc(s.message) + '</p>' : '';
  }

  /* ---------------------------------------------------------------- the list */
  function open() {
    show(head(T('Logbook')) + '<p class="sub">' + T('Getting your days…') + '</p>', VIEW_LIST);
    list().then(drawList, function () { drawList([]); });
    return true;
  }
  function listKey(n) {
    return n.nodeType === 1 ? n.tagName + ':' + (n.getAttribute('data-lb-day') || n.getAttribute('data-lb-season') ||
      n.getAttribute('data-lb') || n.getAttribute('data-act') || '') : String(n.nodeType);
  }
  function updateList(html) {
    var root = document.getElementById('lb-root');
    if (!root || root.__lbList === html) return;
    var next = document.createElement('div');
    next.innerHTML = html;
    Ski.sheet.patchChildren(root, next, listKey);
    root.__lbList = html;
  }
  function drawList(rows) {
    if (Ski.state.view !== VIEW_LIST) return;
    var now = Date.now(), html = head(T('Logbook'));
    if (!rows.length) {
      html += '<div class="k-empty"><span class="k-empty-icon">' + ic('logbook', 36) + '</span><b>' + T('No days yet') + '</b>' +
        '<p>' + T('Record a day on the mountain and it shows up here: every run and lift, your top speed, and a replay on the map.') + '</p>' +
        '<button class="k-btn is-primary is-block" data-lb="record" type="button">' + ic('record', 20) + T('Go to Record') + '</button></div>' + storageLine();
      updateList(html);
      return;
    }
    var S = seasonSums(rows, now), s = S.season, a = S.all;
    html += '<section class="k-card is-sky lb-season"><div class="k-card-head"><span class="k-card-title">' + T('This season') + '</span><span class="k-card-note">' + S.label + '</span></div>';
    if (s.sessions) {
      html += '<div class="k-stats lb-stats-3">' +
        stat(String(s.days), '', s.days === 1 ? T('day') : T('days'), 'calendar') +
        stat(String(s.runs), '', s.runs === 1 ? T('run') : T('runs'), 'run-down') +
        stat(group(s.vertical), T('m'), T('down'), 'vertical') +
        stat(kmNum(s.distance), T('km'), T('skied'), 'distance') +
        stat(String(kmh(s.topSpeed)), T('km/h'), T('fastest'), 'speed') +
        stat(durValue(s.duration), '', T('on snow'), 'clock') + '</div>';
    } else html += '<p class="k-sub">' + T('No days yet this season. Your older days are below.') + '</p>';
    html += '</section>';
    if (a.sessions !== s.sessions) {
      html += '<p class="lb-alltime"><b>' + T('All time') + '</b> ' + countText(a.days, 'day', 'days') + ' · ' + countText(a.runs, 'run', 'runs') + ' · ' + T('{m} down', { m: metres(a.vertical) }) + ' · ' + km(a.distance) + ' · ' + T('top {speed}', { speed: speed(a.topSpeed) }) + '</p>';
    }
    bySeason(rows).forEach(function (g) {
      html += '<h3>' + (g.year === S.year ? T('Your days') : T('{season} season', { season: g.label })) + '</h3><div class="k-list" data-lb-season="' + g.year + '">';
      g.rows.forEach(function (r) {
        var t = r.totals || {}, ol = openLabel(r, now), d = new Date(r.startedAt);
        html += '<button type="button" class="k-item" data-lb-day="' + esc(r.id) + '">' +
          '<span class="k-item-lead lb-date"><b>' + d.getDate() + '</b><small>' + monthShort(r.startedAt) + '</small></span>' +
          '<span class="k-item-body"><span class="k-item-title">' + esc(dayTitle(r)) + '</span>' +
          '<span class="k-item-sub">' + countText(t.runs || 0, 'run', 'runs') + ' · ' + T('{m} down', { m: metres(t.vertical) }) + '</span>' +
          '<span class="k-item-sub lb-row-place">' + (ol ? '<i class="k-chip is-warn is-small">' + T(ol) + '</i> ' : '') + (r.demo ? '<i class="k-chip is-info is-small">' + T('Sample') + '</i> ' : '') +
          esc((r.name ? dateLabel(r.startedAt) + ' · ' : '') + (r.resort ? T(r.resort) : '')) + '</span></span>' +
          '<span class="k-item-trail">' + kmh(t.topSpeed) + '<small>' + T('km/h') + '</small></span>' +
          '<span class="k-item-go">' + ic('chevron-right', 18) + '</span></button>';
      });
      html += '</div>';
    });
    html += storageLine() + '<p class="fine">' + T('Days are kept on this phone only. Numbers come from the phone’s GPS and can be a little off.') + '</p>';
    updateList(html);
  }

  /* ---------------------------------------------------------------- the day */
  function showDay(idOrDay, opts) {
    opts = opts || {};
    var fromList = opts.fromList || Ski.state.view === VIEW_LIST;
    if (idOrDay && typeof idOrDay === 'object') {
      var d;
      try { d = normalizeDay(idOrDay); } catch (e) { Ski.toast(T('This day could not be opened.')); return false; }
      drawDay(d, fromList);
      return true;
    }
    var loading = show(head(T('Your day'), '', fromList) + '<p class="sub">' + T('Opening the day…') + '</p>', VIEW_DAY);
    get(idOrDay).then(function (day) {
      if (Ski.state.view !== VIEW_DAY || !loading.isConnected) return;
      if (!day) { show(head(T('Day not found'), '', fromList) + '<p class="sub">' + T('This day is no longer on this phone.') + '</p>', VIEW_DAY); return; }
      drawDay(normalizeDay(day), fromList);
    });
    return true;
  }
  function drawDay(day, fromList) {
    stopReplay();
    var track = trackOf(day), segs = day.segments || [], t = day.totals || {};
    var bl = blocks(segs, day.sport);
    var same = cur && cur.day.id === day.id;
    cur = { day: day, track: track, blocks: bl, fromList: fromList, sel: same ? cur.sel : -1 };
    var end = num(day.endedAt) ? day.endedAt : (track.length ? track[track.length - 1][2] : day.startedAt);
    if (!same) rp.t = track.length ? track[0][2] : day.startedAt;
    var ol = openLabel(day);
    var sub = (day.name ? dateLabel(day.startedAt) + ' · ' : '') + (day.resort ? esc(T(day.resort)) + ' · ' : '') + (ol ? T('{start} to now', { start: clock(day.startedAt) }) : T('{start} to {end}', { start: clock(day.startedAt), end: clock(end) }));
    var html = head(esc(dayTitle(day)), sub, fromList);
    if (day.demo) html += '<p class="lb-tags"><i class="k-chip is-info is-small">' + T('Sample day, made up for testing') + '</i></p>';
    if (ol) html += '<p class="verdict note">' + (ol === 'In progress' ? T('This day is still being recorded. The numbers grow as you go.') : T('This day was not finished. It shows what was recorded.')) + '</p>';
    if (day.note) html += '<p class="lb-note">' + esc(day.note) + '</p>';

    // the answer first
    html += '<div class="k-stats lb-top">' +
      stat(group(t.vertical), T('m'), T('skied down'), 'vertical', '', 'is-hero') + '</div>' +
      '<div class="k-stats is-2 lb-top2">' +
      stat(String(t.runs || 0), '', t.runs === 1 ? T('run') : T('runs'), 'run-down') +
      stat(kmNum(t.distance), T('km'), day.sport === 'board' ? T('ridden') : T('skied'), 'distance') +
      stat(String(kmh(t.topSpeed)), T('km/h'), T('top speed'), 'speed', track.length ? 'data-lb="top-speed" aria-label="' + esc(T('Show where you went fastest')) + '"' : '') +
      stat(durValue(t.duration), '', T('on the snow'), 'clock') + '</div>';

    // replay
    if (track.length > 1) {
      var t0 = track[0][2], t1 = track[track.length - 1][2];
      html += '<section class="k-card lb-replay"><div class="k-card-head"><span class="k-card-title">' + T('Replay') + '</span><span class="k-card-note">' + T('Long breaks are skipped') + '</span></div>' +
        '<div class="lb-rp-row"><button type="button" class="k-btn is-primary is-icon" data-lb="play" aria-label="' + T('Play') + '">' + ic('play', 24) + '</button>' +
        '<div class="lb-rp-read"><b id="lb-rp-time">' + clock(rp.t) + '</b><span id="lb-rp-where">' + T('Press play to watch your day') + '</span></div></div>' +
        '<input class="lb-range" id="lb-rp-range" type="range" min="' + t0 + '" max="' + t1 + '" step="1000" value="' + rp.t + '" aria-label="' + T('Time of day') + '">' +
        '<div class="lb-rp-nums"><span>' + T('{n} km/h', { n: '<b id="lb-rp-speed">0</b>' }) + '</span><span>' + T('{n} m high', { n: '<b id="lb-rp-alt">–</b>' }) + '</span></div>' +
        '<div class="k-seg lb-rp-speeds" role="group" aria-label="' + T('Replay speed') + '">' + [30, 120, 600].map(function (x) {
          return '<button type="button" data-lb-speed="' + x + '" class="' + (rp.speed === x ? 'is-on' : '') + '">' + x + '×</button>';
        }).join('') + '</div></section>';
    }

    // timeline
    html += '<h3>' + T('Your day, step by step') + '</h3>';
    if (bl.length) {
      html += '<ol class="k-steps lb-steps">' + bl.map(function (b) {
        var node = b.type === 'run' ? String(b.runNo) : b.type === 'lift' ? ic(/gondola/i.test(b.title) ? 'gondola' : 'chairlift', 17, '#fff') : ic('pause', 15, '#fff');
        var title = '<b>' + esc(b.title) + '</b>' + (b.level ? ' <i class="k-chip is-solid is-small ' + b.cls + '">' + b.level + '</i>' : '') +
          (b.also && b.also.length ? '<span class="lb-also">' + T('then {names}', { names: esc(b.also.join(isZh() ? '、' : ', ')) }) + '</span>' : '');
        return '<li class="k-step ' + b.cls + (cur.sel === b.i ? ' is-now' : '') + '" data-lb-seg="' + b.i + '" role="button" tabindex="0">' +
          '<span class="k-step-node">' + node + '</span><span class="k-step-body">' + title + '<span>' + esc(b.sub) + (b.open ? ' · ' + T('still going') : '') + '</span></span>' +
          '<span class="k-step-meta">' + clock(b.start) + '<small>' + dur(b.dur) + '</small></span></li>';
      }).join('') + '</ol><p class="fine">' + T('Tap a run or lift to see it on the map.') + '</p>';
    } else html += '<p class="sub">' + T('No runs or lifts yet. They show up here once you have skied one.') + '</p>';

    // best of the day
    var best = bests(segs);
    if (best) {
      html += '<section class="k-card lb-best"><div class="k-card-head"><span class="lb-best-icon">' + ic('trophy', 20) + '</span><span class="k-card-title">' + T('Best of the day') + '</span></div><div class="k-list">' +
        best.map(function (x) {
          return '<button type="button" class="k-item" data-lb-seg="' + x.i + '"><span class="k-item-lead">' + ic(x.what === 'Fastest' ? 'speed' : x.what === 'Tallest' ? 'vertical' : 'distance', 20) + '</span>' +
            '<span class="k-item-body"><span class="k-item-title">' + T(x.what) + '</span><span class="k-item-sub">' + (x.diff !== null ? '<i class="k-mark ' + levelCls(x.diff) + '" aria-label="' + levelWord(x.diff) + '"></i> ' : '') + T('Run {n}: {name}', { n: x.runNo, name: esc(x.name) }) + '</span></span>' +
            '<span class="k-item-trail">' + x.value + '</span></button>';
        }).join('') + '</div></section>';
    }

    // time split
    var sp = timeSplit(t, day.sport);
    if (t.duration > 0) {
      html += '<section class="k-card lb-split"><div class="k-card-head"><span class="k-card-title">' + T('Where the time went') + '</span><span class="k-card-note">' + dur(t.duration) + '</span></div>' +
        '<div class="k-split">' + sp.filter(function (p) { return p.share > 0.005; }).map(function (p) {
          return '<i class="' + (p.key === 'run' ? 'is-green' : p.key === 'lift' ? 'is-lift' : 'lb-split-idle') + '" style="flex:' + p.share.toFixed(4) + '"></i>';
        }).join('') + '</div><div class="lb-split-key">' + sp.map(function (p) {
          return '<span><i class="lb-key-' + p.key + '"></i>' + p.label + '<b>' + dur(p.ms) + '</b></span>';
        }).join('') + '</div></section>';
    }

    // charts
    var hc = chartSvg(track, segs, 'alt'), sc = chartSvg(track, segs, 'speed', { top: t.topSpeed });
    if (hc) html += '<section class="k-card lb-chart-card"><div class="k-card-head"><span class="k-card-title">' + T('Height') + '</span><span class="k-card-note">' + (num(t.maxAlt) ? T('top {top}, bottom {bottom}', { top: metres(t.maxAlt), bottom: metres(t.minAlt) }) : '') + '</span></div><div class="k-chart-wrap">' + hc + '</div>' +
      '<p class="lb-chart-key"><span><i class="lb-key-lift"></i>' + T('On a lift') + '</span><span><i class="lb-key-run"></i>' + T('Runs, in their colour') + '</span></p></section>';
    if (sc) html += '<section class="k-card lb-chart-card"><div class="k-card-head"><span class="k-card-title">' + T('Speed') + '</span><span class="k-card-note">' + T('top {top}, average {avg} on runs', { top: speed(t.topSpeed), avg: speed(t.avgSpeed) }) + '</span></div><div class="k-chart-wrap">' + sc + '</div></section>';
    if (hc || sc) html += '<p class="fine">' + T('Tap a chart to jump the replay to that moment.') + '</p>';

    // what you can do with it
    html += '<div class="k-btns lb-actions">' +
      '<button class="k-btn is-tint" data-lb="share" type="button"' + (track.length > 1 ? '' : ' disabled') + '>' + ic('share', 20) + T('Share picture') + '</button>' +
      '<button class="k-btn is-tint" data-lb="gpx" type="button"' + (day.rec ? '' : ' disabled') + '>' + ic('download', 20) + T('Save GPX') + '</button></div>' +
      '<div class="k-btns lb-actions">' +
      '<button class="k-btn" data-lb="edit" type="button">' + ic('edit', 20) + (day.name || day.note ? T('Edit name or note') : T('Name or note')) + '</button>' +
      '<button class="k-btn is-danger" data-lb="delete" type="button">' + ic('trash', 20) + T('Delete') + '</button></div>' +
      storageLine() +
      '<p class="fine">' + T('Numbers come from the phone’s GPS and can be a little off. GPX is a common file that other ski and map apps can open.') + '</p>';

    show(html, VIEW_DAY);
    mapOn(cur);
    paintReplay(true);
  }

  /* ---------------------------------------------------------------- the day on the map */
  function mapReady() { return !!(Ski.map && Ski.state.ready && Ski.mapview); }
  function mapOn(c) {
    if (!mapReady() || !c.track.length) return;
    try {
      var M = Ski.mapview, geo = trackGeo(c.track, c.day.segments);
      M.addSource(SRC, geo);
      M.setData(SRC, geo);
      var w = function (a, b) { return ['interpolate', ['linear'], ['zoom'], 12, a, 16, b]; };
      M.addLayer({ id: 'lb-day-hi', type: 'line', source: SRC, filter: ['==', ['get', 'i'], c.sel], layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#1667e0', 'line-opacity': 0.32, 'line-width': w(10, 20), 'line-blur': 1 } }, 'route-dots');
      M.addLayer({ id: 'lb-day-case', type: 'line', source: SRC, filter: ['!=', ['get', 'kind'], 'lift'], layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': w(4.5, 9) } }, 'route-dots');
      M.addLayer({ id: 'lb-day-other', type: 'line', source: SRC, filter: ['==', ['get', 'kind'], 'other'], layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': OTHER_COLOR, 'line-width': w(1.8, 3.5) } }, 'route-dots');
      M.addLayer({ id: 'lb-day-lift', type: 'line', source: SRC, filter: ['==', ['get', 'kind'], 'lift'], layout: { 'line-cap': 'butt' },
        paint: { 'line-color': '#59606e', 'line-width': w(2, 3.5), 'line-dasharray': [2, 1.6] } }, 'route-dots');
      M.addLayer({ id: 'lb-day-run', type: 'line', source: SRC, filter: ['==', ['get', 'kind'], 'run'], layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': w(2.6, 5.5) } }, 'route-dots');
      if (Ski.map.getLayer('lb-day-hi')) Ski.map.setFilter('lb-day-hi', ['==', ['get', 'i'], c.sel]);
      if (c.sel >= 0) fitSeg(c.sel); else M.fit(coordsOf(c.track));
    } catch (e) { if (window.console) console.warn('logbook map', e); }
  }
  function mapOff() {
    if (!mapReady()) return;
    try {
      LAYERS.forEach(function (id) { Ski.mapview.removeLayer(id); });
      if (Ski.map.getSource(SRC)) Ski.map.removeSource(SRC);
      Ski.mapview.marker('lb-replay', null);
    } catch (e) { /* the map is gone or busy */ }
  }
  function fitSeg(i) {
    var s = cur && cur.day.segments[i];
    if (!s || !mapReady()) return;
    var c = coordsOf(cur.track, s.from, s.to);
    if (c.length > 1) Ski.mapview.fit(c);
    else if (c.length) Ski.mapview.flyTo({ lat: c[0][1], lon: c[0][0], zoom: 16 });
  }
  function select(i) {
    if (!cur) return;
    cur.sel = i;
    var root = document.getElementById('lb-root');
    if (root) Array.prototype.forEach.call(root.querySelectorAll('.lb-steps [data-lb-seg]'), function (el) { el.classList.toggle('is-now', +el.getAttribute('data-lb-seg') === i); });
    if (mapReady() && Ski.map.getLayer('lb-day-hi')) Ski.map.setFilter('lb-day-hi', ['==', ['get', 'i'], i]);
    fitSeg(i);
    var s = cur.day.segments[i];
    if (s) { stopReplay(); rp.t = s.start; paintReplay(true); }
  }

  /* ---------------------------------------------------------------- replay */
  function stopReplay() {
    rp.playing = false;
    if (rp.raf) cancelAnimationFrame(rp.raf);
    rp.raf = 0; rp.last = 0;
    var b = document.querySelector('#lb-root [data-lb="play"]');
    if (b && b.getAttribute('aria-label') !== T('Play')) { b.innerHTML = ic('play', 24); b.setAttribute('aria-label', T('Play')); }
  }
  function startReplay() {
    if (!cur || cur.track.length < 2) return;
    var t1 = cur.track[cur.track.length - 1][2];
    if (rp.t >= t1 - 1000) rp.t = cur.track[0][2];
    rp.playing = true; rp.last = 0;
    var b = document.querySelector('#lb-root [data-lb="play"]');
    if (b) { b.innerHTML = ic('pause', 24); b.setAttribute('aria-label', T('Pause')); }
    rp.raf = requestAnimationFrame(frame);
  }
  function frame(now) {
    if (!rp.playing || !cur) return;
    var dt = rp.last ? Math.min(250, now - rp.last) : 0;
    rp.last = now;
    var t1 = cur.track[cur.track.length - 1][2];
    rp.t = skipTo(cur.blocks, rp.t + dt * rp.speed);
    if (rp.t >= t1) { rp.t = t1; paintReplay(false); stopReplay(); return; }
    paintReplay(false);
    rp.raf = requestAnimationFrame(frame);
  }
  function paintReplay(quiet) {
    if (!cur || cur.track.length < 2) return;
    var p = posAt(cur.track, rp.t);
    if (!p) return;
    var w = whereText(cur.day.segments, rp.t, cur.day.sport);
    var root = document.getElementById('lb-root');
    if (root) {
      var q = function (id) { return root.querySelector('#' + id); };
      var text = function (id, value) { var el = q(id); if (el && el.textContent !== value) el.textContent = value; };
      text('lb-rp-time', clock(rp.t));
      if (q('lb-rp-where') && !(quiet && rp.t === cur.track[0][2])) {
        var where = q('lb-rp-where'), html = (w.type === 'run' && num(w.diff) ? '<i class="k-mark ' + levelCls(w.diff) + '"></i>' : w.type === 'lift' ? '<i class="k-mark is-lift"></i>' : '') + esc(w.text);
        if (where.__lbHtml !== html) { where.innerHTML = html; where.__lbHtml = html; }
      }
      text('lb-rp-speed', String(kmh(p.speed)));
      text('lb-rp-alt', num(p.alt) ? group(p.alt) : '–');
      if (q('lb-rp-range')) q('lb-rp-range').value = String(Math.round(rp.t));
      Array.prototype.forEach.call(root.querySelectorAll('svg.lb-chart'), function (svg) {
        var t0 = +svg.getAttribute('data-t0'), t1 = +svg.getAttribute('data-t1'), L = +svg.getAttribute('data-l'), PW = +svg.getAttribute('data-pw');
        var x = L + (rp.t - t0) / (t1 - t0) * PW, line = svg.querySelector('.lb-cross');
        if (line) { line.setAttribute('x1', x.toFixed(1)); line.setAttribute('x2', x.toFixed(1)); }
      });
    }
    if (!mapReady()) return;
    if (!Ski.mapview.moveMarker('lb-replay', p.lat, p.lon)) Ski.mapview.marker('lb-replay', p.lat, p.lon, '<i class="lb-dot"></i>', { cls: 'lb-marker' });
    var now = Date.now();
    if (rp.playing && now - rp.lastFollow > 600) {
      rp.lastFollow = now;
      try {
        var pt = Ski.map.project([p.lon, p.lat]), c = Ski.map.getContainer(), sheet = document.getElementById('sheet');
        var bottom = c.clientHeight - (sheet ? sheet.offsetHeight + 70 : 300);
        if (pt.x < 30 || pt.x > c.clientWidth - 30 || pt.y < 90 || pt.y > bottom) Ski.map.easeTo({ center: [p.lon, p.lat], duration: 500 });
      } catch (e) { /* map busy */ }
    }
  }

  /* ---------------------------------------------------------------- share, GPX, edit, delete */
  function download(blob, name) {
    var url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener';
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 4000);
  }
  function offer(blob, name, type, title) {
    var file = null;
    try { file = new File([blob], name, { type: type }); } catch (e) { file = null; }
    var can = false;
    try { can = !!(file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })); } catch (e) { can = false; }
    if (can) {
      navigator.share({ files: [file], title: title }).catch(function (err) {
        if (err && err.name === 'AbortError') return;
        download(blob, name);
      });
    } else {
      download(blob, name);
      Ski.toast(T('Saved as {file}. Look in your Downloads or Files.', { file: name }), 5000);
    }
  }
  function drawCard(day, track) {
    var W = 1080, H = 1350, cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    var g = cv.getContext('2d'), F = '-apple-system, BlinkMacSystemFont, "Helvetica Neue", "Segoe UI", Roboto, ' + (isZh() ? '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", ' : '') + 'sans-serif';
    var sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#dcebfd'); sky.addColorStop(0.55, '#f4f8fd'); sky.addColorStop(1, '#ffffff');
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    g.fillStyle = '#0f1b2d'; g.textBaseline = 'alphabetic';
    g.font = '800 74px ' + F;
    g.fillText(day.name ? fitText(g, day.name, W - 160) : dateLong(day.startedAt), 80, 150);
    g.font = '500 38px ' + F; g.fillStyle = '#3d4c61';
    g.fillText((day.name ? dateLong(day.startedAt) + ' · ' : '') + (day.resort && day.resort !== 'Niseko' ? T('{resort}, Niseko', { resort: T(day.resort) }) : T('Niseko')), 82, 208);
    // the track
    var box = { x: 110, y: 270, w: W - 220, h: 620 }, xy = project(track, box), segs = day.segments || [];
    g.lineCap = 'round'; g.lineJoin = 'round';
    function stroke(a, b, color, width, dash) {
      if (b <= a) return;
      g.beginPath(); g.setLineDash(dash || []);
      for (var k = a; k <= b && k < xy.length; k++) {
        if (k > a && track[k][2] - track[k - 1][2] > 180000) g.moveTo(xy[k][0], xy[k][1]);
        else if (k === a) g.moveTo(xy[k][0], xy[k][1]); else g.lineTo(xy[k][0], xy[k][1]);
      }
      g.strokeStyle = color; g.lineWidth = width; g.stroke();
    }
    stroke(0, xy.length - 1, 'rgba(135,149,168,.55)', 5);
    segs.forEach(function (s) { if (s.type === 'lift') stroke(s.from, s.to, '#59606e', 5, [14, 12]); });
    segs.forEach(function (s) { if (s.type === 'run') { stroke(s.from, s.to, '#ffffff', 20); } });
    segs.forEach(function (s) { if (s.type === 'run') stroke(s.from, s.to, levelColor(s.diff), 11); });
    g.setLineDash([]);
    if (xy.length) {
      g.beginPath(); g.arc(xy[0][0], xy[0][1], 15, 0, Math.PI * 2); g.fillStyle = '#ffffff'; g.fill();
      g.beginPath(); g.arc(xy[0][0], xy[0][1], 10, 0, Math.PI * 2); g.fillStyle = '#1667e0'; g.fill();
    }
    // numbers
    var st = shareStats(day), y0 = 960;
    g.fillStyle = 'rgba(255,255,255,.92)';
    roundRect(g, 60, y0 - 20, W - 120, 300, 36); g.fill();
    var cols = [[st[0], 100, y0 + 70, 84], [st[1], 740, y0 + 70, 84], [st[2], 100, y0 + 205, 64], [st[3], 420, y0 + 205, 64], [st[4], 740, y0 + 205, 52]];
    cols.forEach(function (c) {
      var s = c[0], x = c[1], y = c[2], size = c[3];
      g.fillStyle = '#0f1b2d'; g.font = '700 ' + size + 'px ' + F;
      // a long value (hours and minutes in Chinese) gets a smaller size rather than running off the card
      while (size > 30 && g.measureText(s.v).width > W - 80 - x) { size -= 2; g.font = '700 ' + size + 'px ' + F; }
      g.fillText(s.v, x, y);
      var w = g.measureText(s.v).width;
      if (s.u) { g.font = '600 ' + Math.round(size * 0.42) + 'px ' + F; g.fillStyle = '#3d4c61'; g.fillText(s.u, x + w + 8, y); }
      g.font = '500 30px ' + F; g.fillStyle = '#5a697e'; g.fillText(s.l, x + 2, y + 42);
    });
    // a small key and the name of the app
    var ky = H - 46;
    g.font = '600 28px ' + F;
    var seen = {}, key = [], kx = 80;
    segs.forEach(function (s) {
      var k = s.type === 'lift' ? 'lift' : s.type === 'run' ? String(num(s.diff) ? Math.min(2, s.diff) : 'x') : '';
      if (k && !seen[k]) { seen[k] = 1; key.push(k); }
    });
    key.sort();
    key.forEach(function (k) {
      var label = k === 'lift' ? T('Lift') : k === 'x' ? T('Other') : T(LEVEL[+k]);
      if (k === 'lift') { g.strokeStyle = '#59606e'; g.lineWidth = 5; g.setLineDash([10, 8]); g.beginPath(); g.moveTo(kx, ky - 9); g.lineTo(kx + 38, ky - 9); g.stroke(); g.setLineDash([]); }
      else { g.fillStyle = k === 'x' ? NO_LEVEL_COLOR : LEVEL_COLOR[+k]; roundRect(g, kx, ky - 14, 38, 10, 5); g.fill(); }
      g.fillStyle = '#3d4c61'; g.fillText(label, kx + 48, ky - 2);
      kx += 48 + g.measureText(label).width + 36;
    });
    g.textAlign = 'right'; g.fillStyle = '#5a697e'; g.font = '600 28px ' + F;
    g.fillText(T('Niseko Easy Way'), W - 80, ky - 2);
    g.textAlign = 'left';
    return cv;
  }
  function fitText(g, text, max) {
    var t = String(text);
    while (t.length > 3 && g.measureText(t).width > max) t = t.slice(0, -2);
    return t === String(text) ? t : t + '…';
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function modal(html, onAct) {
    closeModal();
    var m = document.createElement('div');
    m.className = 'k-modal lb-modal';
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.innerHTML = '<div class="k-modal-card">' + html + '</div>';
    m.addEventListener('click', function (e) {
      if (e.target === m) { closeModal(); return; }
      var b = e.target.closest('[data-lbm]');
      if (b) onAct(b.getAttribute('data-lbm'), m);
    });
    document.body.appendChild(m);
    return m;
  }
  function closeModal() { Array.prototype.forEach.call(document.querySelectorAll('.lb-modal'), function (m) { m.remove(); }); }
  function sharePicture() {
    if (!cur || cur.track.length < 2) return;
    var day = cur.day, cv = drawCard(day, cur.track), name = fileName(day, '.png'), blob = null;
    var m = modal('<h2 class="k-modal-title">' + T('Your day as a picture') + '</h2><img class="lb-card-img" alt="' + T('Picture of the day: the track and the numbers') + '" src="' + cv.toDataURL('image/png') + '">' +
      '<p class="k-modal-text lb-small">' + T('Nothing is sent until you pick where it goes.') + '</p>' +
      '<div class="k-modal-actions"><button class="k-btn is-primary is-block" data-lbm="share" type="button">' + ic('share', 20) + T('Share or save') + '</button>' +
      '<button class="k-btn is-block" data-lbm="close" type="button">' + T('Close') + '</button></div>', function (act) {
      if (act === 'close') { closeModal(); return; }
      if (act === 'share') {
        if (blob) offer(blob, name, 'image/png', dayTitle(day));
        else Ski.toast(T('One moment, the picture is still being made.'));
      }
    });
    cv.toBlob(function (b) { blob = b; }, 'image/png');
    return m;
  }
  function exportGpx() {
    if (!cur || !cur.day.rec) return;
    var txt;
    try { txt = SkiRecord.gpx(cur.day.rec); } catch (e) { Ski.toast(T('This day has no track that can be saved as GPX.')); return; }
    offer(new Blob([txt], { type: 'application/gpx+xml' }), fileName(cur.day, '.gpx'), 'application/gpx+xml', dayTitle(cur.day));
  }
  function editDay() {
    if (!cur) return;
    var day = cur.day;
    var m = modal('<h2 class="k-modal-title">' + T('Name and note') + '</h2>' +
      '<label class="lb-field"><span>' + T('Name of the day') + '</span><input id="lb-name" type="text" maxlength="60" placeholder="' + esc(dateLabel(day.startedAt)) + '" value="' + esc(day.name || '') + '"></label>' +
      '<label class="lb-field"><span>' + T('Note') + '</span><textarea id="lb-note" rows="3" maxlength="400" placeholder="' + esc(T('Who came, the snow, what you learned')) + '">' + esc(day.note || '') + '</textarea></label>' +
      '<div class="k-modal-actions is-row"><button class="k-btn" data-lbm="close" type="button">' + T('Cancel') + '</button><button class="k-btn is-primary" data-lbm="save" type="button">' + T('Save') + '</button></div>', function (act, el) {
      if (act === 'close') { closeModal(); return; }
      var name = el.querySelector('#lb-name').value.trim(), note = el.querySelector('#lb-note').value.trim();
      closeModal();
      get(day.id).then(function (full) {
        var d = full || day;
        d.name = name; d.note = note;
        var shown = function () {
          if (Ski.state.view === VIEW_DAY && cur && cur.day.id === d.id) { cur.day.name = d.name; cur.day.note = d.note; drawDay(cur.day, cur.fromList); }
        };
        return save(d).then(function () { shown(); Ski.toast(T('Saved.')); }, function (err) {
          if (err && err.kept === 'memory') shown();
          Ski.toast(err && err.kept === 'memory' ? err.message : T('That could not be saved. Try again.'), 6000);
        });
      });
    });
    setTimeout(function () { var i = m.querySelector('#lb-name'); if (i) i.focus(); }, 50);
  }
  function deleteDay() {
    if (!cur) return;
    var day = cur.day, t = day.totals || {};
    var nr = t.runs || 0, gaps = { date: esc(dateLabel(day.startedAt)), resort: esc(day.resort ? T(day.resort) : ''), n: nr };
    var delText = day.resort
      ? T(nr === 1 ? '{date} at {resort}, 1 run. It goes from this phone and cannot come back.' : '{date} at {resort}, {n} runs. It goes from this phone and cannot come back.', gaps)
      : T(nr === 1 ? '{date}, 1 run. It goes from this phone and cannot come back.' : '{date}, {n} runs. It goes from this phone and cannot come back.', gaps);
    modal('<span class="k-modal-icon is-danger">' + ic('trash', 26) + '</span><h2 class="k-modal-title">' + T('Delete this day?') + '</h2>' +
      '<p class="k-modal-text">' + delText + '</p>' +
      '<div class="k-modal-actions"><button class="k-btn is-danger is-primary is-block" data-lbm="delete" type="button">' + T('Delete the day') + '</button>' +
      '<button class="k-btn is-block" data-lbm="close" type="button">' + T('Keep it') + '</button></div>', function (act) {
      closeModal();
      if (act !== 'delete') return;
      remove(day.id).then(function () { Ski.toast(T('Day deleted.')); cur = null; open(); });
    });
  }

  /* ---------------------------------------------------------------- taps */
  function onClick(e) {
    var el = e.target.closest('[data-lb],[data-lb-day],[data-lb-seg],[data-lb-speed],svg.lb-chart');
    if (!el) return;
    if (el.hasAttribute('data-lb-day')) { showDay(el.getAttribute('data-lb-day'), { fromList: true }); return; }
    if (el.hasAttribute('data-lb-seg')) { select(+el.getAttribute('data-lb-seg')); return; }
    if (el.hasAttribute('data-lb-speed')) {
      rp.speed = +el.getAttribute('data-lb-speed');
      Array.prototype.forEach.call(el.parentNode.children, function (b) { b.classList.toggle('is-on', b === el); });
      return;
    }
    if (el.matches && el.matches('svg.lb-chart')) {
      var r = el.getBoundingClientRect(), W = +el.getAttribute('data-w'), L = +el.getAttribute('data-l'), PW = +el.getAttribute('data-pw');
      var x = (e.clientX - r.left) / r.width * W, f = Math.max(0, Math.min(1, (x - L) / PW));
      rp.t = +el.getAttribute('data-t0') + f * (+el.getAttribute('data-t1') - +el.getAttribute('data-t0'));
      paintReplay(false);
      return;
    }
    var act = el.getAttribute('data-lb');
    if (act === 'record') { Ski.tab('record'); return; }
    if (act === 'back') { stopReplay(); open(); return; }
    if (act === 'play') { if (rp.playing) stopReplay(); else startReplay(); return; }
    if (act === 'top-speed' && cur) {
      var k = topSpeedPoint(cur.track);
      if (k >= 0) { stopReplay(); rp.t = cur.track[k][2]; paintReplay(false); if (mapReady()) Ski.mapview.flyTo({ lat: cur.track[k][0], lon: cur.track[k][1], zoom: 16 }); }
      return;
    }
    if (act === 'share') { sharePicture(); return; }
    if (act === 'gpx') { exportGpx(); return; }
    if (act === 'edit') { editDay(); return; }
    if (act === 'delete') { deleteDay(); return; }
  }
  function onInput(e) {
    if (e.target && e.target.id === 'lb-rp-range') { stopReplay(); rp.t = +e.target.value; paintReplay(false); }
  }
  document.addEventListener('keydown', function (e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target && e.target.hasAttribute && e.target.hasAttribute('data-lb-seg') && e.target.closest('#lb-root')) {
      e.preventDefault(); select(+e.target.getAttribute('data-lb-seg'));
    }
    if (e.key === 'Escape') closeModal();
  });

  /* When the day screen closes (Close, another tab, another panel), the map and the replay are tidied away. */
  var lastView = document.body.getAttribute('data-view');
  new MutationObserver(function () {
    var v = document.body.getAttribute('data-view');
    if (v === lastView) return;
    if (lastView === VIEW_DAY && v !== VIEW_DAY) { stopReplay(); mapOff(); closeModal(); }
    lastView = v;
  }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  Ski.on('logbook:changed', function () { if (Ski.state.view === VIEW_LIST) list().then(drawList); });

  /* ---------------------------------------------------------------- test hook: ?logbookdemo=1 */
  function demo() {
    if (!window.SkiRecord || !Ski.state.data) { Ski.toast(T('The sample days need the recorder, which has not loaded.')); return; }
    var made = [];
    try {
      demoScripts().forEach(function (d) {
        var s = d.start;
        made.push(demoDay(SkiRecord, Ski.state.data, d.script, new Date(s[0], s[1], s[2], s[3], s[4]).getTime(),
          { seed: d.seed, pace: d.pace, note: d.note, locate: Ski.locate }));
      });
    } catch (e) { if (window.console) console.error('logbook demo', e); Ski.toast(T('The sample days could not be made.')); return; }
    Promise.all(made.map(function (d) { return save(d).catch(function () { return d.id; }); })).then(function () { open(); });
  }

  api.showDay = showDay;
  api.open = open;
  api._card = function () { return cur ? drawCard(cur.day, cur.track) : null; };   // for tests: the share picture of the open day

  Ski.feature({
    id: 'logbook',
    more: [{ id: 'logbook', label: T('Logbook'), sub: T('Your recorded days'), icon: 'logbook', order: 20, run: function () { open(); } }],
    init: function () { if (/[?&]logbookdemo=1\b/.test(location.search)) setTimeout(demo, 300); }
  });

  return api;
});
