export type CallStatus = 'ringing' | 'accepted' | 'connected' | 'ended';

export type CallEndReason =
  | 'hangup'
  | 'rejected'
  | 'cancelled'
  | 'disconnected'
  | 'failed';

export interface CallSession {
  callId: string;
  callerId: string;
  calleeId: string;
  participants: string[];
  status: CallStatus;
  createdAt: string;
  acceptedAt?: string;
  endedAt?: string;
  endReason?: CallEndReason;
}

export interface SessionDescriptionPayload {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback';
  sdp?: string;
}

export interface IceCandidatePayload {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

// Client -> Server payloads
export interface UserRegisterDto {
  userId: string;
}

export interface CallInitiateDto {
  targetUserId: string;
}

export interface CallActionDto {
  callId: string;
}

export interface CallOfferDto {
  callId: string;
  offer: SessionDescriptionPayload;
}

export interface CallAnswerDto {
  callId: string;
  answer: SessionDescriptionPayload;
}

export interface CallIceCandidateDto {
  callId: string;
  candidate: IceCandidatePayload;
}

// Server -> Client consistent event payloads
export interface BaseCallEventPayload {
  callId: string | null;
  callerId: string | null;
  calleeId: string | null;
  timestamp: string;
}

export interface UserRegisteredEvent extends BaseCallEventPayload {
  userId: string;
  socketId: string;
}

export interface CallLifecycleEvent extends BaseCallEventPayload {
  callId: string;
  callerId: string;
  calleeId: string;
  status: CallStatus;
  rejectedBy?: string;
  endedBy?: string;
  reason?: CallEndReason;
}

export interface CallOfferEvent extends BaseCallEventPayload {
  callId: string;
  callerId: string;
  calleeId: string;
  fromUserId: string;
  offer: SessionDescriptionPayload;
}

export interface CallAnswerEvent extends BaseCallEventPayload {
  callId: string;
  callerId: string;
  calleeId: string;
  fromUserId: string;
  answer: SessionDescriptionPayload;
}

export interface CallIceCandidateEvent extends BaseCallEventPayload {
  callId: string;
  callerId: string;
  calleeId: string;
  fromUserId: string;
  candidate: IceCandidatePayload;
}

export interface CallErrorEvent extends BaseCallEventPayload {
  userId: string | null;
  code: string;
  message: string;
}

export interface UserOfflineEvent extends BaseCallEventPayload {
  userId: string;
  targetUserId: string;
  message: string;
}

export interface OnlineUserItem {
  userId: string;
  available: boolean;
}

export interface UsersListEvent extends BaseCallEventPayload {
  users: OnlineUserItem[];
}

export interface CallRecordingStatusDto {
  callId: string;
  isRecording: boolean;
}

export interface CallRecordingStatusEvent extends BaseCallEventPayload {
  callId: string;
  callerId: string;
  calleeId: string;
  userId: string;
  isRecording: boolean;
}
