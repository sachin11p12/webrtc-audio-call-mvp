import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module';
import { CallsService } from './calls.service';

@Module({
  imports: [UsersModule],
  providers: [CallsService],
  exports: [CallsService],
})
export class CallsModule {}
