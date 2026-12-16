'use strict';
/* Place-to-place routes on the Go tab (16 Dec, Charlie: "map everything from places to places, ex how to take the
   gondola to the top but still take the green lane down"). The planning itself is checked by tests/plan.test.js. */
const { AT, phone, hittable, tapVisible } = require('./_mobile');

const typeIn = (t, text) => t.js(`(function () { var q = document.getElementById('q'); q.value = ${JSON.stringify(text)}; q.dispatchEvent(new Event('input')); return document.querySelectorAll('#q-rows [data-hit]').length; })()`, 'type "' + text + '" in the search box');
const tapHit = (t, pattern) => t.js(`(function () { var b = Array.prototype.filter.call(document.querySelectorAll('#q-rows [data-hit]'), function (x) { return ${pattern}.test(x.innerText); })[0]; if (!b) return false; b.click(); return b.innerText.split('\\n')[0]; })()`, 'tap the result matching ' + pattern);

/* In the page: one GPS reading every 8 m along the steps of the current route, from step a to step b. */
const RIDE = (a, b) => `(function () {
  var N = __ski.data.graph.nodes, steps = __ski.route.plan.steps, pts = [];
  for (var k = ${a}; k <= ${b}; k++) steps[k].nodes.forEach(function (n) { pts.push([N[n][0], N[n][1]]); });
  var sh = SkiMotion.shape(pts), n = Math.max(2, Math.round(sh.len / 8)), seen = [], t = window.__rideT || (Date.now() - 3600000);
  for (var i = 0; i <= n; i++) {
    var q = SkiMotion.pointAt(sh, i / n); t += 1000;
    Ski.test.pos({ lat: q.lat, lon: q.lon, acc: 5, speed: 8, t: t });
    if (!__ski.route) { seen.push('arrived'); break; }
    if (seen[seen.length - 1] !== __ski.route.step) seen.push(__ski.route.step);
  }
  window.__rideT = t;
  return seen;
})()`;

module.exports = [
  {
    name: 'plan-lap',
    about: 'Charlie\'s example: Ace Gondola up, the green way down. The lap list puts gondolas first; the route rides Ace Gondola and only green runs after it; riding the whole lap moves through the steps in order and arrives only at the end.',
    run: async (t) => {
      // stand at the bottom of Ace Gondola: the lap starts and ends here
      await t.goto('?at=42.86150,140.69770');
      await t.ready();
      await t.tap('#tabs [data-tab="go"]');
      await t.waitFor(`!!document.querySelector('#plan-card') && !!document.querySelector('#laps [data-lap]')`, 'the From / To card and the "Up and back down" list', 5000);
      await t.expect(`/Ace Gondola|Gondola/.test(document.querySelector('#laps [data-lap]').innerText)`, 'a gondola is first in the list');
      const gi = await t.js(`__ski.data.lifts.findIndex(function (l) { return l.name === 'Ace Gondola'; })`, 'find Ace Gondola');
      await t.expect(`!!document.querySelector('#laps [data-lap="${gi}"]')`, 'Ace Gondola is in the list (green all the way down)');
      await t.tap(`#laps [data-lap="${gi}"]`);
      await t.waitFor(`!!__ski.route && __ski.view === 'route'`, 'the lap', 5000);
      await t.expect(`/Up Ace Gondola and back down/.test(document.querySelector('#sheet-body h2').innerText)`, 'the title says "Up Ace Gondola and back down"');
      const shape = await t.js(`(function () { var st = __ski.route.plan.steps, up = st.findIndex(function (s) { return s.kind === 'up'; });
        return { up: up, upLift: up >= 0 ? st[up].lift : null, after: st.slice(up + 1).filter(function (s) { return s.kind === 'run'; }).map(function (s) { return s.diff; }), n: st.length, legs: __ski.route.plan.legs.length }; })()`, 'look at the steps');
      await t.expect(`${shape.upLift} === ${gi}`, 'the lift ridden is Ace Gondola');
      await t.expect(`${JSON.stringify(shape.after)}.every(function (d) { return d === 0; })`, 'after the gondola, every run is green (' + shape.after.length + ' runs)');
      await t.wait(1500);
      await t.expect(`!!__ski.route && __ski.route.step === 0`, 'starting where it ends does not count as already arrived');
      await t.expect(`JSON.stringify(__map.getPaintProperty('route-halo', 'line-color')).indexOf('#8b5cf6') >= 0 && __map.querySourceFeatures('route').some(function (f) { return f.properties.kind === 'lift'; })`, 'the gondola ride is drawn violet');
      await t.shot('lap-planned');
      // ride it: up the gondola, then down the steps
      const up = await t.js(RIDE(shape.up, shape.up), 'ride up Ace Gondola (one reading every 8 m)');
      await t.expect(`!!__ski.route && __ski.route.step >= ${shape.up}`, 'at the top, the directions are past the gondola (steps seen: ' + up.join(', ') + ')');
      await t.expect(`__ski.route.plan.legs.length === 3 && __ski.route.plan.steps.length === ${shape.n}`, 'riding the gondola never made it work out a new way (the same lap, all three legs)');
      await t.expect(`${JSON.stringify(up)}.filter(function (x) { return x !== 'arrived'; }).every(function (x, i, a) { return i === 0 || x >= a[i - 1]; })`, 'the step number only goes forward on the way up');
      const down = await t.js(RIDE(shape.up + 1, shape.n - 1), 'ski the green way down');
      await t.expect(`${JSON.stringify(down)}.filter(function (x) { return x !== 'arrived'; }).every(function (x, i, a) { return i === 0 || x >= a[i - 1]; })`, 'the step number only goes forward on the way down (' + down.join(', ') + ')');
      await t.expect(`${JSON.stringify(down)}.indexOf('arrived') >= 0 && !__ski.route`, 'back at the bottom, it says you have arrived');
      await t.clean('after the lap');
    }
  },
  {
    name: 'route-gondola-ride',
    about: 'An ordinary route with a gondola in it (to King Holiday Pair #1, up Ace Gondola): riding it keeps the same route all the way, no "new way" halfway up the gondola, and arrives at the end.',
    run: async (t) => {
      await t.goto(AT + '&go=1');
      await t.ready();
      await t.waitFor(`!!__ski.route`, 'a route', 5000);
      const n = await t.js(`__ski.route.plan.steps.length`, 'count the steps');
      const before = await t.js(`JSON.stringify(__ski.route.plan.steps.map(function (s) { return s.kind + s.name; }))`, 'note the steps');
      const up = await t.js(`__ski.route.plan.steps.findIndex(function (s) { return s.kind === 'up'; })`, 'find the gondola step');
      await t.js(RIDE(0, up), 'walk over and ride the gondola up');
      await t.expect(`!!__ski.route && JSON.stringify(__ski.route.plan.steps.map(function (s) { return s.kind + s.name; })) === ${JSON.stringify(before)}`, 'still the same route at the top of the gondola');
      await t.expect(`document.getElementById('toast').hidden || document.getElementById('toast').textContent.indexOf('New way') < 0`, 'no "new way worked out" on the gondola');
      const rest = await t.js(RIDE(up + 1, n - 1), 'ski the rest');
      await t.expect(`${JSON.stringify(rest)}.indexOf('arrived') >= 0`, 'it arrives at the end (' + rest.join(', ') + ')');
      await t.clean('after the gondola route');
    }
  },
  {
    name: 'plan-to-and-stop',
    about: 'To: any place from search (a restaurant), then a stop on the way (toilets): the route goes through the stop; tops of lifts can be chosen; Close leaves the chooser.',
    run: async (t) => {
      await t.goto(AT);
      await t.ready();
      await t.tap('#tabs [data-tab="go"]');
      await t.tap('#plan-card [data-act="pick-to"]');
      await t.waitFor(`__ski.view === 'search' && __ski.pick === 'to'`, 'the place chooser for "To"', 3000);
      await t.expect(`/Where to\\?/.test(document.querySelector('#sheet-body h2').innerText) && !!document.querySelector('[data-pickme]')`, 'it says "Where to?" and offers where I am now');
      await typeIn(t, 'ace gondola');
      await t.expect(`Array.prototype.some.call(document.querySelectorAll('#q-rows [data-hit]'), function (b) { return /Top of Ace Gondola/.test(b.innerText); })`, 'the top of a lift can be chosen');
      await typeIn(t, 'kumo');
      const picked = await tapHit(t, /Kumo/i);
      await t.waitFor(`!!__ski.route && __ski.view === 'route' && __ski.plan.to && /Kumo/i.test(__ski.plan.to.name)`, 'a route to ' + picked, 5000);
      await t.expect(`__ski.route.plan.legs.length === 1 && !__ski.route.preview`, 'from where I am, with live directions');
      const direct = await t.js(`__ski.route.plan.minutes`, 'note the time');
      await t.tap('#sheet-body [data-act="end"]');
      await t.waitFor(`__ski.view === 'idle' && __ski.tab === 'go' && /Kumo/i.test(document.querySelector('#plan-card').innerText)`, 'the card keeps the place', 3000);
      await t.tap('[data-act="pick-via"]');
      await t.waitFor(`__ski.pick === 'via'`, 'the chooser for a stop', 3000);
      await typeIn(t, '');
      await t.tap('#q-chips [data-filter="toilets"]');
      await t.waitFor(`document.querySelectorAll('#q-rows [data-hit]').length > 0`, 'toilets listed', 3000);
      await t.tap('#q-rows [data-hit="0"]');
      await t.waitFor(`!!__ski.route && __ski.route.plan.legs.length === 2 && !!__ski.plan.via`, 'a route with the stop', 5000);
      await t.expect(`(function () { var v = __ski.plan.via.nodes[0]; return __ski.route.plan.steps.some(function (s) { return s.nodes.indexOf(v) >= 0; }) || __ski.route.plan.legs[0].end === v; })()`, 'the way goes through the stop');
      await t.expect(`/via/.test(document.querySelector('#sheet-body h2').innerText) && __ski.route.plan.minutes >= ${direct}`, 'the title names the stop, and it takes no less time than going straight there');
      await t.shot('route-with-stop');
      // the chooser closes cleanly
      await t.tap('#sheet-body [data-act="end"]');
      await t.tap('[data-act="pick-from"]');
      await t.waitFor(`__ski.pick === 'from'`, 'the chooser for "From"', 3000);
      await t.tap('#sheet-body [data-act="close"]');
      await t.waitFor(`__ski.pick === null && __ski.view === 'idle'`, 'Close leaves the chooser', 3000);
      await t.clean('after To and a stop');
    }
  },
  {
    name: 'plan-from-elsewhere',
    about: 'From: another place (top of a lift at Hanazono) to a lift at Hirafu. It is a preview that does not follow the dot, says so, and "Plan from where I am" makes it live; Swap swaps.',
    run: async (t) => {
      await t.goto(AT);
      await t.ready();
      await t.tap('#tabs [data-tab="go"]');
      await t.tap('#plan-card [data-act="pick-from"]');
      await typeIn(t, 'hanazono hooded');
      await tapHit(t, /Top of Hanazono Hooded/);
      await t.waitFor(`__ski.plan.from && /Top of Hanazono Hooded/.test(__ski.plan.from.name) && __ski.tab === 'go'`, 'From is the top of Hanazono Hooded Lift #1', 3000);
      await t.tap('#plan-card [data-act="pick-to"]');
      await typeIn(t, 'ace family');
      await tapHit(t, /^Ace Family Quad/);
      await t.waitFor(`!!__ski.route && __ski.route.preview === true`, 'a route planned from Hanazono', 5000);
      await t.expect(`(function () { var a = __ski.route.plan.path.start, n = __ski.data.graph.nodes[a], l = __ski.data.lifts.filter(function (x) { return /Hanazono Hooded/.test(x.name); })[0]; return SkiRoute.dist(n[0], n[1], l.pts[l.pts.length - 1][0], l.pts[l.pts.length - 1][1]) < 40; })()`, 'it starts at the top of Hanazono Hooded Lift #1');
      await t.expect(`!!document.querySelector('#sheet-body [data-act="plan-from-me"]') && /Planned from/.test(document.getElementById('sheet-body').innerText)`, 'it says it is planned from there, with "Plan from where I am"');
      const before = await t.js(`JSON.stringify(__ski.route.plan.steps.map(function (s) { return s.name; }))`, 'note the steps');
      await t.js(`Ski.test.pos({ lat: 42.860849, lon: 140.697027, acc: 5, speed: 0 }); true`, 'the phone is somewhere else entirely (on Family)');
      await t.expect(`!!__ski.route && __ski.route.preview && JSON.stringify(__ski.route.plan.steps.map(function (s) { return s.name; })) === ${JSON.stringify(before)}`, 'a preview is not re-planned from the dot');
      await t.shot('planned-from-hanazono');
      await t.tap('#sheet-body [data-act="plan-from-me"]');
      await t.waitFor(`!!__ski.route && !__ski.route.preview && __ski.plan.from === null`, '"Plan from where I am" makes it live', 5000);
      // swap: from Ace Family Quad back to where I am now
      await t.tap('#sheet-body [data-act="end"]');
      await t.tap('#plan-card [data-act="plan-swap"]');
      await t.waitFor(`!!__ski.route && __ski.plan.from && /Ace Family Quad/.test(__ski.plan.from.name) && /Where I am now/.test(__ski.plan.to.name)`, 'Swap: from Ace Family Quad to where I am now', 5000);
      await t.clean('after From elsewhere');
    }
  },
  {
    name: 'plan-small-phone',
    about: '320×568: the From / To card and the lap list can be reached and tapped; the chooser\'s search box is on screen.',
    run: async (t) => {
      await phone(t);
      await tapVisible(t, '#tabs [data-tab="go"]');
      await t.waitFor(hittable('#plan-card [data-act="pick-to"]'), 'the To field is on screen and uncovered', 3000);
      await t.expect(hittable('#plan-card [data-act="plan-swap"]'), 'the swap button can be tapped');
      await tapVisible(t, '#plan-card [data-act="pick-to"]');
      await t.waitFor(`__ski.pick === 'to'`, 'the chooser', 3000);
      await t.expect(`(function () { var q = document.getElementById('q'), b = q.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight && b.width > 200; })()`, 'the search box is on screen');
      await t.shot('chooser-small-phone');
      await t.tap('#sheet-body [data-act="close"]');
      await t.clean('after the small phone');
    }
  },
  {
    name: 'plan-chinese',
    about: 'The Go tab card, the lap list, the chooser and a lap in Chinese: nothing untranslated.',
    run: async (t) => {
      await t.goto('?at=42.86150,140.69770&lang=zh');
      await t.ready();
      await t.tap('#tabs [data-tab="go"]');
      await t.waitFor(`!!document.querySelector('#plan-card') && /从/.test(document.querySelector('#plan-card').innerText)`, 'the card in Chinese', 5000);
      await t.expect(`!window.SkiI18n || SkiI18n.missing().length === 0`, 'nothing untranslated on the Go tab');
      await t.tap('#plan-card [data-act="pick-to"]');
      await t.waitFor(`__ski.pick === 'to'`, 'the chooser', 3000);
      await t.expect(`SkiI18n.missing().length === 0`, 'nothing untranslated in the chooser');
      await t.tap('#sheet-body [data-act="close"]');
      await t.tap('#laps [data-lap]');
      await t.waitFor(`!!__ski.route`, 'a lap', 5000);
      await t.expect(`SkiI18n.missing().length === 0`, 'nothing untranslated in the lap');
      await t.shot('lap-chinese');
      await t.clean('after Chinese');
    }
  }
];
