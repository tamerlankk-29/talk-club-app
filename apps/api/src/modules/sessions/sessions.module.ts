import { Module } from '@nestjs/common';
import { MembershipsModule } from '../memberships/memberships.module';
import { SessionReadService } from './session-read.service';
import { AdminSessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

@Module({
  imports: [MembershipsModule],
  controllers: [AdminSessionsController],
  providers: [SessionsService, SessionReadService],
  exports: [SessionsService, SessionReadService],
})
export class SessionsModule {}
