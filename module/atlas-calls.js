/*!
 * ATLAS call layer: a drop-in voice-call module.
 * One entry point, no framework, no build step, no colours of its own.
 *
 *   const calls = AtlasCalls.create({ endpoint, iceServers, me, mount, onRecord, onState });
 *   calls.call({ id, name });
 *
 * All styling is scoped under .atlas-calls and every colour comes from a CSS
 * custom property, so the host app decides the theme (see the theme block at the
 * top of the injected stylesheet).
 */
(function (global) {
  'use strict';

  const CSS = `
  .atlas-calls {
    /* ---- theme block: the only place with colour values ---- */
    --atlas-bg: #0b0913;
    --atlas-surface: rgba(255, 255, 255, .035);
    --atlas-surface-strong: #151122;
    --atlas-border: rgba(255, 255, 255, .10);
    --atlas-text: #f4f2ff;
    --atlas-muted: #8f8aa8;
    --atlas-accent: #8f7dff;
    --atlas-accent-soft: rgba(143, 125, 255, .16);
    --atlas-good: #5fd6a4;
    --atlas-warn: #f2b35c;
    --atlas-bad: #e2726e;
    --atlas-on-accent: #0b0913;
    --atlas-radius: 16px;
    --atlas-shadow: 0 30px 80px rgba(0, 0, 0, .55);
    --atlas-font: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    font-family: var(--atlas-font);
    color: var(--atlas-text);
  }
  .atlas-calls[data-theme="light"] {
    --atlas-bg: #ffffff;
    --atlas-surface: rgba(17, 17, 27, .04);
    --atlas-surface-strong: #ffffff;
    --atlas-border: rgba(17, 17, 27, .12);
    --atlas-text: #14121f;
    --atlas-muted: #5f5b72;
    --atlas-accent: #6b53f0;
    --atlas-accent-soft: rgba(107, 83, 240, .12);
    --atlas-on-accent: #ffffff;
    --atlas-shadow: 0 24px 60px rgba(20, 18, 31, .18);
  }

  .atlas-calls, .atlas-calls * { box-sizing: border-box; }

  .atlas-overlay {
    position: fixed; inset: 0; z-index: 2147483000;
    display: grid; place-items: center; padding: 20px;
    background: color-mix(in srgb, var(--atlas-bg) 78%, transparent);
    backdrop-filter: blur(8px);
  }
  .atlas-overlay[hidden] { display: none; }

  .atlas-card {
    width: min(400px, 100%); text-align: center; padding: 26px 22px;
    border-radius: calc(var(--atlas-radius) + 6px);
    border: 1px solid var(--atlas-border);
    background: var(--atlas-surface-strong);
    box-shadow: var(--atlas-shadow);
  }
  .atlas-kicker { margin: 0 0 8px; font-size: 11px; letter-spacing: .18em; text-transform: uppercase; color: var(--atlas-accent); }
  .atlas-card h2 { margin: 0; font-size: 24px; font-weight: 600; letter-spacing: -.02em; }
  .atlas-card p.atlas-note { margin: 8px 0 20px; font-size: 12px; color: var(--atlas-muted); }
  .atlas-actions { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
  .atlas-btn {
    font: inherit; font-size: 12.5px; font-weight: 600; padding: 11px 20px;
    border-radius: 999px; border: 1px solid var(--atlas-border);
    background: var(--atlas-surface); color: var(--atlas-text); cursor: pointer;
  }
  .atlas-btn.accept { background: var(--atlas-good); border-color: transparent; color: var(--atlas-on-accent); }
  .atlas-btn.danger { background: var(--atlas-accent-soft); border-color: var(--atlas-bad); color: var(--atlas-bad); }
  .atlas-btn[aria-pressed="true"] { opacity: .6; }

  .atlas-call-screen {
    position: fixed; inset: 0; z-index: 2147482999;
    display: flex; flex-direction: column;
    background: var(--atlas-bg); color: var(--atlas-text);
  }
  .atlas-call-screen[hidden] { display: none; }
  .atlas-topbar {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 14px 18px; border-bottom: 1px solid var(--atlas-border);
  }
  .atlas-pill {
    display: inline-flex; align-items: center; gap: 9px; padding: 7px 12px;
    border-radius: 999px; border: 1px solid var(--atlas-border);
    background: var(--atlas-surface); font-size: 12.5px; font-weight: 600; letter-spacing: .06em;
  }
  .atlas-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--atlas-good); }
  .atlas-dot[data-state="connecting"], .atlas-dot[data-state="reconnecting"] { background: var(--atlas-warn); }
  .atlas-meta { font-size: 12.5px; color: var(--atlas-muted); font-variant-numeric: tabular-nums; }

  .atlas-banner {
    margin: 10px 18px 0; padding: 9px 14px; border-radius: 12px;
    border: 1px solid var(--atlas-warn); background: var(--atlas-surface);
    color: var(--atlas-warn); font-size: 12.5px; text-align: center;
  }
  .atlas-banner[hidden] { display: none; }

  .atlas-tiles {
    flex: 1; display: grid; gap: 12px; padding: 16px; align-content: start;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  }
  .atlas-tile {
    position: relative; min-height: 160px; border-radius: var(--atlas-radius);
    border: 1px solid var(--atlas-border); background: var(--atlas-surface);
    display: grid; place-items: center; gap: 10px; padding: 18px;
  }
  .atlas-tile[data-state="connected"] { border-color: var(--atlas-accent); }
  .atlas-avatar {
    width: 84px; height: 84px; border-radius: 50%; display: grid; place-items: center;
    font-size: 30px; font-weight: 600; color: var(--atlas-on-accent);
    background: var(--atlas-accent);
  }
  .atlas-tile-name { font-size: 13px; color: var(--atlas-text); }
  .atlas-tile-state { font-size: 11px; color: var(--atlas-muted); }

  .atlas-controls { display: flex; gap: 10px; justify-content: center; padding: 14px 18px 22px; }
  .atlas-ctrl {
    display: inline-flex; align-items: center; gap: 8px; padding: 12px 20px;
    border-radius: 999px; border: 1px solid var(--atlas-border);
    background: var(--atlas-surface); color: var(--atlas-text); font: inherit; font-size: 12.5px; cursor: pointer;
  }
  .atlas-ctrl.leave { background: var(--atlas-bad); border-color: transparent; color: var(--atlas-on-accent); }
  .atlas-ctrl[aria-pressed="true"] { background: var(--atlas-accent-soft); border-color: var(--atlas-accent); }

  .atlas-stats {
    position: fixed; right: 0; top: 0; bottom: 0; width: min(340px, 100%);
    z-index: 2147483001; overflow-y: auto; padding: 18px;
    background: var(--atlas-surface-strong); border-left: 1px solid var(--atlas-border);
    box-shadow: var(--atlas-shadow);
  }
  .atlas-stats[hidden] { display: none; }
  .atlas-stats h3 { margin: 0 0 2px; font-size: 15px; }
  .atlas-stats .atlas-sub { margin: 0 0 14px; font-size: 11.5px; color: var(--atlas-muted); }
  .atlas-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .atlas-stat {
    padding: 10px 12px; border-radius: 12px; border: 1px solid var(--atlas-border);
    background: var(--atlas-surface);
  }
  .atlas-stat span { display: block; font-size: 10.5px; text-transform: uppercase; letter-spacing: .1em; color: var(--atlas-muted); }
  .atlas-stat b { display: block; font-size: 19px; font-variant-numeric: tabular-nums; }
  .atlas-stat i { display: block; font-size: 10.5px; color: var(--atlas-muted); font-style: normal; }
  .atlas-quality {
    display: inline-flex; align-items: center; gap: 7px; padding: 5px 10px;
    border-radius: 999px; border: 1px solid var(--atlas-border); font-size: 11px; color: var(--atlas-muted);
  }
  .atlas-quality .atlas-qdot { width: 7px; height: 7px; border-radius: 50%; background: var(--atlas-muted); }
  .atlas-quality[data-q="good"] .atlas-qdot { background: var(--atlas-good); }
  .atlas-quality[data-q="medium"] .atlas-qdot { background: var(--atlas-warn); }
  .atlas-quality[data-q="poor"] .atlas-qdot { background: var(--atlas-bad); }
  .atlas-stats .atlas-btn { margin-top: 14px; }
  .atlas-csv-note { font-size: 10.5px; color: var(--atlas-muted); margin-left: 8px; }

  /* The call record row, for the host's conversation list. */
  .atlas-call-row {
    display: flex; align-items: center; gap: 10px; padding: 9px 12px;
    border-radius: 12px; border: 1px solid var(--atlas-border);
    background: var(--atlas-surface); color: var(--atlas-text);
    font-size: 12.5px; cursor: pointer; width: 100%; text-align: left; font-family: var(--atlas-font);
  }
  .atlas-call-row .atlas-row-icon { color: var(--atlas-accent); font-size: 14px; }
  .atlas-call-row .atlas-row-time { margin-left: auto; color: var(--atlas-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
  .atlas-call-row[data-outcome="missed"], .atlas-call-row[data-outcome="declined"] { color: var(--atlas-bad); }
  `;

  /* Every user-visible string. A host merges its own set over these:
     AtlasCalls.create({ strings: { accept: 'Accepter', ... } }).
     A value may be a string, or a function for the few strings that need
     values inside them (counts, durations). */
  const STRINGS = {
    incomingKicker: 'Incoming call',
    incomingNote: 'Answer to join the call.',
    accept: 'Accept',
    decline: 'Decline',
    callingKicker: 'Calling',
    ringingNote: 'Ringing.',
    cancel: 'Cancel',
    soundOn: 'Sound on',
    soundOff: 'Sound off',
    callLabel: 'Call',
    people: (n) => (n === 1 ? '1 person' : n + ' people'),
    stats: 'Stats',
    reconnecting: 'Connection lost. Reconnecting, the call is still here.',
    mute: 'Mute',
    unmute: 'Unmute',
    speak: 'Speak',
    leave: 'Leave',
    qualityTitle: 'Call quality',
    qualitySub: 'Measured on this device, live',
    qualityMeasuring: 'Measuring',
    qualityGood: 'Good',
    qualityMedium: 'Medium',
    qualityPoor: 'Poor',
    bitrate: 'Bitrate',
    bitrateNote: 'kbps incoming',
    sending: 'Sending',
    sendingNote: 'kbps outgoing',
    roundTrip: 'Round trip',
    roundTripNote: 'milliseconds',
    jitter: 'Jitter',
    jitterNote: 'milliseconds',
    loss: 'Loss',
    lossNote: 'last 10 s',
    path: 'Path',
    pathNote: 'direct or relayed',
    pathDirect: 'Direct',
    pathRelayed: 'Relayed',
    codec: 'Codec',
    codecNote: '48 kHz mono',
    exportCsv: 'Export CSV',
    close: 'Close',
    csvEmpty: 'Nothing measured yet.',
    csvExported: (n) => n + ' rows exported',
    tileYou: 'you',
    tileListening: 'listening',
    tileMuted: 'muted',
    tileConnected: 'connected',
    tileConnecting: 'connecting',
    tileNoConnection: 'no connection',
    rowIncoming: 'Incoming',
    rowOutgoing: 'Outgoing',
    rowCall: (dir) => dir + ' call',
    rowAnswered: (dir, duration) => dir + ' call, ' + duration,
    rowMissed: 'Missed call',
    rowDeclined: 'Declined call',
    rowFailed: 'Call failed',
    errNoEndpoint: 'AtlasCalls: endpoint is required',
    errNoMe: 'AtlasCalls: me.id is required',
    errNoContact: 'AtlasCalls: contact.id is required',
    errCallInProgress: 'AtlasCalls: a call is already in progress',
    errNoAnswer: 'Signalling server did not answer',
    errJoinTimeout: 'Join timed out',
  };

  const DEFAULTS = {
    ringTimeoutMs: 30000,
    statsIntervalMs: 1000,
    lossWindowMs: 10000,
    normalBitrate: 32000,
    largeBitrate: 16000,
    comfortablePeople: 4,
  };

  function fmt(n, d) {
    if (!isFinite(n)) return '—';
    return (d === 0 ? Math.round(n) : Number(n).toFixed(d)).toString();
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const initials = (name) => String(name || '?').trim().split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase() || '?';

  function injectStyles() {
    if (document.getElementById('atlas-calls-styles')) return;
    const style = document.createElement('style');
    style.id = 'atlas-calls-styles';
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  function createAtlasCalls(options) {
    const opt = Object.assign({}, DEFAULTS, options || {});
    const T = Object.assign({}, STRINGS, opt.strings || {});
    const t = (key, ...args) => {
      const v = T[key];
      if (typeof v === 'function') return String(v(...args));
      return v == null ? key : String(v);
    };
    if (!opt.endpoint) throw new Error(t('errNoEndpoint'));
    if (!opt.me || !opt.me.id) throw new Error(t('errNoMe'));
    injectStyles();

    const listeners = new Map();
    const emit = (name, payload) => { (listeners.get(name) || []).forEach((fn) => { try { fn(payload); } catch (e) { console.warn(e); } }); if (opt['on' + name[0].toUpperCase() + name.slice(1)]) opt['on' + name[0].toUpperCase() + name.slice(1)](payload); };

    const root = document.createElement('div');
    root.className = 'atlas-calls';
    root.setAttribute('data-theme', opt.theme === 'light' ? 'light' : 'dark');
    root.innerHTML = `
      <div class="atlas-overlay" data-el="incoming" hidden>
        <div class="atlas-card">
          <p class="atlas-kicker" data-el="incoming-kicker"></p>
          <h2 data-el="incoming-name"></h2>
          <p class="atlas-note" data-el="incoming-note"></p>
          <div class="atlas-actions">
            <button class="atlas-btn accept" data-act="accept" type="button" data-el="accept"></button>
            <button class="atlas-btn danger" data-act="decline" type="button" data-el="decline"></button>
            <button class="atlas-btn" data-act="ring-mute" type="button" aria-pressed="false"></button>
          </div>
        </div>
      </div>
      <div class="atlas-overlay" data-el="calling" hidden>
        <div class="atlas-card">
          <p class="atlas-kicker" data-el="calling-kicker"></p>
          <h2 data-el="calling-name"></h2>
          <p class="atlas-note" data-el="ringing-note"></p>
          <div class="atlas-actions">
            <button class="atlas-btn danger" data-act="cancel" type="button" data-el="cancel"></button>
            <button class="atlas-btn" data-act="ring-mute" type="button" aria-pressed="false"></button>
          </div>
        </div>
      </div>
      <section class="atlas-call-screen" data-el="screen" hidden>
        <header class="atlas-topbar">
          <div class="atlas-pill"><span class="atlas-dot" data-el="dot"></span><span data-el="peer-label">Call</span></div>
          <div class="atlas-meta"><span data-el="timer">00:00</span> · <span data-el="people">1 person</span></div>
          <button class="atlas-btn" data-act="stats" type="button" data-el="stats-btn"></button>
        </header>
        <div class="atlas-banner" data-el="banner" hidden></div>
        <div class="atlas-tiles" data-el="tiles"></div>
        <div class="atlas-controls">
          <button class="atlas-ctrl" data-act="mic" type="button" aria-pressed="false"><span data-el="mic-label"></span></button>
          <button class="atlas-ctrl leave" data-act="hangup" type="button" data-el="leave"></button>
        </div>
      </section>
      <aside class="atlas-stats" data-el="stats" hidden>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
          <div>
            <h3 data-el="quality-title"></h3>
            <p class="atlas-sub" data-el="quality-sub"></p>
          </div>
          <span class="atlas-quality" data-el="quality" data-q="unknown"><span class="atlas-qdot"></span><span data-el="quality-label"></span></span>
        </div>
        <div class="atlas-grid">
          <div class="atlas-stat"><span data-el="l-bitrate"></span><b data-el="s-in">—</b><i data-el="n-bitrate"></i></div>
          <div class="atlas-stat"><span data-el="l-sending"></span><b data-el="s-out">—</b><i data-el="n-sending"></i></div>
          <div class="atlas-stat"><span data-el="l-rtt"></span><b data-el="s-rtt">—</b><i data-el="n-rtt"></i></div>
          <div class="atlas-stat"><span data-el="l-jitter"></span><b data-el="s-jitter">—</b><i data-el="n-jitter"></i></div>
          <div class="atlas-stat"><span data-el="l-loss"></span><b data-el="s-loss">—</b><i data-el="n-loss"></i></div>
          <div class="atlas-stat"><span data-el="l-path"></span><b data-el="s-path">—</b><i data-el="s-path-note"></i></div>
          <div class="atlas-stat"><span data-el="l-codec"></span><b data-el="s-codec">—</b><i data-el="n-codec"></i></div>
        </div>
        <button class="atlas-btn" data-act="csv" type="button" data-el="csv-btn"></button><span class="atlas-csv-note" data-el="csv-note"></span>
        <button class="atlas-btn" data-act="stats-close" type="button" data-el="close-btn" style="margin-left:8px"></button>
      </aside>`;
    document.body.appendChild(root);

    const el = (name) => root.querySelector('[data-el="' + name + '"]');
    const act = (name) => root.querySelector('[data-act="' + name + '"]');

    /* Every static label comes from the strings option, so a host can hand the
       module a complete set in its own language. */
    function applyStrings() {
      const map = {
        'incoming-kicker': 'incomingKicker', 'incoming-note': 'incomingNote',
        accept: 'accept', decline: 'decline', 'calling-kicker': 'callingKicker',
        'ringing-note': 'ringingNote', cancel: 'cancel', 'stats-btn': 'stats',
        leave: 'leave', 'quality-title': 'qualityTitle', 'quality-sub': 'qualitySub',
        'l-bitrate': 'bitrate', 'n-bitrate': 'bitrateNote', 'l-sending': 'sending', 'n-sending': 'sendingNote',
        'l-rtt': 'roundTrip', 'n-rtt': 'roundTripNote', 'l-jitter': 'jitter', 'n-jitter': 'jitterNote',
        'l-loss': 'loss', 'n-loss': 'lossNote', 'l-path': 'path', 'n-path': 'pathNote',
        'l-codec': 'codec', 'n-codec': 'codecNote', 'csv-btn': 'exportCsv', 'close-btn': 'close',
      };
      for (const [name, key] of Object.entries(map)) {
        const node = el(name);
        if (node) node.textContent = t(key);
      }
      el('banner').textContent = t('reconnecting');
      el('mic-label').textContent = t(S.listenOnly ? 'speak' : S.muted ? 'unmute' : 'mute');
      root.querySelectorAll('[data-act="ring-mute"]').forEach((b) => {
        b.textContent = Tone.muted ? t('soundOff') : t('soundOn');
      });
    }

    const S = {
      ws: null,
      connId: null,
      room: null,
      peers: new Map(),
      localStream: null,
      muted: false,
      listenOnly: false,
      leaving: false,
      session: 0,
      reconnectTimer: null,
      wsRetries: 0,
      reconnecting: false,
      call: { state: 'idle' },
      startedAt: 0,
      timerId: null,
      statsId: null,
      samples: [],
      hist: new Map(),
      lastBytes: new Map(),
      destroyed: false,
    };

    /* ---------------- tones ---------------- */
    const Tone = { ctx: null, timer: null, kind: null, muted: false };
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
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(at); osc.stop(at + dur + 0.02);
    }
    function vibrate() { if (navigator.vibrate) { try { navigator.vibrate([180, 120, 180]); } catch (e) {} } }
    function startTone(kind) {
      stopTone();
      if (Tone.muted) { if (kind === 'ring') vibrate(); return; }
      const ctx = toneCtx();
      if (!ctx) return;
      Tone.kind = kind;
      const cycle = () => {
        const t = ctx.currentTime;
        if (kind === 'ring') { beep(ctx, 784, t, 0.26, 0.05); beep(ctx, 588, t + 0.32, 0.26, 0.05); vibrate(); }
        else beep(ctx, 440, t, 0.8, 0.035);
      };
      cycle();
      Tone.timer = setInterval(cycle, kind === 'ring' ? 2400 : 3000);
    }
    function stopTone() { if (Tone.timer) clearInterval(Tone.timer); Tone.timer = null; Tone.kind = null; }
    function setRingMuted(on) {
      Tone.muted = !!on;
      root.querySelectorAll('[data-act="ring-mute"]').forEach((b) => {
        b.setAttribute('aria-pressed', Tone.muted ? 'true' : 'false');
        b.textContent = Tone.muted ? t('soundOff') : t('soundOn');
      });
      if (Tone.muted) stopTone();
    }
    const onVisibility = () => { if (document.visibilityState === 'hidden') stopTone(); };
    document.addEventListener('visibilitychange', onVisibility);

    /* ---------------- socket ---------------- */
    function send(msg) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(msg)); }

    let socketPromise = null;

    function ensureSocket() {
      // One socket per session. A second call to connect() while the first is
      // still opening must join that attempt, not open a rival socket.
      if (S.ws && S.ws.readyState === 1 && S.connId) return Promise.resolve();
      if (socketPromise) return socketPromise;
      socketPromise = new Promise((resolve, reject) => {
        const ws = new WebSocket(opt.endpoint);
        S.ws = ws;
        let done = false;
        // A free signalling host can take ~15 s to wake: wait, do not kill it.
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          socketPromise = null;
          reject(new Error(t('errNoAnswer')));
        }, 25000);
        ws.onopen = () => { send({ type: 'hello', name: opt.me.name, userId: opt.me.id }); };
        ws.onmessage = (ev) => {
          if (S.ws !== ws) return;
          let msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
          if (msg.type === 'welcome') {
            S.connId = msg.selfId;
            if (!done) { done = true; clearTimeout(timer); socketPromise = null; resolve(); }
          }
          onMessage(msg);
        };
        ws.onclose = () => {
          if (!done) { done = true; clearTimeout(timer); socketPromise = null; reject(new Error(t('errNoAnswer'))); }
          stopTone();
          if (S.ws !== ws) return;
          if (S.leaving) return;
          if (!S.room) return;
          scheduleReconnect();
        };
        ws.onerror = () => {};
      });
      return socketPromise;
    }

    function scheduleReconnect() {
      if (S.leaving || !S.room || S.reconnectTimer) return;
      S.reconnecting = true;
      el('banner').hidden = false;
      el('dot').dataset.state = 'reconnecting';
      S.wsRetries++;
      const delay = Math.min(8000, Math.round(600 * Math.pow(1.8, Math.min(S.wsRetries - 1, 6))));
      const gen = S.session;
      S.reconnectTimer = setTimeout(() => {
        S.reconnectTimer = null;
        if (gen !== S.session || S.leaving) return;
        ensureSocket().then(() => send({ type: 'join', room: S.room, name: opt.me.name })).catch(() => scheduleReconnect());
      }, delay);
    }

    function onMessage(msg) {
      switch (msg.type) {
        case 'welcome': S.connId = msg.selfId; break;   // also resolves ensureSocket
        case 'presence': emit('presence', msg.people || []); break;
        case 'incoming':
          if (S.call.state !== 'idle') { send({ type: 'decline', callId: msg.callId }); return; }
          S.call = { state: 'incoming', callId: msg.callId, room: msg.room, name: (msg.from && msg.from.name) || 'Someone', peerId: msg.from && msg.from.id };
          el('incoming-name').textContent = S.call.name;
          el('incoming').hidden = false;
          startTone('ring');
          emit('incoming', { callId: msg.callId, from: msg.from });
          break;
        case 'ringing':
          S.call = { state: 'outgoing', callId: msg.callId, room: msg.room, name: (msg.to && msg.to.name) || 'Someone', peerId: msg.to && msg.to.id };
          el('calling-name').textContent = S.call.name;
          el('calling').hidden = false;
          startTone('ringback');
          emit('ringing', { callId: msg.callId, to: msg.to });
          break;
        case 'accepted':
          stopTone();
          el('incoming').hidden = true; el('calling').hidden = true;
          S.call = { state: 'in-call', room: msg.room, name: S.call.name, peerId: S.call.peerId, callId: msg.callId, accepted: true };
          emit('accepted', { room: msg.room, callId: msg.callId });
          joinRoom(msg.room).catch((e) => { emit('ended', { reason: 'failed', error: String(e && e.message) }); resetCall(); });
          break;
        case 'call-ended':
          endCall(msg.reason || 'hangup');
          break;
        case 'call-failed':
          emit('error', { code: msg.reason || 'failed', message: msg.message });
          endCall(msg.reason || 'failed');
          break;
        case 'joined': onJoined(msg); break;
        case 'peer-joined':
          if (!S.peers.has(msg.id)) {
            const peer = createPeer(msg.id, msg.name);
            peer.allowOffer = true;
            sendOffer(peer);
            renderTiles();
          }
          break;
        case 'peer-state': {
          const peer = S.peers.get(msg.id);
          if (peer) { peer.muted = !!msg.muted; renderTiles(); }
          break;
        }
        case 'signal': onSignal(msg.from, msg.data); break;
        case 'peer-left': dropPeer(msg.id); break;
        case 'error':
          emit('error', msg);
          if (S.call.state !== 'idle') { stopTone(); emit('ended', { reason: 'failed', message: msg.message }); resetCall(); }
          break;
        default: break;
      }
    }

    /* ---------------- joining a room ---------------- */
    async function joinRoom(room) {
      if (!S.localStream) await acquireMic();   // once per call, before the peers exist
      await ensureSocket();
      return new Promise((resolve, reject) => {
        S.pendingJoin = { resolve, reject };
        send({ type: 'join', room, name: opt.me.name });
        setTimeout(() => { if (S.pendingJoin) { S.pendingJoin = null; reject(new Error(t('errJoinTimeout'))); } }, 10000);
      });
    }

    async function onJoined(msg) {
      S.room = msg.room;
      S.selfId = msg.selfId;
      S.wsRetries = 0;
      S.reconnecting = false;
      el('banner').hidden = true;
      el('dot').dataset.state = 'live';
      el('peer-label').textContent = t('callLabel');
      el('screen').hidden = false;
      el('tiles').innerHTML = '';
      addSelfTile();
      for (const p of msg.peers) {
        const peer = S.peers.get(p.id) || createPeer(p.id, p.name);
        peer.muted = !!p.muted;
      }
      if (S.muted) send({ type: 'state', muted: true });
      renderTiles();
      startTimers();
      if (S.pendingJoin) { S.pendingJoin.resolve(); S.pendingJoin = null; }
    }

    /* ---------------- peers ---------------- */
    function createPeer(id, name) {
      const existing = S.peers.get(id);
      if (existing) return existing;
      const pc = new RTCPeerConnection({ iceServers: opt.iceServers || [], bundlePolicy: 'max-bundle' });
      const peer = {
        id, name: name || 'Guest', pc, muted: false, state: 'connecting',
        polite: S.selfId ? S.selfId > id : true,
        makingOffer: false, ignoreOffer: false, allowOffer: false, pending: [], createdAt: Date.now(),
      };
      S.peers.set(id, peer);
      if (S.localStream) S.localStream.getTracks().forEach((t) => pc.addTrack(t, S.localStream));
      else pc.addTransceiver('audio', { direction: 'recvonly' });

      pc.onnegotiationneeded = async () => { if (peer.allowOffer) await sendOffer(peer); };
      pc.onicecandidate = (e) => { if (e.candidate) send({ type: 'signal', to: id, data: { candidate: e.candidate } }); };
      pc.ontrack = (e) => { attachRemoteAudio(peer, e.streams[0] || new MediaStream([e.track])); };
      const sync = () => { peer.state = pc.connectionState; renderTiles(); };
      pc.onconnectionstatechange = sync;
      pc.oniceconnectionstatechange = sync;
      return peer;
    }

    async function sendOffer(peer) {
      if (peer.makingOffer || peer.pc.signalingState !== 'stable') return;
      try {
        peer.makingOffer = true;
        await peer.pc.setLocalDescription();
        send({ type: 'signal', to: peer.id, data: { sdp: peer.pc.localDescription } });
      } catch (e) { console.warn('atlas offer', e); }
      finally { peer.makingOffer = false; }
    }

    async function onSignal(from, data) {
      let peer = S.peers.get(from);
      if (!peer) {
        if (!data || !data.sdp || data.sdp.type !== 'offer') return;
        peer = createPeer(from, data.name);
        renderTiles();
      }
      peer.chain = (peer.chain || Promise.resolve()).then(async () => {
        try {
          if (data.sdp) {
            const desc = data.sdp;
            const collision = desc.type === 'offer' && (peer.makingOffer || peer.pc.signalingState !== 'stable');
            peer.ignoreOffer = !peer.polite && collision;
            if (peer.ignoreOffer) return;
            if (collision) {
              await Promise.all([peer.pc.setLocalDescription({ type: 'rollback' }), peer.pc.setRemoteDescription(desc)]);
            } else await peer.pc.setRemoteDescription(desc);
            if (desc.type === 'offer') {
              await peer.pc.setLocalDescription();
              send({ type: 'signal', to: from, data: { sdp: peer.pc.localDescription } });
              peer.allowOffer = true;
            } else peer.allowOffer = true;
            await flushCandidates(peer);
          } else if (data.candidate) {
            if (!peer.pc.remoteDescription) peer.pending.push(data.candidate);
            else await peer.pc.addIceCandidate(data.candidate).catch(() => {});
          }
        } catch (e) { console.warn('atlas signal', e); }
      });
      return peer.chain;
    }

    async function flushCandidates(peer) {
      const queue = peer.pending.splice(0);
      for (const c of queue) { try { await peer.pc.addIceCandidate(c); } catch (e) {} }
    }

    function dropPeer(id) {
      const peer = S.peers.get(id);
      if (!peer) return;
      try { peer.pc.close(); } catch (e) {}
      if (peer.audioEl) { try { peer.audioEl.pause(); peer.audioEl.srcObject = null; peer.audioEl.remove(); } catch (e) {} }
      S.peers.delete(id);
      renderTiles();
      // The last other person left the room: the call is over on this side too,
      // otherwise this client sits in a call nobody is in and stays "busy".
      if (!S.peers.size && S.call.state === 'in-call') endCall('hangup');
    }

    function attachRemoteAudio(peer, stream) {
      const audio = document.createElement('audio');
      audio.srcObject = stream;
      audio.autoplay = true;
      audio.playsInline = true;
      audio.setAttribute('playsinline', '');
      audio.style.cssText = 'position:fixed;left:-10px;bottom:-10px;width:1px;height:1px;opacity:0;';
      document.body.appendChild(audio);
      peer.audioEl = audio;
      audio.play().catch(() => {
        const resume = () => { audio.play().catch(() => {}); document.removeEventListener('pointerdown', resume); };
        document.addEventListener('pointerdown', resume, { passive: true });
      });
    }

    /* ---------------- tiles and controls ---------------- */
    function addSelfTile() {
      const tile = document.createElement('div');
      tile.className = 'atlas-tile';
      tile.dataset.self = 'true';
      tile.dataset.state = 'connected';
      tile.innerHTML = '<div class="atlas-avatar">' + esc(initials(opt.me.name)) + '</div>' +
        '<div class="atlas-tile-name">' + esc(opt.me.name) + (S.listenOnly ? ' · ' + esc(t('tileListening')) : '') + '</div>' +
        '<div class="atlas-tile-state">' + esc(t('tileYou')) + '</div>';
      el('tiles').appendChild(tile);
    }

    function renderTiles() {
      const tiles = el('tiles');
      const count = S.peers.size + 1;
      el('people').textContent = t('people', count);
      for (const peer of S.peers.values()) {
        let tile = tiles.querySelector('[data-peer="' + peer.id + '"]');
        if (!tile) {
          tile = document.createElement('div');
          tile.className = 'atlas-tile';
          tile.dataset.peer = peer.id;
          tile.innerHTML = '<div class="atlas-avatar">' + esc(initials(peer.name)) + '</div>' +
            '<div class="atlas-tile-name">' + esc(peer.name) + '</div><div class="atlas-tile-state"></div>';
          tiles.appendChild(tile);
        }
        tile.dataset.state = peer.state;
        tile.querySelector('.atlas-tile-state').textContent =
          peer.state === 'connected' ? (peer.muted ? t('tileMuted') : t('tileConnected')) : peer.state === 'failed' ? t('tileNoConnection') : t('tileConnecting');
      }
      applyBitrateCap(count);
    }

    function applyBitrateCap(count) {
      const cap = count > opt.comfortablePeople ? opt.largeBitrate : opt.normalBitrate;
      for (const peer of S.peers.values()) {
        for (const sender of peer.pc.getSenders()) {
          if (!sender.track || sender.track.kind !== 'audio') continue;
          try {
            const p = sender.getParameters();
            if (!p.encodings || !p.encodings.length) p.encodings = [{}];
            if (p.encodings[0].maxBitrate === cap) continue;
            p.encodings[0].maxBitrate = cap;
            sender.setParameters(p).catch(() => {});
          } catch (e) {}
        }
      }
    }

    function startTimers() {
      S.startedAt = Date.now();
      clearInterval(S.timerId);
      S.timerId = setInterval(() => {
        const s = Math.floor((Date.now() - S.startedAt) / 1000);
        el('timer').textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
      }, 1000);
      clearInterval(S.statsId);
      S.statsId = setInterval(collectStats, opt.statsIntervalMs);
    }

    function stopTimers() { clearInterval(S.timerId); clearInterval(S.statsId); S.timerId = null; S.statsId = null; }

    /* ---------------- stats ---------------- */
    function qualityOf(loss, rtt, jitter) {
      if (loss > 5 || rtt > 400 || jitter > 60) return 'poor';
      if (loss > 1.5 || rtt > 200 || jitter > 30) return 'medium';
      return 'good';
    }

    async function collectStats() {
      if (!S.peers.size) return;
      const now = performance.now();
      let inK = 0, outK = 0, jitter = 0, rtt = 0, codec = '', path = '', proto = '', winLost = 0, winRecv = 0;
      for (const peer of S.peers.values()) {
        if (peer.pc.connectionState !== 'connected') continue;
        let report; try { report = await peer.pc.getStats(); } catch (e) { continue; }
        let inB = 0, outB = 0, lost = 0, recv = 0, jit = 0, rt = 0, mime = '', pair = null;
        report.forEach((r) => {
          if (r.type === 'inbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) {
            inB += r.bytesReceived || 0; lost += r.packetsLost || 0; recv += r.packetsReceived || 0;
            jit = Math.max(jit, (r.jitter || 0) * 1000);
            if (r.codecId) { const c = report.get(r.codecId); if (c && c.mimeType) mime = c.mimeType.split('/')[1]; }
          }
          if (r.type === 'outbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) outB += r.bytesSent || 0;
          if (r.type === 'transport' && r.selectedCandidatePairId) pair = report.get(r.selectedCandidatePairId) || pair;
          if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r;
          if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.currentRoundTripTime != null) rt = Math.max(rt, r.currentRoundTripTime * 1000);
          if (r.type === 'remote-inbound-rtp' && r.roundTripTime != null) rt = Math.max(rt, r.roundTripTime * 1000);
        });
        if (pair) {
          const local = report.get(pair.localCandidateId);
          const remote = report.get(pair.remoteCandidateId);
          const types = [local && local.candidateType, remote && remote.candidateType];
          path = types.includes('relay') ? 'relay' : 'direct';
          proto = (pair.protocol || (local && local.protocol) || '').toLowerCase();
          if (pair.currentRoundTripTime != null) rt = Math.max(rt, pair.currentRoundTripTime * 1000);
        }
        const hist = S.hist.get(peer.id) || [];
        hist.push({ ts: now, inB, outB, lost, recv });
        while (hist.length > 2 && now - hist[0].ts > opt.lossWindowMs) hist.shift();
        S.hist.set(peer.id, hist);
        const first = hist[0], prev = hist[hist.length - 2];
        const dt = prev ? (now - prev.ts) / 1000 : 0;
        const peerIn = prev && dt > 0 ? Math.max(0, ((inB - prev.inB) * 8) / 1000 / dt) : 0;
        const peerOut = prev && dt > 0 ? Math.max(0, ((outB - prev.outB) * 8) / 1000 / dt) : 0;
        const spanLost = Math.max(0, lost - first.lost), spanRecv = Math.max(0, recv - first.recv);
        const loss = spanLost + spanRecv > 0 ? (spanLost / (spanLost + spanRecv)) * 100 : 0;
        inK += peerIn; outK += peerOut; winLost += spanLost; winRecv += spanRecv;
        jitter = Math.max(jitter, jit); rtt = Math.max(rtt, rt);
        if (mime) codec = mime;
        S.samples.push({ t: Date.now(), peer: peer.name, inKbps: +peerIn.toFixed(1), outKbps: +peerOut.toFixed(1), rtt: +rt.toFixed(1), jitter: +jit.toFixed(1), loss: +loss.toFixed(2), path, proto, codec: mime || 'opus' });
        emit('stats', { peer: peer.id, inKbps: peerIn, outKbps: peerOut, rtt: rt, jitter: jit, loss, path, proto, codec: mime || 'opus' });
      }
      if (S.samples.length > 40000) S.samples.splice(0, S.samples.length - 40000);
      const loss = winLost + winRecv > 0 ? (winLost / (winLost + winRecv)) * 100 : 0;
      el('s-in').textContent = inK ? fmt(inK, inK < 10 ? 1 : 0) : '—';
      el('s-out').textContent = outK ? fmt(outK, outK < 10 ? 1 : 0) : '—';
      el('s-rtt').textContent = rtt ? fmt(rtt, 1) : '—';
      el('s-jitter').textContent = jitter ? fmt(jitter, 1) : '—';
      el('s-loss').textContent = (winLost + winRecv) ? fmt(loss, 1) : '—';
      el('s-path').textContent = path ? (path === 'relay' ? t('pathRelayed') : t('pathDirect')) : '—';
      el('s-path-note').textContent = proto || t('pathNote');
      el('s-codec').textContent = codec ? codec.charAt(0).toUpperCase() + codec.slice(1) : '—';
      const q = qualityOf(loss, rtt, jitter);
      el('quality').dataset.q = q;
      el('quality-label').textContent = q === 'good' ? t('qualityGood') : q === 'medium' ? t('qualityMedium') : t('qualityPoor');
    }

    function exportCsv() {
      if (!S.samples.length) { el('csv-note').textContent = t('csvEmpty'); return; }
      const head = ['time_iso', 'elapsed_s', 'peer', 'in_kbps', 'out_kbps', 'rtt_ms', 'jitter_ms', 'loss_pct_10s', 'path', 'transport', 'codec'];
      const t0 = S.samples[0].t;
      const lines = [head.join(',')];
      for (const r of S.samples) {
        lines.push([new Date(r.t).toISOString(), ((r.t - t0) / 1000).toFixed(0), '"' + String(r.peer).replace(/"/g, '""') + '"', r.inKbps, r.outKbps, r.rtt, r.jitter, r.loss, r.path || '', r.proto || '', r.codec || ''].join(','));
      }
      const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'atlas-call-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '') + '.csv';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      el('csv-note').textContent = t('csvExported', S.samples.length);
    }

    /* ---------------- call lifecycle ---------------- */
    async function acquireMic() {
      try {
        S.localStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
        S.listenOnly = false;
      } catch (err) {
        const soft = ['NotAllowedError', 'PermissionDeniedError', 'NotFoundError', 'NotReadableError', 'SecurityError'];
        if (!err || !soft.includes(err.name)) throw err;
        S.localStream = null;
        S.listenOnly = true;
      }
    }

    function resetCall() {
      stopTone(); stopTimers();
      S.call = { state: 'idle' };
      el('incoming').hidden = true;
      el('calling').hidden = true;
      el('screen').hidden = true;
      el('stats').hidden = true;
      for (const id of [...S.peers.keys()]) dropPeer(id);
      el('tiles').innerHTML = '';
      S.samples = []; S.hist.clear();
      if (S.room) { send({ type: 'leave' }); S.room = null; }
      if (S.localStream) { S.localStream.getTracks().forEach((t) => t.stop()); S.localStream = null; }
      S.muted = false;
      act('mic').setAttribute('aria-pressed', 'false');
      el('mic-label').textContent = t(S.listenOnly ? 'speak' : 'mute');
    }

    /* The outcome is decided from what this side actually observed, not from the
       fact that a hangup happened. A call that never reached anybody is not an
       answered call of zero seconds: it is failed or cancelled. The five values
       are the ones a conversation store keeps: answered, missed, declined,
       cancelled, failed. */
    function endCall(reason) {
      const call = S.call;
      const wasAccepted = !!call.accepted;
      const started = S.startedAt;
      const duration = wasAccepted && started ? Date.now() - started : 0;
      const direction = call.direction || (call.state === 'incoming' ? 'incoming' : 'outgoing');
      let outcome;
      if (reason === 'declined') outcome = 'declined';
      else if (reason === 'cancelled') outcome = 'cancelled';
      else if (reason === 'no-answer') outcome = 'missed';
      else if (reason === 'offline' || reason === 'busy' || reason === 'failed') outcome = 'failed';
      else outcome = wasAccepted ? 'answered' : 'cancelled';   // hangup or an unexplained end
      stopTone();
      const record = {
        call_id: call.callId || null,
        direction,
        outcome,
        duration_ms: duration,
        started_at: started && wasAccepted ? new Date(started).toISOString() : new Date().toISOString(),
        peer_id: call.peerId || null,
        peer_name: call.name || null,
        media: 'audio',
        relayed: false,
      };
      resetCall();
      emit('ended', { reason, outcome, durationMs: duration, direction });
      if (opt.onRecord) { try { opt.onRecord(record); } catch (e) { console.warn('atlas onRecord', e); } }
    }

    /* ---------------- public api ---------------- */
    const api = {
      root,
      get state() { return S.call.state; },
      get connId() { return S.connId; },
      connect() { return ensureSocket(); },

      async call(contact) {
        if (!contact || !contact.id) throw new Error(t('errNoContact'));
        if (S.call.state !== 'idle') throw new Error(t('errCallInProgress'));
        await ensureSocket();
        S.call = { state: 'outgoing', name: contact.name || 'Someone', peerId: contact.id };
        send({ type: 'call', to: contact.id });
      },

      accept(callId) { send({ type: 'accept', callId: callId || S.call.callId }); },
      decline(callId) { send({ type: 'decline', callId: callId || S.call.callId }); endCall('declined'); },
      cancel(callId) { send({ type: 'cancel', callId: callId || S.call.callId }); endCall('cancelled'); },
      hangup() { endCall('hangup'); },
      setMuted(on) {
        S.muted = !!on;
        if (S.localStream) S.localStream.getAudioTracks().forEach((t) => { t.enabled = !S.muted; });
        send({ type: 'state', muted: S.muted });
        act('mic').setAttribute('aria-pressed', S.muted ? 'true' : 'false');
        el('mic-label').textContent = t(S.listenOnly ? 'speak' : S.muted ? 'unmute' : 'mute');
        renderTiles();
      },
      setRingMuted,
      on(event, handler) {
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(handler);
        return () => { const arr = listeners.get(event) || []; const i = arr.indexOf(handler); if (i >= 0) arr.splice(i, 1); };
      },
      destroy() {
        S.destroyed = true;
        S.session++;
        stopTone(); stopTimers();
        document.removeEventListener('visibilitychange', onVisibility);
        try { if (S.ws) S.ws.close(); } catch (e) {}
        root.remove();
      },
    };

    /* ---------------- wiring ---------------- */
    act('accept').addEventListener('click', () => { stopTone(); api.accept(); });
    act('decline').addEventListener('click', () => api.decline());
    act('cancel').addEventListener('click', () => api.cancel());
    act('hangup').addEventListener('click', () => api.hangup());
    act('mic').addEventListener('click', async () => {
      if (S.listenOnly) {
        try {
          await acquireMic();
          for (const peer of S.peers.values()) S.localStream.getTracks().forEach((t) => peer.pc.addTrack(t, S.localStream));
          S.listenOnly = false;
          api.setMuted(false);
          el('mic-label').textContent = t('mute');
        } catch (e) { /* still blocked */ }
        return;
      }
      api.setMuted(!S.muted);
    });
    act('stats').addEventListener('click', () => { el('stats').hidden = false; });
    act('stats-close').addEventListener('click', () => { el('stats').hidden = true; });
    act('csv').addEventListener('click', exportCsv);
    root.querySelectorAll('[data-act="ring-mute"]').forEach((b) => b.addEventListener('click', () => setRingMuted(!Tone.muted)));
    setRingMuted(false);

    applyStrings();   // after state and tones exist, so every label starts correct
    ensureSocket().catch(() => {});
    return api;
  }

  /* The call-record row, so the host's conversation list can render a call. */
  function callRow(record, strings) {
    const TT = Object.assign({}, STRINGS, strings || {});
    const tt = (key, ...args) => { const v = TT[key]; return typeof v === 'function' ? String(v(...args)) : String(v == null ? key : v); };
    const dir = record.direction === 'incoming' ? tt('rowIncoming') : tt('rowOutgoing');
    const duration = Math.floor((record.duration_ms || 0) / 60000) + ':' + String(Math.floor(((record.duration_ms || 0) % 60000) / 1000)).padStart(2, '0');
    const outcome = record.outcome === 'answered'
      ? (record.duration_ms ? tt('rowAnswered', dir, duration) : tt('rowCall', dir))
      : record.outcome === 'missed' ? tt('rowMissed') : record.outcome === 'declined' ? tt('rowDeclined') : tt('rowFailed');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'atlas-calls';
    btn.innerHTML = '';
    const row = document.createElement('span');
    row.className = 'atlas-call-row';
    row.dataset.outcome = record.outcome || '';
    row.innerHTML = '<span class="atlas-row-icon">' + (record.direction === 'incoming' ? '↙' : '↗') + '</span>' +
      '<span>' + esc(outcome) + '</span>' +
      '<span class="atlas-row-time">' + new Date(record.started_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '</span>';
    btn.appendChild(row);
    btn.dataset.peerId = record.peer_id || '';
    return btn;
  }

  const AtlasCalls = { create: createAtlasCalls, callRow };
  global.AtlasCalls = AtlasCalls;
  if (typeof module !== 'undefined' && module.exports) module.exports = AtlasCalls;
})(typeof window !== 'undefined' ? window : globalThis);
