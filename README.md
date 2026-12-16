# Real-Time 1-to-1 Audio Calling MVP (NestJS + Socket.IO + WebRTC)

A minimal, modular one-to-one browser audio calling MVP built with a **NestJS + Socket.IO** signaling server and a **Vanilla JavaScript + WebRTC** browser client.

- **Media path**: Audio flows **peer-to-peer** directly between browsers via `RTCPeerConnection`. The NestJS backend never receives or processes raw audio.
- **Signaling path**: Call lifecycle, availability checks, SDP offer/answer exchange, and ICE candidate trickling flow over Socket.IO WebSockets.

---

## Architecture

```text
+-----------------------+                        +-----------------------+
|   Browser A (sachin)  |                        |   Browser B (rahul)   |
|  Vanilla JS + WebRTC  |                        |  Vanilla JS + WebRTC  |
+-----------+-----------+                        +-----------+-----------+
            |                                                |
            |  1. Socket.IO Signaling (register, call,       |
            |     accept, reject, hangup, SDP, ICE)          |
            +-------------------+        +-------------------+
                                |        |
                                v        v
                    +-----------+--------+-----------+
                    |   NestJS Signaling Backend     |
                    |  - WebsocketGateway            |
                    |  - CallsService (in-memory)    |
                    |  - UsersService (in-memory)    |
                    +--------------------------------+

            |                                                |
            |  2. Direct Peer-to-Peer Audio (SRTP/UDP)       |
            +<==============================================>+
                        (STUN assisted NAT traversal)
```

---

## Project Structure

```text
.
├── README.md
├── backend/
│   ├── .env
│   ├── .env.example
│   ├── nest-cli.json
│   ├── package.json
│   ├── tsconfig.build.json
│   ├── tsconfig.json
│   └── src/
│       ├── app.module.ts
│       ├── main.ts
│       ├── calls/
│       │   ├── calls.module.ts
│       │   ├── calls.service.ts
│       │   └── calls.types.ts
│       ├── users/
│       │   ├── users.module.ts
│       │   └── users.service.ts
│       └── websocket/
│           ├── websocket.gateway.ts
│           ├── websocket.gateway.spec.ts
│           └── websocket.module.ts
└── frontend/
    ├── index.html
    ├── package.json
    ├── server.js
    ├── styles.css
    └── js/
        ├── app.js
        ├── config.js
        ├── signaling.js
        └── webrtc.js
```

---

## Prerequisites

- **Node.js** >= 18 (tested on Node v24)
- **npm** >= 9
- Two browser windows/tabs (or two devices on the same network) with microphone access

---

## Installation & Execution

### 1. Start the NestJS Signaling Backend

```bash
cd backend
npm install
cp .env.example .env   # Already pre-populated with defaults
npm run start:dev
```

The signaling server starts on `http://localhost:3000` by default.

Environment variables (`backend/.env`):
```env
PORT=3000
CORS_ORIGIN=http://localhost:5173,http://127.0.0.1:5173,http://localhost:8080,http://127.0.0.1:8080
```

### 2. Start the Vanilla JS Frontend

In a second terminal:

```bash
cd frontend
npm start
```

The static server runs at `http://localhost:5173`.

> **Note**: Always open the frontend over `http://localhost:5173` (not `file://`), because browsers require a secure context (`localhost` or `https://`) for `navigator.mediaDevices.getUserMedia()`.

---

## Complete Signaling & WebRTC Flow

1. **Registration (`user:register` -> `user:registered`)**
   - Browser A connects to Socket.IO and emits `user:register` with `{ userId: "sachin" }`.
   - `UsersService` binds `"sachin"` to the socket ID and joins room `user:sachin`.
   - Browser B connects and registers as `"rahul"`.

2. **Call Initiation (`call:initiate` -> `call:outgoing` / `call:incoming`)**
   - `sachin` emits `call:initiate` with `{ targetUserId: "rahul" }`.
   - `CallsService` verifies `sachin` is registered/available and `rahul` is online/available.
   - A UUID `callId` is generated in `ringing` state and both users are reserved (`activeCallId`).
   - Backend emits `call:outgoing` to `sachin` and `call:incoming` to `rahul`.
   - If `rahul` is offline, backend emits `user:offline` to `sachin`. If busy, backend emits `call:error`.

3. **Call Acceptance (`call:accept` -> `call:accepted`)**
   - `rahul` acquires microphone access (`startLocalAudio`), initializes `RTCPeerConnection`, and emits `call:accept` with `{ callId }`.
   - Backend validates `rahul` is the callee and transitions the call to `accepted`, notifying `sachin` via `call:accepted`.

4. **WebRTC Negotiation (`call:offer`, `call:answer`, `call:ice-candidate`)**
   - On `call:accepted`, `sachin` calls `startLocalAudio()` -> `initializePeerConnection()` -> `createOffer()` and sends `call:offer`.
   - `rahul` receives `call:offer`, calls `handleOffer(offer)` (which sets remote description and flushes any queued ICE candidates), calls `createAnswer()`, and sends `call:answer`.
   - `sachin` receives `call:answer` and calls `handleAnswer(answer)` (setting remote description and flushing queued ICE candidates).
   - Both sides trickle ICE candidates via `call:ice-candidate`. Candidates arriving before `setRemoteDescription` completes are queued in `pendingIceCandidates` and flushed automatically once ready.

5. **Active Audio & Controls**
   - Once ICE connects, both clients transition to `connected` and play remote audio through `<audio id="remote-audio">`.
   - Mute/unmute toggles `track.enabled` on local `MediaStreamTrack`s without tearing down the peer connection.

6. **Hangup / Rejection / Disconnect (`call:reject`, `call:hangup`, `disconnect`)**
   - Rejecting a `ringing` call emits `call:rejected` to the caller and releases both users.
   - Hanging up (`call:hangup`) before or during a call emits `call:ended` to the peer, closes `RTCPeerConnection`, stops microphone tracks, clears `<audio>` elements, and resets UI state (`ended` -> `idle`).
   - Disconnecting a browser tab mid-call triggers `handleDisconnect`, which terminates the call and notifies the peer with `user:offline` and `call:ended` (`reason: "disconnected"`).

---

## Example Event Payloads

### Client -> Server

```json
// user:register
{ "userId": "sachin" }

// call:initiate
{ "targetUserId": "rahul" }

// call:accept
{ "callId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d" }

// call:reject
{ "callId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d" }

// call:hangup
{ "callId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d" }

// call:offer
{
  "callId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "offer": { "type": "offer", "sdp": "v=0\r\no=- ..." }
}

// call:answer
{
  "callId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "answer": { "type": "answer", "sdp": "v=0\r\no=- ..." }
}

// call:ice-candidate
{
  "callId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "candidate": {
    "candidate": "candidate:842163049 1 udp 1677729535 ...",
    "sdpMid": "0",
    "sdpMLineIndex": 0
  }
}
```

### Server -> Client

```json
// user:registered
{
  "callId": null,
  "callerId": null,
  "calleeId": null,
  "userId": "sachin",
  "socketId": "abc123xyz",
  "timestamp": "2026-12-16T06:21:00.000Z"
}

// call:outgoing / call:incoming / call:accepted
{
  "callId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "callerId": "sachin",
  "calleeId": "rahul",
  "status": "ringing",
  "timestamp": "2026-12-16T06:21:05.000Z"
}

// call:rejected
{
  "callId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "callerId": "sachin",
  "calleeId": "rahul",
  "status": "ended",
  "rejectedBy": "rahul",
  "reason": "rejected",
  "timestamp": "2026-12-16T06:21:08.000Z"
}

// call:ended
{
  "callId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "callerId": "sachin",
  "calleeId": "rahul",
  "status": "ended",
  "endedBy": "rahul",
  "reason": "hangup",
  "timestamp": "2026-12-16T06:22:00.000Z"
}

// call:offer
{
  "callId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "callerId": "sachin",
  "calleeId": "rahul",
  "fromUserId": "sachin",
  "offer": { "type": "offer", "sdp": "v=0\r\no=- ..." },
  "timestamp": "2026-12-16T06:21:10.000Z"
}

// user:offline
{
  "callId": null,
  "callerId": "sachin",
  "calleeId": "rahul",
  "userId": "rahul",
  "targetUserId": "rahul",
  "message": "User \"rahul\" is offline or not registered.",
  "timestamp": "2026-12-16T06:21:05.000Z"
}

// call:error
{
  "callId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "callerId": "sachin",
  "calleeId": "rahul",
  "userId": "sachin",
  "code": "USER_BUSY",
  "message": "User \"rahul\" is currently busy in another call.",
  "timestamp": "2026-12-16T06:21:05.000Z"
}
```

---

## Testing Guide (Two Browser Windows)

1. Open `http://localhost:5173` in **Browser A**, enter `sachin`, and click **Connect**.
2. Open `http://localhost:5173` in **Browser B** (or an incognito window), enter `rahul`, and click **Connect**.
3. In Browser A (`sachin`), enter `rahul` and click **Call**.
4. Verify Browser B (`rahul`) shows the incoming call banner and `ringing` status.
5. Click **Accept** in Browser B and allow microphone permissions in both windows.
6. Verify both browsers show `connected` and two-way audio works.
7. Click **Mute Mic** / **Unmute Mic** in Browser A and verify audio mutes/resumes.
8. Click **Hangup** in Browser B and verify both interfaces reset to `idle`.
9. Repeat and test **Reject**, calling an **offline user**, and **closing one browser tab mid-call**.

### Running Automated Backend Signaling Tests

```bash
cd backend
npm test
```

---

## Production Readiness: Why a TURN Server is Needed

For local testing and open NATs, **STUN** (`stun:stun.l.google.com:19302`) is sufficient for peers to discover their public IP/port mapping and establish direct UDP connectivity.

In production networks, roughly 10–20% of connections fail with STUN alone due to:
- **Symmetric NATs** (common on mobile carrier networks and corporate VPNs) that assign a different external port per destination.
- **Restrictive enterprise firewalls** that block direct UDP or non-443 traffic between arbitrary peers.

In those cases, a **TURN (Traversal Using Relays around NAT)** server (such as **coturn** or a managed TURN service) acts as a fallback media relay over UDP/TCP/TLS (port 443). To enable TURN in production, add `turn:` / `turns:` entries with short-lived credentials to `ICE_SERVERS` in `frontend/js/config.js` alongside your STUN servers.
