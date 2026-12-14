import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module';
import { ReportModule } from '../report/report.module';
import { TaskModule } from '../task/task.module';
import { WhatsAppController } from './whatsapp.controller';
import { WhatsAppOutboundModule } from './whatsapp-outbound.module';
import { WhatsAppNotificationWindowTracker } from './notification-window-tracker';
import { WhatsAppTaskService } from './whatsapp-task.service';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import { WhatsAppDashboardService } from './whatsapp-dashboard.service';
import { WhatsAppCommandRouterService } from './whatsapp-command-router.service';
import { WhatsAppDashboardMessageService } from './whatsapp-dashboard-message.service';
import { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';
import { WhatsAppDashboardSessionStore } from './whatsapp-dashboard-session.store';
import { WhatsAppDashboardNavigationViewService } from './whatsapp-dashboard-navigation-view.service';
import { WhatsAppDashboardNavigationService } from './whatsapp-dashboard-navigation.service';
import { WhatsAppSupervisorActionsService } from './whatsapp-supervisor-actions.service';
import { WhatsAppSupervisorWindowService } from './whatsapp-supervisor-window.service';
import { WhatsAppTaskShortcutScopeService } from './whatsapp-task-shortcut.scope.service';
import { WhatsAppTaskShortcutService } from './whatsapp-task-shortcut.service';
import { WhatsAppTaskShortcutExecutionService } from './whatsapp-task-shortcut-execution.service';
import { WhatsAppReportService } from './whatsapp-report.service';

@Module({
  imports: [CoreModule, TaskModule, WhatsAppOutboundModule, ReportModule],
  controllers: [WhatsAppController],
  providers: [
    WhatsAppTaskService,
    WhatsAppTaskShortcutScopeService,
    WhatsAppTaskShortcutService,
    WhatsAppTaskShortcutExecutionService,
    WhatsAppReportService,
    WhatsAppSupervisorActionsService,
    WhatsAppSupervisorWindowService,
    WhatsAppDashboardAccessService,
    WhatsAppDashboardService,
    WhatsAppCommandRouterService,
    WhatsAppDashboardMessageService,
    WhatsAppDashboardReplyService,
    WhatsAppDashboardSessionStore,
    WhatsAppDashboardNavigationViewService,
    WhatsAppDashboardNavigationService,
    {
      provide: WhatsAppNotificationWindowTracker,
      useFactory: () => new WhatsAppNotificationWindowTracker(),
    },
  ],
  exports: [WhatsAppDashboardService],
})
export class WhatsAppModule {}
