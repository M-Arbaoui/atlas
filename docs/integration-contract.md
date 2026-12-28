# ATLAS call layer: integration contract

The agreement between the call engine (this repository) and the Hush app it will be
embedded in. It says what Hush provides, what the call layer provides in return, and
where the seam is. It is not the merge plan; it is the list of facts both sides need
before the merge starts.

Hush is Vite 6 + React 18 + TypeScript + Tailwind 4, one SPA in `src/`, and the APK is
the same web app in a Capacitor 6 WebView. So the call client here is reusable as it
is: no React Native rewrite.

## The seam

One entry point, one object back.

```ts
const session = AtlasCalls.create({
  endpoint: 'wss://call-server.example/signal',      // signalling WebSocket
  iceServers: async () => (await fetch('/ice.json')).json(),  // STUN/TURN
  me: { id: profile.id, name: profile.display_name }, // signed-in user
  mount: {
    headerButton: headerSlotRef.current,              // Chat.tsx header, between search and "..."
    incoming: appRootRef.current,                     // may appear anywhere in the app
    call: appRootRef.current,                         // full-screen in-call UI
  },
  onRecord: async (record) => { /* write the call row into the conversation */ },
  onState: (state) => { /* optional: Hush shows its own indicators */ },
});

session.call({ id: peerUserId, name: convo.name });  // needs the peer's user_id
session.accept(callId);
session.decline(callId);
session.cancel(callId);
session.hangup();
session.setMuted(true);
session.destroy();
```

Events: `incoming`, `ringing`, `accepted`, `ended`, `stats`. `ended` carries
`{ reason, durationMs, direction }`, where reason is `declined`, `cancelled`,
`no-answer`, `offline`, `hangup` or `failed`.

The module owns the microphone, the peer connections, the ringtone and the in-call
screen. Hush owns the conversation around it and never touches WebRTC directly.

## Signalling: two ways to carry it, and the trade-off

**A. Keep the ATLAS WebSocket server.** It already does presence, directed invites, a
server-enforced 30-second ring timeout and ICE restart signalling, with no limit on SDP
size. It costs one more small deployment (a single Node process), and it needs an auth
token so a socket is tied to a Hush user.

**B. Ride Hush's existing realtime channel** (`hush:<conversationId>`, already used by
`api.typing()`). No second server, and invites land in the conversation that owns them,
but SDP and ICE payloads (5 to 10 KB per exchange, many per call) then flow through
Realtime broadcast, the ring timeout has to be enforced by a client that may be asleep,
and presence becomes Supabase presence instead of a socket we control.

Recommendation: **A for media signalling, B for the call record and inbox updates.**
Control of timing and presence is what makes ringing, cancelling and no-answer behave;
the conversation channel is the right place for "a call happened".

## What Hush provides

1. **Identity.** `api.currentUser()` for the signed-in person, and the peer's
   `user_id`. That peer id is the one piece Hush does not expose today: `Convo` from
   `conversation_overview` carries name, username and last seen but not the id; the ids
   live in `public.conversation_members`. The call layer needs `{ id, name }`.
2. **A mount point per surface.** A ref in the `Chat.tsx` header for the call button
   (between the search button and "..."), and a host node where the incoming card and
   the in-call screen can appear from any screen.
3. **A place to write the record.** `onRecord` receives the row below and stores it as a
   message in the conversation.
4. **A signalling deployment.** Either point at the ATLAS server or run the same
   `server.js` beside Hush. It needs a token so the socket is bound to a Hush user.
5. **TURN.** Hush's own relay credentials (`TURN_URLS`, `TURN_SECRET`). The public relay
   this prototype uses is a volunteer service with one shared login.
6. **A migration and three render branches** for the new message kind (see below).

## What the call layer provides

- The state machine: `idle -> outgoing -> in-call -> idle` and
  `idle -> incoming -> in-call -> idle`, with decline, cancel, no answer after 30
  seconds, and a clean return from every path, with no room left behind.
- Presence: who is connected and whether they are busy.
- Directed calling between two connections, plus the room-code path (link and QR) for
  people outside the app.
- Ringtone and ringback from Web Audio, a mute toggle, and a fallback to vibration plus
  a visual ringing state when audio is blocked before a gesture.
- The audio session: Opus, DTLS-SRTP, mesh up to 8 people, TURN when no direct path
  exists, ICE restart and automatic rejoin on a network drop, listen-only without a
  microphone.
- The stats panel: bitrate in and out, round trip, jitter, ten-second loss window,
  direct or relayed and UDP or TCP, quality indicator, CSV export.
- One call record per ended call, through `onRecord`.

## The call-record row

What `onRecord` hands over, and what Hush stores as a message of kind `call`:

```json
{
  "conversation_id": "8f2c...",
  "sender_id": "b1a4...",
  "kind": "call",
  "created_at": "2026-12-28T18:04:12.000Z",
  "call": {
    "call_id": "c8pdef",
    "direction": "outgoing",
    "outcome": "answered",
    "duration_ms": 84000,
    "started_at": "2026-12-28T18:02:48.000Z",
    "peer_id": "b1a4...",
    "media": "audio",
    "relayed": false
  }
}
```

Rendering: a row like any other message, no bubble, with an icon, the direction, the
outcome and the duration ("Outgoing call, 1:24"), tappable to call back. Hush needs
three small additions: the `'call'` branch in `Body` (`Chat.tsx`, line 100), the same in
`previewOf` (`App.tsx`) and `preview()` (`supabaseBackend.ts`), and a migration for the
CHECK constraint on `public.messages.kind` (`supabase/000_all.sql`, line 55).

## Android inside Capacitor

- **Microphone.** The WebView asks the native layer for permission: grant
  `PERMISSION_RESOURCE.AUDIO_CAPTURE` in the `onPermissionRequest` handler, declare
  `RECORD_AUDIO` in the manifest, and request the runtime permission before the first
  call. Without all three, `getUserMedia` rejects and the app falls back to listen-only.
- **Ring while backgrounded.** A WebView's timers and sockets are throttled or frozen
  when the app is backgrounded, so a call cannot ring reliably from the page alone. A
  high-priority FCM data message can wake the app, but from Android 12 the app must post
  a notification, and a full-screen ringing UI needs a full-screen intent or a foreground
  service. That is native work, not page work.
- **Ring when the app is closed.** Not possible from the web layer. The honest statement
  is: in-app ringing while the app is open, a notification when it is backgrounded,
  nothing when it is killed, until a foreground service is added.

## Limits both sides should know

- **Web push cannot carry a custom sound.** The tone is the operating system's; only the
  in-app sound is ours, and only while the app is open.
- **Presence is a live socket, not an account.** A closed app is an offline person;
  waking them is push, not the call layer.
- **Attachments are not in this layer.** They belong to Hush's Supabase storage. The
  requirements to hand over: original bytes untouched, any type, inline preview for
  images, a stated size limit shown before upload, several files per message, progress,
  and a retry that does not duplicate the message.
- **No message store here.** Conversations, history and members stay in Hush.
