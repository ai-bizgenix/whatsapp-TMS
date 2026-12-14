import { Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { Request } from 'express';
import { parseTaskCommand } from './task-command';
import { WhatsAppCommandRouterService } from './whatsapp-command-router.service';
import type { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import type { WhatsAppDashboardNavigationService } from './whatsapp-dashboard-navigation.service';
import type { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';
import type { WhatsAppDashboardService } from './whatsapp-dashboard.service';
import type { WhatsAppSupervisorActionsService } from './whatsapp-supervisor-actions.service';
import type { WhatsAppSupervisorWindowService } from './whatsapp-supervisor-window.service';
import type { WhatsAppTaskShortcutExecutionService } from './whatsapp-task-shortcut-execution.service';
import type { WhatsAppTaskService } from './whatsapp-task.service';
import { WhatsAppController } from './whatsapp.controller';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('signed WhatsApp task shortcut routing', () => {
  const environment = process.env;
  const configuredChannel = '123456';
  const signatureSecret = 'fixture-shortcut-signature';
  const receivedAt = Date.parse('2026-12-01T10:00:00Z');
  const providerContext = 'wamid.original-list';
  const event = {
    channel: configuredChannel,
    messageId: 'wamid.shortcut',
    number: '+919000000001',
    timestamp: receivedAt,
  };

  const legacy = { receive: jest.fn() };
  const dashboardReplies = { deliver: jest.fn() };
  const nav = { text: jest.fn(), interactive: jest.fn() };
  const forward = { receive: jest.fn() };
  const window = { record: jest.fn() };
  const shortcuts = { receive: jest.fn(), select: jest.fn() };
  const dashboardAccess = { resolve: jest.fn() };
  let controller: WhatsAppController;

  function text(body: string) {
    return { type: 'text', text: { body } };
  }

  function list(replyId: string, contextId = providerContext) {
    return {
      type: 'interactive',
      context: { id: contextId },
      interactive: { type: 'list_reply', list_reply: { id: replyId } },
    };
  }

  function send(
    message: Record<string, unknown>,
    options: { channel?: string; signature?: string } = {},
  ) {
    const body = {
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: {
                  phone_number_id: options.channel ?? configuredChannel,
                },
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
    const rawBody = Buffer.from(JSON.stringify(body));
    const signature =
      options.signature ??
      `sha256=${createHmac('sha256', signatureSecret).update(rawBody).digest('hex')}`;
    return controller.receive(
      { rawBody } as Request & { rawBody: Buffer },
      signature,
      body,
    );
  }

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers().setSystemTime(receivedAt);
    process.env = {
      NODE_ENV: 'production',
      WHATSAPP_APP_SECRET: signatureSecret,
      WHATSAPP_PHONE_NUMBER_ID: configuredChannel,
    };
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    dashboardAccess.resolve.mockResolvedValue({
      actor: {
        id: '00000000-0000-4000-8000-000000000001',
        role: 'ADMIN',
      },
      memberships: [
        {
          companyId: '00000000-0000-4000-8000-000000000002',
          companyName: 'Example',
          employeeId: null,
        },
      ],
    });
    const router = new WhatsAppCommandRouterService(
      dashboardAccess as unknown as WhatsAppDashboardAccessService,
      {
        companies: jest.fn().mockResolvedValue([]),
      } as unknown as WhatsAppDashboardService,
    );
    controller = new WhatsAppController(
      legacy as unknown as WhatsAppTaskService,
      router,
      dashboardReplies as unknown as WhatsAppDashboardReplyService,
      nav as unknown as WhatsAppDashboardNavigationService,
      forward as unknown as WhatsAppSupervisorActionsService,
      window as unknown as WhatsAppSupervisorWindowService,
      shortcuts as unknown as WhatsAppTaskShortcutExecutionService,
    );
  });

  afterEach(() => {
    process.env = environment;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([
    'PSA Amit TASK Pack 200 sarees by 6 PM',
    'PDC Rahul task Check stock by tomorrow 5 PM',
    'Amit TASK Pack 200 sarees by 6 PM',
    'PSA "Amit TASK Sharma" TASK Pack',
    'PSA Amit TASK',
    'PSA TASK Pack',
    'PSA Amit TASK Pack by 6',
  ])(
    'routes the signed shortcut attempt %j to the shortcut handler only',
    async (body) => {
      await expect(send(text(body))).resolves.toEqual({ received: true });
      expect(shortcuts.receive).toHaveBeenCalledWith({ ...event, body });
      expect(legacy.receive).not.toHaveBeenCalled();
      expect(nav.text).not.toHaveBeenCalled();
      expect(dashboardAccess.resolve).not.toHaveBeenCalled();
      expect(window.record).toHaveBeenCalledWith(event);
      expect(shortcuts.receive.mock.invocationCallOrder[0]).toBeLessThan(
        window.record.mock.invocationCallOrder[0],
      );
    },
  );

  it('keeps the original uppercase multiline task on the legacy path', async () => {
    const body = [
      'TASK',
      'Company: Paras Saree Art',
      'Subcategory: PSA',
      'Department: Production',
      'Title: Count TASK labels',
      'Assign To: Amit Sharma',
      'Due Date: 10-12-2026',
    ].join('\n');
    expect(parseTaskCommand(body)?.title).toBe('Count TASK labels');
    await send(text(body));
    expect(legacy.receive).toHaveBeenCalledWith({ ...event, body });
    expect(shortcuts.receive).not.toHaveBeenCalled();
  });

  it.each(['PSA Amit TASKS Pack', 'Amit said "TASK Pack"', 'Hello there'])(
    'leaves ordinary input %j outside the shortcut handler',
    async (body) => {
      expect(parseTaskCommand(body)).toBeNull();
      await send(text(body));
      expect(shortcuts.receive).not.toHaveBeenCalled();
      expect(legacy.receive).toHaveBeenCalledWith({ ...event, body });
    },
  );

  it.each([
    ['ALL TASKS', 'dashboard'],
    ['BACK', 'navigation'],
    ['BACK Amit TASK Pack', 'invalid'],
  ])('preserves the dashboard route for %j', async (body, kind) => {
    await send(text(body));
    expect(nav.text).toHaveBeenCalledWith(
      { ...event, body },
      expect.objectContaining({ kind }),
    );
    expect(legacy.receive).not.toHaveBeenCalled();
    expect(shortcuts.receive).not.toHaveBeenCalled();
  });

  it('dispatches the validated list context and row ID unchanged', async () => {
    await send(list('tsc_choice-001'));
    expect(shortcuts.select).toHaveBeenCalledWith({
      ...event,
      replyId: 'tsc_choice-001',
      contextId: providerContext,
    });
    expect(forward.receive).not.toHaveBeenCalled();
    expect(nav.interactive).not.toHaveBeenCalled();
    expect(window.record).toHaveBeenCalledWith(event);
    expect(shortcuts.select.mock.invocationCallOrder[0]).toBeLessThan(
      window.record.mock.invocationCallOrder[0],
    );
  });

  it('preserves dashboard and Supervisor forwarding interactive routes', async () => {
    await send(list('td_dashboard-001'));
    await send(list('st_forward-001'));
    expect(nav.interactive).toHaveBeenCalledWith({
      ...event,
      replyId: 'td_dashboard-001',
      contextId: providerContext,
      replyType: 'list_reply',
    });
    expect(forward.receive).toHaveBeenCalledWith({
      ...event,
      replyId: 'st_forward-001',
      contextId: providerContext,
      replyType: 'list_reply',
    });
    expect(shortcuts.select).not.toHaveBeenCalled();
  });

  it('ignores shortcut list IDs with malformed syntax or context and shortcut button replies', async () => {
    await send(list('tsc_' + 'x'.repeat(197)));
    await send(list('tsc_choice-001', 'malformed context'));
    await send({
      type: 'interactive',
      context: { id: providerContext },
      interactive: {
        type: 'button_reply',
        button_reply: { id: 'tsc_choice-001' },
      },
    });
    expect(shortcuts.select).not.toHaveBeenCalled();
  });

  it('requires the configured channel, a valid signature and an acceptable event time', async () => {
    const command = text('PSA Amit TASK Pack');
    await send(command, { channel: '999999' });
    await expect(
      send(command, { signature: 'sha256=' + '0'.repeat(64) }),
    ).rejects.toMatchObject({ status: 401 });
    await send({ ...command, timestamp: String(receivedAt / 1000 - 86_400) });
    await send(list('tsc_choice-001'), { channel: '999999' });
    expect(shortcuts.receive).not.toHaveBeenCalled();
    expect(shortcuts.select).not.toHaveBeenCalled();
    expect(window.record).not.toHaveBeenCalled();
  });

  it('keeps live shortcut assignment out of the development notification test mode', async () => {
    process.env.NODE_ENV = 'development';
    process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'true';
    const body = 'PSA Amit TASK Pack';
    await send(text(body));
    await send(list('tsc_choice-001'));
    expect(legacy.receive).toHaveBeenCalledWith({ ...event, body });
    expect(shortcuts.receive).not.toHaveBeenCalled();
    expect(shortcuts.select).not.toHaveBeenCalled();
  });
});
