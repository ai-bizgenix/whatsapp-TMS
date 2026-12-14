import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type { PageQuery } from '../core/database-page';
import type { TemporaryEmployeeListQuery } from './temporary-employees.dto';
import { TemporaryEmployeesService } from './temporary-employees.service';

@Controller('temporary-employees')
export class TemporaryEmployeesController {
  constructor(private readonly employees: TemporaryEmployeesService) {}

  @Post()
  create(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string | undefined,
    @Body() body: unknown,
  ) {
    return this.employees.create(auth, company, body);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string | undefined,
    @Query() query: TemporaryEmployeeListQuery,
  ) {
    return this.employees.list(auth, company, query);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  get(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string | undefined,
    @Param('id') employeeId: string,
  ) {
    return this.employees.get(auth, company, employeeId);
  }

  @Patch(':id')
  update(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string | undefined,
    @Param('id') employeeId: string,
    @Body() body: unknown,
  ) {
    return this.employees.update(auth, company, employeeId, body);
  }

  @Patch(':id/archive')
  archive(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string | undefined,
    @Param('id') employeeId: string,
  ) {
    return this.employees.setActive(auth, company, employeeId, false);
  }

  @Patch(':id/restore')
  restore(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string | undefined,
    @Param('id') employeeId: string,
  ) {
    return this.employees.setActive(auth, company, employeeId, true);
  }

  @Get(':id/tasks')
  @Header('Cache-Control', 'private, no-store')
  tasks(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string | undefined,
    @Param('id') employeeId: string,
    @Query() query: PageQuery,
  ) {
    return this.employees.taskHistory(auth, company, employeeId, query);
  }

  @Get(':id/tasks/:taskId/progress')
  @Header('Cache-Control', 'private, no-store')
  progress(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string | undefined,
    @Param('id') employeeId: string,
    @Param('taskId') taskId: string,
    @Query() query: PageQuery,
  ) {
    return this.employees.taskProgress(
      auth,
      company,
      employeeId,
      taskId,
      query,
    );
  }
}
