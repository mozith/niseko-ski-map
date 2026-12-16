/* Checks place-to-place routes (16 Dec, Charlie: "map everything from places to places, ex how to take the gondola
   to the top but still take the green lane down"). Run:  node tests/plan.test.js [--verbose] */
'use strict';
const path = require('path');
const fs = require('fs');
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
const N = data.graph.nodes;
const lift = (name) => data.lifts.findIndex((l) => l.name === name);
const O = (level) => ({ level: level || 0, board: false, closedLifts: {}, closedRuns: {} });
const near = (lat, lon) => R.nearestNode(net, lat, lon, 300).node;
const FAMILY_SPOT = near(42.860849, 140.697027);
const show = (p) => p.steps.map((s) => s.kind === 'run' ? `${s.name}[${['g', 'r', 'b', 'x'][s.diff]}]` : s.kind === 'up' ? `UP ${s.name}` : s.kind === 'down' ? `DOWN ${s.name}` : 'walk').join(' > ');

console.log('== Up a lift and back down the easy way, for every lift ==');
let laps = 0, green = 0, byGondola = 0, harder = [];
data.lifts.forEach((l, i) => {
  if (l.resort === 'Moiwa' || l.type === 'magic_carpet') return;
  const p = R.planLap(net, l.b, i, O(0));
  laps++;
  if (!check(`${l.name}: a lap from its bottom exists`, !!p)) return;
  check(`${l.name}: the lap rides ${l.name} up`, p.rides && p.steps.some((s) => s.kind === 'up' && s.lift === i), show(p));
  check(`${l.name}: the lap ends back at its bottom`, p.path.end === l.b);
  const after = p.steps.slice(p.legs[2].from);
  check(`${l.name}: the way down starts at its top`, p.legs[1].end === l.t);
  if (p.down.clean) {
    const runs = after.filter((s) => s.kind === 'run');
    check(`${l.name}: "easy way down" really is green all the way (or rides a gondola down)`, runs.every((s) => s.diff === 0), show({ steps: after }));
    if (after.some((s) => s.kind === 'down')) byGondola++; else green++;
  } else harder.push(l.name);
  const secs = p.steps.reduce((a, s) => a + s.seconds, 0);
  check(`${l.name}: the time adds up over the legs`, Math.abs(p.minutes - Math.max(1, Math.round(secs / 60))) <= 1);
});
console.log(`  ${laps} lifts: ${green} have a green way down, ${byGondola} need the gondola back down, ${harder.length} only by a harder run (${harder.join(', ') || '-'})`);
check('the summary matches the lift-top check in routes.test.js (some tops really have no green way down)', green > 10 && harder.length < laps);

console.log('== Charlie\'s example: from the Family run, Ace Gondola to the top, green back down ==');
{
  const g = lift('Ace Gondola'), p = R.planLap(net, FAMILY_SPOT, g, O(0));
  check('a way exists', !!p);
  if (p) {
    const up = p.steps.findIndex((s) => s.kind === 'up');
    check('the first lift ridden is Ace Gondola', up >= 0 && p.steps[up].lift === g, show(p));
    check('getting there is within green', p.steps.slice(0, up).every((s) => s.kind !== 'run' || s.diff === 0));
    const down = p.steps.slice(up + 1);
    check('after the gondola, every run is green, or the gondola is ridden back down', down.every((s) => s.kind !== 'run' || s.diff === 0), show({ steps: down }));
    check('the lap ends at the gondola bottom', p.path.end === data.lifts[g].b);
    if (VERBOSE) console.log('  ' + show(p) + `  (${p.minutes} min)`);
  }
}

console.log('== A stop on the way ==');
{
  const from = data.lifts[lift('Ace Family Quad #1')].b, to = data.lifts[lift('King Gondola')].b;
  const food = data.places.filter((x) => x.kind === 'food').map((x) => ({ x, n: R.nearestNode(net, x.lat, x.lon, 200) })).filter((y) => y.n)[0];
  const direct = R.plan(net, from, [to], O(0)), via = R.planVia(net, from, [[food.n.node], [to]], O(0));
  check('with a stop at ' + food.x.name + ', a way exists', !!via);
  if (via) {
    const touches = via.steps.some((s) => s.nodes.indexOf(food.n.node) >= 0);
    check('the way goes through the stop', touches);
    check('the way still ends where you asked', via.path.end === to);
    check('two legs, the first ending at the stop', via.legs.length === 2 && via.legs[0].end === food.n.node);
    check('a stop never makes it shorter than the direct way', via.minutes >= direct.minutes, `${via.minutes} min against ${direct.minutes} min direct`);
  }
  const same = R.planVia(net, from, [[to]], O(0));
  check('one stop is the same as the plain way', same && same.minutes === direct.minutes && same.steps.length === direct.steps.length);
}

console.log('== From anywhere to anywhere ==');
{
  const pairs = [['Hanazono Hooded Lift #1', 'Ace Family Quad #1'], ['King Gondola', 'Hanazono Hooded Lift #1'], ['Niseko Gondola', 'Ace Gondola'], ['Ace Family Quad #1', 'Niseko Annupuri Gondola']];
  for (const [a, b] of pairs) {
    const p = R.planVia(net, data.lifts[lift(a)].t, [[data.lifts[lift(b)].b]], O(3));
    check(`from the top of ${a} to the bottom of ${b}`, !!p && p.path.end === data.lifts[lift(b)].b, p ? `${p.minutes} min, ${p.steps.length} steps` : 'no way');
  }
}

console.log('== Where am I along a lap (a way that ends where it starts) ==');
{
  const g = lift('Ace Gondola'), b = data.lifts[g].b, p = R.planLap(net, b, g, O(0));
  const pos = N[b];
  const all = R.progress(net, p, pos[0], pos[1]);
  const windowed = R.progress(net, p, pos[0], pos[1], 0, 3);
  check('at the start, looking only a few steps ahead says the first step', windowed.step === 0, `windowed ${windowed.step}, unrestricted ${all.step} of ${p.steps.length}`);
  const up = p.steps.findIndex((x) => x.kind === 'up'), l = data.lifts[g], mid = [(l.pts[0][0] + l.pts[l.pts.length - 1][0]) / 2, (l.pts[0][1] + l.pts[l.pts.length - 1][1]) / 2];
  const half = R.progress(net, p, mid[0], mid[1], up, up + 3);
  check('halfway up the gondola you are on the way (on the ride step, not 800 m off)', half.step === up && half.off < 30, `step ${half.step}, ${Math.round(half.off)} m off, ${half.left} m left`);
  check('halfway up, about half the ride is left', Math.abs(half.left - l.len / 2) < l.len * 0.1, half.left + ' m of ' + l.len);
  const late = R.progress(net, p, pos[0], pos[1], p.steps.length + 5);
  check('asking past the end does not break', late.step === p.steps.length - 1);
}

console.log(failed ? `\n${failed} of ${passed + failed} checks FAILED` : `\nAll ${passed} checks passed`);
process.exit(failed ? 1 : 0);
