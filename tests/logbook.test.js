/* Tests for the logbook's pure logic and its storage (Node has no IndexedDB, so the memory fallback is what runs here).
   Run: node tests/logbook.test.js   Exit code 0 when every check passes. */
'use strict';
const path = require('path');
const LB = require(path.join(__dirname, '..', 'docs', 'js', 'logbook.js'));
const Rec = require(path.join(__dirname, '..', 'docs', 'js', 'record-core.js'));
const R = require(path.join(__dirname, '..', 'docs', 'route.js'));
const data = require(path.join(__dirname, '..', 'docs', 'data.json'));
const U = LB.util;

let pass = 0, fail = 0;
function ok(cond, what) { if (cond) pass++; else { fail++; console.log('FAIL ' + what); } }
function eq(a, b, what) { ok(a === b, what + ' (got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b) + ')'); }

/* ---------- a realistic day from the shared track maker, run through the real recorder ---------- */
let makeDay = null;
try { makeDay = require(path.join(__dirname, '..', 'tools', 'make_track.js')).makeDay; } catch (e) { makeDay = null; }
const net = R.prepare(data);
function recordDay(script, seed, start) {
  const fake = makeDay(script, { seed, start });
  const rec = Rec.create({ lifts: data.lifts, runs: data.runs, locate: (a, b) => R.locate(net, a, b) });
  rec.start(fake.samples[0].t);
  fake.samples.forEach((s) => rec.add(s));
  rec.stop(fake.end);
  return { id: 'd' + fake.samples[0].t, startedAt: fake.samples[0].t, endedAt: fake.end, sport: 'ski', resort: 'Grand Hirafu',
    totals: rec.totals(), segments: rec.segments(), rec: rec.toJSON(), truth: fake.truth };
}
const LAP = [{ ride: 'Ace Family Quad #1' }, { ski: { toLift: 'Ace Family Quad #1' } }];
const SCRIPT = [].concat(LAP, [{ wait: 90 }], LAP, [{ rest: 2400 }, { wait: 120 }], LAP);
let day;
if (makeDay) day = recordDay(SCRIPT, 5, new Date(2026, 11, 15, 9, 30).getTime());
else {
  console.log('note: tools/make_track.js not found, using the logbook\'s own sample day');
  const d = U.demoScripts()[1];
  day = U.demoDay(Rec, data, d.script, new Date(2026, 11, 15, 9, 30).getTime(), { seed: 2, pace: 5 });
  day.truth = { runs: day.totals.runs };
}
const track = Rec.track(day.rec);

/* ---------- words and numbers ---------- */
eq(U.group(1240.4), '1,240', 'thousands');
eq(U.group(1234567), '1,234,567', 'millions');
eq(U.group(-1500), '-1,500', 'negative');
eq(U.group(NaN), '0', 'not a number');
eq(U.metres(1356.6), '1,357 m', 'metres');
eq(U.km(12436), '12.4 km', 'km');
eq(U.km(123456), '123 km', 'km over 100');
eq(U.length(912), '910 m', 'short length');
eq(U.length(2840), '2.8 km', 'long length');
eq(U.speed(10), '36 km/h', 'speed');
eq(U.kmh(undefined), 0, 'speed with nothing');
eq(U.dur(48 * 60000), '48 min', 'minutes');
eq(U.dur(312 * 60000), '5 h 12 min', 'hours');
eq(U.dur(65 * 60000), '1 h 05 min', 'hours with a padded minute');
eq(JSON.stringify(U.durParts(312 * 60000)), '[["5","h"],["12","min"]]', 'parts');
const tue = new Date(2026, 11, 15, 14, 5).getTime();
eq(U.clock(tue), '14:05', 'clock');
eq(U.clock(new Date(2026, 11, 15, 9, 7).getTime()), '9:07', 'morning clock');
eq(U.dateLabel(tue), 'Tue 15 Dec', 'date');
eq(U.dateLong(tue), 'Tue 15 Dec 2026', 'long date');
eq(U.dateKey(tue), '2026-12-15', 'date key');
eq(U.fileName({ startedAt: tue }, '.gpx'), 'ski-day-2026-12-15.gpx', 'file name');
eq(U.levelName(0), 'Green', 'green'); eq(U.levelName(1), 'Red', 'red'); eq(U.levelName(null), '', 'no level');
eq(U.levelCls(2), 'is-black', 'black class');
eq(U.esc('<b>"Jo\'s"</b> & co'), '&lt;b&gt;&quot;Jo&#39;s&quot;&lt;/b&gt; &amp; co', 'escaping');
ok(!/—/.test(JSON.stringify(U.blocks(day.segments))), 'no em dashes in timeline words');

/* ---------- seasons: 1 October to 30 September ---------- */
eq(U.seasonYear(new Date(2026, 9, 1, 0, 1).getTime()), 2026, '1 October starts the season');
eq(U.seasonYear(new Date(2026, 8, 30, 23, 59).getTime()), 2025, '30 September ends the last one');
eq(U.seasonYear(new Date(2027, 1, 10).getTime()), 2026, 'February belongs to the season before');
eq(U.seasonLabel(2026), '2026/27', 'season label');
eq(U.seasonLabel(2099), '2099/00', 'season label across a century');
const rg = U.seasonRange(2026);
ok(rg[0] === new Date(2026, 9, 1).getTime() && rg[1] === new Date(2027, 9, 1).getTime(), 'season range');

/* ---------- days ---------- */
const n1 = U.normalizeDay({ startedAt: 1000, totals: { runs: 1 } });
eq(n1.id, 'd1000', 'id from start');
eq(n1.endedAt, null, 'no end means in progress');
eq(n1.sport, 'ski', 'sport defaults to ski');
ok(Array.isArray(n1.segments), 'segments default to a list');
ok(!('name' in n1), 'no name added');
const n2 = U.normalizeDay({ rec: day.rec });
eq(n2.startedAt, day.rec.start, 'start taken from the recording');
eq(n2.totals.runs, day.totals.runs, 'totals taken from the recording');
eq(n2.segments.length, day.segments.length, 'segments taken from the recording');
const n3 = U.normalizeDay({ startedAt: 5, rec: JSON.stringify(day.rec) });
eq(typeof n3.rec, 'object', 'a recording given as text is read');
let threw = false;
try { U.normalizeDay({ totals: {} }); } catch (e) { threw = /start time/.test(e.message); }
ok(threw, 'a day with no start is refused in plain words');
threw = false;
try { U.normalizeDay(null); } catch (e) { threw = true; }
ok(threw, 'nothing is refused');
const merged = U.mergeDay({ name: 'Sam first day', note: 'Snowing' }, { id: 'x', startedAt: 1 });
ok(merged.name === 'Sam first day' && merged.note === 'Snowing', 'name and note survive a fresh save');
const cleared = U.mergeDay({ name: 'Old' }, { id: 'x', startedAt: 1, name: '' });
eq(cleared.name, '', 'an emptied name stays empty');
const row = U.lightRow(Object.assign({ name: 'A' }, day));
ok(!('rec' in row) && !('segments' in row), 'light rows carry no track');
eq(U.openLabel({ startedAt: tue, endedAt: null }, tue + 3600000), 'In progress', 'in progress');
eq(U.openLabel({ startedAt: tue, endedAt: null }, tue + 30 * 3600000), 'Not finished', 'left open a day ago');
eq(U.openLabel({ startedAt: tue, endedAt: tue + 1 }, tue + 1), '', 'finished');
eq(U.dayTitle({ startedAt: tue }), 'Tue 15 Dec', 'title is the date');
eq(U.dayTitle({ startedAt: tue, name: 'Powder' }), 'Powder', 'title is the name when given');

/* ---------- season sums ---------- */
function r(y, m, d, t) { return { id: 'd' + y + m + d + (t.h || 9), startedAt: new Date(y, m, d, t.h || 9).getTime(), endedAt: 1, totals: t }; }
const rows = [
  r(2026, 11, 14, { runs: 8, lifts: 8, vertical: 1700, distance: 11000, topSpeed: 9.5, duration: 3 * 3600000 }),
  r(2026, 11, 14, { h: 14, runs: 2, lifts: 2, vertical: 240, distance: 1800, topSpeed: 7, duration: 3600000 }),
  r(2026, 11, 12, { runs: 5, lifts: 5, vertical: 590, distance: 4400, topSpeed: 6.4, duration: 2 * 3600000 }),
  r(2026, 1, 14, { runs: 4, lifts: 4, vertical: 472, distance: 3568, topSpeed: 11, duration: 5000000 })
];
const S = U.seasonSums(rows, tue);
eq(S.label, '2026/27', 'this season');
eq(S.season.days, 2, 'two calendar days this season (two sessions on one day count once)');
eq(S.season.sessions, 3, 'three recordings this season');
eq(S.season.runs, 15, 'season runs');
eq(S.season.vertical, 2530, 'season vertical');
eq(S.season.topSpeed, 9.5, 'season top speed');
eq(S.season.duration, 6 * 3600000, 'season time on snow');
eq(S.all.days, 3, 'all-time days');
eq(S.all.topSpeed, 11, 'all-time top speed');
eq(U.seasonSums([], tue).season.days, 0, 'empty season');
const groups = U.bySeason(rows);
eq(groups.length, 2, 'two seasons');
eq(groups[0].label, '2026/27', 'newest season first');
ok(groups[0].rows[0].startedAt > groups[0].rows[1].startedAt, 'newest day first inside a season');
eq(U.sortRows(rows)[3].totals.runs, 4, 'oldest last');

/* ---------- the day's timeline, from the real recorder ---------- */
ok(day.totals.runs >= 3, 'the recorder found the runs (' + day.totals.runs + ')');
const bl = U.blocks(day.segments, 'ski');
const blRuns = bl.filter((b) => b.type === 'run'), blLifts = bl.filter((b) => b.type === 'lift');
eq(blRuns.length, day.segments.filter((s) => s.type === 'run').length, 'every run is in the timeline');
eq(blLifts.length, day.segments.filter((s) => s.type === 'lift').length, 'every lift is in the timeline');
eq(blRuns[0].runNo, 1, 'runs are numbered from 1');
eq(blRuns[blRuns.length - 1].runNo, blRuns.length, 'run numbers count up');
ok(blRuns.every((b) => /m\sdown · .*\slong · top\s\d+\skm\/h/.test(b.sub)), 'run lines say drop, length, top speed');
ok(blRuns.every((b) => /top\u00a0\d+\u00a0km\/h/.test(b.sub)), 'a number and its unit never split across lines');
ok(blRuns.every((b) => b.cls), 'every run has a colour class');
ok(blLifts.every((b) => /^Lift up/.test(b.sub) && b.title === 'Ace Family Quad #1'), 'lift lines name the lift');
ok(bl.some((b) => b.type === 'idle' && b.title === 'Long break'), 'the 40 minute rest is a long break');
ok(bl.every((b) => b.type !== 'idle' || b.dur >= 5 * 60000), 'short stops are left out');
for (let i = 1; i < bl.length; i++) ok(bl[i].start >= bl[i - 1].start, 'timeline in time order ' + i);
const fake = [
  { type: 'idle', start: 0, end: 120000 }, { type: 'idle', start: 120000, end: 400000 },
  { type: 'run', start: 400000, end: 500000, name: '', names: [], diff: null, distance: 300, vertical: 40, topSpeed: 8, avgSlopeDeg: 0 },
  { type: 'lift', start: 500000, end: 800000, name: 'King Gondola', dir: 'down', vertical: -300 }
];
const fb = U.blocks(fake);
eq(fb[0].type, 'idle', 'two short stops in a row add up to one break');
eq(fb[0].dur, 400000, 'merged break length');
eq(fb[1].title, 'Off the marked runs', 'a run with no name');
eq(fb[1].cls, 'lb-step-none', 'a run with no level');
ok(!/slope/.test(fb[1].sub), 'no slope when unknown');
ok(/^Rode down/.test(fb[2].sub) && /300 m down/.test(fb[2].sub), 'riding a gondola down');
ok(/off the runs and lifts/.test(fb[0].sub), 'a break says what it was');

/* ---------- best runs, time split ---------- */
const best = U.bests(day.segments);
eq(best.length, 3, 'three bests');
eq(best.map((b) => b.what).join(','), 'Fastest,Tallest,Longest', 'best names');
const runSegs = day.segments.filter((s) => s.type === 'run');
eq(day.segments[best[0].i].topSpeed, Math.max.apply(null, runSegs.map((s) => s.topSpeed)), 'fastest is the fastest');
eq(day.segments[best[2].i].distance, Math.max.apply(null, runSegs.map((s) => s.distance)), 'longest is the longest');
const zeroFirst = [{ type: 'run', topSpeed: 9, vertical: 50, distance: 900 }, { type: 'run', topSpeed: 5, vertical: 10, distance: 100 }];
eq(U.bests(zeroFirst)[0].i, 0, 'the first segment can be the best');
eq(U.bests([{ type: 'lift' }]), null, 'no runs, no bests');
const sp = U.timeSplit(day.totals, 'ski');
eq(sp.length, 3, 'three parts');
eq(sp[0].label, 'Skiing', 'skiing'); eq(U.timeSplit({}, 'board')[0].label, 'Riding', 'riding on a board');
ok(Math.abs(sp.reduce((a, p) => a + p.share, 0) - 1) < 1e-9, 'parts add up to the whole');
eq(sp[0].ms + sp[1].ms + sp[2].ms, day.totals.runTime + day.totals.liftTime + day.totals.idleTime, 'split matches the recorder');
eq(U.timeSplit({}).every((p) => p.share === 0), true, 'nothing recorded, no shares');

/* ---------- the track ---------- */
ok(track.length > 100, 'a track came back from the recording');
const geo = U.trackGeo(track, day.segments);
ok(geo.features.length >= day.totals.runs + day.totals.lifts, 'a line for each run and lift');
ok(geo.features.filter((f) => f.properties.kind === 'run').every((f) => /^#/.test(f.properties.color)), 'run lines carry a colour');
const c0 = geo.features[0].geometry.coordinates[0];
ok(c0[0] > 140 && c0[0] < 141 && c0[1] > 42 && c0[1] < 43, 'map lines are [lon, lat]');
const gap = U.trackGeo([[42.86, 140.7, 0, 300, 1], [42.861, 140.7, 1000, 300, 1], [42.87, 140.68, 900000, 300, 1], [42.871, 140.68, 901000, 300, 1]], []);
eq(gap.features.length, 2, 'a long silence breaks the line');
eq(U.trackGeo([], []).features.length, 0, 'no track, no lines');
const cs = U.coordsOf(track);
ok(cs.length > 2 && cs.length < 400, 'coordinates for fitting the map are thinned');
const mid = track[10], next = track[11], tm = (mid[2] + next[2]) / 2;
const p = U.posAt(track, tm);
ok(Math.abs(p.lat - (mid[0] + next[0]) / 2) < 1e-6, 'position is drawn between two points');
eq(U.posAt(track, track[0][2] - 5000).lat, track[0][0], 'before the start: the first point');
eq(U.posAt(track, track[track.length - 1][2] + 5000).lat, track[track.length - 1][0], 'after the end: the last point');
eq(U.posAt([], 0), null, 'no track, no position');
const r0 = day.segments.findIndex((s) => s.type === 'run');
eq(U.segAt(day.segments, day.segments[r0].start + 1000), r0, 'which segment at a time');
eq(U.segAt(day.segments, 0), -1, 'none before the day');
const w = U.whereText(day.segments, day.segments[r0].start + 1000, 'ski');
ok(w.type === 'run' && /\((green|red|black|expert) run\)$/.test(w.text), 'replay names the run and its level');
const lb = bl.find((b) => b.type === 'idle' && b.dur > 20 * 60000);
eq(U.skipTo(bl, lb.start + 1000), lb.end - 2000, 'replay skips a long break');
eq(U.skipTo(bl, lb.end + 5000), lb.end + 5000, 'outside a break the replay runs on');
const tp = U.topSpeedPoint(track);
ok(track.every((q) => q[4] <= track[tp][4]), 'top speed point');

/* ---------- charts ---------- */
const hc = U.chartSvg(track, day.segments, 'alt');
const scv = U.chartSvg(track, day.segments, 'speed');
ok(/^<svg class="k-chart lb-chart"/.test(hc) && /<\/svg>$/.test(hc), 'height chart is an svg');
ok(!/NaN|undefined|Infinity/.test(hc + scv), 'charts have no broken numbers');
ok((hc.match(/<rect /g) || []).length === day.totals.lifts, 'each lift is shaded on the chart');
ok(/k-chart-line is-green/.test(hc), 'green runs drawn in green');
ok(/class="k-chart-dot"/.test(scv) && /km\/h/.test(scv), 'speed chart marks the top speed');
ok(/>\d{1,2}:\d{2}</.test(hc), 'time labels on the chart');
eq(U.chartSvg([], [], 'alt'), '', 'no track, no chart');
eq(U.chartSvg([[42, 140, 0, null, 1], [42, 140, 1000, null, 1]], [], 'alt'), '', 'no heights, no height chart');

/* ---------- share picture numbers ---------- */
const st = U.shareStats(day);
eq(st.length, 5, 'five numbers on the picture');
eq(st[0].u, 'm', 'vertical in metres');
eq(st[3].u, 'km/h', 'speed in km/h');
ok(/h|min/.test(st[4].v), 'time on snow has units');
const box = { x: 100, y: 200, w: 800, h: 600 };
const xy = U.project(track, box);
eq(xy.length, track.length, 'one point per track point');
ok(xy.every((q) => q[0] >= box.x - 0.01 && q[0] <= box.x + box.w + 0.01 && q[1] >= box.y - 0.01 && q[1] <= box.y + box.h + 0.01), 'the track fits the box');
const north = U.project([[42.87, 140.7, 0, 0, 0], [42.86, 140.7, 1, 0, 0]], box);
ok(north[0][1] < north[1][1], 'north is at the top of the picture');

/* ---------- GPX through the recorder ---------- */
const g = Rec.gpx(day.rec);
ok(/<gpx /.test(g) && (g.match(/<trkpt /g) || []).length >= track.length, 'GPX has every kept point');

/* ---------- made-up days for the test hook ---------- */
const demos = U.demoScripts().map((d) => U.demoDay(Rec, data, d.script, new Date(d.start[0], d.start[1], d.start[2], d.start[3], d.start[4]).getTime(),
  { seed: d.seed, pace: d.pace, note: d.note, locate: (a, b) => R.locate(net, a, b) }));
eq(demos.length, 3, 'three sample days');
ok(demos.every((d) => d.demo === true), 'sample days are marked');
ok(demos[0].totals.runs >= 7 && demos[1].totals.runs >= 7, 'sample days have their laps (' + demos.map((d) => d.totals.runs).join(', ') + ')');
ok(demos.every((d) => d.totals.lifts === d.totals.runs), 'one lift per lap');
ok(demos[0].segments.some((s) => s.name === 'King Gondola'), 'the second day rides the King Gondola');
ok(demos[0].segments.some((s) => s.type === 'run' && s.diff === 1), 'the second day has a red run');
eq(U.seasonYear(demos[2].startedAt), 2025, 'one sample day is from last season');
const demoAgain = U.demoDay(Rec, data, U.demoScripts()[1].script, demos[1].startedAt, { seed: 3, pace: 4.6 });
eq(demoAgain.totals.vertical, demos[1].totals.vertical, 'sample days come out the same every time');

/* ---------- storage (memory, as in a phone that will not keep data) ---------- */
(async () => {
  eq(LB.status().where, 'phone', 'starts hoping for the phone');
  // Node has no IndexedDB: like a phone in private browsing. The day is shown for now, and the caller is told.
  const kept = (d) => LB.save(d).then((id) => ({ id }), (err) => ({ err }));
  const first = await kept(day);
  ok(first.err && first.err.kept === 'memory' && first.err.id === day.id, 'a day the phone will not keep is reported, with its id');
  ok(first.err && /private browsing/.test(first.err.message) && !/—/.test(first.err.message), 'in plain words');
  eq(LB.status().where, 'memory', 'status says days are in memory');
  await kept(Object.assign({}, demos[1]));
  await kept(Object.assign({}, demos[2]));
  let list = await LB.list();
  eq(list.length, 3, 'three days listed');
  ok(list[0].startedAt >= list[1].startedAt && list[1].startedAt >= list[2].startedAt, 'newest first');
  ok(list.every((x) => !x.rec && !x.segments), 'no tracks in the list');
  const full = await LB.get(day.id);
  ok(full && full.rec && full.segments.length === day.segments.length, 'get gives the whole day');
  await kept(Object.assign({}, day, { name: 'Sam and Mika' }));
  await kept(Object.assign({}, day, { totals: Object.assign({}, day.totals, { runs: 99 }) }));
  list = await LB.list();
  eq(list.length, 3, 'same id replaces');
  const again = list.find((x) => x.id === day.id);
  eq(again.totals.runs, 99, 'the newer copy wins');
  eq(again.name, 'Sam and Mika', 'a later save without a name keeps the name');
  let bad = false;
  try { await LB.save({}); } catch (e) { bad = !e.kept && /start time/.test(e.message); }
  ok(bad, 'a broken day is refused, and not kept');
  await LB.remove(day.id);
  list = await LB.list();
  eq(list.length, 2, 'remove');
  eq(await LB.get(day.id), null, 'removed day is gone');
  await LB.remove('nothing-here');
  eq(LB.showDay('x'), false, 'no screen in Node');

  console.log((fail ? 'FAILED ' : 'ok ') + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + (e && e.stack)); process.exit(1); });
