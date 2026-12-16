import {
  fetchRecordings,
  isRecordingActive,
  startCallRecording,
  stopCallRecording,
  uploadCallRecording,
} from './recorder.js';
import { SignalingClient } from './signaling.js';
import {
  closePeerConnection,
  createAnswer,
  createOffer,
  getAudioStreams,
  handleAnswer,
  handleIceCandidate,
  handleOffer,
  initializePeerConnection,
  startLocalAudio,
  startMicLevelMonitor,
  toggleMicrophone,
} from './webrtc.js';

const signaling = new SignalingClient();

const state = {
  wsStatus: 'disconnected',
  myUserId: null,
  remoteUserId: null,
  currentCallId: null,
  callStatus: 'idle', // idle | calling | ringing | connected | ended
  isMuted: false,
  isSpeakerMuted: false,
  isRecording: false,
  remoteRecordingBy: null,
  onlineUsers: [],
  endedResetTimer: null,
  callTimerInterval: null,
  callStartTime: null,
  calleeSetupPromise: null,
};

const els = {
  screenLogin: document.getElementById('screen-login'),
  screenContacts: document.getElementById('screen-contacts'),
  screenCall: document.getElementById('screen-call'),
  usernameInput: document.getElementById('username-input'),
  connectBtn: document.getElementById('connect-btn'),
  disconnectBtn: document.getElementById('disconnect-btn'),
  onlineUsersList: document.getElementById('online-users-list'),
  targetUserInput: document.getElementById('target-user-input'),
  callBtn: document.getElementById('call-btn'),
  acceptBtn: document.getElementById('accept-btn'),
  rejectBtn: document.getElementById('reject-btn'),
  hangupBtn: document.getElementById('hangup-btn'),
  muteBtn: document.getElementById('mute-btn'),
  speakerBtn: document.getElementById('speaker-btn'),
  recordBtn: document.getElementById('record-btn'),
  recordingBadge: document.getElementById('recording-badge'),
  recordingBadgeText: document.getElementById('recording-badge-text'),
  refreshRecordingsBtn: document.getElementById('refresh-recordings-btn'),
  recordingsList: document.getElementById('recordings-list'),
  enableAudioBtn: document.getElementById('enable-audio-btn'),
  micMeterWrap: document.getElementById('mic-meter-wrap'),
  micMeterBar: document.getElementById('mic-meter-bar'),
  wsDot: document.getElementById('ws-dot'),
  wsStatusBadge: document.getElementById('ws-status'),
  myUserDisplay: document.getElementById('my-user-id'),
  remoteUserDisplay: document.getElementById('remote-user-id'),
  callerAvatar: document.getElementById('caller-avatar'),
  callTimer: document.getElementById('call-timer'),
  callStatusDisplay: document.getElementById('call-status'),
  incomingBanner: document.getElementById('incoming-banner'),
  incomingCallerName: document.getElementById('incoming-caller-name'),
  feedbackBox: document.getElementById('feedback-box'),
  localAudio: document.getElementById('local-audio'),
  remoteAudio: document.getElementById('remote-audio'),
  logList: document.getElementById('event-log'),
};

function appendLog(message, level = 'info') {
  const time = new Date().toLocaleTimeString();
  const item = document.createElement('li');
  item.className = `log-item log-${level}`;
  item.textContent = `[${time}] ${message}`;
  els.logList.prepend(item);
}

function showFeedback(message, type = 'info') {
  if (!message) {
    els.feedbackBox.textContent = '';
    els.feedbackBox.className = 'feedback hidden';
    return;
  }
  els.feedbackBox.textContent = message;
  els.feedbackBox.className = `feedback feedback-${type}`;
}

function clearEndedResetTimer() {
  if (state.endedResetTimer) {
    clearTimeout(state.endedResetTimer);
    state.endedResetTimer = null;
  }
}

function startCallTimer() {
  stopCallTimer();
  state.callStartTime = Date.now();
  const update = () => {
    const elapsed = Math.floor((Date.now() - state.callStartTime) / 1000);
    const mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
    const secs = String(elapsed % 60).padStart(2, '0');
    els.callTimer.textContent = `${mins}:${secs}`;
  };
  update();
  state.callTimerInterval = setInterval(update, 1000);
}

function stopCallTimer() {
  if (state.callTimerInterval) {
    clearInterval(state.callTimerInterval);
    state.callTimerInterval = null;
  }
  state.callStartTime = null;
}

function renderOnlineUsers() {
  els.onlineUsersList.innerHTML = '';
  const peers = state.onlineUsers.filter((u) => u.userId !== state.myUserId);

  if (peers.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty-contacts';
    empty.textContent =
      'No other users online yet. Open another browser tab/device and sign in as another user.';
    els.onlineUsersList.appendChild(empty);
    return;
  }

  for (const user of peers) {
    const li = document.createElement('li');
    li.className = 'contact-item';

    const info = document.createElement('div');
    info.className = 'contact-info';

    const avatar = document.createElement('div');
    avatar.className = 'contact-avatar';
    avatar.textContent = user.userId.slice(0, 2);

    const textWrap = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'contact-name';
    name.textContent = user.userId;

    const status = document.createElement('div');
    status.className = user.available ? 'contact-state' : 'contact-state busy';
    status.textContent = user.available ? 'Available' : 'In a call';

    textWrap.append(name, status);
    info.append(avatar, textWrap);

    const callButton = document.createElement('button');
    callButton.type = 'button';
    callButton.className = 'btn btn-success btn-sm';
    callButton.textContent = 'Call';
    callButton.disabled = !user.available || state.callStatus !== 'idle';
    callButton.addEventListener('click', () => {
      initiateCallTo(user.userId);
    });

    li.append(info, callButton);
    els.onlineUsersList.appendChild(li);
  }
}

function render() {
  const isRegistered = state.wsStatus === 'connected' && Boolean(state.myUserId);
  const inCallFlow =
    state.callStatus === 'calling' ||
    state.callStatus === 'ringing' ||
    state.callStatus === 'connected';

  els.wsDot.dataset.status = state.wsStatus;
  els.wsStatusBadge.textContent = state.wsStatus;
  els.wsStatusBadge.dataset.status = state.wsStatus;

  els.myUserDisplay.textContent = state.myUserId ?? 'Not signed in';
  els.callStatusDisplay.textContent = state.callStatus;
  els.callStatusDisplay.dataset.status = state.callStatus;

  // Screen switching (Phone Flow)
  els.screenLogin.classList.toggle('hidden', isRegistered);
  els.screenContacts.classList.toggle('hidden', !isRegistered || inCallFlow);
  els.screenCall.classList.toggle('hidden', !isRegistered || !inCallFlow);

  els.connectBtn.disabled = state.wsStatus !== 'disconnected';
  els.usernameInput.disabled = state.wsStatus !== 'disconnected';

  // Call screen details
  const remoteName = state.remoteUserId ?? '—';
  els.remoteUserDisplay.textContent = remoteName;
  els.callerAvatar.textContent = remoteName === '—' ? '?' : remoteName.slice(0, 2);
  els.callerAvatar.classList.toggle(
    'pulsing',
    state.callStatus === 'calling' || state.callStatus === 'ringing',
  );

  if (state.callStatus === 'calling') {
    els.callTimer.textContent = 'Calling...';
  } else if (state.callStatus === 'ringing') {
    els.callTimer.textContent = 'Ringing...';
  }

  const isRinging = state.callStatus === 'ringing';
  const isCalling = state.callStatus === 'calling';
  const isConnected = state.callStatus === 'connected';

  els.incomingBanner.classList.toggle('hidden', !isRinging);
  if (isRinging) {
    els.incomingCallerName.textContent = remoteName;
  }

  els.acceptBtn.classList.toggle('hidden', !isRinging);
  els.rejectBtn.classList.toggle('hidden', !isRinging);
  els.muteBtn.classList.toggle('hidden', !isConnected);
  els.speakerBtn.classList.toggle('hidden', !isConnected);
  els.recordBtn.classList.toggle('hidden', !isConnected);
  els.micMeterWrap.classList.toggle('hidden', !isConnected);
  els.hangupBtn.classList.toggle('hidden', !(isCalling || isConnected));

  els.muteBtn.classList.toggle('muted', state.isMuted);
  els.muteBtn.querySelector('span').textContent = state.isMuted ? 'Mic Off' : 'Mute Mic';

  els.speakerBtn.classList.toggle('muted', state.isSpeakerMuted);
  els.speakerBtn.querySelector('span').textContent = state.isSpeakerMuted
    ? 'Speaker Off'
    : 'Speaker On';

  els.recordBtn.classList.toggle('recording', state.isRecording);
  els.recordBtn.querySelector('span').textContent = state.isRecording
    ? 'Stop Rec'
    : 'Record';

  const showRecBadge =
    isConnected && (state.isRecording || Boolean(state.remoteRecordingBy));
  els.recordingBadge.classList.toggle('hidden', !showRecBadge);
  if (showRecBadge) {
    els.recordingBadgeText.textContent = state.isRecording
      ? 'REC (You)'
      : `REC (${state.remoteRecordingBy})`;
  }

  renderOnlineUsers();
}

async function finalizeActiveRecordingIfAny(callId, recordedBy) {
  if (!isRecordingActive()) {
    return;
  }

  try {
    const result = await stopCallRecording();
    if (result && result.blob.size > 0 && callId) {
      appendLog('Uploading call recording...');
      await uploadCallRecording(callId, recordedBy, result.blob, result.mimeType);
      appendLog('Call recording saved on server.');
      showFeedback('Call recording saved.', 'success');
      void loadRecordingsList();
    }
  } catch (err) {
    appendLog(`Recording upload error: ${err.message}`, 'error');
    showFeedback(`Recording save failed: ${err.message}`, 'error');
  }
}

async function loadRecordingsList() {
  try {
    const recordings = await fetchRecordings();
    els.recordingsList.innerHTML = '';

    if (recordings.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'recording-meta';
      empty.textContent = 'No recordings saved yet.';
      els.recordingsList.appendChild(empty);
      return;
    }

    for (const rec of recordings) {
      const li = document.createElement('li');
      li.className = 'recording-item';

      const meta = document.createElement('div');
      meta.className = 'recording-meta';

      const label = document.createElement('span');
      const kb = Math.max(1, Math.round(rec.sizeBytes / 1024));
      label.textContent = `${rec.recordedBy} • ${kb} KB`;

      const link = document.createElement('a');
      link.href = rec.url;
      link.download = rec.filename;
      link.textContent = 'Download';

      meta.append(label, link);

      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'none';
      audio.src = rec.url;

      li.append(meta, audio);
      els.recordingsList.appendChild(li);
    }
  } catch (err) {
    appendLog(`Could not load recordings: ${err.message}`, 'warn');
  }
}

function resetToEndedThenIdle(reasonMessage, level = 'info') {
  const previousCallId = state.currentCallId;
  const recordedBy = state.myUserId;

  clearEndedResetTimer();
  stopCallTimer();

  if (isRecordingActive()) {
    void finalizeActiveRecordingIfAny(previousCallId, recordedBy);
  }

  closePeerConnection(els.localAudio, els.remoteAudio);

  state.currentCallId = null;
  state.remoteUserId = null;
  state.isMuted = false;
  state.isSpeakerMuted = false;
  state.isRecording = false;
  state.remoteRecordingBy = null;
  state.calleeSetupPromise = null;
  els.enableAudioBtn.classList.add('hidden');
  els.micMeterBar.style.width = '0%';
  state.callStatus = 'ended';
  render();

  if (reasonMessage) {
    showFeedback(reasonMessage, level === 'error' ? 'error' : 'info');
    appendLog(reasonMessage, level);
  }

  state.endedResetTimer = setTimeout(() => {
    if (state.callStatus === 'ended') {
      state.callStatus = 'idle';
      render();
    }
  }, 1200);
}

function createPeerCallbacks(callId) {
  return {
    onIceCandidate: (candidate) => {
      if (state.currentCallId === callId) {
        signaling.sendIceCandidate(callId, candidate);
      }
    },
    onRemoteStream: (stream) => {
      els.remoteAudio.muted = state.isSpeakerMuted;
      els.remoteAudio.volume = 1;
      els.remoteAudio.srcObject = stream;
      els.remoteAudio
        .play()
        .then(() => {
          els.enableAudioBtn.classList.add('hidden');
        })
        .catch((err) => {
          els.enableAudioBtn.classList.remove('hidden');
          appendLog(`Remote audio autoplay blocked: ${err.message}`, 'warn');
        });
      appendLog('Remote audio stream attached.');
    },
    onConnectionStateChange: (connectionState) => {
      appendLog(`RTCPeerConnection state: ${connectionState}`);
      if (state.currentCallId !== callId) {
        return;
      }

      if (connectionState === 'connected') {
        state.callStatus = 'connected';
        startCallTimer();
        showFeedback(`Connected to ${state.remoteUserId}.`, 'success');
        render();
      } else if (connectionState === 'failed') {
        signaling.hangupCall(callId);
        resetToEndedThenIdle('WebRTC connection failed.', 'error');
      }
    },
    onIceConnectionStateChange: (iceState) => {
      appendLog(`ICE connection state: ${iceState}`);
      if (
        state.currentCallId === callId &&
        (iceState === 'connected' || iceState === 'completed') &&
        state.callStatus !== 'connected'
      ) {
        state.callStatus = 'connected';
        startCallTimer();
        showFeedback(`Connected to ${state.remoteUserId}.`, 'success');
        render();
      }
    },
  };
}

async function setupCallerWebRTC(callId) {
  try {
    appendLog('Requesting microphone access for outgoing call...');
    await startLocalAudio(els.localAudio);
    startMicLevelMonitor((level) => {
      els.micMeterBar.style.width = `${level}%`;
    });

    if (state.currentCallId !== callId) {
      closePeerConnection(els.localAudio, els.remoteAudio);
      return;
    }

    initializePeerConnection(createPeerCallbacks(callId));
    const offer = await createOffer();

    if (state.currentCallId !== callId) {
      closePeerConnection(els.localAudio, els.remoteAudio);
      return;
    }

    signaling.sendOffer(callId, offer);
    appendLog('Sent WebRTC SDP offer.');
  } catch (error) {
    const msg =
      error?.name === 'NotAllowedError'
        ? 'Microphone permission denied.'
        : `Failed to start WebRTC audio: ${error.message}`;
    if (state.currentCallId === callId) {
      signaling.hangupCall(callId);
    }
    resetToEndedThenIdle(msg, 'error');
  }
}

async function prepareCalleeWebRTC(callId) {
  appendLog('Requesting microphone access to accept call...');
  await startLocalAudio(els.localAudio);
  startMicLevelMonitor((level) => {
    els.micMeterBar.style.width = `${level}%`;
  });

  if (state.currentCallId !== callId) {
    closePeerConnection(els.localAudio, els.remoteAudio);
    throw new Error('Call ended before local audio initialization completed.');
  }

  initializePeerConnection(createPeerCallbacks(callId));
}

function handleConnect() {
  const userId = els.usernameInput.value.trim();
  if (!userId) {
    showFeedback('Please enter a username before connecting.', 'error');
    return;
  }

  showFeedback('');
  state.wsStatus = 'connecting';
  render();

  try {
    signaling.connect(userId, {
      onConnect: (socketId) => {
        appendLog(`WebSocket connected (${socketId}), registering "${userId}"...`);
      },
      onConnectError: (err) => {
        state.wsStatus = 'disconnected';
        state.myUserId = null;
        render();
        showFeedback(`Connection error: ${err.message}`, 'error');
        appendLog(`WebSocket connection error: ${err.message}`, 'error');
      },
      onDisconnect: (reason) => {
        appendLog(`WebSocket disconnected (${reason}).`, 'warn');
        state.wsStatus = 'disconnected';
        state.myUserId = null;
        state.onlineUsers = [];
        if (state.currentCallId) {
          resetToEndedThenIdle('Disconnected from signaling server.', 'error');
        } else {
          render();
        }
      },
      onUserRegistered: (payload) => {
        state.wsStatus = 'connected';
        state.myUserId = payload.userId;
        showFeedback(`Signed in as "${payload.userId}".`, 'success');
        appendLog(`Registered as "${payload.userId}".`);
        void loadRecordingsList();
        render();
      },
      onUsersList: (payload) => {
        state.onlineUsers = Array.isArray(payload?.users) ? payload.users : [];
        render();
      },
      onCallOutgoing: (payload) => {
        clearEndedResetTimer();
        state.currentCallId = payload.callId;
        state.remoteUserId = payload.calleeId;
        state.callStatus = 'calling';
        showFeedback('');
        appendLog(`Outgoing call (${payload.callId}) to "${payload.calleeId}".`);
        render();
      },
      onCallIncoming: (payload) => {
        clearEndedResetTimer();
        state.currentCallId = payload.callId;
        state.remoteUserId = payload.callerId;
        state.callStatus = 'ringing';
        showFeedback('');
        appendLog(`Incoming call (${payload.callId}) from "${payload.callerId}".`);
        render();
      },
      onCallAccepted: (payload) => {
        if (state.currentCallId !== payload.callId) {
          return;
        }
        appendLog(
          `Call accepted by "${payload.calleeId}". Starting WebRTC negotiation...`,
        );
        els.callTimer.textContent = 'Connecting audio...';
        void setupCallerWebRTC(payload.callId);
      },
      onCallRejected: (payload) => {
        if (state.currentCallId !== payload.callId) {
          return;
        }
        resetToEndedThenIdle(
          `Call rejected by ${payload.rejectedBy ?? payload.calleeId}.`,
          'warn',
        );
      },
      onCallEnded: (payload) => {
        if (state.currentCallId !== payload.callId) {
          return;
        }
        const reasonMap = {
          hangup: `Call ended by ${payload.endedBy ?? 'remote user'}.`,
          cancelled: 'Call was cancelled by caller.',
          disconnected: `${payload.endedBy ?? 'Remote user'} disconnected.`,
          rejected: 'Call was rejected.',
          failed: 'Call failed.',
        };
        const msg = reasonMap[payload.reason] ?? 'Call ended.';
        resetToEndedThenIdle(msg, payload.reason === 'disconnected' ? 'warn' : 'info');
      },
      onCallOffer: async (payload) => {
        if (state.currentCallId !== payload.callId) {
          return;
        }

        try {
          if (state.calleeSetupPromise) {
            await state.calleeSetupPromise;
          } else {
            await prepareCalleeWebRTC(payload.callId);
          }

          if (state.currentCallId !== payload.callId) {
            return;
          }

          await handleOffer(payload.offer);
          const answer = await createAnswer();

          if (state.currentCallId !== payload.callId) {
            return;
          }

          signaling.sendAnswer(payload.callId, answer);
          appendLog('Received SDP offer and sent SDP answer.');
        } catch (error) {
          const msg =
            error?.name === 'NotAllowedError'
              ? 'Microphone permission denied.'
              : `Offer handling failed: ${error.message}`;
          if (state.currentCallId === payload.callId) {
            signaling.hangupCall(payload.callId);
          }
          resetToEndedThenIdle(msg, 'error');
        }
      },
      onCallAnswer: async (payload) => {
        if (state.currentCallId !== payload.callId) {
          return;
        }

        try {
          await handleAnswer(payload.answer);
          appendLog('Received and applied SDP answer.');
        } catch (error) {
          signaling.hangupCall(payload.callId);
          resetToEndedThenIdle(`Answer handling failed: ${error.message}`, 'error');
        }
      },
      onCallIceCandidate: async (payload) => {
        if (state.currentCallId !== payload.callId) {
          return;
        }

        try {
          const result = await handleIceCandidate(payload.candidate);
          appendLog(
            result.queued
              ? 'Buffered remote ICE candidate until SDP ready.'
              : 'Added remote ICE candidate.',
          );
        } catch (error) {
          appendLog(`Failed to add ICE candidate: ${error.message}`, 'error');
        }
      },
      onCallRecordingStatus: (payload) => {
        if (state.currentCallId !== payload.callId) {
          return;
        }
        state.remoteRecordingBy = payload.isRecording ? payload.userId : null;
        appendLog(
          payload.isRecording
            ? `${payload.userId} started recording this call.`
            : `${payload.userId} stopped recording.`,
          'warn',
        );
        render();
      },
      onUserOffline: (payload) => {
        if (state.currentCallId && payload.callId === state.currentCallId) {
          resetToEndedThenIdle(payload.message, 'warn');
          return;
        }
        showFeedback(payload.message, 'error');
        appendLog(payload.message, 'warn');
      },
      onCallError: (payload) => {
        showFeedback(payload.message, 'error');
        appendLog(`Server error [${payload.code}]: ${payload.message}`, 'error');

        if (payload.code === 'USER_ALREADY_CONNECTED' || payload.code === 'INVALID_USER_ID') {
          signaling.disconnect();
          state.wsStatus = 'disconnected';
          state.myUserId = null;
          render();
          return;
        }

        if (state.currentCallId && payload.callId === state.currentCallId) {
          resetToEndedThenIdle(payload.message, 'error');
        }
      },
    });
  } catch (error) {
    state.wsStatus = 'disconnected';
    render();
    showFeedback(error.message, 'error');
    appendLog(error.message, 'error');
  }
}

function handleDisconnect() {
  if (state.currentCallId) {
    signaling.hangupCall(state.currentCallId);
  }
  signaling.disconnect();
  stopCallTimer();
  closePeerConnection(els.localAudio, els.remoteAudio);

  state.wsStatus = 'disconnected';
  state.myUserId = null;
  state.remoteUserId = null;
  state.currentCallId = null;
  state.callStatus = 'idle';
  state.isMuted = false;
  state.onlineUsers = [];
  state.calleeSetupPromise = null;
  showFeedback('Signed out.', 'info');
  appendLog('Manually disconnected.');
  render();
}

function initiateCallTo(targetUserId) {
  const cleaned = targetUserId.trim();
  if (!cleaned) {
    showFeedback('Enter a target user ID to call.', 'error');
    return;
  }

  clearEndedResetTimer();
  if (state.callStatus === 'ended') {
    state.callStatus = 'idle';
    render();
  }

  showFeedback('');
  signaling.initiateCall(cleaned);
}

function handleInitiateCall() {
  initiateCallTo(els.targetUserInput.value);
}

async function handleAcceptCall() {
  const callId = state.currentCallId;
  if (!callId || state.callStatus !== 'ringing') {
    return;
  }

  try {
    state.calleeSetupPromise = prepareCalleeWebRTC(callId);
    await state.calleeSetupPromise;

    if (state.currentCallId !== callId) {
      return;
    }

    signaling.acceptCall(callId);
    els.callTimer.textContent = 'Connecting audio...';
    appendLog(`Accepted call (${callId}). Waiting for SDP offer...`);
  } catch (error) {
    const msg =
      error?.name === 'NotAllowedError'
        ? 'Microphone permission denied. Rejecting call.'
        : `Could not accept call: ${error.message}`;
    if (state.currentCallId === callId) {
      signaling.rejectCall(callId);
    }
    resetToEndedThenIdle(msg, 'error');
  }
}

function handleRejectCall() {
  if (!state.currentCallId || state.callStatus !== 'ringing') {
    return;
  }

  const callId = state.currentCallId;
  signaling.rejectCall(callId);
  resetToEndedThenIdle('Rejected incoming call.');
}

function handleHangupCall() {
  if (!state.currentCallId) {
    return;
  }

  const callId = state.currentCallId;
  signaling.hangupCall(callId);
  resetToEndedThenIdle('You ended the call.');
}

function handleToggleMute() {
  state.isMuted = toggleMicrophone();
  appendLog(state.isMuted ? 'Microphone muted.' : 'Microphone unmuted.');
  render();
}

function handleToggleSpeaker() {
  state.isSpeakerMuted = !state.isSpeakerMuted;
  els.remoteAudio.muted = state.isSpeakerMuted;
  appendLog(state.isSpeakerMuted ? 'Speaker muted.' : 'Speaker unmuted.');
  render();
}

function handleEnableAudio() {
  els.remoteAudio.muted = false;
  state.isSpeakerMuted = false;
  els.remoteAudio
    .play()
    .then(() => {
      els.enableAudioBtn.classList.add('hidden');
      appendLog('Remote speaker audio enabled.');
      render();
    })
    .catch((err) => {
      appendLog(`Could not start speaker playback: ${err.message}`, 'error');
    });
}

async function handleToggleRecord() {
  if (!state.currentCallId || state.callStatus !== 'connected') {
    return;
  }

  if (!state.isRecording) {
    try {
      const { localStream, remoteStream } = getAudioStreams();
      startCallRecording(localStream, remoteStream);
      state.isRecording = true;
      signaling.sendRecordingStatus(state.currentCallId, true);
      appendLog('Started recording call (local + remote audio).');
      render();
    } catch (err) {
      showFeedback(`Cannot start recording: ${err.message}`, 'error');
      appendLog(`Recording error: ${err.message}`, 'error');
    }
    return;
  }

  state.isRecording = false;
  signaling.sendRecordingStatus(state.currentCallId, false);
  render();
  await finalizeActiveRecordingIfAny(state.currentCallId, state.myUserId);
}

els.connectBtn.addEventListener('click', handleConnect);
els.disconnectBtn.addEventListener('click', handleDisconnect);
els.callBtn.addEventListener('click', handleInitiateCall);
els.acceptBtn.addEventListener('click', () => void handleAcceptCall());
els.rejectBtn.addEventListener('click', handleRejectCall);
els.hangupBtn.addEventListener('click', handleHangupCall);
els.muteBtn.addEventListener('click', handleToggleMute);
els.speakerBtn.addEventListener('click', handleToggleSpeaker);
els.recordBtn.addEventListener('click', () => void handleToggleRecord());
els.refreshRecordingsBtn.addEventListener('click', () => void loadRecordingsList());
els.enableAudioBtn.addEventListener('click', handleEnableAudio);

els.usernameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !els.connectBtn.disabled) {
    handleConnect();
  }
});

els.targetUserInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !els.callBtn.disabled) {
    handleInitiateCall();
  }
});

render();
