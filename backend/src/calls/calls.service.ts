import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { UsersService } from '../users/users.service';
import { CallEndReason, CallSession } from './calls.types';

export class CallDomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly callId: string | null = null,
    public readonly callerId: string | null = null,
    public readonly calleeId: string | null = null,
  ) {
    super(message);
    this.name = 'CallDomainError';
  }
}

@Injectable()
export class CallsService {
  private readonly logger = new Logger(CallsService.name);
  private readonly activeCalls = new Map<string, CallSession>();

  constructor(private readonly usersService: UsersService) {}

  /**
   * Creates a new 1-to-1 call session in the ringing state and reserves both users.
   */
  createCall(callerId: string, rawTargetUserId: string): CallSession {
    const targetUserId = rawTargetUserId.trim();

    if (!targetUserId) {
      throw new CallDomainError(
        'INVALID_TARGET_USER',
        'Target user ID must be provided.',
        null,
        callerId,
        null,
      );
    }

    if (callerId === targetUserId) {
      throw new CallDomainError(
        'SELF_CALL_NOT_ALLOWED',
        'You cannot call yourself.',
        null,
        callerId,
        targetUserId,
      );
    }

    const caller = this.usersService.getUserById(callerId);
    if (!caller) {
      throw new CallDomainError(
        'CALLER_NOT_REGISTERED',
        'You must register before initiating a call.',
        null,
        callerId,
        targetUserId,
      );
    }

    if (caller.activeCallId) {
      throw new CallDomainError(
        'CALLER_BUSY',
        'You are already in an active or ringing call.',
        caller.activeCallId,
        callerId,
        targetUserId,
      );
    }

    const callee = this.usersService.getUserById(targetUserId);
    if (!callee) {
      throw new CallDomainError(
        'USER_OFFLINE',
        `User "${targetUserId}" is offline or not registered.`,
        null,
        callerId,
        targetUserId,
      );
    }

    if (callee.activeCallId) {
      throw new CallDomainError(
        'USER_BUSY',
        `User "${targetUserId}" is currently busy in another call.`,
        null,
        callerId,
        targetUserId,
      );
    }

    const callId = randomUUID();
    const session: CallSession = {
      callId,
      callerId,
      calleeId: targetUserId,
      participants: [callerId, targetUserId],
      status: 'ringing',
      createdAt: new Date().toISOString(),
    };

    this.activeCalls.set(callId, session);
    this.usersService.setActiveCall(callerId, callId);
    this.usersService.setActiveCall(targetUserId, callId);

    this.logger.log(
      `Call created: callId="${callId}" caller="${callerId}" callee="${targetUserId}" status="ringing"`,
    );
    return session;
  }

  /**
   * Transitions a ringing call to accepted when the callee accepts.
   */
  acceptCall(callId: string, userId: string): CallSession {
    const call = this.requireCall(callId, userId);

    if (call.calleeId !== userId) {
      throw new CallDomainError(
        'UNAUTHORIZED_ACCEPT',
        'Only the receiving user can accept this call.',
        call.callId,
        call.callerId,
        call.calleeId,
      );
    }

    if (call.status !== 'ringing') {
      throw new CallDomainError(
        'INVALID_CALL_STATE',
        `Cannot accept call in "${call.status}" state.`,
        call.callId,
        call.callerId,
        call.calleeId,
      );
    }

    call.status = 'accepted';
    call.acceptedAt = new Date().toISOString();

    this.logger.log(
      `Call accepted: callId="${callId}" by="${userId}" status="accepted"`,
    );
    return call;
  }

  /**
   * Rejects a ringing call and releases both participants.
   */
  rejectCall(callId: string, userId: string): CallSession {
    const call = this.requireCall(callId, userId);

    if (call.calleeId !== userId) {
      throw new CallDomainError(
        'UNAUTHORIZED_REJECT',
        'Only the receiving user can reject this call.',
        call.callId,
        call.callerId,
        call.calleeId,
      );
    }

    if (call.status !== 'ringing') {
      throw new CallDomainError(
        'INVALID_CALL_STATE',
        `Cannot reject call in "${call.status}" state.`,
        call.callId,
        call.callerId,
        call.calleeId,
      );
    }

    call.status = 'ended';
    call.endReason = 'rejected';
    call.endedAt = new Date().toISOString();

    this.cleanupCall(call);

    this.logger.log(
      `Call rejected: callId="${callId}" by="${userId}"`,
    );
    return call;
  }

  /**
   * Ends an active or ringing call (cancellation or hangup).
   */
  endCall(
    callId: string,
    userId: string,
    explicitReason?: CallEndReason,
  ): CallSession {
    const call = this.requireCall(callId, userId);

    if (call.status === 'ended') {
      throw new CallDomainError(
        'CALL_ALREADY_ENDED',
        'Call has already ended.',
        call.callId,
        call.callerId,
        call.calleeId,
      );
    }

    const derivedReason: CallEndReason =
      explicitReason ??
      (call.status === 'ringing' && userId === call.callerId
        ? 'cancelled'
        : 'hangup');

    call.status = 'ended';
    call.endReason = derivedReason;
    call.endedAt = new Date().toISOString();

    this.cleanupCall(call);

    this.logger.log(
      `Call ended: callId="${callId}" by="${userId}" reason="${derivedReason}"`,
    );
    return call;
  }

  /**
   * Validates that a participant is authorized to exchange WebRTC signaling for the call.
   * Returns the call and the peer participant IDs to forward to (modular for future group calls).
   */
  validateSignalingAccess(
    callId: string,
    userId: string,
    signalType: 'offer' | 'answer' | 'ice-candidate' | 'recording-status',
  ): { call: CallSession; recipientIds: string[] } {
    const call = this.requireCall(callId, userId);

    if (call.status !== 'accepted' && call.status !== 'connected') {
      throw new CallDomainError(
        'INVALID_SIGNALING_STATE',
        `Cannot send ${signalType} while call is in "${call.status}" state.`,
        call.callId,
        call.callerId,
        call.calleeId,
      );
    }

    if (signalType === 'answer' && call.status === 'accepted') {
      call.status = 'connected';
      this.logger.log(
        `Call signaling connected: callId="${callId}" status="connected"`,
      );
    }

    const recipientIds = call.participants.filter((id) => id !== userId);
    return { call, recipientIds };
  }

  /**
   * Cleans up any call a disconnected user was participating in.
   */
  handleUserDisconnect(userId: string): CallSession | null {
    const activeCall = this.findCallByParticipant(userId);
    if (!activeCall) {
      return null;
    }

    activeCall.status = 'ended';
    activeCall.endReason = 'disconnected';
    activeCall.endedAt = new Date().toISOString();

    this.cleanupCall(activeCall);

    this.logger.warn(
      `Call terminated due to disconnect: callId="${activeCall.callId}" disconnectedUser="${userId}"`,
    );
    return activeCall;
  }

  getCallById(callId: string): CallSession | undefined {
    return this.activeCalls.get(callId);
  }

  findCallByParticipant(userId: string): CallSession | undefined {
    for (const call of this.activeCalls.values()) {
      if (call.participants.includes(userId)) {
        return call;
      }
    }
    return undefined;
  }

  private requireCall(callId: string, userId: string): CallSession {
    if (!callId || !callId.trim()) {
      throw new CallDomainError('INVALID_CALL_ID', 'Call ID is required.');
    }

    const call = this.activeCalls.get(callId);
    if (!call) {
      throw new CallDomainError(
        'CALL_NOT_FOUND',
        `Call "${callId}" does not exist or has already ended.`,
        callId,
      );
    }

    if (!call.participants.includes(userId)) {
      throw new CallDomainError(
        'NOT_A_PARTICIPANT',
        `User "${userId}" is not a participant in call "${callId}".`,
        call.callId,
        call.callerId,
        call.calleeId,
      );
    }

    return call;
  }

  private cleanupCall(call: CallSession): void {
    this.activeCalls.delete(call.callId);
    for (const participantId of call.participants) {
      const user = this.usersService.getUserById(participantId);
      if (user?.activeCallId === call.callId) {
        this.usersService.setActiveCall(participantId, null);
      }
    }
  }
}
