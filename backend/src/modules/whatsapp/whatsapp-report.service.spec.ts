import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Actor, CoreService } from '../core/core.service';
import type { DailyTaskReportCode } from '../report/daily-task-report-data';
import { resolveDailyTaskReportScope } from '../report/daily-task-report-data';
import type { ReportService } from '../report/report.service';
import type { MetaWhatsappClient } from './meta-whatsapp.client';
import type { WhatsAppInboundText } from './whatsapp-command-router.service';
import type { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import type { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';
import {
  beginReportDocumentSend,
  claimReportDelivery,
  finishReportDelivery,
  recordReportMedia,
} from './whatsapp-report-ledger';
import { WhatsAppReportService } from './whatsapp-report.service';

jest.mock('../../database/data-source', () => ({}));
jest.mock('../report/daily-task-report-data', () => ({
  resolveDailyTaskReportScope: jest.fn(),
}));
jest.mock('./whatsapp-report-ledger', () => ({
  beginReportDocumentSend: jest.fn(),
  claimReportDelivery: jest.fn(),
  finishReportDelivery: jest.fn(),
  recordReportMedia: jest.fn(),
}));

const resolveScope = jest.mocked(resolveDailyTaskReportScope);
const claimDelivery = jest.mocked(claimReportDelivery);
const recordMedia = jest.mocked(recordReportMedia);
const beginSend = jest.mocked(beginReportDocumentSend);
const finishDelivery = jest.mocked(finishReportDelivery);
const instant = new Date('2026-12-06T18:30:00Z');
const pdf = Buffer.from('%PDF-1.4 fixture');
const event: WhatsAppInboundText = {
  channel: '123456',
  messageId: 'wamid.report-fixture',
  number: '+15550000001',
  timestamp: instant.valueOf(),
  body: 'PSA REPORT',
};
const actor: Actor = {
  id: 'owner',
  role: 'ADMIN',
  display_name: 'Test Owner',
  email: 'owner@example.test',
  auth_version: 2,
};
const memberships = [
  { companyId: 'saree', companyName: 'Paras Saree Art', employeeId: null },
  { companyId: 'estate', companyName: 'Paras Real Estate', employeeId: null },
];
const scopeFor = (code: DailyTaskReportCode) => ({
  code,
  ...memberships[code === 'AN' ? 1 : 0],
  shopId: code === 'AN' ? null : code.toLowerCase(),
});

const output = { state: 'SUBMITTED', messageId: 'wamid.submitted' } as const;
const media = { state: 'UPLOADED', mediaId: '9876' } as const;

describe('WhatsAppReportService', () => {
  const environment = process.env;
  const manager = { query: jest.fn() };
  let transactionDepth = 0;
  const database = {
    transaction: jest.fn(
      async (work: (manager: unknown) => Promise<unknown>) => {
        transactionDepth++;
        try {
          return await work(manager);
        } finally {
          transactionDepth--;
        }
      },
    ),
  };
  const core = { db: jest.fn(async () => database) };
  const access = { resolve: jest.fn(), requireLockedBinding: jest.fn() };
  const reports = { generateDailyTaskReport: jest.fn() };
  const meta = { uploadPdf: jest.fn(), sendDocument: jest.fn() };
  const replies = { deliverText: jest.fn() };
  const service = new WhatsAppReportService(
    core as unknown as CoreService,
    access as unknown as WhatsAppDashboardAccessService,
    reports as unknown as ReportService,
    meta as unknown as MetaWhatsappClient,
    replies as unknown as WhatsAppDashboardReplyService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(instant);
    process.env = { ...environment, WHATSAPP_PHONE_NUMBER_ID: event.channel };
    access.resolve.mockReset().mockResolvedValue({ actor, memberships });
    access.requireLockedBinding.mockReset().mockResolvedValue(undefined);
    reports.generateDailyTaskReport.mockReset().mockResolvedValue({ pdf });
    resolveScope.mockReset().mockImplementation(async (_db, code, allowed) => {
      const scope = scopeFor(code);
      return allowed.includes(scope.companyId) ? scope : undefined;
    });
    claimDelivery
      .mockReset()
      .mockImplementation(async (_db, _event, scope, reportDate) => ({
        companyId: scope.companyId,
        id: 'outbound',
        token: 'lease',
        reportDate,
      }));
    recordMedia.mockReset().mockResolvedValue(true);
    beginSend.mockReset().mockResolvedValue(true);
    finishDelivery.mockReset().mockResolvedValue(true);
    meta.uploadPdf.mockReset().mockImplementation(async () => {
      expect(transactionDepth).toBe(0);
      return media;
    });
    meta.sendDocument.mockReset().mockImplementation(async () => {
      expect(transactionDepth).toBe(0);
      return output;
    });
  });

  afterEach(() => {
    process.env = environment;
    jest.useRealTimers();
  });

  it.each(['PSA', 'PDC', 'AN'] as const)(
    'submits %s in one captioned document for its exact scope and Kolkata date',
    async (code) => {
      await service.receive(event, code);
      const scope = scopeFor(code);
      const date = '2026-12-07';
      const filename = `${code}_Daily_Report_${date}.pdf`;
      const claim = {
        companyId: scope.companyId,
        id: 'outbound',
        token: 'lease',
        reportDate: date,
      };
      expect(access.resolve).toHaveBeenCalledWith(event.number);
      expect(claimDelivery).toHaveBeenCalledWith(
        manager,
        event,
        {
          companyId: scope.companyId,
          shopId: scope.shopId,
          ownerUserId: actor.id,
          authVersion: actor.auth_version,
          code,
        },
        date,
      );
      expect(reports.generateDailyTaskReport).toHaveBeenCalledWith(
        actor,
        code,
        date,
        {
          companyId: scope.companyId,
          shopId: scope.shopId,
        },
      );
      expect(meta.uploadPdf).toHaveBeenCalledWith(pdf, filename);
      expect(recordMedia).toHaveBeenCalledWith(database, claim, media.mediaId);
      expect(beginSend).toHaveBeenCalledWith(manager, claim);
      expect(meta.sendDocument).toHaveBeenCalledTimes(1);
      expect(meta.sendDocument).toHaveBeenCalledWith(
        event.number,
        media.mediaId,
        filename,
        `${code} Daily Report generated for ${date}.`,
      );
      expect(finishDelivery).toHaveBeenCalledWith(database, claim, output);
      expect(replies.deliverText).not.toHaveBeenCalled();
    },
  );

  it('uses the persisted original date on a replay after midnight', async () => {
    claimDelivery.mockResolvedValueOnce({
      companyId: 'saree',
      id: 'outbound',
      token: 'lease',
      reportDate: '2026-12-06',
    });
    await service.receive(event, 'PSA');
    expect(reports.generateDailyTaskReport).toHaveBeenCalledWith(
      actor,
      'PSA',
      '2026-12-06',
      expect.anything(),
    );
    expect(meta.sendDocument).toHaveBeenCalledWith(
      event.number,
      media.mediaId,
      'PSA_Daily_Report_2026-12-06.pdf',
      'PSA Daily Report generated for 2026-12-06.',
    );
  });

  it('rejects invalid report codes without inspecting or rendering a scope', async () => {
    await service.receive(event, null);
    expect(access.resolve).not.toHaveBeenCalled();
    expect(reports.generateDailyTaskReport).not.toHaveBeenCalled();
    expect(replies.deliverText).toHaveBeenCalledWith(
      event,
      expect.stringContaining('PSA REPORT'),
    );
  });

  it('rejects an unregistered sender before generating a report', async () => {
    access.resolve.mockRejectedValueOnce(new ForbiddenException());
    await service.receive(event, 'PSA');
    expect(claimDelivery).not.toHaveBeenCalled();
    expect(reports.generateDailyTaskReport).not.toHaveBeenCalled();
    expect(replies.deliverText).toHaveBeenCalledWith(
      event,
      expect.stringContaining('not authorized'),
    );
  });

  it('requires the Admin role and a membership in the requested company', async () => {
    access.resolve.mockResolvedValueOnce({
      actor: { ...actor, role: 'SUPERVISOR' },
      memberships,
    });
    access.resolve.mockResolvedValueOnce({
      actor,
      memberships: [memberships[1]],
    });
    await service.receive(event, 'PSA');
    await service.receive(event, 'PSA');
    expect(claimDelivery).not.toHaveBeenCalled();
    expect(reports.generateDailyTaskReport).not.toHaveBeenCalled();
    expect(meta.uploadPdf).not.toHaveBeenCalled();
    expect(replies.deliverText).toHaveBeenCalledTimes(2);
  });

  it('does not render or reply twice when no delivery lease is acquired', async () => {
    claimDelivery.mockResolvedValueOnce(undefined);
    await service.receive(event, 'PSA');
    expect(reports.generateDailyTaskReport).not.toHaveBeenCalled();
    expect(meta.sendDocument).not.toHaveBeenCalled();
    expect(replies.deliverText).not.toHaveBeenCalled();
  });

  it('reports an unavailable PDF without contacting the media provider', async () => {
    reports.generateDailyTaskReport.mockRejectedValueOnce(
      new ServiceUnavailableException(),
    );
    await service.receive(event, 'PSA');
    expect(meta.uploadPdf).not.toHaveBeenCalled();
    expect(finishDelivery).toHaveBeenCalledWith(database, expect.anything(), {
      state: 'FAILED',
      code: 'REPORT_GENERATION_FAILED',
    });
    expect(replies.deliverText).toHaveBeenCalledWith(
      event,
      expect.stringContaining('unavailable'),
    );
  });

  it('does not send a document when membership is revoked after media upload', async () => {
    access.requireLockedBinding
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new ForbiddenException());
    await service.receive(event, 'PDC');
    expect(meta.uploadPdf).toHaveBeenCalledTimes(1);
    expect(beginSend).not.toHaveBeenCalled();
    expect(meta.sendDocument).not.toHaveBeenCalled();
    expect(finishDelivery).toHaveBeenCalledWith(database, expect.anything(), {
      state: 'FAILED',
      code: 'REPORT_SCOPE_UNAVAILABLE',
    });
  });

  it.each(['FAILED', 'UNCERTAIN'] as const)(
    'stops before sending if the upload outcome is %s',
    async (state) => {
      meta.uploadPdf.mockResolvedValueOnce({ state, code: 'META_FIXTURE' });
      await service.receive(event, 'PSA');
      expect(recordMedia).not.toHaveBeenCalled();
      expect(meta.sendDocument).not.toHaveBeenCalled();
      expect(finishDelivery).toHaveBeenCalledWith(database, expect.anything(), {
        state: 'FAILED',
        code: `REPORT_MEDIA_UPLOAD_${state}`,
      });
      expect(replies.deliverText).toHaveBeenCalledWith(
        event,
        expect.stringContaining('could not be uploaded'),
      );
    },
  );

  it.each(['FAILED', 'UNCERTAIN'] as const)(
    'records %s document submission and replies once without resending',
    async (state) => {
      const sent = { state, code: 'META_FIXTURE' };
      meta.sendDocument.mockResolvedValueOnce(sent);
      await service.receive(event, 'AN');
      claimDelivery.mockResolvedValueOnce(undefined);
      await service.receive(event, 'AN');
      expect(meta.sendDocument).toHaveBeenCalledTimes(1);
      expect(finishDelivery).toHaveBeenCalledWith(
        database,
        expect.anything(),
        sent,
      );
      expect(replies.deliverText).toHaveBeenCalledTimes(1);
      expect(replies.deliverText).toHaveBeenCalledWith(
        event,
        state === 'UNCERTAIN'
          ? 'Could not confirm submission of AN Daily Report.'
          : 'AN Daily Report could not be sent. Please try again.',
      );
    },
  );

  it('does not send if the upload outlasts the reply window', async () => {
    meta.uploadPdf.mockImplementationOnce(async () => {
      jest.setSystemTime(instant.valueOf() + 24 * 60 * 60_000);
      return media;
    });
    await service.receive(event, 'PSA');
    expect(beginSend).not.toHaveBeenCalled();
    expect(meta.sendDocument).not.toHaveBeenCalled();
    expect(replies.deliverText).not.toHaveBeenCalled();
  });
});
