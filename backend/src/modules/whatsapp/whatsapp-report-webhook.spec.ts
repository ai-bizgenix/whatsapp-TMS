import { Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { Request } from 'express';
import { WhatsAppCommandRouterService } from './whatsapp-command-router.service';
import type { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import type { WhatsAppDashboardNavigationService } from './whatsapp-dashboard-navigation.service';
import type { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';
import type { WhatsAppDashboardService } from './whatsapp-dashboard.service';
import type { WhatsAppReportService } from './whatsapp-report.service';
import type { WhatsAppSupervisorActionsService } from './whatsapp-supervisor-actions.service';
import type { WhatsAppSupervisorWindowService } from './whatsapp-supervisor-window.service';
import type { WhatsAppTaskShortcutExecutionService } from './whatsapp-task-shortcut-execution.service';
import type { WhatsAppTaskService } from './whatsapp-task.service';
import { WhatsAppController } from './whatsapp.controller';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('signed WhatsApp Daily Task Report commands', () => {
  const environment = process.env;
  const channel = '123456';
  const secret = 'fixture-report-signature-secret';
  const receivedAt = Date.parse('2026-12-06T18:30:00Z');
  const event = {
    channel,
    messageId: 'wamid.report-request',
    number: '+919000000001',
    timestamp: receivedAt,
  };

  const tasks = { receive: jest.fn() };
  const shortcuts = { select: jest.fn(), receive: jest.fn() };
  const reports = { receive: jest.fn() };
  const access = { resolve: jest.fn() };
  const dashboardReplies = { deliver: jest.fn() };
  const navigation = { text: jest.fn(), interactive: jest.fn() };
  const forwarding = { receive: jest.fn() };
  const supervisorWindow = { record: jest.fn() };
  let controller: WhatsAppController;

  function deliver(
    message: Partial<{
      id: string;
      from: string;
      timestamp: string;
      type: string;
      text: { body: string };
      context: { id: string };
      interactive: { type: string; list_reply: { id: string } };
    }>,
    options: { channel?: string; signature?: string } = {},
  ) {
    const callback = {
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: options.channel ?? channel },
                messages: [
                  {
                    id: event.messageId,
                    from: event.number.slice(1),
                    timestamp: String(receivedAt / 1000),
                    ...message,
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const rawBody = Buffer.from(JSON.stringify(callback));
    const signature =
      options.signature ??
      `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
    return controller.receive(
      { rawBody } as Request & { rawBody: Buffer },
      signature,
      callback,
    );
  }

  function textMessage(body: string) {
    return { type: 'text', text: { body } };
  }

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers().setSystemTime(receivedAt);
    process.env = {
      NODE_ENV: 'production',
      WHATSAPP_APP_SECRET: secret,
      WHATSAPP_PHONE_NUMBER_ID: channel,
    };
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

    const router = new WhatsAppCommandRouterService(
      access as unknown as WhatsAppDashboardAccessService,
      { companies: jest.fn() } as unknown as WhatsAppDashboardService,
    );
    controller = new WhatsAppController(
      tasks as unknown as WhatsAppTaskService,
      router,
      dashboardReplies as unknown as WhatsAppDashboardReplyService,
      navigation as unknown as WhatsAppDashboardNavigationService,
      forwarding as unknown as WhatsAppSupervisorActionsService,
      supervisorWindow as unknown as WhatsAppSupervisorWindowService,
      shortcuts as unknown as WhatsAppTaskShortcutExecutionService,
      reports as unknown as WhatsAppReportService,
    );
  });

  afterEach(() => {
    process.env = environment;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([
    ['PSA REPORT', 'PSA'],
    ['pdc report', 'PDC'],
    [' \tAn RePoRt\r\n', 'AN'],
  ])('dispatches signed %j to the report handler only', async (body, code) => {
    await expect(deliver(textMessage(body))).resolves.toEqual({
      received: true,
    });

    expect(reports.receive).toHaveBeenCalledTimes(1);
    expect(reports.receive).toHaveBeenCalledWith({ ...event, body }, code);
    expect(tasks.receive).not.toHaveBeenCalled();
    expect(shortcuts.receive).not.toHaveBeenCalled();
    expect(navigation.text).not.toHaveBeenCalled();
    expect(dashboardReplies.deliver).not.toHaveBeenCalled();
    expect(access.resolve).not.toHaveBeenCalled();
    expect(supervisorWindow.record).toHaveBeenCalledWith(event);
    expect(reports.receive.mock.invocationCallOrder[0]).toBeLessThan(
      supervisorWindow.record.mock.invocationCallOrder[0],
    );
  });

  it('rejects an invalid signature before dispatching a report', async () => {
    await expect(
      deliver(textMessage('PSA REPORT'), {
        signature: `sha256=${'0'.repeat(64)}`,
      }),
    ).rejects.toMatchObject({ status: 401 });
    expect(reports.receive).not.toHaveBeenCalled();
    expect(supervisorWindow.record).not.toHaveBeenCalled();
  });

  it('passes an unsupported report code as an invalid report request', async () => {
    const body = 'xyz report';
    await expect(deliver(textMessage(body))).resolves.toEqual({
      received: true,
    });

    expect(reports.receive).toHaveBeenCalledWith({ ...event, body }, null);
    expect(tasks.receive).not.toHaveBeenCalled();
    expect(shortcuts.receive).not.toHaveBeenCalled();
  });

  it('ignores a correctly signed report for a different recipient channel', async () => {
    await expect(
      deliver(textMessage('AN REPORT'), { channel: '222222' }),
    ).resolves.toEqual({
      received: true,
    });
    expect(reports.receive).not.toHaveBeenCalled();
    expect(supervisorWindow.record).not.toHaveBeenCalled();
  });

  it('preserves webhook retry behavior when the report handler throws', async () => {
    const unavailable = new Error('Fixture transaction unavailable');
    reports.receive.mockRejectedValueOnce(unavailable);

    await expect(deliver(textMessage('PDC REPORT'))).rejects.toBe(unavailable);
    expect(supervisorWindow.record).not.toHaveBeenCalled();
    await expect(deliver(textMessage('PDC REPORT'))).resolves.toEqual({
      received: true,
    });
    expect(reports.receive).toHaveBeenCalledTimes(2);
    expect(supervisorWindow.record).toHaveBeenCalledTimes(1);
  });

  it('keeps report literals inside task shortcuts and ordinary text out of report dispatch', async () => {
    const task = 'PSA Amit TASK Print the AN REPORT for the meeting';
    const ordinaryText = 'Can you send the PSA REPORT later?';
    await deliver(textMessage(task));
    await deliver(textMessage(ordinaryText));

    expect(shortcuts.receive).toHaveBeenCalledWith({ ...event, body: task });
    expect(tasks.receive).toHaveBeenCalledWith({
      ...event,
      body: ordinaryText,
    });
    expect(reports.receive).not.toHaveBeenCalled();
  });

  it('keeps report-like interactive replies in the established forwarding workflow', async () => {
    await deliver({
      type: 'interactive',
      text: { body: 'PDC REPORT' },
      context: { id: 'wamid.original-task' },
      interactive: { type: 'list_reply', list_reply: { id: 'st_forward-001' } },
    });

    expect(forwarding.receive).toHaveBeenCalledWith({
      ...event,
      replyId: 'st_forward-001',
      contextId: 'wamid.original-task',
      replyType: 'list_reply',
    });
    expect(reports.receive).not.toHaveBeenCalled();
  });
});
