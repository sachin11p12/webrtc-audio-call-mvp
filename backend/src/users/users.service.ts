import { Injectable, Logger } from '@nestjs/common';

export interface ConnectedUser {
  userId: string;
  socketId: string;
  connectedAt: string;
  activeCallId: string | null;
}

export class UserDomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'UserDomainError';
  }
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);
  private readonly usersById = new Map<string, ConnectedUser>();
  private readonly userIdBySocketId = new Map<string, string>();

  /**
   * Registers a user ID with a Socket.IO connection.
   * Prevents duplicate active usernames across distinct sockets.
   */
  registerUser(rawUserId: string, socketId: string): ConnectedUser {
    const userId = rawUserId.trim();
    if (!userId) {
      throw new UserDomainError(
        'INVALID_USER_ID',
        'User ID must be a non-empty string.',
      );
    }

    const existingSocketUserId = this.userIdBySocketId.get(socketId);
    if (existingSocketUserId && existingSocketUserId !== userId) {
      const existingSocketUser = this.usersById.get(existingSocketUserId);
      if (existingSocketUser?.activeCallId) {
        throw new UserDomainError(
          'USER_IN_CALL',
          'Cannot switch user ID while participating in an active call.',
        );
      }
      this.usersById.delete(existingSocketUserId);
      this.userIdBySocketId.delete(socketId);
      this.logger.log(
        `Replaced previous registration "${existingSocketUserId}" on socket ${socketId}`,
      );
    }

    const existingUser = this.usersById.get(userId);
    if (existingUser && existingUser.socketId !== socketId) {
      throw new UserDomainError(
        'USER_ALREADY_CONNECTED',
        `User "${userId}" is already connected on another session.`,
      );
    }

    if (existingUser && existingUser.socketId === socketId) {
      return existingUser;
    }

    const connectedUser: ConnectedUser = {
      userId,
      socketId,
      connectedAt: new Date().toISOString(),
      activeCallId: null,
    };

    this.usersById.set(userId, connectedUser);
    this.userIdBySocketId.set(socketId, userId);

    this.logger.log(`User registered: userId="${userId}" socketId="${socketId}"`);
    return connectedUser;
  }

  /**
   * Removes a user registration when their socket disconnects.
   */
  unregisterBySocketId(socketId: string): ConnectedUser | null {
    const userId = this.userIdBySocketId.get(socketId);
    if (!userId) {
      return null;
    }

    const user = this.usersById.get(userId) ?? null;
    this.userIdBySocketId.delete(socketId);
    this.usersById.delete(userId);

    this.logger.log(
      `User unregistered: userId="${userId}" socketId="${socketId}"`,
    );
    return user;
  }

  getUserById(userId: string): ConnectedUser | undefined {
    return this.usersById.get(userId.trim());
  }

  getUserBySocketId(socketId: string): ConnectedUser | undefined {
    const userId = this.userIdBySocketId.get(socketId);
    if (!userId) {
      return undefined;
    }
    return this.usersById.get(userId);
  }

  isUserOnline(userId: string): boolean {
    return this.usersById.has(userId.trim());
  }

  isUserAvailable(userId: string): boolean {
    const user = this.getUserById(userId);
    return Boolean(user && user.activeCallId === null);
  }

  setActiveCall(userId: string, callId: string | null): void {
    const user = this.usersById.get(userId);
    if (!user) {
      return;
    }
    user.activeCallId = callId;
  }

  getAllUsers(): ConnectedUser[] {
    return Array.from(this.usersById.values());
  }
}
