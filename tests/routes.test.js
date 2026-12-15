/* Checks the way-finder against the built map data.  Run:  node tests/routes.test.js [--all] */
const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const R = require(path.join(__dirname, '..', 'docs', 'route.js'));
const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'data.json'), 'utf8'));
const net = R.prepare(data);
const DIFF = ['green', 'red', 'black', 'expert'];
const lift = (name) => {
  const l = data.lifts.find((x) => x.name === name);
  if (!l) throw new Error('no lift called ' + name);
  return l;
};
const show = (res) => res.steps.map((s) => {
  if (s.kind === 'run') return `${s.turn ? '(' + s.turn + ') ' : ''}${s.name} [${DIFF[s.diff]}${s.above ? ' ABOVE LEVEL' : ''}] ${s.len} m${s.flat > 60 ? ' flat ' + s.flat + ' m' : ''}`;
  if (s.kind === 'up') return `UP ${s.name}`;
  if (s.kind === 'down') return `DOWN ${s.name}`;
  return `walk ${s.len} m`;
}).join('  >  ');

let failed = 0;
function check(label, from, to, level, expectClean, opts) {
  const o = Object.assign({ level, board: false }, opts || {});
  const res = R.plan(net, from, to, o);
  const ok = res ? (expectClean === null || res.clean === expectClean) : expectClean === 'none';
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label} (level ${DIFF[Math.min(level, 2)]})`);
  console.log('      ' + (res ? `${res.clean ? 'within level' : 'NEEDS HARDER RUNS'}, ${res.minutes} min: ${show(res)}` : 'no way found'));
  return res;
}

console.log('== Named checks ==');
check('Ace Family Quad top to its own bottom', lift('Ace Family Quad #1').t, [lift('Ace Family Quad #1').b], 0, true);
check('King Holiday Pair top to its bottom', lift('King Holiday Pair #1').t, [lift('King Holiday Pair #1').b], 0, true);
check('Ace Gondola top to its bottom', lift('Ace Gondola').t, [lift('Ace Gondola').b], 0, null);
check('King Gondola top to its bottom', lift('King Gondola').t, [lift('King Gondola').b], 0, null);
check('Ace Family Quad bottom to King Gondola bottom', lift('Ace Family Quad #1').b, [lift('King Gondola').b], 0, null);
check('Ace Family Quad bottom to Hanazono Hooded #1 bottom', lift('Ace Family Quad #1').b, [lift('Hanazono Hooded Lift #1').b], 0, null);
check('Hanazono Hooded #1 top to its bottom', lift('Hanazono Hooded Lift #1').t, [lift('Hanazono Hooded Lift #1').b], 0, null);
check('Hanazono Symphony Gondola top to its bottom', lift('Hanazono Symphony Gondola').t, [lift('Hanazono Symphony Gondola').b], 0, null);
check('Hanazono bottom back to Ace Family Quad bottom', lift('Hanazono Hooded Lift #1').b, [lift('Ace Family Quad #1').b], 0, null);
check('Niseko Gondola top to its bottom', lift('Niseko Gondola').t, [lift('Niseko Gondola').b], 0, null);
check('Annupuri Gondola top to its bottom', lift('Niseko Annupuri Gondola').t, [lift('Niseko Annupuri Gondola').b], 0, null);
check('Ace Pair #4 top (near the summit) to Ace Family Quad bottom, green only', lift('Ace Pair #4').t, [lift('Ace Family Quad #1').b], 0, null);
check('Ace Pair #4 top to Ace Family Quad bottom, red allowed', lift('Ace Pair #4').t, [lift('Ace Family Quad #1').b], 1, null);
check('Snowboarder: King Gondola top to its bottom', lift('King Gondola').t, [lift('King Gondola').b], 0, null, { board: true });

console.log('\n== Every lift: from the top, can a beginner get back to the bottom of the same lift? ==');
const summary = { green: [], red: [], black: [], none: [] };
data.lifts.filter((l) => l.resort !== 'Moiwa').forEach((l) => {
  const res = R.plan(net, l.t, [l.b], { level: 0, board: false, closedLifts: {} });
  if (!res) { summary.none.push(l.name); return; }
  const worst = Math.max(0, ...res.steps.filter((s) => s.kind === 'run').map((s) => s.diff));
  const usesDown = res.steps.some((s) => s.kind === 'down');
  const key = worst === 0 ? 'green' : worst === 1 ? 'red' : 'black';
  summary[key].push(l.name + (usesDown ? ' (rides a gondola down)' : ''));
  if (process.argv.includes('--all')) console.log(`  ${l.name}: ${res.minutes} min: ${show(res)}`);
});
console.log('  green all the way:', summary.green.join(', ') || '-');
console.log('  needs a red run:  ', summary.red.join(', ') || '-');
console.log('  needs a black run:', summary.black.join(', ') || '-');
console.log('  no way found:     ', summary.none.join(', ') || '-');

// The list of destinations must agree with the route you get when you tap one.
const goals = data.lifts.map((l) => l.b);
for (const start of [lift('Ace Family Quad #1').b, lift('King Gondola').t, lift('Hanazono Hooded Lift #1').b]) {
  for (const options of [
    { level: 0, board: false },
    { level: 1, board: true, closedLifts: { [lift('King Gondola').id]: true } },
    { level: 3, board: false, closedRuns: { [data.runs[0].id]: true } }
  ]) {
    assert.deepEqual(R.planMany(net, start, goals, options), goals.map((goal) => R.plan(net, start, [goal], options)));
  }
}
console.log('  batched plans agree with individual routes at every lift');

console.log('\n== Where am I? ==');
const fam = data.runs.find((r) => r.name === 'Family' && r.resort === 'Grand Hirafu');
const mid = fam.pts[Math.floor(fam.pts.length / 2)];
const here = R.locate(net, mid[0], mid[1]);
const okHere = here.run && here.run.name === 'Family';
if (!okHere) failed++;
console.log(`${okHere ? 'ok  ' : 'FAIL'} middle of Family reads as: ${here.run ? here.run.name + ' ' + DIFF[here.run.diff] : 'nothing'}`);
const far = R.locate(net, 42.8500, 140.7150);
const okFar = !far.run;
if (!okFar) failed++;
console.log(`${okFar ? 'ok  ' : 'FAIL'} a point in the village reads as: ${far.run ? far.run.name : 'not on a run'}`);

console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
