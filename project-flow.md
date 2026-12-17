# Project Flow & Backend Architecture Guide

A developer-focused visual and conceptual guide to the **Real-Time 1-to-1 WebRTC Audio Calling & Recording** project.

---

## 1. High-Level Architecture (3 Planes)

This project separates **Signaling**, **Media**, and **Recording Storage** so the backend stays lightweight and reusable as a service.

```mermaid
flowchart LR
    subgraph ClientA["Browser A (Caller)"]
        A_UI["app.js (Phone UI)"]
        A_RTC["webrtc.js (RTCPeerConnection)"]
        A_REC["recorder.js (AudioContext + MediaRecorder)"]
    end

    subgraph Proxy["frontend/server.js (HTTPS :5173)"]
        P_STATIC["Static Files (HTML/CSS/JS)"]
        P_WS["WSS Proxy (/socket.io/*)"]
        P_HTTP["HTTPS Proxy (/recordings/*)"]
    end

    subgraph Backend["NestJS Backend (:3000)"]
        GW["WebsocketGateway"]
        US["UsersService (In-Memory)"]
        CS["CallsService (State Machine)"]
        RC["RecordingsController"]
        RS["RecordingsService"]
        LOCAL["LocalRecordingStorage (./recordings)"]
        S3["S3RecordingStorage (@aws-sdk/client-s3)"]
    end

    subgraph ClientB["Browser B (Callee)"]
        B_UI["app.js (Phone UI)"]
        B_RTC["webrtc.js (RTCPeerConnection)"]
    end

    A_UI <-->|"HTTPS / WSS"| Proxy
    B_UI <-->|"HTTPS / WSS"| Proxy
    P_WS <-->|"Socket.IO Events"| GW
    P_HTTP <-->|"POST / GET Audio"| RC

    GW --> US
    GW --> CS
    RC --> RS
    RS -->|"RECORDINGS_USE_S3=false"| LOCAL
    RS -->|"RECORDINGS_USE_S3=true"| S3

    A_RTC <==>|"Direct P2P Audio (SRTP/UDP via STUN)"| B_RTC
    A_REC -->|"Upload .webm"| P_HTTP
```

### Key Architectural Concepts
- **Signaling Plane (NestJS + Socket.IO)**: Coordinates who is online, who is calling whom, call state transitions, SDP offers/answers, and ICE candidates.
- **Media Plane (Browser WebRTC)**: Audio packets flow **peer-to-peer** directly between browsers (`SRTP/UDP`). NestJS **never** receives or processes live audio frames.
- **Storage Plane (`RecordingsModule`)**: Receives mixed `.webm`/`.ogg` recordings over HTTP (`POST /recordings/:callId`) and stores them via a swappable storage driver (`LocalRecordingStorage` or `S3RecordingStorage`).
- **Same-Origin HTTPS Proxy (`frontend/server.js`)**: Serves static files over TLS (`dev-cert.pfx`) so `navigator.mediaDevices.getUserMedia()` works on LAN IPs (`https://192.168.1.5:5173`), and proxies `/socket.io/*` and `/recordings/*` to `http://127.0.0.1:3000` to avoid CORS and mixed-content issues.

---

## 2. NestJS Backend Module Structure

```mermaid
flowchart TD
    APP["AppModule (src/app.module.ts)"]
    CFG["ConfigModule (Global .env)"]
    UM["UsersModule"]
    CM["CallsModule"]
    WM["WebsocketModule"]
    RM["RecordingsModule"]

    APP --> CFG
    APP --> UM
    APP --> CM
    APP --> WM
    APP --> RM

    WM -->|"Injects"| UM
    WM -->|"Injects"| CM
    CM -->|"Injects"| UM
```

| Module / File | Responsibility |
| :--- | :--- |
| `src/main.ts` | Bootstraps NestJS, enables HTTP CORS, binds `0.0.0.0:3000` for LAN/server access. |
| `src/users/users.service.ts` | In-memory user registry (`usersById`, `userIdBySocketId`), duplicate login protection, availability tracking (`activeCallId`). |
| `src/calls/calls.service.ts` | Call session registry (`activeCalls`), UUID generation, state machine validation, participant authorization, disconnect cleanup. |
| `src/calls/calls.types.ts` | TypeScript DTOs and consistent Server → Client event contracts (`callId`, `callerId`, `calleeId`, `timestamp`). |
| `src/websocket/websocket.gateway.ts` | Socket.IO gateway: maps WebSocket events to `UsersService` / `CallsService`, manages rooms, handles errors and disconnects. |
| `src/recordings/*` | REST endpoints + Strategy-pattern storage drivers (`LocalRecordingStorage` and `S3RecordingStorage`). |

---

## 3. End-to-End Call & Signaling Workflow

```mermaid
sequenceDiagram
    autonumber
    participant A as Browser A (sachin)
    participant GW as NestJS WebsocketGateway
    participant B as Browser B (inder)

    Note over A,B: 1. Connection & Registration
    A->>GW: user:register { userId: "sachin" }
    GW-->>A: user:registered { userId: "sachin" }
    GW-->>A: users:list
    B->>GW: user:register { userId: "inder" }
    GW-->>B: user:registered { userId: "inder" }
    GW-->>A: users:list [sachin, inder]
    GW-->>B: users:list [sachin, inder]

    Note over A,B: 2. Call Initiation (Availability Lock)
    A->>GW: call:initiate { targetUserId: "inder" }
    GW-->>A: call:outgoing { callId, status: "ringing" }
    GW-->>B: call:incoming { callId, callerId: "sachin" }
    GW-->>A: users:list (both busy)
    GW-->>B: users:list (both busy)

    Note over A,B: 3. Call Acceptance
    B->>B: startLocalAudio() + initializePeerConnection()
    B->>GW: call:accept { callId }
    GW-->>A: call:accepted { callId, status: "accepted" }

    Note over A,B: 4. WebRTC SDP & ICE Negotiation
    A->>A: startLocalAudio() + initializePeerConnection() + createOffer()
    A->>GW: call:offer { callId, offer }
    GW-->>B: call:offer { callId, fromUserId: "sachin", offer }
    B->>B: handleOffer() + createAnswer()
    B->>GW: call:answer { callId, answer }
    GW-->>A: call:answer { callId, fromUserId: "inder", answer }
    A->>GW: call:ice-candidate { callId, candidate }
    GW-->>B: call:ice-candidate { callId, candidate }
    B->>GW: call:ice-candidate { callId, candidate }
    GW-->>A: call:ice-candidate { callId, candidate }

    Note over A,B: 5. Direct P2P Audio + Optional Recording
    A<==>B: Direct SRTP Audio Stream
    A->>GW: call:recording-status { callId, isRecording: true }
    GW-->>B: call:recording-status { callId, userId: "sachin", isRecording: true }

    Note over A,B: 6. Hangup & Cleanup
    B->>GW: call:hangup { callId }
    GW-->>A: call:ended { callId, reason: "hangup" }
    GW-->>A: users:list (both available)
    GW-->>B: users:list (both available)
```

---

## 4. Call State Machine & Backend Guards

Every call in `CallsService` follows a strict lifecycle. Invalid transitions or unauthorized callers are rejected with `CallDomainError` → `call:error`.

```mermaid
stateDiagram-v2
    [*] --> ringing: call:initiate (caller & callee available)
    ringing --> accepted: call:accept (calleeId only)
    ringing --> ended: call:reject (calleeId) / call:hangup (callerId cancels) / disconnect
    accepted --> connected: call:answer forwarded (calleeId)
    accepted --> ended: call:hangup / disconnect
    connected --> ended: call:hangup / disconnect
    ended --> [*]: cleanupCall() clears activeCalls & activeCallId
```

### Backend Security & Correctness Concepts Implemented

1. **Dual-Map User Indexing (`UsersService`)**
   - `usersById`: `Map<userId, ConnectedUser>` for O(1) availability lookup when calling.
   - `userIdBySocketId`: `Map<socketId, userId>` for O(1) cleanup inside `handleDisconnect(client)` (since disconnect events only provide `socket.id`).
   - Prevents two sockets from hijacking the same `userId` (`USER_ALREADY_CONNECTED`).

2. **Busy / Double-Call Locking (`CallsService.createCall`)**
   - As soon as a call is created in `ringing` state, **both** `callerId` and `calleeId` get `activeCallId = callId`.
   - Any third user trying to call either of them gets `USER_BUSY`, and neither user can initiate a second call (`CALLER_BUSY`).

3. **Participant & Role Authorization (`CallsService.requireCall`)**
   - Every call action (`accept`, `reject`, `hangup`, `offer`, `answer`, `ice-candidate`, `recording-status`) verifies `call.participants.includes(userId)`. A third user cannot inject SDP or hang up someone else's call (`NOT_A_PARTICIPANT`).
   - Only `call.calleeId` can `accept` or `reject` a `ringing` call (`UNAUTHORIZED_ACCEPT`, `UNAUTHORIZED_REJECT`).
   - `validateSignalingAccess()` blocks `offer` / `answer` / `ice-candidate` / `recording-status` unless the call is in `accepted` or `connected` state (`INVALID_SIGNALING_STATE`).

4. **Socket.IO Rooms (`WebsocketGateway`)**
   - Each registered user joins `user:<userId>`.
   - Each call joins `call:<callId>`.
   - Targeted emissions (`server.to('user:' + peerId)`) ensure SDP offers, answers, and ICE candidates are never echoed back to the sender, and `participants: string[]` keeps the design ready for multi-party group calls.

5. **Disconnect Cleanup (`handleDisconnect`)**
   - If a user closes their browser tab mid-call, `UsersService.unregisterBySocketId()` removes them, `CallsService.handleUserDisconnect()` ends the call (`reason: 'disconnected'`), frees the surviving peer's `activeCallId`, emits `user:offline` + `call:ended` to the peer, and broadcasts updated `users:list`.

6. **Dynamic CORS Evaluation**
   - `@WebSocketGateway` uses a `resolveCorsOrigin` callback instead of a top-level constant so `process.env.CORS_ORIGIN` loaded by `ConfigModule.forRoot()` in `.env` is read at runtime rather than at module import time.

---

## 5. WebRTC Negotiation & Audio Concepts (Frontend ↔ Backend)

- **SDP Offer / Answer (`RTCSessionDescription`)**: Negotiates codecs (Opus), media direction (`sendrecv`), and DTLS/SRTP encryption fingerprints.
- **ICE Candidates (`RTCIceCandidate`)**: Discovers network paths (LAN host IP, STUN public IP/port).
- **Asynchronous ICE Buffering (`pendingIceCandidates` in `webrtc.js`)**: Network candidates often arrive *before* `setRemoteDescription()` finishes. `handleIceCandidate()` queues early candidates and flushes them right after `handleOffer()` or `handleAnswer()` applies the remote SDP.
- **Echo Cancellation**: `getUserMedia` requests `echoCancellation: true`, `noiseSuppression: true`, and `autoGainControl: true` so speaker output does not loop back into the mic.
- **Local vs Remote Audio Elements**: `#local-audio` is permanently `muted` (`volume = 0`, hidden) to avoid self-echo; only `#remote-audio` plays to the speaker.

---

## 6. Call Recording Architecture (`RecordingsModule`)

```mermaid
flowchart TD
    subgraph Browser["Browser (recorder.js)"]
        LS["localStream (Mic)"] --> MIX["AudioContext + MediaStreamDestination"]
        RS["remoteStream (Peer)"] --> MIX
        MIX --> MR["MediaRecorder (audio/webm;codecs=opus)"]
        MR -->|"Stop / Hangup"| UP["POST /recordings/:callId?recordedBy=user"]
    end

    subgraph Backend["NestJS RecordingsModule"]
        CTRL["RecordingsController (50 MB raw body limit)"]
        SVC["RecordingsService"]
        TOGGLE{"RECORDINGS_USE_S3"}
        LOC["LocalRecordingStorage -> ./recordings/*.webm"]
        S3["S3RecordingStorage -> PutObject / ListObjectsV2 / GetObject"]
    end

    UP --> CTRL --> SVC --> TOGGLE
    TOGGLE -->|"false (default)"| LOC
    TOGGLE -->|"true"| S3
```

### Recording Backend Concepts
- **Strategy / Driver Pattern (`RecordingStorageDriver`)**: `RecordingsService` delegates to either `LocalRecordingStorage` or `S3RecordingStorage` based on `RECORDINGS_USE_S3` in `backend/.env`.
- **Lazy S3 SDK Loading**: `S3RecordingStorage` loads `@aws-sdk/client-s3` dynamically only when `RECORDINGS_USE_S3=true`, keeping the local MVP dependency-free while making S3 activation a config-only switch.
- **Security Hygiene**: `sanitizeSegment()` strips unsafe characters from `callId` and `recordedBy`, `path.basename()` + `startsWith()` prevents path traversal on downloads, and `readRawBody()` enforces a 50 MB upload cap.

---

## 7. Reusing This as a Service in Another Project

1. **Keep `UsersModule`, `CallsModule`, `WebsocketModule`, and `RecordingsModule` intact** — they have no dependency on `frontend/`.
2. **Swap Identity Source**: Replace the unauthenticated `user:register` payload with a JWT verified in `WebsocketGateway.handleConnection()` (`socket.handshake.auth.token`).
3. **Scale Horizontally**: Replace in-memory `Map`s in `UsersService` / `CallsService` with Redis and attach `@socket.io/redis-adapter`.
4. **Enable Production Media**: Add a `coturn` TURN server to `ICE_SERVERS` in `frontend/js/config.js`, and set `RECORDINGS_USE_S3=true` in `backend/.env`.
