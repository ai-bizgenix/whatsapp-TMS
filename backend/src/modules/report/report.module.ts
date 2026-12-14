import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module';
import { TaskModule } from '../task/task.module';
import { ReportPhotoController } from './report-photo.controller';
import { ReportController } from './report.controller';
import { ReportService } from './report.service';

@Module({
  imports: [CoreModule, TaskModule],
  controllers: [ReportController, ReportPhotoController],
  providers: [ReportService],
  exports: [ReportService],
})
export class ReportModule {}
