import { APP_CONFIG } from './config.js';

/**
 * Reusable Call Recording Service (Browser-Side Mixed Audio).
 * Mixes local and remote MediaStreams via AudioContext and captures them with MediaRecorder.
 */
let mixContext = null;
let mediaRecorder = null;
let recordedChunks = [];
let recordingStartedAt = null;
let currentMimeType = 'audio/webm';

function pickSupportedMimeType() {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];

  for (const type of candidates) {
    if (
      typeof MediaRecorder !== 'undefined' &&
      typeof MediaRecorder.isTypeSupported === 'function' &&
      MediaRecorder.isTypeSupported(type)
    ) {
      return type;
    }
  }
  return '';
}

export function isRecordingActive() {
  return Boolean(mediaRecorder && mediaRecorder.state === 'recording');
}

export function startCallRecording(localStream, remoteStream) {
  if (isRecordingActive()) {
    return currentMimeType;
  }

  if (typeof MediaRecorder === 'undefined') {
    throw new Error('MediaRecorder is not supported in this browser.');
  }

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Web Audio API is not supported in this browser.');
  }

  const hasLocal = Boolean(localStream && localStream.getAudioTracks().length > 0);
  const hasRemote = Boolean(remoteStream && remoteStream.getAudioTracks().length > 0);
  if (!hasLocal && !hasRemote) {
    throw new Error('No active audio streams available to record.');
  }

  mixContext = new AudioCtx();
  const destination = mixContext.createMediaStreamDestination();

  if (hasLocal) {
    const localSource = mixContext.createMediaStreamSource(localStream);
    localSource.connect(destination);
  }

  if (hasRemote) {
    const remoteSource = mixContext.createMediaStreamSource(remoteStream);
    remoteSource.connect(destination);
  }

  recordedChunks = [];
  const preferredMime = pickSupportedMimeType();
  currentMimeType = preferredMime || 'audio/webm';

  mediaRecorder = preferredMime
    ? new MediaRecorder(destination.stream, { mimeType: preferredMime })
    : new MediaRecorder(destination.stream);

  mediaRecorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) {
      recordedChunks.push(event.data);
    }
  };

  recordingStartedAt = Date.now();
  mediaRecorder.start(1000);
  return currentMimeType;
}

export function stopCallRecording() {
  return new Promise((resolve) => {
    if (!mediaRecorder || mediaRecorder.state === 'inactive') {
      cleanupMixContext();
      resolve(null);
      return;
    }

    const recorderRef = mediaRecorder;
    const mimeType = recorderRef.mimeType || currentMimeType || 'audio/webm';
    const durationMs = recordingStartedAt ? Date.now() - recordingStartedAt : 0;

    recorderRef.onstop = () => {
      const blob = new Blob(recordedChunks, { type: mimeType });
      recordedChunks = [];
      mediaRecorder = null;
      recordingStartedAt = null;
      cleanupMixContext();
      resolve({ blob, mimeType, durationMs });
    };

    recorderRef.stop();
  });
}

export async function uploadCallRecording(callId, recordedBy, blob, mimeType) {
  const baseUrl = APP_CONFIG.SIGNALING_SERVER_URL.replace(/\/$/, '');
  const url = `${baseUrl}/recordings/${encodeURIComponent(callId)}?recordedBy=${encodeURIComponent(recordedBy || 'unknown')}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': mimeType || 'audio/webm',
    },
    body: blob,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Upload failed (${response.status}): ${text}`);
  }

  return response.json();
}

export async function fetchRecordings() {
  const baseUrl = APP_CONFIG.SIGNALING_SERVER_URL.replace(/\/$/, '');
  const response = await fetch(`${baseUrl}/recordings`);
  if (!response.ok) {
    throw new Error(`Failed to fetch recordings (${response.status})`);
  }
  const data = await response.json();
  return Array.isArray(data.recordings) ? data.recordings : [];
}

function cleanupMixContext() {
  if (mixContext) {
    mixContext.close().catch(() => {});
    mixContext = null;
  }
}
