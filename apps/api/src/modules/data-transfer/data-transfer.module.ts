import { Module } from '@nestjs/common';
import { MembershipsModule } from '../memberships/memberships.module';
import { ReportsModule } from '../reports/reports.module';
import { DataTransferController } from './data-transfer.controller';
import { DataTransferService } from './data-transfer.service';

@Module({
  imports: [ReportsModule, MembershipsModule],
  controllers: [DataTransferController],
  providers: [DataTransferService],
})
export class DataTransferModule {}
