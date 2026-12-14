/* Take a phone-sized picture of the app in a hidden Chrome, waiting in real time so the map finishes drawing.
   Usage: node tools/shot.js <out.png> <url> [wait ms] [js to run before the picture]
   Uses its own throwaway Chrome profile (SHOT_PROFILE or the system temp folder); prints the app's state and any errors. */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const [out, url, waitArg, script] = process.argv.slice(2);
const wait = Number(waitArg || 9000);
const port = 9300 + Math.floor(Math.random() * 400);
const profile = process.env.SHOT_PROFILE || path.join(os.tmpdir(), 'ski-map-shot-profile');
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const proc = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-extensions', '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === 'page');
    } catch (e) { /* not up yet */ }
  }
  if (!target) { proc.kill(); throw new Error('Chrome did not start'); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const waiting = new Map();
  const problems = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m.result || m.error); waiting.delete(m.id); }
    if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) problems.push('http ' + m.params.response.status + ' ' + decodeURIComponent(m.params.response.url));
    if (m.method === 'Network.loadingFailed' && !m.params.canceled) problems.push('failed request: ' + m.params.errorText);
    if (m.method === 'Runtime.exceptionThrown') problems.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) {
      problems.push(m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
  };
  const send = (method, params) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });   // always test the files as they are now
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Page.navigate', { url });
  await sleep(wait);
  if (script) {
    const r = await send('Runtime.evaluate', { expression: script, awaitPromise: true, returnByValue: true });
    if (r && r.exceptionDetails) problems.push('script: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    await sleep(3500);
  }
  const state = await send('Runtime.evaluate', {
    returnByValue: true,
    expression: `JSON.stringify(window.__ski ? { ready: __ski.ready, look: __ski.look, status: document.getElementById('status').innerText.replace(/\\n/g, ' | '),
      view: __ski.view, live: __ski.live.ok, drawn: window.__map && __ski.ready ? __map.queryRenderedFeatures({ layers: ['runs-line'] }).length : -1,
      zoom: window.__map ? +__map.getZoom().toFixed(2) : null } : { page: document.title, text: document.body.innerText.slice(0, 120) })`
  });
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log(path.basename(out), state.result ? state.result.value : state);
  [...new Set(problems)].slice(0, 8).forEach((p) => console.log('   ' + p.slice(0, 260)));
  ws.close();
  proc.kill();
  process.exit(0);
})().catch((e) => { console.error('shot failed:', e.message); process.exit(1); });
