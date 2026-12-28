# ATLAS call layer (drop-in module)

One file, one entry point, no framework and no build step. It brings voice calls into a
host app: presence, a call button, an incoming call card, the in-call screen, the quality
panel, the ringtone and a call record.

```html
<script src="/atlas-calls.js"></script>
<script>
  const calls = AtlasCalls.create({
    endpoint: 'wss://call-server.example/signal',
    iceServers: async () => (await fetch('/ice.json')).json(),
    me: { id: profile.id, name: profile.display_name },
    theme: 'dark',                       // or 'light'
  });
  calls.call({ id: peerUserId, name: 'Yasmine' });
</script>
```

## Entry point

`AtlasCalls.create(options) -> session`

| option | type | meaning |
| --- | --- | --- |
| `endpoint` | string, required | Signalling WebSocket URL (`wss://.../signal`). |
| `me` | `{ id, name }`, required | The signed-in person. `id` is the host app's user id. |
| `iceServers` | array or `() => Promise<array>` | STUN/TURN list. Pass `/ice.json` from the call server. |
| `theme` | `'dark'` or `'light'` | Which default palette to use. Host tokens override it anyway. |
| `onRecord` | `(record) => void` | Called once when a call ends. Write it into the conversation. |
| `onState`, `onIncoming`, `onRinging`, `onAccepted`, `onEnded`, `onStats`, `onPresence`, `onError` | function | Optional shortcuts, same as `.on()`. |
| `ringTimeoutMs`, `statsIntervalMs`, `lossWindowMs`, `normalBitrate`, `largeBitrate` | number | Tuning, defaults match the ATLAS app. |

## Session

| member | meaning |
| --- | --- |
| `call({ id, name })` | Call a person by their host user id. Rejects if a call is already running. |
| `accept(callId?)`, `decline(callId?)`, `cancel(callId?)`, `hangup()` | Answer, refuse, cancel before answer, leave. |
| `setMuted(bool)`, `setRingMuted(bool)` | Microphone mute, and ringtone/ringback mute. |
| `on(event, fn)` | Returns an unsubscribe function. |
| `state` | `idle`, `outgoing`, `incoming` or `in-call`. |
| `connId` | This connection's signalling id, for presence. |
| `connect()` | Opens the socket early (optional; `call()` does it). |
| `destroy()` | Stops the call, closes the socket, removes the UI. |

Events: `presence` (list of `{ id, name, busy }`), `incoming` (`{ callId, from }`),
`ringing` (`{ callId, to }`), `accepted` (`{ room, callId }`), `ended`
(`{ reason, outcome, durationMs, direction }`), `stats` (per-peer measurements),
`error` (`{ code, message }`).

`AtlasCalls.callRow(record)` returns a ready-made row element for a conversation list,
using the same theme tokens.

## Strings

Every label the module draws comes from a `strings` option, merged over the English
defaults, so a host can hand it a complete set in its own language:

```js
AtlasCalls.create({ ..., strings: { accept: 'Accepter', decline: 'Refuser', mute: 'Couper' } });
AtlasCalls.callRow(record, { rowMissed: 'Appel manque' });
```

Most values are plain strings. A few need a number or a duration inside them and are
functions: `people(n)`, `csvExported(n)`, `rowCall(dir)`, `rowAnswered(dir, duration)`.
The full key list is in the source, at the top of `atlas-calls.js`, in `STRINGS`.

## Theming

Every colour lives in one block at the top of the injected stylesheet, under
`.atlas-calls`, as CSS custom properties:

```
--atlas-bg, --atlas-surface, --atlas-surface-strong, --atlas-border, --atlas-text,
--atlas-muted, --atlas-accent, --atlas-accent-soft, --atlas-good, --atlas-warn,
--atlas-bad, --atlas-on-accent, --atlas-radius, --atlas-shadow, --atlas-font
```

Nothing else in the module sets a colour, so the host overrides them once:

```css
.atlas-calls {
  --atlas-bg: var(--hush-bg);
  --atlas-text: var(--hush-text);
  --atlas-accent: var(--hush-accent);
  --atlas-font: var(--hush-font);
}
```

`theme: 'light'` swaps the defaults; a host that defines the tokens does not need it.
All markup is namespaced `.atlas-*`, so nothing collides with the host's CSS.

## Integration steps

1. Copy `atlas-calls.js` into the app's public assets and load it once.
2. Give the app the peer's `user_id` (the contract flags this as the one missing piece:
   the conversation object has the name, `conversation_members` has the id).
3. In the conversation header, add a button that calls `session.call({ id, name })`.
4. Mount nothing else: the module appends its own incoming card, call screen and stats
   panel to `document.body`, above the app's own layers.
5. In `onRecord`, insert a message of kind `call` (shape in `docs/integration-contract.md`)
   and render it with `AtlasCalls.callRow(record)`.
6. Keep one session for the whole app: create it after sign-in, destroy it on sign-out.

## Signalling: the plan

**Media signalling: the ATLAS WebSocket server (option A).** It already carries presence,
directed invites, a server-enforced 30-second ring timeout and ICE restart signalling,
with no SDP size limit. Deployment: the same `server.js` on a small Node host (Render's
free instance is enough), one WebSocket route plus `/ice.json`. The Hush side holds the
deployment and the signing key; the module only needs the `wss://` URL and a token that
identifies the user, which is `me.id` today and should become a signed value once the
server verifies it.

**Call records and inbox updates: Hush's realtime channel (option B).** The conversation
already has a channel per conversation; the record is a message, so it belongs there and
the existing push fan-out picks it up.

The trade-off in one line each: A gives control of timing and presence at the cost of a
second small deployment; B gives zero new infrastructure but cannot enforce a ring
timeout on a sleeping client.

## What this module does not do

- No accounts, no contacts, no message store: the host owns all three.
- No attachments (they belong to the host's storage).
- No push. Waking a backgrounded app is the host's job, and web push cannot carry a
  custom sound.
- No room codes, no QR: those stay in the standalone ATLAS app for people outside it.

## Demo

`demo.html` is a minimal host: it lists whoever is online and calls them. Serve the
folder (`node serve-demo.js`, port 8096) and open it in two tabs or two browsers.
