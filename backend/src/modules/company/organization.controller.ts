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
import { OrganizationService } from './organization.service';

@Controller('companies/:companyId/organization')
export class OrganizationController {
  constructor(private readonly organization: OrganizationService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  read(
    @Headers('authorization') auth: string,
    @Param('companyId') company: string,
    @Query('scope') scope?: string,
  ) {
    return this.organization.read(auth, company, scope === 'tasks');
  }

  @Post('subcategories')
  createSubcategory(
    @Headers('authorization') auth: string,
    @Param('companyId') company: string,
    @Body() body: Parameters<OrganizationService['saveSubcategory']>[2],
  ) {
    return this.organization.saveSubcategory(auth, company, body);
  }

  @Patch('subcategories/:subcategoryId')
  updateSubcategory(
    @Headers('authorization') auth: string,
    @Param('companyId') company: string,
    @Param('subcategoryId') subcategory: string,
    @Body() body: Parameters<OrganizationService['saveSubcategory']>[2],
  ) {
    return this.organization.saveSubcategory(auth, company, body, subcategory);
  }

  @Post('subcategories/:subcategoryId/departments')
  createSubcategoryDepartment(
    @Headers('authorization') auth: string,
    @Param('companyId') company: string,
    @Param('subcategoryId') subcategory: string,
    @Body() body: Parameters<OrganizationService['saveDepartment']>[2],
  ) {
    return this.organization.saveDepartment(
      auth,
      company,
      body,
      undefined,
      subcategory,
    );
  }

  @Patch('subcategories/:subcategoryId/departments/:departmentId')
  updateSubcategoryDepartment(
    @Headers('authorization') auth: string,
    @Param('companyId') company: string,
    @Param('subcategoryId') subcategory: string,
    @Param('departmentId') department: string,
    @Body() body: Parameters<OrganizationService['saveDepartment']>[2],
  ) {
    return this.organization.saveDepartment(
      auth,
      company,
      body,
      department,
      subcategory,
    );
  }

  @Post('departments')
  createCompanyDepartment(
    @Headers('authorization') auth: string,
    @Param('companyId') company: string,
    @Body() body: Parameters<OrganizationService['saveDepartment']>[2],
  ) {
    return this.organization.saveDepartment(auth, company, body);
  }

  @Patch('departments/:departmentId')
  updateCompanyDepartment(
    @Headers('authorization') auth: string,
    @Param('companyId') company: string,
    @Param('departmentId') department: string,
    @Body() body: Parameters<OrganizationService['saveDepartment']>[2],
  ) {
    return this.organization.saveDepartment(auth, company, body, department);
  }

  @Post('employees/:employeeId/memberships')
  shareEmployee(
    @Headers('authorization') auth: string,
    @Param('companyId') company: string,
    @Param('employeeId') employee: string,
    @Body() body?: { companyId?: unknown; supervisedDepartmentIds?: unknown },
  ) {
    return this.organization.shareEmployee(
      auth,
      company,
      employee,
      body?.companyId,
      body?.supervisedDepartmentIds,
    );
  }
}
