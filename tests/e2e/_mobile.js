'use strict';

const FAMILY = { lat: 42.860849, lon: 140.697027 };
const AT = '?at=' + FAMILY.lat + ',' + FAMILY.lon;
const OUTSIDE = ['*://web-api.yukiyama.biz/*', '*://api.open-meteo.com/*', '*://ntfy.sh/*', '*://*.workers.dev/*',
  '*://cyberjapandata.gsi.go.jp/*', '*://tile.openstreetmap.org/*', 'wss://*', 'ws://*'];

async function phone(t, rel = AT) {
  await t.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 568, deviceScaleFactor: 2, mobile: true });
  // Never contact live weather, lifts, map pictures or family services. On a local
  // test server that is every https address; on the published site, the app's own
  // host must stay reachable, so the outside hosts are listed instead.
  const local = /^http:\/\/(127\.0\.0\.1|localhost)/.test(t.base);
  await t.block(local ? ['https://*', 'http://ntfy.sh/*', 'wss://*', 'ws://*'] : OUTSIDE);
  await t.goto(rel);
  if (!rel) await t.tap('#btn-browse');
  await t.ready();
}

function hittable(selector) {
  return `(function () {
    var e = document.querySelector(${JSON.stringify(selector)});
    if (!e || e.disabled || e.hidden) return false;
    var b = e.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2;
    if (b.width < 1 || b.height < 1 || x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) return false;
    var top = document.elementFromPoint(x, y);
    return !!top && (top === e || e.contains(top));
  })()`;
}

// Unlike t.tap, this does not scroll the target into view first. Persistent
// controls must already be reachable, even when the sheet content is scrolled.
async function tapVisible(t, selector) {
  await t.waitFor(hittable(selector), selector + ' to be on screen and uncovered', 3000);
  const p = await t.js(`(function () { var b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  await t.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 1, radiusX: 7, radiusY: 7, force: 1 }] });
  await t.sleep(50);
  await t.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await t.sleep(250);
}

async function drag(t, from, to) {
  const point = (p) => ({ ...p, id: 1, radiusX: 7, radiusY: 7, force: 1 });
  await t.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(from)] });
  for (let i = 1; i <= 12; i++) {
    await t.sleep(24);
    await t.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point({ x: from.x + (to.x - from.x) * i / 12, y: from.y + (to.y - from.y) * i / 12 })] });
  }
  // Hold at the end so assertions are about scrolling, not fling distance.
  await t.sleep(100);
  await t.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await t.sleep(350);
}

module.exports = { FAMILY, AT, phone, hittable, tapVisible, drag };
