import {
  Controller,
  Get,
  Header,
  Headers,
  Param,
  Query,
  StreamableFile,
} from '@nestjs/common';
import type { DailyReportQuery } from './daily-summary';
import { ReportService } from './report.service';
@Controller('reports')
export class ReportController {
  constructor(private readonly reports: ReportService) {}

  @Get('daily-task-report/:code')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async taskReport(
    @Headers('authorization') auth: string,
    @Param('code') code: string,
    @Query('date') date: unknown,
  ) {
    const { pdf, filename } = await this.reports.getDailyTaskReport(
      auth,
      code,
      date,
    );
    return new StreamableFile(pdf, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
      length: pdf.length,
    });
  }

  @Get('daily-summary')
  @Header('Cache-Control', 'private, no-store')
  summary(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') companyId: string,
    @Query() query: DailyReportQuery,
  ) {
    return this.reports.getDailySummary(auth, companyId, query);
  }
  @Get('notification-logs')
  activity(
    @Headers('authorization') auth: string,
    @Headers('x-company-id') companyId: string,
    @Query() query: { page?: string; perPage?: string },
  ) {
    return this.reports.getNotificationLogs(auth, companyId, query);
  }
}
