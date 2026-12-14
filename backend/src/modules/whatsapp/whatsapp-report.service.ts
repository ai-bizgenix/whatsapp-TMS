import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { type Actor, CoreService } from '../core/core.service';
import {
  type DailyTaskReportCode,
  type DailyTaskReportScope,
  resolveDailyTaskReportScope,
} from '../report/daily-task-report-data';
import { ReportService } from '../report/report.service';
import { MetaWhatsappClient, type SendResult } from './meta-whatsapp.client';
import { customerServiceWindowMs } from './notification-window-tracker';
import type { WhatsAppInboundText } from './whatsapp-command-router.service';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';
import { dashboardDay } from './whatsapp-dashboard.service';
import {
  beginReportDocumentSend,
  claimReportDelivery,
  finishReportDelivery,
  recordReportMedia,
  type ReportDeliveryClaim,
} from './whatsapp-report-ledger';

type Database = Awaited<ReturnType<CoreService['db']>>;

const accessDenied = 'You are not authorized to request this report.';

function isAccessError(error: unknown): boolean {
  return (
    error instanceof ForbiddenException ||
    error instanceof UnauthorizedException ||
    error instanceof BadRequestException
  );
}

function canReply(event: WhatsAppInboundText): boolean {
  const age = Date.now() - event.timestamp;
  return (
    event.channel === process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() &&
    Number.isFinite(age) &&
    age >= -60_000 &&
    age < customerServiceWindowMs
  );
}

@Injectable()
export class WhatsAppReportService {
  private readonly logger = new Logger(WhatsAppReportService.name);

  constructor(
    private readonly core: CoreService,
    private readonly access: WhatsAppDashboardAccessService,
    private readonly reports: ReportService,
    private readonly meta: MetaWhatsappClient,
    private readonly replies: WhatsAppDashboardReplyService,
  ) {}

  async receive(event: WhatsAppInboundText, code: DailyTaskReportCode | null) {
    if (!canReply(event)) return;
    if (!code) {
      await this.replies.deliverText(
        event,
        'Use PSA REPORT, PDC REPORT, or AN REPORT.',
      );
      return;
    }

    const request = await this.reserve(event, code, dashboardDay().date);
    if (!request) return;
    const { database, actor, scope, claim } = request;
    const filename = `${code}_Daily_Report_${claim.reportDate}.pdf`;
    const reportName = `${code} Daily Report`;
    let pdf: Buffer;
    try {
      ({ pdf } = await this.reports.generateDailyTaskReport(
        actor,
        code,
        claim.reportDate,
        {
          companyId: scope.companyId,
          shopId: scope.shopId,
        },
      ));
    } catch (error) {
      const denied = isAccessError(error);
      if (!denied)
        this.logger.warn({ event: 'WhatsApp report generation failed', code });
      await this.finish(
        database,
        event,
        claim,
        {
          state: 'FAILED',
          code: denied
            ? 'REPORT_SCOPE_UNAVAILABLE'
            : 'REPORT_GENERATION_FAILED',
        },
        denied
          ? accessDenied
          : `${reportName} is unavailable. Please try again.`,
      );
      return;
    }

    try {
      await database.transaction((manager) =>
        this.requireReportAccess(manager, actor, scope, event.number),
      );
      if (!canReply(event)) {
        await this.finish(database, event, claim, {
          state: 'FAILED',
          code: 'REPORT_CHANNEL_OR_WINDOW_CHANGED',
        });
        return;
      }
      const upload = await this.meta.uploadPdf(pdf, filename).catch(() => ({
        state: 'UNCERTAIN' as const,
        code: 'META_TRANSPORT_ERROR',
      }));
      if (upload.state !== 'UPLOADED') {
        await this.finish(
          database,
          event,
          claim,
          {
            state: 'FAILED',
            code:
              upload.state === 'UNCERTAIN'
                ? 'REPORT_MEDIA_UPLOAD_UNCERTAIN'
                : 'REPORT_MEDIA_UPLOAD_FAILED',
          },
          `${reportName} could not be uploaded. Please try again.`,
        );
        return;
      }
      if (!(await recordReportMedia(database, claim, upload.mediaId))) return;

      const canSend = await database.transaction(async (manager) => {
        await this.requireReportAccess(manager, actor, scope, event.number);
        return (
          canReply(event) && (await beginReportDocumentSend(manager, claim))
        );
      });
      if (!canSend || !canReply(event)) {
        if (!canReply(event))
          await this.finish(database, event, claim, {
            state: 'FAILED',
            code: 'REPORT_CHANNEL_OR_WINDOW_CHANGED',
          });
        return;
      }

      const sent = await this.meta
        .sendDocument(
          event.number,
          upload.mediaId,
          filename,
          `${reportName} generated for ${claim.reportDate}.`,
        )
        .catch(() => ({
          state: 'UNCERTAIN' as const,
          code: 'META_TRANSPORT_ERROR',
        }));
      const errorReply =
        sent.state === 'SUBMITTED'
          ? undefined
          : sent.state === 'UNCERTAIN'
            ? `Could not confirm submission of ${reportName}.`
            : `${reportName} could not be sent. Please try again.`;
      await this.finish(database, event, claim, sent, errorReply);
    } catch (error) {
      if (!isAccessError(error)) throw error;
      await this.finish(
        database,
        event,
        claim,
        { state: 'FAILED', code: 'REPORT_SCOPE_UNAVAILABLE' },
        accessDenied,
      );
    }
  }

  private async reserve(
    event: WhatsAppInboundText,
    code: DailyTaskReportCode,
    reportDate: string,
  ) {
    try {
      const { actor, memberships } = await this.access.resolve(event.number);
      if (actor.role !== 'ADMIN') throw new ForbiddenException();
      const database = await this.core.db();
      return await database.transaction(async (manager) => {
        const scope = await resolveDailyTaskReportScope(
          manager,
          code,
          memberships.map(({ companyId }) => companyId),
        );
        if (!scope) throw new ForbiddenException();
        await this.requireReportAccess(manager, actor, scope, event.number);
        const claim = await claimReportDelivery(
          manager,
          event,
          {
            companyId: scope.companyId,
            shopId: scope.shopId,
            ownerUserId: actor.id,
            authVersion: actor.auth_version,
            code,
          },
          reportDate,
        );
        if (claim) return { database, actor, scope, claim };
      });
    } catch (error) {
      if (!isAccessError(error)) throw error;
      if (canReply(event)) await this.replies.deliverText(event, accessDenied);
    }
  }

  private async requireReportAccess(
    manager: EntityManager,
    actor: Actor,
    scope: DailyTaskReportScope,
    number: string,
  ) {
    const { companyId, companyName, code } = scope;
    await this.access.requireLockedBinding(
      manager,
      { companyId, companyName, employeeId: null },
      actor,
      number,
    );
    const resolved = await resolveDailyTaskReportScope(manager, code, [
      companyId,
    ]);
    if (!resolved || resolved.shopId !== scope.shopId)
      throw new ForbiddenException();
  }

  private async finish(
    database: Database,
    event: WhatsAppInboundText,
    claim: ReportDeliveryClaim,
    result: SendResult,
    reply?: string,
  ) {
    const finished = await finishReportDelivery(database, claim, result);
    if (finished && reply && canReply(event))
      await this.replies.deliverText(event, reply);
  }
}
