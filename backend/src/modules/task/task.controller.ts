import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Header,
  ServiceUnavailableException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { maxCompletionPhotoBytes } from './completion-photo';
import { TaskRecurrenceService } from './task-recurrence.service';
import { TaskService } from './task.service';

const TaskPhotoInterceptor = FileInterceptor('photo', {
  limits: {
    fileSize: maxCompletionPhotoBytes + 1,
    files: 1,
    fields: 5,
    fieldSize: 8192,
  },
});

@Controller('tasks')
export class TaskController {
  constructor(
    private readonly tasks: TaskService,
    @Optional() private readonly recurrences?: TaskRecurrenceService,
  ) {}

  @Get()
  list(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Query() filters: Parameters<TaskService['list']>[2],
  ) {
    return this.tasks.list(auth, company, filters);
  }

  @Get('report-people')
  @Header('Cache-Control', 'private, no-store')
  reportPeople(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
  ) {
    return this.tasks.reportPeople(auth, company);
  }

  @Get('assignees')
  @Header('Cache-Control', 'private, no-store')
  assigneeOptions(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Query() query: Parameters<TaskService['assigneeOptions']>[2],
  ) {
    return this.tasks.assigneeOptions(auth, company, query);
  }

  @Get('daily-update')
  @Header('Cache-Control', 'private, no-store')
  dailyUpdate(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Query('date') date: unknown,
  ) {
    return this.tasks.dailyUpdate(auth, company, date);
  }

  @Post('daily-update/submit')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  submitDailyUpdate(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Body() body: Parameters<TaskService['submitDailyUpdate']>[2],
  ) {
    return this.tasks.submitDailyUpdate(auth, company, body);
  }

  @Get('hierarchy')
  @Header('Cache-Control', 'private, no-store')
  hierarchy(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Query('date') date: unknown,
  ) {
    return this.tasks.hierarchy(auth, company, date);
  }

  @Get('hierarchy/items/:itemId/photo')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  hierarchyPhoto(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('itemId') itemId: string,
  ) {
    return this.tasks.hierarchyPhoto(auth, company, itemId);
  }

  @Get('hierarchy/events/:eventId/photo')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  hierarchyEventPhoto(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('eventId') eventId: string,
  ) {
    return this.tasks.hierarchyEventPhoto(auth, company, eventId);
  }

  @Post('hierarchy/updates')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @UseInterceptors(TaskPhotoInterceptor)
  hierarchyUpdate(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Body() body: unknown,
    @UploadedFile() photo?: Parameters<TaskService['hierarchyUpdate']>[3],
  ) {
    return this.tasks.hierarchyUpdate(auth, company, body, photo);
  }

  @Post('hierarchy/rejections')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  hierarchyRejection(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Body() body: unknown,
  ) {
    return this.tasks.hierarchyRejection(auth, company, body, false);
  }

  @Post('hierarchy/rejections/bulk')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  hierarchyBulkRejection(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Body() body: unknown,
  ) {
    return this.tasks.hierarchyRejection(auth, company, body, true);
  }

  @Post('hierarchy/report')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  hierarchyReport(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Body() body: unknown,
  ) {
    return this.tasks.hierarchyReport(auth, company, body);
  }

  @Get(':taskId')
  get(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('taskId') taskId: string,
  ) {
    return this.tasks.list(auth, company, {}, taskId);
  }

  @Get(':taskId/forward-candidates')
  @Header('Cache-Control', 'private, no-store')
  forwardCandidates(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('taskId') taskId: string,
    @Query('q') query: unknown,
    @Query('page') page: unknown,
    @Query('assignmentType') assignmentType?: unknown,
  ) {
    return assignmentType === undefined
      ? this.tasks.forwardCandidates(auth, company, taskId, query, page)
      : this.tasks.forwardCandidates(
          auth,
          company,
          taskId,
          query,
          page,
          assignmentType,
        );
  }

  @Get(':taskId/report-collectors')
  @Header('Cache-Control', 'private, no-store')
  reportCollectors(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('taskId') taskId: string,
    @Query() query: Parameters<TaskService['reportCollectors']>[3],
  ) {
    return this.tasks.reportCollectors(auth, company, taskId, query);
  }

  @Patch(':taskId/temporary-assignments/:assignmentId/report-collector')
  @Header('Cache-Control', 'private, no-store')
  changeReportCollector(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('taskId') taskId: string,
    @Param('assignmentId') assignmentId: string,
    @Body() body: Parameters<TaskService['changeReportCollector']>[4],
  ) {
    return this.tasks.changeReportCollector(
      auth,
      company,
      taskId,
      assignmentId,
      body,
    );
  }

  @Post(':taskId/forward')
  @HttpCode(200)
  forward(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('taskId') taskId: string,
    @Body() body: Parameters<TaskService['forward']>[3],
  ) {
    return this.tasks.forward(auth, company, taskId, body);
  }

  @Post()
  create(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Body()
    body: Parameters<TaskService['create']>[2] & {
      repeat?: unknown;
      requestId?: unknown;
    },
  ) {
    if (body?.repeat !== undefined) {
      if (!this.recurrences)
        throw new ServiceUnavailableException('Repeat Tasks are unavailable.');
      return this.recurrences.create(auth, company, body);
    }
    return this.tasks.create(auth, company, body);
  }

  @Patch(':taskId')
  update(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('taskId') taskId: string,
    @Body() body: Parameters<TaskService['update']>[3],
  ) {
    return this.tasks.update(auth, company, taskId, body);
  }

  @Delete(':taskId')
  @HttpCode(204)
  deleteTask(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('taskId') taskId: string,
  ) {
    return this.tasks.deleteTask(auth, company, taskId);
  }

  @Post(':taskId/progress')
  @UseInterceptors(TaskPhotoInterceptor)
  progress(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('taskId') taskId: string,
    @Body() body: Parameters<TaskService['progress']>[3],
    @UploadedFile() photo?: Parameters<TaskService['progress']>[4],
  ) {
    return this.tasks.progress(auth, company, taskId, body, photo);
  }

  @Post(':taskId/temporary-assignments/:assignmentId/progress')
  @UseInterceptors(TaskPhotoInterceptor)
  temporaryProgress(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('taskId') taskId: string,
    @Param('assignmentId') assignmentId: string,
    @Body() body: Parameters<TaskService['temporaryProgress']>[4],
    @UploadedFile() photo?: Parameters<TaskService['temporaryProgress']>[5],
  ) {
    return this.tasks.temporaryProgress(
      auth,
      company,
      taskId,
      assignmentId,
      body,
      photo,
    );
  }

  @Get(':taskId/updates')
  @Header('Cache-Control', 'private, no-store')
  updates(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('taskId') taskId: string,
    @Query() query: Parameters<TaskService['history']>[4],
  ) {
    return this.tasks.history(auth, company, taskId, 'progress', query);
  }

  @Get(':taskId/assignment-history')
  @Header('Cache-Control', 'private, no-store')
  assignmentHistory(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('taskId') taskId: string,
    @Query() query: Parameters<TaskService['history']>[4],
  ) {
    return this.tasks.history(auth, company, taskId, 'assignment', query);
  }

  @Get(':taskId/updates/:updateId/photo')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  photo(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('taskId') taskId: string,
    @Param('updateId') updateId: string,
  ) {
    return this.tasks.historyPhoto(auth, company, taskId, updateId);
  }
}
