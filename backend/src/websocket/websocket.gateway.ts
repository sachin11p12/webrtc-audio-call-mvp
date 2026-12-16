import { Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { CallDomainError, CallsService } from '../calls/calls.service';
import {
  CallActionDto,
  CallAnswerDto,
  CallAnswerEvent,
  CallErrorEvent,
  CallIceCandidateDto,
  CallIceCandidateEvent,
  CallInitiateDto,
  CallLifecycleEvent,
  CallOfferDto,
  CallOfferEvent,
  CallRecordingStatusDto,
  CallRecordingStatusEvent,
  CallSession,
  UserOfflineEvent,
  UserRegisterDto,
  UserRegisteredEvent,
  UsersListEvent,
} from '../calls/calls.types';
import { UserDomainError, UsersService } from '../users/users.service';

function resolveCorsOrigin(
  requestOrigin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void,
): void {
  const raw = process.env.CORS_ORIGIN;
  if (!raw || raw.trim() === '*' || !requestOrigin) {
    callback(null, true);
    return;
  }

  const allowed = raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  callback(null, allowed.includes(requestOrigin));
}

@WebSocketGateway({
  cors: {
    origin: resolveCorsOrigin,
    credentials: true,
  },
})
export class WebsocketGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  private server!: Server;

  private readonly logger = new Logger(WebsocketGateway.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly callsService: CallsService,
  ) {}

  afterInit(): void {
    this.logger.log('WebRTC Signaling WebSocketGateway initialized');
  }

  handleConnection(client: Socket): void {
    this.logger.log(`Client connected: socketId="${client.id}"`);
  }

  handleDisconnect(client: Socket): void {
    this.logger.log(`Client disconnecting: socketId="${client.id}"`);
    const user = this.usersService.unregisterBySocketId(client.id);
    if (!user) {
      return;
    }

    const endedCall = this.callsService.handleUserDisconnect(user.userId);
    if (endedCall) {
      const now = new Date().toISOString();
      const peerIds = endedCall.participants.filter((id) => id !== user.userId);

      for (const peerId of peerIds) {
        const offlinePayload: UserOfflineEvent = {
          callId: endedCall.callId,
          callerId: endedCall.callerId,
          calleeId: endedCall.calleeId,
          userId: user.userId,
          targetUserId: user.userId,
          message: `User "${user.userId}" disconnected during the call.`,
          timestamp: now,
        };
        this.server.to(this.getUserRoom(peerId)).emit('user:offline', offlinePayload);

        const endedPayload: CallLifecycleEvent = {
          callId: endedCall.callId,
          callerId: endedCall.callerId,
          calleeId: endedCall.calleeId,
          status: 'ended',
          endedBy: user.userId,
          reason: 'disconnected',
          timestamp: now,
        };
        this.server.to(this.getUserRoom(peerId)).emit('call:ended', endedPayload);
      }

      this.server.in(this.getCallRoom(endedCall.callId)).socketsLeave(
        this.getCallRoom(endedCall.callId),
      );
    }

    this.broadcastUsersList();
  }

  @SubscribeMessage('user:register')
  handleUserRegister(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: UserRegisterDto,
  ): void {
    try {
      if (!payload || typeof payload.userId !== 'string') {
        this.emitError(
          client,
          null,
          'INVALID_PAYLOAD',
          'Payload must include a string userId.',
        );
        return;
      }

      const previousUser = this.usersService.getUserBySocketId(client.id);
      const user = this.usersService.registerUser(payload.userId, client.id);

      if (previousUser && previousUser.userId !== user.userId) {
        client.leave(this.getUserRoom(previousUser.userId));
      }

      client.join(this.getUserRoom(user.userId));

      const response: UserRegisteredEvent = {
        callId: null,
        callerId: null,
        calleeId: null,
        userId: user.userId,
        socketId: client.id,
        timestamp: new Date().toISOString(),
      };
      client.emit('user:registered', response);
      this.broadcastUsersList();
    } catch (error) {
      this.handleGatewayError(client, error);
    }
  }

  @SubscribeMessage('call:initiate')
  async handleCallInitiate(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallInitiateDto,
  ): Promise<void> {
    try {
      const caller = this.requireRegisteredUser(client);
      if (!payload || typeof payload.targetUserId !== 'string') {
        this.emitError(
          client,
          caller.userId,
          'INVALID_PAYLOAD',
          'Payload must include a string targetUserId.',
        );
        return;
      }

      const call = this.callsService.createCall(
        caller.userId,
        payload.targetUserId,
      );

      await this.addCallMembersToRoom(call);

      const now = new Date().toISOString();
      const outgoingPayload: CallLifecycleEvent = {
        callId: call.callId,
        callerId: call.callerId,
        calleeId: call.calleeId,
        status: call.status,
        timestamp: now,
      };
      this.server
        .to(this.getUserRoom(call.callerId))
        .emit('call:outgoing', outgoingPayload);

      const incomingPayload: CallLifecycleEvent = {
        callId: call.callId,
        callerId: call.callerId,
        calleeId: call.calleeId,
        status: call.status,
        timestamp: now,
      };
      this.server
        .to(this.getUserRoom(call.calleeId))
        .emit('call:incoming', incomingPayload);

      this.broadcastUsersList();
    } catch (error) {
      if (error instanceof CallDomainError && error.code === 'USER_OFFLINE') {
        const offlinePayload: UserOfflineEvent = {
          callId: null,
          callerId: error.callerId,
          calleeId: error.calleeId,
          userId: error.calleeId ?? '',
          targetUserId: error.calleeId ?? '',
          message: error.message,
          timestamp: new Date().toISOString(),
        };
        client.emit('user:offline', offlinePayload);
        return;
      }
      this.handleGatewayError(client, error);
    }
  }

  @SubscribeMessage('call:accept')
  handleCallAccept(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallActionDto,
  ): void {
    try {
      const user = this.requireRegisteredUser(client);
      if (!payload || typeof payload.callId !== 'string') {
        this.emitError(
          client,
          user.userId,
          'INVALID_PAYLOAD',
          'Payload must include a string callId.',
        );
        return;
      }

      const call = this.callsService.acceptCall(payload.callId, user.userId);
      const acceptedPayload: CallLifecycleEvent = {
        callId: call.callId,
        callerId: call.callerId,
        calleeId: call.calleeId,
        status: call.status,
        timestamp: new Date().toISOString(),
      };

      this.server
        .to(this.getUserRoom(call.callerId))
        .emit('call:accepted', acceptedPayload);
    } catch (error) {
      this.handleGatewayError(client, error);
    }
  }

  @SubscribeMessage('call:reject')
  handleCallReject(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallActionDto,
  ): void {
    try {
      const user = this.requireRegisteredUser(client);
      if (!payload || typeof payload.callId !== 'string') {
        this.emitError(
          client,
          user.userId,
          'INVALID_PAYLOAD',
          'Payload must include a string callId.',
        );
        return;
      }

      const call = this.callsService.rejectCall(payload.callId, user.userId);
      const rejectedPayload: CallLifecycleEvent = {
        callId: call.callId,
        callerId: call.callerId,
        calleeId: call.calleeId,
        status: 'ended',
        rejectedBy: user.userId,
        reason: 'rejected',
        timestamp: new Date().toISOString(),
      };

      this.server
        .to(this.getUserRoom(call.callerId))
        .emit('call:rejected', rejectedPayload);

      this.server.in(this.getCallRoom(call.callId)).socketsLeave(
        this.getCallRoom(call.callId),
      );
      this.broadcastUsersList();
    } catch (error) {
      this.handleGatewayError(client, error);
    }
  }

  @SubscribeMessage('call:hangup')
  handleCallHangup(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallActionDto,
  ): void {
    try {
      const user = this.requireRegisteredUser(client);
      if (!payload || typeof payload.callId !== 'string') {
        this.emitError(
          client,
          user.userId,
          'INVALID_PAYLOAD',
          'Payload must include a string callId.',
        );
        return;
      }

      const call = this.callsService.endCall(payload.callId, user.userId);
      const endedPayload: CallLifecycleEvent = {
        callId: call.callId,
        callerId: call.callerId,
        calleeId: call.calleeId,
        status: 'ended',
        endedBy: user.userId,
        reason: call.endReason ?? 'hangup',
        timestamp: new Date().toISOString(),
      };

      const peerIds = call.participants.filter((id) => id !== user.userId);
      for (const peerId of peerIds) {
        this.server
          .to(this.getUserRoom(peerId))
          .emit('call:ended', endedPayload);
      }

      this.server.in(this.getCallRoom(call.callId)).socketsLeave(
        this.getCallRoom(call.callId),
      );
      this.broadcastUsersList();
    } catch (error) {
      this.handleGatewayError(client, error);
    }
  }

  @SubscribeMessage('users:list')
  handleUsersList(@ConnectedSocket() client: Socket): void {
    client.emit('users:list', this.buildUsersListEvent());
  }

  @SubscribeMessage('call:recording-status')
  handleCallRecordingStatus(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallRecordingStatusDto,
  ): void {
    try {
      const user = this.requireRegisteredUser(client);
      if (
        !payload ||
        typeof payload.callId !== 'string' ||
        typeof payload.isRecording !== 'boolean'
      ) {
        this.emitError(
          client,
          user.userId,
          'INVALID_PAYLOAD',
          'Payload must include callId and boolean isRecording.',
        );
        return;
      }

      const { call, recipientIds } = this.callsService.validateSignalingAccess(
        payload.callId,
        user.userId,
        'recording-status',
      );

      this.logger.log(
        `Recording status changed: callId="${call.callId}" user="${user.userId}" isRecording=${payload.isRecording}`,
      );

      const event: CallRecordingStatusEvent = {
        callId: call.callId,
        callerId: call.callerId,
        calleeId: call.calleeId,
        userId: user.userId,
        isRecording: payload.isRecording,
        timestamp: new Date().toISOString(),
      };

      for (const recipientId of recipientIds) {
        this.server
          .to(this.getUserRoom(recipientId))
          .emit('call:recording-status', event);
      }
    } catch (error) {
      this.handleGatewayError(client, error);
    }
  }

  @SubscribeMessage('call:offer')
  handleCallOffer(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallOfferDto,
  ): void {
    try {
      const user = this.requireRegisteredUser(client);
      if (
        !payload ||
        typeof payload.callId !== 'string' ||
        !payload.offer ||
        typeof payload.offer.type !== 'string' ||
        typeof payload.offer.sdp !== 'string'
      ) {
        this.emitError(
          client,
          user.userId,
          'INVALID_PAYLOAD',
          'Payload must include callId and a valid SDP offer.',
        );
        return;
      }

      const { call, recipientIds } = this.callsService.validateSignalingAccess(
        payload.callId,
        user.userId,
        'offer',
      );

      this.logger.log(
        `Forwarding SDP offer: callId="${call.callId}" from="${user.userId}"`,
      );

      const offerEvent: CallOfferEvent = {
        callId: call.callId,
        callerId: call.callerId,
        calleeId: call.calleeId,
        fromUserId: user.userId,
        offer: payload.offer,
        timestamp: new Date().toISOString(),
      };

      for (const recipientId of recipientIds) {
        this.server
          .to(this.getUserRoom(recipientId))
          .emit('call:offer', offerEvent);
      }
    } catch (error) {
      this.handleGatewayError(client, error);
    }
  }

  @SubscribeMessage('call:answer')
  handleCallAnswer(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallAnswerDto,
  ): void {
    try {
      const user = this.requireRegisteredUser(client);
      if (
        !payload ||
        typeof payload.callId !== 'string' ||
        !payload.answer ||
        typeof payload.answer.type !== 'string' ||
        typeof payload.answer.sdp !== 'string'
      ) {
        this.emitError(
          client,
          user.userId,
          'INVALID_PAYLOAD',
          'Payload must include callId and a valid SDP answer.',
        );
        return;
      }

      const { call, recipientIds } = this.callsService.validateSignalingAccess(
        payload.callId,
        user.userId,
        'answer',
      );

      this.logger.log(
        `Forwarding SDP answer: callId="${call.callId}" from="${user.userId}"`,
      );

      const answerEvent: CallAnswerEvent = {
        callId: call.callId,
        callerId: call.callerId,
        calleeId: call.calleeId,
        fromUserId: user.userId,
        answer: payload.answer,
        timestamp: new Date().toISOString(),
      };

      for (const recipientId of recipientIds) {
        this.server
          .to(this.getUserRoom(recipientId))
          .emit('call:answer', answerEvent);
      }
    } catch (error) {
      this.handleGatewayError(client, error);
    }
  }

  @SubscribeMessage('call:ice-candidate')
  handleIceCandidate(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallIceCandidateDto,
  ): void {
    try {
      const user = this.requireRegisteredUser(client);
      if (
        !payload ||
        typeof payload.callId !== 'string' ||
        !payload.candidate ||
        typeof payload.candidate.candidate !== 'string'
      ) {
        this.emitError(
          client,
          user.userId,
          'INVALID_PAYLOAD',
          'Payload must include callId and a valid ICE candidate object.',
        );
        return;
      }

      const { call, recipientIds } = this.callsService.validateSignalingAccess(
        payload.callId,
        user.userId,
        'ice-candidate',
      );

      this.logger.debug(
        `Forwarding ICE candidate: callId="${call.callId}" from="${user.userId}"`,
      );

      const iceEvent: CallIceCandidateEvent = {
        callId: call.callId,
        callerId: call.callerId,
        calleeId: call.calleeId,
        fromUserId: user.userId,
        candidate: payload.candidate,
        timestamp: new Date().toISOString(),
      };

      for (const recipientId of recipientIds) {
        this.server
          .to(this.getUserRoom(recipientId))
          .emit('call:ice-candidate', iceEvent);
      }
    } catch (error) {
      this.handleGatewayError(client, error);
    }
  }

  private requireRegisteredUser(client: Socket) {
    const user = this.usersService.getUserBySocketId(client.id);
    if (!user) {
      throw new UserDomainError(
        'USER_NOT_REGISTERED',
        'You must register a user ID before sending call events.',
      );
    }
    return user;
  }

  private async addCallMembersToRoom(call: CallSession): Promise<void> {
    const callRoom = this.getCallRoom(call.callId);
    for (const participantId of call.participants) {
      await this.server.in(this.getUserRoom(participantId)).socketsJoin(callRoom);
    }
  }

  private broadcastUsersList(): void {
    this.server.emit('users:list', this.buildUsersListEvent());
  }

  private buildUsersListEvent(): UsersListEvent {
    const users = this.usersService.getAllUsers().map((u) => ({
      userId: u.userId,
      available: u.activeCallId === null,
    }));
    return {
      callId: null,
      callerId: null,
      calleeId: null,
      users,
      timestamp: new Date().toISOString(),
    };
  }

  private getUserRoom(userId: string): string {
    return `user:${userId}`;
  }

  private getCallRoom(callId: string): string {
    return `call:${callId}`;
  }

  private handleGatewayError(client: Socket, error: unknown): void {
    const user = this.usersService.getUserBySocketId(client.id);
    if (error instanceof CallDomainError) {
      this.logger.warn(
        `CallDomainError [${error.code}] user="${user?.userId ?? 'unregistered'}" callId="${error.callId}": ${error.message}`,
      );
      this.emitError(
        client,
        user?.userId ?? null,
        error.code,
        error.message,
        error.callId,
        error.callerId,
        error.calleeId,
      );
      return;
    }

    if (error instanceof UserDomainError) {
      this.logger.warn(
        `UserDomainError [${error.code}] socket="${client.id}": ${error.message}`,
      );
      this.emitError(client, user?.userId ?? null, error.code, error.message);
      return;
    }

    const message =
      error instanceof Error ? error.message : 'Unexpected signaling error.';
    this.logger.error(`Unexpected gateway error: ${message}`);
    this.emitError(client, user?.userId ?? null, 'INTERNAL_ERROR', message);
  }

  private emitError(
    client: Socket,
    userId: string | null,
    code: string,
    message: string,
    callId: string | null = null,
    callerId: string | null = null,
    calleeId: string | null = null,
  ): void {
    const errorEvent: CallErrorEvent = {
      callId,
      callerId,
      calleeId,
      userId,
      code,
      message,
      timestamp: new Date().toISOString(),
    };
    client.emit('call:error', errorEvent);
  }
}
