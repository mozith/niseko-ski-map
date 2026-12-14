/* Checks the day recorder against fake ski days made from the real map.  Run:  node tests/record-core.test.js [--seeds N] [--verbose] */
const path = require('path');
const fs = require('fs');
const S = require(path.join(__dirname, '..', 'docs', 'js', 'record-core.js'));
const R = require(path.join(__dirname, '..', 'docs', 'route.js'));
const { makeDay, SCENARIOS } = require(path.join(__dirname, '..', 'tools', 'make_track.js'));
const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'data.json'), 'utf8'));
const net = R.prepare(data);
const locate = (lat, lon) => R.locate(net, lat, lon);

const argSeeds = process.argv.indexOf('--seeds');
const SEEDS = argSeeds > 0 ? Number(process.argv[argSeeds + 1]) : 5;
const VERBOSE = process.argv.includes('--verbose');

let failed = 0, passed = 0;
function check(label, ok, detail) {
  if (ok) passed++; else failed++;
  if (!ok || VERBOSE) console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  (' + detail + ')' : ''}`);
  return ok;
}
const pct = (got, want) => want ? (got - want) / want * 100 : (got ? Infinity : 0);
const fmtPct = (x) => (x >= 0 ? '+' : '') + x.toFixed(1) + '%';

function recorder(extra) {
  return S.create(Object.assign({ lifts: data.lifts, runs: data.runs, locate, sport: 'ski' }, extra || {}));
}
function play(day, extra) {
  const rec = recorder(extra);
  rec.start(day.samples[0].t);
  day.samples.forEach((s) => rec.add(s));
  rec.stop(day.end);
  return rec;
}
const kinds = (rec, type) => rec.segments().filter((g) => g.type === type);

/* The targets for clean days: counts exact, vertical within 8 %, run distance within 10 %, top speed within 15 %. */
function compare(label, day, rec, worst) {
  const T = day.truth, X = rec.totals();
  const ev = pct(X.vertical, T.vertical), ed = pct(X.distance, T.distance), es = pct(X.topSpeed, T.topSpeed);
  let ok = true;
  ok = check(`${label}: ${T.runs} runs`, X.runs === T.runs && kinds(rec, 'run').length === T.runs, `got ${X.runs}`) && ok;
  ok = check(`${label}: ${T.lifts} lifts`, X.lifts === T.lifts && kinds(rec, 'lift').length === T.lifts, `got ${X.lifts}`) && ok;
  if (T.runs) {
    ok = check(`${label}: vertical within 8%`, Math.abs(ev) <= 8, `${X.vertical} m, truth ${T.vertical} m, ${fmtPct(ev)}`) && ok;
    ok = check(`${label}: run distance within 10%`, Math.abs(ed) <= 10, `${X.distance} m, truth ${T.distance} m, ${fmtPct(ed)}`) && ok;
    ok = check(`${label}: top speed within 15%`, Math.abs(es) <= 15, `${X.topSpeed} m/s, truth ${T.topSpeed} m/s, ${fmtPct(es)}`) && ok;
    if (worst) {
      worst.v = Math.max(worst.v, Math.abs(ev)); worst.d = Math.max(worst.d, Math.abs(ed)); worst.s = Math.max(worst.s, Math.abs(es));
    }
  }
  if (!ok || VERBOSE) rec.segments().forEach((g) => console.log(`        ${g.type} ${((g.start - day.start) / 1000).toFixed(0)}-${((g.end - day.start) / 1000).toFixed(0)} s ${g.name} ${g.distance} m ${g.vertical} m`));
  return ok;
}

function scenario(name, seeds, extra, genOpts) {
  const worst = { v: 0, d: 0, s: 0 };
  let bad = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const day = makeDay(SCENARIOS[name].script, Object.assign({ seed }, genOpts || {}));
    if (!compare(`${name} seed ${seed}`, day, play(day, extra), worst)) bad++;
  }
  const line = `${name}: ${SCENARIOS[name].about}, ${seeds} seeds` +
    (worst.v || worst.d || worst.s ? `; worst error vertical ${worst.v.toFixed(1)}%, distance ${worst.d.toFixed(1)}%, top speed ${worst.s.toFixed(1)}%` : '');
  console.log(`${bad ? 'FAIL' : 'ok  '} ${line}`);
  return worst;
}

console.log('== Clean days ==');
const W = {};
['lap', 'laps3', 'gondola', 'queue', 'liftStops', 'twoLifts', 'underKing', 'underVillage', 'underHanazono'].forEach((n) => { W[n] = scenario(n, SEEDS); });

console.log('\n== Lifts ridden down ==');
(function () {
  const rides = [['King Gondola', 120], ['Ace Gondola', 600], ['Hanazono Symphony Gondola', 60], ['Village Express', 60], ['Shin Mori-no Gondola', 60], ['King Gondola', 0]];
  rides.forEach(([name, wait]) => {
    let good = 0;
    const bad = [];
    for (let seed = 1; seed <= SEEDS; seed++) {
      const script = [{ ride: name }].concat(wait ? [{ wait }] : []).concat([{ rideDown: name }]);
      const rec = play(makeDay(script, { seed })), X = rec.totals(), lifts = kinds(rec, 'lift');
      const ok = X.lifts === 2 && X.runs === 0 && X.vertical === 0 && lifts[1].name === name && lifts[1].dir === 'down';
      if (ok) good++; else bad.push(`seed ${seed}: ${X.lifts} lifts, ${X.runs} runs, ${X.vertical} m`);
    }
    check(`${name} up, ${wait ? wait + ' s at the top, ' : 'straight '}down again: 2 lifts, 0 runs, 0 m on ${good} of ${SEEDS} days`, good === SEEDS, bad.join('; '));
  });
  // the same with a poor fix inside the cabin (accuracy and wobble three times worse)
  let good = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const X = play(makeDay(SCENARIOS.rideDown.script, { seed, cabin: 3 })).totals();
    if (X.lifts === 2 && X.runs === 0) good++;
  }
  check(`King Gondola down with a poor fix in the cabin: right on ${good} of ${SEEDS} days`, good === SEEDS);
})();

console.log('\n== Not skiing ==');
for (let seed = 1; seed <= SEEDS; seed++) {
  const day = makeDay(SCENARIOS.wander.script, { seed });
  const rec = play(day), X = rec.totals();
  check(`wander seed ${seed}: no runs, no lifts`, X.runs === 0 && X.lifts === 0, `${X.runs} runs, ${X.lifts} lifts`);
  check(`wander seed ${seed}: distance under 20 m`, X.distance < 20, `${X.distance} m`);
  const st = rec.state();
  check(`wander seed ${seed}: state is stopped and idle`, st.status === 'stopped' && st.mode === 'idle', `${st.status} ${st.mode}`);
}
console.log(`ok   wander: ${SCENARIOS.wander.about}, ${SEEDS} seeds (failures listed above)`);

console.log('\n== GPS dropouts ==');
['dropRun', 'dropLift'].forEach((n) => { W[n] = scenario(n, SEEDS); });
// a dropout right at the start of a lift ride, and one just as the run begins
(function () {
  const L = 'Ace Family Quad #1';
  for (let seed = 1; seed <= SEEDS; seed++) {
    const day = makeDay([{ ride: L }, { ski: { toLift: L } }, { wait: 60 }, { ride: L }, { ski: { toLift: L } }], { seed });
    // cut 45 s just after the second ride starts
    const t0 = day.truth.liftList[1].start + 10000;
    day.samples = day.samples.filter((s) => s.t < t0 || s.t >= t0 + 45000);
    compare(`dropout early on a lift, seed ${seed}`, day, play(day));
  }
})();

(function () {
  // three minutes with no signal over the top of the lift and the start of the run
  for (let seed = 1; seed <= SEEDS; seed++) {
    const day = makeDay(SCENARIOS.lap.script, { seed });
    const t0 = day.truth.liftList[0].end - 120000;
    day.samples = day.samples.filter((s) => s.t < t0 || s.t >= t0 + 180000);
    const X = play(day).totals();
    check(`3 min gap over the top of the lift, seed ${seed}: 1 lift, 1 run`, X.lifts === 1 && X.runs === 1, `${X.lifts} lifts, ${X.runs} runs`);
    check(`3 min gap over the top of the lift, seed ${seed}: distance not too high`, X.distance <= day.truth.distance * 1.1, `${X.distance} m, truth ${day.truth.distance} m`);
  }
  // wild GPS points: three in a row 2 km away in the middle of the run
  const day = makeDay(SCENARIOS.lap.script, { seed: 1 });
  const mid = Math.floor((day.truth.runList[0].start + day.truth.runList[0].end) / 2);
  day.samples.forEach((s) => { if (s.t >= mid && s.t < mid + 3000) { s.lat += 0.018; s.acc = 30; } });
  const X = play(day).totals();
  check('three wild points 2 km away mid-run: still 1 run, 1 lift', X.runs === 1 && X.lifts === 1, `${X.runs} runs, ${X.lifts} lifts`);
  check('three wild points: distance not blown up', X.distance <= day.truth.distance * 1.1, `${X.distance} m, truth ${day.truth.distance} m`);
  // rubbish in
  const rec = recorder();
  rec.start(1000);
  const junk = [null, {}, { t: 2000 }, { t: 3000, lat: 'x', lon: 1 }, { t: 4000, lat: NaN, lon: 140 }, { t: 5000, lat: 42.86, lon: 140.69, acc: 500 }];
  check('rubbish samples are refused, not thrown', junk.every((j) => rec.add(j) === 0));
  check('a good sample after rubbish is taken', rec.add({ t: 6000, lat: 42.86, lon: 140.69, acc: 5, alt: null, speed: null }) === 1);
  check('state(now) lets the clock run on with no new samples', rec.state(66000).totals.duration === 65000 && rec.totals().duration === 5000, `${rec.state(66000).totals.duration}`);
})();

console.log('\n== Pause and resume ==');
(function () {
  const day = makeDay(SCENARIOS.laps3.script, { seed: 1 });
  const lunch = day.marks.find((m) => m.step.rest);
  // live: pause when lunch starts, samples keep coming during lunch and are ignored, resume when it ends
  const rec = recorder();
  rec.start(day.samples[0].t);
  let paused = false, resumed = false, ignored = 0;
  day.samples.forEach((s) => {
    if (!paused && s.t >= lunch.start + 60000) { rec.pause(s.t); paused = true; }
    if (paused && !resumed && s.t >= lunch.end - 60000) { rec.resume(s.t); resumed = true; }
    const used = rec.add(s);
    if (paused && !resumed && !used) ignored++;
    if (paused && !resumed && ignored === 10) {
      const st = rec.state();
      check('while paused: state says paused, idle, speed 0', st.status === 'paused' && st.mode === 'idle' && st.speed === 0, JSON.stringify({ status: st.status, mode: st.mode, speed: st.speed }));
    }
  });
  rec.stop(day.end);
  const X = rec.totals(), T = day.truth;
  const pauseMs = (lunch.end - 60000) - (lunch.start + 60000);
  check('paused day: 3 runs, 3 lifts', X.runs === 3 && X.lifts === 3, `${X.runs} runs, ${X.lifts} lifts`);
  check('paused day: samples during the pause ignored', ignored > 1500, `${ignored} ignored`);
  check('paused day: duration leaves out the pause', Math.abs(X.duration - (T.duration - pauseMs)) <= 2000, `${X.duration} ms, want about ${T.duration - pauseMs}`);
  check('paused day: run, lift and idle time add up to the duration', X.runTime + X.liftTime + X.idleTime === X.duration);
  check('paused day: vertical within 8%', Math.abs(pct(X.vertical, T.vertical)) <= 8, `${X.vertical} vs ${T.vertical}`);
  // pause in the middle of a lift ride with no samples coming in while paused
  const day2 = makeDay(SCENARIOS.lap.script, { seed: 2 });
  const lift = day2.truth.liftList[0], mid = (lift.start + lift.end) / 2;
  const rec2 = recorder();
  rec2.start(day2.samples[0].t);
  day2.samples.filter((s) => s.t <= mid).forEach((s) => rec2.add(s));
  rec2.pause(mid + 500);
  const st = rec2.state();
  check('pause with no later samples: state is paused and idle at once', st.status === 'paused' && st.mode === 'idle', `${st.status} ${st.mode}`);
  check('pause mid-lift: the part ridden so far counts as a lift', st.totals.lifts === 1, `${st.totals.lifts} lifts`);
  rec2.resume(lift.end + 1000);
  day2.samples.filter((s) => s.t > lift.end).forEach((s) => rec2.add(s));
  rec2.stop(day2.end);
  const X2 = rec2.totals();
  check('after resume: the run is found', X2.runs === 1 && X2.lifts === 1, `${X2.runs} runs, ${X2.lifts} lifts`);
  check('controls in the wrong order are refused', rec2.pause(day2.end + 1) === false && rec2.resume(day2.end + 1) === false && rec2.start(day2.end + 1) === false);
  check('samples after stop are ignored', rec2.add({ t: day2.end + 5000, lat: 42.86, lon: 140.69, acc: 5 }) === 0);
})();

console.log('\n== A backlog handed over in one go ==');
(function () {
  const day = makeDay(SCENARIOS.laps3.script, { seed: 3 });
  const lunch = day.marks.find((m) => m.step.rest);
  const tp = lunch.start + 30000, tr = lunch.end - 30000;
  // live: one sample at a time, controls when they happen, state read every second
  const live = recorder();
  live.start(day.samples[0].t);
  let p = false, r = false;
  day.samples.forEach((s) => {
    if (!p && s.t >= tp) { live.pause(tp); p = true; }
    if (!r && s.t >= tr) { live.resume(tr); r = true; }
    live.add(s); live.state();
  });
  live.stop(day.end);
  // late: every control first, then all the samples in one array
  const late = recorder();
  late.start(day.samples[0].t); late.pause(tp); late.resume(tr);
  late.add(day.samples.slice());
  late.stop(day.end);
  // in chunks of 300 (the phone woke up now and then)
  const chunks = recorder();
  chunks.start(day.samples[0].t);
  let p2 = false, r2 = false;
  for (let i = 0; i < day.samples.length; i += 300) {
    const part = day.samples.slice(i, i + 300);
    if (!p2 && part[part.length - 1].t >= tp) { chunks.pause(tp); p2 = true; }
    if (!r2 && part[part.length - 1].t >= tr) { chunks.resume(tr); r2 = true; }
    part.forEach((s) => chunks.add(s));
  }
  chunks.stop(day.end);
  const a = JSON.stringify(live.totals()), b = JSON.stringify(late.totals()), c = JSON.stringify(chunks.totals());
  check('backlog in one array gives the same totals as live', a === b, a === b ? '' : a + '\n      ' + b);
  check('backlog in one array gives the same segments as live', JSON.stringify(live.segments()) === JSON.stringify(late.segments()));
  check('backlog in chunks gives the same totals as live', a === c, a === c ? '' : a + '\n      ' + c);
  check('backlog in chunks gives the same segments and track', JSON.stringify(live.segments()) === JSON.stringify(chunks.segments()) && JSON.stringify(live.track()) === JSON.stringify(chunks.track()));
  check('a repeated or older sample is ignored', live.add(day.samples[5]) === 0);
})();

console.log('\n== Save and reopen ==');
(function () {
  const day = makeDay(SCENARIOS.laps3.script, { seed: 4 });
  const whole = play(day);
  const json = JSON.stringify(whole.toJSON());
  const back = S.fromJSON(json, { lifts: data.lifts, runs: data.runs, locate });
  check('reopened day: same totals', JSON.stringify(back.totals()) === JSON.stringify(whole.totals()));
  check('reopened day: same segments', JSON.stringify(back.segments()) === JSON.stringify(whole.segments()));
  check('reopened day: same track', JSON.stringify(back.track()) === JSON.stringify(whole.track()));
  check('reopened day: same state', JSON.stringify(back.state()) === JSON.stringify(whole.state()));
  check('reopened day saves the same again', JSON.stringify(back.toJSON()) === json);
  // save in the middle of things (mid-run, mid-lift, mid-queue), reopen, carry on: the end result must not change
  const cuts = [day.truth.runList[1].start + 60000, day.truth.liftList[2].start + 120000, day.marks.find((m) => m.step.rest).start + 600000];
  cuts.forEach((cut, k) => {
    const a = recorder();
    a.start(day.samples[0].t);
    day.samples.filter((s) => s.t <= cut).forEach((s) => a.add(s));
    const b = S.fromJSON(JSON.stringify(a.toJSON()), { lifts: data.lifts, runs: data.runs, locate });
    day.samples.filter((s) => s.t > cut).forEach((s) => b.add(s));
    b.stop(day.end);
    const same = JSON.stringify(b.totals()) === JSON.stringify(whole.totals()) && JSON.stringify(b.segments()) === JSON.stringify(whole.segments());
    check(`saved ${['mid-run', 'mid-lift', 'at lunch'][k]}, reopened and carried on: same result`, same, same ? '' : JSON.stringify(b.totals()) + '\n      ' + JSON.stringify(whole.totals()));
  });
  let threw = false;
  try { S.fromJSON('{"app":"other"}'); } catch (e) { threw = true; }
  check('something that is not a saved day is refused', threw);
})();

console.log('\n== A long day ==');
let perf = {};
(function () {
  const day = makeDay(SCENARIOS.day6h.script, { seed: 1 });
  const n = day.samples.length, T = day.truth;
  const rec = recorder();
  rec.start(day.samples[0].t);
  const t0 = process.hrtime.bigint();
  day.samples.forEach((s) => rec.add(s));
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  rec.stop(day.end);
  const json = JSON.stringify(rec.toJSON());
  const X = rec.totals();
  perf = { n, hours: T.duration / 3600000, ms, per10k: ms / n * 10000, bytes: json.length, track: rec.track().length, X, T };
  console.log(`      ${n} samples over ${perf.hours.toFixed(1)} h: ${ms.toFixed(0)} ms, ${perf.per10k.toFixed(0)} ms per 10,000 samples`);
  console.log(`      saved day: ${(json.length / 1024).toFixed(0)} KB, ${perf.track} track points kept`);
  check('6 h day: at least 6 hours of samples', T.duration >= 6 * 3600000 - 60000, `${perf.hours.toFixed(2)} h`);
  check('6 h day: under 500 ms per 10,000 samples', perf.per10k < 500, `${perf.per10k.toFixed(0)} ms`);
  check('6 h day: saved day under 1.5 MB', json.length < 1.5e6, `${json.length} bytes`);
  compare('6 h day', day, rec);
  const st = rec.state(), tt = st.totals;
  check('6 h day: run, lift and idle time add up', tt.runTime + tt.liftTime + tt.idleTime === tt.duration);
  check('6 h day: times are whole milliseconds', ['duration', 'runTime', 'liftTime', 'idleTime'].every((k) => Number.isInteger(tt[k])) &&
    rec.segments().every((g) => Number.isInteger(g.start) && Number.isInteger(g.end)));
  check('6 h day: highest and lowest height look right', tt.maxAlt > 780 && tt.maxAlt < 840 && tt.minAlt > 230 && tt.minAlt < 290, `${tt.minAlt} to ${tt.maxAlt} m`);
  check('6 h day: tallest run is a gondola run', tt.tallestRun > 400, `${tt.tallestRun} m`);
  check('6 h day: run names come from the map', kinds(rec, 'run').every((g) => g.name && g.diff === 0), kinds(rec, 'run').map((g) => g.name + '/' + g.diff).join(', '));
  check('6 h day: segments are in order and do not overlap', rec.segments().every((g, i, a) => g.end >= g.start && (i === 0 || g.start >= a[i - 1].end)));
  check('6 h day: track indexes are in range', rec.segments().every((g) => g.from >= 0 && g.to < rec.track().length && g.from <= g.to));
})();

console.log('\n== GPX ==');
function xmlWellFormed(xml) {
  // a small checker: every tag closes in order, attributes are quoted, only known entities
  const stack = [];
  const re = /<\?[^?]*\?>|<!--[\s\S]*?-->|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|<|&(?!amp;|lt;|gt;|quot;|apos;)/g;
  let m;
  while ((m = re.exec(xml))) {
    if (m[0] === '<') return 'a stray < at ' + m.index;
    if (m[0].startsWith('&')) return 'a bare & at ' + m.index;
    if (m[0].startsWith('<?') || m[0].startsWith('<!--')) continue;
    if (m[1]) { if (stack.pop() !== m[2]) return 'closing ' + m[2] + ' out of order'; }
    else if (!m[4]) stack.push(m[2]);
  }
  return stack.length ? 'unclosed ' + stack.join(',') : null;
}
(function () {
  const day = makeDay(SCENARIOS.laps3.script, { seed: 1 });
  const rec = play(day);
  const saved = rec.toJSON();
  const gpx = S.gpx(saved);
  const bad = xmlWellFormed(gpx);
  check('GPX is well-formed XML', !bad, bad || '');
  check('GPX starts with the XML line and a gpx 1.1 root', /^<\?xml version="1.0" encoding="UTF-8"\?>\n<gpx version="1.1"/.test(gpx));
  const segs = rec.segments(), nSeg = (gpx.match(/<trkseg>/g) || []).length;
  check('GPX has one trkseg per segment', nSeg === segs.length, `${nSeg} trkseg, ${segs.length} segments`);
  const pts = (gpx.match(/<trkpt /g) || []).length;
  check('GPX has track points', pts > 100, `${pts} points`);
  check('GPX times are in order', (() => { const ts = [...gpx.matchAll(/<time>([^<]+)<\/time>/g)].slice(1).map((x) => Date.parse(x[1])); return ts.every((x, i) => i === 0 || x >= ts[i - 1]); })());
  check('GPX also takes a saved day as text', S.gpx(JSON.stringify(saved)) === gpx);
  // a name with odd characters stays safe
  const odd = JSON.parse(JSON.stringify(saved));
  odd.segments[0].name = 'Sam & Mika <test> "run"';
  const bad2 = xmlWellFormed(S.gpx(odd));
  check('GPX with odd characters in a name is still well-formed', !bad2, bad2 || '');
  // an empty day
  const empty = recorder(); empty.start(1000); empty.stop(2000);
  const bad3 = xmlWellFormed(S.gpx(empty.toJSON()));
  check('GPX of an empty day is well-formed', !bad3, bad3 || '');
})();

console.log('\n== Harder phones (looser targets, for information) ==');
(function () {
  const rows = [
    ['no speed from the phone', { speed: false }, {}],
    ['no height from the phone', { alt: false }, {}],
    ['no locate function (uses its own run grid)', {}, { locate: null }],
    ['snowboard', {}, { sport: 'board' }],
    ['no heights on the map (phone height only, no pinning)', {}, {
      lifts: data.lifts.map((l) => Object.assign({}, l, { bottomEle: null, topEle: null })),
      runs: data.runs.map((r) => Object.assign({}, r, { top: null, bottom: null }))
    }]
  ];
  rows.forEach(([label, gen, extra]) => {
    let countsOk = 0, worstV = 0, worstD = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const day = makeDay(SCENARIOS.laps3.script, Object.assign({ seed }, gen));
      const rec = play(day, extra), X = rec.totals(), T = day.truth;
      if (X.runs === T.runs && X.lifts === T.lifts) countsOk++;
      worstV = Math.max(worstV, Math.abs(pct(X.vertical, T.vertical)));
      worstD = Math.max(worstD, Math.abs(pct(X.distance, T.distance)));
    }
    check(`${label}: counts right on ${countsOk} of ${SEEDS} days; worst vertical ${worstV.toFixed(1)}%, distance ${worstD.toFixed(1)}%`,
      countsOk === SEEDS && worstV <= 15 && worstD <= 15);
  });
  // no speed and no height together, a phone in a bad mood
  let countsOk = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const day = makeDay(SCENARIOS.laps3.script, { seed, speed: false, alt: false });
    const X = play(day).totals();
    if (X.runs === day.truth.runs && X.lifts === day.truth.lifts) countsOk++;
  }
  check(`no speed and no height: counts right on ${countsOk} of ${SEEDS} days`, countsOk === SEEDS);
})();

console.log('\n== Live state ==');
(function () {
  const day = makeDay(SCENARIOS.lap.script, { seed: 1 });
  const rec = recorder();
  check('before start: idle', rec.state().status === 'idle' && rec.state().mode === 'idle');
  rec.start(day.samples[0].t);
  const lift = day.truth.liftList[0], run = day.truth.runList[0];
  let onLift = null, onRun = null;
  day.samples.forEach((s) => {
    rec.add(s);
    if (!onLift && s.t >= lift.start + 120000) onLift = rec.state();
    if (!onRun && s.t >= run.start + 90000) onRun = rec.state();
  });
  check('two minutes up the lift: mode lift with its name', onLift.mode === 'lift' && onLift.name === 'Ace Family Quad #1', `${onLift.mode} ${onLift.name}`);
  check('on the lift: since is near the ride start', Math.abs(onLift.since - lift.start) < 20000, `${(onLift.since - lift.start) / 1000} s`);
  check('mid-run: mode run, name Family, green', onRun.mode === 'run' && onRun.name === 'Family' && onRun.diff === 0, `${onRun.mode} ${onRun.name} ${onRun.diff}`);
  check('mid-run: speed and height given', onRun.speed > 1 && onRun.alt > 250 && onRun.alt < 400, `${onRun.speed} m/s, ${onRun.alt} m`);
  check('mid-run: totals count the open run', onRun.totals.runs === 1 && onRun.totals.distance > 100);
  rec.stop(day.end);
  check('after stop: stopped', rec.state().status === 'stopped');
  check('version is set', typeof S.version === 'string' && S.version.length > 0);
})();

console.log(`\n${passed} checks passed, ${failed} failed`);
console.log(`Summary: 6 h day ${perf.n} samples, ${perf.per10k ? perf.per10k.toFixed(0) : '?'} ms per 10,000 samples, saved ${perf.bytes ? (perf.bytes / 1024).toFixed(0) : '?'} KB`);
Object.keys(W).forEach((k) => console.log(`  ${k.padEnd(9)} worst vertical ${W[k].v.toFixed(1)}%, distance ${W[k].d.toFixed(1)}%, top speed ${W[k].s.toFixed(1)}%`));
console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
