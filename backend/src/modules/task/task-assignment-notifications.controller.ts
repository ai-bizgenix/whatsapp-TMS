import { Controller, Get, Header, Headers, Param, Patch } from '@nestjs/common';
import { TaskAssignmentNotifications } from './task-assignment-notifications';

@Controller('task-assignment-notifications')
export class TaskAssignmentNotificationsController {
  constructor(private readonly notices: TaskAssignmentNotifications) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Headers('authorization') authorization: string) {
    return this.notices.list(authorization);
  }

  @Patch(':id/read')
  @Header('Cache-Control', 'private, no-store')
  markRead(
    @Headers('authorization') authorization: string,
    @Headers('x-company-id') companyId: string,
    @Param('id') notificationId: string,
  ) {
    return this.notices.markRead(authorization, companyId, notificationId);
  }
}
