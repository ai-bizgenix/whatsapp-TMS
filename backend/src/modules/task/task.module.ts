import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module';
import { GoogleDriveModule } from '../google-drive/google-drive.module';
import { WhatsAppOutboundModule } from '../whatsapp/whatsapp-outbound.module';
import { TaskController } from './task.controller';
import { TaskDeletionNotificationsController } from './task-deletion-notifications.controller';
import { TaskDeletionNotifications } from './task-deletion-notifications';
import { TaskReportingNotificationsController } from './task-reporting-notifications.controller';
import { TaskReportingNotifications } from './task-reporting-notifications';
import { TaskRecurrenceController } from './task-recurrence.controller';
import { TaskRecurrenceScheduler } from './task-recurrence-scheduler';
import { TaskRecurrenceService } from './task-recurrence.service';
import { TaskService } from './task.service';
import {
  TaskRescheduleController,
  TaskRescheduleNotificationsController,
} from './task-reschedule.controller';
import { TaskRescheduleScheduler } from './task-reschedule-scheduler';
import { TaskRescheduleService } from './task-reschedule.service';

@Module({
  imports: [CoreModule, WhatsAppOutboundModule, GoogleDriveModule],
  controllers: [
    // Register the static requests list before TaskController's GET :taskId.
    TaskRescheduleController,
    TaskRescheduleNotificationsController,
    TaskController,
    TaskDeletionNotificationsController,
    TaskReportingNotificationsController,
    TaskRecurrenceController,
  ],
  providers: [
    TaskRescheduleService,
    TaskRescheduleScheduler,
    TaskService,
    TaskDeletionNotifications,
    TaskReportingNotifications,
    TaskRecurrenceService,
    TaskRecurrenceScheduler,
  ],
  exports: [TaskService],
})
export class TaskModule {}
