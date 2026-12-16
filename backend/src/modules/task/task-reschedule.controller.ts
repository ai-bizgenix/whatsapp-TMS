import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { TaskRescheduleService } from './task-reschedule.service';

@Controller('tasks')
export class TaskRescheduleController {
  constructor(private readonly requests: TaskRescheduleService) {}

  @Get('reschedule-requests')
  @Header('Cache-Control', 'private, no-store')
  list(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Query() query: Parameters<TaskRescheduleService['list']>[2],
  ) {
    return this.requests.list(auth, company, query);
  }

  @Post(':taskId/assignments/:assignmentId/reschedule-requests')
  create(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('taskId') taskId: string,
    @Param('assignmentId') assignmentId: string,
    @Body() body: unknown,
  ) {
    return this.requests.create(auth, company, taskId, assignmentId, body);
  }

  @Post('reschedule-requests/:requestId/decision')
  @HttpCode(200)
  decide(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('requestId') requestId: string,
    @Body() body: unknown,
  ) {
    return this.requests.decide(auth, company, requestId, body);
  }
}

@Controller('task-reschedule-notifications')
export class TaskRescheduleNotificationsController {
  constructor(private readonly requests: TaskRescheduleService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Headers('authorization') auth: string) {
    return this.requests.inbox(auth);
  }

  @Patch(':id/read')
  @Header('Cache-Control', 'private, no-store')
  markRead(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('id') id: string,
  ) {
    return this.requests.markRead(auth, company, id);
  }
}
