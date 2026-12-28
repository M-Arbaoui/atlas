// ATLAS signalling server: static files + a tiny WebSocket relay for SDP/ICE.
// Media never passes through here; only the handshake does.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const ROOT = path.join(__dirname, 'public');
const MAX_PEOPLE = 8;
// Bigger frames than this are a mistake or an attack: SDP is a few KB.
const WS_MAX_PAYLOAD = 64 * 1024;
// Joins per IP inside the window. One person joins once per call.
const JOIN_LIMIT = 20;
const JOIN_WINDOW_MS = 60 * 1000;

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

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = decodeURIComponent(url.pathname);
  if (p === '/ice.json') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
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
let counter = 0;
const newId = () => 'p' + (++counter).toString(36) + Math.random().toString(36).slice(2, 6);

function sendTo(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function broadcast(room, msg, exceptId) {
  const r = rooms.get(room);
  if (!r) return;
  for (const p of r.values()) if (p.id !== exceptId) sendTo(p.ws, msg);
}

wss.on('connection', (ws, req) => {
  // A bad frame, an oversized payload or a half-open socket must cost that one
  // connection, never the process.
  ws.on('error', () => { try { ws.terminate(); } catch {} });
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.peer = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'join') {
      if (ws.peer) return sendTo(ws, { type: 'error', code: 'already-joined', message: 'Already in a room on this connection.' });
      if (!joinAllowed(clientIp(req))) {
        return sendTo(ws, { type: 'error', code: 'rate-limited', message: 'Too many joins from this network. Wait a minute and try again.' });
      }
      const room = String(msg.room || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16);
      const name = String(msg.name || '').trim().slice(0, 24) || 'Guest';
      if (!room) return sendTo(ws, { type: 'error', code: 'bad-room', message: 'Room code missing.' });
      let r = rooms.get(room);
      if (!r) { r = new Map(); rooms.set(room, r); }
      if (r.size >= MAX_PEOPLE) return sendTo(ws, { type: 'error', code: 'room-full', message: 'This room is full (8 people max).' });
      const id = newId();
      const peer = { id, name, muted: false, ws };
      const existing = [...r.values()].map((p) => ({ id: p.id, name: p.name, muted: p.muted }));
      r.set(id, peer);
      ws.peer = { id, room };
      sendTo(ws, { type: 'joined', selfId: id, room, peers: existing });
      broadcast(room, { type: 'peer-joined', id, name }, id);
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
    const p = ws.peer;
    if (!p) return;
    const room = rooms.get(p.room);
    if (!room) return;
    room.delete(p.id);
    broadcast(p.room, { type: 'peer-left', id: p.id });
    if (room.size === 0) rooms.delete(p.room);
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
