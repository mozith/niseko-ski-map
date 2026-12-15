/* Weather, snow forecast and plain resort facts. No screen code in here,
   so the same file runs in the phone and in the tests.
   Weather data: Open-Meteo (open-meteo.com), free for non-commercial use, CC BY 4.0. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SkiWeather = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* Words a person reads go through T: Chinese in the app when it is switched on, the same English in Node. */
  var T = (typeof SkiI18n !== 'undefined' && SkiI18n.t) ? function (e, v) { return SkiI18n.t(e, v); } : function (e, v) { return v ? e.replace(/\{(\w+)\}/g, function (m, k) { return v[k] === undefined ? m : String(v[k]); }) : e; };
  var say = T;   // inside build(), T is the top point's numbers, so it uses this name

  var API = 'https://api.open-meteo.com/v1/forecast';
  var MODELS = ['jma_seamless', 'best_match'];   // first one wins, the next fills the gaps
  var HOURLY = ['temperature_2m', 'apparent_temperature', 'snowfall', 'weather_code',
    'wind_speed_10m', 'wind_gusts_10m', 'visibility', 'freezing_level_height', 'wind_speed_900hPa'];
  var PAST_DAYS = 3, FORECAST_DAYS = 8;

  var HOUR = 3600000, DAY = 24 * HOUR;
  var CACHE_MS = 30 * 60000;        // a saved forecast is fresh for this long
  var STALE_MAX_MS = 48 * HOUR;     // with no network, an older one than this is not shown
  var FETCH_TIMEOUT_MS = 12000;
  var KEY = 'skiweather:v1:';
  var NO_NETWORK = 'Could not get the weather. Check your signal and try again.';

  var RESORTS = ['Grand Hirafu', 'Hanazono', 'Niseko Village', 'Annupuri'];

  /* Callout limits. Wind in km/h, temperature in degrees C, snow in cm, visibility in metres. */
  var GUST_STRONG = 50, GUST_VERY_STRONG = 70;
  var FEELS_VERY_COLD = -15, FEELS_DANGER = -25;
  var SNOW_FRESH = 3, SNOW_BIG = 20;
  var VIS_POOR = 1000;
  var SKI_FROM = 8, SKI_TO = 17;    // the hours of the day the callouts look at
  var LIFTS_FROM = 7, LIFTS_TO = 19; // the hours a day's weather word and top gust are taken from

  /* Callout sentences, whole, so each language can order the words its own way. {time} is like 13:00. */
  var WIND_STRONG = {
    from: 'Strong gusts at the top from {time}. Upper lifts may stop.',
    tomorrowFrom: 'Strong gusts at the top tomorrow from {time}. Upper lifts may stop.',
    now: 'Strong gusts at the top now. Upper lifts may stop.',
    today: 'Strong gusts at the top today. Upper lifts may stop.',
    tomorrow: 'Strong gusts at the top tomorrow. Upper lifts may stop.'
  };
  var WIND_VERY = {
    from: 'Very strong wind at the top from {time}. Many lifts may stop.',
    tomorrowFrom: 'Very strong wind at the top tomorrow from {time}. Many lifts may stop.',
    now: 'Very strong wind at the top now. Many lifts may stop.',
    today: 'Very strong wind at the top today. Many lifts may stop.',
    tomorrow: 'Very strong wind at the top tomorrow. Many lifts may stop.'
  };
  var POOR_VIS = {
    'today': 'Poor visibility today.', 'tomorrow': 'Poor visibility tomorrow.',
    'this morning': 'Poor visibility this morning.', 'this afternoon': 'Poor visibility this afternoon.',
    'tomorrow morning': 'Poor visibility tomorrow morning.', 'tomorrow afternoon': 'Poor visibility tomorrow afternoon.'
  };
  var WET = {
    'today': 'Rain at the bottom today. The snow will be wet.', 'tomorrow': 'Rain at the bottom tomorrow. The snow will be wet.',
    'this morning': 'Rain at the bottom this morning. The snow will be wet.', 'this afternoon': 'Rain at the bottom this afternoon. The snow will be wet.',
    'tomorrow morning': 'Rain at the bottom tomorrow morning. The snow will be wet.', 'tomorrow afternoon': 'Rain at the bottom tomorrow afternoon. The snow will be wet.'
  };

  var ICONS = ['sun', 'cloud-sun', 'cloud', 'fog', 'drizzle', 'rain', 'sleet', 'snow', 'heavy-snow', 'storm', 'wind'];

  /* Every WMO weather code Open-Meteo lists, mildest first. The order is used to pick a day's worst weather. */
  var CODES = [
    [0, 'Clear sky', 'sun'],
    [1, 'Mostly clear', 'sun'],
    [2, 'Partly cloudy', 'cloud-sun'],
    [3, 'Cloudy', 'cloud'],
    [45, 'Fog', 'fog'],
    [48, 'Freezing fog', 'fog'],
    [51, 'Light drizzle', 'drizzle'],
    [53, 'Drizzle', 'drizzle'],
    [55, 'Heavy drizzle', 'drizzle'],
    [56, 'Light freezing drizzle', 'sleet'],
    [57, 'Freezing drizzle', 'sleet'],
    [61, 'Light rain', 'rain'],
    [80, 'Light rain showers', 'rain'],
    [63, 'Rain', 'rain'],
    [81, 'Rain showers', 'rain'],
    [66, 'Light freezing rain', 'sleet'],
    [67, 'Freezing rain', 'sleet'],
    [65, 'Heavy rain', 'rain'],
    [82, 'Heavy rain showers', 'rain'],
    [77, 'Fine grainy snow', 'snow'],
    [71, 'Light snow', 'snow'],
    [85, 'Light snow showers', 'snow'],
    [73, 'Snow', 'snow'],
    [75, 'Heavy snow', 'heavy-snow'],
    [86, 'Heavy snow showers', 'heavy-snow'],
    [95, 'Thunderstorm', 'storm'],
    [96, 'Thunderstorm with hail', 'storm'],
    [99, 'Thunderstorm with heavy hail', 'storm']
  ];
  var CODE_MAP = {}, CODE_RANK = {};
  CODES.forEach(function (c, i) { CODE_MAP[c[0]] = { text: c[1], icon: c[2] }; CODE_RANK[c[0]] = i; });

  /* 'Snow' is also the name of the Snow button, which other languages word differently, so the weather word
     gets its own key. The {weather} gap is always empty: the English reads exactly 'Snow'. */
  var SAME_WORD = { 'Snow': 'Snow{weather}' };

  function describe(code) {
    var d = CODE_MAP[code];
    return d ? { text: T(SAME_WORD[d.text] || d.text, { weather: '' }), icon: d.icon } : { text: T('Unknown'), icon: 'cloud' };
  }

  function isFog(code) { return code === 45 || code === 48; }
  function isRain(code) { return (code >= 51 && code <= 67) || (code >= 80 && code <= 82); }

  /* ---------- rounding ---------- */

  function whole(v) { return v == null ? null : (Math.round(v) || 0); }             // no "-0"
  function to5(v) { return v == null ? null : Math.round(v / 5) * 5; }
  function toStep(v, step) { return Math.round(v / step) * step; }
  function visRound(v) {
    if (v == null) return null;
    return v < 1000 ? toStep(v, 50) : v < 10000 ? toStep(v, 100) : toStep(v, 1000);
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  /* ---------- places ---------- */

  function points(data) {
    var out = {};
    RESORTS.forEach(function (name) {
      var low = null, high = null;
      (data.lifts || []).forEach(function (l) {
        if (l.resort !== name || !l.pts || !l.pts.length) return;
        if (!low || l.bottomEle < low.bottomEle) low = l;
        if (!high || l.topEle > high.topEle) high = l;
      });
      if (!low) return;
      var b = low.pts[0], t = high.pts[high.pts.length - 1];
      out[name] = {
        base: { lat: b[0], lon: b[1], ele: Math.round(low.bottomEle) },
        top: { lat: t[0], lon: t[1], ele: Math.round(high.topEle) }
      };
    });
    return out;
  }

  function facts(data) {
    var out = {};
    RESORTS.forEach(function (name) {
      var lifts = 0, gondolas = 0, carpets = 0, topM = -Infinity, bottomM = Infinity;
      (data.lifts || []).forEach(function (l) {
        if (l.resort !== name) return;
        if (l.type === 'magic_carpet') carpets++;
        else { lifts++; if (l.type === 'gondola') gondolas++; }
        if (l.topEle > topM) topM = l.topEle;
        if (l.bottomEle < bottomM) bottomM = l.bottomEle;
      });
      if (!lifts && !carpets) return;

      /* A named run is often drawn in several pieces. Add the pieces up and count the name once. */
      var byName = {};
      (data.runs || []).forEach(function (r) {
        if (r.resort !== name || !r.name) return;
        var g = byName[r.name] || (byName[r.name] = { name: r.name, len: 0, byDiff: [0, 0, 0] });
        g.len += r.len || 0;
        g.byDiff[Math.min(r.diff, 2)] += r.len || 0;      // expert runs count as black
      });
      var unnamed = 0;
      (data.runs || []).forEach(function (r) { if (r.resort === name && !r.name) unnamed += r.len || 0; });
      var tally = [{ count: 0, m: 0 }, { count: 0, m: 0 }, { count: 0, m: 0 }];
      var longest = null;
      Object.keys(byName).forEach(function (k) {
        var g = byName[k], d = 0;
        if (g.byDiff[1] > g.byDiff[d]) d = 1;             // a mixed run takes the colour of most of its length
        if (g.byDiff[2] > g.byDiff[d]) d = 2;
        tally[d].count++; tally[d].m += g.len;
        if (!longest || g.len > longest.len) longest = g;
      });
      var km = function (m) { return Math.round(m / 100) / 10; };
      out[name] = {
        lifts: lifts, gondolas: gondolas, carpets: carpets,
        runs: {
          green: { count: tally[0].count, km: km(tally[0].m) },
          red: { count: tally[1].count, km: km(tally[1].m) },
          black: { count: tally[2].count, km: km(tally[2].m) }
        },
        unnamedKm: km(unnamed),                           // runs with no name on the map, not counted above
        topM: Math.round(topM), bottomM: Math.round(bottomM), verticalM: Math.round(topM - bottomM),
        longestRun: longest ? { name: longest.name, km: km(longest.len) } : null
      };
    });
    return out;
  }

  /* ---------- the request ---------- */

  function url(pt) {
    var f = function (v) { return (+v).toFixed(4); };
    return API +
      '?latitude=' + f(pt.base.lat) + ',' + f(pt.top.lat) +
      '&longitude=' + f(pt.base.lon) + ',' + f(pt.top.lon) +
      '&elevation=' + pt.base.ele + ',' + pt.top.ele +
      '&hourly=' + HOURLY.join(',') +
      '&daily=sunrise,sunset' +
      '&models=' + MODELS.join(',') +
      '&past_days=' + PAST_DAYS + '&forecast_days=' + FORECAST_DAYS +
      '&timezone=Asia%2FTokyo';
  }

  /* One series, hour by hour: the first model that has a number wins. */
  function merged(block, name, n) {
    var cols = MODELS.map(function (m) { return block[name + '_' + m]; }).concat([block[name]])
      .filter(function (c) { return Array.isArray(c); });
    var out = new Array(n);
    for (var i = 0; i < n; i++) {
      var v = null;
      for (var c = 0; c < cols.length && v == null; c++) v = cols[c][i];
      out[i] = v == null ? null : v;
    }
    return out;
  }

  /* Boil the big answer down to the few rows we use. This small form is also what gets cached. */
  function slim(raw, fetched) {
    if (!Array.isArray(raw) || raw.length < 2 || !raw[0].hourly || !raw[1].hourly) throw new Error('bad answer');
    var off = raw[0].utc_offset_seconds || 0;
    var times = raw[0].hourly.time, n = times.length;
    if (!n) throw new Error('bad answer');
    var iso = function (s) { return Date.parse(s + ':00Z') - off * 1000; };
    var point = function (p, isTop) {
      var h = p.hourly;
      var wind = merged(h, 'wind_speed_10m', n), gust = merged(h, 'wind_gusts_10m', n);
      if (isTop) {
        /* The wind in open air at about summit height is nearer to what the top lifts feel. */
        var high = merged(h, 'wind_speed_900hPa', n);
        wind = wind.map(function (v, i) { return high[i] == null ? v : Math.max(v == null ? 0 : v, high[i]); });
      }
      gust = gust.map(function (v, i) {             // a gust is never less than the steady wind
        if (v == null) return wind[i];
        return wind[i] == null ? v : Math.max(v, wind[i]);
      });
      /* The two models can disagree. If one says you can see under 1 km and the other
         says it is dry, call it fog, so the words and the number match. */
      var vis = merged(h, 'visibility', n);
      var code = merged(h, 'weather_code', n).map(function (c, i) {
        return vis[i] != null && vis[i] < VIS_POOR && c != null && c <= 3 ? 45 : c;
      });
      return {
        temp: merged(h, 'temperature_2m', n), feels: merged(h, 'apparent_temperature', n),
        snow: merged(h, 'snowfall', n), code: code,
        wind: wind, gust: gust, vis: vis
      };
    };
    var d = raw[0].daily || {};
    var pack = {
      v: 1, fetched: fetched, off: off, t0: iso(times[0]), n: n,
      base: point(raw[0], false), top: point(raw[1], true),
      frz: merged(raw[1].hourly, 'freezing_level_height', n),
      sun: { date: d.time || [], rise: merged(d, 'sunrise', (d.time || []).length), set: merged(d, 'sunset', (d.time || []).length) }
    };
    if (pack.base.temp[pack.n - 1] == null && pack.base.temp[0] == null) throw new Error('bad answer');
    return pack;
  }

  /* ---------- from the small form to what the screen shows ---------- */

  function build(resort, pack, now, stale) {
    var off = pack.off * 1000, n = pack.n, B = pack.base, T = pack.top;
    var idx = function (ms) { return Math.round((ms - pack.t0) / HOUR); };
    var at = function (i) { return pack.t0 + i * HOUR; };
    var local = function (ms) { return new Date(ms + off); };            // read it with the UTC getters
    var hourOf = function (i) { return local(at(i)).getUTCHours(); };
    var label = function (i) { return pad(hourOf(i)) + ':00'; };

    var i0 = Math.floor((now - pack.t0) / HOUR);                         // the hour we are in
    if (i0 < 0 || i0 + 24 >= n) return null;                             // this forecast does not cover now
    var day0 = Math.floor((now + off) / DAY) * DAY - off;                // 00:00 today, Tokyo time
    var h0 = local(now).getUTCHours();

    var clamp = function (i) { return Math.max(0, Math.min(n - 1, i)); };
    /* Each snow number is what fell in the hour before its time, so a sum runs from just after `a` up to `b`. */
    var sum = function (arr, a, b) {
      var s = 0;
      for (var i = Math.max(0, a + 1); i <= Math.min(n - 1, b); i++) s += arr[i] || 0;
      return s;
    };
    var each = function (arr, a, b, fn) {                                // hours a to b, both counted
      for (var i = clamp(a); i <= clamp(b); i++) if (arr[i] != null) fn(arr[i], i);
    };
    var minOf = function (arr, a, b) { var m = null; each(arr, a, b, function (v) { if (m == null || v < m) m = v; }); return m; };
    var maxOf = function (arr, a, b) { var m = null; each(arr, a, b, function (v) { if (m == null || v > m) m = v; }); return m; };
    var worst = function (arr, a, b) {
      var w = null;
      each(arr, a, b, function (v) { if (w == null || (CODE_RANK[v] || 0) > (CODE_RANK[w] || 0)) w = v; });
      return w;
    };
    /* One word for a stretch of hours: rain or snow wins if there is any, else whatever most hours have. */
    var typical = function (arr, a, b) {
      var w = worst(arr, a, b);
      if (w == null || (CODE_RANK[w] || 0) >= CODE_RANK[51]) return w;
      var seen = {}, best = null;
      each(arr, a, b, function (v) {
        seen[v] = (seen[v] || 0) + 1;
        if (best == null || seen[v] > seen[best] || (seen[v] === seen[best] && (CODE_RANK[v] || 0) > (CODE_RANK[best] || 0))) best = v;
      });
      return best;
    };
    var iconFor = function (code, gust) {
      var ic = describe(code).icon;
      if (gust != null && gust >= GUST_STRONG && (ic === 'sun' || ic === 'cloud-sun' || ic === 'cloud')) ic = 'wind';
      return ic;
    };

    var nowAt = function (P) {
      return {
        tempC: whole(P.temp[i0]), feelsC: whole(P.feels[i0]),
        windKmh: to5(P.wind[i0]), gustKmh: to5(P.gust[i0]),
        code: P.code[i0], text: describe(P.code[i0]).text, icon: iconFor(P.code[i0], P.gust[i0]),
        visibilityM: visRound(P.vis[i0])
      };
    };

    /* Snow is taken at the top point, where most of the skiing is. */
    var S = T.snow;
    var iDay = idx(day0);                                                // 00:00 today
    var nightFrom = h0 < 6 ? iDay - 6 : iDay + 18;                       // 18:00 to 06:00, the night we are in or the next one
    var snow = {
      last24Cm: whole(sum(S, i0 - 24, i0)),
      last72Cm: whole(sum(S, i0 - 72, i0)),
      todayCm: whole(sum(S, iDay, iDay + 24)),
      tonightCm: whole(sum(S, nightFrom, nightFrom + 12)),
      tomorrowCm: whole(sum(S, iDay + 24, iDay + 48)),
      next3DaysCm: whole(sum(S, i0, i0 + 72)),
      next7DaysCm: whole(sum(S, i0, i0 + 168))
    };

    var hours = [];
    for (var k = 0; k < 24; k++) {
      var i = i0 + k;
      hours.push({
        t: at(i), hourLabel: label(i),
        tempTopC: whole(T.temp[i]), tempBaseC: whole(B.temp[i]),
        snowCm: whole(S[i]), gustKmh: to5(T.gust[i]),
        code: T.code[i], icon: iconFor(T.code[i], T.gust[i])
      });
    }

    /* 'Mon 15'. One whole label per weekday, so each language can put the date where it belongs. */
    var WD = ['Sun {d}', 'Mon {d}', 'Tue {d}', 'Wed {d}', 'Thu {d}', 'Fri {d}', 'Sat {d}'];
    var days = [];
    for (var d = 0; d < 7; d++) {
      var a = iDay + d * 24, b = a + 23, L = local(day0 + d * DAY);
      /* the day's weather and wind are for the hours the lifts run; an hour of fog should not hide a sunny day */
      var code = typical(T.code, a + LIFTS_FROM, a + LIFTS_TO), gust = maxOf(T.gust, a + LIFTS_FROM, a + LIFTS_TO);
      days.push({
        date: L.getUTCFullYear() + '-' + pad(L.getUTCMonth() + 1) + '-' + pad(L.getUTCDate()),
        dayLabel: say(WD[L.getUTCDay()], { d: L.getUTCDate() }),
        snowCm: whole(sum(S, a, a + 24)),
        minTopC: whole(minOf(T.temp, a, b)), maxBaseC: whole(maxOf(B.temp, a, b)),
        gustKmh: to5(gust),
        code: code, text: describe(code).text, icon: iconFor(code, gust)
      });
    }

    var sun = { rise: null, set: null };
    var si = pack.sun.date.indexOf(days[0].date);
    if (si >= 0) {
      sun.rise = pack.sun.rise[si] ? String(pack.sun.rise[si]).slice(11, 16) : null;
      sun.set = pack.sun.set[si] ? String(pack.sun.set[si]).slice(11, 16) : null;
    }

    var frz = pack.frz[i0];
    return {
      resort: resort, updated: pack.fetched, stale: !!stale,
      base: nowAt(B), top: nowAt(T),
      snow: snow,
      freezingLevelM: frz == null ? null : Math.max(0, toStep(frz, 50)),
      hours: hours, days: days,
      callouts: callouts(),
      sun: sun
    };

    /* Up to 4 short lines, most important first. Before 16:00 they are about the rest of today's
       ski hours; after that they are about tomorrow's. */
    function callouts() {
      var today = h0 < SKI_TO - 1;
      var dayAt = today ? iDay : iDay + 24;
      var from = dayAt + SKI_FROM, to = dayAt + SKI_TO;
      var fromNow = today && i0 >= from;
      if (fromNow) from = i0;
      var list = [];
      var add = function (weight, text, vars) { list.push({ w: weight, text: say(text, vars) }); };

      /* wind at the top */
      var gMax = maxOf(T.gust, from, to), gFirst = -1;
      each(T.gust, from, to, function (v, i) { if (gFirst < 0 && v >= GUST_STRONG) gFirst = i; });
      if (gFirst >= 0) {
        var very = gMax >= GUST_VERY_STRONG;
        var gWhen = gFirst > from ? (today ? 'from' : 'tomorrowFrom') : fromNow ? 'now' : today ? 'today' : 'tomorrow';
        add(very ? 100 : 80, (very ? WIND_VERY : WIND_STRONG)[gWhen], { time: label(gFirst) });
      }

      /* cold at the top */
      var cold = minOf(T.feels, from, to);
      if (cold != null && cold <= FEELS_DANGER) {
        add(95, today ? 'Dangerously cold at the top: feels like {n}. Cover all skin.' : 'Dangerously cold at the top tomorrow: feels like {n}. Cover all skin.', { n: whole(cold) });
      } else if (cold != null && cold <= FEELS_VERY_COLD) {
        add(70, today ? 'Very cold at the top: feels like {n}.' : 'Very cold at the top tomorrow: feels like {n}.', { n: whole(cold) });
      }

      /* snow */
      if (h0 < 12) {
        var night = sum(S, iDay - 6, Math.min(i0, iDay + SKI_FROM));     // 18:00 last night until now, or 08:00
        var more = sum(S, i0, iDay + 18);
        if (night >= SNOW_BIG) add(85, 'Lots of fresh snow overnight: about {n} cm.', { n: whole(night) });
        else if (night >= SNOW_FRESH) add(82, 'Fresh snow overnight: about {n} cm.', { n: whole(night) });
        if (more >= SNOW_FRESH + 2) add(50, 'More snow today: about {n} cm by evening.', { n: whole(more) });
      } else {
        var tonight = sum(S, iDay + 18, iDay + 30);
        if (tonight >= SNOW_BIG) add(85, 'Heavy snow tonight: about {n} cm by morning.', { n: whole(tonight) });
        else if (tonight >= SNOW_FRESH) add(82, 'Snow tonight: about {n} cm by morning.', { n: whole(tonight) });
      }

      /* fog and rain, by half of the day */
      var half = function (test) {
        var a = 0, p = 0;
        for (var i = clamp(from); i <= clamp(to); i++) if (test(i)) { if (hourOf(i) < 12) a++; else p++; }
        if (a + p < 2) return null;                                      // one odd hour is not worth a line
        var am = a > 0 && a >= p / 3, pm = p > 0 && p >= a / 3;
        if (am && pm) return today ? 'today' : 'tomorrow';
        return (today ? 'this ' : 'tomorrow ') + (am ? 'morning' : 'afternoon');      // also the key into POOR_VIS and WET
      };
      var poor = half(function (i) {
        return isFog(T.code[i]) || isFog(B.code[i]) || (T.vis[i] != null && T.vis[i] < VIS_POOR) || (B.vis[i] != null && B.vis[i] < VIS_POOR);
      });
      if (poor) add(60, POOR_VIS[poor]);
      var rain = half(function (i) { return isRain(B.code[i]); });
      if (rain) add(55, WET[rain]);

      /* nothing to warn about */
      if (!list.length && (gMax == null || gMax < 30) && (CODE_RANK[typical(T.code, from, to)] || 0) <= CODE_RANK[2]) {
        add(10, today ? 'Clear and calm today. A good day to ski.' : 'Clear and calm tomorrow. A good day to ski.');
      }

      list.sort(function (x, y) { return y.w - x.w; });
      return list.slice(0, 4).map(function (c) { return c.text; });
    }
  }

  /* ---------- load, with the cache ---------- */

  function clock(now) {
    if (typeof now === 'function') now = now();
    if (now instanceof Date) now = now.getTime();
    return typeof now === 'number' && isFinite(now) ? now : Date.now();
  }

  function readStore(store, key) {
    if (!store || typeof store.get !== 'function') return Promise.resolve(null);
    return Promise.resolve().then(function () { return store.get(key); }).then(function (v) {
      if (typeof v === 'string') v = JSON.parse(v);
      return v && v.v === 1 && typeof v.fetched === 'number' && v.base && v.top ? v : null;
    }).catch(function () { return null; });
  }

  function writeStore(store, key, value) {
    if (!store || typeof store.set !== 'function') return Promise.resolve();
    return Promise.resolve().then(function () { return store.set(key, value); }).catch(function () {});
  }

  function getJson(fetchFn, address) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, FETCH_TIMEOUT_MS) : null;
    var done = function () { if (timer) clearTimeout(timer); };
    return Promise.resolve().then(function () {
      return fetchFn(address, ctl ? { signal: ctl.signal } : undefined);
    }).then(function (res) {
      if (!res || !res.ok) throw new Error('http ' + (res && res.status));
      return res.json();
    }).then(function (j) { done(); return j; }, function (e) { done(); throw e; });
  }

  function load(opts) {
    opts = opts || {};
    var resort = opts.resort;
    var fetchFn = opts.fetch || (typeof fetch === 'function' ? fetch : null);
    var pt = opts.data ? points(opts.data)[resort] : null;
    if (!pt) return Promise.reject(new Error(T('There is no weather for that resort.')));
    if (!fetchFn) return Promise.reject(new Error(T(NO_NETWORK)));
    var key = KEY + resort;

    return readStore(opts.store, key).then(function (cached) {
      var now = clock(opts.now);
      var age = cached ? now - cached.fetched : Infinity;
      if (cached && age >= 0 && age < CACHE_MS) {
        var fresh = build(resort, cached, now, false);
        if (fresh) return fresh;
      }
      return getJson(fetchFn, url(pt)).then(function (raw) {
        var t = clock(opts.now);
        var pack = slim(raw, t);
        var out = build(resort, pack, t, false);
        if (!out) throw new Error('bad answer');
        return writeStore(opts.store, key, pack).then(function () { return out; });
      }).catch(function () {
        var t = clock(opts.now);
        var old = cached && Math.abs(t - cached.fetched) < STALE_MAX_MS ? build(resort, cached, t, true) : null;
        if (old) return old;
        throw new Error(T(NO_NETWORK));
      });
    });
  }

  return {
    points: points,
    load: load,
    describe: describe,
    facts: facts,
    /* extras, handy for tests and the screen */
    url: url,
    icons: ICONS.slice(),
    codes: CODES.map(function (c) { return c[0]; }),
    resorts: RESORTS.slice(),
    credit: T('Weather data by Open-Meteo.com (CC BY 4.0)')
  };
});
