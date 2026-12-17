/* The way-finder: works out which runs and lifts to take, and which run you are on.
   No map drawing in here, so the same file runs in the phone and in the tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SkiRoute = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var T_RUN = 0, T_UP = 1, T_DOWN = 2, T_LINK = 3;
  var F_FLAT = 1, F_WALK = 2;
  var RUN_SPEED = 2.5;      // metres a second, a beginner's pace with stops
  var LIFT_WAIT = 180;      // seconds queuing and loading

  function rad(d) { return d * Math.PI / 180; }

  function dist(aLat, aLon, bLat, bLon) {
    var la = rad((aLat + bLat) / 2);
    var dx = (bLon - aLon) * Math.cos(la) * 111320;
    var dy = (bLat - aLat) * 110540;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function bearing(aLat, aLon, bLat, bLon) {
    var la = rad((aLat + bLat) / 2);
    var dx = (bLon - aLon) * Math.cos(la) * 111320;
    var dy = (bLat - aLat) * 110540;
    return (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  }

  /* Distance from a point to the line a-b, and how far along it (0 to 1) the nearest point is. */
  function toSegment(lat, lon, aLat, aLon, bLat, bLon) {
    var la = rad(lat);
    var kx = Math.cos(la) * 111320, ky = 110540;
    var px = (lon - aLon) * kx, py = (lat - aLat) * ky;
    var vx = (bLon - aLon) * kx, vy = (bLat - aLat) * ky;
    var len2 = vx * vx + vy * vy;
    var t = len2 > 0 ? (px * vx + py * vy) / len2 : 0;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    var dx = px - t * vx, dy = py - t * vy;
    return { d: Math.sqrt(dx * dx + dy * dy), t: t };
  }

  function toLine(lat, lon, pts) {
    var best = { d: Infinity, seg: 0, t: 0 };
    for (var i = 0; i + 1 < pts.length; i++) {
      var r = toSegment(lat, lon, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
      if (r.d < best.d) best = { d: r.d, seg: i, t: r.t };
    }
    return best;
  }

  function inRing(lat, lon, ring) {
    var inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var yi = ring[i][0], xi = ring[i][1], yj = ring[j][0], xj = ring[j][1];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function prepare(data) {
    var n = data.graph.nodes.length, adj = new Array(n), i;
    for (i = 0; i < n; i++) adj[i] = [];
    data.graph.edges.forEach(function (e, idx) { adj[e[0]].push(idx); });
    var boxes = function (pts) {
      var b = [90, 180, -90, -180];
      pts.forEach(function (p) {
        if (p[0] < b[0]) b[0] = p[0]; if (p[1] < b[1]) b[1] = p[1];
        if (p[0] > b[2]) b[2] = p[0]; if (p[1] > b[3]) b[3] = p[1];
      });
      return b;
    };
    return {
      data: data, adj: adj,
      runBox: data.runs.map(function (r) { return boxes(r.pts); }),
      areaBox: data.areas.map(function (a) { return boxes(a.ring); }),
      liftBox: data.lifts.map(function (l) { return boxes(l.pts); })
    };
  }

  /* opts: level (0 green only, 1 green and red, 3 everything), board (true for snowboarders),
     closedLifts / closedRuns (objects keyed by id), strict (true = never use a run above the level). */
  function edgeCost(net, e, o) {
    var d = net.data, type = e[2], len = e[4], flag = e[5];
    if (type === T_RUN) {
      var run = d.runs[e[3]];
      if (o.closedRuns && o.closedRuns[run.id]) return Infinity;
      var c = len / RUN_SPEED;
      if (run.diff > o.level) {
        if (o.strict) return Infinity;
        c *= run.diff >= 2 ? 150 : 40;
      } else if (run.diff > 0) {
        c *= 1.3;
      }
      if ((flag & F_FLAT) && o.board) c *= 2.5;
      return c;
    }
    if (type === T_UP || type === T_DOWN) {
      var lift = d.lifts[e[3]];
      if (o.closedLifts && o.closedLifts[lift.id]) return Infinity;
      if (type === T_DOWN && o.noDown) return Infinity;
      return lift.minutes * 60 + LIFT_WAIT + (type === T_DOWN ? 300 : 0);
    }
    return len / ((flag & F_WALK) ? 0.9 : 1.5) + 4;
  }

  function Heap() { this.a = []; }
  Heap.prototype.push = function (k, v) {
    var a = this.a, i = a.length;
    a.push([k, v]);
    while (i > 0) {
      var p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      var t = a[p]; a[p] = a[i]; a[i] = t; i = p;
    }
  };
  Heap.prototype.pop = function () {
    var a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      var i = 0, n = a.length;
      for (;;) {
        var l = 2 * i + 1, r = l + 1, m = i;
        if (l < n && a[l][0] < a[m][0]) m = l;
        if (r < n && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        var t = a[m]; a[m] = a[i]; a[i] = t; i = m;
      }
    }
    return top;
  };

  function visitPaths(net, start, goals, o, visit) {
    var edges = net.data.graph.edges, n = net.adj.length;
    var best = new Float64Array(n).fill(Infinity), via = new Int32Array(n).fill(-1);
    var pending = new Set(goals);
    if (!pending.size) return;
    var heap = new Heap();
    best[start] = 0;
    heap.push(0, start);
    while (heap.a.length) {
      var top = heap.pop(), cost = top[0], u = top[1];
      if (cost > best[u]) continue;
      if (pending.delete(u)) {
        var path = [], at = u;
        while (via[at] >= 0) { path.push(via[at]); at = edges[via[at]][0]; }
        path.reverse();
        if (visit({ edges: path, cost: cost, end: u, start: start }) || !pending.size) return;
      }
      var out = net.adj[u];
      for (var i = 0; i < out.length; i++) {
        var e = edges[out[i]], c = edgeCost(net, e, o);
        if (c === Infinity) continue;
        var nc = cost + c;
        if (nc < best[e[1]]) { best[e[1]] = nc; via[e[1]] = out[i]; heap.push(nc, e[1]); }
      }
    }
  }

  function search(net, start, goals, o) {
    var found = null;
    visitPaths(net, start, goals, o, function (path) { found = path; return true; });
    return found;
  }

  /* Every point you can get to from start within the level (used to grey out places you can't reach). */
  function reachable(net, start, o) {
    var edges = net.data.graph.edges, seen = {}, stack = [start];
    var oo = Object.assign({}, o, { strict: true });
    seen[start] = true;
    while (stack.length) {
      var u = stack.pop(), out = net.adj[u];
      for (var i = 0; i < out.length; i++) {
        var e = edges[out[i]];
        if (seen[e[1]] || edgeCost(net, e, oo) === Infinity) continue;
        seen[e[1]] = true;
        stack.push(e[1]);
      }
    }
    return seen;
  }

  function turnWord(net, nodesBefore, nodesAfter) {
    var N = net.data.graph.nodes;
    function span(list, fromEnd) {
      var a, b, i, travelled = 0;
      if (fromEnd) {
        b = list[list.length - 1]; a = b;
        for (i = list.length - 2; i >= 0 && travelled < 60; i--) {
          travelled += dist(N[list[i]][0], N[list[i]][1], N[a][0], N[a][1]); a = list[i];
        }
      } else {
        a = list[0]; b = a;
        for (i = 1; i < list.length && travelled < 60; i++) {
          travelled += dist(N[b][0], N[b][1], N[list[i]][0], N[list[i]][1]); b = list[i];
        }
      }
      if (travelled < 15) return null;
      return bearing(N[a][0], N[a][1], N[b][0], N[b][1]);
    }
    var b1 = span(nodesBefore, true), b2 = span(nodesAfter, false);
    if (b1 === null || b2 === null) return '';
    var turn = ((b2 - b1 + 540) % 360) - 180;
    if (Math.abs(turn) < 30) return 'straight';
    if (Math.abs(turn) > 150) return turn > 0 ? 'sharp right' : 'sharp left';
    return turn > 0 ? 'right' : 'left';
  }

  /* Turn a path into the short list of steps a person reads. */
  function steps(net, path, o) {
    var d = net.data, E = d.graph.edges, raw = [], cur = null;
    path.edges.forEach(function (ei) {
      var e = E[ei], type = e[2], key, s;
      if (type === T_RUN) { var r = d.runs[e[3]]; key = 'r|' + r.name + '|' + r.diff; }
      else if (type === T_UP) key = 'u|' + e[3];
      else if (type === T_DOWN) key = 'd|' + e[3];
      else key = 'l';
      if (!cur || cur.key !== key) {
        s = { key: key, type: type, ref: e[3], len: 0, flat: 0, walk: 0, nodes: [e[0]], edges: [] };
        raw.push(s); cur = s;
      }
      cur.len += e[4];
      if (type === T_RUN && (e[5] & F_FLAT)) cur.flat += e[4];
      if (type === T_LINK && (e[5] & F_WALK)) cur.walk += e[4];
      cur.nodes.push(e[1]);
      cur.edges.push(ei);
    });

    // Fold away the small joins: hops between runs, and short unnamed trails that are within the level.
    var kept = [];
    raw.forEach(function (s) {
      var prev = kept[kept.length - 1];
      var smallLink = s.type === T_LINK && s.walk < 60;
      var run = s.type === T_RUN ? d.runs[s.ref] : null;
      var smallTrail = run && !run.name && s.len < 120 && run.diff <= o.level;
      if ((smallLink || smallTrail) && prev && prev.type !== T_UP && prev.type !== T_DOWN) {
        prev.len += smallTrail ? s.len : 0;
        prev.flat += s.flat;
        prev.nodes = prev.nodes.concat(s.nodes.slice(1));
        prev.edges = prev.edges.concat(s.edges);
        return;
      }
      if (smallLink || smallTrail) { s.fold = true; }
      if (prev && prev.key === s.key && !s.fold) {
        prev.len += s.len; prev.flat += s.flat; prev.walk += s.walk;
        prev.nodes = prev.nodes.concat(s.nodes.slice(1));
        prev.edges = prev.edges.concat(s.edges);
        return;
      }
      kept.push(s);
    });
    // A folded step at the very start joins the step after it.
    for (var i = 0; i < kept.length - 1; i++) {
      if (kept[i].fold) {
        kept[i + 1].nodes = kept[i].nodes.concat(kept[i + 1].nodes.slice(1));
        kept[i + 1].edges = kept[i].edges.concat(kept[i + 1].edges);
        if (kept[i].type === T_RUN) kept[i + 1].len += kept[i].len;
        kept.splice(i, 1); i--;
      }
    }
    if (kept.length > 1 && kept[kept.length - 1].fold) {
      var tail = kept.pop(), before = kept[kept.length - 1];
      before.nodes = before.nodes.concat(tail.nodes.slice(1));
      before.edges = before.edges.concat(tail.edges);
    }

    var out = [], seconds = 0, hard = 0, metres = 0;
    kept.forEach(function (s, idx) {
      var step = { nodes: s.nodes, edges: s.edges, len: Math.round(s.len) };
      if (s.type === T_RUN) {
        var r = d.runs[s.ref];
        step.kind = 'run'; step.name = r.name || 'Connecting trail'; step.diff = r.diff;
        step.run = s.ref;
        step.flat = Math.round(s.flat);
        step.above = r.diff > o.level;
        if (step.above) hard++;
        step.seconds = s.len / RUN_SPEED;
        metres += s.len;
        var prev = kept[idx - 1];
        if (prev && prev.type === T_RUN) step.turn = turnWord(net, prev.nodes, s.nodes);
      } else if (s.type === T_UP || s.type === T_DOWN) {
        var l = d.lifts[s.ref];
        step.kind = s.type === T_UP ? 'up' : 'down';
        step.name = l.name; step.lift = s.ref; step.liftType = l.type;
        step.seconds = l.minutes * 60 + LIFT_WAIT;
      } else {
        step.kind = 'walk'; step.name = ''; step.len = Math.round(s.walk || s.len);
        step.seconds = s.len / 0.9;
      }
      seconds += step.seconds;
      out.push(step);
    });
    return { steps: out, minutes: Math.max(1, Math.round(seconds / 60)), above: hard, skiMetres: Math.round(metres) };
  }

  /* The full answer for the screen. clean = true means it never leaves the chosen level. */
  function plan(net, start, goals, o) {
    // 1. ski it within the level.  2. within the level, riding a gondola down where needed.
    // 3. only then accept a harder run, and say so.
    var path = search(net, start, goals, Object.assign({}, o, { strict: true, noDown: true }));
    var clean = true;
    if (!path) path = search(net, start, goals, Object.assign({}, o, { strict: true, noDown: false }));
    if (!path) { path = search(net, start, goals, Object.assign({}, o, { strict: false, noDown: false })); clean = false; }
    return path ? describePlan(net, path, o, clean) : null;
  }

  function describePlan(net, path, o, clean) {
    var res = steps(net, path, o);
    res.clean = clean;
    res.rideDown = res.steps.some(function (s) { return s.kind === 'down'; });
    res.path = path;
    return res;
  }

  /* Classify each destination by the same three passes as plan(), sharing the graph traversal. */
  function planMany(net, start, goals, o) {
    var remaining = new Set(goals), results = new Map();
    function pass(strict, noDown) {
      visitPaths(net, start, remaining, Object.assign({}, o, { strict: strict, noDown: noDown }), function (path) {
        remaining.delete(path.end);
        results.set(path.end, describePlan(net, path, o, strict));
      });
    }
    pass(true, true);
    pass(true, false);
    pass(false, false);
    return goals.map(function (end) { return results.get(end) || null; });
  }

  function nearestNode(net, lat, lon, maxDist) {
    var N = net.data.graph.nodes, best = -1, bd = maxDist || Infinity;
    for (var i = 0; i < N.length; i++) {
      if (Math.abs(N[i][0] - lat) > 0.01 || Math.abs(N[i][1] - lon) > 0.014) continue;
      var dd = dist(lat, lon, N[i][0], N[i][1]);
      if (dd < bd) { bd = dd; best = i; }
    }
    return best < 0 ? null : { node: best, d: bd };
  }

  function inBox(lat, lon, b, pad) {
    return lat >= b[0] - pad && lat <= b[2] + pad && lon >= b[1] - pad * 1.4 && lon <= b[3] + pad * 1.4;
  }

  /* What is under this point: the run (by its marked area first, then its centre line) and the nearest lift. */
  function locate(net, lat, lon) {
    var d = net.data, i, hit;
    var run = null, runD = Infinity, lift = null, liftD = Infinity, liftAt = 0, area = null;
    var close = [];
    for (i = 0; i < d.runs.length; i++) {
      if (!inBox(lat, lon, net.runBox[i], 0.003)) continue;
      hit = toLine(lat, lon, d.runs[i].pts);
      close.push([hit.d, i]);
      if (hit.d < runD) { runD = hit.d; run = i; }
    }
    // Where runs share the same strip of snow (within 4 m of each other), name the easiest one,
    // so a beginner on a green run is not told it is red just because a red run joins it there.
    var also = [];
    if (run !== null) {
      close.forEach(function (c) {
        if (c[1] === run || c[0] > runD + 4) return;
        var r = d.runs[c[1]];
        if (r.diff < d.runs[run].diff || (r.diff === d.runs[run].diff && !d.runs[run].name && r.name)) run = c[1];
      });
      close.forEach(function (c) {
        var r = d.runs[c[1]];
        if (c[0] <= runD + 4 && r.name && r.name !== d.runs[run].name && also.indexOf(r.name) < 0) also.push(r.name);
      });
    }
    for (i = 0; i < d.areas.length; i++) {
      if (!inBox(lat, lon, net.areaBox[i], 0)) continue;
      if (inRing(lat, lon, d.areas[i].ring)) {
        if (area === null || d.areas[i].diff > d.areas[area].diff) area = i;
      }
    }
    for (i = 0; i < d.lifts.length; i++) {
      if (!inBox(lat, lon, net.liftBox[i], 0.002)) continue;
      var pts = d.lifts[i].pts;
      hit = toLine(lat, lon, pts);
      if (hit.d < liftD) {
        liftD = hit.d; lift = i;
        var done = 0, total = 0;
        for (var k = 0; k + 1 < pts.length; k++) {
          var seg = dist(pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]);
          if (k < hit.seg) done += seg; else if (k === hit.seg) done += seg * hit.t;
          total += seg;
        }
        liftAt = total ? done / total : 0;
      }
    }
    var res = { run: null, lift: null, runDist: runD, liftDist: liftD, liftAt: liftAt };
    if (lift !== null) res.lift = d.lifts[lift];
    if (area !== null && !(run !== null && runD < 12)) {
      res.run = { name: d.areas[area].name, diff: d.areas[area].diff, resort: d.areas[area].resort, byArea: true };
      var same = run !== null && d.runs[run].name === d.areas[area].name ? d.runs[run] : null;
      if (same) res.run = Object.assign({ byArea: true }, same, { diff: Math.max(same.diff, d.areas[area].diff) });
    } else if (run !== null && runD <= 35) {
      res.run = d.runs[run];
    }
    res.nearRun = run !== null ? d.runs[run] : null;
    res.also = also;     // other runs on the same strip of snow
    return res;
  }

  /* A way through stops, one leg after another (16 Dec, Charlie: "take the gondola to the top but still take the
     green lane down"). stops is a list of goal lists: [[node], [node, node], ...]. Each leg is planned like plan(),
     from where the last one ended. Null if any leg has no way at all. legs[i] = { from, to } step indexes. */
  function planVia(net, start, stops, o) {
    var at = start, out = { steps: [], minutes: 0, above: 0, skiMetres: 0, clean: true, rideDown: false, legs: [] }, secs = 0;
    for (var i = 0; i < stops.length; i++) {
      var p = plan(net, at, stops[i], o);
      if (!p) return null;
      out.legs.push({ from: out.steps.length, to: out.steps.length + p.steps.length - 1, end: p.path.end, clean: p.clean });
      out.steps = out.steps.concat(p.steps);
      p.steps.forEach(function (s) { secs += s.seconds || 0; });
      out.above += p.above; out.skiMetres += p.skiMetres; out.clean = out.clean && p.clean; out.rideDown = out.rideDown || p.rideDown;
      at = p.path.end;
    }
    out.minutes = Math.max(1, Math.round(secs / 60));
    out.path = { start: start, end: at };
    return out;
  }
  /* Ride one lift up, then the easy way back down to its bottom, starting from wherever you are. */
  function planLap(net, start, liftIndex, o) {
    var l = net.data.lifts[liftIndex];
    var p = planVia(net, start, [[l.b], [l.t], [l.b]], o);
    if (!p) return null;
    p.rides = p.steps.some(function (s) { return s.kind === 'up' && s.lift === liftIndex; });
    var down = p.legs[2];
    p.down = { clean: down.clean, steps: p.steps.slice(down.from, down.to + 1) };
    return p;
  }

  /* Where you are along a planned route: which step, and how far to the end of it.
     fromStep and toStep (optional) only look at those steps, so a way that comes back to where it started does not
     jump to its end at the start. */
  function progress(net, planned, lat, lon, fromStep, toStep) {
    // measured to the line of each step, not to its corner points: a gondola is one straight line from bottom to
    // top, and halfway up you are on it, not 800 m from both ends (16 Dec)
    var last = planned.steps.length - 1, lo = Math.max(0, Math.min(fromStep || 0, last)), hi = toStep == null ? last : Math.min(toStep, last);
    var N = net.data.graph.nodes, best = { d: Infinity, step: lo, at: 0, t: 0 };
    planned.steps.forEach(function (s, si) {
      if (si < lo || si > hi) return;
      var n = s.nodes.length;
      for (var i = 0; i < Math.max(1, n - 1); i++) {
        var a = N[s.nodes[i]], b = N[s.nodes[Math.min(i + 1, n - 1)]], h = toSegment(lat, lon, a[0], a[1], b[0], b[1]);
        if (h.d < best.d) best = { d: h.d, step: si, at: i, t: h.t };
      }
    });
    var s = planned.steps[best.step], left = 0;
    for (var i = best.at; i + 1 < s.nodes.length; i++) {
      var p = N[s.nodes[i]], q = N[s.nodes[i + 1]], seg = dist(p[0], p[1], q[0], q[1]);
      left += i === best.at ? seg * (1 - best.t) : seg;
    }
    return { step: best.step, off: best.d, left: Math.round(left), ahead: ahead(N, planned, best) };
  }

  /* The way ahead (17 Dec, Charlie: "set me in the direction where I'm supposed to be going, like Google Maps"): the
     direction along the next AHEAD metres of the way from where you are on it, across the next steps too. Long enough
     that the bends of one run don't swing it. Near the end the stretch keeps its length and reaches back behind you,
     so the last bends don't swing it either. Null when the whole way is too short to say. */
  var AHEAD = 160;
  function ahead(N, planned, at) {
    var pts = [], cum = [0], here = 0;
    planned.steps.forEach(function (s, si) {
      s.nodes.forEach(function (n, k) {
        var p = N[n], q = pts[pts.length - 1];
        if (q && q[0] === p[0] && q[1] === p[1]) return;
        if (q) cum.push(cum[cum.length - 1] + dist(q[0], q[1], p[0], p[1]));
        pts.push(p);
        if (si === at.step && k === at.at) here = cum[cum.length - 1];
      });
    });
    var st = planned.steps[at.step].nodes, a = N[st[at.at]], b = N[st[Math.min(at.at + 1, st.length - 1)]];
    here += dist(a[0], a[1], b[0], b[1]) * at.t;
    var total = cum[cum.length - 1], to = Math.min(here + AHEAD, total), from = Math.max(0, to - AHEAD);
    function pointAt(d) {
      for (var i = 1; i < cum.length; i++) if (cum[i] >= d) { var u = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * u, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * u]; }
      return pts[pts.length - 1];
    }
    var f = pointAt(from), t = pointAt(to);
    return dist(f[0], f[1], t[0], t[1]) > 15 ? bearing(f[0], f[1], t[0], t[1]) : null;
  }

  return {
    prepare: prepare, plan: plan, planMany: planMany, planVia: planVia, planLap: planLap, search: search, steps: steps, reachable: reachable,
    nearestNode: nearestNode, locate: locate, progress: progress,
    dist: dist, bearing: bearing, toLine: toLine, edgeCost: edgeCost,
    T_RUN: T_RUN, T_UP: T_UP, T_DOWN: T_DOWN, T_LINK: T_LINK, F_FLAT: F_FLAT, F_WALK: F_WALK
  };
});
