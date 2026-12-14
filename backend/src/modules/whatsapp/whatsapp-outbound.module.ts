import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module';
import { MetaWhatsappClient } from './meta-whatsapp.client';
import { SupervisorAssignmentNotifications } from './supervisor-assignment-notifications.service';
import { EmployeeAssignmentNotifications } from './employee-assignment-notifications.service';

@Module({
  imports: [CoreModule],
  providers: [
    MetaWhatsappClient,
    SupervisorAssignmentNotifications,
    EmployeeAssignmentNotifications,
  ],
  exports: [
    MetaWhatsappClient,
    SupervisorAssignmentNotifications,
    EmployeeAssignmentNotifications,
  ],
})
export class WhatsAppOutboundModule {}
