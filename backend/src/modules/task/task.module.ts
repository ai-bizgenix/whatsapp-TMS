import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module';
import { GoogleDriveModule } from '../google-drive/google-drive.module';
import { WhatsAppOutboundModule } from '../whatsapp/whatsapp-outbound.module';
import { TaskController } from './task.controller';
import { TaskDeletionNotificationsController } from './task-deletion-notifications.controller';
import { TaskDeletionNotifications } from './task-deletion-notifications';
import { TaskRecurrenceController } from './task-recurrence.controller';
import { TaskRecurrenceScheduler } from './task-recurrence-scheduler';
import { TaskRecurrenceService } from './task-recurrence.service';
import { TaskService } from './task.service';

@Module({
  imports: [CoreModule, WhatsAppOutboundModule, GoogleDriveModule],
  controllers: [
    TaskController,
    TaskDeletionNotificationsController,
    TaskRecurrenceController,
  ],
  providers: [
    TaskService,
    TaskDeletionNotifications,
    TaskRecurrenceService,
    TaskRecurrenceScheduler,
  ],
  exports: [TaskService],
})
export class TaskModule {}
