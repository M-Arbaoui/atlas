# ATLAS — voice rooms in the browser

Room-code voice calls for 2 to 8 people, built on WebRTC. One codebase, no framework,
no build step: `public/` is plain HTML/CSS/JS, `server.js` is a small Node service that
serves those files and relays the signalling messages.

## What it does

- Join with a name and a room code (8 people max per room).
- Mesh call: every participant sends one audio stream to each of the others.
- Mute / unmute, leave, live call timer, per-person speaking indicator.
- Live quality panel measured from `RTCPeerConnection.getStats()`: bitrate, round-trip
  time, jitter, packet loss and the negotiated codec, plus a per-person breakdown.

## Run it

```bash
npm install
npm start                 # http://localhost:8080
```

`getUserMedia` needs a secure context, so on a LAN use HTTPS or open it on `localhost`.

## How it fits together

```
browser A ──┐                        ┌── browser B
            ├── WebSocket /signal ───┤
            │   (SDP + ICE only)     │
            └── DTLS-SRTP audio ─────┘   peer to peer, not through the server
```

### Media path

```mermaid
flowchart LR
  A["Browser A<br/>microphone"] -- "DTLS-SRTP audio<br/>direct when a path exists" --> B["Browser B"]
  A -- "same audio, relayed<br/>only if no direct path" --> T["TURN relay"]
  T --> B
  A <-. "signalling only: SDP + ICE<br/>WebSocket" .-> S["server.js"]
  B <-. "signalling only" .-> S
  S --- R["rooms: code -> people<br/>no audio, no storage"]
```

### Signalling, one call

```mermaid
sequenceDiagram
  participant A as Browser A
  participant S as server.js
  participant B as Browser B
  A->>S: join(room, name)
  S-->>A: joined(selfId, people)
  B->>S: join(room, name)
  S-->>B: joined(selfId, people)
  S-->>A: peer-joined(B)
  A->>S: signal offer (SDP)
  S->>B: signal offer (SDP)
  B->>S: signal answer (SDP)
  S->>A: signal answer (SDP)
  A->>S: signal ICE candidate
  S->>B: signal ICE candidate
  B->>A: DTLS-SRTP audio, peer to peer
  Note over A,B: if both offer at once, perfect negotiation<br/>keeps one and rolls the other back
  Note over A,B: if the socket drops, both keep the call,<br/>retry with backoff and rejoin the same room
```

- `server.js` keeps a map of rooms. A newcomer receives the list of people already in
  the room and offers to each of them, so there is never an offer/offer glare.
- `public/app.js` holds one `RTCPeerConnection` per remote participant. Media is
  captured once and the same track is added to every connection.
- STUN: Google's public servers. TURN is optional and set on the host, not in the
  code: `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` are served to the browser by
  `/ice.json`, so a relay can be added or swapped without a code change. With
  `TURN_SECRET` set, `/ice.json` mints expiring credentials instead (the coturn
  REST convention: username `"<expiry>:atlas"`, credential
  `base64(HMAC-SHA1(secret, username))`).
- Listening without a microphone is allowed: if capture is denied or absent, the
  room still joins, the tile says "listening", and the microphone button offers to
  switch it on later, which renegotiates the connection.
- Resilience: a dropped network keeps the call on screen with a "reconnecting" strip.
  The signalling socket retries with backoff and rejoins the same room by itself, and
  the audio connections rebuild once it is back. Leave is final: it closes the socket
  and cancels every pending retry.
- Audio only: Opus at ~24 kbps per stream, with echo cancellation and noise
  suppression enabled on capture.

## Limits

- Mesh means each phone sends one stream per other participant: 4 people = 3 upstream
  streams each, 8 people = 7. Fine for voice, wrong for video or for more than a few
  people (that needs
  an SFU such as Jitsi or mediasoup).
- TURN: a relay is needed on symmetric NAT / 4G CGNAT. The public relay this build
  points at is a volunteer service with shared credentials and no guarantee, so a call
  through it can be slow or fail if the relay is down. Self-host coturn for real use.
- A room code is not authentication. Anyone with the code can join while the room
  exists; there is no rate limiting yet.
- No recording, no persistence: nothing is stored, and the room disappears when the
  last person leaves.
- Room codes are six random characters from a 32-symbol alphabet, about one in a
  billion, but a code is still the only key: whoever has it can join while the room
  exists. The server limits joins per IP and caps a signalling frame at 64 KB.
- A room holds up to 8 people. Past 4 the page says so and the outgoing Opus ceiling
  drops to 16 kbps per stream, because each participant then carries 7 upstream
  streams.

## Deploying

Any host that runs Node and allows WebSocket upgrades works (Render, Railway, Fly,
a VPS). One service serves both the page and the signalling, so a single HTTPS URL is
enough. Set `PORT` if the platform requires it.

If you host the page somewhere static instead, set `window.ATLAS_SIGNAL_URL` before
`app.js` loads and point it at the signalling server's `wss://` URL.

## Next

- Wrap the same `public/` folder as an Android APK (Capacitor) and build it in CI.
- Export a measurement session to CSV, and show whether the chosen candidate pair is
  direct or relayed.
- Self-hosted coturn with time-limited credentials, replacing the public relay.
