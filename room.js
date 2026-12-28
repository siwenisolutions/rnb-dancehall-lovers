// Listening rooms: one Durable Object per song in the app. People with the song open hold a WebSocket here; the room
// tells them how many are listening and passes on each message the moment it is saved (appfeed.js saves it as a comment,
// so blocking, reporting and deleting work as everywhere else). The room keeps nothing and never asks the database.
import { DurableObject } from 'cloudflare:workers';

const MAX = 1500, STALE = 130000; // phones say "ping" every 45 seconds
const ORIGIN = /^https:\/\/([a-z0-9-]+\.)*rnbdancehalllovers\.co\.zw$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
export const SONG = /^s-[a-z0-9-]{2,46}$/;

export class ListeningRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); // answered without waking the room
  }

  // Everyone still here. A phone that went quiet without saying goodbye is let go.
  here(except) {
    return this.ctx.getWebSockets().filter((ws) => {
      if (ws === except) return false;
      const seen = this.ctx.getWebSocketAutoResponseTimestamp(ws), at = seen ? seen.getTime() : (ws.deserializeAttachment() || {}).at || 0;
      if (Date.now() - at < STALE) return true;
      try { ws.close(1001, 'Quiet'); } catch { /* already gone */ }
      return false;
    });
  }

  tell(msg, except) {
    const all = this.here(except), text = JSON.stringify({ ...msg, n: all.length });
    for (const ws of all) try { ws.send(text); } catch { /* closing */ }
  }

  fetch() {
    if (this.ctx.getWebSockets().length >= MAX) return new Response('This room is full.', { status: 503 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ at: Date.now() });
    this.tell({});
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage() { /* people talk through /api/app/comments, never here */ }

  webSocketClose(ws) { this.tell({}, ws); }

  webSocketError(ws) { this.tell({}, ws); }
}

// GET /api/app/listen?song=s-… (a WebSocket)
export async function listen(request, url, env) {
  const song = url.searchParams.get('song') || '', origin = request.headers.get('Origin');
  if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return new Response('This address is for the app.', { status: 426 });
  if (!SONG.test(song) || (origin && !ORIGIN.test(origin))) return new Response('Not found.', { status: 404 });
  if (env.RL_LOOKUP && !(await env.RL_LOOKUP.limit({ key: 'listen:' + (request.headers.get('CF-Connecting-IP') || '') })).success) return new Response('Too many.', { status: 429 });
  return env.ROOMS.get(env.ROOMS.idFromName(song)).fetch(request);
}
