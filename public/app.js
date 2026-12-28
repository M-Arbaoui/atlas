'use strict';

/* ATLAS — WebRTC mesh voice rooms, no framework, no build step. */

const $ = (id) => document.getElementById(id);
const MAX_PEOPLE = 8;
// Past four people the mesh stops being free: each browser carries one stream
// per other person. The audio is still voice, so the bitrate drops to keep the
// upstream sane, and the room says so quietly.
const COMFORTABLE_PEOPLE = 4;
const BITRATE_NORMAL = 32000;
const BITRATE_LARGE = 16000;
// Replaced at load time by /ice.json, which adds TURN when the host is
// configured with TURN_URLS / TURN_USERNAME / TURN_CREDENTIAL.
let ICE_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

async function loadIceConfig() {
  try {
    const res = await fetch('/ice.json', { cache: 'no-store' });
    const cfg = await res.json();
    if (cfg && Array.isArray(cfg.iceServers) && cfg.iceServers.length) ICE_SERVERS = cfg.iceServers;
  } catch (e) {
    /* keep the STUN-only default */
  }
}
loadIceConfig();
// Same origin by default; set window.ATLAS_SIGNAL_URL before this file to point a
// statically hosted page at a separate signalling server.
const SIGNAL_URL =
  window.ATLAS_SIGNAL_URL ||
  (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/signal';

const S = {
  ws: null,
  selfId: null,
  room: null,
  name: null,
  peers: new Map(),        // id -> peer
  localStream: null,
  muted: false,
  listenOnly: false,
  startedAt: 0,
  timerId: null,
  statsId: null,
  lastBytes: new Map(),
  audioCtx: null,
  selfAnalyser: null,
  statsOpen: false,
  leaving: false,
  retries: 0,
  session: 0,          // bumped on every join and leave: stale timers and sockets check it
  wsRetries: 0,
  reconnectTimer: null,
  reconnecting: false,
  samples: [],             // one row per person per second, for the CSV export
  hist: new Map(),         // id -> recent counters, for the 10 s loss window
  connId: null,            // our connection id, for presence and directed calls
  people: [],              // who else is online
  joinOnOpen: null,        // room to join as soon as the socket opens
  joinWait: null,          // resolver for the current join
  call: { state: 'idle' }, // idle | outgoing | incoming | in-call
};

/* ---------- tones: ringtone, ringback, notification ---------- */
/* All generated with Web Audio, a few hundred bytes of code instead of an
   audio file. Quiet on purpose, and stopped the moment the state changes. */
const Tone = {
  ctx: null,
  timer: null,
  kind: null,
  muted: localStorage.getItem('atlas-ring-muted') === '1',
};

function toneCtx() {
  if (!Tone.ctx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    Tone.ctx = new Ctx();
  }
  if (Tone.ctx.state === 'suspended') Tone.ctx.resume().catch(() => {});
  return Tone.ctx;
}

function beep(ctx, freq, at, dur, level) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level, at + 0.02);
  gain.gain.setValueAtTime(level, at + Math.max(0.05, dur - 0.05));
  gain.gain.linearRampToValueAtTime(0, at + dur);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(at);
  osc.stop(at + dur + 0.02);
}

function vibrate() {
  if (navigator.vibrate) { try { navigator.vibrate([180, 120, 180]); } catch {} }
}

function startTone(kind) {
  stopTone();
  if (Tone.muted) { if (kind === 'ring') vibrate(); return; }
  const ctx = toneCtx();
  if (!ctx) return;
  Tone.kind = kind;
  const cycle = () => {
    const t = ctx.currentTime;
    if (kind === 'ring') {
      beep(ctx, 784, t, 0.26, 0.05);
      beep(ctx, 588, t + 0.32, 0.26, 0.05);
      vibrate();
    } else {
      beep(ctx, 440, t, 0.8, 0.035);
    }
  };
  cycle();
  Tone.timer = setInterval(cycle, kind === 'ring' ? 2400 : 3000);
}

function stopTone() {
  if (Tone.timer) clearInterval(Tone.timer);
  Tone.timer = null;
  Tone.kind = null;
}

/* The notification sound, kept for message events when this app grows a chat.
   Short, two soft notes, never a loop. */
function notifySound() {
  if (Tone.muted) return;
  const ctx = toneCtx();
  if (!ctx) return;
  const t = ctx.currentTime;
  beep(ctx, 880, t, 0.08, 0.04);
  beep(ctx, 1320, t + 0.1, 0.08, 0.035);
}
window.atlasNotify = notifySound;

function setRingMuted(on) {
  Tone.muted = !!on;
  localStorage.setItem('atlas-ring-muted', Tone.muted ? '1' : '0');
  document.querySelectorAll('[data-ring-toggle]').forEach((b) => {
    b.setAttribute('aria-pressed', Tone.muted ? 'true' : 'false');
    b.textContent = Tone.muted ? 'Sound off' : 'Sound on';
  });
  if (Tone.muted) stopTone();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') stopTone();
});

/* ---------- helpers ---------- */

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function hueFor(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 360;
  return 235 + (h % 55) - 25; // stay in the violet family
}

function initials(name) {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
}

function fmtRoom(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16);
}

// Six random characters from a 32-symbol alphabet: 32^6 = about one in a
// billion, and still short enough to read out loud.
function randomCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(6);
  if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
  else for (let i = 0; i < 6; i++) bytes[i] = Math.floor(Math.random() * 256);
  let tail = '';
  for (let i = 0; i < 6; i++) tail += abc[bytes[i] % abc.length];
  return 'ATLAS-' + tail;
}

function send(msg) {
  if (S.ws && S.ws.readyState === WebSocket.OPEN) S.ws.send(JSON.stringify(msg));
}

/* ---------- join flow ---------- */

$('random-room').addEventListener('click', () => {
  $('room-input').value = randomCode();
});

$('room-input').addEventListener('input', (e) => {
  e.target.value = fmtRoom(e.target.value);
});

$('join-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  ensureAudioCtx(); // created inside the click, so mobile browsers allow it to run
  const name = $('name-input').value.trim();
  const room = fmtRoom($('room-input').value);
  const err = $('join-error');
  err.hidden = true;

  if (!name) return showError('Type a name first.');
  if (room.length < 3) return showError('The room code needs at least 3 characters.');

  const btn = $('join-btn');
  btn.disabled = true;
  btn.querySelector('span').textContent = 'Connecting…';
  try {
    await startCall(name, room);
  } catch (ex) {
    showError(ex && ex.message ? ex.message : 'Could not start the call.');
    btn.disabled = false;
    btn.querySelector('span').textContent = 'Join the room';
    teardown(false);
  }
});

function showError(msg) {
  const el = $('join-error');
  el.textContent = msg;
  el.hidden = false;
}

async function startCall(name, room) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('This browser cannot capture audio (needs HTTPS or localhost).');
  }
  // A call accepted from a prompt has no name argument: fall back to the field.
  S.name = name || S.name || ($('name-input') ? $('name-input').value.trim() : '') || 'Guest';
  name = S.name;
  S.room = room;
  S.leaving = false;
  S.session++;
  S.wsRetries = 0;
  S.samples = [];
  S.hist.clear();
  if (S.reconnectTimer) { clearTimeout(S.reconnectTimer); S.reconnectTimer = null; }
  setReconnecting(false);

  // The microphone is optional: if it is denied or missing, join anyway and
  // listen. The mic button then offers to switch the microphone on.
  try {
    S.localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    S.listenOnly = false;
  } catch (err) {
    const soft = ['NotAllowedError', 'PermissionDeniedError', 'NotFoundError', 'DevicesNotFoundError', 'NotReadableError', 'SecurityError'];
    if (!err || !soft.includes(err.name)) throw err;
    S.localStream = null;
    S.listenOnly = true;
  }

  S.joinOnOpen = { room, name };
  if (S.ws && S.ws.readyState === WebSocket.OPEN) {
    const waited = new Promise((resolve, reject) => { S.joinWait = { resolve, reject }; });
    send({ type: 'join', room, name });
    await waited;
    return;
  }
  await connectSocket(false);
}

function connectSocket(isReconnect) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const gen = S.session;
    const ws = new WebSocket(SIGNAL_URL);
    S.ws = ws;
    const failTimer = setTimeout(() => {
      if (!settled) { settled = true; reject(new Error('The signalling server did not answer.')); ws.close(); }
    }, 8000);

    ws.onopen = () => {
      send({ type: 'hello', name: S.name || ($('name-input') ? $('name-input').value.trim() : '') });
      if (S.joinOnOpen) send({ type: 'join', room: S.joinOnOpen.room, name: S.joinOnOpen.name });
    };

    ws.onmessage = (ev) => {
      if (S.ws !== ws) return;                 // a socket this call has already replaced
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }

      if (msg.type === 'joined') {
        clearTimeout(failTimer);
        S.selfId = msg.selfId;
        S.retries = 0;
        S.wsRetries = 0;
        if (S.reconnectTimer) { clearTimeout(S.reconnectTimer); S.reconnectTimer = null; }
        // A rejoin after a drop: the old peer connections died with the socket.
        const back = !!isReconnect || S.reconnecting || !$('call-screen').hidden;
        if (back) resetPeersForRejoin();
        setReconnecting(false);
        enterCall(back);
        // Each connection negotiates on its own through negotiationneeded, so a
        // newcomer and an old member can offer at the same time safely.
        for (const p of msg.peers) {
          const peer = S.peers.get(p.id) || createPeer(p.id, p.name);
          peer.muted = !!p.muted;
          // No offer here: the people already in the room offer to us.
        }
        if (S.muted) send({ type: 'state', muted: true });
        renderTiles();
        if (S.joinWait) { S.joinWait.resolve(); S.joinWait = null; }
        if (!settled) { settled = true; resolve(); }
      } else if (msg.type === 'peer-joined') {
        // We were here first, so we offer: the newcomer only answers. That keeps
        // the first handshake collision-free however many people arrive at once.
        if (!S.peers.has(msg.id)) {
          const peer = createPeer(msg.id, msg.name);
          renderTiles();
          peer.allowOffer = true;
          sendOffer(peer);
        }
      } else if (msg.type === 'peer-state') {
        const peer = S.peers.get(msg.id);
        if (peer) { peer.muted = !!msg.muted; updateTile(peer); }
      } else if (msg.type === 'signal') {
        onSignal(msg.from, msg.data);
      } else if (msg.type === 'peer-left') {
        dropPeer(msg.id);
      } else if (msg.type === 'welcome') {
        S.connId = msg.selfId;
      } else if (msg.type === 'presence') {
        S.people = msg.people || [];
        renderPresence();
      } else if (msg.type === 'incoming') {
        if (S.call.state !== 'idle') { send({ type: 'decline', callId: msg.callId }); return; }
        S.call = { state: 'incoming', callId: msg.callId, room: msg.room, name: (msg.from && msg.from.name) || 'Someone' };
        showIncoming();
        startTone('ring');
        notifySound();
      } else if (msg.type === 'ringing') {
        S.call = { state: 'outgoing', callId: msg.callId, room: msg.room, name: (msg.to && msg.to.name) || 'Someone' };
        showCalling();
        startTone('ringback');
      } else if (msg.type === 'accepted') {
        const room = msg.room;
        stopTone();
        hideCallPrompts();
        S.call = { state: 'in-call', room, name: S.call.name };
        const btn = $('join-btn');
        btn.disabled = true;
        btn.querySelector('span').textContent = 'Connecting…';
        startCall(S.name || ($('name-input').value.trim()), room).catch((ex) => {
          showError(ex && ex.message ? ex.message : 'Could not start the call.');
          resetCallUi();
        });
      } else if (msg.type === 'call-ended') {
        const reason = msg.reason || '';
        const who = S.call.name || 'They';
        stopTone();
        resetCallUi();
        if (reason === 'declined') showError(who + ' declined the call.');
        else if (reason === 'cancelled') showError('Call cancelled.');
        else if (reason === 'no-answer') showError('No answer.');
        else if (reason === 'offline') showError(who + ' is no longer connected.');
      } else if (msg.type === 'call-failed') {
        stopTone();
        resetCallUi();
        showError(msg.message || (msg.reason === 'busy' ? 'That person is already in a call.' : 'The call could not be placed.'));
      } else if (msg.type === 'error') {
        clearTimeout(failTimer);
        if (!settled) { settled = true; reject(new Error(msg.message || 'Could not join.')); }
        else { showToast(msg.message); leave(); }
      }
    };

    ws.onclose = () => {
      clearTimeout(failTimer);
      stopTone();
      if (S.ws !== ws) return;                  // superseded by the socket that replaced it
      if (gen !== S.session) return;            // a socket from a call he already left
      if (!settled) { settled = true; reject(new Error('The signalling server is unreachable.')); return; }
      if (S.leaving) return;
      scheduleReconnect();
    };
  });
}

/* ---------- staying in the call through a network drop ---------- */

function setReconnecting(on) {
  S.reconnecting = !!on;
  const banner = $('net-banner');
  if (banner) banner.hidden = !on;
  if (on) $('live-dot').dataset.state = 'reconnecting';
}

/* Backoff that never gives up: a dropped network keeps him in the room, with
   the call screen up, until it comes back. Leaving is the only way out. */
function scheduleReconnect() {
  if (S.leaving || !S.room) return;
  if (S.reconnectTimer) return;
  if (S.ws && S.ws.readyState === WebSocket.OPEN) return;
  setReconnecting(true);
  S.wsRetries = (S.wsRetries || 0) + 1;
  const delay = Math.min(8000, Math.round(600 * Math.pow(1.8, Math.min(S.wsRetries - 1, 6))));
  const gen = S.session;
  S.reconnectTimer = setTimeout(() => {
    S.reconnectTimer = null;
    if (gen !== S.session || S.leaving) return;
    if (!navigator.onLine) { scheduleReconnect(); return; }  // the online event retries sooner
    connectSocket(true).catch(() => { if (gen === S.session && !S.leaving) scheduleReconnect(); });
  }, delay);
}

function retryNow() {
  if (S.leaving || !S.room || $('call-screen').hidden) return;
  if (S.ws && (S.ws.readyState === WebSocket.OPEN || S.ws.readyState === WebSocket.CONNECTING)) return;
  if (S.reconnectTimer) { clearTimeout(S.reconnectTimer); S.reconnectTimer = null; }
  const gen = S.session;
  connectSocket(true).catch(() => { if (gen === S.session && !S.leaving) scheduleReconnect(); });
}

/* The peer connections belonged to the dead socket, so a rejoin rebuilds them.
   The microphone, the tiles of the others and the call timer stay put. */
function resetPeersForRejoin() {
  for (const id of [...S.peers.keys()]) dropPeer(id);
}

window.addEventListener('offline', () => {
  if (!S.leaving && S.room && !$('call-screen').hidden) setReconnecting(true);
});
window.addEventListener('online', () => {
  if (S.leaving || !S.room) return;
  if (S.ws && S.ws.readyState === WebSocket.OPEN) { setReconnecting(false); return; }
  retryNow();
});

/* ---------- peers ---------- */

function createPeer(id, name) {
  // An offer can arrive before the room list does; that peer is already ours.
  const existing = S.peers.get(id);
  if (existing) return existing;
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS, bundlePolicy: 'max-bundle' });
  const peer = {
    id,
    name: name || 'Guest',
    pc,
    muted: false,
    state: 'connecting',
    analyser: null,
    level: 0,
    el: null,
    // Perfect negotiation: both sides compare the same two ids, so exactly one
    // of them is polite. The polite side gives way when two offers collide.
    polite: S.selfId ? S.selfId > id : true,
    makingOffer: false,
    ignoreOffer: false,
    // Only the side that joins second offers first; the other waits for that
    // offer, which keeps the first handshake deterministic. Perfect negotiation
    // still resolves the collisions that happen later (ICE restart, mic on).
    allowOffer: false,
    pendingOffer: false,
  };
  S.peers.set(id, peer);

  if (S.localStream) {
    for (const track of S.localStream.getTracks()) pc.addTrack(track, S.localStream);
  } else {
    // Listening only: no track to send, but the offer must still carry a line
    // to receive on, so the other side has somewhere to put its audio.
    pc.addTransceiver('audio', { direction: 'recvonly' });
  }

  // Every change (first join, a microphone switched on later, an ICE restart)
  // is announced here instead of by hand at each call site.
  pc.onnegotiationneeded = async () => {
    if (!peer.allowOffer) { peer.pendingOffer = true; return; }
    await sendOffer(peer);
  };

  pc.onicecandidate = (e) => {
    if (e.candidate) send({ type: 'signal', to: id, data: { candidate: e.candidate } });
  };
  peer.pending = [];
  pc.ontrack = (e) => {
    const stream = e.streams[0] || new MediaStream([e.track]);
    attachRemoteAudio(peer, stream);
  };
  const sync = () => {
    peer.state = pc.connectionState;
    updateTile(peer);
    if (pc.connectionState === 'failed') scheduleRestart(peer, 0);
    else if (pc.connectionState === 'disconnected') scheduleRestart(peer, 2500);
    else if (pc.connectionState === 'connected') { peer.restarts = 0; peer.restarting = false; }
  };
  pc.onconnectionstatechange = sync;
  pc.oniceconnectionstatechange = sync;

  peer.createdAt = Date.now();
  addTile(peer);
  return peer;
}

/* A connection that never received an offer (a lost message, or a collision
   that left both sides waiting) gets one more chance, then an ICE restart. */
async function nudgePeers() {
  const now = Date.now();
  for (const peer of S.peers.values()) {
    if (!peer.pc || peer.pc.connectionState === 'connected' || peer.pc.connectionState === 'closed') continue;
    const age = now - (peer.createdAt || now);
    if (age < 6000) continue;
    if (!peer.pc.remoteDescription && peer.pc.signalingState === 'stable' && !peer.makingOffer) {
      peer.allowOffer = true;
      await sendOffer(peer);
    }
    // No restart from here on purpose: restartIce raises negotiationneeded,
    // and a second offer on a pair that is still negotiating is what used to
    // leave a connection stuck. Failed pairs are restarted by scheduleRestart,
    // which only runs once the pair is actually failed or disconnected.
  }
}
setInterval(() => { if (!S.leaving && S.peers.size) nudgePeers(); }, 5000);

async function sendOffer(peer) {
  if (peer.makingOffer || !peer.pc || peer.pc.signalingState !== 'stable') return;
  try {
    peer.makingOffer = true;
    peer.pendingOffer = false;
    await peer.pc.setLocalDescription();
    send({ type: 'signal', to: peer.id, data: { sdp: peer.pc.localDescription, name: S.name } });
  } catch (e) {
    console.warn('negotiation', e);
  } finally {
    peer.makingOffer = false;
  }
}

/* A dropped or failed connection is not the end: restart ICE a few times before
   telling the user, and show the attempt on the tile. */
function scheduleRestart(peer, delay) {
  if (peer.restartTimer) return;
  const attempts = peer.restarts || 0;
  if (attempts >= 5) { peer.state = 'failed'; updateTile(peer); return; }
  const wait = delay + (peer.initiator ? 0 : 4000);
  peer.restartTimer = setTimeout(() => {
    peer.restartTimer = null;
    restartIce(peer);
  }, wait);
}

async function restartIce(peer) {
  if (!peer.pc || peer.pc.connectionState === 'connected') return;
  peer.restarts = (peer.restarts || 0) + 1;
  peer.restarting = true;
  peer.state = 'restarting';
  updateTile(peer);
  try {
    // restartIce() raises negotiationneeded, which sends the offer through the
    // same path as everything else.
    peer.pc.restartIce();
    if (peer.pc.signalingState === 'stable' && !peer.makingOffer) {
      peer.makingOffer = true;
      await peer.pc.setLocalDescription();
      send({ type: 'signal', to: peer.id, data: { sdp: peer.pc.localDescription, name: S.name } });
    }
  } catch (e) {
    console.warn('ice restart', e);
  } finally {
    peer.makingOffer = false;
  }
  setTimeout(() => { peer.restarting = false; }, 6000);
}

/* Perfect negotiation, as in the WebRTC spec's example: the impolite peer wins
   a collision, the polite peer rolls its own offer back and takes the incoming
   one. Without it, two offers crossing in flight lost one of them silently and
   the call sat there connecting forever. */
async function onSignal(from, data) {
  let peer = S.peers.get(from);
  if (!peer) {
    if (!data || !data.sdp || data.sdp.type !== 'offer') return;
    peer = createPeer(from, data.name);
    renderTiles();
  }
  // One message at a time per peer: an offer, an answer and a rollback must not
  // interleave, or the connection is left half-negotiated.
  peer.chain = (peer.chain || Promise.resolve())
    .then(() => processSignal(peer, from, data))
    .catch((e) => console.warn('signal handling', e));
  return peer.chain;
}

async function processSignal(peer, from, data) {
  try {
    if (data.sdp) {
      const desc = data.sdp;
      const offerCollision = desc.type === 'offer' && (peer.makingOffer || peer.pc.signalingState !== 'stable');
      peer.ignoreOffer = !peer.polite && offerCollision;
      if (peer.ignoreOffer) return;   // our own offer stands; theirs is dropped on purpose
      if (offerCollision) {
        await Promise.all([
          peer.pc.setLocalDescription({ type: 'rollback' }),
          peer.pc.setRemoteDescription(desc),
        ]);
      } else {
        await peer.pc.setRemoteDescription(desc);
      }
      if (desc.type === 'offer') {
        await peer.pc.setLocalDescription();
        send({ type: 'signal', to: from, data: { sdp: peer.pc.localDescription } });
        peer.allowOffer = true;
        peer.pendingOffer = false;
      } else {
        peer.allowOffer = true;
      }
      await flushCandidates(peer);
    } else if (data.candidate) {
      if (!peer.pc.remoteDescription || !peer.pc.remoteDescription.type) {
        // Candidates can arrive before the offer/answer is applied; dropping them
        // used to kill the connection. Hold them and apply them in order.
        peer.pending.push(data.candidate);
      } else {
        await peer.pc.addIceCandidate(data.candidate).catch(() => {});
      }
    }
  } catch (e) {
    console.warn('signal handling', e);
  }
}

async function flushCandidates(peer) {
  if (!peer.pending || !peer.pending.length) return;
  const queue = peer.pending.splice(0);
  for (const cand of queue) {
    try { await peer.pc.addIceCandidate(cand); } catch (e) {}
  }
}

function dropPeer(id) {
  const peer = S.peers.get(id);
  if (!peer) return;
  try { peer.pc.close(); } catch {}
  if (peer.audioEl) {
    pendingPlay.delete(peer.audioEl);
    try { peer.audioEl.pause(); peer.audioEl.srcObject = null; } catch {}
    peer.audioEl.remove();
  }
  try { peer.srcNode && peer.srcNode.disconnect(); } catch {}
  try { peer.gainNode && peer.gainNode.disconnect(); } catch {}
  if (peer.el) peer.el.remove();
  S.lastBytes.delete(id);
  S.peers.delete(id);
  renderTiles();
  renderPeerStats();
}

/* ---------- audio + levels ---------- */

function ensureAudioCtx() {
  if (!S.audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    S.audioCtx = new Ctx();
  }
  if (S.audioCtx.state === 'suspended') S.audioCtx.resume().catch(() => {});
  return S.audioCtx;
}

/* Browsers only let audio start after a gesture. The context is created on the
   join click, and anything still waiting for a gesture retries on the next tap. */
const pendingPlay = new Set();
function retryPending() {
  ensureAudioCtx();
  for (const el of [...pendingPlay]) {
    el.play().then(() => pendingPlay.delete(el)).catch(() => {});
  }
}
document.addEventListener('pointerdown', retryPending, { passive: true });
document.addEventListener('touchstart', retryPending, { passive: true });
document.addEventListener('keydown', retryPending);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') retryPending();
});

function attachRemoteAudio(peer, stream) {
  const ctx = ensureAudioCtx();
  if (!ctx) return;

  const src = ctx.createMediaStreamSource(stream);
  const an = ctx.createAnalyser();
  an.fftSize = 512;
  an.smoothingTimeConstant = 0.65;
  const gain = ctx.createGain();
  gain.gain.value = 1;
  src.connect(an);
  src.connect(gain);
  peer.analyser = an;
  peer.srcNode = src;
  peer.gainNode = gain;

  // Off-screen element: a fallback for browsers that will not route a remote
  // stream through Web Audio, and the media-session handle. Muted while the
  // context plays, so nothing is ever heard twice.
  const audio = document.createElement('audio');
  audio.srcObject = stream;
  audio.autoplay = true;
  audio.playsInline = true;
  audio.setAttribute('playsinline', '');
  audio.setAttribute('webkit-playsinline', '');
  audio.className = 'remote-audio';
  audio.style.cssText = 'position:fixed;left:-10px;bottom:-10px;width:1px;height:1px;opacity:0;pointer-events:none;';
  document.body.appendChild(audio);
  peer.audioEl = audio;

  const viaContext = () => {
    try { gain.connect(ctx.destination); } catch (e) {}
    audio.muted = true;
    audio.play().catch(() => {});
  };

  if (ctx.state === 'running') {
    peer.viaCtx = true;
    viaContext();
  } else {
    audio.muted = false;
    audio.play().catch(() => pendingPlay.add(audio));
  }

  // If the context never comes up, fall back to plain element playback.
  setTimeout(() => {
    if (peer.audioEl !== audio || peer.viaCtx) return;
    if (ctx.state === 'running') { peer.viaCtx = true; viaContext(); return; }
    try { gain.disconnect(ctx.destination); } catch (e) {}
    audio.muted = false;
    audio.play().catch(() => pendingPlay.add(audio));
  }, 1500);
}

function selfLevel() {
  if (S.muted || !S.localStream) return 0;
  if (!S.selfAnalyser) {
    const ctx = ensureAudioCtx();
    const src = ctx.createMediaStreamSource(S.localStream);
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    an.smoothingTimeConstant = 0.65;
    src.connect(an);
    S.selfAnalyser = an;
  }
  return readLevel(S.selfAnalyser);
}

const levelBuf = new Uint8Array(512);
function readLevel(analyser) {
  analyser.getByteTimeDomainData(levelBuf);
  let sum = 0;
  for (let i = 0; i < levelBuf.length; i++) {
    const v = (levelBuf[i] - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / levelBuf.length);
}

let frame = 0;
function meterLoop() {
  frame++;
  if (frame % 3 === 0) {
    for (const peer of S.peers.values()) {
      if (!peer.analyser) continue;
      const lvl = readLevel(peer.analyser);
      peer.level = lvl;
      const speaking = lvl > 0.02 && !peer.muted;
      if (peer.el) {
        peer.el.dataset.speaking = speaking ? 'true' : 'false';
        peer.el.style.setProperty('--lvl', Math.min(1, lvl * 5.5).toFixed(3));
      }
    }
    const selfTile = document.querySelector('.tile[data-self="true"]');
    if (selfTile) {
      const lvl = selfLevel();
      selfTile.dataset.speaking = lvl > 0.02 ? 'true' : 'false';
      selfTile.style.setProperty('--lvl', Math.min(1, lvl * 5.5).toFixed(3));
    }
  }
  requestAnimationFrame(meterLoop);
}

/* ---------- tiles ---------- */

function addTile(peer) {
  const el = document.createElement('article');
  el.className = 'tile';
  el.dataset.id = peer.id;
  el.dataset.state = 'connecting';
  el.style.setProperty('--h', hueFor(peer.id));
  el.innerHTML =
    '<div class="avatar" style="--h:' + hueFor(peer.id) + '"><span>' + esc(initials(peer.name)) + '</span></div>' +
    '<div class="tile-badge">Connecting</div>' +
    '<div class="tile-name"><svg class="muted-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3.5 3.5l17 17"/><path d="M15 9.5V5.5a3 3 0 0 0-5.7-1.3"/><path d="M9 9v2.5a3 3 0 0 0 4.3 2.7"/><path d="M5.5 11.5a6.5 6.5 0 0 0 9.9 5.6"/><path d="M12 18v3.5"/></svg>' +
    esc(peer.name) + ' <span class="tile-meter" aria-hidden="true"><i></i><i></i><i></i><i></i></span>' + '</div>';
  peer.el = el;
  $('tiles').appendChild(el);
  renderTiles();
}

function addSelfTile() {
  const el = document.createElement('article');
  el.className = 'tile';
  el.dataset.self = 'true';
  el.dataset.state = 'connected';
  el.style.setProperty('--h', hueFor(S.selfId || S.name));
  el.innerHTML =
    '<div class="avatar" style="--h:' + hueFor(S.selfId || S.name) + '"><span>' + esc(initials(S.name)) + '</span></div>' +
    '<div class="tile-name"><svg class="muted-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3.5 3.5l17 17"/><path d="M15 9.5V5.5a3 3 0 0 0-5.7-1.3"/><path d="M9 9v2.5a3 3 0 0 0 4.3 2.7"/><path d="M5.5 11.5a6.5 6.5 0 0 0 9.9 5.6"/><path d="M12 18v3.5"/></svg>' +
    esc(S.name) + ' <span style="color:var(--muted-2);font-weight:400">· you</span> <span class="tile-meter" aria-hidden="true"><i></i><i></i><i></i><i></i></span></div>';
  el.id = 'self-tile';
  $('tiles').insertBefore(el, $('tiles').firstChild);
}

function renderTiles() {
  const count = S.peers.size + 1;
  $('tiles').dataset.count = String(Math.min(count, 4));
  $('stage-hint').hidden = S.peers.size > 0;
  if (S.listenOnly && S.peers.size === 0) {
    $('stage-hint').textContent = 'Listening only - the microphone is blocked. Tap Speak to try again.';
    $('stage-hint').hidden = false;
  }
  $('people-count').textContent = count + (count === 1 ? ' person' : ' people');
  applyRoomSize(count);
  const list = [...$('tiles').children];
  // keep self first, peers after
  list.sort((a, b) => (a.dataset.self === 'true' ? -1 : b.dataset.self === 'true' ? 1 : 0));
  list.forEach((el) => $('tiles').appendChild(el));
}

/* Above four people: a quiet note, and a lower Opus ceiling on every outgoing
   stream, so a large room does not saturate someone's upstream. */
function applyRoomSize(count) {
  const n = count || (S.peers.size + 1);
  const note = $('mesh-note');
  if (note) note.hidden = n <= COMFORTABLE_PEOPLE;
  const cap = n > COMFORTABLE_PEOPLE ? BITRATE_LARGE : BITRATE_NORMAL;
  for (const peer of S.peers.values()) {
    for (const sender of peer.pc.getSenders()) {
      if (!sender.track || sender.track.kind !== 'audio') continue;
      try {
        const params = sender.getParameters();
        if (!params.encodings || !params.encodings.length) params.encodings = [{}];
        if (params.encodings[0].maxBitrate === cap) continue;
        params.encodings[0].maxBitrate = cap;
        sender.setParameters(params).catch(() => {});
      } catch (e) { /* a sender that cannot be tuned keeps the browser default */ }
    }
  }
}

function updateTile(peer) {
  if (!peer.el) return;
  peer.el.dataset.state =
    peer.state === 'connected' || peer.state === 'completed' ? 'connected' :
    peer.state === 'restarting' ? 'disconnected' : peer.state;
  peer.el.dataset.muted = peer.muted ? 'true' : 'false';
  if (peer.muted) peer.el.dataset.speaking = 'false';
  const badge = peer.el.querySelector('.tile-badge');
  if (badge) {
    badge.textContent =
      peer.state === 'restarting' ? 'Reconnecting…' :
      peer.state === 'failed' ? 'No connection' :
      peer.state === 'disconnected' ? 'Reconnecting…' :
      peer.state === 'connected' ? 'Connected' : 'Connecting';
  }
}

/* ---------- stats ---------- */

function fmt(n, digits) {
  if (!isFinite(n)) return '—';
  return digits === 0 ? String(Math.round(n)) : n.toFixed(digits);
}

/* Live quality. Everything here comes from RTCPeerConnection.getStats():
   the selected candidate pair tells us whether the audio is direct or going
   through the relay, and whether it rides UDP or TCP. Loss is measured over a
   ten-second window, so one bad second does not mark the whole call. */
const LOSS_WINDOW_MS = 10000;

function qualityOf(loss, rtt, jitter) {
  if (loss > 5 || rtt > 400 || jitter > 60) return 'poor';
  if (loss > 1.5 || rtt > 200 || jitter > 30) return 'medium';
  return 'good';
}

async function collectStats() {
  if (!S.peers.size) { renderPeerStats(); return; }
  const now = performance.now();
  const rows = [];
  let inKbps = 0, outKbps = 0, maxJitter = 0, maxRtt = 0, codec = '', path = '', proto = '';
  let winLost = 0, winRecv = 0;

  for (const peer of S.peers.values()) {
    if (peer.pc.connectionState !== 'connected' && peer.pc.connectionState !== 'completed') continue;
    let report;
    try { report = await peer.pc.getStats(); } catch { continue; }

    let inBytes = 0, outBytes = 0, lost = 0, recv = 0, jitter = 0, rtt = 0, mime = '';
    let pair = null;
    report.forEach((r) => {
      if (r.type === 'inbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) {
        inBytes += r.bytesReceived || 0;
        lost += r.packetsLost || 0;
        recv += r.packetsReceived || 0;
        jitter = Math.max(jitter, (r.jitter || 0) * 1000);
        if (r.codecId) {
          const c = report.get(r.codecId);
          if (c && c.mimeType) mime = c.mimeType.split('/')[1];
        }
      }
      if (r.type === 'outbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) {
        outBytes += r.bytesSent || 0;
      }
      if (r.type === 'transport' && r.selectedCandidatePairId) pair = report.get(r.selectedCandidatePairId) || pair;
      if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r;
      if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.currentRoundTripTime != null) {
        rtt = Math.max(rtt, r.currentRoundTripTime * 1000);
      }
      if (r.type === 'remote-inbound-rtp' && r.roundTripTime != null) {
        rtt = Math.max(rtt, r.roundTripTime * 1000);
      }
    });

    // Direct or relayed, UDP or TCP: read it off the pair that actually carries
    // the audio, not off the list of servers we were given.
    let peerPath = '', peerProto = '';
    if (pair) {
      const local = report.get(pair.localCandidateId);
      const remote = report.get(pair.remoteCandidateId);
      const types = [local && local.candidateType, remote && remote.candidateType];
      peerPath = types.includes('relay') ? 'relay' : 'direct';
      peerProto = (pair.protocol || (local && local.protocol) || (remote && remote.protocol) || '').toLowerCase();
      if (pair.currentRoundTripTime != null) rtt = Math.max(rtt, pair.currentRoundTripTime * 1000);
    }

    const hist = S.hist.get(peer.id) || [];
    hist.push({ ts: now, inBytes, outBytes, lost, recv });
    while (hist.length > 2 && now - hist[0].ts > LOSS_WINDOW_MS) hist.shift();
    S.hist.set(peer.id, hist);

    const first = hist[0], prev = hist[hist.length - 2];
    const dt = prev ? (now - prev.ts) / 1000 : 0;
    const peerIn = prev && dt > 0 ? Math.max(0, ((inBytes - prev.inBytes) * 8) / 1000 / dt) : 0;
    const peerOut = prev && dt > 0 ? Math.max(0, ((outBytes - prev.outBytes) * 8) / 1000 / dt) : 0;

    const spanLost = Math.max(0, lost - first.lost);
    const spanRecv = Math.max(0, recv - first.recv);
    const peerLoss = spanLost + spanRecv > 0 ? (spanLost / (spanLost + spanRecv)) * 100 : 0;

    rows.push({ id: peer.id, name: peer.name, inKbps: peerIn, outKbps: peerOut, rtt, jitter, loss: peerLoss, codec: mime || 'opus', path: peerPath, proto: peerProto });

    inKbps += peerIn;
    outKbps += peerOut;
    winLost += spanLost;
    winRecv += spanRecv;
    maxJitter = Math.max(maxJitter, jitter);
    maxRtt = Math.max(maxRtt, rtt);
    if (mime) codec = mime;
    if (peerPath) { path = path && path !== peerPath ? 'mixed' : peerPath; }
    if (peerProto) { proto = proto && proto !== peerProto ? 'mixed' : peerProto; }
  }

  const loss = winLost + winRecv > 0 ? (winLost / (winLost + winRecv)) * 100 : 0;

  $('s-bitrate').textContent = rows.length ? fmt(inKbps, inKbps < 10 ? 1 : 0) : '—';
  $('s-out').textContent = rows.length ? fmt(outKbps, outKbps < 10 ? 1 : 0) : '—';
  $('s-rtt').textContent = rows.length ? fmt(maxRtt, 1) : '—';
  $('s-jitter').textContent = rows.length ? fmt(maxJitter, 1) : '—';
  $('s-loss').textContent = rows.length ? fmt(loss, 1) : '—';
  $('s-path').textContent = rows.length && path ? (path === 'mixed' ? 'Mixed' : path === 'relay' ? 'Relayed' : 'Direct') : '—';
  $('s-path-note').textContent = rows.length && proto ? (proto === 'mixed' ? 'udp and tcp' : proto) : 'direct or relayed';
  $('s-codec').textContent = rows.length ? codec.charAt(0).toUpperCase() + codec.slice(1) : '—';
  $('s-codec-note').textContent = rows.length ? '48 kHz mono' : 'audio';

  const q = rows.length ? qualityOf(loss, maxRtt, maxJitter) : 'unknown';
  const box = $('s-quality');
  box.dataset.q = q;
  $('s-quality-label').textContent = q === 'unknown' ? 'Measuring' : q === 'good' ? 'Good' : q === 'medium' ? 'Medium' : 'Poor';

  // One row per person per second: the measurement session, ready for a CSV.
  const t = Date.now();
  for (const r of rows) {
    S.samples.push({
      t,
      peer: r.name,
      inKbps: +r.inKbps.toFixed(1),
      outKbps: +r.outKbps.toFixed(1),
      rtt: +r.rtt.toFixed(1),
      jitter: +r.jitter.toFixed(1),
      loss: +r.loss.toFixed(2),
      path: r.path,
      proto: r.proto,
      codec: r.codec,
    });
  }
  if (S.samples.length > 40000) S.samples.splice(0, S.samples.length - 40000);

  renderPeerStats(rows);
}

/* The CSV is built in the page, so the measurements never leave the browser. */
function exportCsv() {
  if (!S.samples.length) { $('csv-note').textContent = 'Nothing measured yet.'; return; }
  const head = ['time_iso', 'elapsed_s', 'peer', 'in_kbps', 'out_kbps', 'rtt_ms', 'jitter_ms', 'loss_pct_10s', 'path', 'transport', 'codec'];
  const t0 = S.samples[0].t;
  const lines = [head.join(',')];
  for (const r of S.samples) {
    lines.push([
      new Date(r.t).toISOString(),
      ((r.t - t0) / 1000).toFixed(0),
      '"' + String(r.peer).replace(/"/g, '""') + '"',
      r.inKbps, r.outKbps, r.rtt, r.jitter, r.loss,
      r.path || '', r.proto || '', r.codec || '',
    ].join(','));
  }
  const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'atlas-' + (S.room || 'call') + '-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '') + '.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  $('csv-note').textContent = S.samples.length + ' rows exported';
}
$('csv-btn').addEventListener('click', exportCsv);

function renderPeerStats(rows) {
  const list = $('peer-stat-list');
  const empty = $('peer-stats-empty');
  const peers = S.peers.size;
  empty.hidden = peers > 0;
  if (!rows) {
    list.innerHTML = '';
    for (const peer of S.peers.values()) {
      const li = document.createElement('li');
      li.className = 'peer-row';
      li.dataset.id = peer.id;
      li.innerHTML =
        '<span class="p-name"><span class="swatch" style="--h:' + hueFor(peer.id) + '"></span>' + esc(peer.name) + '</span>' +
        '<span class="p-bit">—</span>' +
        '<span class="p-detail">connecting…</span>';
      list.appendChild(li);
    }
    return;
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  list.innerHTML = '';
  for (const peer of S.peers.values()) {
    const r = byId.get(peer.id);
    const li = document.createElement('li');
    li.className = 'peer-row';
    li.innerHTML =
      '<span class="p-name"><span class="swatch" style="--h:' + hueFor(peer.id) + '"></span>' + esc(peer.name) + '</span>' +
      '<span class="p-bit">' + (r ? fmt(r.inKbps, r.inKbps < 10 ? 1 : 0) + ' kbps' : '—') + '</span>' +
      '<span class="p-detail">' +
        (r ? '↑ ' + fmt(r.outKbps, r.outKbps < 10 ? 1 : 0) + ' kbps · RTT ' + fmt(r.rtt, 1) + ' ms · jitter ' + fmt(r.jitter, 1) +
             ' ms · loss ' + fmt(r.loss, 1) + '% · ' + r.codec +
             (r.path ? ' · ' + (r.path === 'relay' ? 'relayed' : 'direct') + (r.proto ? ' ' + r.proto : '') : '')
           : 'connecting…') +
      '</span>';
    list.appendChild(li);
  }
}

/* ---------- call lifecycle ---------- */

function enterCall(keepTimer) {
  $('join-screen').hidden = true;
  $('call-screen').hidden = false;
  $('room-label').textContent = S.room;
  $('live-dot').dataset.state = 'connecting';
  $('tiles').innerHTML = '';
  addSelfTile();
  renderTiles();
  renderPeerStats();
  updateMicUi();

  if (!keepTimer || !S.startedAt) S.startedAt = Date.now();
  clearInterval(S.timerId);
  S.timerId = setInterval(() => {
    const s = Math.floor((Date.now() - S.startedAt) / 1000);
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    $('call-timer').textContent = mm + ':' + ss;
    const anyConnected = [...S.peers.values()].some((p) => p.pc.connectionState === 'connected');
    $('live-dot').dataset.state = S.reconnecting ? 'reconnecting' : (anyConnected ? 'live' : 'connecting');
  }, 1000);

  clearInterval(S.statsId);
  S.statsId = setInterval(collectStats, 1000);
  collectStats();
  requestAnimationFrame(meterLoop);
}

function teardown(backToJoin) {
  clearInterval(S.timerId);
  clearInterval(S.statsId);
  S.timerId = S.statsId = null;
  for (const peer of S.peers.values()) {
    try { peer.pc.close(); } catch {}
    try { peer.srcNode && peer.srcNode.disconnect(); } catch {}
    try { peer.gainNode && peer.gainNode.disconnect(); } catch {}
    if (peer.audioEl) {
      pendingPlay.delete(peer.audioEl);
      try { peer.audioEl.pause(); peer.audioEl.srcObject = null; } catch {}
      peer.audioEl.remove();
    }
  }
  S.peers.clear();
  S.lastBytes.clear();
  if (S.localStream) {
    S.localStream.getTracks().forEach((t) => t.stop());
    S.localStream = null;
  }
  // The socket stays open: it carries presence, and the next call reuses it.
  S.selfAnalyser = null;
  S.selfId = null;
  if (backToJoin) {
    closeInvite();
    $('call-screen').hidden = true;
    $('join-screen').hidden = false;
    $('stats-panel').hidden = true;
    S.statsOpen = false;
    document.body.classList.remove('stats-open');
    $('stats-toggle').setAttribute('aria-pressed', 'false');
    $('stats-btn').setAttribute('aria-pressed', 'false');
    $('tiles').innerHTML = '';
    $('call-timer').textContent = '00:00';
    $('mic-label').textContent = 'Mute';
    $('mic-btn').setAttribute('aria-pressed', 'false');
    S.muted = false;
    S.listenOnly = false;
    $('mic-btn').querySelector('.i-mic').hidden = false;
    $('mic-btn').querySelector('.i-mic-off').hidden = true;
    const btn = $('join-btn');
    btn.disabled = false;
    btn.querySelector('span').textContent = 'Join the room';
  }
}

function leave() {
  S.leaving = true;
  S.session++;                       // nothing from this call may come back
  const name = S.name || ($('name-input') ? $('name-input').value.trim() : '');
  S.room = null;
  S.name = name;                     // kept: we stay online for presence
  S.joinOnOpen = null;
  if (S.reconnectTimer) { clearTimeout(S.reconnectTimer); S.reconnectTimer = null; }
  S.wsRetries = 0;
  // The socket stays open: leaving a room is not leaving the app. The server
  // drops us from the room and puts us back in the presence list.
  send({ type: 'leave' });
  send({ type: 'hello', name: name || '' });
  send({ type: 'presence' });
  teardown(true);
  setReconnecting(false);
  stopTone();
  S.call = { state: 'idle' };
  S.leaving = false;
}

$('leave-btn').addEventListener('click', leave);

function updateMicUi() {
  const btn = $('mic-btn');
  const on = S.listenOnly ? false : S.muted;
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.querySelector('.i-mic').hidden = !!on;
  btn.querySelector('.i-mic-off').hidden = !on;
  $('mic-label').textContent = S.listenOnly ? 'Speak' : (S.muted ? 'Unmute' : 'Mute');
  const selfTile = $('self-tile');
  if (selfTile) {
    selfTile.dataset.muted = on ? 'true' : 'false';
    if (on) selfTile.dataset.speaking = 'false';
  }
}

/* Switching the microphone on later, in a call that started without one. */
async function enableMic() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    S.localStream = stream;
    S.listenOnly = false;
    S.muted = false;
    S.selfAnalyser = null;
    for (const peer of S.peers.values()) {
      try {
        for (const track of stream.getTracks()) peer.pc.addTrack(track, stream);
        // Adding the track raises negotiationneeded on that connection.
      } catch (e) { console.warn('enable mic', e); }
    }
    updateMicUi();
  } catch (e) {
    showToast('The microphone is still blocked. Allow it in the browser settings, then tap again.');
  }
}

$('mic-btn').addEventListener('click', () => {
  if (S.listenOnly) { enableMic(); return; }
  S.muted = !S.muted;
  if (S.localStream) S.localStream.getAudioTracks().forEach((t) => { t.enabled = !S.muted; });
  send({ type: 'state', muted: S.muted });
  updateMicUi();
});

function toggleStats(force) {
  S.statsOpen = typeof force === 'boolean' ? force : !S.statsOpen;
  $('stats-panel').hidden = !S.statsOpen;
  $('stats-toggle').setAttribute('aria-pressed', S.statsOpen ? 'true' : 'false');
  $('stats-btn').setAttribute('aria-pressed', S.statsOpen ? 'true' : 'false');
  document.body.classList.toggle('stats-open', S.statsOpen);
}
$('stats-toggle').addEventListener('click', () => toggleStats());
$('stats-btn').addEventListener('click', () => toggleStats());
$('stats-close').addEventListener('click', () => toggleStats(false));

/* The invite is the whole link, not just the code: the person who taps it lands
   on the join screen with the room already filled in. */
function inviteLink() {
  const room = S.room || fmtRoom($('room-input').value);
  return location.origin + location.pathname + '?room=' + encodeURIComponent(room);
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

$('copy-room').addEventListener('click', async () => {
  const btn = $('copy-room');
  const ok = await copyText(inviteLink());
  btn.textContent = ok ? 'Link copied' : 'Select it below';
  if (!ok) openInvite();
  setTimeout(() => { btn.textContent = 'Invite'; }, 1800);
});

function renderQr() {
  const box = $('qr-box');
  const link = inviteLink();
  $('invite-url').value = link;
  $('qr-room').textContent = S.room || fmtRoom($('room-input').value);
  box.innerHTML = '';
  if (typeof qrcode !== 'function') {
    $('invite-note').textContent = 'The QR code could not load. Send the link instead.';
    return;
  }
  try {
    const qr = qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  } catch (e) {
    $('invite-note').textContent = 'The QR code could not be built. Send the link instead.';
  }
}

function openInvite() {
  renderQr();
  $('invite-panel').hidden = false;
}
function closeInvite() { $('invite-panel').hidden = true; }

$('qr-btn').addEventListener('click', openInvite);
$('invite-close').addEventListener('click', closeInvite);
$('invite-panel').addEventListener('click', (e) => { if (e.target === $('invite-panel')) closeInvite(); });
$('invite-copy').addEventListener('click', async () => {
  const ok = await copyText($('invite-url').value);
  $('invite-copy').querySelector('span').textContent = ok ? 'Copied' : 'Select it';
  setTimeout(() => { $('invite-copy').querySelector('span').textContent = 'Copy link'; }, 1600);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('invite-panel').hidden) closeInvite(); });

function showToast(msg) {
  if (!msg) return;
  showError(msg);
}

window.addEventListener('beforeunload', () => {
  send({ type: 'bye' });
});

/* ---------- presence and directed calls ---------- */

function renderPresence() {
  const box = $('presence');
  const list = $('presence-list');
  if (!box || !list) return;
  const people = S.people || [];
  box.hidden = people.length === 0;
  list.innerHTML = '';
  for (const person of people) {
    const li = document.createElement('li');
    li.className = 'person';
    const dot = document.createElement('span');
    dot.className = 'person-dot';
    dot.dataset.busy = person.busy ? 'true' : 'false';
    const name = document.createElement('span');
    name.className = 'person-name';
    name.textContent = person.name;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'call-btn';
    btn.textContent = person.busy ? 'In a call' : 'Call';
    btn.disabled = !!person.busy || S.call.state !== 'idle';
    btn.addEventListener('click', () => placeCall(person));
    li.append(dot, name, btn);
    list.appendChild(li);
  }
}

function placeCall(person) {
  if (!person || !S.ws || S.ws.readyState !== WebSocket.OPEN) {
    showError('Not connected yet. Give it a second and try again.');
    return;
  }
  S.name = $('name-input').value.trim() || S.name || 'Guest';
  send({ type: 'hello', name: S.name });
  send({ type: 'call', to: person.id });
}

function showIncoming() {
  const box = $('incoming');
  $('incoming-name').textContent = S.call.name;
  box.hidden = false;
  setRingMuted(Tone.muted);
  document.body.classList.add('prompt-open');
}

function showCalling() {
  const box = $('calling');
  $('calling-name').textContent = S.call.name;
  box.hidden = false;
  document.body.classList.add('prompt-open');
}

function hideCallPrompts() {
  $('incoming').hidden = true;
  $('calling').hidden = true;
  document.body.classList.remove('prompt-open');
}

function resetCallUi() {
  stopTone();
  S.call = { state: 'idle' };
  hideCallPrompts();
  const btn = $('join-btn');
  btn.disabled = false;
  btn.querySelector('span').textContent = 'Join the room';
  renderPresence();
}

$('incoming-accept').addEventListener('click', () => {
  const call = S.call;
  if (call.state !== 'incoming') return;
  stopTone();
  hideCallPrompts();
  send({ type: 'accept', callId: call.callId });
});

$('incoming-decline').addEventListener('click', () => {
  const call = S.call;
  if (call.state !== 'incoming') return;
  stopTone();
  send({ type: 'decline', callId: call.callId });
  resetCallUi();
  showError('Call declined.');
});

$('calling-cancel').addEventListener('click', () => {
  const call = S.call;
  if (call.state !== 'outgoing') return;
  stopTone();
  send({ type: 'cancel', callId: call.callId });
  resetCallUi();
});

document.querySelectorAll('[data-ring-toggle]').forEach((b) => {
  b.addEventListener('click', () => setRingMuted(!Tone.muted));
});
setRingMuted(Tone.muted);

/* Browsers only let audio start after a gesture. Until then the incoming call
   is visual and vibrates; the first tap starts the tone. */
function resumeTones() {
  const ctx = toneCtx();
  if (!ctx) return;
  if (S.call.state === 'incoming' && !Tone.timer) startTone('ring');
  if (S.call.state === 'outgoing' && !Tone.timer) startTone('ringback');
}
document.addEventListener('pointerdown', resumeTones, { passive: true });
document.addEventListener('keydown', resumeTones);

/* Remember the name, and tell the server who we are so presence works before
   anyone joins a room. */
const storedName = () => localStorage.getItem('atlas-name') || '';
if ($('name-input') && !$('name-input').value) $('name-input').value = storedName();
$('name-input').addEventListener('change', () => {
  const name = $('name-input').value.trim();
  localStorage.setItem('atlas-name', name);
  if (S.ws && S.ws.readyState === WebSocket.OPEN) send({ type: 'hello', name });
});
connectSocket(false).catch(() => { /* presence is best effort; joining retries */ });

/* prefill the code from ?room= links */
const params = new URLSearchParams(location.search);
if (params.get('room')) $('room-input').value = fmtRoom(params.get('room'));
