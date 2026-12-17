/* Steadier location and compass (16 Dec, after Charlie's first day on the mountain: the dot drifted left and
   right, went on and off the gondola, and the arrow turned slowly).

   1. Smoother   takes every GPS reading and gives a steadier position: a small Kalman filter per axis
                 (position and speed, in metres). Rough readings count for less, wild jumps are ignored unless
                 they keep coming, and the phone's own speed (when it gives one) keeps a standing dot still and a
                 moving dot from lagging. Works the same standing, walking, skiing or riding.
   2. LiftLock   once you are clearly riding a lift, the dot sits on the cable line, only moves forward, and
                 knows how far up you are and how long is left. Sideways wobble no longer takes you off it.
   3. RunHold    keeps the run name steady through a wobble: it only changes when another run is clearly
                 closer for two readings in a row, or the old one is well behind you.
   4. Heading    turns the compass arrow: quick on a real turn, still while you stand (a 5 degree dead band,
                 as phone makers advise), always the short way round.
   5. WayUp      while navigating, keeps the way ahead at the top of the map: still until the route bends more
                 than 20 degrees, then one smooth turn round the bend (17 Dec).

   No map drawing here, so the same file runs in the phone and in the tests (tests/motion.test.js). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SkiMotion = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var M_LAT = 110540;
  function mLon(lat) { return Math.cos(lat * Math.PI / 180) * 111320; }
  function norm(a) { return ((a % 360) + 360) % 360; }
  /* the signed shortest turn from a to b, -180 to 180 */
  function angDiff(a, b) { return ((b - a + 540) % 360) - 180; }

  /* ================================================================ 1. position smoother */
  var SIGMA_PER_ACC = 0.7;     // the phone's "accuracy" is a radius; the error along one axis is about 0.7 of it

  function Smoother(o) {
    o = o || {};
    this.accel = o.accel || 2.2;       // how quickly speed can change, m/s² (turns, stops)
    this.gap = o.gap || 30000;         // a longer silence than this starts afresh
    this.reset();
  }
  Smoother.prototype.reset = function () { this.s = null; this.bad = 0; this.lastBad = null; };
  Smoother.prototype._start = function (f, t) {
    var r = Math.max(3, f.acc || 10) * SIGMA_PER_ACC;
    this.s = { lat0: f.lat, lon0: f.lon, kx: mLon(f.lat), t: t,
      x: { p: 0, v: 0, a: r * r, b: 0, c: 4 }, y: { p: 0, v: 0, a: r * r, b: 0, c: 4 } };
    this.bad = 0; this.lastBad = null;
    if (f.speed != null && f.speed >= 0) this._velocity(f);
    return this._out(false, true);
  };
  function predict(k, dt, q) {
    var dt2 = dt * dt;
    k.p += k.v * dt;
    k.a += dt * (2 * k.b + dt * k.c) + q * dt2 * dt2 / 4;
    k.b += dt * k.c + q * dt2 * dt / 2;
    k.c += q * dt2;
  }
  function measurePos(k, z, r2) {
    var s = k.a + r2, ga = k.a / s, gb = k.b / s, y = z - k.p;
    k.p += ga * y; k.v += gb * y;
    var a = k.a, b = k.b;
    k.a = (1 - ga) * a; k.b = (1 - ga) * b; k.c -= gb * b;
  }
  function measureVel(k, z, r2) {
    var s = k.c + r2, ga = k.b / s, gb = k.c / s, y = z - k.v;
    k.p += ga * y; k.v += gb * y;
    var b = k.b, c = k.c;
    k.a -= ga * b; k.b = (1 - gb) * b; k.c = (1 - gb) * c;
  }
  /* The phone's own speed comes from the Doppler shift of the satellite signals and is good to a few tenths of a
     metre a second; its direction is good once you are moving. A stop counts as speed zero. */
  Smoother.prototype._velocity = function (f) {
    var sp = f.speed, s = this.s, h = f.course;
    if (sp < 0.4) { measureVel(s.x, 0, 0.09); measureVel(s.y, 0, 0.09); return; }
    if (h == null || isNaN(h) || h < 0 || sp < 1) return;
    var r = 0.4 + 0.08 * sp, r2 = r * r;
    measureVel(s.x, sp * Math.sin(h * Math.PI / 180), r2);
    measureVel(s.y, sp * Math.cos(h * Math.PI / 180), r2);
  };
  Smoother.prototype._out = function (outlier, fresh) {
    var s = this.s, lat = s.lat0 + s.y.p / M_LAT, lon = s.lon0 + s.x.p / s.kx;
    var sd = Math.sqrt(Math.max(s.x.a, s.y.a));
    var sp = Math.sqrt(s.x.v * s.x.v + s.y.v * s.y.v);
    return { lat: lat, lon: lon, acc: Math.max(2, sd / SIGMA_PER_ACC), speed: sp,
      course: sp > 1 ? norm(Math.atan2(s.x.v, s.y.v) * 180 / Math.PI) : null, outlier: !!outlier, fresh: !!fresh };
  };
  /* f: { lat, lon, acc, t, speed?, course? }  ->  { lat, lon, acc, speed, course, outlier, fresh } */
  Smoother.prototype.push = function (f) {
    var t = f.t || Date.now(), s = this.s;
    if (!s || t - s.t > this.gap || t < s.t - 2000) return this._start(f, t);
    var dt = Math.max(0.05, Math.min(10, (t - s.t) / 1000));
    s.t = Math.max(s.t, t);
    var q = this.accel * this.accel;
    predict(s.x, dt, q); predict(s.y, dt, q);
    var acc = Math.max(3, Math.min(f.acc || 10, 1000)), r = acc * SIGMA_PER_ACC, r2 = r * r;
    var zx = (f.lon - s.lon0) * s.kx, zy = (f.lat - s.lat0) * M_LAT;
    var ix = zx - s.x.p, iy = zy - s.y.p;
    var d2 = ix * ix / (s.x.a + r2) + iy * iy / (s.y.a + r2);
    var outlier = false;
    if (d2 > 11) {
      // Far outside where we expected. A one-off wild reading is ignored. Two in a row that agree with each other
      // (no faster apart than 40 m/s) mean you really are there now: a jump after lost signal, or the phone
      // catching up; take it. Three in a row are believed whatever they say.
      var lb = this.lastBad, agree = false;
      if (lb) {
        var gx = (f.lon - lb.lon) * s.kx, gy = (f.lat - lb.lat) * M_LAT, gdt = Math.max(0.5, (t - lb.t) / 1000);
        agree = Math.sqrt(gx * gx + gy * gy) <= 40 * gdt + Math.max(10, acc);
      }
      this.bad++;
      if (agree || this.bad >= 3) return this._start(f, t);
      this.lastBad = { lat: f.lat, lon: f.lon, t: t };
      outlier = true;
      r2 *= 100;
    } else { this.bad = 0; this.lastBad = null; }
    measurePos(s.x, zx, r2); measurePos(s.y, zy, r2);
    if (!outlier && f.speed != null && f.speed >= 0) this._velocity(f);
    else if (f.speed == null || f.speed < 0) { measureVel(s.x, 0, 16); measureVel(s.y, 0, 16); }   // no speed from the phone: a gentle pull towards standing still
    var v = Math.sqrt(s.x.v * s.x.v + s.y.v * s.y.v);
    if (v > 40) { s.x.v *= 40 / v; s.y.v *= 40 / v; }                                                 // nobody here moves faster than 40 m/s
    return this._out(outlier, false);
  };

  /* ================================================================ line helpers */
  /* A lift or run line made ready for "where along it am I": metres along each point. */
  function shape(pts) {
    var cum = [0], kx = mLon(pts[0][0]);
    for (var i = 1; i < pts.length; i++) {
      var dx = (pts[i][1] - pts[i - 1][1]) * kx, dy = (pts[i][0] - pts[i - 1][0]) * M_LAT;
      cum.push(cum[i - 1] + Math.sqrt(dx * dx + dy * dy));
    }
    return { pts: pts, cum: cum, len: cum[cum.length - 1] || 1, kx: kx };
  }
  /* Nearest point on the line: distance off it (m) and how far along it (0 to 1). */
  function project(sh, lat, lon) {
    var best = { d: Infinity, at: 0 }, pts = sh.pts, kx = sh.kx;
    for (var i = 0; i + 1 < pts.length; i++) {
      var ax = pts[i][1] * kx, ay = pts[i][0] * M_LAT, bx = pts[i + 1][1] * kx, by = pts[i + 1][0] * M_LAT;
      var px = lon * kx, py = lat * M_LAT, vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy;
      var u = l2 > 0 ? ((px - ax) * vx + (py - ay) * vy) / l2 : 0;
      if (u < 0) u = 0; else if (u > 1) u = 1;
      var dx = px - ax - u * vx, dy = py - ay - u * vy, d = Math.sqrt(dx * dx + dy * dy);
      if (d < best.d) best = { d: d, at: (sh.cum[i] + u * (sh.cum[i + 1] - sh.cum[i])) / sh.len };
    }
    return best;
  }
  function pointAt(sh, at) {
    var s = Math.max(0, Math.min(1, at)) * sh.len, c = sh.cum, i = 0;
    while (i < c.length - 2 && c[i + 1] < s) i++;
    var f = (s - c[i]) / ((c[i + 1] - c[i]) || 1), a = sh.pts[i], b = sh.pts[i + 1] || a;
    return { lat: a[0] + f * (b[0] - a[0]), lon: a[1] + f * (b[1] - a[1]) };
  }

  /* ================================================================ 2. lift lock */
  var START_ALONG = 30;     // metres along the cable, in one direction, before we say you are riding
  var WINDOW = 90000;       // ...within this long (a queue that shuffles forward slowly does not add up)

  function LiftLock(lifts) {
    this.lifts = lifts;
    this.shapes = lifts.map(function (l) { return l.pts && l.pts.length > 1 ? shape(l.pts) : null; });
    this.st = null;
  }
  LiftLock.prototype.reset = function () { this.st = null; this.cool = null; };
  /* pos: the smoothed position { lat, lon, acc, t }; loc: SkiRoute.locate() for that position.
     o.onRunNear: a run is within about 20 m. o.downLift: the lift (index) the route says to ride down now, if any.
     Returns null when not riding, else { lift, index, on: 'up' | 'down', at (0 to 1), lat, lon (on the cable),
     secsLeft, arrived }. */
  LiftLock.prototype.update = function (pos, loc, o) {
    o = o || {};
    var st = this.st, t = pos.t || Date.now(), acc = pos.acc || 10;
    if (st && st.on) {
      var sh = this.shapes[st.i], lift = this.lifts[st.i], pr = project(sh, pos.lat, pos.lon);
      st.far = pr.d > Math.max(60, 2.5 * acc) ? st.far + 1 : 0;
      var along = (pr.at - st.at) * sh.len * (st.on === 'up' ? 1 : -1);
      if (along > 0) { st.at = pr.at; st.moved = t; st.back = 0; }
      else if (along < -60) st.back++;
      else st.back = 0;
      var end = st.on === 'up' ? 1 - st.at : st.at, toEnd = end * sh.len;
      if (toEnd < 25 && !st.arrived) st.arrived = t;
      var gone = st.far >= 3 || st.back >= 3 || t - st.moved > 300000 ||
        (st.arrived && (t - st.arrived > 15000 || pr.d > Math.max(30, acc)));
      if (!gone) {
        var p = pointAt(sh, st.at), speed = lift.minutes ? sh.len / (lift.minutes * 60) : (lift.down ? 5 : 2.3);
        return { lift: lift, index: st.i, on: st.on, at: st.at, lat: p.lat, lon: p.lon,
          secsLeft: Math.max(0, Math.round(toEnd / speed)), arrived: !!st.arrived };
      }
      this.st = st = null;
      if (pr.d <= 30) { this.cool = { i: this.lifts.indexOf(lift), t: t }; return null; }   // just got off: not the same lift again at once
    }
    var near = loc && loc.lift && loc.liftDist <= Math.max(30, Math.min(acc * 1.5, 50));
    if (!near) { this.st = null; return null; }
    var i = this.lifts.indexOf(loc.lift);
    if (i < 0 || !this.shapes[i]) { this.st = null; return null; }
    if (this.cool && this.cool.i === i && t - this.cool.t < 30000) return null;
    var nr = loc.nearRun && loc.nearRun.pts && loc.runDist < 15 ? loc.nearRun : null;
    var runAt = nr ? project(this._runShape(nr), pos.lat, pos.lon).at * this._runShape(nr).len : 0;
    if (!st || st.i !== i) { this.st = { i: i, at0: loc.liftAt, t0: t, on: false, skied: 0, run: nr, runAt: runAt }; return null; }
    // metres skied down a run since this started: a run beside a lift line can look like riding it, but on a run
    // you move from its top towards its bottom, and nobody rides a lift that way
    if (nr && nr === st.run) st.skied += runAt - st.runAt;
    st.run = nr; st.runAt = runAt;
    if (t - st.t0 > WINDOW || pos.fresh) { st.at0 = loc.liftAt; st.t0 = t; st.skied = 0; return null; }
    var len = this.shapes[i].len, moved = (loc.liftAt - st.at0) * len;
    if (Math.abs(moved) > START_ALONG && st.skied > 0.5 * Math.abs(moved)) { st.at0 = loc.liftAt; st.t0 = t; st.skied = 0; return null; }
    // riding down is rare (only gondolas, only when there is no easy run). It counts when the route says to ride
    // this one down, or when it starts at the top station well away from any run.
    var told = o.downLift === i;
    if (moved > START_ALONG) st.on = 'up';
    else if (moved < -START_ALONG && loc.lift.down && (told || (moved < -1.5 * START_ALONG && !o.onRunNear && st.at0 > 1 - Math.max(0.12, 120 / len)))) st.on = 'down';
    if (!st.on) {
      // moved back down the line (skied down beside it, or a jump): measure from here, so a ride up that starts
      // now is seen at once
      if (moved < -START_ALONG) { st.at0 = loc.liftAt; st.t0 = t; st.skied = 0; }
      return null;
    }
    st.at = loc.liftAt; st.moved = t; st.far = 0; st.back = 0; st.arrived = 0;
    return this.update(pos, loc, o);
  };
  LiftLock.prototype._runShape = function (r) {
    this.runShapes = this.runShapes || new Map();
    var sh = this.runShapes.get(r);
    if (!sh) { sh = shape(r.pts); this.runShapes.set(r, sh); }
    return sh;
  };

  /* ================================================================ 3. run name hold */
  function RunHold() { this.held = null; this.shape = null; this.count = 0; }
  RunHold.prototype.reset = function () { this.held = null; this.shape = null; this.count = 0; };
  /* loc: SkiRoute.locate() for the smoothed position. Returns the run to show (or null). */
  RunHold.prototype.update = function (pos, loc) {
    var c = loc ? loc.run : null, acc = pos.acc || 10;
    if (c && c.byArea) { this.reset(); return c; }          // open areas are told by their outline, already steady
    if (!this.held || !this.held.pts) { this.take(c); return c; }
    if (c === this.held) { this.count = 0; return c; }
    var hd = project(this.shape, pos.lat, pos.lon).d;
    var keep = c ? hd <= Math.max(12, Math.min(acc * 1.5, 30)) : hd <= 45;
    if (!keep) { this.take(c); return c; }
    if (c && loc.runDist < hd - 5) {
      if (++this.count >= 2) { this.take(c); return c; }
    } else this.count = 0;
    return this.held;
  };
  RunHold.prototype.take = function (r) {
    this.held = r && r.pts ? r : null;
    this.shape = this.held ? shape(r.pts) : null;
    this.count = 0;
  };

  /* ================================================================ 4. compass heading */
  /* Phone makers' advice (Apple's headingFilter, 16 Dec research): report a turn only when it is bigger than a few
     degrees, not every shake of the hand. So the arrow and the map hold still while you stand, start moving once
     the phone has really turned more than BAND degrees, follow the turn, and stop again when it settles. A still
     arrow means the map does not have to be drawn again, which is what kept the phone busy (and laggy) in v18. */
  var FAST_TAU = 30;      // ms: the quick average of the last few readings, which a turn follows
  var SLOW_TAU = 250;     // ms: the calm average, which decides when a turn starts and ends
  var BAND = 5;           // degrees: a smaller change while standing is ignored (Apple's own example uses 5)
  var STILL_DEG = 1;      // a turn has ended once the calm average stays within this many degrees...
  var STILL_MS = 300;     // ...for this long
  function Heading(o) {
    o = o || {};
    this.band = o.band != null ? o.band : BAND;
    this.raw = null; this.fast = null; this.slow = null; this.target = null; this.shown = null;
    this.t = 0; this.rawT = 0; this.acc = null; this.moving = false; this.anchor = null; this.anchorT = 0;
  }
  /* h: degrees from north (0 to 360) as the phone reports it; t: ms; acc: the iPhone's own compass accuracy (degrees).
     Returns true when the heading the arrow is heading for has changed (so a screen frame is worth drawing). */
  Heading.prototype.push = function (h, t, acc) {
    if (h == null || isNaN(h)) return false;
    h = norm(h);
    if (acc != null && !isNaN(acc)) this.acc = acc;
    if (this.raw === null) {
      this.raw = this.fast = this.slow = this.target = this.shown = this.anchor = h;
      this.t = this.rawT = this.anchorT = t;
      this.moving = true;          // the first reading is as shaky as any: settle on the calm average once it has one
      return true;
    }
    var dt = Math.max(0, Math.min(250, t - this.rawT));
    this.raw = h; this.rawT = t;
    // both averages go round the circle, so 359 to 1 degree is a 2 degree step, not a spin
    this.fast = norm(this.fast + angDiff(this.fast, h) * (1 - Math.exp(-dt / FAST_TAU)));
    this.slow = norm(this.slow + angDiff(this.slow, h) * (1 - Math.exp(-dt / SLOW_TAU)));
    var before = this.target;
    if (this.moving) {
      if (Math.abs(angDiff(this.anchor, this.slow)) > STILL_DEG) { this.anchor = this.slow; this.anchorT = t; }
      if (t - this.anchorT > STILL_MS) { this.moving = false; this.target = this.slow; }   // settled: rest on the calm value
      else this.target = this.fast;
    } else if (Math.abs(angDiff(this.target, this.fast)) > this.band && Math.abs(angDiff(this.target, this.slow)) > this.band / 2) {
      this.moving = true; this.target = this.fast; this.anchor = this.slow; this.anchorT = t;
    }
    return this.target !== before;
  };
  /* Call once a screen frame. Returns { h, settled }; settled means nothing will change until the next reading. */
  Heading.prototype.step = function (now) {
    if (this.raw === null) return { h: null, settled: true };
    // at most about one frame's worth: after a pause (the screen loop sleeps while nothing moves) the first frame
    // of a turn must still glide, not jump most of the way at once
    var dt = Math.max(0, Math.min(20, now - this.t));
    this.t = now;
    var d = angDiff(this.shown, this.target), ad = Math.abs(d);
    if (ad < 0.25) { this.shown = this.target; return { h: this.shown, settled: true }; }
    var tau = ad > 25 ? 35 : ad > 8 ? 55 : 90;
    this.shown = norm(this.shown + d * (1 - Math.exp(-dt / tau)));
    return { h: this.shown, settled: false };
  };

  /* ================================================================ 5. the way ahead at the top (17 Dec)
     Charlie: "stop auto rotating the navigation, set me in the direction where I'm supposed to be going, like Google
     Maps". While navigating, the top of the map points along the route; the direction comes from route.js (the point
     160 m further along the way), never from the compass. The map only turns when the way ahead has turned more than
     WAY_BAND degrees, then glides round steadily, so the bends of one run and GPS wobble leave it still. */
  var WAY_BAND = 20, WAY_CALM = 3, WAY_TAU = 450;   // 450 ms: one reading a second blends into one steady turn
  function WayUp() { this.target = null; this.last = null; this.track = false; this.calm = 0; this.turns = 0; this.t = 0; }
  WayUp.prototype.reset = function () { this.target = null; this.last = null; this.track = false; this.calm = 0; };
  /* A new way-ahead direction (about once a second). Holding, the map stays put until the way ahead is more than
     WAY_BAND degrees off; then it follows the way round the bend, as one smooth turn, until the direction is steady
     again (two readings within WAY_CALM degrees). Returns true when the direction to show has changed. */
  WayUp.prototype.push = function (b) {
    if (b === null || b === undefined || isNaN(b)) return false;
    b = norm(b);
    if (this.target === null) { this.target = this.last = b; this.turns++; return true; }
    var before = this.target;
    if (!this.track && Math.abs(angDiff(this.target, b)) > WAY_BAND) { this.track = true; this.calm = 0; this.turns++; }
    if (this.track) {
      if (Math.abs(angDiff(this.last, b)) < WAY_CALM) { if (++this.calm >= 2) this.track = false; } else this.calm = 0;
      this.target = b;
    }
    this.last = b;
    return Math.abs(angDiff(before, this.target)) > 0.05;
  };
  /* Once a screen frame: from the map's bearing now toward the one wanted. Returns { b, settled }. */
  WayUp.prototype.step = function (cur, want, now) {
    var dt = Math.max(0, Math.min(34, now - this.t));
    this.t = now;
    var d = angDiff(cur, want);
    if (Math.abs(d) < 0.2) return { b: norm(want), settled: true };
    return { b: norm(cur + d * (1 - Math.exp(-dt / WAY_TAU))), settled: false };
  };

  return { Smoother: Smoother, LiftLock: LiftLock, RunHold: RunHold, Heading: Heading, WayUp: WayUp, WAY_BAND: WAY_BAND,
    shape: shape, project: project, pointAt: pointAt, angDiff: angDiff };
});
