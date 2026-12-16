import { Module } from '@nestjs/common';
import { CallsModule } from '../calls/calls.module';
import { UsersModule } from '../users/users.module';
import { WebsocketGateway } from './websocket.gateway';

@Module({
  imports: [UsersModule, CallsModule],
  providers: [WebsocketGateway],
})
export class WebsocketModule {}
