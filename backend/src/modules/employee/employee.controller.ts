import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { EmployeeService } from './employee.service';

@Controller('employees')
export class EmployeeController {
  constructor(private readonly employees: EmployeeService) {}
  @Get()
  list(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Query() query: Parameters<EmployeeService['list']>[2],
  ) {
    return this.employees.list(auth, company, query);
  }
  @Get(':employeeId')
  get(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('employeeId') employeeId: string,
  ) {
    return this.employees.list(auth, company, {}, employeeId);
  }
  @Post()
  add(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Body() body: Parameters<EmployeeService['save']>[2],
  ) {
    return this.employees.save(auth, company, body);
  }
  @Patch(':employeeId')
  update(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') company: string,
    @Param('employeeId') employeeId: string,
    @Body() body: Parameters<EmployeeService['save']>[2],
  ) {
    return this.employees.save(auth, company, body, employeeId);
  }
}
