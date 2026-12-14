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
} from '@nestjs/common';
import { TaskRecurrenceService } from './task-recurrence.service';

@Controller('task-recurrences')
export class TaskRecurrenceController {
  constructor(private readonly recurrences: TaskRecurrenceService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
  ) {
    return this.recurrences.list(auth, company);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  get(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('id') id: string,
  ) {
    return this.recurrences.get(auth, company, id);
  }

  @Patch(':id')
  @Header('Cache-Control', 'private, no-store')
  update(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.recurrences.update(auth, company, id, body);
  }

  @Post(':id/pause')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  pause(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('id') id: string,
  ) {
    return this.recurrences.setActive(auth, company, id, false);
  }

  @Post(':id/resume')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  resume(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('id') id: string,
  ) {
    return this.recurrences.setActive(auth, company, id, true);
  }
}
