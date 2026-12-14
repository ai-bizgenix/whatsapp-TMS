import { Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { Request } from 'express';
import { CoreService } from '../core/core.service';
import { TaskService } from '../task/task.service';
import { MetaWhatsappClient } from './meta-whatsapp.client';
import { WhatsAppController } from './whatsapp.controller';
import { WhatsAppCommandRouterService } from './whatsapp-command-router.service';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import { WhatsAppDashboardService } from './whatsapp-dashboard.service';
import { WhatsAppDashboardMessageService } from './whatsapp-dashboard-message.service';
import { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';
import type { WhatsAppDashboardNavigationService } from './whatsapp-dashboard-navigation.service';
import type { WhatsAppTaskService } from './whatsapp-task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('dashboard replies after signed webhook dispatch', () => {
  const original = process.env;
  const secret = 'fixture-secret';
  let controller: WhatsAppController;
  let send: jest.SpyInstance;
  let task: jest.Mock;
  let resolve: jest.SpyInstance;

  function inbound(
    text: string,
    signatureValid = true,
    timestamp = Math.floor(Date.now() / 1000),
  ) {
    const body = {
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: '123456' },
                messages: [
                  {
                    type: 'text',
                    id: 'wamid.command',
                    from: '919000000001',
                    timestamp: String(timestamp),
                    text: { body: text },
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
      'sha256=' +
      (signatureValid
        ? createHmac('sha256', secret).update(rawBody).digest('hex')
        : '0'.repeat(64));
    return controller.receive(
      { rawBody } as unknown as Request,
      signature,
      body,
    );
  }

  beforeEach(() => {
    process.env = {
      NODE_ENV: 'production',
      WHATSAPP_APP_SECRET: secret,
      WHATSAPP_PHONE_NUMBER_ID: '123456',
    };
    const core = new CoreService();
    const access = new WhatsAppDashboardAccessService(core);
    const identity: Awaited<
      ReturnType<WhatsAppDashboardAccessService['resolve']>
    > = {
      actor: {
        id: 'internal-user',
        role: 'ADMIN',
        display_name: 'Sender',
        email: 'fixture@example.test',
        auth_version: 1,
      },
      memberships: [
        {
          companyId: 'internal-company',
          companyName: 'Company',
          employeeId: null,
        },
      ],
    };
    resolve = jest.spyOn(access, 'resolve').mockResolvedValue(identity);
    const dashboard = new WhatsAppDashboardService(
      access,
      new TaskService(core),
    );
    const summaries = [
      {
        companyId: 'internal-company',
        companyName: 'Company',
        total: 2,
        pending: 1,
        inProgress: 1,
        completed: 0,
      },
    ];
    jest.spyOn(dashboard, 'companies').mockResolvedValue(summaries);
    const meta = new MetaWhatsappClient();
    send = jest
      .spyOn(meta, 'sendText')
      .mockResolvedValue({ state: 'SUBMITTED', messageId: 'wamid.reply' });
    task = jest.fn();
    controller = new WhatsAppController(
      { receive: task } as unknown as WhatsAppTaskService,
      new WhatsAppCommandRouterService(access, dashboard),
      new WhatsAppDashboardReplyService(
        new WhatsAppDashboardMessageService(),
        meta,
      ),
      {
        text: jest.fn().mockResolvedValue(false),
        interactive: jest.fn(),
      } as unknown as WhatsAppDashboardNavigationService,
    );
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = original;
  });

  it('formats and submits a dashboard reply to the authenticated inbound number without TASK creation', async () => {
    await expect(inbound('ALL TASKS')).resolves.toEqual({ received: true });
    expect(send).toHaveBeenCalledWith(
      '+919000000001',
      expect.stringContaining('OVERALL\nTotal: 2'),
    );
    expect(task).not.toHaveBeenCalled();
  });

  it('suppresses duplicate dashboard submissions while leaving webhook acknowledgement unchanged', async () => {
    await inbound('ALL TASKS');
    await inbound('ALL TASKS');
    expect(send).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it.each(['TASK\nDescription: ALL TASKS', 'Hi'])(
    'preserves %j on the existing handler without dashboard replies',
    async (body) => {
      await inbound(body);
      expect(task).toHaveBeenCalledWith(expect.objectContaining({ body }));
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('never replies to invalid signatures or expired inbound messages', async () => {
    await expect(inbound('ALL TASKS', false)).rejects.toMatchObject({
      status: 401,
    });
    await inbound('ALL TASKS', true, Math.floor(Date.now() / 1000) - 86_400);
    expect(send).not.toHaveBeenCalled();
  });

  it('provides a controlled navigation reply without a page transition', async () => {
    await inbound('NEXT');
    expect(send).toHaveBeenCalledWith(
      '+919000000001',
      'Navigation will be available through the dashboard navigation flow. No page has changed.',
    );
  });
});
