// ATLAS signalling server: static files + a tiny WebSocket relay for SDP/ICE,
// plus presence and one-to-one call invitations.
// Media never passes through here; only the handshake does.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
// ATLAS_DEBUG=1 logs every signalling frame, in and out, with the connection it
// belongs to. Off by default; turn it on for a deploy when a call needs tracing.
const DEBUG = process.env.ATLAS_DEBUG === '1';
const ROOT = path.join(__dirname, 'public');
const MAX_PEOPLE = 8;
// Bigger frames than this are a mistake or an attack: SDP is a few KB.
const WS_MAX_PAYLOAD = 64 * 1024;
// Joins per IP inside the window. One person joins once per call.
const JOIN_LIMIT = 20;
const JOIN_WINDOW_MS = 60 * 1000;
// How long a directed call rings before it is called off.
const RING_TIMEOUT_MS = Number(process.env.RING_TIMEOUT_MS || 30000);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// TURN is optional and configured with env vars, so adding a relay later is a
// setting on the host, not a code change.
//
// With TURN_SECRET set, credentials are minted per request and expire: the
// coturn REST API convention, username "<expiry>:<label>" and the credential is
// base64(HMAC-SHA1(secret, username)). A relay that only publishes one static
// login (TURN_USERNAME / TURN_CREDENTIAL) cannot do expiring credentials; those
// values are then served as they are, which is what that relay expects.
const TURN_TTL = Number(process.env.TURN_TTL || 3600);

function turnConfig() {
  const urls = (process.env.TURN_URLS || '').split(',').map((u) => u.trim()).filter(Boolean);
  if (!urls.length) return null;
  const secret = process.env.TURN_SECRET || '';
  if (secret) {
    const expiry = Math.floor(Date.now() / 1000) + TURN_TTL;
    const username = expiry + ':atlas';
    const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
    return { urls, username, credential, expiresAt: expiry };
  }
  return { urls, username: process.env.TURN_USERNAME || '', credential: process.env.TURN_CREDENTIAL || '' };
}

function iceServers() {
  const servers = [{
    urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'],
  }];
  const turn = turnConfig();
  if (turn) {
    servers.push({ urls: turn.urls, username: turn.username, credential: turn.credential });
  }
  return servers;
}

/* Per-IP join rate limit: in memory, per instance. Enough to stop one client
   from opening rooms in a loop; a real deployment behind a proxy reads
   X-Forwarded-For. */
const joins = new Map();
function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}
function joinAllowed(ip) {
  const now = Date.now();
  const row = joins.get(ip);
  if (!row || now - row.start > JOIN_WINDOW_MS) {
    joins.set(ip, { start: now, count: 1 });
    return true;
  }
  if (row.count >= JOIN_LIMIT) return false;
  row.count++;
  return true;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, row] of joins) if (now - row.start > JOIN_WINDOW_MS * 2) joins.delete(ip);
}, JOIN_WINDOW_MS).unref();

/* The ICE config is the one thing a browser on another origin has to read: the
   app is served from its own host and fetches this. The WebSocket needs no CORS,
   and neither do the static files, so only this route answers it. */
const CORS_ORIGINS = (process.env.CORS_ORIGINS || 'https://atlas-tawny-zeta-61.vercel.app')
  .split(',').map((o) => o.trim()).filter(Boolean);

function corsHeaders(req) {
  const origin = req.headers.origin;
  const headers = {
    'access-control-allow-methods': 'GET, OPTIONS',
    'access-control-allow-headers': req.headers['access-control-request-headers'] || 'content-type',
    'access-control-max-age': '600',
    vary: 'Origin',
  };
  if (origin && CORS_ORIGINS.includes(origin)) headers['access-control-allow-origin'] = origin;
  else headers['access-control-allow-origin'] = '*';   // public config, no credentials involved
  return headers;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = decodeURIComponent(url.pathname);
  if (p === '/ice.json') {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders(req));
      return res.end();
    }
    res.writeHead(200, Object.assign({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    }, corsHeaders(req)));
    return res.end(JSON.stringify({ iceServers: iceServers() }));
  }
  if (p === '/') p = '/index.html';
  const file = path.join(ROOT, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(buf);
  });
});

const wss = new WebSocketServer({ server, path: '/signal', maxPayload: WS_MAX_PAYLOAD });
wss.on('error', () => {});

/** room -> Map(peerId -> { id, name, muted, ws }) */
const rooms = new Map();
/** connectionId -> { id, name, ws, room, busy } — presence lives here */
const conns = new Map();
/** callId -> { id, from, to, room, timer } */
const calls = new Map();
let counter = 0;
const newId = () => 'p' + (++counter).toString(36) + Math.random().toString(36).slice(2, 6);
const newCallId = () => 'c' + (++counter).toString(36) + Math.random().toString(36).slice(2, 6);

function sendTo(ws, msg) {
  if (DEBUG) console.log('[atlas] ->', ws.connId || '?', msg.type, JSON.stringify(msg).slice(0, 240));
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function sendConn(id, msg) {
  const c = conns.get(id);
  if (c) sendTo(c.ws, msg);
}
function broadcast(room, msg, exceptId) {
  const r = rooms.get(room);
  if (!r) return;
  for (const p of r.values()) if (p.id !== exceptId) sendTo(p.ws, msg);
}

/* Everyone who is connected and not already in a call, by name. */
function presenceList(forId) {
  const people = [];
  for (const c of conns.values()) {
    if (c.id === forId) continue;
    if (!c.name) continue;
    // Someone in a room is in a call; someone ringing is not free either.
    people.push({ id: c.id, name: c.name, busy: !!(c.busy || c.room) });
  }
  people.sort((a, b) => a.name.localeCompare(b.name));
  return people;
}
function broadcastPresence() {
  for (const c of conns.values()) sendTo(c.ws, { type: 'presence', people: presenceList(c.id) });
}

function clearCall(callId, reason) {
  const call = calls.get(callId);
  if (!call) return;
  clearTimeout(call.timer);
  calls.delete(callId);
  for (const id of [call.from, call.to]) {
    const c = conns.get(id);
    if (c) c.busy = false;
  }
  if (reason) {
    sendConn(call.from, { type: 'call-ended', callId, reason });
    sendConn(call.to, { type: 'call-ended', callId, reason });
  }
  broadcastPresence();
}

wss.on('connection', (ws, req) => {
  // A bad frame, an oversized payload or a half-open socket must cost that one
  // connection, never the process.
  ws.on('error', () => { try { ws.terminate(); } catch {} });
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.peer = null;

  const connId = newId();
  ws.connId = connId;
  const conn = { id: connId, name: '', ws, room: null, busy: false };
  conns.set(connId, conn);
  sendTo(ws, { type: 'welcome', selfId: connId });
  sendTo(ws, { type: 'presence', people: presenceList(connId) });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (DEBUG) console.log('[atlas] <-', connId, msg.type, JSON.stringify(msg).slice(0, 240));

    if (msg.type === 'presence') {
      sendTo(ws, { type: 'presence', people: presenceList(connId) });
      return;
    }

    if (msg.type === 'hello') {
      conn.name = String(msg.name || '').trim().slice(0, 24);
      // The client may bring its own identity: the host app's user id. When it
      // does, that id is what presence carries and what a call is addressed to,
      // so no mapping between two id spaces is ever needed. Without one, the
      // generated connection id stays.
      const wanted = String(msg.userId || '').trim();
      if (wanted && wanted !== conn.id && /^[A-Za-z0-9._:@+-]{1,64}$/.test(wanted)) {
        const previous = conns.get(wanted);
        if (previous && previous !== conn) {
          // Newest wins, so a reconnect never leaves a ghost that eats calls.
          sendTo(previous.ws, { type: 'error', code: 'replaced', message: 'This account connected somewhere else.' });
          try { previous.ws.close(4001, 'replaced'); } catch (e) {}
          if (conns.get(wanted) === previous) conns.delete(wanted);
        }
        if (conns.get(conn.id) === conn) conns.delete(conn.id);
        conn.id = wanted;
        conns.set(wanted, conn);
        ws.connId = wanted;
      }
      broadcastPresence();
      return;
    }

    if (msg.type === 'join') {
      if (ws.peer) return sendTo(ws, { type: 'error', code: 'already-joined', message: 'Already in a room on this connection.' });
      if (!joinAllowed(clientIp(req))) {
        return sendTo(ws, { type: 'error', code: 'rate-limited', message: 'Too many joins from this network. Wait a minute and try again.' });
      }
      const room = String(msg.room || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16);
      const name = String(msg.name || '').trim().slice(0, 24) || conn.name || 'Guest';
      if (!room) return sendTo(ws, { type: 'error', code: 'bad-room', message: 'Room code missing.' });
      let r = rooms.get(room);
      if (!r) { r = new Map(); rooms.set(room, r); }
      if (r.size >= MAX_PEOPLE) return sendTo(ws, { type: 'error', code: 'room-full', message: 'This room is full (8 people max).' });
      const id = newId();
      const peer = { id, name, muted: false, ws };
      const existing = [...r.values()].map((p) => ({ id: p.id, name: p.name, muted: p.muted }));
      r.set(id, peer);
      ws.peer = { id, room };
      conn.room = room;
      conn.name = name;
      sendTo(ws, { type: 'joined', selfId: id, room, peers: existing });
      broadcast(room, { type: 'peer-joined', id, name }, id);
      broadcastPresence();
      return;
    }

    if (msg.type === 'call') {
      const target = conns.get(String(msg.to || ''));
      if (!target || target.ws.readyState !== 1) {
        return sendTo(ws, { type: 'call-failed', reason: 'offline', message: 'That person is no longer connected.' });
      }
      if (target.id === conn.id) return sendTo(ws, { type: 'call-failed', reason: 'self' });
      if (target.busy) return sendTo(ws, { type: 'call-failed', reason: 'busy', message: 'That person is already in a call.' });
      if (conn.busy) return sendTo(ws, { type: 'call-failed', reason: 'busy', message: 'You are already in a call.' });
      const room = String(msg.room || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16) || 'ATLAS-' + newId().slice(1, 7).toUpperCase();
      const callId = newCallId();
      conn.busy = true;
      target.busy = true;
      const call = { id: callId, from: conn.id, to: target.id, room, timer: null };
      call.timer = setTimeout(() => {
        if (!calls.has(callId)) return;
        sendConn(conn.id, { type: 'call-ended', callId, reason: 'no-answer' });
        sendConn(target.id, { type: 'call-ended', callId, reason: 'no-answer' });
        clearCall(callId, null);
      }, RING_TIMEOUT_MS);
      calls.set(callId, call);
      sendTo(target.ws, { type: 'incoming', callId, room, from: { id: conn.id, name: conn.name || 'Someone' } });
      sendTo(ws, { type: 'ringing', callId, room, to: { id: target.id, name: target.name } });
      broadcastPresence();
      return;
    }

    if (msg.type === 'accept') {
      const call = calls.get(String(msg.callId || ''));
      if (!call || call.to !== conn.id) return;
      clearTimeout(call.timer);
      calls.delete(call.id);
      sendConn(call.from, { type: 'accepted', callId: call.id, room: call.room });
      sendTo(ws, { type: 'accepted', callId: call.id, room: call.room });
      return;
    }

    if (msg.type === 'decline') {
      const call = calls.get(String(msg.callId || ''));
      if (!call || call.to !== conn.id) return;
      sendConn(call.from, { type: 'call-ended', callId: call.id, reason: 'declined' });
      clearCall(call.id, null);
      return;
    }

    if (msg.type === 'cancel') {
      const call = calls.get(String(msg.callId || ''));
      if (!call || call.from !== conn.id) return;
      sendConn(call.to, { type: 'call-ended', callId: call.id, reason: 'cancelled' });
      clearCall(call.id, null);
      return;
    }

    if (msg.type === 'leave') {
      const p = ws.peer;
      if (!p) return;
      const room = rooms.get(p.room);
      if (room) {
        room.delete(p.id);
        broadcast(p.room, { type: 'peer-left', id: p.id });
        if (room.size === 0) rooms.delete(p.room);
      }
      ws.peer = null;
      conn.room = null;
      conn.busy = false;
      broadcastPresence();
      return;
    }

    const p = ws.peer;
    if (!p) return;
    const room = rooms.get(p.room);
    if (!room) return;

    if (msg.type === 'signal') {
      const target = room.get(msg.to);
      if (target) sendTo(target.ws, { type: 'signal', from: p.id, data: msg.data });
    } else if (msg.type === 'state') {
      const me = room.get(p.id);
      if (me) me.muted = !!msg.muted;
      broadcast(p.room, { type: 'peer-state', id: p.id, muted: !!msg.muted }, p.id);
    } else if (msg.type === 'bye') {
      ws.close();
    }
  });

  ws.on('close', () => {
    // Only remove the entry if it is still ours: a replaced connection must not
    // delete the record of the one that took over its id.
    if (conns.get(connId) === conn || conns.get(conn.id) === conn) conns.delete(conn.id);
    const p = ws.peer;
    if (p) {
      const room = rooms.get(p.room);
      if (room) {
        room.delete(p.id);
        broadcast(p.room, { type: 'peer-left', id: p.id });
        if (room.size === 0) rooms.delete(p.room);
      }
    }
    // A ringing call dies with the connection, and the other side is told.
    for (const call of [...calls.values()]) {
      if (call.from !== connId && call.to !== connId) continue;
      const other = call.from === connId ? call.to : call.from;
      sendConn(other, { type: 'call-ended', callId: call.id, reason: 'offline' });
      clearCall(call.id, null);
    }
    broadcastPresence();
  });
});

const ping = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 25000);
wss.on('close', () => clearInterval(ping));

server.listen(PORT, () => console.log('ATLAS signalling on http://localhost:' + PORT));
