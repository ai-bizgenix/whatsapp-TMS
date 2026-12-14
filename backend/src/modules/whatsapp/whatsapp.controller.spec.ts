import { Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { Request } from 'express';
import { WhatsAppController } from './whatsapp.controller';
import type { WhatsAppTaskService } from './whatsapp-task.service';
import type { WhatsAppCommandRouterService } from './whatsapp-command-router.service';
import type { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';
import type { WhatsAppDashboardNavigationService } from './whatsapp-dashboard-navigation.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('WhatsApp delivery status callbacks', () => {
  const environment = process.env;
  const secret = 'fixture-app-secret';
  const token = 'fixture-access-token';
  const recipient = '919000001527';
  const id = 'wamid.fixture';
  let controller: WhatsAppController;
  let log: jest.SpyInstance;
  const receive = jest.fn();

  const send = (
    statuses: unknown[],
    options?: { channel?: string; invalidSignature?: boolean },
  ) => {
    const body = {
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: options?.channel ?? '123456' },
                statuses,
              },
            },
          ],
        },
      ],
    };
    const rawBody = Buffer.from(JSON.stringify(body));
    const digest = options?.invalidSignature
      ? '0'.repeat(64)
      : createHmac('sha256', secret).update(rawBody).digest('hex');
    return controller.receive(
      { rawBody } as unknown as Request,
      'sha256=' + digest,
      body,
    );
  };

  beforeEach(() => {
    process.env = {
      NODE_ENV: 'production',
      WHATSAPP_APP_SECRET: secret,
      WHATSAPP_GRAPH_API_TOKEN: token,
      WHATSAPP_PHONE_NUMBER_ID: '123456',
    };
    receive.mockReset();
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    controller = new WhatsAppController(
      { receive } as unknown as WhatsAppTaskService,
      {
        route: jest.fn().mockResolvedValue({ kind: 'unhandled' }),
      } as unknown as WhatsAppCommandRouterService,
      { deliver: jest.fn() } as unknown as WhatsAppDashboardReplyService,
      {
        text: jest.fn().mockResolvedValue(false),
        interactive: jest.fn(),
      } as unknown as WhatsAppDashboardNavigationService,
    );
  });

  afterEach(() => {
    process.env = environment;
    jest.restoreAllMocks();
  });

  it('logs each callback status with the exact wamid and safe provider fields', async () => {
    const base = { id, recipient_id: recipient, timestamp: '0' };
    const statuses = ['sent', 'delivered', 'read', 'failed'];
    await expect(
      send(
        statuses.map((status) => ({
          ...base,
          status,
          errors:
            status === 'failed'
              ? [
                  {
                    code: 131026,
                    title: 'Message undeliverable',
                    message:
                      'Delivery failed for ' + recipient + ' using ' + token,
                    error_data: {
                      details:
                        'Contact +91 (90000) 01527. App secret: ' + secret,
                    },
                  },
                ]
              : undefined,
        })),
      ),
    ).resolves.toEqual({ received: true });
    const loggedStatuses = log.mock.calls
      .map(([entry]) => entry)
      .filter((entry) => entry.event === 'WhatsApp delivery status');
    expect(loggedStatuses.map(({ status }) => status)).toEqual(statuses);
    for (const entry of loggedStatuses) {
      expect(entry).toEqual(
        expect.objectContaining({
          id,
          recipient_id: '********1527',
          timestamp: '1970-01-01T00:00:00.000Z',
        }),
      );
    }
    expect(loggedStatuses.at(-1).errors).toEqual([
      {
        code: 131026,
        title: 'Message undeliverable',
        message: 'Delivery failed for [number redacted] using [redacted]',
        error_data: { details: 'Contact [number redacted]. [redacted]' },
      },
    ]);
    const output = JSON.stringify(log.mock.calls);
    for (const sensitive of [recipient, '+91 (90000) 01527', secret, token])
      expect(output).not.toContain(sensitive);
    expect(receive).not.toHaveBeenCalled();
  });

  it('skips statuses from other channels or invalid signatures', async () => {
    const statuses = [{ id, recipient_id: recipient, status: 'delivered' }];
    await send(statuses, { channel: '67890' });
    await expect(
      send(statuses, { invalidSignature: true }),
    ).rejects.toMatchObject({ status: 401 });
    expect(log).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: 'WhatsApp delivery status' }),
    );
  });
});
