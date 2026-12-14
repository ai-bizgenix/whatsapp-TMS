import {
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { type Actor, CoreService, listResult } from '../core/core.service';
import { isDrivePhotoLink } from '../google-drive/google-drive-photo-link';
import {
  parseDailyUpdateDate,
  readDailySubmissionReport,
} from '../task/task-daily-update';
import { dailySummary, type DailyReportQuery } from './daily-summary';
import {
  parseDailyTaskReportCode,
  parseDailyTaskReportDate,
  readDailyTaskReportData,
  resolveDailyTaskReportScope,
  type DailyTaskReportScope,
} from './daily-task-report-data';
import { renderDailyTaskReportPdf } from './daily-task-report-pdf';
import { reportPhotoUrl } from './report-photo.controller';

function reportPhotoOrigin(): URL | undefined {
  try {
    const url = new URL(process.env.REPORT_PHOTO_ORIGIN?.trim() ?? '');
    const isLocalHttp =
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (
      (url.protocol === 'https:' || isLocalHttp) &&
      url.pathname === '/' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    )
      return url;
  } catch {
    // Treat missing and invalid settings consistently.
  }
  return undefined;
}

@Injectable()
export class ReportService {
  constructor(private readonly core: CoreService) {}

  async getDailyTaskReport(auth: string, code: unknown, date: unknown) {
    return this.generateDailyTaskReport(
      await this.core.actor(auth),
      code,
      date,
    );
  }

  async generateDailyTaskReport(
    actor: Actor,
    code: unknown,
    date: unknown,
    expectedScope?: Pick<DailyTaskReportScope, 'companyId' | 'shopId'>,
  ) {
    this.core.requireOwner(actor);
    const reportCode = parseDailyTaskReportCode(code);
    const reportDate = parseDailyTaskReportDate(date);
    const database = await this.core.db();
    const report = await database.transaction('REPEATABLE READ', async (db) => {
      const allowedCompanyIds = await this.core.membershipIds(db, actor);
      const scope = await resolveDailyTaskReportScope(
        db,
        reportCode,
        allowedCompanyIds,
      );
      if (
        !scope ||
        (expectedScope &&
          (scope.companyId !== expectedScope.companyId ||
            scope.shopId !== expectedScope.shopId))
      )
        throw new ForbiddenException('Report scope is unavailable.');
      return readDailyTaskReportData(db, scope, reportDate);
    });
    const photoOrigin = reportPhotoOrigin();
    const pdf = await renderDailyTaskReportPdf(
      report,
      (taskId, updateId, driveFallback) => {
        if (photoOrigin)
          return reportPhotoUrl(
            photoOrigin,
            report.companyId,
            taskId,
            updateId,
          );
        if (isDrivePhotoLink(driveFallback)) return driveFallback;
        throw new ServiceUnavailableException(
          'Report photo links are unavailable.',
        );
      },
    );
    return {
      pdf,
      filename: `tms-daily-task-report-${reportCode}-${reportDate}.pdf`,
    };
  }

  async getDailySummary(
    auth: string,
    companyId: string,
    query: DailyReportQuery = {},
  ) {
    const actor = await this.core.actor(auth);
    return this.core.scoped(actor, companyId, true, async (db, scope) => {
      const submissionDate = parseDailyUpdateDate(query.submissionDate);
      const summary = await dailySummary(db, scope.companyId, query);
      return {
        ...summary,
        ...(submissionDate && {
          dailySubmissions: await readDailySubmissionReport(
            db,
            scope.companyId,
            submissionDate,
          ),
        }),
        companyId: scope.companyId,
        companyName: scope.companyName,
        generatedAt: new Date().toISOString(),
      };
    });
  }

  async getNotificationLogs(
    auth: string,
    companyId: string,
    query: { page?: string; perPage?: string },
  ) {
    const actor = await this.core.actor(auth);
    if (actor.role === 'SUPERVISOR') throw new ForbiddenException();
    return this.core.scoped(actor, companyId, false, async (db, scope) => {
      const rows = await db.query(
        `SELECT id, kind AS category, kind AS message, direction, state, delivery_status AS "deliveryStatus", 'WHATSAPP' AS channel,
          created_at AS "createdAt", ARRAY[]::text[] AS "recipientRoles",
          CASE WHEN delivery_status = 'FAILED' OR state IN ('FAILED', 'REJECTED') THEN 'FAILED'
            WHEN delivery_status IN ('SENT', 'DELIVERED', 'READ') THEN 'SENT' ELSE NULL END AS status
        FROM public.whatsapp_messages
        WHERE company_id = $1 AND ($2::uuid IS NULL OR employee_id = $2) ORDER BY created_at DESC, id`,
        [scope.companyId, scope.employeeId],
      );
      return listResult(rows, {
        page: query.page ?? '1',
        perPage: query.perPage ?? '25',
      });
    });
  }
}
