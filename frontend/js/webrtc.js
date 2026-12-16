import { APP_CONFIG } from './config.js';

let peerConnection = null;
let localStream = null;
let remoteStream = null;
let pendingIceCandidates = [];
let audioContext = null;
let micMonitorInterval = null;

/**
 * Requests microphone access and attaches the local stream to the muted preview element.
 */
export async function startLocalAudio(localAudioEl) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error(
      'getUserMedia is not supported in this browser or context. Use http://localhost or HTTPS.',
    );
  }

  if (localStream) {
    localStream.getTracks().forEach((track) => track.stop());
    localStream = null;
  }

  localStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });

  if (localAudioEl) {
    localAudioEl.muted = true;
    localAudioEl.volume = 0;
    localAudioEl.srcObject = localStream;
  }

  return localStream;
}

/**
 * Creates and configures an RTCPeerConnection, attaching local audio tracks and callbacks.
 */
export function initializePeerConnection(callbacks = {}) {
  if (peerConnection) {
    peerConnection.onicecandidate = null;
    peerConnection.ontrack = null;
    peerConnection.onconnectionstatechange = null;
    peerConnection.oniceconnectionstatechange = null;
    peerConnection.close();
    peerConnection = null;
  }

  pendingIceCandidates = [];
  remoteStream = new MediaStream();

  peerConnection = new RTCPeerConnection({
    iceServers: APP_CONFIG.ICE_SERVERS,
  });

  if (localStream) {
    for (const track of localStream.getTracks()) {
      peerConnection.addTrack(track, localStream);
    }
  }

  peerConnection.onicecandidate = (event) => {
    if (event.candidate && typeof callbacks.onIceCandidate === 'function') {
      const candidatePayload =
        typeof event.candidate.toJSON === 'function'
          ? event.candidate.toJSON()
          : {
              candidate: event.candidate.candidate,
              sdpMid: event.candidate.sdpMid,
              sdpMLineIndex: event.candidate.sdpMLineIndex,
            };
      callbacks.onIceCandidate(candidatePayload);
    }
  };

  peerConnection.ontrack = (event) => {
    if (event.streams && event.streams[0]) {
      remoteStream = event.streams[0];
    } else if (event.track) {
      remoteStream.addTrack(event.track);
    }

    if (typeof callbacks.onRemoteStream === 'function') {
      callbacks.onRemoteStream(remoteStream);
    }
  };

  peerConnection.onconnectionstatechange = () => {
    if (
      peerConnection &&
      typeof callbacks.onConnectionStateChange === 'function'
    ) {
      callbacks.onConnectionStateChange(peerConnection.connectionState);
    }
  };

  peerConnection.oniceconnectionstatechange = () => {
    if (
      peerConnection &&
      typeof callbacks.onIceConnectionStateChange === 'function'
    ) {
      callbacks.onIceConnectionStateChange(peerConnection.iceConnectionState);
    }
  };

  return peerConnection;
}

/**
 * Creates an SDP offer and sets it as the local description.
 */
export async function createOffer() {
  if (!peerConnection) {
    throw new Error('RTCPeerConnection is not initialized.');
  }

  const offer = await peerConnection.createOffer();
  await peerConnection.setLocalDescription(offer);
  return {
    type: peerConnection.localDescription.type,
    sdp: peerConnection.localDescription.sdp,
  };
}

/**
 * Sets the received remote SDP offer and flushes any buffered ICE candidates.
 */
export async function handleOffer(offer) {
  if (!peerConnection) {
    throw new Error('RTCPeerConnection is not initialized.');
  }

  await peerConnection.setRemoteDescription(new RTCSessionDescription(offer));
  await flushPendingIceCandidates();
}

/**
 * Creates an SDP answer and sets it as the local description.
 */
export async function createAnswer() {
  if (!peerConnection) {
    throw new Error('RTCPeerConnection is not initialized.');
  }

  const answer = await peerConnection.createAnswer();
  await peerConnection.setLocalDescription(answer);
  return {
    type: peerConnection.localDescription.type,
    sdp: peerConnection.localDescription.sdp,
  };
}

/**
 * Sets the received remote SDP answer and flushes any buffered ICE candidates.
 */
export async function handleAnswer(answer) {
  if (!peerConnection) {
    throw new Error('RTCPeerConnection is not initialized.');
  }

  await peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
  await flushPendingIceCandidates();
}

/**
 * Adds a remote ICE candidate immediately if remoteDescription is ready,
 * or buffers it until setRemoteDescription completes.
 */
export async function handleIceCandidate(candidate) {
  if (!candidate) {
    return { queued: false };
  }

  if (
    !peerConnection ||
    !peerConnection.remoteDescription ||
    !peerConnection.remoteDescription.type
  ) {
    pendingIceCandidates.push(candidate);
    return { queued: true };
  }

  await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
  return { queued: false };
}

/**
 * Toggles the local microphone audio track(s) enabled state.
 * Returns true if the microphone is now muted, false if unmuted.
 */
export function toggleMicrophone() {
  if (!localStream) {
    return false;
  }

  const audioTracks = localStream.getAudioTracks();
  if (audioTracks.length === 0) {
    return false;
  }

  const nextEnabled = !audioTracks[0].enabled;
  for (const track of audioTracks) {
    track.enabled = nextEnabled;
  }

  return !nextEnabled;
}

export function getAudioStreams() {
  return { localStream, remoteStream };
}

export function startMicLevelMonitor(onLevel) {
  stopMicLevelMonitor();
  if (!localStream || typeof onLevel !== 'function') {
    return;
  }

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    return;
  }

  audioContext = new AudioCtx();
  const source = audioContext.createMediaStreamSource(localStream);
  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 256;
  source.connect(analyser);

  const data = new Uint8Array(analyser.frequencyBinCount);
  micMonitorInterval = setInterval(() => {
    const track = localStream?.getAudioTracks()[0];
    if (!track || !track.enabled) {
      onLevel(0);
      return;
    }
    analyser.getByteFrequencyData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) {
      sum += data[i];
    }
    const avg = sum / data.length;
    onLevel(Math.min(100, Math.round((avg / 64) * 100)));
  }, 120);
}

export function stopMicLevelMonitor() {
  if (micMonitorInterval) {
    clearInterval(micMonitorInterval);
    micMonitorInterval = null;
  }
  if (audioContext) {
    audioContext.close().catch(() => {});
    audioContext = null;
  }
}

/**
 * Closes the RTCPeerConnection, stops local microphone tracks, and clears audio elements.
 */
export function closePeerConnection(localAudioEl, remoteAudioEl) {
  stopMicLevelMonitor();
  pendingIceCandidates = [];

  if (peerConnection) {
    peerConnection.onicecandidate = null;
    peerConnection.ontrack = null;
    peerConnection.onconnectionstatechange = null;
    peerConnection.oniceconnectionstatechange = null;
    peerConnection.close();
    peerConnection = null;
  }

  if (localStream) {
    for (const track of localStream.getTracks()) {
      track.stop();
    }
    localStream = null;
  }

  remoteStream = null;

  if (localAudioEl) {
    localAudioEl.srcObject = null;
  }
  if (remoteAudioEl) {
    remoteAudioEl.srcObject = null;
  }
}

async function flushPendingIceCandidates() {
  if (!peerConnection || pendingIceCandidates.length === 0) {
    return;
  }

  const queued = pendingIceCandidates.splice(0, pendingIceCandidates.length);
  for (const candidate of queued) {
    await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
  }
}
