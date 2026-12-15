import { DurableObject } from 'cloudflare:workers';

const ROOM_PATH = /^\/friends\/([0-9a-f]{40})$/;
const PAYLOAD = /^[0-9A-Za-z_-]{32,1024}$/;
const MAX_CONNECTIONS = 20;
const MAX_TOKENS = 4;

export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (request.method === 'GET' && path === '/health') {
      return new Response('ok', { headers: { 'Cache-Control': 'no-store' } });
    }
    const room = ROOM_PATH.exec(path);
    if (!room || request.method !== 'GET') return new Response('Not found', { status: 404 });
    if (request.headers.get('Origin') !== env.WEB_ORIGIN) return new Response('Origin not allowed', { status: 403 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket required', { status: 426 });
    }
    return env.ROOMS.getByName(room[1]).fetch(request);
  }
};

export class FriendsRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  fetch() {
    if (this.ctx.getWebSockets().length >= MAX_CONNECTIONS) {
      return new Response('Room is full', { status: 429 });
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ tokens: MAX_TOKENS, last: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(sender, message) {
    if (typeof message !== 'string' || message.length > 1024 || !PAYLOAD.test(message)) {
      sender.close(1008, 'Invalid update');
      return;
    }
    const now = Date.now();
    const previous = sender.deserializeAttachment();
    const tokens = Math.min(MAX_TOKENS, previous.tokens + Math.max(0, now - previous.last) / 1000);
    if (tokens < 1) {
      sender.close(1008, 'Too many updates');
      return;
    }
    sender.serializeAttachment({ tokens: tokens - 1, last: now });

    for (const peer of this.ctx.getWebSockets()) {
      if (peer !== sender && peer.readyState === WebSocket.OPEN) {
        try { peer.send(message); } catch { /* Peer disconnected. */ }
      }
    }
  }
}
