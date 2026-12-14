/* Tests for docs/js/conditions-core.js. Run: node tests/conditions-core.test.js
   Add --offline to skip the one live call to Open-Meteo. */
'use strict';
const fs = require('fs');
const path = require('path');
const W = require('../docs/js/conditions-core.js');

const data = JSON.parse(fs.readFileSync(path.join(__dirname, '../docs/data.json'), 'utf8'));
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/open-meteo-sample.json'), 'utf8'));

let passed = 0, failed = 0;
function ok(cond, name) {
  if (cond) passed++;
  else { failed++; console.log('FAIL  ' + name); }
}
function eq(a, b, name) { ok(a === b, name + '  (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }

const HOUR = 3600000;
const MODELS = ['jma_seamless', 'best_match'];
const TODAY = fixture[0].daily.time[3];                       // the day the fixture was saved (3 past days come first)
const tokyo = (date, hhmm) => Date.parse(date + 'T' + hhmm + ':00+09:00');
const NOW = tokyo(TODAY, '10:20');
const dayPlus = (n) => new Date(tokyo(TODAY, '00:00') + n * 24 * HOUR + 9 * HOUR).toISOString().slice(0, 10);
const clone = (o) => JSON.parse(JSON.stringify(o));

function fakeFetch(body) {
  const f = async (url) => {
    f.calls++; f.url = url;
    if (f.fail) throw new TypeError('fetch failed');
    return { ok: true, status: 200, json: async () => clone(body) };
  };
  f.calls = 0; f.fail = false;
  return f;
}
function fakeStore() {
  const m = new Map();
  return { get: (k) => m.get(k), set: (k, v) => { m.set(k, JSON.stringify(v)); }, map: m };   // keeps text, like the phone does
}
const load = (body, now, extra) => W.load(Object.assign({ data, resort: 'Grand Hirafu', fetch: fakeFetch(body), now }, extra || {}));

/* Set one series, at one point (0 base, 1 top), for both models, between two Tokyo times (both counted). */
function setRange(raw, point, name, from, to, value) {
  const h = raw[point].hourly;
  h.time.forEach((t, i) => {
    const ms = Date.parse(t + ':00+09:00');
    if (ms < from || ms > to) return;
    MODELS.forEach((m) => { h[name + '_' + m][i] = value; });
  });
}
function setAll(raw, point, name, value) { setRange(raw, point, name, -Infinity, Infinity, value); }

/* A dull day: no snow, light wind, mild cold, some cloud, clear air. Edge cases start from this. */
function calm() {
  const raw = clone(fixture);
  [0, 1].forEach((p) => {
    setAll(raw, p, 'snowfall', 0);
    setAll(raw, p, 'wind_speed_10m', 5);
    setAll(raw, p, 'wind_speed_900hPa', 10);
    setAll(raw, p, 'wind_gusts_10m', 15);
    setAll(raw, p, 'temperature_2m', p ? -6.4 : -2.5);
    setAll(raw, p, 'apparent_temperature', p ? -10 : -5);
    setAll(raw, p, 'weather_code', 3);
    setAll(raw, p, 'visibility', 20000);
    setAll(raw, p, 'freezing_level_height', 120);
  });
  return raw;
}

const plain = (s) => typeof s === 'string' && s.length > 0 && s.length <= 80 && !/[\u2013\u2014]/.test(s) && /[.]$/.test(s);

async function main() {
  /* ---- points ---- */
  const pts = W.points(data);
  eq(Object.keys(pts).join('|'), 'Grand Hirafu|Hanazono|Niseko Village|Annupuri', 'points: four resorts, Moiwa left out');
  eq(pts['Grand Hirafu'].base.ele, 259, 'points: Hirafu base height');
  eq(pts['Grand Hirafu'].top.ele, 1180, 'points: Hirafu top height');
  Object.keys(pts).forEach((r) => {
    const p = pts[r];
    ok(p.top.ele - p.base.ele > 500, 'points: ' + r + ' top is well above base');
    ok([p.base, p.top].every((q) => q.lat > 42.8 && q.lat < 42.9 && q.lon > 140.6 && q.lon < 140.72), 'points: ' + r + ' is on the mountain');
  });

  /* ---- the request ---- */
  const u = W.url(pts['Grand Hirafu']);
  ok(u.startsWith('https://api.open-meteo.com/v1/forecast?'), 'url: host');
  ok(u.includes('&elevation=259,1180&'), 'url: heights');
  ok(u.includes('models=jma_seamless,best_match'), 'url: models');
  ok(u.includes('timezone=Asia%2FTokyo'), 'url: Tokyo time');
  ok(u.includes('latitude=42.8583,42.8708'), 'url: two points');

  /* ---- describe ---- */
  const documented = [0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99];
  const ICONS = ['sun', 'cloud-sun', 'cloud', 'fog', 'drizzle', 'rain', 'sleet', 'snow', 'heavy-snow', 'storm', 'wind'];
  eq(W.icons.join(), ICONS.join(), 'describe: the icon list');
  eq(W.codes.slice().sort((a, b) => a - b).join(), documented.join(), 'describe: knows every code Open-Meteo lists');
  const seenText = new Set();
  documented.forEach((c) => {
    const d = W.describe(c);
    ok(d && typeof d.text === 'string' && d.text.length > 2 && d.text !== 'Unknown' && !/[\u2013\u2014]/.test(d.text), 'describe: text for ' + c);
    ok(ICONS.includes(d.icon), 'describe: icon for ' + c);
    seenText.add(d.text);
  });
  eq(seenText.size, documented.length, 'describe: every code has its own words');
  eq(JSON.stringify(W.describe(71)), '{"text":"Light snow","icon":"snow"}', 'describe: 71');
  eq(W.describe(75).icon, 'heavy-snow', 'describe: 75');
  eq(W.describe(0).icon, 'sun', 'describe: 0');
  eq(W.describe(45).icon, 'fog', 'describe: 45');
  eq(W.describe(95).icon, 'storm', 'describe: 95');
  eq(W.describe(12345).icon, 'cloud', 'describe: a code nobody knows still gets an icon');
  eq(W.describe(undefined).text, 'Unknown', 'describe: nothing in');

  /* ---- facts ---- */
  const facts = W.facts(data);
  eq(Object.keys(facts).join('|'), 'Grand Hirafu|Hanazono|Niseko Village|Annupuri', 'facts: four resorts');
  console.log('\nResort facts:');
  Object.keys(facts).forEach((r) => {
    const f = facts[r];
    console.log('  ' + r + ': ' + f.lifts + ' lifts (' + f.gondolas + ' gondolas, ' + f.carpets + ' carpets), ' +
      'runs green ' + f.runs.green.count + ' / ' + f.runs.green.km + ' km, red ' + f.runs.red.count + ' / ' + f.runs.red.km + ' km, black ' +
      f.runs.black.count + ' / ' + f.runs.black.km + ' km, no name ' + f.unnamedKm + ' km, ' + f.bottomM + ' to ' + f.topM + ' m (' + f.verticalM + ' m drop), longest ' +
      f.longestRun.name + ' ' + f.longestRun.km + ' km');
    ok(f.lifts >= 4 && f.lifts <= 15, 'facts: ' + r + ' lift count');
    ok(f.gondolas >= 1 && f.gondolas < f.lifts, 'facts: ' + r + ' gondolas');
    eq(f.verticalM, f.topM - f.bottomM, 'facts: ' + r + ' drop');
    ok(f.topM > 1000 && f.topM < 1310 && f.bottomM > 200 && f.bottomM < 450, 'facts: ' + r + ' heights');
    const total = f.runs.green.count + f.runs.red.count + f.runs.black.count;
    const names = new Set(data.runs.filter((x) => x.resort === r && x.name).map((x) => x.name));
    eq(total, names.size, 'facts: ' + r + ' counts each named run once');
    const km = f.runs.green.km + f.runs.red.km + f.runs.black.km;
    ok(km > 3 && km < 60, 'facts: ' + r + ' total km');
    ['green', 'red', 'black'].forEach((c) => ok(Number.isInteger(f.runs[c].count) && Math.abs(f.runs[c].km * 10 - Math.round(f.runs[c].km * 10)) < 1e-9, 'facts: ' + r + ' ' + c + ' rounding'));
    ok(f.longestRun.km >= 1 && f.longestRun.km < 8 && names.has(f.longestRun.name), 'facts: ' + r + ' longest run');
  });
  eq(facts['Grand Hirafu'].lifts, 9, 'facts: Hirafu lifts, carpets not counted');
  eq(facts['Grand Hirafu'].gondolas, 2, 'facts: Hirafu gondolas');
  eq(facts['Grand Hirafu'].carpets, 2, 'facts: Hirafu carpets');
  eq(facts['Hanazono'].runs.black.count, 3, 'facts: Hanazono expert runs count as black');

  /* ---- shape and rounding, from the saved real answer ---- */
  const r = await load(fixture, NOW);
  eq(Object.keys(r).join(), 'resort,updated,stale,base,top,snow,freezingLevelM,hours,days,callouts,sun', 'shape: top level');
  eq(r.resort, 'Grand Hirafu', 'shape: resort');
  eq(r.updated, NOW, 'shape: updated');
  eq(r.stale, false, 'shape: not stale');
  const isInt = Number.isInteger;
  ['base', 'top'].forEach((k) => {
    const p = r[k];
    eq(Object.keys(p).join(), 'tempC,feelsC,windKmh,gustKmh,code,text,icon,visibilityM', 'shape: ' + k);
    ok(isInt(p.tempC) && isInt(p.feelsC) && p.tempC > -40 && p.tempC < 20, 'round: ' + k + ' whole degrees');
    ok(isInt(p.windKmh) && p.windKmh % 5 === 0 && isInt(p.gustKmh) && p.gustKmh % 5 === 0, 'round: ' + k + ' wind to 5');
    ok(p.gustKmh >= p.windKmh, 'gust is not below wind at ' + k);
    ok(isInt(p.visibilityM) && p.visibilityM % 50 === 0, 'round: ' + k + ' visibility');
    ok(ICONS.includes(p.icon) && p.text === W.describe(p.code).text, 'shape: ' + k + ' words and icon');
  });
  ok(r.top.tempC < r.base.tempC, 'it is colder at the top');
  eq(Object.keys(r.snow).join(), 'last24Cm,last72Cm,todayCm,tonightCm,tomorrowCm,next3DaysCm,next7DaysCm', 'shape: snow');
  Object.keys(r.snow).forEach((k) => ok(isInt(r.snow[k]) && r.snow[k] >= 0, 'round: snow ' + k));
  ok(r.snow.last72Cm >= r.snow.last24Cm && r.snow.next7DaysCm >= r.snow.next3DaysCm, 'snow sums grow with time');
  ok(isInt(r.freezingLevelM) && r.freezingLevelM % 50 === 0 && r.freezingLevelM >= 0, 'round: freezing level');
  eq(r.hours.length, 24, 'shape: 24 hours');
  eq(r.hours[0].hourLabel, '10:00', 'hours: starts at this hour');
  eq(r.hours[0].t, tokyo(TODAY, '10:00'), 'hours: first time');
  eq(r.hours[23].hourLabel, '09:00', 'hours: ends 23 hours on');
  r.hours.forEach((h, i) => {
    ok(Object.keys(h).join() === 't,hourLabel,tempTopC,tempBaseC,snowCm,gustKmh,code,icon', 'shape: hour ' + i);
    ok(h.t === r.hours[0].t + i * HOUR && /^\d\d:00$/.test(h.hourLabel), 'hours: time ' + i);
    ok(isInt(h.tempTopC) && isInt(h.tempBaseC) && isInt(h.snowCm) && h.gustKmh % 5 === 0 && ICONS.includes(h.icon), 'round: hour ' + i);
  });
  eq(r.days.length, 7, 'shape: 7 days');
  eq(r.days[0].date, TODAY, 'days: starts today');
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  r.days.forEach((d, i) => {
    ok(Object.keys(d).join() === 'date,dayLabel,snowCm,minTopC,maxBaseC,gustKmh,code,text,icon', 'shape: day ' + i);
    eq(d.date, dayPlus(i), 'days: date ' + i);
    const dt = new Date(d.date + 'T00:00:00Z');
    eq(d.dayLabel, WD[dt.getUTCDay()] + ' ' + dt.getUTCDate(), 'days: label ' + i);
    ok(isInt(d.snowCm) && isInt(d.minTopC) && isInt(d.maxBaseC) && d.gustKmh % 5 === 0, 'round: day ' + i);
    ok(ICONS.includes(d.icon) && d.text === W.describe(d.code).text && d.text !== 'Unknown', 'days: words ' + i);
  });
  eq(r.days[0].snowCm, r.snow.todayCm, 'today in days matches snow.todayCm');
  eq(r.days[1].snowCm, r.snow.tomorrowCm, 'tomorrow in days matches snow.tomorrowCm');
  ok(Array.isArray(r.callouts) && r.callouts.length <= 4 && r.callouts.every(plain), 'callouts: short plain lines');
  ok(/^\d\d:\d\d$/.test(r.sun.rise) && /^\d\d:\d\d$/.test(r.sun.set) && r.sun.rise < r.sun.set, 'sun: times');
  eq(r.sun.rise, fixture[0].daily.sunrise_jma_seamless[3].slice(11), 'sun: rise is today\'s');

  /* check the sums by hand against the saved answer */
  const th = fixture[1].hourly;
  const snowAt = (i) => th.snowfall_jma_seamless[i] != null ? th.snowfall_jma_seamless[i] : (th.snowfall_best_match[i] || 0);
  const iNow = th.time.indexOf(TODAY + 'T10:00');
  let s24 = 0, s72 = 0;
  for (let i = iNow - 23; i <= iNow; i++) s24 += snowAt(i);
  for (let i = iNow - 71; i <= iNow; i++) s72 += snowAt(i);
  eq(r.snow.last24Cm, Math.round(s24), 'snow: last 24 hours adds up');
  eq(r.snow.last72Cm, Math.round(s72), 'snow: last 72 hours adds up');
  eq(r.top.tempC, Math.round(th.temperature_2m_jma_seamless[iNow]) || 0, 'top temperature is the JMA one for this hour');
  eq(r.base.tempC, Math.round(fixture[0].hourly.temperature_2m_jma_seamless[iNow]) || 0, 'base temperature is the JMA one for this hour');

  /* ---- rounding and model fill-in, with made-up numbers ---- */
  let raw = calm();
  setAll(raw, 1, 'temperature_2m', -0.4);
  setAll(raw, 1, 'wind_speed_900hPa', 23);
  setAll(raw, 1, 'wind_gusts_10m', 37.4);
  setAll(raw, 0, 'wind_speed_10m', 12.6);
  setAll(raw, 0, 'visibility', 1234);
  setAll(raw, 1, 'visibility', 320);
  setAll(raw, 1, 'freezing_level_height', 1234);
  setRange(raw, 1, 'snowfall', tokyo(TODAY, '11:00'), tokyo(TODAY, '11:00'), 0.6);
  setRange(raw, 1, 'snowfall', tokyo(TODAY, '12:00'), tokyo(TODAY, '12:00'), 0.4);
  let x = await load(raw, NOW);
  eq(x.top.tempC, 0, 'round: -0.4 becomes 0, not -0');
  ok(!Object.is(x.top.tempC, -0), 'round: no minus zero');
  eq(x.top.windKmh, 25, 'round: top wind uses the wind at summit height');
  eq(x.top.gustKmh, 35, 'round: gust 37.4 to 35');
  eq(x.base.windKmh, 15, 'round: wind 12.6 to 15');
  eq(x.base.visibilityM, 1200, 'round: visibility 1234 to 1200');
  eq(x.top.visibilityM, 300, 'round: visibility 320 to 300');
  eq(x.freezingLevelM, 1250, 'round: freezing level to 50 m');
  eq(x.hours[1].snowCm, 1, 'round: 0.6 cm in an hour shows as 1');
  eq(x.hours[2].snowCm, 0, 'round: 0.4 cm in an hour shows as 0');
  eq(x.snow.todayCm, 1, 'round: sums are added first, then rounded');
  /* JMA has no gusts or visibility: those come from the second model */
  ok(fixture[1].hourly.wind_gusts_10m_jma_seamless.every((v) => v === null), 'fixture: JMA really has no gusts (if this fails, the model changed)');
  raw = calm();
  raw[1].hourly.wind_gusts_10m_jma_seamless.fill(null);
  raw[1].hourly.wind_gusts_10m_best_match.fill(42);
  raw[1].hourly.temperature_2m_jma_seamless.fill(null);
  raw[1].hourly.temperature_2m_best_match.fill(-9);
  x = await load(raw, NOW);
  eq(x.top.gustKmh, 40, 'fill-in: gusts from the second model');
  eq(x.top.tempC, -9, 'fill-in: a gap in JMA is filled by the second model');
  /* a gust is never below the steady wind */
  raw = calm(); setAll(raw, 1, 'wind_speed_900hPa', 62); setAll(raw, 1, 'wind_gusts_10m', 20);
  x = await load(raw, NOW);
  eq(x.top.gustKmh, 60, 'gust is lifted to the summit wind when the model gust is lower');
  eq(x.top.icon, 'wind', 'icon: wind when it is cloudy but blowing hard');

  /* ---- callouts ---- */
  x = await load(calm(), NOW);
  eq(JSON.stringify(x.callouts), '[]', 'callouts: grey and calm, nothing to say');
  raw = calm(); [0, 1].forEach((p) => setAll(raw, p, 'weather_code', 1));
  x = await load(raw, NOW);
  eq(JSON.stringify(x.callouts), '["Clear and calm today. A good day to ski."]', 'callouts: a clear calm day');
  eq((await load(raw, tokyo(TODAY, '19:00'))).callouts[0], 'Clear and calm tomorrow. A good day to ski.', 'callouts: in the evening they are about tomorrow');

  /* big overnight snow: 2.1 cm an hour from 18:00 last night to 06:00 */
  const lastNight = tokyo(TODAY, '00:00') - 5 * HOUR, sixAm = tokyo(TODAY, '06:00');
  raw = calm(); setRange(raw, 1, 'snowfall', lastNight, sixAm, 2.1);
  x = await load(raw, NOW);
  eq(x.callouts[0], 'Lots of fresh snow overnight: about 25 cm.', 'callouts: big overnight snow');
  eq(x.snow.last24Cm, 25, 'snow: last 24 hours counts the night');
  eq(x.snow.tonightCm, 0, 'snow: tonight is the coming night, and it is dry');
  raw = calm(); setRange(raw, 1, 'snowfall', lastNight, sixAm, 1);
  eq((await load(raw, NOW)).callouts[0], 'Fresh snow overnight: about 12 cm.', 'callouts: fresh overnight snow');
  raw = calm(); setRange(raw, 1, 'snowfall', lastNight, sixAm, 0.2);
  eq((await load(raw, NOW)).callouts.length, 0, 'callouts: a dusting overnight is not news');
  /* at 04:00 the night so far counts, and "tonight" is the night we are in */
  raw = calm(); setRange(raw, 1, 'snowfall', lastNight, sixAm, 1);
  x = await load(raw, tokyo(TODAY, '04:10'));
  eq(x.callouts[0], 'Fresh snow overnight: about 10 cm.', 'callouts: snow so far at 04:00');
  eq(x.snow.tonightCm, 12, 'snow: before 06:00 tonight means this night');
  /* snow still to come, seen in the afternoon */
  raw = calm(); setRange(raw, 1, 'snowfall', tokyo(TODAY, '19:00'), tokyo(dayPlus(1), '06:00'), 0.7);
  x = await load(raw, tokyo(TODAY, '14:00'));
  eq(x.callouts[0], 'Snow tonight: about 8 cm by morning.', 'callouts: snow tonight');
  eq(x.snow.tonightCm, 8, 'snow: tonight');
  eq(x.snow.todayCm, 4, 'snow: today is up to midnight (5 hours at 0.7)');
  eq(x.snow.tomorrowCm, 4, 'snow: tomorrow starts after midnight (6 hours at 0.7)');
  eq(x.snow.next3DaysCm, 8, 'snow: next 3 days');
  raw = calm(); setRange(raw, 1, 'snowfall', tokyo(TODAY, '19:00'), tokyo(dayPlus(1), '06:00'), 2);
  eq((await load(raw, tokyo(TODAY, '14:00'))).callouts[0], 'Heavy snow tonight: about 24 cm by morning.', 'callouts: heavy snow tonight');
  raw = calm(); setRange(raw, 1, 'snowfall', tokyo(TODAY, '11:00'), tokyo(TODAY, '16:00'), 1.5);
  eq((await load(raw, NOW)).callouts[0], 'More snow today: about 9 cm by evening.', 'callouts: snow through the day');

  /* strong gusts */
  raw = calm(); setRange(raw, 1, 'wind_gusts_10m', tokyo(TODAY, '13:00'), tokyo(TODAY, '23:00'), 62);
  x = await load(raw, NOW);
  eq(x.callouts[0], 'Strong gusts at the top from 13:00. Upper lifts may stop.', 'callouts: strong gusts later');
  eq(x.hours[3].gustKmh, 60, 'hours: gust shows at 13:00');
  eq(x.hours[3].icon, 'wind', 'hours: wind icon at 13:00');
  eq(x.hours[2].icon, 'cloud', 'hours: cloud icon at 12:00');
  eq(x.days[0].gustKmh, 60, 'days: the day\'s top gust');
  eq(x.days[0].icon, 'wind', 'days: wind icon');
  raw = calm(); setRange(raw, 1, 'wind_gusts_10m', tokyo(TODAY, '13:00'), tokyo(TODAY, '23:00'), 49);
  eq((await load(raw, NOW)).callouts.length, 0, 'callouts: 49 km/h is under the line');
  raw = calm(); setRange(raw, 1, 'wind_gusts_10m', tokyo(TODAY, '08:00'), tokyo(TODAY, '23:00'), 55);
  eq((await load(raw, NOW)).callouts[0], 'Strong gusts at the top now. Upper lifts may stop.', 'callouts: strong gusts already');
  eq((await load(raw, tokyo(TODAY, '06:30'))).callouts[0], 'Strong gusts at the top today. Upper lifts may stop.', 'callouts: strong gusts all day, seen early');
  raw = calm(); setRange(raw, 1, 'wind_speed_900hPa', tokyo(TODAY, '12:00'), tokyo(TODAY, '15:00'), 84);
  eq((await load(raw, NOW)).callouts[0], 'Very strong wind at the top from 12:00. Many lifts may stop.', 'callouts: very strong wind from the summit wind');
  raw = calm(); setRange(raw, 1, 'wind_gusts_10m', tokyo(dayPlus(1), '11:00'), tokyo(dayPlus(1), '14:00'), 58);
  eq((await load(raw, tokyo(TODAY, '20:00'))).callouts[0], 'Strong gusts at the top tomorrow from 11:00. Upper lifts may stop.', 'callouts: gusts tomorrow');
  raw = calm(); setRange(raw, 1, 'wind_gusts_10m', tokyo(TODAY, '19:00'), tokyo(TODAY, '23:00'), 90);
  eq((await load(raw, NOW)).callouts.length, 0, 'callouts: wind after the lifts close is not news');

  /* extreme cold */
  raw = calm(); setAll(raw, 1, 'apparent_temperature', -19.2);
  x = await load(raw, NOW);
  eq(x.callouts[0], 'Very cold at the top: feels like -19.', 'callouts: very cold');
  eq(x.top.feelsC, -19, 'top: feels like');
  eq(x.base.feelsC, -5, 'base: feels like');
  raw = calm(); setAll(raw, 1, 'apparent_temperature', -14.4);
  eq((await load(raw, NOW)).callouts.length, 0, 'callouts: -14 is just a normal cold day');
  raw = calm(); setAll(raw, 1, 'apparent_temperature', -27.3);
  eq((await load(raw, NOW)).callouts[0], 'Dangerously cold at the top: feels like -27. Cover all skin.', 'callouts: dangerous cold');
  eq((await load(raw, tokyo(TODAY, '18:00'))).callouts[0], 'Dangerously cold at the top tomorrow: feels like -27. Cover all skin.', 'callouts: dangerous cold tomorrow');

  /* fog */
  raw = calm(); setRange(raw, 1, 'visibility', tokyo(TODAY, '13:00'), tokyo(TODAY, '16:00'), 300);
  x = await load(raw, NOW);
  eq(x.callouts[0], 'Poor visibility this afternoon.', 'callouts: thick air in the afternoon');
  eq(x.hours[3].icon, 'fog', 'hours: under 1 km with a dry code shows as fog');
  eq(x.hours[2].icon, 'cloud', 'hours: the hour before is still cloud');
  /* fog only in the night does not hide a clear day */
  raw = calm(); [0, 1].forEach((p) => { setAll(raw, p, 'weather_code', 0); setRange(raw, p, 'visibility', tokyo(TODAY, '00:00'), tokyo(TODAY, '05:00'), 200); });
  x = await load(raw, tokyo(TODAY, '02:10'));
  eq(x.top.text, 'Fog', 'now: fog in the night, words match the number');
  eq(x.top.visibilityM, 200, 'now: fog in the night, the number');
  eq(x.days[0].icon, 'sun', 'days: night fog, sunny day');
  eq(x.callouts[0], 'Clear and calm today. A good day to ski.', 'callouts: night fog is gone by the time lifts open');
  /* one foggy hour at opening time does not make a foggy day */
  raw = calm(); [0, 1].forEach((p) => { setAll(raw, p, 'weather_code', 1); setRange(raw, p, 'visibility', tokyo(TODAY, '03:00'), tokyo(TODAY, '08:00'), 300); });
  x = await load(raw, tokyo(TODAY, '06:10'));
  eq(x.days[0].text, 'Mostly clear', 'days: an hour of fog, then clear, is a clear day');
  eq(x.callouts[0], 'Clear and calm today. A good day to ski.', 'callouts: one foggy hour is not worth a line');
  raw = calm(); setRange(raw, 1, 'weather_code', tokyo(TODAY, '15:00'), tokyo(TODAY, '15:00'), 71);
  eq((await load(raw, NOW)).days[0].text, 'Light snow', 'days: any snow in lift hours names the day');
  raw = calm(); setRange(raw, 1, 'wind_gusts_10m', tokyo(TODAY, '21:00'), tokyo(TODAY, '23:00'), 90);
  eq((await load(raw, NOW)).days[0].gustKmh, 15, 'days: a gust late at night is not the day\'s gust');
  raw = calm(); setRange(raw, 1, 'weather_code', tokyo(TODAY, '08:00'), tokyo(TODAY, '11:00'), 45);
  x = await load(raw, tokyo(TODAY, '07:30'));
  eq(x.callouts[0], 'Poor visibility this morning.', 'callouts: fog in the morning');
  eq(x.days[0].text, 'Cloudy', 'days: a few foggy hours do not name the day');
  raw = calm(); setRange(raw, 1, 'weather_code', tokyo(TODAY, '08:00'), tokyo(TODAY, '16:00'), 45);
  x = await load(raw, tokyo(TODAY, '07:30'));
  eq(x.callouts[0], 'Poor visibility today.', 'callouts: fog most of the day');
  eq(x.days[0].text, 'Fog', 'days: fog most of the day names the day');
  eq(x.days[0].icon, 'fog', 'days: fog icon');
  raw = calm(); setAll(raw, 0, 'weather_code', 48);
  eq((await load(raw, NOW)).callouts[0], 'Poor visibility today.', 'callouts: fog all day');
  eq((await load(raw, tokyo(TODAY, '21:00'))).callouts[0], 'Poor visibility tomorrow.', 'callouts: fog tomorrow');
  raw = calm(); setAll(raw, 1, 'visibility', 1500);
  eq((await load(raw, NOW)).callouts.length, 0, 'callouts: 1.5 km is fine');

  /* rain at the bottom */
  raw = calm(); setRange(raw, 0, 'weather_code', tokyo(TODAY, '12:00'), tokyo(TODAY, '15:00'), 63);
  eq((await load(raw, NOW)).callouts[0], 'Rain at the bottom this afternoon. The snow will be wet.', 'callouts: rain at the bottom');

  /* everything at once: most important first, never more than 4 */
  raw = calm();
  setRange(raw, 1, 'snowfall', lastNight, sixAm, 1);
  setRange(raw, 1, 'snowfall', tokyo(TODAY, '11:00'), tokyo(TODAY, '16:00'), 1.5);
  setRange(raw, 1, 'wind_gusts_10m', tokyo(TODAY, '13:00'), tokyo(TODAY, '17:00'), 60);
  setAll(raw, 1, 'apparent_temperature', -19);
  setRange(raw, 1, 'visibility', tokyo(TODAY, '12:00'), tokyo(TODAY, '17:00'), 200);
  setRange(raw, 0, 'weather_code', tokyo(TODAY, '12:00'), tokyo(TODAY, '15:00'), 61);
  x = await load(raw, NOW);
  eq(JSON.stringify(x.callouts), JSON.stringify([
    'Fresh snow overnight: about 12 cm.',
    'Strong gusts at the top from 13:00. Upper lifts may stop.',
    'Very cold at the top: feels like -19.',
    'Poor visibility this afternoon.'
  ]), 'callouts: all together, in order, four at most');
  ok(x.callouts.every(plain), 'callouts: plain lines');
  setRange(raw, 1, 'wind_gusts_10m', tokyo(TODAY, '13:00'), tokyo(TODAY, '17:00'), 85);
  setAll(raw, 1, 'apparent_temperature', -30);
  x = await load(raw, NOW);
  eq(x.callouts[0], 'Very strong wind at the top from 13:00. Many lifts may stop.', 'callouts: danger goes first (wind)');
  eq(x.callouts[1], 'Dangerously cold at the top: feels like -30. Cover all skin.', 'callouts: danger goes first (cold)');
  eq(x.callouts.length, 4, 'callouts: still four');

  /* ---- cache, with a fake store and clock ---- */
  let clock = NOW;
  const store = fakeStore(), net = fakeFetch(fixture);
  const go = () => W.load({ data, resort: 'Grand Hirafu', fetch: net, store, now: () => clock });
  const first = await go();
  eq(net.calls, 1, 'cache: first load asks the network');
  eq(store.map.size, 1, 'cache: saved one thing');
  ok([...store.map.values()][0].length < 40000, 'cache: what is saved is small (' + [...store.map.values()][0].length + ' characters)');
  clock = NOW + 10 * 60000;
  const second = await go();
  eq(net.calls, 1, 'cache: 10 minutes later it does not ask again');
  eq(second.updated, NOW, 'cache: updated stays the fetch time');
  eq(second.stale, false, 'cache: a fresh copy is not stale');
  eq(JSON.stringify(second.days), JSON.stringify(first.days), 'cache: same answer from the copy');
  clock = NOW + 29 * 60000; await go();
  eq(net.calls, 1, 'cache: still fresh at 29 minutes');
  clock = NOW + 31 * 60000;
  const third = await go();
  eq(net.calls, 2, 'cache: after 30 minutes it asks again');
  eq(third.updated, NOW + 31 * 60000, 'cache: updated moves on');
  net.fail = true; clock = NOW + 3 * HOUR;
  const old = await go();
  eq(net.calls, 3, 'cache: it tried the network');
  eq(old.stale, true, 'cache: network down, old copy is marked stale');
  eq(old.updated, NOW + 31 * 60000, 'cache: stale copy keeps its real time');
  eq(old.hours[0].hourLabel, '13:00', 'cache: a stale copy still starts at the hour it is now');
  clock = NOW + 31 * 60000 + 49 * HOUR;
  let msg = null;
  try { await go(); } catch (e) { msg = e instanceof Error ? e.message : 'not an Error'; }
  eq(msg, 'Could not get the weather. Check your signal and try again.', 'cache: a copy over 2 days old is not shown');
  /* no cache and no network */
  msg = null; const dead = fakeFetch(fixture); dead.fail = true;
  try { await W.load({ data, resort: 'Annupuri', fetch: dead, store: fakeStore(), now: NOW }); } catch (e) { msg = e instanceof Error ? e.message : 'not an Error'; }
  eq(msg, 'Could not get the weather. Check your signal and try again.', 'no network, empty cache: a plain error');
  msg = null;
  try { await W.load({ data, resort: 'Annupuri', fetch: dead, now: NOW }); } catch (e) { msg = e.message; }
  eq(msg, 'Could not get the weather. Check your signal and try again.', 'no network, no store: a plain error');
  /* bad answers count as a failed network */
  for (const bad of [{ error: true, reason: 'x' }, [], 'nope', null]) {
    msg = null;
    try { await load(bad, NOW); } catch (e) { msg = e.message; }
    eq(msg, 'Could not get the weather. Check your signal and try again.', 'a broken answer gives the plain error');
  }
  msg = null;
  try { await W.load({ data, resort: 'Grand Hirafu', fetch: async () => ({ ok: false, status: 429 }), now: NOW }); } catch (e) { msg = e.message; }
  eq(msg, 'Could not get the weather. Check your signal and try again.', 'a refused request gives the plain error');
  msg = null;
  try { await W.load({ data, resort: 'Moiwa', fetch: net, now: NOW }); } catch (e) { msg = e.message; }
  eq(msg, 'There is no weather for that resort.', 'a resort we do not cover');
  /* each resort has its own copy; a store that breaks does not break the load */
  const net2 = fakeFetch(fixture), store2 = fakeStore();
  await W.load({ data, resort: 'Hanazono', fetch: net2, store: store2, now: NOW });
  await W.load({ data, resort: 'Annupuri', fetch: net2, store: store2, now: NOW });
  eq(net2.calls, 2, 'cache: one copy per resort');
  ok(net2.url.includes('elevation=404,1151'), 'request: Annupuri heights in the address');
  const broken = { get() { throw new Error('full'); }, set() { throw new Error('full'); } };
  ok((await W.load({ data, resort: 'Hanazono', fetch: net2, store: broken, now: NOW })).resort === 'Hanazono', 'cache: a broken store is ignored');
  const asyncStore = { m: {}, get(k) { return Promise.resolve(this.m[k]); }, set(k, v) { this.m[k] = v; return Promise.resolve(); } };
  await W.load({ data, resort: 'Hanazono', fetch: net2, store: asyncStore, now: NOW });
  const before = net2.calls;
  await W.load({ data, resort: 'Hanazono', fetch: net2, store: asyncStore, now: new Date(NOW + 60000) });
  eq(net2.calls, before, 'cache: works with a store that answers later and keeps objects');

  /* ---- one live call ---- */
  if (process.argv.includes('--offline')) {
    console.log('\nLive call skipped (--offline).');
  } else {
    try {
      const live = await W.load({ data, resort: 'Grand Hirafu' });
      const c = (p) => p.tempC + ' C (feels ' + p.feelsC + '), wind ' + p.windKmh + ' gusting ' + p.gustKmh + ' km/h, ' + p.text + ', sees ' + p.visibilityM + ' m';
      console.log('\nLive, Grand Hirafu, ' + new Date(live.updated).toISOString());
      console.log('  base: ' + c(live.base));
      console.log('  top:  ' + c(live.top));
      console.log('  snow: ' + JSON.stringify(live.snow));
      console.log('  freezing level ' + live.freezingLevelM + ' m, sun ' + live.sun.rise + ' to ' + live.sun.set);
      console.log('  days: ' + live.days.map((d) => d.dayLabel + ' ' + d.snowCm + 'cm ' + d.minTopC + '/' + d.maxBaseC + ' ' + d.icon).join(' | '));
      console.log('  next hours: ' + live.hours.slice(0, 6).map((h) => h.hourLabel + ' ' + h.tempTopC + ' ' + h.icon).join(', '));
      console.log('  callouts: ' + JSON.stringify(live.callouts));
      ok(live.stale === false && live.hours.length === 24 && live.days.length === 7, 'live: shape');
      ok(live.top.tempC > -40 && live.top.tempC < 25 && live.top.tempC <= live.base.tempC + 3, 'live: temperatures make sense');
      ok(Math.abs(live.updated - Date.now()) < 60000, 'live: updated is now');
      ok(live.callouts.every(plain), 'live: plain callouts');
    } catch (e) {
      ok(false, 'live call: ' + e.message + '  (run with --offline to skip)');
    }
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.log('FAIL  crashed: ' + (e && e.stack || e)); process.exit(1); });
