import { Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { Request } from 'express';
import { WhatsAppController } from './whatsapp.controller';
import type { WhatsAppTaskService } from './whatsapp-task.service';
import type { WhatsAppCommandRouterService } from './whatsapp-command-router.service';
import type { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';
import type { WhatsAppDashboardNavigationService } from './whatsapp-dashboard-navigation.service';
import type { WhatsAppSupervisorActionsService } from './whatsapp-supervisor-actions.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('signed interactive WhatsApp webhook', () => {
  const original = process.env;
  const secret = 'fixture-secret';
  const token = 'td_' + 'A'.repeat(32);
  const supervisorToken = 'st_opaque_token';
  let controller: WhatsAppController;
  let task: jest.Mock;
  let route: jest.Mock;
  let interactive: jest.Mock;
  let text: jest.Mock;
  let deliver: jest.Mock;
  let supervisor: jest.Mock;
  function receive(
    message: Record<string, unknown> = {},
    signatureValid = true,
    channel = '123456',
  ) {
    const body = {
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: channel },
                messages: [
                  {
                    id: 'wamid.inbound',
                    from: '919000000001',
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'interactive',
                    context: { id: 'wamid.offered' },
                    interactive: {
                      type: 'list_reply',
                      list_reply: { id: token, title: 'untrusted title' },
                    },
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
    task = jest.fn();
    route = jest.fn().mockResolvedValue({ kind: 'unhandled' });
    interactive = jest.fn();
    text = jest.fn().mockResolvedValue(true);
    deliver = jest.fn();
    supervisor = jest.fn();
    controller = new WhatsAppController(
      { receive: task } as unknown as WhatsAppTaskService,
      { route } as unknown as WhatsAppCommandRouterService,
      { deliver } as unknown as WhatsAppDashboardReplyService,
      { interactive, text } as unknown as WhatsAppDashboardNavigationService,
      { receive: supervisor } as unknown as WhatsAppSupervisorActionsService,
    );
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    process.env = original;
    jest.restoreAllMocks();
  });
  it.each(['list_reply', 'button_reply'])(
    'routes validated %s IDs and provider context without trusting display titles',
    async (replyType) => {
      await expect(
        receive({
          interactive: {
            type: replyType,
            [replyType]: { id: token, title: 'company UUID is not trusted' },
          },
        }),
      ).resolves.toEqual({ received: true });
      expect(interactive).toHaveBeenCalledWith(
        expect.objectContaining({
          number: '+919000000001',
          replyId: token,
          contextId: 'wamid.offered',
          replyType,
        }),
      );
      expect(interactive.mock.calls[0][0].title).toBeUndefined();
      expect(supervisor).not.toHaveBeenCalled();
      expect(task).not.toHaveBeenCalled();
      expect(route).not.toHaveBeenCalled();
    },
  );
  it('routes a signed Supervisor list selection by its opaque row ID', async () => {
    const timestamp = Math.floor(Date.now() / 1000);
    await expect(
      receive({
        timestamp: String(timestamp),
        interactive: {
          type: 'list_reply',
          list_reply: { id: supervisorToken, title: 'Untrusted visible label' },
        },
      }),
    ).resolves.toEqual({ received: true });
    expect(supervisor).toHaveBeenCalledWith({
      channel: '123456',
      messageId: 'wamid.inbound',
      number: '+919000000001',
      timestamp: timestamp * 1000,
      replyId: supervisorToken,
      contextId: 'wamid.offered',
      replyType: 'list_reply',
    });
    expect(interactive).not.toHaveBeenCalled();
    expect(task).not.toHaveBeenCalled();
    expect(route).not.toHaveBeenCalled();
  });
  it.each(['DONE', 'FORWARD_TO_EMPLOYEE', supervisorToken])(
    'ignores the Supervisor button reply %s',
    async (id) => {
      await expect(
        receive({
          interactive: { type: 'button_reply', button_reply: { id } },
        }),
      ).resolves.toEqual({ received: true });
      expect(supervisor).not.toHaveBeenCalled();
      expect(interactive).not.toHaveBeenCalled();
      expect(route).not.toHaveBeenCalled();
    },
  );
  it('requires a valid signature and the configured channel for Supervisor replies', async () => {
    const selection = {
      interactive: { type: 'list_reply', list_reply: { id: supervisorToken } },
    };
    await expect(receive(selection, false)).rejects.toMatchObject({
      status: 401,
    });
    await receive(selection, true, 'other');
    expect(supervisor).not.toHaveBeenCalled();
  });
  it.each([
    { context: {} },
    { context: { id: 'wamid.invalid\u0000' } },
    { context: { id: 'A'.repeat(256) } },
    { id: 'wamid.invalid\u0000' },
    { timestamp: '0' },
    { timestamp: '999999999999' },
    { from: 'invalid' },
    { interactive: { type: 'list_reply', list_reply: { id: 'DONE' } } },
    {
      interactive: {
        type: 'list_reply',
        list_reply: { id: 'st_' + 'A'.repeat(198) },
      },
    },
    {
      type: 'button',
      button: { payload: 'DONE', text: 'DONE' },
      interactive: undefined,
    },
  ])(
    'ignores malformed and unsupported Supervisor replies: %p',
    async (override) => {
      await receive({
        interactive: {
          type: 'list_reply',
          list_reply: { id: supervisorToken },
        },
        ...override,
      });
      expect(supervisor).not.toHaveBeenCalled();
      expect(interactive).not.toHaveBeenCalled();
      expect(route).not.toHaveBeenCalled();
    },
  );
  it.each([
    { from: 'invalid' },
    { id: '' },
    { timestamp: 'invalid' },
    { timestamp: '0' },
    { context: {} },
    { type: 'image' },
    {
      interactive: {
        type: 'list_reply',
        list_reply: { id: 'raw-company-uuid' },
      },
    },
    { interactive: { type: 'button_reply', button_reply: { id: 'NEXT' } } },
    { interactive: { type: 'flow', flow: { id: token } } },
  ])(
    'preserves common validation and unsupported reply behavior: %p',
    async (override) => {
      await receive(override);
      expect(interactive).not.toHaveBeenCalled();
      expect(task).not.toHaveBeenCalled();
    },
  );
  it('rejects invalid signatures and wrong channels before reading sessions', async () => {
    await expect(receive({}, false)).rejects.toMatchObject({ status: 401 });
    await receive({}, true, 'other');
    expect(interactive).not.toHaveBeenCalled();
  });
  it('keeps TASK on the old path without invoking navigation, and uses durable handling only for dashboard results', async () => {
    await receive({ type: 'text', text: { body: 'TASK\nDescription: NEXT' } });
    expect(task).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'TASK\nDescription: NEXT' }),
    );
    expect(text).not.toHaveBeenCalled();
    route.mockResolvedValue({ kind: 'dashboard' });
    await receive({ type: 'text', text: { body: 'ALL TASKS' } });
    expect(text).toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });
  it('preserves Phase 4 text delivery when persistent storage is not ready', async () => {
    route.mockResolvedValue({ kind: 'dashboard' });
    text.mockResolvedValue(false);
    await receive({ type: 'text', text: { body: 'ALL TASKS' } });
    expect(deliver).toHaveBeenCalled();
    expect(task).not.toHaveBeenCalled();
  });
});
