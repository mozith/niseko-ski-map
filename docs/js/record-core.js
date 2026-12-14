/* The day recorder: turns a stream of phone positions into lifts, runs and totals.
   No screen code in here, so the same file runs in the phone and in the tests.
   Time comes only from the samples and the t arguments, never from the clock. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SkiRecord = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '1.1.0';
  var FORMAT = 1;            // the shape of a saved day
  var RAD = Math.PI / 180;

  /* Every number the detection leans on, in one place. Metres, seconds, m/s unless it says ms. */
  var P = {
    ACC_MAX: 100,            // a fix worse than this is no fix
    V_INSANE: 45,            // a hop faster than this is a GPS jump
    GAP: 8,                  // no samples for this long is a gap
    TAU_POS: 2,              // smoothing of position, height, speed
    TAU_ALT: 4,
    TAU_SPD: 1.5,
    POS_WIN: 4,              // speed from positions is taken over this long
    V_MOVE: 1.8,             // slower than this is standing or walking
    V_START: 2.5,            // a run can only begin above this
    RUN_MIN_MOVE: 6,         // a run needs this much moving time,
    RUN_MIN_DIST: 30,        // this much ground,
    RUN_MIN_DIST_NOALT: 60,  // (more when the phone gives no height)
    VHYST: 8,                // and this much drop. Also the dead band for counting vertical.
    SETTLE: 8000,            // ms after stopping that height may still settle
    RUN_SPLIT: 300000,       // ms standing still that ends a run
    PROTO_DROP: 20000,       // ms standing still that forgets a run that never got going
    SHOW_IDLE: 45000,        // ms standing still before the screen says "idle" inside a run
    MIN_IDLE: 15000,         // shorter idle stretches are not listed
    NAME_EVERY: 12,          // ask "which run is this" every so many metres
    NAME_REACH: 45,
    NAME_MIN: 50,            // a run name counts once you have skied this far on it in one go
    DIFF_MIN: 80,            // a harder level counts once you have skied this far on it in one go
    ANCHOR: 40,              // a run that starts or ends this close to a lift station takes its height from the map,
    ANCHOR_RUN: 25,          // or this close to the top or bottom of a mapped run
    CORR: 35,                // how close to a lift line counts as "on it"
    CORR_RIDE: 55,           // wider once we know you are riding
    CP: 5000,                // ms between checks of progress along a lift
    BAND_LO: 0.55,           // lift-like speed, as a share of the lift's own speed
    BAND_HI: 2.2,
    DOWN_EVEN: 1.6,          // riding down: fastest and slowest check may differ by this much
    DOWN_SD: 0.1,            // riding down: speed may wobble this share of the lift's speed (or 0.35 m/s)
    DOWN_WEAVE: 1.1,         // riding down: path may be this much longer than the line
    DOWN_CROSS: 9,           // riding down: on average this close to the line (more with a poor fix)
    DOWN_WOBBLE: 5,          // riding down: and this steady sideways
    STALL_MAX: 90000,        // ms a lift may stand still before we are sure it is one
    LIFT_STALL: 600000,      // ms a lift may stand still once we are sure
    KEEP_RUN: 6,             // spacing of saved track points
    KEEP_IDLE: 15,
    KEEP_LIFT: 30,
    HIST: 40000              // ms of recent samples kept, to replay the start of a run once a lift ride is found to have ended
  };

  function num(x) { return typeof x === 'number' && isFinite(x); }
  function r1(x) { return Math.round(x * 10) / 10; }
  function r2(x) { return Math.round(x * 100) / 100; }
  function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }

  function dist(aLat, aLon, bLat, bLon) {
    var la = (aLat + bLat) / 2 * RAD;
    var dx = (bLon - aLon) * Math.cos(la) * 111320;
    var dy = (bLat - aLat) * 110540;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function median(a) {
    var b = a.slice().sort(function (x, y) { return x - y; });
    var n = b.length;
    return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2;
  }

  /* Nearest point on a line of points. Answers land in LN_D (metres off) and LN_A (metres along). */
  var LN_D = 0, LN_A = 0;
  function onLine(pts, cum, lat, lon) {
    var kx = Math.cos(lat * RAD) * 111320, ky = 110540, best = 1e18, along = 0;
    for (var i = 0; i + 1 < pts.length; i++) {
      var a = pts[i], b = pts[i + 1];
      var px = (lon - a[1]) * kx, py = (lat - a[0]) * ky;
      var vx = (b[1] - a[1]) * kx, vy = (b[0] - a[0]) * ky;
      var l2 = vx * vx + vy * vy, u = l2 > 0 ? (px * vx + py * vy) / l2 : 0;
      if (u < 0) u = 0; else if (u > 1) u = 1;
      var dx = px - u * vx, dy = py - u * vy, d2 = dx * dx + dy * dy;
      if (d2 < best) { best = d2; along = cum[i] + u * (cum[i + 1] - cum[i]); }
    }
    LN_D = Math.sqrt(best); LN_A = along;
  }

  function lengths(pts) {
    var cum = [0], len = 0;
    for (var k = 1; k < pts.length; k++) {
      len += dist(pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1]);
      cum.push(len);
    }
    return cum;
  }

  var DOWN_TYPES = { gondola: 1, mixed_lift: 1, cable_car: 1, funicular: 1 };

  function prepLift(l, i) {
    var pts = l.pts || [], cum = lengths(pts), len = cum[cum.length - 1] || 0;
    var box = [90, 180, -90, -180];
    pts.forEach(function (p) {
      if (p[0] < box[0]) box[0] = p[0]; if (p[1] < box[1]) box[1] = p[1];
      if (p[0] > box[2]) box[2] = p[0]; if (p[1] > box[3]) box[3] = p[1];
    });
    var secs = num(l.minutes) && l.minutes > 0 ? l.minutes * 60 : len / 2.5;
    var v = clamp(len > 0 && secs > 0 ? len / secs : 2.5, 0.4, 8);
    var ride = len / v;
    return {
      id: String(l.id), name: l.name || 'Lift', pts: pts, cum: cum, len: len, v: v,
      rise: num(l.topEle) && num(l.bottomEle) ? l.topEle - l.bottomEle : null,
      bottom: num(l.bottomEle) ? l.bottomEle : null,
      canDown: l.down === true || DOWN_TYPES[l.type] === 1,
      box: [box[0] - 0.0009, box[1] - 0.0013, box[2] + 0.0009, box[3] + 0.0013],
      upT: clamp(0.4 * ride, 10, 20), upL: Math.min(60, 0.5 * len),
      dnT: clamp(0.5 * ride, 20, 60), dnL: Math.min(250, 0.5 * len),
      endZone: Math.max(25, 0.06 * len)
    };
  }

  /* A coarse grid over the run lines, so "nearest run" is a look in one cell, not a scan of every run. */
  var CELL_LAT = 0.001, CELL_LON = 0.0014;
  function cellKey(iy, ix) { return (iy + 200000) * 1000000 + (ix + 300000); }
  function buildGrid(runs) {
    var cells = new Map(), cums = [];
    runs.forEach(function (r, ri) {
      var pts = r.pts || [];
      cums.push(lengths(pts));
      for (var k = 0; k + 1 < pts.length; k++) {
        var a = pts[k], b = pts[k + 1];
        var y0 = Math.floor((Math.min(a[0], b[0]) - 0.0005) / CELL_LAT), y1 = Math.floor((Math.max(a[0], b[0]) + 0.0005) / CELL_LAT);
        var x0 = Math.floor((Math.min(a[1], b[1]) - 0.0007) / CELL_LON), x1 = Math.floor((Math.max(a[1], b[1]) + 0.0007) / CELL_LON);
        for (var y = y0; y <= y1; y++) for (var x = x0; x <= x1; x++) {
          var key = cellKey(y, x), list = cells.get(key);
          if (!list) { list = []; cells.set(key, list); }
          if (list[list.length - 1] !== ri) list.push(ri);
        }
      }
    });
    return { cells: cells, cums: cums };
  }

  /* ---------- the saved track: small whole numbers, each point as a step from the one before ---------- */

  function packTrack(track) {
    var d = [], pl = 0, po = 0, pt = 0, pa = 0;
    for (var i = 0; i < track.length; i++) {
      var p = track[i], la = Math.round(p[0] * 1e6), lo = Math.round(p[1] * 1e6);
      var al = p[3] === null ? null : Math.round(p[3] * 10);
      d.push(la - pl, lo - po, p[2] - pt, al === null ? null : al - pa, Math.round(p[4] * 10));
      pl = la; po = lo; pt = p[2];
      if (al !== null) pa = al;
    }
    return { n: track.length, d: d };
  }

  function unpackTrack(packed) {
    var out = [], d = (packed && packed.d) || [], la = 0, lo = 0, t = 0, al = 0;
    for (var i = 0; i + 4 < d.length; i += 5) {
      la += d[i]; lo += d[i + 1]; t += d[i + 2];
      var alt = null;
      if (d[i + 3] !== null) { al += d[i + 3]; alt = al / 10; }
      out.push([la / 1e6, lo / 1e6, t, alt, d[i + 4] / 10]);
    }
    return out;
  }

  /* ---------- one recorder ---------- */

  function freshState(sport) {
    return {
      sport: sport === 'board' ? 'board' : 'ski',
      status: 'idle',        // what the person asked for
      windows: [],           // [start, end or null] for each stretch of recording
      pend: [],              // start, pause, resume, stop not yet reached by the samples
      now: null,             // latest time we have heard of
      eng: 'off',            // where the samples have got to: off, on, paused, done
      fresh: true, lastT: null, rLat: 0, rLon: 0, rej: 0,
      lat: 0, lon: 0, alt: null, altBad: 0, altGuess: false, sp: 0, hasSpd: false,
      ring: [], ring2: [], med: [], aLat: 0, aLon: 0, hist: [], pk: 0,
      mode: 'idle', cur: null, proto: null, cands: [],
      segs: [], track: [], kT: 0, kLat: 0, kLon: 0,
      tot: { runs: 0, lifts: 0, vert: 0, dist: 0, top: 0, move: 0, runT: 0, liftT: 0, tall: 0, long: 0 },
      minAlt: null, maxAlt: null
    };
  }

  function build(opts, saved) {
    var lifts = (opts.lifts || []).map(prepLift);
    var liftAt = {};
    lifts.forEach(function (L, i) { liftAt[L.id] = i; });
    var runs = opts.runs || [];
    var grid = runs.length ? buildGrid(runs) : null;
    // places with a known height (lift stations, the ends of runs), to pin down the phone's height drift
    var stations = [];
    (opts.lifts || []).forEach(function (l) {
      var pts = l.pts || [];
      if (!pts.length) return;
      if (num(l.bottomEle)) stations.push([pts[0][0], pts[0][1], l.bottomEle, P.ANCHOR]);
      if (num(l.topEle)) stations.push([pts[pts.length - 1][0], pts[pts.length - 1][1], l.topEle, P.ANCHOR]);
    });
    runs.forEach(function (r) {
      var pts = r.pts || [];
      if (pts.length < 2) return;
      if (num(r.top)) stations.push([pts[0][0], pts[0][1], r.top, P.ANCHOR_RUN]);
      if (num(r.bottom)) stations.push([pts[pts.length - 1][0], pts[pts.length - 1][1], r.bottom, P.ANCHOR_RUN]);
    });
    function stationEle(lat, lon) {
      var best = 2, ele = null;
      for (var i = 0; i < stations.length; i++) {
        var st = stations[i];
        if (Math.abs(st[0] - lat) > 0.0005 || Math.abs(st[1] - lon) > 0.0007) continue;
        var d = dist(lat, lon, st[0], st[1]) / st[3];
        if (d <= 1 && d < best) { best = d; ele = st[2]; }
      }
      return ele;
    }
    var locate = typeof opts.locate === 'function' ? opts.locate : null;
    var S = saved || freshState(opts.sport);
    if (saved && opts.sport) S.sport = opts.sport === 'board' ? 'board' : 'ski';

    /* --- which run is under this point --- */

    var NR_I = -1, NR_D = 0, NR_F = 0;
    function nearRun(lat, lon) {
      NR_I = -1; NR_D = 1e9;
      if (!grid) return false;
      var list = grid.cells.get(cellKey(Math.floor(lat / CELL_LAT), Math.floor(lon / CELL_LON)));
      if (!list) return false;
      for (var k = 0; k < list.length; k++) {
        var cum = grid.cums[list[k]];
        onLine(runs[list[k]].pts, cum, lat, lon);
        if (LN_D < NR_D) { NR_D = LN_D; NR_I = list[k]; NR_F = cum[cum.length - 1] > 0 ? LN_A / cum[cum.length - 1] : 0; }
      }
      return NR_I >= 0;
    }

    var WR_NAME = '', WR_DIFF = null, WR_NEAR = false;
    function whichRun(lat, lon) {
      WR_NAME = ''; WR_DIFF = null; WR_NEAR = false;
      if (locate) {
        var res = null;
        try { res = locate(lat, lon); } catch (e) { res = null; }
        if (res) {
          var run = res.run || (res.nearRun && res.runDist <= P.NAME_REACH ? res.nearRun : null);
          if (run) { WR_NAME = run.name ? String(run.name) : ''; WR_DIFF = num(run.diff) ? run.diff : null; }
          WR_NEAR = !!run || (num(res.runDist) && res.runDist <= 150);
          return;
        }
      }
      if (!grid) { WR_NEAR = !locate; return; }
      if (nearRun(lat, lon)) {
        WR_NEAR = true;
        if (NR_D <= P.NAME_REACH) {
          WR_NAME = runs[NR_I].name ? String(runs[NR_I].name) : '';
          WR_DIFF = num(runs[NR_I].diff) ? runs[NR_I].diff : null;
        }
      }
    }

    /* A rough height from the map, for phones that give none. */
    function guessAlt(lat, lon) {
      if (S.mode === 'lift' && S.cur.rise !== null && S.cur.bottom !== null && S.cur.len > 0) {
        var up = S.cur.dir > 0 ? S.cur.pMax : S.cur.len - S.cur.pMax;
        return S.cur.bottom + S.cur.rise * up / S.cur.len;
      }
      if (nearRun(lat, lon) && NR_D <= P.NAME_REACH) {
        var r = runs[NR_I];
        if (num(r.top) && num(r.bottom)) return r.top - NR_F * (r.top - r.bottom);
      }
      return null;
    }

    /* --- the saved track --- */

    function idxAt(t) {
      var tr = S.track, lo = 0, hi = tr.length - 1, at = 0;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (tr[mid][2] <= t) { at = mid; lo = mid + 1; } else hi = mid - 1;
      }
      return at;
    }

    function keepPoint(s, t) {
      var moving = S.sp >= P.V_MOVE;
      var gapM = S.mode === 'lift' ? P.KEEP_LIFT : moving ? P.KEEP_RUN : P.KEEP_IDLE;
      var gapT = S.mode === 'lift' ? 20000 : moving ? 15000 : S.mode === 'run' ? 30000 : 60000;
      if (S.track.length && t - S.kT < gapT && dist(S.kLat, S.kLon, s.lat, s.lon) < gapM) return;
      S.track.push([Math.round(s.lat * 1e6) / 1e6, Math.round(s.lon * 1e6) / 1e6, Math.round(t),
        S.alt === null ? null : r1(S.alt), r1(S.sp)]);
      S.kT = t; S.kLat = s.lat; S.kLon = s.lon;
    }

    /* --- runs --- */

    function newRun(t) {
      return {
        type: 'run', start: t, ok: false, from: 0, dist: 0, move: 0, top: 0, lastAct: t,
        hi: null, lo: null, ph: 0, vert: 0, fix: 0, b0: null, eLat: null, eLon: null, eAlt: null,
        nk: [], nd: [], nb: [], sn: null, sl: 0, lv: [0, 0, 0, 0], dd: [0, 0, 0, 0], hard: -1,
        since: 0, cn: null, cd: null, near: false
      };
    }

    function vertOf(r) { return r.vert + (r.ph ? r.hi - r.lo : 0) + (r.fix || 0); }

    /* Phone height drifts by several metres over a few minutes. When a run starts and ends at lift stations,
       whose heights the map knows, the drift between the two ends is taken out. */
    function pinStart(r, lat, lon) {
      if (S.alt === null) return;
      var ele = stationEle(lat, lon);
      if (ele !== null) r.b0 = S.alt - ele;
    }
    function pinEnd(r) {
      if (r.b0 === null || r.eAlt === null || r.eLat === null) return;
      var ele = stationEle(r.eLat, r.eLon);
      if (ele === null) return;
      var corr = (r.eAlt - ele) - r.b0;     // how much the phone's height rose on its own
      if (Math.abs(corr) <= 40) r.fix = Math.max(corr, -vertOf(r));
    }

    /* Vertical with a dead band: height noise smaller than the band adds nothing. */
    function heightStep(r) {
      var a = S.alt;
      if (r.hi === null) { r.hi = a; r.lo = a; r.ph = 0; return; }
      if (r.ph === 0) {
        if (a > r.hi) r.hi = a;
        else if (a < r.hi - P.VHYST) { r.ph = 1; r.lo = a; }
      } else if (a < r.lo) r.lo = a;
      else if (a > r.lo + P.VHYST) { r.vert += r.hi - r.lo; r.ph = 0; r.hi = a; }
    }

    function nameStep(r, F) {
      r.since += F.dStep;
      if (r.cn !== null && r.since < P.NAME_EVERY) return;
      whichRun(F.lat, F.lon);
      var m = r.since, at = r.nk.indexOf(WR_NAME), d = WR_DIFF === null ? -1 : WR_DIFF;
      if (at < 0) { at = r.nk.length; r.nk.push(WR_NAME); r.nd.push(0); r.nb.push(0); }
      r.nd[at] += m;
      // names and levels count only for a stretch in one go, so GPS wobble near a crossing run adds nothing
      if (WR_NAME === r.sn) r.sl += m; else { r.sn = WR_NAME; r.sl = m; }
      if (r.sl > r.nb[at]) r.nb[at] = r.sl;
      if (d >= 0) r.dd[d] += m;
      for (var L = 1; L <= 3; L++) {
        if (d >= L) { r.lv[L] += m; if (r.lv[L] >= P.DIFF_MIN && L > r.hard) r.hard = L; } else r.lv[L] = 0;
      }
      r.since = 0; r.cn = WR_NAME; r.cd = WR_DIFF;
      if (WR_NEAR) r.near = true;
    }

    /* A copy of a run's numbers, taken before something that may turn out to be a lift ride. */
    function snapRun() {
      var r = S.mode === 'run' ? S.cur : S.proto;
      if (!r) return null;
      return {
        start: r.start, dist: r.dist, move: r.move, top: r.top, lastAct: r.lastAct, hi: r.hi, lo: r.lo, ph: r.ph, vert: r.vert,
        eLat: r.eLat, eLon: r.eLon, eAlt: r.eAlt, nk: r.nk.slice(), nd: r.nd.slice(), nb: r.nb.slice(),
        lv: r.lv.slice(), dd: r.dd.slice(), hard: r.hard
      };
    }

    function restoreRun(r, snap) {
      r.dist = snap.dist; r.move = snap.move; r.top = snap.top; r.lastAct = snap.lastAct;
      r.hi = snap.hi; r.lo = snap.lo; r.ph = snap.ph; r.vert = snap.vert;
      r.eLat = snap.eLat; r.eLon = snap.eLon; r.eAlt = snap.eAlt;
      if (snap.nk) { r.nk = snap.nk; r.nd = snap.nd; r.nb = snap.nb; r.lv = snap.lv; r.dd = snap.dd; r.hard = snap.hard; }
    }

    function liftBlocks(r, t) {
      for (var k = 0; k < S.cands.length; k++) {
        var c = S.cands[k], L = lifts[c.li];
        if (c.cool > t) continue;
        if (c.ok >= 1 && (c.dir > 0 || L.canDown)) return true;
        if (L.canDown && r.move < 12) return true;
      }
      return false;
    }

    /* Enough moving, ground and drop to be a run (a lift ride may still be holding it back). */
    function enough(r) {
      if (r.move < P.RUN_MIN_MOVE || r.dist < P.RUN_MIN_DIST) return false;
      if (S.alt !== null && !S.altGuess) return vertOf(r) >= P.VHYST;
      return r.dist >= P.RUN_MIN_DIST_NOALT && r.near;
    }

    function ready(r, t) { return enough(r) && !liftBlocks(r, t); }

    function runStep(F) {
      var r;
      if (S.mode === 'run') r = S.cur;
      else {
        if (!S.proto && !F.gap && S.sp >= P.V_START) { S.proto = newRun(F.t); pinStart(S.proto, F.lat, F.lon); }
        r = S.proto;
        if (!r) return;
      }
      if (F.active) {
        r.dist += F.dStep; r.move += F.dt;
        if (!F.gap && S.pk > r.top) r.top = S.pk;
        r.lastAct = F.t; r.eLat = F.lat; r.eLon = F.lon;
        nameStep(r, F);
      }
      if (S.alt !== null && (F.active || F.t - r.lastAct <= P.SETTLE)) { heightStep(r); r.eAlt = S.alt; }
      if (!r.ok && ready(r, F.t)) {
        r.ok = true; S.proto = null;
        closeIdle(r.start);
        r.from = idxAt(r.start);
        S.mode = 'run'; S.cur = r;
      }
    }

    function runSeg(r, tEnd, open) {
      var vert = Math.max(0, vertOf(r)), i, main = -1, names = [], diff = null;
      for (i = 0; i < r.nk.length; i++) {
        if (r.nk[i] !== '' && r.nb[i] >= P.NAME_MIN) {
          names.push(r.nk[i]);
          if (main < 0 || r.nd[i] > r.nd[main]) main = i;
        }
      }
      // the hardest level skied for a real stretch; else the level most of the run was on
      if (r.hard >= 1) diff = r.hard;
      else for (i = 0; i < 4; i++) if (r.dd[i] > 0 && (diff === null || r.dd[i] > r.dd[diff])) diff = i;
      var seg = {
        type: 'run', start: r.start, end: tEnd, name: main >= 0 ? r.nk[main] : '', names: names, diff: diff, liftId: null,
        distance: r1(r.dist), vertical: r1(vert), topSpeed: r2(r.top), avgSpeed: r.move > 0 ? r2(r.dist / r.move) : 0,
        avgSlopeDeg: r.dist > 0 ? r1(Math.atan2(vert, r.dist) / RAD) : 0,
        from: r.from, to: idxAt(tEnd), moving: Math.round(r.move * 1000)
      };
      if (open) seg.open = true;
      return seg;
    }

    function closeRun(tEnd) {
      var r = S.cur, T = S.tot;
      pinEnd(r);
      var vert = Math.max(0, vertOf(r));
      S.segs.push(runSeg(r, tEnd, false));
      T.runs++; T.vert += vert; T.dist += r.dist; T.move += r.move; T.runT += tEnd - r.start;
      if (r.top > T.top) T.top = r.top;
      if (vert > T.tall) T.tall = vert;
      if (r.dist > T.long) T.long = r.dist;
      S.mode = 'idle'; S.cur = { type: 'idle', start: tEnd }; S.proto = null;
    }

    function closeIdle(tEnd) {
      var c = S.cur;
      if (!c || c.type !== 'idle' || tEnd - c.start < P.MIN_IDLE) return;
      S.segs.push({
        type: 'idle', start: c.start, end: tEnd, name: '', names: [], diff: null, liftId: null,
        distance: 0, vertical: 0, topSpeed: 0, avgSpeed: 0, avgSlopeDeg: 0, from: idxAt(c.start), to: idxAt(tEnd)
      });
    }

    /* --- lifts --- */

    function resetCand(c, along, cross, t, hard) {
      c.t0 = t; c.a0 = along; c.tc = t; c.ac = along; c.ok = 0; c.stall = 0; c.vlo = null; c.vhi = null;
      c.sx = cross; c.n = 1; c.dir = 0; c.path = 0; c.seen = t; c.al = along; c.alt0 = S.alt;
      c.ws = 0; c.wn = 0; c.q = [0, 0, 0, 0, 0, 0, 0, 0]; c.qa = along;
      if (hard) { c.st = t; c.sa = along; c.oa = along; c.salt = S.alt; c.pt = null; c.snap = snapRun(); }
    }

    function score(c, L) {
      var T = (c.tc - c.t0 - c.stall) / 1000, v = T > 0 ? Math.abs(c.ac - c.a0) / T : 0;
      return (c.sx / c.n) / 15 + (v > 0 ? Math.abs(Math.log(v / L.v)) / 0.3 : 9);
    }

    /* Watch every lift line we are close to. A lift ride is steady progress along one of them. */
    function liftWatch(F) {
      var t = F.t, reach = P.CORR + (F.acc > 10 ? Math.min(F.acc - 10, 20) : 0), i, k, c, L;
      for (i = 0; i < lifts.length; i++) {
        L = lifts[i];
        if (S.lat < L.box[0] || S.lat > L.box[2] || S.lon < L.box[1] || S.lon > L.box[3]) continue;
        onLine(L.pts, L.cum, S.lat, S.lon);
        if (LN_D > reach) continue;
        var cross = LN_D, along = LN_A;
        c = null;
        for (k = 0; k < S.cands.length; k++) if (S.cands[k].li === i) { c = S.cands[k]; break; }
        if (!c) {
          if (S.cands.length >= 6) continue;
          c = { li: i, id: L.id, cool: 0 };
          resetCand(c, along, cross, t, true);
          if (F.gap) {             // back in view after a gap: remember where we were before it
            c.pt = F.prevT;
            onLine(L.pts, L.cum, F.pLat, F.pLon);
            if (LN_D <= 150) c.oa = LN_A;
          }
          S.cands.push(c);
          continue;
        }
        c.seen = t; c.al = along; c.sx += cross; c.n++; c.path += F.dStep;
        c.ws += S.sp; c.wn++;
        if (c.ok >= 2) {
          // how steady the ride is, once it has got going: count, sideways, speed, path, slow seconds, accuracy
          var q = c.q;
          if (!q[0]) c.qa = along;
          q[0]++; q[1] += cross; q[2] += cross * cross; q[3] += S.sp; q[4] += S.sp * S.sp; q[5] += F.dStep;
          if (S.sp < 0.4 * L.v) q[6]++;
          q[7] += F.acc;
        }
        if (t - c.tc >= P.CP && checkpoint(c, L, cross, t)) return;
      }
      for (k = S.cands.length - 1; k >= 0; k--) if (t - S.cands[k].seen > 6000) S.cands.splice(k, 1);
    }

    /* Every few seconds: did we move along the line at lift-like speed? true = a ride has begun. */
    function checkpoint(c, L, cross, t) {
      var span = (t - c.tc) / 1000, va = (c.al - c.ac) / span;
      var dir = va >= 0 ? 1 : -1, av = Math.abs(va);
      var spd = S.hasSpd && c.wn > 0, ws = spd ? c.ws / c.wn : av;
      c.ws = 0; c.wn = 0;
      // the line tells which way and roughly how fast; the phone's own speed, when it has one, is the finer
      // measure (GPS wobble in a queue can look like progress, and wobble on a slow lift can look like a stop)
      var slow = spd ? (ws < P.BAND_LO * L.v || av < 0.3 * L.v) : av < P.BAND_LO * L.v;
      if (slow) {
        // a lift that stops for a moment is still a lift, once we have seen it move for a while
        // (going down it is a skier stopping, far more often than a gondola)
        if (c.ok >= 2 && c.dir > 0 && c.stall + (t - c.tc) <= P.STALL_MAX) { c.stall += t - c.tc; c.tc = t; c.ac = c.al; return false; }
        resetCand(c, c.al, cross, t, true); return false;
      }
      if ((dir < 0 && !L.canDown) || (c.dir !== 0 && c.dir !== dir)) { resetCand(c, c.al, cross, t, true); return false; }
      if (av > P.BAND_HI * L.v) { resetCand(c, c.al, cross, t, false); return false; }
      var lo = c.vlo === null || ws < c.vlo ? ws : c.vlo, hi = c.vhi === null || ws > c.vhi ? ws : c.vhi;
      if (dir < 0 && hi > P.DOWN_EVEN * lo) { resetCand(c, c.al, cross, t, false); return false; }
      c.vlo = lo; c.vhi = hi; c.dir = dir; c.ok++; c.tc = t; c.ac = c.al;
      return tryLift(c, L, cross, t);
    }

    function tryLift(c, L, cross, t) {
      var T = (c.tc - c.t0 - c.stall) / 1000, run = Math.abs(c.ac - c.a0);
      if (T < (c.dir > 0 ? L.upT : L.dnT) || run < (c.dir > 0 ? L.upL : L.dnL)) return false;
      // height must agree, when the lift climbs enough to tell
      if (S.alt !== null && !S.altGuess && c.alt0 !== null && L.rise !== null) {
        var want = run / L.len * L.rise * c.dir, got = S.alt - c.alt0;
        if (Math.abs(want) >= 10 && got * (want > 0 ? 1 : -1) < 0.3 * Math.abs(want) - 4) { resetCand(c, c.al, cross, t, true); return false; }
      }
      // a very short lift: the phone's own speed must agree, or GPS drift could fake it
      if (L.len < 150 && S.hasSpd && c.path < 0.4 * L.v * T) { resetCand(c, c.al, cross, t, true); return false; }
      if (c.dir < 0) {
        // Riding down looks a lot like skiing beside the line. A cabin keeps to the line at one steady speed
        // and never stops; a skier wanders, speeds up, slows down and stops.
        var q = c.q, n = q[0];
        if (n < L.dnT - 6) return false;
        var mc = q[1] / n, sc = Math.sqrt(Math.max(0, q[2] / n - mc * mc)), ma = q[7] / n;
        var bad = mc > Math.max(P.DOWN_CROSS, 0.8 * ma) || sc > Math.max(P.DOWN_WOBBLE, 0.5 * ma) ||
          run / T < 0.65 * L.v || run / T > 1.5 * L.v;
        if (S.hasSpd) {
          var mean = q[3] / n, sd = Math.sqrt(Math.max(0, q[4] / n - mean * mean));
          if (sd > Math.max(P.DOWN_SD * L.v, 0.35) || q[6] > 0) bad = true;
          if (q[5] > P.DOWN_WEAVE * Math.abs(c.al - c.qa) + 5) bad = true;
        }
        if (bad) { c.cool = t + 60000; resetCand(c, c.al, cross, t, false); return false; }
        // got on somewhere other than the top station: wait for more proof
        if (L.len - c.oa > 120 && !(T >= 90 && run >= Math.min(400, 0.6 * L.len))) return false;
      }
      var best = c, bs = score(c, L);
      for (var k = 0; k < S.cands.length; k++) {
        var o = S.cands[k];
        if (o === c || o.ok < 2 || o.dir !== c.dir) continue;
        var os = score(o, lifts[o.li]);
        if (os < bs) { best = o; bs = os; }
      }
      startLift(best, t);
      return true;
    }

    function startLift(c, t) {
      var L = lifts[c.li];
      var off = c.dir > 0 ? c.sa : L.len - c.sa;            // metres from the station when first seen
      var ts = Math.round(Math.max(c.pt !== null ? c.pt : c.st - P.CP - 1000, c.st - off / L.v * 1000));
      var r = S.mode === 'run' ? S.cur : S.proto;
      if (r) {
        if (r.start >= c.st - 5000) {
          // it began on the lift, so it never was a run
          if (r.start < ts) ts = r.start;
          if (S.mode === 'run') { S.mode = 'idle'; S.cur = { type: 'idle', start: r.start }; }
        } else if (S.mode === 'run') {
          if (c.snap && c.snap.start === r.start) restoreRun(r, c.snap);
          closeRun(Math.max(r.start, Math.min(r.lastAct, ts)));
        }
        S.proto = null;
      }
      if (ts < S.cur.start) ts = S.cur.start;
      var p0 = Math.max(0, off - (c.st - ts) / 1000 * L.v);
      var pNow = c.dir > 0 ? c.al : L.len - c.al;
      var cur = {
        type: 'lift', li: c.li, id: L.id, name: L.name, dir: c.dir, len: L.len, rise: L.rise, bottom: L.bottom,
        start: ts, from: 0, p0: p0, pMax: pNow, tProg: t, lastIn: t, alt0: c.salt
      };
      // the same ride cut in two by bad GPS, or a first guess at the wrong lift: mend it
      var last = S.segs.length ? S.segs[S.segs.length - 1] : null, mended = false;
      if (last && last.type === 'lift' && last.end === S.cur.start) {
        var same = last.liftId === L.id && (last.dir === 'up') === (c.dir > 0);
        var lastLen = liftAt[last.liftId] !== undefined ? lifts[liftAt[last.liftId]].len : 0;
        if (same && ts - last.end <= 90000 && last.p1 <= pNow + 30) {
          cur.start = last.start; cur.from = last.from; cur.p0 = last.p0; mended = true;
        } else if (!same && ts - last.end <= 10000 && last.p1 - last.p0 < 0.5 * lastLen) {
          cur.start = last.start; cur.from = last.from;
          cur.p0 = Math.max(0, p0 - (ts - last.start) / 1000 * L.v); mended = true;
        }
        if (mended) { S.segs.pop(); S.tot.lifts--; S.tot.liftT -= last.end - last.start; }
      }
      if (!mended) { closeIdle(ts); cur.from = idxAt(ts); }
      S.mode = 'lift'; S.cur = cur; S.cands = [];
    }

    /* On a lift: keep going until we leave the line or pass its end. true = the ride ended now. */
    function rideStep(F) {
      var c = S.cur, L = lifts[c.li], t = F.t;
      onLine(L.pts, L.cum, S.lat, S.lon);
      var cross = LN_D, p = c.dir > 0 ? LN_A : L.len - LN_A;
      var inside = cross <= P.CORR_RIDE + (F.acc > 10 ? Math.min(F.acc - 10, 30) : 0);
      if (inside) {
        c.lastIn = t;
        if (p > c.pMax + 0.5) { c.pMax = p; c.tProg = t; }
      }
      var rem = L.len - c.pMax, near = rem <= L.endZone, end = null;
      if (!inside) {
        if (F.gap) {
          // the ride ended while we could not see: guess when from the lift's speed
          var due = Math.round(c.tProg + rem / L.v * 1000);
          if (due <= t) { end = due; c.pMax = L.len; } else end = F.prevT;
        } else if (t - c.lastIn >= 4000) end = c.lastIn;
      } else if (near && rem <= 6 && cross > 15) end = c.tProg;
      else if (near && t - c.tProg >= 8000) end = c.tProg;
      else if (p < c.pMax - (near ? 30 : 60)) end = c.tProg;
      else if (t - c.tProg >= P.LIFT_STALL) end = c.tProg;
      if (end === null) return false;
      closeLift(end);
      return true;
    }

    function liftSeg(c, end, open) {
      var d = Math.max(0, c.pMax - c.p0), dur = end - c.start, climb;
      if (c.rise !== null && c.len > 0) climb = c.rise * d / c.len * c.dir;
      else climb = S.alt !== null && c.alt0 !== null ? S.alt - c.alt0 : 0;
      var v = dur > 0 ? d / (dur / 1000) : 0;
      var seg = {
        type: 'lift', start: c.start, end: end, name: c.name, names: [c.name], diff: null, liftId: c.id,
        dir: c.dir > 0 ? 'up' : 'down', distance: r1(d), vertical: r1(climb), topSpeed: r2(v), avgSpeed: r2(v),
        avgSlopeDeg: d > 0 ? r1(Math.atan2(Math.abs(climb), d) / RAD) : 0,
        from: c.from, to: idxAt(end), p0: r1(c.p0), p1: r1(c.pMax)
      };
      if (open) seg.open = true;
      return seg;
    }

    function closeLift(end) {
      var c = S.cur;
      if (end < c.start) end = c.start;
      S.segs.push(liftSeg(c, end, false));
      S.tot.lifts++; S.tot.liftT += end - c.start;
      S.mode = 'idle'; S.cur = { type: 'idle', start: end }; S.proto = null; S.cands = [];
    }

    /* --- one sample --- */

    var F = { t: 0, dt: 0, gap: false, dStep: 0, active: false, acc: 10, prevT: 0, pLat: 0, pLon: 0, lat: 0, lon: 0 };

    function step(s) {
      var t = s.t, first = S.fresh;
      var acc = num(s.acc) && s.acc > 0 ? s.acc : 10;
      if (acc > P.ACC_MAX) return false;
      var dt = first ? 0 : (t - S.lastT) / 1000;
      var hop = first ? 0 : dist(S.rLat, S.rLon, s.lat, s.lon);
      if (!first && hop / dt > P.V_INSANE && S.rej < 2) { S.rej++; return false; }
      S.rej = 0;
      var gap = !first && dt > P.GAP;

      // things that end by time alone
      if (S.mode === 'run' && t - S.cur.lastAct > P.RUN_SPLIT) closeRun(S.cur.lastAct);
      if (S.proto && t - S.proto.lastAct > P.PROTO_DROP && !enough(S.proto)) S.proto = null;

      F.t = t; F.dt = dt; F.gap = gap; F.acc = acc; F.prevT = S.lastT; F.pLat = S.lat; F.pLon = S.lon; F.lat = s.lat; F.lon = s.lon;

      // position, lightly smoothed
      if (first) {
        S.lat = s.lat; S.lon = s.lon; S.aLat = s.lat; S.aLon = s.lon;
        S.ring = []; S.ring2 = []; S.med = []; S.sp = 0; S.pk = 0; S.alt = null; S.altBad = 0; S.hist = [];
      } else {
        var a = 1 - Math.exp(-dt / P.TAU_POS);
        S.lat += a * (s.lat - S.lat); S.lon += a * (s.lon - S.lon);
      }

      // height, smoothed; one wild reading is ignored
      var alt = num(s.alt) ? s.alt : null, guessed = false;
      if (alt === null) { alt = guessAlt(s.lat, s.lon); guessed = alt !== null; }
      if (alt !== null) {
        if (S.alt === null) { S.alt = alt; S.altBad = 0; }
        else if (Math.abs(alt - S.alt) > 80 && dt < 5 && S.altBad < 3) S.altBad++;
        else { S.altBad = 0; S.alt += (1 - Math.exp(-dt / P.TAU_ALT)) * (alt - S.alt); }
        S.altGuess = guessed;
        if (S.minAlt === null || S.alt < S.minAlt) S.minAlt = S.alt;
        if (S.maxAlt === null || S.alt > S.maxAlt) S.maxAlt = S.alt;
      }

      // speed: the phone's own reading if it has one, else from positions; middle of five, then smoothed
      var posSp = 0;
      if (S.ring.length) {
        var age = (t - S.ring[0]) / 1000;
        if (age > 0) posSp = dist(S.ring[1], S.ring[2], S.lat, S.lon) / age;
      }
      S.ring.push(t, S.lat, S.lon);
      while (S.ring.length > 3 && t - S.ring[3] >= P.POS_WIN * 1000) S.ring.splice(0, 3);
      var vd = num(s.speed) && s.speed >= 0 ? s.speed : null;
      if (vd !== null) S.hasSpd = true;
      if (first || gap) S.med = [];
      S.med.push(vd !== null ? vd : posSp);
      if (S.med.length > 5) S.med.shift();
      var mid = median(S.med);
      if (first || gap) S.sp = mid; else S.sp += (1 - Math.exp(-dt / P.TAU_SPD)) * (mid - S.sp);
      // top speed: the phone's reading needs no more than the middle of five (that drops lone spikes),
      // so none is taken from the first two readings after a start or a gap
      S.pk = vd === null ? S.sp : S.med.length >= 3 ? mid : 0;

      // ground covered by this sample
      var dStep = 0;
      if (gap) dStep = hop;                         // straight across the gap
      else if (!first && vd !== null) dStep = S.sp * dt;
      else if (!first) {
        // no speed reading: count ground in steps big enough that GPS jitter does not add up
        var far = dist(S.aLat, S.aLon, s.lat, s.lon);
        if (far >= Math.max(8, 0.8 * acc)) { dStep = far; S.aLat = s.lat; S.aLon = s.lon; }
      }
      if (gap || vd !== null) { S.aLat = s.lat; S.aLon = s.lon; }
      F.dStep = dStep;
      var act = gap ? (hop / dt >= 1 && hop / dt <= 25) : S.sp >= P.V_MOVE;
      if (act && !gap && vd === null && S.ring2.length) {
        // speed from positions alone: GPS wobble (indoors, in a queue) can look like moving, so ask for real
        // headway over the last 12 s too, more when the fix is poor
        var age2 = (t - S.ring2[0]) / 1000;
        if (age2 >= 6) act = dist(S.ring2[1], S.ring2[2], S.lat, S.lon) >= Math.max(12, 1.2 * acc) * age2 / 12;
      }
      S.ring2.push(t, S.lat, S.lon);
      while (S.ring2.length > 3 && t - S.ring2[3] >= 12000) S.ring2.splice(0, 3);
      F.active = act;

      if (S.mode === 'lift') {
        // the ride is often found to have ended some seconds ago: replay those seconds as the start of a run
        if (rideStep(F)) { replay(S.cur.start); runStep(F); }
      } else { liftWatch(F); if (S.mode !== 'lift') runStep(F); }

      var h = S.hist;
      h.push([t, dt, gap ? 1 : 0, dStep, F.active ? 1 : 0, acc, s.lat, s.lon, S.alt, S.altGuess ? 1 : 0, S.sp, S.pk]);
      while (h.length && t - h[0][0] > P.HIST) h.shift();

      keepPoint(s, t);
      S.lastT = t; S.fresh = false; S.rLat = s.lat; S.rLon = s.lon;
      return true;
    }

    /* Feed the remembered samples after time t0 to the run finder again. */
    function replay(t0) {
      var h = S.hist, alt = S.alt, ag = S.altGuess, sp = S.sp, pk = S.pk;
      var G = { t: 0, dt: 0, gap: false, dStep: 0, active: false, acc: 10, prevT: 0, pLat: 0, pLon: 0, lat: 0, lon: 0 };
      for (var i = 0; i < h.length; i++) {
        var e = h[i];
        if (e[0] <= t0) continue;
        G.t = e[0]; G.dt = e[1]; G.gap = e[2] === 1; G.dStep = e[3]; G.active = e[4] === 1; G.acc = e[5]; G.lat = e[6]; G.lon = e[7];
        S.alt = e[8]; S.altGuess = e[9] === 1; S.sp = e[10]; S.pk = e[11];
        runStep(G);
      }
      S.alt = alt; S.altGuess = ag; S.sp = sp; S.pk = pk;
    }

    /* --- start, pause, resume, stop --- */

    function finalize(t) {
      if (S.mode === 'run') closeRun(S.cur.lastAct);
      else if (S.mode === 'lift') closeLift(t - S.cur.lastIn < 10000 ? t : S.cur.tProg);
      closeIdle(t);
      S.mode = 'idle'; S.cur = null; S.proto = null; S.cands = [];
    }

    function applyControl(ev) {
      if (ev.k === 'start' || ev.k === 'resume') {
        if (S.eng === 'on' || S.eng === 'done') return;
        S.eng = 'on'; S.fresh = true; S.mode = 'idle'; S.cur = { type: 'idle', start: ev.t };
      } else if (ev.k === 'pause') {
        if (S.eng !== 'on') return;
        finalize(ev.t); S.eng = 'paused';
      } else if (ev.k === 'stop') {
        if (S.eng === 'on') finalize(ev.t);
        S.eng = 'done';
      }
    }

    function when(t) {
      if (!num(t)) t = S.now !== null ? S.now : 0;
      if (S.now === null || t > S.now) S.now = t;
      return t;
    }

    function start(t) {
      if (S.status !== 'idle') return false;
      t = when(t);
      S.status = 'recording'; S.windows.push([t, null]); S.pend.push({ t: t, k: 'start' });
      return true;
    }

    function pause(t) {
      if (S.status !== 'recording') return false;
      t = when(t);
      S.status = 'paused'; S.windows[S.windows.length - 1][1] = t; S.pend.push({ t: t, k: 'pause' });
      return true;
    }

    function resume(t) {
      if (S.status !== 'paused') return false;
      t = when(t);
      S.status = 'recording'; S.windows.push([t, null]); S.pend.push({ t: t, k: 'resume' });
      return true;
    }

    function stop(t) {
      if (S.status !== 'recording' && S.status !== 'paused') return false;
      t = when(t);
      if (S.status === 'recording') S.windows[S.windows.length - 1][1] = t;
      S.status = 'stopped';
      S.pend.push({ t: t, k: 'stop' });
      while (S.pend.length) applyControl(S.pend.shift());
      return true;
    }

    /* One sample, or a list of them (a backlog). Answers how many were used. */
    function add(s) {
      if (Array.isArray(s)) {
        var used = 0;
        for (var i = 0; i < s.length; i++) used += add(s[i]);
        return used;
      }
      if (!s || !num(s.t) || !num(s.lat) || !num(s.lon)) return 0;
      // a pause or stop only takes hold once the samples reach its time, so a late backlog still counts
      while (S.pend.length && S.pend[0].t <= s.t) applyControl(S.pend.shift());
      if (S.eng !== 'on') return 0;
      if (S.lastT !== null && s.t <= S.lastT) return 0;
      if (S.now === null || s.t > S.now) S.now = s.t;
      return step(s) ? 1 : 0;
    }

    /* --- reading it back --- */

    /* now (optional): the screen's clock, so the time keeps running while no position comes in. Changes nothing. */
    function duration(now) {
      var sum = 0, last = S.now === null ? null : S.now;
      if (num(now) && (last === null || now > last)) last = now;
      for (var i = 0; i < S.windows.length; i++) {
        var w = S.windows[i], end = w[1] === null ? (last === null ? w[0] : last) : w[1];
        if (end > w[0]) sum += end - w[0];
      }
      return sum;
    }

    function totals(now) {
      var T = S.tot, runsN = T.runs, liftsN = T.lifts, vert = T.vert, dst = T.dist, top = T.top, move = T.move;
      var runT = T.runT, liftT = T.liftT, tall = T.tall, lng = T.long;
      if (S.mode === 'run') {
        var r = S.cur, v = Math.max(0, vertOf(r));
        runsN++; vert += v; dst += r.dist; move += r.move; runT += r.lastAct - r.start;
        if (r.top > top) top = r.top;
        if (v > tall) tall = v;
        if (r.dist > lng) lng = r.dist;
      } else if (S.mode === 'lift') {
        liftsN++; liftT += Math.max(0, S.lastT - S.cur.start);
      }
      var dur = duration(now);
      return {
        runs: runsN, lifts: liftsN, vertical: r1(vert), distance: r1(dst), topSpeed: r2(top),
        avgSpeed: move > 0 ? r2(dst / move) : 0, duration: dur, runTime: runT, liftTime: liftT,
        idleTime: Math.max(0, dur - runT - liftT),
        maxAlt: S.maxAlt === null ? null : r1(S.maxAlt), minAlt: S.minAlt === null ? null : r1(S.minAlt),
        tallestRun: r1(tall), longestRun: r1(lng)
      };
    }

    function segments() {
      var out = S.segs.slice();
      if (S.mode === 'run') out.push(runSeg(S.cur, S.cur.lastAct, true));
      else if (S.mode === 'lift') out.push(liftSeg(S.cur, S.lastT, true));
      return out;
    }

    function state(now) {
      // a pause takes hold in the numbers once the samples reach it, but the screen shows it at once
      var mode = 'idle', since = S.now, name = '', diff = null, live = S.eng === 'on' && S.status === 'recording';
      if (live && S.mode === 'lift') { mode = 'lift'; since = S.cur.start; name = S.cur.name; }
      else if (live && S.mode === 'run') {
        if (S.lastT - S.cur.lastAct <= P.SHOW_IDLE) {
          mode = 'run'; since = S.cur.start; name = S.cur.cn || ''; diff = S.cur.cd;
        } else since = S.cur.lastAct;
      } else if (live && S.cur) since = S.cur.start;
      else if (S.windows.length) {
        var w = S.windows[S.windows.length - 1];
        since = w[1] === null ? w[0] : w[1];
      }
      return {
        status: S.status, mode: mode, since: since, name: name, diff: diff,
        speed: live ? r2(S.sp) : 0, alt: S.alt === null ? null : r1(S.alt), totals: totals(now)
      };
    }

    function toJSON() {
      var st = {};
      Object.keys(S).forEach(function (k) { if (k !== 'track' && k !== 'segs') st[k] = S[k]; });
      st.nSeg = S.segs.length;
      var w = S.windows, lastW = w.length ? w[w.length - 1] : null;
      return JSON.parse(JSON.stringify({
        format: FORMAT, app: 'SkiRecord', version: VERSION, sport: S.sport, status: S.status,
        start: w.length ? w[0][0] : null, end: lastW ? (lastW[1] === null ? S.now : lastW[1]) : null,
        windows: w, totals: totals(), segments: segments(), track: packTrack(S.track), state: st
      }));
    }

    // a day reopened against a newer map: lifts are matched again by id
    if (saved) {
      // a day saved by an earlier version of this file may lack newer fields
      if (!S.hist) S.hist = [];
      [S.cur, S.proto].forEach(function (r) {
        if (!r || r.type !== 'run') return;
        var d = newRun(r.start);
        Object.keys(d).forEach(function (k) { if (r[k] === undefined) r[k] = d[k]; });
        if (!r.nb || r.nb.length !== r.nk.length) r.nb = r.nd.slice();
      });
      if (S.mode === 'lift') {
        if (liftAt[S.cur.id] === undefined) { S.cur.li = -1; closeLift(S.cur.lastIn); }
        else S.cur.li = liftAt[S.cur.id];
      }
      S.cands = S.cands.filter(function (c) { return liftAt[c.id] !== undefined; });
      S.cands.forEach(function (c) { c.li = liftAt[c.id]; });
    }

    return {
      add: add, start: start, pause: pause, resume: resume, stop: stop,
      state: state, totals: totals, segments: segments,
      track: function () { return S.track; },
      toJSON: toJSON
    };
  }

  function create(opts) { return build(opts || {}, null); }

  function parse(json) {
    var j = typeof json === 'string' ? JSON.parse(json) : json;
    if (!j || j.app !== 'SkiRecord' || j.format !== FORMAT || !j.state) throw new Error('SkiRecord: this is not a saved day I can read');
    return j;
  }

  function fromJSON(json, opts) {
    var j = parse(json);
    var S = JSON.parse(JSON.stringify(j.state));
    S.segs = JSON.parse(JSON.stringify((j.segments || []).slice(0, S.nSeg)));
    S.track = unpackTrack(j.track);
    delete S.nSeg;
    return build(opts || {}, S);
  }

  /* ---------- GPX ---------- */

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function iso(t) { return new Date(t).toISOString().replace(/\.\d+Z$/, 'Z'); }

  function gpx(json) {
    var j = parse(json), pts = unpackTrack(j.track), tot = j.totals || {};
    var t0 = pts.length ? pts[0][2] : (j.start || 0), day = iso(t0).slice(0, 10);
    var out = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="SkiRecord ' + VERSION + '" xmlns="http://www.topografix.com/GPX/1/1">',
      '<metadata><name>' + esc('Ski day ' + day) + '</name><time>' + iso(t0) + '</time></metadata>',
      '<trk><name>' + esc('Ski day ' + day) + '</name>',
      '<desc>' + esc((tot.runs || 0) + ' runs, ' + (tot.lifts || 0) + ' lifts, ' + Math.round(tot.vertical || 0) + ' m down, ' +
        (Math.round((tot.distance || 0) / 100) / 10) + ' km') + '</desc>',
      '<type>' + (j.sport === 'board' ? 'snowboarding' : 'skiing') + '</type>'
    ];
    // one piece of track for each lift, run or stop, in order
    var segs = j.segments || [];
    for (var k = 0; k < segs.length; k++) {
      var g = segs[k], a = Math.max(0, g.from | 0), b = Math.min(pts.length - 1, g.to | 0);
      out.push('<trkseg>');
      for (var i = a; i <= b; i++) {
        var p = pts[i];
        out.push('<trkpt lat="' + p[0].toFixed(6) + '" lon="' + p[1].toFixed(6) + '">' +
          (p[3] === null ? '' : '<ele>' + p[3].toFixed(1) + '</ele>') + '<time>' + iso(p[2]) + '</time></trkpt>');
      }
      out.push('</trkseg>');
    }
    out.push('</trk>', '</gpx>');
    return out.join('\n') + '\n';
  }

  return { version: VERSION, create: create, fromJSON: fromJSON, gpx: gpx, track: function (json) { return unpackTrack(parse(json).track); } };
});
