/* Fake ski days for testing the recorder. Built from the real map in docs/data.json.
   One sample a second, with seeded GPS noise, so the same script and seed give the same day.

   As a module:  const { makeDay, SCENARIOS } = require('./make_track.js');
                 const day = makeDay([{ ride: 'Ace Family Quad #1' }, { ski: { toLift: 'Ace Family Quad #1' } }], { seed: 1 });
                 day.samples -> [{ t, lat, lon, acc, alt, speed }],  day.truth -> what really happened
   From a shell: node tools/make_track.js <scenario>      (no name lists them)

   Script steps:
     { ride: 'Lift name' }               ride a lift up (walks to the bottom station first if needed)
     { rideDown: 'Gondola name' }        ride a gondola down
     { ski: { toLift: 'Lift name' } }    ski the beginner way (SkiRoute.plan, level 0) to the bottom of a lift
     { ski: { toNode: 123 } }            same, to a point of the network
     { ski: { fromRun: 'Juicy Fruit', toLift: '...' } }   as the first step: start at the top of that run
     { wait: 240 }                       stand in a lift queue, shuffling forward now and then
     { rest: 1800 }                      a break indoors: no movement, poor GPS
     { wander: 600 }                     walk about slowly near where you are
     { walk: [lat, lon] }                walk straight to a spot
   A ride can carry  stopFor: 120  (the lift stands still that long halfway up)
   Any step can carry  dropout: 45  (no samples for 45 s in its middle)
   and stopsEvery: metres (ski only, default 250, 0 for none). */
'use strict';
const path = require('path');
const fs = require('fs');
const R = require(path.join(__dirname, '..', 'docs', 'route.js'));

let DATA = null, NET = null;
function loadData() {
  if (!DATA) {
    DATA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'data.json'), 'utf8'));
    NET = R.prepare(DATA);
  }
  return { data: DATA, net: NET };
}

/* ---------- seeded randomness ---------- */
function rng(seed) {
  let a = (seed >>> 0) || 1;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let spare = null;
  next.gauss = () => {
    if (spare !== null) { const s = spare; spare = null; return s; }
    let u = 0, v = 0;
    while (u === 0) u = next();
    v = next();
    const m = Math.sqrt(-2 * Math.log(u));
    spare = m * Math.sin(2 * Math.PI * v);
    return m * Math.cos(2 * Math.PI * v);
  };
  next.range = (lo, hi) => lo + (hi - lo) * next();
  return next;
}

/* A slowly wandering error: each call moves it one second on. */
function drift(rand, sd, tau) {
  const k = Math.exp(-1 / tau), q = sd * Math.sqrt(1 - k * k);
  let x = rand.gauss() * sd;
  return () => (x = x * k + q * rand.gauss());
}

const M_LAT = 110540;
const mLon = (lat) => Math.cos(lat * Math.PI / 180) * 111320;

/* A line of [lat, lon, ele] points, with metres along it. */
function line(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + R.dist(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
  return { pts, cum, len: cum[cum.length - 1] };
}
function at(L, s) {
  if (s <= 0) return { lat: L.pts[0][0], lon: L.pts[0][1], ele: L.pts[0][2], dir: dirOf(L, 0) };
  if (s >= L.len) { const p = L.pts[L.pts.length - 1]; return { lat: p[0], lon: p[1], ele: p[2], dir: dirOf(L, L.pts.length - 2) }; }
  let lo = 0, hi = L.cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (L.cum[m] <= s) lo = m; else hi = m; }
  const a = L.pts[lo], b = L.pts[hi], f = (s - L.cum[lo]) / ((L.cum[hi] - L.cum[lo]) || 1);
  return { lat: a[0] + f * (b[0] - a[0]), lon: a[1] + f * (b[1] - a[1]), ele: a[2] + f * (b[2] - a[2]), dir: dirOf(L, lo) };
}
function dirOf(L, i) {
  i = Math.max(0, Math.min(L.pts.length - 2, i));
  const a = L.pts[i], b = L.pts[i + 1] || a;
  const dx = (b[1] - a[1]) * mLon(a[0]), dy = (b[0] - a[0]) * M_LAT, n = Math.hypot(dx, dy) || 1;
  return [dx / n, dy / n];
}

/* Height lost on the way down, ignoring bumps smaller than the band. */
function descent(eles, band) {
  let hi = null, lo = null, down = false, sum = 0;
  for (const e of eles) {
    if (hi === null) { hi = lo = e; continue; }
    if (!down) {
      if (e > hi) hi = e;
      else if (e < hi - band) { down = true; lo = e; }
    } else if (e < lo) lo = e;
    else if (e > lo + band) { sum += hi - lo; down = false; hi = e; }
  }
  if (down) sum += hi - lo;
  return sum;
}

function makeDay(script, opts) {
  opts = opts || {};
  const { data, net } = opts.data ? { data: opts.data, net: R.prepare(opts.data) } : loadData();
  const N = data.graph.nodes;
  const rand = rng(opts.seed === undefined ? 1 : opts.seed);
  const noisy = opts.noise !== false;
  const giveSpeed = opts.speed !== false, giveAlt = opts.alt !== false, spikes = opts.spikes !== false && noisy;
  const level = opts.level || 0;
  const liftByName = (name) => {
    const l = data.lifts.find((x) => x.name === name);
    if (!l) throw new Error('make_track: no lift called ' + name);
    return l;
  };

  // GPS error: sideways drift per axis, a reported accuracy that wanders between 3 and 10 m, a worse height
  const accW = drift(rand, 1.6, 120), ex = drift(rand, 1, 12), ey = drift(rand, 1, 12);
  // height: a slow offset, a quicker wobble and a little jitter (opts.altNoise scales it, 1 by default)
  const altK = opts.altNoise === undefined ? 1 : opts.altNoise;
  const altSlow = drift(rand, 6, 600), altMid = drift(rand, 3, 30);
  let indoor = 0, cabin = 0;
  const cabinK = opts.cabin || 1;     // how much worse the fix is inside a gondola cabin

  let t = opts.start === undefined ? Date.UTC(2026, 11, 16, 0, 30) : opts.start;
  const samples = [];
  const segs = [];          // truth, one per run, lift or still stretch
  const marks = [];         // when each script step began and ended
  let lat, lon, ele, node = null;

  function place(p) { lat = p[0]; lon = p[1]; ele = p[2]; }

  function emit(v) {
    // v: the true speed over the last second
    let accTrue = Math.min(10, Math.max(3, 6 + accW()));
    let e1 = ex(), e2 = ey();
    let k = accTrue / 2;
    if (indoor) { accTrue = 15 + 25 * rand(); k = 10; }
    else if (cabin && cabinK !== 1) { accTrue *= cabinK; k *= cabinK; }
    const s = { t, lat, lon, acc: Math.round(accTrue), alt: null, speed: null };
    if (noisy) {
      s.lat = lat + e2 * k / M_LAT;
      s.lon = lon + e1 * k / mLon(lat);
    }
    if (giveAlt) s.alt = Math.round((ele + (noisy ? altK * (altSlow() + altMid() + rand.gauss() * 1.5) : 0)) * 10) / 10;
    if (giveSpeed) {
      let sp = v + (noisy ? rand.gauss() * 0.3 : 0);
      if (spikes && rand() < 1 / 500) sp += rand.range(8, 20);
      s.speed = Math.max(0, Math.round(sp * 100) / 100);
    }
    s.lat = Math.round(s.lat * 1e7) / 1e7; s.lon = Math.round(s.lon * 1e7) / 1e7;
    samples.push(s);
    t += 1000;
  }

  function seg(type, name, extra) {
    const g = Object.assign({ type, name, start: t, end: t, distance: 0, eles: [ele], top: 0 }, extra || {});
    segs.push(g);
    return g;
  }

  /* Move along a line, one second at a time. speedAt(s, v) gives the wanted speed at metres s. */
  function travel(L, speedAt, opt) {
    const g = opt.seg, wig = opt.wiggle || 0, wl = opt.wave || 60, acc = opt.accel || 0.8, dec = opt.decel || 1.5;
    let s = 0, v = opt.v0 || 0, stopLeft = 0, halted = false;
    let nextStop = opt.stopsEvery ? opt.stopsEvery * rand.range(0.5, 1.5) : Infinity;
    const off = (x) => wig * Math.sin(2 * Math.PI * x / wl) * Math.min(1, x / 20, Math.max(0, (L.len - x) / 20));
    const where = (x) => {
      const p = at(L, x), o = off(x);
      if (!o) return [p.lat, p.lon, p.ele];
      // sideways from the way the line runs over 20 m, so corners in the line do not make jumps
      const a = at(L, Math.max(0, x - 10)), b = at(L, Math.min(L.len, x + 10));
      const dx = (b.lon - a.lon) * mLon(p.lat), dy = (b.lat - a.lat) * M_LAT, n = Math.hypot(dx, dy) || 1;
      return [p.lat + (-dx / n * o) / M_LAT, p.lon + (dy / n * o) / mLon(p.lat), p.ele];
    };
    let guard = 0;
    while (s < L.len - 0.01 && guard++ < 100000) {
      let want;
      if (opt.halt && !halted && s >= opt.halt.at) { halted = true; stopLeft = opt.halt.secs; v = Math.min(v, 0.5); }   // the lift stops
      if (stopLeft > 0) { want = 0; stopLeft--; }
      else want = speedAt(s, v);
      if (s >= nextStop && stopLeft === 0 && v < 0.3) {   // we have come to a halt: stand a while
        stopLeft = Math.round(rand.range(4, 15));
        nextStop = s + opt.stopsEvery * rand.range(0.5, 1.5);
        want = 0;
      } else if (s >= nextStop - 0.5 * v * v / dec - v && stopLeft === 0) want = 0;   // slow down for a stop
      // ease in to the end
      want = Math.min(want, Math.sqrt(2 * dec * Math.max(0, L.len - s)) + (opt.endSpeed || 0));
      const nv = want > v ? Math.min(want, v + acc) : Math.max(want, v - dec);
      // the speed is along the skier's own curvy path, so the line underneath is covered a little slower
      let ds = (v + nv) / 2, k = 1;
      if (wig && ds > 0) {
        const p1 = where(s), p2 = where(Math.min(L.len, s + 0.5));
        k = Math.max(1, R.dist(p1[0], p1[1], p2[0], p2[1]) / Math.max(1e-6, Math.min(0.5, L.len - s)));
        ds /= k;
      }
      v = nv;
      const s2 = Math.min(L.len, s + ds);
      const b = where(s2);
      // the true ground covered this second (corners in the map line would make a straight chord jumpy)
      const step = (s2 - s) * k;
      s = s2;
      place(b);
      emit(step);
      if (g) { g.distance += step; g.eles.push(ele); if (step > g.top) g.top = step; g.end = t; }
      if (ds < 0.01 && want === 0 && stopLeft === 0 && s < L.len - 0.01 && !(s >= nextStop - 1)) {
        // stuck at zero with nothing asking us to stop: nudge on
        v = 0.5;
      }
    }
  }

  function stand(secs, creep, g) {
    // creep: metres a person shuffles forward now and then (a queue)
    const d = dirOf(line([[lat, lon, ele], [lat + 0.0001, lon + 0.0001, ele]]), 0);
    for (let i = 0; i < secs; i++) {
      let v = 0;
      if (creep && rand() < 1 / 20) {
        v = rand.range(0.5, 1.2);
        lat += d[1] * v / M_LAT; lon += d[0] * v / mLon(lat);
      }
      emit(v);
      if (g) { g.eles.push(ele); g.end = t; }
    }
  }

  function walkTo(p) {
    const d = R.dist(lat, lon, p[0], p[1]);
    if (d < 3) return;
    const L = line([[lat, lon, ele], [p[0], p[1], p.length > 2 ? p[2] : ele]]);
    const g = seg('walk', '');
    travel(L, () => rand.range(0.9, 1.3), { seg: g, accel: 0.5, decel: 1 });
  }

  function rideLift(l, down, stopFor) {
    // height along the cable: straight between the two stations
    const L0 = line(l.pts.map((p) => [p[0], p[1], 0]));
    L0.pts.forEach((p, i) => { p[2] = l.bottomEle + (l.topEle - l.bottomEle) * (L0.cum[i] / (L0.len || 1)); });
    const L = down ? line(L0.pts.slice().reverse()) : L0;
    walkTo(L.pts[0]);
    const v = l.len / (l.minutes * 60);
    const g = seg('lift', l.name, { liftId: String(l.id), dir: down ? 'down' : 'up' });
    cabin = l.type === 'gondola' || l.type === 'mixed_lift' ? 1 : 0;
    travel(L, () => v * (1 + (noisy ? rand.gauss() * 0.02 : 0)), {
      seg: g, accel: Math.max(1, v / 2), decel: Math.max(1, v / 2), endSpeed: 0,
      halt: stopFor ? { at: L.len * 0.45, secs: stopFor } : null
    });
    cabin = 0;
    node = down ? l.b : l.t;
    // step off and get ready
    stand(4, false, null);
  }

  function nodeNear() {
    if (node !== null && R.dist(lat, lon, N[node][0], N[node][1]) < 30) return node;
    const nn = R.nearestNode(net, lat, lon, 400);
    if (!nn) throw new Error('make_track: not near the network');
    return nn.node;
  }

  function ski(to, step) {
    const from = nodeNear();
    const goals = to.toLift ? [liftByName(to.toLift).b] : [to.toNode];
    const res = R.plan(net, from, goals, { level: step.level !== undefined ? step.level : level, board: opts.sport === 'board' });
    if (!res) throw new Error('make_track: no way to ' + JSON.stringify(to));
    walkTo(N[from]);
    let g = null;
    const top = rand.range(6.5, 9);      // this person's fastest on this leg
    for (const st of res.steps) {
      if (st.kind === 'up' || st.kind === 'down') {
        g = null;
        rideLift(data.lifts[st.lift], st.kind === 'down');
        continue;
      }
      const L = line(st.nodes.map((k) => N[k]));
      if (st.kind === 'walk') {
        travel(L, () => 1.1, { seg: null, accel: 0.5, decel: 1 });
        continue;
      }
      if (!g) g = seg('run', st.name, { names: [] });
      if (g.names.indexOf(st.name) < 0) g.names.push(st.name);
      const vary = drift(rand, 0.12, 20);
      const speedAt = (s) => {
        const a = at(L, s), b = at(L, Math.min(L.len, s + 30));
        const drop = a.ele - b.ele, run = Math.max(1, Math.min(30, L.len - s));
        const deg = Math.atan2(drop, run) * 180 / Math.PI;
        const base = deg < 2 ? 3 : 2.6 + 0.5 * deg;
        return Math.max(3, Math.min(top, base * (1 + vary())));
      };
      travel(L, speedAt, { seg: g, wiggle: 4, wave: 60, stopsEvery: step.stopsEvery === undefined ? 250 : step.stopsEvery, accel: 0.8, decel: 1.5, endSpeed: 2 });
    }
    node = res.path.end;
    // come to a stop at the end
    for (let i = 0; i < 3; i++) emit(0);
    return res;
  }

  // where the day starts
  const first = script[0] || {};
  if (opts.at) place(opts.at);
  else if (first.ride) { const l = liftByName(first.ride); node = l.b; place(N[l.b]); }
  else if (first.rideDown) { const l = liftByName(first.rideDown); node = l.t; place(N[l.t]); }
  else if (first.ski && first.ski.fromLift) { const l = liftByName(first.ski.fromLift); node = l.t; place(N[l.t]); }
  else if (first.ski && first.ski.fromRun) {
    const r = data.runs.find((x) => x.name === first.ski.fromRun);
    if (!r) throw new Error('make_track: no run called ' + first.ski.fromRun);
    node = R.nearestNode(net, r.pts[0][0], r.pts[0][1], 200).node; place(N[node]);
  }
  else { const l = liftByName('Ace Family Quad #1'); node = l.b; place(N[l.b]); }
  // a few still seconds to begin with
  stand(5, false, null);

  script.forEach((st, i) => {
    const i0 = samples.length, t0 = t;
    if (st.ride) rideLift(liftByName(st.ride), false, st.stopFor);
    else if (st.rideDown) rideLift(liftByName(st.rideDown), true, st.stopFor);
    else if (st.ski) ski(st.ski, st);
    else if (st.wait) stand(st.wait, true, seg('still', 'queue'));
    else if (st.rest) { indoor = 1; stand(st.rest, false, seg('still', 'rest')); indoor = 0; }
    else if (st.wander) {
      const home = [lat, lon], g = seg('walk', 'wander');
      let head = rand() * 2 * Math.PI, end = t + st.wander * 1000;
      while (t < end) {
        let v = rand() < 0.25 ? 0 : rand.range(0.6, 1.4);
        const back = R.dist(lat, lon, home[0], home[1]) > 40;
        if (back) head = Math.atan2((home[1] - lon) * mLon(lat), (home[0] - lat) * M_LAT) ;
        else head += rand.gauss() * 0.6;
        const n = Math.round(rand.range(3, 10));
        for (let k = 0; k < n && t < end; k++) {
          lat += Math.cos(head) * v / M_LAT; lon += Math.sin(head) * v / mLon(lat);
          emit(v); g.distance += v; g.end = t;
        }
      }
    } else if (st.walk) walkTo(st.walk);
    else throw new Error('make_track: unknown step ' + JSON.stringify(st));
    marks.push({ i, step: st, start: t0, end: t, from: i0, to: samples.length });
    if (st.dropout) {
      const mid = (t0 + t) / 2, half = st.dropout * 500;
      for (let k = samples.length - 1; k >= i0; k--) if (samples[k].t >= mid - half && samples[k].t < mid + half) samples.splice(k, 1);
    }
  });
  stand(5, false, null);

  // the truth, worked out from what really happened
  // a run is skiing between lifts: two ski legs with only a short stop between them are one run
  const runs = [];
  let lastRun = null;
  segs.forEach((g) => {
    if (g.type === 'lift' || (g.type === 'still' && g.end - g.start >= 240000)) lastRun = null;
    if (g.type !== 'run') return;
    if (lastRun && g.start - lastRun.end < 240000) {
      lastRun.distance += g.distance; lastRun.eles = lastRun.eles.concat(g.eles); lastRun.end = g.end;
      lastRun.top = Math.max(lastRun.top, g.top);
      g.names.forEach((n) => { if (lastRun.names.indexOf(n) < 0) lastRun.names.push(n); });
      return;
    }
    lastRun = Object.assign({}, g, { names: g.names.slice() });
    runs.push(lastRun);
  });
  for (let k = runs.length - 1; k >= 0; k--) if (runs[k].distance <= 50) runs.splice(k, 1);
  const lifts = segs.filter((g) => g.type === 'lift');
  const truth = {
    runs: runs.length,
    lifts: lifts.length,
    vertical: Math.round(runs.reduce((a, g) => a + descent(g.eles, 3), 0)),
    distance: Math.round(runs.reduce((a, g) => a + g.distance, 0)),
    topSpeed: Math.round(runs.reduce((a, g) => Math.max(a, g.top), 0) * 100) / 100,
    duration: samples.length ? samples[samples.length - 1].t - samples[0].t : 0,
    runList: runs.map((g) => ({ names: g.names, start: g.start, end: g.end, distance: Math.round(g.distance), vertical: Math.round(descent(g.eles, 3)), topSpeed: Math.round(g.top * 100) / 100 })),
    liftList: lifts.map((g) => ({ name: g.name, liftId: g.liftId, dir: g.dir, start: g.start, end: g.end }))
  };
  return { samples, truth, marks, start: samples.length ? samples[0].t : t, end: t };
}

/* Days the tests and the command line share. */
const SCENARIOS = {
  lap: { about: 'one clean lap: Ace Family Quad up, Family down', script: [{ ride: 'Ace Family Quad #1' }, { ski: { toLift: 'Ace Family Quad #1' } }] },
  laps3: {
    about: 'three laps with a 30 minute lunch',
    script: [
      { ride: 'Ace Family Quad #1' }, { ski: { toLift: 'Ace Family Quad #1' } }, { wait: 90 },
      { ride: 'Ace Family Quad #1' }, { ski: { toLift: 'Ace Family Quad #1' } },
      { rest: 1800 },
      { wait: 120 }, { ride: 'Ace Family Quad #1' }, { ski: { toLift: 'Ace Family Quad #1' } }
    ]
  },
  gondola: { about: 'Ace Gondola up, the green way down', script: [{ ride: 'Ace Gondola' }, { ski: { toLift: 'Ace Gondola' } }] },
  rideDown: { about: 'King Gondola up, look around, ride it back down', script: [{ ride: 'King Gondola' }, { wait: 120 }, { rideDown: 'King Gondola' }] },
  queue: { about: 'a 6 minute queue, then a lap', script: [{ wait: 360 }, { ride: 'Ace Family Quad #1' }, { ski: { toLift: 'Ace Family Quad #1' } }] },
  wander: { about: 'walking about the base for 10 minutes', script: [{ wander: 600 }] },
  liftStops: { about: 'the chair stops for 3 minutes halfway up', script: [{ ride: 'Ace Family Quad #1', stopFor: 180 }, { ski: { toLift: 'Ace Family Quad #1' } }] },
  twoLifts: { about: 'gondola, then straight onto the next chair, then the long green way down', script: [{ ride: 'Ace Gondola' }, { ride: 'Ace Quad Lift #3' }, { ski: { toLift: 'Ace Gondola' } }] },
  underKing: { about: 'King Holiday Pair, then Boyo, a green run right under the King Gondola', script: [{ ride: 'King Holiday Pair #1' }, { ski: { toLift: 'King Holiday Pair #1' } }] },
  underHanazono: { about: 'Juicy Fruit, a green run under the Hanazono Symphony Gondola', script: [{ ski: { fromRun: 'Juicy Fruit', toLift: 'Hanazono Symphony Gondola' } }, { wait: 60 }] },
  underVillage: { about: 'Village Express, then the green way down beside its line', script: [{ ride: 'Village Express' }, { ski: { toLift: 'Village Express' } }] },
  dropRun: { about: 'a 45 s gap in the middle of the run', script: [{ ride: 'Ace Family Quad #1' }, { ski: { toLift: 'Ace Family Quad #1' }, dropout: 45 }] },
  dropLift: { about: 'a 45 s gap in the middle of the lift', script: [{ ride: 'Ace Family Quad #1', dropout: 45 }, { ski: { toLift: 'Ace Family Quad #1' } }] },
  day6h: {
    about: 'a 6 hour day: laps, gondola, lunch',
    script: (() => {
      const s = [];
      for (let i = 0; i < 6; i++) s.push({ wait: 120 }, { ride: 'Ace Family Quad #1' }, { ski: { toLift: 'Ace Family Quad #1' } });
      s.push({ ski: { toLift: 'Ace Gondola' } }, { wait: 300 }, { ride: 'Ace Gondola' }, { ski: { toLift: 'Ace Gondola' } });
      s.push({ rest: 3600 });
      for (let i = 0; i < 2; i++) s.push({ wait: 240 }, { ride: 'Ace Gondola' }, { ski: { toLift: 'Ace Gondola' } });
      s.push({ ski: { toLift: 'Ace Family Quad #1' } });
      for (let i = 0; i < 5; i++) s.push({ wait: 180 }, { ride: 'Ace Family Quad #1' }, { ski: { toLift: 'Ace Family Quad #1' } });
      s.push({ rest: 1200 }, { wander: 600 });
      for (let i = 0; i < 6; i++) s.push({ wait: 200 }, { ride: 'Ace Family Quad #1' }, { ski: { toLift: 'Ace Family Quad #1' } });
      return s;
    })()
  }
};

module.exports = { makeDay, SCENARIOS, descent, rng };

if (require.main === module) {
  const name = process.argv[2];
  if (!name || !SCENARIOS[name]) {
    console.log('Usage: node tools/make_track.js <scenario> [seed]\n');
    Object.keys(SCENARIOS).forEach((k) => console.log('  ' + k.padEnd(15) + SCENARIOS[k].about));
    process.exit(name ? 1 : 0);
  }
  const seed = Number(process.argv[3] || 1);
  const day = makeDay(SCENARIOS[name].script, { seed });
  const T = day.truth;
  console.log(`${name}: ${SCENARIOS[name].about} (seed ${seed})`);
  console.log(`  ${day.samples.length} samples over ${(T.duration / 60000).toFixed(1)} min`);
  console.log(`  truth: ${T.runs} runs, ${T.lifts} lifts, ${T.vertical} m down, ${T.distance} m on runs, top ${T.topSpeed} m/s (${(T.topSpeed * 3.6).toFixed(0)} km/h)`);
  T.liftList.forEach((l) => console.log(`    lift ${l.name} ${l.dir}, ${Math.round((l.end - l.start) / 1000)} s`));
  T.runList.forEach((r) => console.log(`    run ${r.names.join(' > ')}: ${r.distance} m, ${r.vertical} m down, top ${r.topSpeed} m/s`));
  try {
    const S = require(path.join(__dirname, '..', 'docs', 'js', 'record-core.js'));
    const { data, net } = loadData();
    const rec = S.create({ lifts: data.lifts, runs: data.runs, locate: (a, b) => R.locate(net, a, b) });
    rec.start(day.samples[0].t);
    day.samples.forEach((s) => rec.add(s));
    rec.stop(day.end);
    const X = rec.totals();
    console.log(`  recorder: ${X.runs} runs, ${X.lifts} lifts, ${Math.round(X.vertical)} m down, ${Math.round(X.distance)} m on runs, top ${X.topSpeed} m/s`);
    rec.segments().forEach((g) => console.log(`    ${g.type.padEnd(4)} ${new Date(g.start).toISOString().slice(11, 19)}-${new Date(g.end).toISOString().slice(11, 19)} ${g.name || ''} ${g.type === 'run' ? Math.round(g.distance) + ' m, ' + Math.round(g.vertical) + ' m down' : ''}`));
  } catch (e) {
    console.log('  (recorder not run: ' + e.message + ')');
  }
}
