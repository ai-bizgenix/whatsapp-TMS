import { Controller, Get, Header, Headers } from '@nestjs/common';
import { DashboardService } from './dashboard.service';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('overview')
  @Header('Cache-Control', 'private, no-store')
  getOverview(
    @Headers('authorization') authorization: string,
    @Headers('x-company-id') companyId: string,
  ) {
    return this.dashboardService.getOverview(authorization, companyId);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  getDashboard(
    @Headers('authorization') authorization: string,
    @Headers('x-company-id') companyId: string,
  ) {
    return this.dashboardService.getDashboard(authorization, companyId);
  }

  @Get('workload')
  @Header('Cache-Control', 'private, no-store')
  getCompanyWorkload(
    @Headers('authorization') authorization: string,
    @Headers('x-company-id') companyId: string,
  ) {
    return this.dashboardService.getCompanyWorkload(authorization, companyId);
  }
}
