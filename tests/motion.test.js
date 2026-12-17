/* Checks the steadier location and compass (docs/js/motion.js) with fake GPS made from the real map.
   Run:  node tests/motion.test.js [--verbose]

   The fake GPS has what a real iPhone shows on the mountain: a slow sideways drift (the part that makes the dot
   wander left and right), second-to-second jitter, now and then a wild jump, and worse readings inside a gondola.
   Every check compares the app's dot with the truth, and with what the raw GPS alone would have shown. */
'use strict';
const path = require('path');
const fs = require('fs');
const M = require(path.join(__dirname, '..', 'docs', 'js', 'motion.js'));
const R = require(path.join(__dirname, '..', 'docs', 'route.js'));
const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'data.json'), 'utf8'));
const net = R.prepare(data);
const VERBOSE = process.argv.includes('--verbose');

let failed = 0, passed = 0;
function check(label, ok, detail) {
  if (ok) passed++; else failed++;
  if (!ok || VERBOSE) console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  (' + detail + ')' : ''}`);
  return ok;
}
const f1 = (x) => (Math.round(x * 10) / 10).toFixed(1);

/* ---------- seeded randomness and GPS error ---------- */
function rng(seed) {
  let a = seed >>> 0 || 1;
  const r = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  r.gauss = () => { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  return r;
}
/* drift: sd of the slow wander (m), tau its time scale (s); jitter: sd second to second; spikes: chance a second of a wild jump */
function gpsError(seed, o) {
  const r = rng(seed), k = Math.exp(-1 / o.tau), q = o.drift * Math.sqrt(1 - k * k);
  let dx = r.gauss() * o.drift, dy = r.gauss() * o.drift;
  return () => {
    dx = dx * k + q * r.gauss(); dy = dy * k + q * r.gauss();
    let ex = dx + r.gauss() * o.jitter, ey = dy + r.gauss() * o.jitter;
    if (o.spikes && r() < o.spikes) { const a = r() * 2 * Math.PI, m = 60 + r() * 80; ex += Math.cos(a) * m; ey += Math.sin(a) * m; }
    const acc = Math.max(3, Math.sqrt(o.drift * o.drift + o.jitter * o.jitter) / 0.7 * (0.8 + 0.4 * r()));
    return { ex, ey, acc };
  };
}
const OPEN_SKY = { drift: 5, tau: 20, jitter: 3, spikes: 0.01 };
const BAD = { drift: 9, tau: 15, jitter: 6, spikes: 0.03 };          // trees, buildings, a cabin
const CABIN = { drift: 12, tau: 12, jitter: 7, spikes: 0.04 };

const M_LAT = 110540, mLon = (lat) => Math.cos(lat * Math.PI / 180) * 111320;
const dist = (a, b) => R.dist(a.lat, a.lon, b.lat, b.lon);

/* The truth, one point a second along a line of [lat, lon] at a speed (m/s), starting at time t0. */
function along(pts, speed, t0, from, to) {
  const sh = M.shape(pts), out = [];
  const a = (from || 0) * sh.len, b = (to === undefined ? 1 : to) * sh.len;
  const step = Math.sign(b - a) * speed, n = Math.max(1, Math.round(Math.abs(b - a) / speed));
  for (let i = 0; i <= n; i++) {
    const s = a + step * i, p = M.pointAt(sh, s / sh.len);
    const q = M.pointAt(sh, Math.min(1, Math.max(0, (s + step) / sh.len)));
    const course = (Math.atan2((q.lon - p.lon) * mLon(p.lat), (q.lat - p.lat) * M_LAT) * 180 / Math.PI + 360) % 360;
    out.push({ lat: p.lat, lon: p.lon, t: t0 + i * 1000, speed, course, at: s / sh.len });
  }
  return out;
}
function still(lat, lon, secs, t0) {
  const out = [];
  for (let i = 0; i < secs; i++) out.push({ lat, lon, t: t0 + i * 1000, speed: 0, course: null });
  return out;
}
/* What the phone would report for the truth: error added, plus its own speed and direction (with a little error). */
function phone(truth, err, seed, o) {
  const r = rng(seed + 99);
  return truth.map((p) => {
    const e = err(), lat = p.lat + e.ey / M_LAT, lon = p.lon + e.ex / mLon(p.lat);
    const out = { lat, lon, acc: e.acc, t: p.t };
    if (!o || o.speed !== false) {
      out.speed = Math.max(0, p.speed + r.gauss() * 0.25);
      out.course = p.speed >= 1 ? (p.course + r.gauss() * 4 + 360) % 360 : null;
    }
    return out;
  });
}
function smooth(fixes) { const s = new M.Smoother(); return fixes.map((f) => s.push(f)); }
/* how far the dot is from the truth, and how much it jumps about beyond the real movement */
function score(shown, truth, skip) {
  let e2 = 0, jit = 0, n = 0, m = 0;
  for (let i = skip || 0; i < truth.length; i++) {
    const e = dist(shown[i], truth[i]); e2 += e * e; n++;
    if (i > (skip || 0)) {
      const sx = (shown[i].lon - shown[i - 1].lon) * mLon(truth[i].lat), sy = (shown[i].lat - shown[i - 1].lat) * M_LAT;
      const tx = (truth[i].lon - truth[i - 1].lon) * mLon(truth[i].lat), ty = (truth[i].lat - truth[i - 1].lat) * M_LAT;
      jit += Math.hypot(sx - tx, sy - ty); m++;
    }
  }
  return { rms: Math.sqrt(e2 / n), jitter: jit / m };
}

const T0 = Date.UTC(2026, 11, 16, 1, 0);
const lift = (name) => data.lifts.find((l) => l.name === name);
const run = (name, resort) => data.runs.filter((r) => r.name === name && (!resort || r.resort === resort)).sort((a, b) => b.len - a.len)[0];
const FAMILY = run('Family', 'Grand Hirafu');

/* ================================================================ 1. smoothing, everywhere */
console.log('== 1. The dot stays steady: standing, walking, skiing, riding ==');
const cases = [
  { what: 'standing still at the Ace Family base', truth: () => still(42.8581, 140.7016, 180, T0), err: OPEN_SKY },
  { what: 'standing still among buildings (worse GPS)', truth: () => still(42.8581, 140.7016, 180, T0), err: BAD },
  { what: 'walking through the village (1.3 m/s)', truth: () => along([[42.8590, 140.7030], [42.8560, 140.7100]], 1.3, T0), err: BAD },
  { what: 'skiing Family (7 m/s)', truth: () => along(FAMILY.pts, 7, T0), err: OPEN_SKY },
  { what: 'skiing Family fast (14 m/s)', truth: () => along(FAMILY.pts, 14, T0), err: OPEN_SKY },
  { what: 'riding Ace Gondola (cabin GPS)', truth: () => along(lift('Ace Gondola').pts, 5.3, T0), err: CABIN },
  { what: 'riding Ace Family Quad', truth: () => along(lift('Ace Family Quad #1').pts, 2.3, T0), err: BAD },
  { what: 'phone gives no speed (older phone, walking)', truth: () => along([[42.8590, 140.7030], [42.8560, 140.7100]], 1.3, T0), err: BAD, noSpeed: true }
];
for (const c of cases) {
  let rawJ = 0, appJ = 0, rawE = 0, appE = 0, worstJump = 0;
  const SEEDS = 8;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const truth = c.truth(), fixes = phone(truth, gpsError(seed * 7, c.err), seed, { speed: !c.noSpeed });
    const shown = smooth(fixes), a = score(fixes, truth, 5), b = score(shown, truth, 5);
    rawJ += a.jitter; appJ += b.jitter; rawE += a.rms; appE += b.rms;
    for (let i = 6; i < shown.length; i++) worstJump = Math.max(worstJump, dist(shown[i], shown[i - 1]) - dist(truth[i], truth[i - 1]));
  }
  rawJ /= SEEDS; appJ /= SEEDS; rawE /= SEEDS; appE /= SEEDS;
  check(`${c.what}: the dot jumps about at least 60% less than raw GPS`, appJ <= rawJ * 0.4, `jumps ${f1(appJ)} m a second against ${f1(rawJ)} m raw`);
  check(`${c.what}: the dot is no further from the truth than raw GPS`, appE <= rawE * 1.0, `average error ${f1(appE)} m against ${f1(rawE)} m raw`);
  check(`${c.what}: no single jump of the dot over 15 m beyond the real movement`, worstJump <= 15, `worst ${f1(worstJump)} m`);
}

/* moving dots must not trail behind */
{
  const truth = along(FAMILY.pts, 10, T0), fixes = phone(truth, gpsError(3, OPEN_SKY), 3);
  const shown = smooth(fixes), sh = M.shape(FAMILY.pts);
  let lag = 0, n = 0;
  for (let i = 10; i < truth.length - 5; i++) { lag += (truth[i].at - M.project(sh, shown[i].lat, shown[i].lon).at) * sh.len; n++; }
  check('skiing at 10 m/s, the dot does not trail behind you', Math.abs(lag / n) < 4, `on average ${f1(lag / n)} m behind`);
}
/* a wild jump is ignored; a real move is taken */
{
  const s = new M.Smoother(); let out;
  for (let i = 0; i < 20; i++) out = s.push({ lat: 42.8581, lon: 140.7016, acc: 6, t: T0 + i * 1000, speed: 0 });
  out = s.push({ lat: 42.8581 + 120 / M_LAT, lon: 140.7016, acc: 8, t: T0 + 20000, speed: 0 });
  check('a single wild 120 m jump in the readings moves the dot less than 5 m', dist(out, { lat: 42.8581, lon: 140.7016 }) < 5, f1(dist(out, { lat: 42.8581, lon: 140.7016 })) + ' m');
  for (let i = 1; i <= 3; i++) out = s.push({ lat: 42.8581 + 500 / M_LAT, lon: 140.7016, acc: 8, t: T0 + 20000 + i * 1000 });
  check('three readings in a row 500 m away (a real move, or the phone catching up) are believed', dist(out, { lat: 42.8581 + 500 / M_LAT, lon: 140.7016 }) < 10);
  for (let i = 0; i < 20; i++) out = s.push({ lat: 42.8581, lon: 140.7016, acc: 6, t: T0 + 30000 + i * 1000, speed: 0 });
  const far = { lat: 42.8581 + 800 / M_LAT, lon: 140.7016 };
  out = s.push(Object.assign({ acc: 8, t: T0 + 50000 }, far));
  const held = dist(out, far) > 700;
  out = s.push(Object.assign({ acc: 8, t: T0 + 52500 }, far));        // the same reading looked at again 2.5 s later
  check('a real jump followed by silence (one reading, then the phone goes quiet) is taken when looked at again', held && dist(out, far) < 1);
  out = s.push({ lat: 42.87, lon: 140.69, acc: 8, t: T0 + 140000 });
  check('after a minute without readings the dot starts afresh where the phone says', out.fresh && dist(out, { lat: 42.87, lon: 140.69 }) < 1);
}

/* ================================================================ 2. lift lock */
console.log('== 2. On a lift the dot stays on the cable, from bottom to top, on every lift ==');
function rideLift(l, seed, err, o) {
  o = o || {};
  const speed = l.minutes ? l.len / (l.minutes * 60) : 2.3, b = l.pts[0], tp = l.pts[l.pts.length - 1];
  const q = o.down ? tp : b;
  let truth = still(q[0], q[1], o.queue || 60, T0);                               // the queue at the station
  const ride = o.down ? along(l.pts, speed, T0 + truth.length * 1000, 1, 0) : along(l.pts, speed, T0 + truth.length * 1000);
  const rideFrom = truth.length; truth = truth.concat(ride); const rideTo = truth.length - 1;
  // step off and go about 70 m away, square to the cable
  const end = o.down ? b : tp, pre = o.down ? l.pts[1] : l.pts[l.pts.length - 2];
  const ux = (end[1] - pre[1]) * mLon(end[0]), uy = (end[0] - pre[0]) * M_LAT, un = Math.hypot(ux, uy) || 1;
  const away = [end[0] + (ux / un) * 70 / M_LAT, end[1] - (uy / un) * 70 / mLon(end[0])];
  truth = truth.concat(along([end, away], 3, T0 + truth.length * 1000).slice(1));
  const fixes = phone(truth, gpsError(seed, err), seed), sm = new M.Smoother(), lock = new M.LiftLock(data.lifts), rh = new M.RunHold();
  const res = fixes.map((f) => {
    const p = sm.push(f), loc = R.locate(net, p.lat, p.lon);
    const onRunNear = !!(loc.run && loc.runDist < 20);
    return { p, k: lock.update(Object.assign({ t: f.t }, p), loc, { onRunNear, downLift: o.told ? data.lifts.indexOf(l) : undefined }) };
  });
  return { truth, res, rideFrom, rideTo, speed };
}
const real = data.lifts.filter((l) => l.len >= 200);
const report = [];
for (const l of real) {
  let okStart = true, okStay = true, okCable = true, okForward = true, okEnd = true, okQueue = true, worst = '';
  for (let seed = 1; seed <= 4; seed++) {
    const err = l.type === 'gondola' ? CABIN : BAD, { truth, res, rideFrom, rideTo } = rideLift(l, seed * 13, err);
    const sh = M.shape(l.pts);
    const lockedAt = res.findIndex((x, i) => i >= rideFrom && x.k && x.k.lift === l);
    const startAt = lockedAt < 0 ? 1 : truth[lockedAt].at;
    if (startAt > Math.max(0.15, 90 / l.len)) { okStart = false; worst += ` seed ${seed}: locked only at ${Math.round(startAt * 100)}%`; }
    for (let i = 0; i < rideFrom; i++) if (res[i].k) { okQueue = false; worst += ` seed ${seed}: locked while queuing`; break; }
    let prevAt = -1;
    for (let i = Math.max(lockedAt, 0); i <= rideTo && lockedAt >= 0; i++) {
      if (truth[i].at > 0.97) break;
      const k = res[i].k;
      if (!k || k.lift !== l) { okStay = false; worst += ` seed ${seed}: dropped at ${Math.round(truth[i].at * 100)}%`; break; }
      if (M.project(sh, k.lat, k.lon).d > 1) okCable = false;
      if (k.at < prevAt - 1e-9) okForward = false;
      prevAt = k.at;
    }
    const after = res.slice(rideTo + 20);
    if (after.some((x) => x.k && x.k.lift === l)) { okEnd = false; worst += ` seed ${seed}: still on the lift 20 s after getting off`; }
  }
  report.push(`${l.name}: ${okStart && okStay && okCable && okForward && okEnd && okQueue ? 'steady' : 'PROBLEM' + worst}`);
  check(`${l.name}: picked up as riding within the first 15% (or 90 m)`, okStart, worst);
  check(`${l.name}: never drops off while riding up to the top`, okStay, worst);
  check(`${l.name}: the dot sits on the cable line while riding`, okCable);
  check(`${l.name}: the dot only moves forward while riding`, okForward);
  check(`${l.name}: not counted as riding while standing in the queue`, okQueue, worst);
  check(`${l.name}: lets go within 20 s of getting off`, okEnd, worst);
}
if (VERBOSE) console.log('  ' + report.join('\n  '));
{
  const l = lift('Ace Gondola'), { truth, res, rideFrom, rideTo, speed } = rideLift(l, 5, CABIN);
  const mid = Math.round((rideFrom + rideTo) / 2), k = res[mid].k, real = (rideTo - mid);
  check('Ace Gondola halfway: "how far up" is right within 10%', k && Math.abs(k.at - truth[mid].at) < 0.1, k ? `says ${Math.round(k.at * 100)}%, really ${Math.round(truth[mid].at * 100)}%` : 'not riding');
  check('Ace Gondola halfway: "minutes to the top" is right within 30 s', k && Math.abs(k.secsLeft - real) < 30, k ? `says ${k.secsLeft} s, really ${real} s` : '');
  void speed;
}
for (const l of data.lifts.filter((x) => x.down && x.len >= 200)) {
  let ok = true, why = '';
  for (let seed = 1; seed <= 3; seed++) {
    const { truth, res, rideFrom, rideTo } = rideLift(l, seed * 31, CABIN, { down: true, told: true });
    const lockedAt = res.findIndex((x, i) => i >= rideFrom && x.k && x.k.on === 'down');
    if (lockedAt < 0 || 1 - truth[lockedAt].at > Math.max(0.15, 90 / l.len)) { ok = false; why = `seed ${seed}: picked up at ${lockedAt < 0 ? 'never' : Math.round(truth[lockedAt].at * 100) + '%'}`; }
    for (let i = Math.max(0, lockedAt); i <= rideTo && lockedAt >= 0 && truth[i].at > 0.03; i++) if (!res[i].k || res[i].k.on !== 'down') { ok = false; why = `seed ${seed}: dropped at ${Math.round(truth[i].at * 100)}%`; break; }
  }
  check(`${l.name}: riding it down when the route says so is picked up and kept all the way down`, ok, why);
}
/* Ski down beside a gondola (or jump there), then ride it up: the ride must still be picked up quickly */
{
  const l = lift('King Gondola'), sh = M.shape(l.pts), hi = M.pointAt(sh, 0.72), b = l.pts[0];
  let ok = true, why = '';
  for (let seed = 1; seed <= 4; seed++) {
    const speed = l.len / (l.minutes * 60);
    const truth = still(hi.lat + 30 / M_LAT, hi.lon, 40, T0)            // waiting 30 m from the cable, 72% of the way up
      .concat(still(b[0], b[1], 20, T0 + 40000))                         // then at the bottom station (a jump)
      .concat(along(l.pts, speed, T0 + 60000));
    const fixes = phone(truth, gpsError(seed * 41, BAD), seed), sm = new M.Smoother(), lock = new M.LiftLock(data.lifts);
    let lockedAt = null;
    fixes.forEach((f, i) => {
      const p = sm.push(f), loc = R.locate(net, p.lat, p.lon);
      const k = lock.update(Object.assign({ t: f.t, fresh: p.fresh }, p), loc, { onRunNear: !!(loc.run && loc.runDist < 20) });
      if (i >= 60 && k && k.on === 'up' && lockedAt === null) lockedAt = truth[i].at;
    });
    if (lockedAt === null || lockedAt > 0.1) { ok = false; why = `seed ${seed}: picked up at ${lockedAt === null ? 'never' : Math.round(lockedAt * 100) + '%'}`; }
  }
  check('waiting beside King Gondola high up, then riding it from the bottom: the ride is picked up within 10%', ok, why);
}
/* skiing down beside a lift, then riding it up */
{
  const l = lift('Ace Family Quad #1'), speed = l.len / (l.minutes * 60);
  let ok = true, why = '';
  for (let seed = 1; seed <= 4; seed++) {
    const down = along(l.pts, 6, T0, 1, 0).map((p) => Object.assign(p, { lat: p.lat + 25 / M_LAT }));   // ski down 25 m beside the chair
    const truth = down.concat(still(l.pts[0][0], l.pts[0][1], 30, T0 + down.length * 1000)).concat(along(l.pts, speed, T0 + (down.length + 30) * 1000));
    const fixes = phone(truth, gpsError(seed * 43, BAD), seed), sm = new M.Smoother(), lock = new M.LiftLock(data.lifts);
    let lockedAt = null, early = false;
    fixes.forEach((f, i) => {
      const p = sm.push(f), loc = R.locate(net, p.lat, p.lon);
      const k = lock.update(Object.assign({ t: f.t, fresh: p.fresh }, p), loc, { onRunNear: !!(loc.run && loc.runDist < 20) });
      if (i < down.length + 30 && k) early = true;
      if (i >= down.length + 30 && k && k.on === 'up' && lockedAt === null) lockedAt = truth[i].at;
    });
    if (early || lockedAt === null || lockedAt > 0.15) { ok = false; why = `seed ${seed}: ${early ? 'counted as riding while skiing down' : 'picked up at ' + (lockedAt === null ? 'never' : Math.round(lockedAt * 100) + '%')}`; }
  }
  check('skiing down beside Ace Family Quad then riding it: not riding on the way down, picked up within 15% on the way up', ok, why);
}
/* skiing a run that passes under a lift must not count as riding it */
{
  let tested = 0, wrong = [];
  for (const r of data.runs) {
    if (r.len < 300 || r.diff > 1) continue;
    for (let seed = 1; seed <= 2; seed++) {
      const truth = along(r.pts, 4 + seed * 2, T0), fixes = phone(truth, gpsError(seed * 17, OPEN_SKY), seed);
      const sm = new M.Smoother(), lock = new M.LiftLock(data.lifts);
      let bad = null;
      fixes.forEach((f) => {
        const p = sm.push(f), loc = R.locate(net, p.lat, p.lon);
        const k = lock.update(Object.assign({ t: f.t }, p), loc, { onRunNear: !!(loc.run && loc.runDist < 20) });
        if (k && !bad) bad = k.lift.name;
      });
      if (bad) wrong.push(`${r.name || 'unnamed'} (${r.resort}) taken as ${bad}`);
    }
    tested++;
  }
  check(`skiing down ${tested} green and red runs never counts as riding a lift`, wrong.length === 0, wrong.slice(0, 4).join('; '));
}

/* ================================================================ 3. run name hold */
console.log('== 3. The run name stays steady through wobble, and changes when you really change run ==');
{
  const tops = ['Ace Family Quad #1', 'King Holiday Pair #1', 'Ace Gondola', 'Hanazono Hooded Lift #1'];
  let agreeRaw = 0, agreeApp = 0, flipsRaw = 0, flipsApp = 0, n = 0, slowest = 0, slowestRaw = 0;
  for (const name of tops) {
    const l = lift(name), plan = R.plan(net, l.t, [l.b], { level: 0, board: false, closedLifts: {} });
    if (!plan) continue;
    const N = data.graph.nodes, pts = [];
    plan.steps.forEach((s) => { if (s.kind === 'run' || s.kind === 'walk') s.nodes.forEach((x) => pts.push([N[x][0], N[x][1]])); });
    for (let seed = 1; seed <= 3; seed++) {
      const truth = along(pts, 7, T0), fixes = phone(truth, gpsError(seed * 23, BAD), seed);
      const sm = new M.Smoother(), hold = new M.RunHold();
      let lastRaw, lastApp, lastTruth, changedAt = -1, changedRaw = -1;
      truth.forEach((tp, i) => {
        const want = R.locate(net, tp.lat, tp.lon).run, f = fixes[i];
        const raw = R.locate(net, f.lat, f.lon).run;
        const p = sm.push(f), app = hold.update(p, R.locate(net, p.lat, p.lon));
        const nm = (r) => r ? r.name || '(unnamed)' : '-';
        if (i > 3) {
          n++;
          if (nm(raw) === nm(want)) agreeRaw++;
          if (nm(app) === nm(want)) agreeApp++;
          if (nm(raw) !== nm(lastRaw)) flipsRaw++;
          if (nm(app) !== nm(lastApp)) flipsApp++;
          if (nm(want) !== nm(lastTruth)) { changedAt = i; changedRaw = i; }
          if (changedAt >= 0 && nm(app) === nm(want)) { slowest = Math.max(slowest, i - changedAt); changedAt = -1; }
          if (changedRaw >= 0 && nm(raw) === nm(want)) { slowestRaw = Math.max(slowestRaw, i - changedRaw); changedRaw = -1; }
        }
        lastRaw = raw; lastApp = app; lastTruth = want;
      });
    }
  }
  check('the run name shown is right at least as often as with raw GPS', agreeApp >= agreeRaw, `${Math.round(agreeApp / n * 100)}% against ${Math.round(agreeRaw / n * 100)}% raw`);
  check('the run name flickers at least 60% less than with raw GPS', flipsApp <= flipsRaw * 0.4, `${flipsApp} changes against ${flipsRaw} raw`);
  // where two runs share the same strip of snow after a fork, the name can only change once they part
  check('after a real change of run, the new name shows within 8 seconds (about 55 m at 7 m/s), even on poor GPS', slowest <= 8, `slowest ${slowest} s; raw GPS got there in ${slowestRaw} s but flickered ${flipsRaw} times`);
}

/* ================================================================ 4. compass */
console.log('== 4. The compass arrow turns quickly, calmly, and the short way ==');
function turnTime(from, to, o) {
  const h = new M.Heading(); let t = 0;
  for (; t < 300; t += 16) { h.push(from, t); h.step(t); }
  const start = t; let within5 = null, within2 = null, path = [];
  for (; t < start + 3000; t += 16) {
    h.push(to, t);
    const s = h.step(t); path.push(s.h);
    const off = Math.abs(M.angDiff(s.h, to));
    if (within5 === null && off <= 5) within5 = t - start;
    if (within2 === null && off <= 2) within2 = t - start;
  }
  void o;
  return { within5, within2, path };
}
{
  const a = turnTime(0, 90);
  check('a quarter turn of the phone: the arrow is within 5 degrees in under 0.25 s', a.within5 !== null && a.within5 <= 250, a.within5 + ' ms');
  check('a quarter turn of the phone: the arrow is within 2 degrees in under 0.4 s', a.within2 !== null && a.within2 <= 400, a.within2 + ' ms');
  const w = turnTime(350, 10);
  check('turning from 350 to 10 degrees goes the short way through north', w.path.every((x) => x >= 340 || x <= 20), 'never went past south');
  // The map in "turns with you" mode, the old way: the heading smoothed by a quarter per reading, looked at every
  // 90 ms, and the map only turned when 0.22 s had passed since the last turn, in a 0.22 s glide.
  let h = 0, b = 0, lastLook = -1000, lastTurn = -1000, glide = null, oldT = null;
  for (let t = 0; t < 3000; t += 16) {
    h = h + (90 - h) * 0.25;
    if (t - lastLook > 90) { lastLook = t; if (t - lastTurn > 220 && Math.abs(h - b) > 3) { glide = { from: b, to: h, t0: t }; lastTurn = t; } }
    if (glide) { const u = Math.min(1, (t - glide.t0) / 220); b = glide.from + (glide.to - glide.from) * (1 - Math.pow(1 - u, 3)); }
    if (oldT === null && 90 - b <= 5) oldT = t;
  }
  check('in "turns with you" mode the map now follows a quarter turn faster than before', a.within5 < oldT, `now ${a.within5} ms, before ${oldT} ms to within 5 degrees`);
}
{
  const h = new M.Heading(), r = rng(5), shown = [];
  for (let t = 0; t < 5000; t += 16) { h.push(120 + r.gauss() * 2, t); const s = h.step(t); if (t > 1000) shown.push(s.h); }
  const mean = shown.reduce((a, b) => a + b, 0) / shown.length, sd = Math.sqrt(shown.reduce((a, b) => a + (b - mean) * (b - mean), 0) / shown.length);
  check('standing still with a jittery compass (2 degrees), the arrow wobbles under 1 degree', sd < 1, f1(sd) + ' degrees');
}
{
  const h = new M.Heading(); let t = 0;
  for (; t < 1000; t += 16) { h.push(90, t); h.step(t); }
  t += 800;                                                   // the phone sat still: no frames for 0.8 s
  let jump = 0, prev = h.step(t).h;
  for (let k = 0; k < 40; k++, t += 16) { h.push(180, t); const s = h.step(t); jump = Math.max(jump, Math.abs(M.angDiff(prev, s.h))); prev = s.h; }
  check('after the phone sat still, a sudden half turn still glides (never over 45 degrees in one frame)', jump <= 45, f1(jump) + ' degrees at most in one frame');
  check('...and still gets there', Math.abs(M.angDiff(prev, 180)) < 2);
}
{
  const h = new M.Heading(); let worst = 0;
  for (let t = 0; t < 4000; t += 16) { const truth = (t / 1000) * 90 % 360; h.push(truth, t); const s = h.step(t); if (t > 500) worst = Math.max(worst, Math.abs(M.angDiff(s.h, truth))); }
  check('turning steadily on the spot (90 degrees a second), the arrow keeps within 12 degrees', worst <= 12, f1(worst) + ' degrees behind at most');
}

/* 16 Dec evening (Charlie: "laggy"): with the compass on, v18 redrew the map every screen frame, because the arrow
   chased every shake of the hand. Phone makers ignore turns under a few degrees (Apple's headingFilter). */
function stillRun(make, ms) {
  const h = new M.Heading(); let changed = 0, frames = 0, prev = null, wanted = 0;
  for (let t = 0; t < ms; t += 16) {
    if (h.push(make(t), t)) wanted++;
    const s = h.step(t);
    if (t > 1000) { frames++; if (prev !== null && Math.abs(M.angDiff(prev, s.h)) > 0.05) changed++; }
    prev = s.h;
  }
  return { changed, frames, wanted, share: changed / frames };
}
{
  const r = rng(11);
  const a = stillRun(() => 120 + r.gauss() * 2, 20000);
  check('standing still with a shaky compass (2 degrees): the arrow and map move in under 2% of screen frames', a.share < 0.02, `${a.changed} of ${a.frames} frames (${(a.share * 100).toFixed(1)}%)`);
  const r2 = rng(12);
  const b = stillRun((t) => 120 + 1.2 * Math.sin(t / 1700) + 0.8 * Math.sin(t / 530) + r2.gauss() * 1.5, 20000);
  check('standing still while the hand drifts a couple of degrees: under 3% of frames', b.share < 0.03, `${b.changed} of ${b.frames} frames (${(b.share * 100).toFixed(1)}%)`);
}
{
  const small = (deg) => {
    const h = new M.Heading(), r = rng(13); let t = 0, s;
    for (; t < 1500; t += 16) { h.push(200 + r.gauss(), t); h.step(t); }
    const t0 = t;
    for (; t < t0 + 400; t += 16) { h.push(200 + deg * (t - t0) / 400 + r.gauss(), t); h.step(t); }
    for (; t < t0 + 1400; t += 16) { h.push(200 + deg + r.gauss(), t); s = h.step(t); }
    return Math.abs(M.angDiff(s.h, 200 + deg));
  };
  check('a real small turn (8 degrees) is followed: within 2.5 degrees a second after it ends', small(8) <= 2.5, small(8).toFixed(1) + ' degrees off');
  check('a small wobble (3 degrees) is ignored: the arrow stays put, never more than 5 degrees off', small(3) <= 5, small(3).toFixed(1) + ' degrees off');
}

/* ---------- 5. the way ahead at the top while navigating (17 Dec) ---------- */
{
  // a made-up way: node list in metres from a start point, turned into lat/lon
  const LAT0 = 42.86, LON0 = 140.69, KX = Math.cos(LAT0 * Math.PI / 180) * 111320, KY = 110540;
  const fake = (xy) => {
    const nodes = xy.map(([x, y]) => [LAT0 + y / KY, LON0 + x / KX, 500]);
    return { net: { data: { graph: { nodes } } }, plan: { steps: [{ nodes: nodes.map((_, i) => i) }] }, nodes };
  };
  const ride = (way, speed, noise, seed) => {          // ski along the way, a GPS reading a second
    const r = rng(seed || 5), up = new M.WayUp(), N = way.nodes, seg = [];
    for (let i = 1; i < N.length; i++) seg.push(R.dist(N[i - 1][0], N[i - 1][1], N[i][0], N[i][1]));
    const total = seg.reduce((a, b) => a + b, 0);
    const at = (d) => { for (let i = 0; i < seg.length; i++) { if (d <= seg[i]) { const u = d / seg[i]; return [N[i][0] + (N[i + 1][0] - N[i][0]) * u, N[i][1] + (N[i + 1][1] - N[i][1]) * u]; } d -= seg[i]; } return N[N.length - 1]; };
    const targets = [];
    for (let d = 0; d < total; d += speed) {
      const p = at(d), pr = R.progress(way.net, way.plan, p[0] + r.gauss() * noise / KY, p[1] + r.gauss() * noise / KX);
      up.push(pr.ahead);
      targets.push({ d, b: up.target, track: up.track });
    }
    return { turns: up.turns, targets };
  };
  // a run that zigzags down the hill (south): 40 m legs, 60 degrees either side of the fall line, 640 m in all
  const zz = [[0, 0]]; for (let i = 1; i <= 16; i++) { const a = (180 + (i % 2 ? 60 : -60)) * Math.PI / 180, q = zz[i - 1]; zz.push([q[0] + Math.sin(a) * 40, q[1] + Math.cos(a) * 40]); }
  const z = ride(fake(zz), 7, 3);
  const zOff = Math.max(...z.targets.map((x) => Math.abs(M.angDiff(x.b, 180))));
  check('a zigzag run: the map turns once at the start and then stays put', z.turns <= 1, z.turns + ' turns');
  check('a zigzag run: the way ahead stays down the hill, within 25 degrees', zOff <= 25, f1(zOff) + ' degrees at most');
  // a sharp corner: 300 m south, then 300 m east
  const c = ride(fake([[0, 0], [0, -300], [300, -300]]), 7, 3);
  const before = c.targets.filter((x) => x.d < 100), after = c.targets.filter((x) => x.d > 300 + 40);
  check('a sharp corner: south before it', before.every((x) => Math.abs(M.angDiff(x.b, 180)) <= 20), 'first 100 m');
  check('a sharp corner: east after it', after.every((x) => Math.abs(M.angDiff(x.b, 90)) <= 20), 'from 40 m past the corner');
  check('a sharp corner: one smooth turn round it (two at most), not a series of steps', c.turns >= 2 && c.turns <= 3, (c.turns - 1) + ' turns after the first');
  // standing still with GPS wobble of 5 m on a straight way: never turns after the first
  const st = { net: fake([[0, 0], [0, -500]]).net, plan: fake([[0, 0], [0, -500]]).plan };
  const sr = rng(9), su = new M.WayUp();
  for (let i = 0; i < 120; i++) su.push(R.progress(st.net, st.plan, LAT0 - 100 / KY + sr.gauss() * 5 / KY, LON0 + sr.gauss() * 5 / KX).ahead);
  const sTurns = su.turns;
  check('standing still, GPS wobbling 5 m: the map turns once and never again in 2 minutes', sTurns === 1, sTurns + ' turns');
  // a real way on the mountain: King Gondola top to the Ace Family lift
  const L = data.lifts, kg = L.find((l) => l.name === 'King Gondola'), af = L.find((l) => l.name === 'Ace Family Quad #1');
  const top = kg.pts[kg.pts.length - 1], start = R.nearestNode(net, top[0], top[1], 200);
  const plan = R.plan(net, start.node, [af.b], { level: 0 });
  if (check('a real way is found from the King Gondola top to the Ace Family lift', !!(plan && plan.steps.length))) {
    const nodes = [].concat(...plan.steps.map((s) => s.nodes)).filter((n, i, a) => i === 0 || n !== a[i - 1]);
    const real = { net, plan, nodes: nodes.map((n) => data.graph.nodes[n]) };
    // progress over a multi-step way uses the real plan, so ride the real nodes
    const rr = rng(21), ru = new M.WayUp(), N = real.nodes; let len = 0, worst = [];
    for (let i = 1; i < N.length; i++) {
      const sg = R.dist(N[i - 1][0], N[i - 1][1], N[i][0], N[i][1]); len += sg;
      for (let u = 0; u < sg; u += 7) {
        const p = [N[i - 1][0] + (N[i][0] - N[i - 1][0]) * u / sg, N[i - 1][1] + (N[i][1] - N[i - 1][1]) * u / sg];
        const pr = R.progress(net, plan, p[0] + rr.gauss() * 3 / KY, p[1] + rr.gauss() * 3 / KX);
        ru.push(pr.ahead);
        if (pr.ahead != null) worst.push(Math.abs(M.angDiff(ru.target, pr.ahead)));
      }
    }
    const rTurns = ru.turns, perKm = rTurns / (len / 1000);
    check('the real way: the map turns at most 8 times a kilometre', perKm <= 8, f1(perKm) + ' a km, ' + rTurns + ' turns over ' + Math.round(len) + ' m');
    check('the real way: the top of the map is never more than 20 degrees off the way ahead', Math.max(...worst) <= 20.01, f1(Math.max(...worst)) + ' degrees at most');
  }
  // the glide: a quarter turn arrives within 5 degrees in under a second, never jumping more than 10 degrees a frame
  const g = new M.WayUp(); let b = 0, t = 0, hit = null, jump = 0;
  for (; t < 4000; t += 16) { const s = g.step(b, 90, t); jump = Math.max(jump, Math.abs(M.angDiff(b, s.b))); b = s.b; if (hit === null && Math.abs(M.angDiff(b, 90)) <= 5) hit = t; }
  check('a quarter turn of the way glides round within 5 degrees in under 1.5 s', hit !== null && hit <= 1500, hit + ' ms');
  check('the glide never jumps more than 10 degrees in one screen frame', jump <= 10, f1(jump) + ' degrees');
  check('the glide ends exactly on the way ahead (within 4 s)', Math.abs(M.angDiff(b, 90)) < 0.01);
}

console.log(failed ? `\n${failed} of ${passed + failed} checks FAILED` : `\nAll ${passed} checks passed`);
process.exit(failed ? 1 : 0);
