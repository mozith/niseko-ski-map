/* Checks the friends module.  Run:  node tests/friends-core.test.js
   Add LIVE=1 for one real round trip through ntfy.sh (a point in the open sea, a fresh random code). */
const path = require('path');
const F = require(path.join(__dirname, '..', 'docs', 'js', 'friends-core.js'));

let failed = 0;
function ok(cond, label, extra) {
  if (!cond) failed++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${extra ? '  (' + extra + ')' : ''}`);
}
const settle = () => new Promise((r) => setImmediate(r));
const MIN = 60000;
const RELAY = 'https://relay.test';

/* A pretend relay: records every request, answers as told. */
function fakeNet() {
  const net = { calls: [], answer: null, cached: '', sources: [] };
  net.fetch = (url, init) => {
    net.calls.push({ url, method: init.method, body: init.body, headers: init.headers });
    if (init.method === 'GET') return Promise.resolve({ ok: true, status: 200, text: async () => net.cached, headers: { get: () => null } });
    const a = net.answer ? net.answer() : { status: 200 };
    if (a.fail) return Promise.reject(new Error('offline'));
    return Promise.resolve({ ok: a.status === 200, status: a.status, text: async () => a.body || '{}', headers: { get: (h) => (a.headers || {})[h] || null } });
  };
  net.EventSource = function (url) {
    this.url = url; this.closed = false;
    this.close = () => { this.closed = true; };
    this.addEventListener = () => {};
    net.sources.push(this);
    if (!net.noOpen) setImmediate(() => { if (!this.closed && this.onopen) this.onopen({}); });
  };
  net.posts = () => net.calls.filter((c) => c.method === 'POST');
  net.live = () => net.sources[net.sources.length - 1];
  return net;
}

function group(net, clock, code, me, more) {
  return F.create(Object.assign({
    code, me, relay: RELAY, fetch: net.fetch, EventSource: net.EventSource,
    now: () => clock.t, random: () => 0, timer: false, storage: null
  }, more || {}));
}
const at = (metresNorth, status, where) => ({ lat: 0.01 + metresNorth / 110540, lon: 0.01, acc: 8, heading: 0, speed: 4, status: status || 'run', where: where || 'Test run' });
const line = (id, message) => JSON.stringify({ id, time: 1, event: 'message', topic: 'x', message });

async function main() {
  /* ---- codes and invites ---- */
  const code = F.newCode();
  ok(/^[A-Z]+-[A-Z]+-[A-Z]+-\d{5}$/.test(code), 'a new code reads like WORD-WORD-WORD-12345', code);
  ok(F.codeBits() >= 40, 'a new code has at least 40 bits', F.codeBits().toFixed(1) + ' bits, ' + F.WORDS.length + ' words');
  ok(new Set(F.WORDS).size === F.WORDS.length && F.WORDS.every((w) => /^[A-Z]{2,6}$/.test(w)), 'the words are short, plain and all different');
  const many = new Set(); for (let i = 0; i < 200; i++) many.add(F.newCode());
  ok(many.size === 200, '200 new codes are all different');
  let same = true; for (const c of many) if (F.normalise(c) !== c) same = false;
  ok(same, 'a new code is already in its tidy form');
  ok(F.normalise('  pine fox-lake  48213 ') === 'PINE-FOX-LAKE-48213', 'normalise takes any case, spaces and dashes');
  ok(F.normalise('pinefoxlake48213') === 'PINE-FOX-LAKE-48213', 'normalise puts the dashes back');
  ok(F.normalise('') === '' && !F.valid('abc') && F.valid(code), 'empty and short codes are not valid');
  const link = F.inviteLink('https://example.test/ski/#old', code);
  ok(link === 'https://example.test/ski/#join=' + code, 'invite link', link);
  ok(F.readInvite(link) === code && F.readInvite('#join=' + code.toLowerCase()) === code, 'invite round trip');
  ok(F.readInvite('#look=trail&join=' + code) === code, 'invite among other settings');
  ok(F.readInvite('#look=trail') === null && F.readInvite('#join=ab') === null && F.readInvite('') === null, 'no invite gives null');

  /* ---- locking and unlocking ---- */
  const k1 = await F.derive(code);
  const k1b = await F.derive(code.toLowerCase().replace(/-/g, ' '));
  const k2 = await F.derive(F.newCode());
  ok(F.ROUNDS >= 150000, 'the key takes at least 150,000 rounds', String(F.ROUNDS));
  ok(/^sk[0-9a-f]{40}$/.test(k1.topic) && k1.topic === k1b.topic && k1.topic !== k2.topic, 'topic is a fixed-shape hash, same for the same code', k1.topic.slice(0, 10) + '...');
  ok(!k1.topic.toUpperCase().includes(code.split('-')[0]) && k1.key.extractable === false, 'topic does not hold the code; the key cannot be read out');
  const msg = { v: 1, id: 'sam', n: 'Sam', la: 0.01, lo: 0.01, st: 'run', ts: 5 };
  const boxA = await F.seal(k1, msg), boxB = await F.seal(k1, msg);
  ok(/^[A-Za-z0-9_-]+$/.test(boxA) && boxA !== boxB && boxA.slice(0, 16) !== boxB.slice(0, 16), 'same message twice gives different scrambled text (fresh IV)');
  ok(!boxA.includes('Sam') && !boxA.includes('0.01'), 'scrambled text shows nothing');
  const short = await F.seal(k1, { v: 1 }), long = await F.seal(k1, Object.assign({ w: 'A fairly long run name here' }, msg));
  ok(short.length === boxA.length && long.length === boxA.length, 'all messages are the same length', boxA.length + ' chars');
  const back = await F.unseal(k1b, boxA);
  ok(back.n === 'Sam' && back.la === 0.01 && back.lo === 0.01, 'lock then unlock');
  ok(await F.unseal(k2, boxA).then(() => false, () => true), 'a wrong code cannot read it');
  const bent = boxA.slice(0, 40) + (boxA[40] === 'A' ? 'B' : 'A') + boxA.slice(41);
  ok(await F.unseal(k1, bent).then(() => false, () => true), 'a changed message is refused');
  ok(await F.unseal(k1, 'not ours!').then(() => false, () => true), 'rubbish is refused');

  const sam = { id: 'sam-1', name: 'Sam', color: '#c33' };
  const from = async (keys, o) => F.seal(keys, Object.assign({ v: 1, la: 0.01, lo: 0.01, st: 'run' }, o));

  /* ---- sending plan: a burst ---- */
  {
    const net = fakeNet(), clock = { t: 1.8e12 };
    const g = group(net, clock, code, sam);
    ok(g.state().sending === false && g.state().connected === false, 'nothing is on before start');
    const up = await g.start();
    ok(up === true && g.state().connected, 'start resolves once connected');
    ok(net.calls.length === 1 && net.posts().length === 0, 'start only reads; nothing is sent until the first update');
    for (let i = 0; i < 500; i++) { clock.t += 1000; g.update(at(i * 10)); await g.tick(); }
    const n = net.posts().length;
    ok(n >= 2 && n <= 4, '500 updates in 500 s give few sends', n + ' sends');
    ok(g.state().sentToday === n && g.state().sending, 'state counts the sends');
    const leaks = net.calls.filter((c) => c.headers || !/^https:\/\/relay\.test\/sk[0-9a-f]{40}(\/json\?poll=1&since=12h)?$/.test(c.url) ||
      (c.method === 'POST' && !/^[A-Za-z0-9_-]+$/.test(c.body)));
    ok(leaks.length === 0 && /^https:\/\/relay\.test\/sk[0-9a-f]{40}\/sse\?since=12h$/.test(net.live().url), 'addresses hold only the topic; bodies are scrambled; no headers');
    const first = await F.unseal(k1, net.posts()[0].body);
    ok(first.id === 'sam-1' && first.n === 'Sam' && Math.abs(first.la - 0.01) < 1e-3, 'a group member can read what was sent');
    await g.stop();
    const last = await F.unseal(k1, net.posts()[net.posts().length - 1].body);
    ok(last.st === 'off' && last.la === undefined, 'stop tells the group you left, with no position');
    ok(net.live().closed && !g.state().connected, 'stop closes the line');
  }

  /* ---- sending plan: status change and heartbeat ---- */
  {
    const net = fakeNet(), clock = { t: 1.8e12 };
    const g = group(net, clock, code, sam);
    await g.start();
    g.update(at(0, 'idle')); await g.tick();
    ok(net.posts().length === 1, 'the first update goes out at once');
    clock.t += 5000; g.update(at(0, 'lift', 'Test lift')); await g.tick();
    ok(net.posts().length === 1, 'a status change 5 s later waits');
    clock.t += 15000; await g.tick();
    ok(net.posts().length === 2, 'and goes out at 20 s');
    ok((await F.unseal(k1, net.posts()[1].body)).st === 'lift', 'with the new status');
    for (let i = 0; i < 29; i++) { clock.t += 10000; g.update(at(3, 'lift', 'Test lift')); await g.tick(); }
    ok(net.posts().length === 2, 'standing still: nothing more for 4 min 50 s');
    clock.t += 10000; await g.tick();
    ok(net.posts().length === 3, 'heartbeat at 5 min');
    g.update(null); await g.tick();
    ok(net.posts().length === 4 && g.state().sending === false && g.state().connected, 'update(null) stops sharing but keeps watching');
    clock.t += 10 * MIN; await g.tick();
    ok(net.posts().length === 4, 'no heartbeat once sharing is off');
    await g.stop();
  }

  /* ---- a whole day: three people behind one address ---- */
  {
    const net = fakeNet(), clock = { t: 1.8e12 };
    const g = group(net, clock, code, sam);
    await g.start();
    const feed = async () => {
      for (const who of ['mika-1', 'jo-1']) net.live().onmessage({ data: line('m' + clock.t + who, await from(k1, { id: who, n: who, ts: clock.t })) });
    };
    let atSeven = 0;
    for (let s = 0; s < 10 * 3600; s += 5) {
      clock.t += 5000;
      if (s % 240 === 0) await feed();
      g.update(at(s * 3, Math.floor(s / 240) % 2 ? 'lift' : 'run'));      // always moving, status flips every 4 min
      await g.tick();
      if (s === 7 * 3600) atSeven = net.posts().length;
    }
    const cap = g.state().allowance;
    ok(cap === 75, 'with three sharing, each may send 75 a day', String(cap));
    ok(atSeven >= 50 && atSeven <= 75, 'a busy 7 hour day stays inside it', atSeven + ' sends, ' + atSeven * 3 + ' for three of the relay\'s ' + F.LIMITS.relayPerDay);
    ok(net.posts().length <= 75, 'and 10 hours still does not go over', net.posts().length + ' sends');
    await g.stop();
  }

  /* ---- members: ageing, dropping, rubbish ---- */
  {
    const net = fakeNet(), clock = { t: 1.8e12 };
    net.cached = line('c1', await from(k1, { id: 'jo-1', n: 'Jo', c: '#36c', ts: clock.t - 3 * MIN, w: 'Cached run' })) + '\n';
    const g = group(net, clock, code, sam);
    const seen = []; g.on('members', (m) => seen.push(m));
    await g.start();
    ok(g.members().length === 1 && g.members()[0].name === 'Jo' && g.members()[0].ageMs === 3 * MIN, 'people from the relay\'s store show up at start');
    const push = async (id, text) => { net.live().onmessage({ data: line(id, text) }); await g.tick(); };
    await push('a1', await from(k1, { id: 'mika-1', n: 'Mika with a very long name indeed', c: '#3a3', ts: clock.t, ac: 9.6, hd: 181.2, sp: 3.33, st: 'lift', w: 'Test lift', t: clock.t - 2000 }));
    const mika = g.members().find((m) => m.id === 'mika-1');
    ok(mika && mika.name === 'Mika with a very lon' && mika.name.length === 20, 'names are cut to 20', mika && mika.name);
    ok(mika && mika.lat === 0.01 && mika.lon === 0.01 && mika.status === 'lift' && mika.where === 'Test lift' && mika.acc === 10 && mika.heading === 181 && mika.stale === false && mika.ageMs === 0 && mika.t === clock.t - 2000, 'member fields arrive whole');
    ok(seen.length >= 2 && seen[seen.length - 1].length === 2, 'the members event fires');
    const before = seen.length;
    await push('a2', await from(k2, { id: 'eve', n: 'Stranger', ts: clock.t }));
    await push('a3', 'rubbish-text');
    net.live().onmessage({ data: 'not json' }); await g.tick();
    await push('a4', await from(k1, { id: 'sam-1', n: 'Sam', ts: clock.t }));
    await push('a5', await from(k1, { id: 'mika-1', n: 'Old', ts: clock.t - 5000 }));
    await push('a6', await from(k1, { id: 'bad', n: 'Bad', la: 999, ts: clock.t }));
    ok(g.members().length === 2 && seen.length === before && g.state().error === null, 'wrong code, rubbish, my own echo, old news and bad places are ignored without a word');
    ok(g.members().find((m) => m.id === 'mika-1').name !== 'Old', 'a replay of old news does not win');
    clock.t += 8 * MIN; await g.tick();
    ok(g.members().find((m) => m.id === 'jo-1').stale && !g.members().find((m) => m.id === 'mika-1').stale, 'Jo is stale after 10 min without news, Mika not yet');
    ok(seen.length === before + 1, 'going stale fires the members event');
    await push('a7', await from(k1, { id: 'jo-1', st: 'off', ts: clock.t }));
    ok(g.members().length === 1, 'someone who left goes from the list');
    clock.t += 12 * 60 * MIN + 1000; await g.tick();
    ok(g.members().length === 0, 'no news for 12 hours: dropped');
    await g.stop();
  }

  /* ---- back-off ---- */
  {
    const net = fakeNet(), clock = { t: 1.8e12 };
    const g = group(net, clock, code, sam);
    const states = []; g.on('state', (s) => states.push(s));
    await g.start();
    net.answer = () => ({ status: 429, body: '{"code":42901,"http":429,"error":"limit reached: too many requests"}' });
    g.update(at(0)); await g.tick();
    ok(net.posts().length === 1 && g.state().error === F.TEXT.busy && g.state().retryAt === clock.t + 60000, '429: the caller is told, with a retry time', g.state().error);
    ok(states.some((s) => s.error === F.TEXT.busy) && g.state().sentToday === 0 && g.state().lastSentAt === null, 'the state event carries it; nothing counted as sent');
    for (let i = 0; i < 59; i++) { clock.t += 1000; g.update(at(i * 30)); await g.tick(); }
    ok(net.posts().length === 1, 'no retry for a minute, however many updates');
    clock.t += 1000; await g.tick();
    ok(net.posts().length === 2 && g.state().retryAt === clock.t + 120000, 'second 429 doubles the wait');
    net.answer = null;
    clock.t += 120000; await g.tick();
    ok(net.posts().length === 3 && g.state().error === null && g.state().sentToday === 1, 'then it goes through and the error clears');

    net.answer = () => ({ status: 429, body: '{"code":42908,"http":429,"error":"limit reached: daily message quota reached"}' });
    clock.t += 6 * MIN; await g.tick();
    ok(net.posts().length === 4 && g.state().error === F.TEXT.relayDay, 'daily limit: said in plain words', g.state().error);
    clock.t += 29 * MIN; g.update(at(900, 'lift')); await g.tick();
    ok(net.posts().length === 4, 'and no more tries for half an hour');
    net.answer = () => ({ fail: true });
    clock.t += 2 * MIN; await g.tick();
    ok(net.posts().length === 5 && g.state().error === F.TEXT.noSignal, 'network error: told, and held off', g.state().error);
    net.answer = null;
    clock.t += 5 * MIN; await g.tick();
    ok(g.state().error === null && g.state().lastSentAt === clock.t, 'back to normal after it clears');

    await g.stop();
  }

  /* ---- the line drops ---- */
  {
    const net = fakeNet(), clock = { t: 1.8e12 };
    const g = group(net, clock, code, sam);
    await g.start();
    const s1 = net.live();
    s1.onmessage({ data: line('lastSeen1', 'x') });
    net.noOpen = true;
    s1.onerror({});
    ok(s1.closed && !g.state().connected && g.state().error === F.TEXT.noSignal, 'line drop: closed by us, caller told');
    clock.t += 4000; await g.tick();
    ok(net.sources.length === 1, 'no reconnect in the first 5 s');
    clock.t += 1000; await g.tick();
    ok(net.sources.length === 2 && /\/sse\?since=lastSeen1$/.test(net.live().url), 'reconnect asks only for what was missed');
    net.live().onerror({});
    clock.t += 9000; await g.tick();
    ok(net.sources.length === 2, 'second drop waits longer');
    clock.t += 1000; await g.tick();
    net.live().onopen({});
    ok(net.sources.length === 3 && g.state().connected && g.state().error === null, 'connected again');
    clock.t += 119000; await g.tick();
    ok(net.sources.length === 3, 'a quiet line is kept for 2 min');
    clock.t += 2000; await g.tick();
    ok(net.sources.length === 4 && net.sources[2].closed, 'a line silent for longer is replaced');
    for (let i = 0; i < 60; i++) { net.live().onerror({}); clock.t += 1000; await g.tick(); }
    ok(net.sources.length <= 8, 'a minute of flapping makes only a few requests', (net.sources.length - 4) + ' reconnects');
    await g.stop();
  }

  /* ---- the count survives a reload ---- */
  {
    const net = fakeNet(), clock = { t: 1.8e12 }, box = {};
    const storage = { getItem: (k) => box[k] || null, setItem: (k, v) => { box[k] = v; } };
    const g = group(net, clock, code, sam, { storage });
    await g.start(); g.update(at(0)); await g.tick(); await g.stop();
    const g2 = group(net, clock, code, sam, { storage });
    ok(g2.state().sentToday === 2 && !/0\.01|Sam|run/.test(JSON.stringify(box)), 'sends are counted across reloads; only times are kept');
    clock.t += 24 * 60 * MIN + 1; ok(g2.state().sentToday === 0, 'and the count empties after a day');
  }

  if (process.env.LIVE === '1') await live();
  else console.log('skip live round trip (set LIVE=1 to run it)');

  await settle();
  console.log(failed ? `\n${failed} FAILED` : '\nall passed');
  process.exit(failed ? 1 : 0);
}

/* A small EventSource for Node, enough to read the relay's event stream. */
function NodeEventSource(url) {
  const ctl = new AbortController(), named = {};
  this.addEventListener = (name, fn) => { (named[name] = named[name] || []).push(fn); };
  this.close = () => ctl.abort();
  (async () => {
    try {
      const res = await fetch(url, { headers: { Accept: 'text/event-stream' }, signal: ctl.signal });
      if (!res.ok) throw new Error('status ' + res.status);
      if (this.onopen) this.onopen({});
      const dec = new TextDecoder(); let buf = '';
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let cutAt;
        while ((cutAt = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, cutAt); buf = buf.slice(cutAt + 2);
          let event = 'message', data = '';
          block.split('\n').forEach((l) => { if (l.startsWith('event:')) event = l.slice(6).trim(); else if (l.startsWith('data:')) data += l.slice(5).trim(); });
          if (event === 'message') { if (this.onmessage) this.onmessage({ data }); } else (named[event] || []).forEach((fn) => fn({ data }));
        }
      }
      throw new Error('ended');
    } catch (e) { if (!ctl.signal.aborted && this.onerror) this.onerror({}); }
  })();
}

async function live() {
  console.log('\nlive round trip through https://ntfy.sh');
  const code = F.newCode();
  const mk = (id, name) => F.create({ code, me: { id, name, color: '#888' }, EventSource: NodeEventSource, storage: null });
  const until = (g, test, ms) => new Promise((resolve) => {
    const t0 = Date.now(), done = (v) => { clearTimeout(timer); off(); resolve(v ? Date.now() - t0 : -1); };
    const timer = setTimeout(() => done(false), ms);
    const off = g.on('members', (m) => { if (test(m)) done(true); });
    if (test(g.members())) done(true);
  });
  const sea = (m, id) => m.some((p) => p.id === id && p.lat === 0.01 && p.lon === 0.01);
  const a = mk('sam-live', 'Sam'), b = mk('mika-live', 'Mika'), c = mk('jo-live', 'Jo');
  let t0 = Date.now();
  const started = await Promise.all([a.start(), b.start()]);
  const startMs = Date.now() - t0;
  ok(started[0] && started[1], 'both connect', startMs + ' ms, key making included');
  const place = { lat: 0.01, lon: 0.01, acc: 5, heading: 90, speed: 0, status: 'idle', where: 'Open sea', t: Date.now() };
  a.update(place);
  const ab = await until(b, (m) => sea(m, 'sam-live'), 15000);
  ok(ab >= 0, 'Mika sees Sam at 0.01, 0.01', ab + ' ms');
  b.update(place);
  const ba = await until(a, (m) => sea(m, 'mika-live'), 15000);
  ok(ba >= 0, 'Sam sees Mika at 0.01, 0.01', ba + ' ms');
  await new Promise((r) => setTimeout(r, 2500));   // the relay writes its store in batches, about a second behind
  t0 = Date.now();
  await c.start();
  ok(sea(c.members(), 'sam-live') && sea(c.members(), 'mika-live'), 'Jo joins late and sees both at once from the relay\'s store', (Date.now() - t0) + ' ms');
  const sa = a.state();
  ok(sa.connected && sa.sending && sa.sentToday === 1 && sa.error === null, 'state is clean', JSON.stringify(sa));
  await a.stop();
  const gone = await until(b, (m) => !m.some((p) => p.id === 'sam-live'), 15000);
  ok(gone >= 0, 'Sam stops and goes from Mika\'s list', gone + ' ms');
  await Promise.all([b.stop(), c.stop()]);
}

main().catch((e) => { console.log('FAIL crashed: ' + (e && e.stack || e)); process.exit(1); });
