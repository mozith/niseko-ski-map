const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const friends = require('../docs/js/friends-core');
const live = require('../docs/js/live-link');

function socketRelay() {
  const sockets = new Set();
  const messages = [];
  const receive = (socket, data) => queueMicrotask(() => {
    if (socket.readyState === 1) socket.onmessage({ data });
  });

  class WebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      sockets.add(this);
      queueMicrotask(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen();
      });
    }

    send(data) {
      if (data === 'ping') { receive(this, 'pong'); return; }
      messages.push({ url: this.url, data });
      for (const peer of sockets) {
        if (peer !== this && peer.url === this.url) receive(peer, data);
      }
    }

    close() {
      this.readyState = 3;
      sockets.delete(this);
    }
  }

  function disconnect() {
    for (const socket of sockets) socket.onclose();
  }

  return { WebSocket, messages, disconnect };
}

async function waitFor(check, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!check()) {
    assert.ok(Date.now() < end, 'timed out waiting for a position or connection');
    await delay(10);
  }
}

async function main() {
  const network = socketRelay();
  const code = friends.newCode();
  const relayKey = await friends.derive(code);
  const relayPosts = [];
  const relayClients = [];
  const endpoint = process.env.EASYWAY_TEST_RELAY;
  const origin = process.env.EASYWAY_TEST_ORIGIN || 'https://mozith.github.io';
  const testSocket = endpoint ? class extends WebSocket {
    constructor(url) { super(url, { headers: { Origin: origin } }); }
  } : network.WebSocket;
  let now = Date.now();
  let forward = true;

  class EventSource {
    constructor() {
      relayClients.push(this);
      queueMicrotask(() => this.onopen());
    }

    close() {}
  }

  const make = (id) => friends.create({
    code, me: { id, name: id }, live, storage: null, timer: false, now: () => now,
    WebSocket: testSocket, liveEndpoint: endpoint || 'wss://test.invalid/friends', EventSource,
    fetch: async (url, init) => {
      if (init.method === 'POST') {
        relayPosts.push(init.body);
        if (forward) for (const source of relayClients) {
          source.onmessage({ data: JSON.stringify({ event: 'message', message: init.body }) });
        }
      }
      return { ok: true, text: async () => '' };
    }
  });
  const sam = make('Sam');
  const mika = make('Mika');
  const at = (lat) => ({ lat, lon: 0.01, status: 'run', where: 'Synthetic run', t: now });

  try {
    await Promise.all([sam.start(), mika.start()]);
    await waitFor(() => sam.state().live && mika.state().live, 10000);
    sam.update(at(0.01));
    await sam.tick();
    now += 1000;
    sam.update(at(0.0105));
    assert.equal(relayPosts.length, 1);
    if (!endpoint) {
      await waitFor(() => network.messages.length === 1);
      assert.match(network.messages[0].url, /\/friends\/[a-f0-9]{40}$/);
      assert.ok(!network.messages[0].url.includes(relayKey.topic));
      assert.match(network.messages[0].data, /^[A-Za-z0-9_-]+$/);
    }

    now += 2000;
    sam.update(at(0.0105));
    await waitFor(() => mika.members().some((p) => p.id === 'Sam' && p.lat === 0.0105));
    assert.equal(relayPosts.length, 1, 'movement reached the other client through the fast relay');

    relayClients[1].onmessage({ data: JSON.stringify({ event: 'message', message: relayPosts[0] }) });
    await mika.tick();
    assert.equal(mika.members()[0].lat, 0.0105, 'delayed fallback data cannot move the marker backwards');

    if (!endpoint) {
      network.disconnect();
      assert.equal(sam.state().live, false);
      now += friends.LIMITS.moveGapMs;
      sam.update(at(0.015));
      await waitFor(() => mika.members()[0].lat === 0.015);
      assert.equal(relayPosts.length, 2, 'ntfy carries movement while the fast relay is disconnected');
      await Promise.all([sam.tick(), mika.tick()]);
      await waitFor(() => sam.state().live && mika.state().live);
    }

    forward = false;
    now += 3000;
    sam.update(at(0.02));
    sam.update(null);
    await waitFor(() => mika.members().length === 0);
    await sam.tick();
    await mika.tick();
    assert.equal(mika.members().length, 0, 'a queued position cannot restore a marker after sharing stops');
  } finally {
    await Promise.all([sam.stop(), mika.stop()]);
  }
}

main().then(() => {
  console.log('Friends live link passed');
}, (error) => {
  console.error(error);
  process.exitCode = 1;
});
