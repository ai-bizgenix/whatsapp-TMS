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
import type { PageQuery } from '../core/database-page';
import {
  AssistanceService,
  type AssistanceInput,
  type TaskAssistanceQuery,
} from './assistance.service';

@Controller('assistance')
export class AssistanceController {
  constructor(private readonly assistance: AssistanceService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Headers('authorization') auth: string, @Query() query: PageQuery) {
    return this.assistance.list(auth, query);
  }

  @Get('notifications')
  @Header('Cache-Control', 'private, no-store')
  notifications(@Headers('authorization') auth: string) {
    return this.assistance.notifications(auth);
  }

  @Get('tasks/:taskId')
  @Header('Cache-Control', 'private, no-store')
  task(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string | undefined,
    @Param('taskId') task: string,
    @Query() query: TaskAssistanceQuery,
  ) {
    return this.assistance.task(auth, company, task, query);
  }

  @Post('tasks/:taskId')
  create(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string | undefined,
    @Param('taskId') task: string,
    @Body() body?: AssistanceInput,
  ) {
    return this.assistance.create(auth, company, task, body);
  }

  @Get(':conversationId')
  @Header('Cache-Control', 'private, no-store')
  detail(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string | undefined,
    @Param('conversationId') conversation: string,
    @Query() query: PageQuery,
  ) {
    return this.assistance.detail(auth, company, conversation, query);
  }

  @Post(':conversationId/messages')
  reply(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string | undefined,
    @Param('conversationId') conversation: string,
    @Body() body?: AssistanceInput,
  ) {
    return this.assistance.reply(auth, company, conversation, body);
  }

  @Patch(':conversationId/read')
  @HttpCode(204)
  markRead(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string | undefined,
    @Param('conversationId') conversation: string,
    @Body() body?: { messageId?: unknown },
  ) {
    return this.assistance.markRead(
      auth,
      company,
      conversation,
      body?.messageId,
    );
  }
}
