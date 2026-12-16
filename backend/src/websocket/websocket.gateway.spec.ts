import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { io, Socket } from 'socket.io-client';
import { AppModule } from '../app.module';

function waitForEvent<T>(socket: Socket, event: string, timeoutMs = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for event "${event}"`));
    }, timeoutMs);

    const handler = (data: T) => {
      clearTimeout(timer);
      resolve(data);
    };

    socket.once(event, handler);
  });
}

describe('WebsocketGateway Signaling Flow (Integration)', () => {
  let app: INestApplication;
  let baseUrl: string;
  const clients: Socket[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === 'string' ? 3000 : address.port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(() => {
    while (clients.length > 0) {
      const sock = clients.pop();
      if (sock?.connected) {
        sock.disconnect();
      }
    }
  });

  afterAll(async () => {
    await app.close();
  });

  async function connectAndRegister(userId: string): Promise<Socket> {
    const socket = io(baseUrl, { transports: ['websocket'], forceNew: true });
    clients.push(socket);
    await waitForEvent(socket, 'connect');
    const regPromise = waitForEvent<{ userId: string }>(socket, 'user:registered');
    socket.emit('user:register', { userId });
    const reg = await regPromise;
    expect(reg.userId).toBe(userId);
    return socket;
  }

  it('completes full call lifecycle: initiate, accept, offer, answer, ice, hangup', async () => {
    const sachin = await connectAndRegister('sachin');
    const rahul = await connectAndRegister('rahul');

    const outgoingP = waitForEvent<any>(sachin, 'call:outgoing');
    const incomingP = waitForEvent<any>(rahul, 'call:incoming');
    sachin.emit('call:initiate', { targetUserId: 'rahul' });

    const [outgoing, incoming] = await Promise.all([outgoingP, incomingP]);
    expect(outgoing.callId).toBeTruthy();
    expect(outgoing.callId).toBe(incoming.callId);
    expect(incoming.callerId).toBe('sachin');
    expect(incoming.calleeId).toBe('rahul');

    const callId = outgoing.callId;

    const acceptedP = waitForEvent<any>(sachin, 'call:accepted');
    rahul.emit('call:accept', { callId });
    const accepted = await acceptedP;
    expect(accepted.callId).toBe(callId);
    expect(accepted.status).toBe('accepted');

    const offerP = waitForEvent<any>(rahul, 'call:offer');
    sachin.emit('call:offer', {
      callId,
      offer: { type: 'offer', sdp: 'v=0\r\nfake-offer' },
    });
    const offerEvt = await offerP;
    expect(offerEvt.offer.sdp).toBe('v=0\r\nfake-offer');
    expect(offerEvt.fromUserId).toBe('sachin');

    const answerP = waitForEvent<any>(sachin, 'call:answer');
    rahul.emit('call:answer', {
      callId,
      answer: { type: 'answer', sdp: 'v=0\r\nfake-answer' },
    });
    const answerEvt = await answerP;
    expect(answerEvt.answer.sdp).toBe('v=0\r\nfake-answer');
    expect(answerEvt.fromUserId).toBe('rahul');

    const iceP = waitForEvent<any>(rahul, 'call:ice-candidate');
    sachin.emit('call:ice-candidate', {
      callId,
      candidate: { candidate: 'candidate:1 1 udp 2113937151 127.0.0.1 5000 typ host' },
    });
    const iceEvt = await iceP;
    expect(iceEvt.candidate.candidate).toContain('candidate:1');

    const endedP = waitForEvent<any>(sachin, 'call:ended');
    rahul.emit('call:hangup', { callId });
    const ended = await endedP;
    expect(ended.callId).toBe(callId);
    expect(ended.reason).toBe('hangup');
  });

  it('handles call rejection and releases both users for new calls', async () => {
    const sachin = await connectAndRegister('sachin');
    const rahul = await connectAndRegister('rahul');

    const incomingP = waitForEvent<any>(rahul, 'call:incoming');
    sachin.emit('call:initiate', { targetUserId: 'rahul' });
    const incoming = await incomingP;

    const rejectedP = waitForEvent<any>(sachin, 'call:rejected');
    rahul.emit('call:reject', { callId: incoming.callId });
    const rejected = await rejectedP;
    expect(rejected.reason).toBe('rejected');
    expect(rejected.rejectedBy).toBe('rahul');

    // Verify sachin can initiate another call after rejection
    const incoming2P = waitForEvent<any>(rahul, 'call:incoming');
    sachin.emit('call:initiate', { targetUserId: 'rahul' });
    const incoming2 = await incoming2P;
    expect(incoming2.callId).not.toBe(incoming.callId);
  });

  it('emits user:offline when calling an unregistered user', async () => {
    const sachin = await connectAndRegister('sachin');
    const offlineP = waitForEvent<any>(sachin, 'user:offline');
    sachin.emit('call:initiate', { targetUserId: 'nonexistent' });
    const offline = await offlineP;
    expect(offline.targetUserId).toBe('nonexistent');
  });

  it('prevents non-participants from sending signaling events and rejects busy calls', async () => {
    const sachin = await connectAndRegister('sachin');
    const rahul = await connectAndRegister('rahul');
    const eve = await connectAndRegister('eve');

    const incomingP = waitForEvent<any>(rahul, 'call:incoming');
    sachin.emit('call:initiate', { targetUserId: 'rahul' });
    const { callId } = await incomingP;

    const busyP = waitForEvent<any>(eve, 'call:error');
    eve.emit('call:initiate', { targetUserId: 'rahul' });
    const busyErr = await busyP;
    expect(busyErr.code).toBe('USER_BUSY');

    const hijackP = waitForEvent<any>(eve, 'call:error');
    eve.emit('call:hangup', { callId });
    const hijackErr = await hijackP;
    expect(hijackErr.code).toBe('NOT_A_PARTICIPANT');
  });

  it('cleans up call and notifies peer when a user disconnects mid-call', async () => {
    const sachin = await connectAndRegister('sachin');
    const rahul = await connectAndRegister('rahul');

    const incomingP = waitForEvent<any>(rahul, 'call:incoming');
    sachin.emit('call:initiate', { targetUserId: 'rahul' });
    const { callId } = await incomingP;

    const acceptedP = waitForEvent<any>(sachin, 'call:accepted');
    rahul.emit('call:accept', { callId });
    await acceptedP;

    const peerOfflineP = waitForEvent<any>(sachin, 'user:offline');
    const callEndedP = waitForEvent<any>(sachin, 'call:ended');
    rahul.disconnect();

    const [peerOffline, callEnded] = await Promise.all([peerOfflineP, callEndedP]);
    expect(peerOffline.userId).toBe('rahul');
    expect(callEnded.callId).toBe(callId);
    expect(callEnded.reason).toBe('disconnected');
  });
});
