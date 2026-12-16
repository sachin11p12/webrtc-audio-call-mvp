import { APP_CONFIG } from './config.js';

export class SignalingClient {
  constructor() {
    this.socket = null;
    this.handlers = {};
  }

  connect(userId, handlers = {}) {
    this.handlers = handlers;

    if (typeof window.io !== 'function') {
      throw new Error(
        'Socket.IO client library failed to load. Ensure the NestJS backend is running on ' +
          APP_CONFIG.SIGNALING_SERVER_URL,
      );
    }

    this.disconnect();

    this.socket = window.io(APP_CONFIG.SIGNALING_SERVER_URL, {
      transports: ['websocket', 'polling'],
      autoConnect: true,
    });

    this.socket.on('connect', () => {
      this.handlers.onConnect?.(this.socket.id);
      this.socket.emit('user:register', { userId });
    });

    this.socket.on('disconnect', (reason) => {
      this.handlers.onDisconnect?.(reason);
    });

    this.socket.on('connect_error', (err) => {
      this.handlers.onConnectError?.(err);
    });

    const eventMap = [
      ['user:registered', 'onUserRegistered'],
      ['users:list', 'onUsersList'],
      ['call:outgoing', 'onCallOutgoing'],
      ['call:incoming', 'onCallIncoming'],
      ['call:accepted', 'onCallAccepted'],
      ['call:rejected', 'onCallRejected'],
      ['call:ended', 'onCallEnded'],
      ['call:offer', 'onCallOffer'],
      ['call:answer', 'onCallAnswer'],
      ['call:ice-candidate', 'onCallIceCandidate'],
      ['call:recording-status', 'onCallRecordingStatus'],
      ['call:error', 'onCallError'],
      ['user:offline', 'onUserOffline'],
    ];

    for (const [eventName, handlerName] of eventMap) {
      this.socket.on(eventName, (payload) => {
        this.handlers[handlerName]?.(payload);
      });
    }
  }

  disconnect() {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
  }

  isConnected() {
    return Boolean(this.socket && this.socket.connected);
  }

  initiateCall(targetUserId) {
    this.socket?.emit('call:initiate', { targetUserId });
  }

  acceptCall(callId) {
    this.socket?.emit('call:accept', { callId });
  }

  rejectCall(callId) {
    this.socket?.emit('call:reject', { callId });
  }

  hangupCall(callId) {
    this.socket?.emit('call:hangup', { callId });
  }

  sendOffer(callId, offer) {
    this.socket?.emit('call:offer', { callId, offer });
  }

  sendAnswer(callId, answer) {
    this.socket?.emit('call:answer', { callId, answer });
  }

  sendIceCandidate(callId, candidate) {
    this.socket?.emit('call:ice-candidate', { callId, candidate });
  }

  sendRecordingStatus(callId, isRecording) {
    this.socket?.emit('call:recording-status', { callId, isRecording });
  }
}
