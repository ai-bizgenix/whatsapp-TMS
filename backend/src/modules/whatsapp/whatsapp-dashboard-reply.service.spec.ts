import { Logger } from '@nestjs/common';
import { MetaWhatsappClient } from './meta-whatsapp.client';
import type {
  WhatsAppInboundText,
  WhatsAppRoutingResult,
} from './whatsapp-command-router.service';
import { WhatsAppDashboardMessageService } from './whatsapp-dashboard-message.service';
import { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('WhatsApp dashboard text delivery', () => {
  const original = process.env;
  const now = Date.parse('2026-12-01T12:00:00Z');
  let event: WhatsAppInboundText;
  let routed: WhatsAppRoutingResult;
  let formatter: WhatsAppDashboardMessageService;
  let meta: MetaWhatsappClient;
  let service: WhatsAppDashboardReplyService;
  let send: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;

  beforeEach(() => {
    process.env = {
      NODE_ENV: 'development',
      WHATSAPP_PHONE_NUMBER_ID: '123456',
      WHATSAPP_GRAPH_API_TOKEN: 'fixture-token',
      WHATSAPP_GRAPH_API_VERSION: 'v25.0',
    };
    jest.useFakeTimers().setSystemTime(now);
    event = {
      number: '+919000000001',
      channel: '123456',
      messageId: 'wamid.inbound',
      timestamp: now,
      body: 'ALL TASKS',
    };
    routed = {
      kind: 'dashboard',
      command: 'ALL TASKS',
      date: '2026-12-01',
      status: 'ALL',
      sender: {
        number: event.number,
        userId: 'internal-user-uuid',
        role: 'ADMIN',
        memberships: [],
      },
      views: [{ view: 'ALL', companies: [] }],
    };
    formatter = new WhatsAppDashboardMessageService();
    meta = new MetaWhatsappClient();
    send = jest
      .spyOn(meta, 'sendText')
      .mockResolvedValue({ state: 'SUBMITTED', messageId: 'wamid.dashboard' });
    service = new WhatsAppDashboardReplyService(formatter, meta);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    process.env = original;
  });

  it('reuses the existing sendText method to reply to the original command sender', async () => {
    await expect(service.deliver(event, routed)).resolves.toEqual({
      state: 'SUBMITTED',
      submittedParts: 1,
      totalParts: 1,
    });
    expect(send).toHaveBeenCalledWith(
      event.number,
      expect.stringContaining('TMS TASK DASHBOARD'),
    );
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'WhatsApp dashboard outbound submitted',
        id: 'wamid.dashboard',
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toMatch(
      /delivered|internal-user-uuid|919000000001/i,
    );
  });

  it('uses the actual Meta text payload, never a template or interactive payload', async () => {
    send.mockRestore();
    const fetch = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ messages: [{ id: 'wamid.dashboard' }] })),
      );
    await expect(service.deliver(event, routed)).resolves.toMatchObject({
      state: 'SUBMITTED',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(payload).toEqual({
      messaging_product: 'whatsapp',
      to: event.number.slice(1),
      type: 'text',
      text: { body: expect.stringContaining('TMS TASK DASHBOARD') },
    });
    expect(payload.template).toBeUndefined();
    expect(payload.interactive).toBeUndefined();
  });

  it.each([86_400_000, 86_400_001])(
    'never sends at or beyond the service-window boundary (%s ms)',
    async (age) => {
      event.timestamp = now - age;
      await expect(service.deliver(event, routed)).resolves.toMatchObject({
        state: 'FAILED',
        code: 'SERVICE_WINDOW_EXPIRED',
      });
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('allows an inbound command just inside the existing 24-hour window', async () => {
    event.timestamp = now - 86_400_000 + 1;
    await expect(service.deliver(event, routed)).resolves.toMatchObject({
      state: 'SUBMITTED',
    });
  });

  it('rechecks the window before every numbered part', async () => {
    jest
      .spyOn(formatter, 'routing')
      .mockReturnValue(['[Part 1/2]\nfirst', '[Part 2/2]\nsecond']);
    send.mockImplementationOnce(async () => {
      jest.setSystemTime(now + 86_400_000);
      return { state: 'SUBMITTED', messageId: 'wamid.first' };
    });
    await expect(service.deliver(event, routed)).resolves.toEqual({
      state: 'FAILED',
      code: 'SERVICE_WINDOW_EXPIRED',
      submittedParts: 1,
      totalParts: 2,
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('sends oversized summaries in bounded numbered parts without truncation', async () => {
    if (routed.kind !== 'dashboard') throw new Error('Expected dashboard');
    routed.views[0].companies = Array.from({ length: 100 }, (_, i) => ({
      companyId: 'internal-' + i,
      companyName: 'Company ' + i,
      total: 1,
      pending: 1,
      inProgress: 0,
      completed: 0,
    }));
    const expected = formatter.routing(routed);
    const result = await service.deliver(event, routed);
    expect(expected.length).toBeGreaterThan(1);
    expect(result).toEqual({
      state: 'SUBMITTED',
      submittedParts: expected.length,
      totalParts: expected.length,
    });
    expect(send.mock.calls.map(([, body]) => body)).toEqual(expected);
    expect(send.mock.calls.every(([, body]) => body.length <= 4096)).toBe(true);
    expect(expected.join('')).toContain('Company 99');
  });

  it('stops on a Meta failure and records partial submission without claiming delivery or retrying parts', async () => {
    jest
      .spyOn(formatter, 'routing')
      .mockReturnValue(['first', 'second', 'third']);
    send
      .mockResolvedValueOnce({ state: 'SUBMITTED', messageId: 'wamid.first' })
      .mockResolvedValueOnce({ state: 'FAILED', code: 'META_131026' });
    await expect(service.deliver(event, routed)).resolves.toEqual({
      state: 'FAILED',
      code: 'META_131026',
      submittedParts: 1,
      totalParts: 3,
    });
    await service.deliver(event, routed);
    expect(send).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        submittedParts: 1,
        totalParts: 3,
        code: 'META_131026',
      }),
    );
  });

  it('logs only safe provider metadata and never names, phone numbers, descriptions or tokens', async () => {
    send.mockResolvedValue({
      state: 'FAILED',
      code: 'META_132005',
      metaError: {
        code: 132005,
        error_subcode: 123,
        message: 'Employee PrivateName',
        error_data: { details: 'Secret task description' },
        fbtrace_id: 'fixture-token',
      },
    });
    await service.deliver(event, routed);
    const logs = JSON.stringify([...warn.mock.calls, ...log.mock.calls]);
    for (const sensitive of [
      'Employee PrivateName',
      'Secret task description',
      'fixture-token',
      event.number,
    ])
      expect(logs).not.toContain(sensitive);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        metaCode: 132005,
        errorSubcode: 123,
        fbtraceId: '[redacted]',
      }),
    );
  });

  it('handles unexpected transport exceptions without logging raw exception text', async () => {
    send.mockRejectedValue(new Error('private provider failure'));
    await expect(service.deliver(event, routed)).resolves.toMatchObject({
      state: 'UNCERTAIN',
      code: 'META_TRANSPORT_ERROR',
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
      'private provider failure',
    );
  });

  it('suppresses repeated/concurrent delivery attempts for the same inbound message in one process', async () => {
    await Promise.all([
      service.deliver(event, routed),
      service.deliver(event, routed),
    ]);
    await service.deliver(event, routed);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps different channels, senders and message IDs distinct', async () => {
    await service.deliver(event, routed);
    await service.deliver({ ...event, channel: 'other-channel' }, routed);
    await service.deliver({ ...event, messageId: 'wamid.other' }, routed);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('does not reroute replies to a number taken from a mismatched routing result', async () => {
    if (routed.kind !== 'dashboard') throw new Error('Expected dashboard');
    routed.sender.number = '+919000000002';
    await expect(service.deliver(event, routed)).resolves.toMatchObject({
      state: 'FAILED',
      code: 'INVALID_DASHBOARD_RECIPIENT',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses malformed/future timestamp context and oversized formatter output', async () => {
    await expect(
      service.deliver({ ...event, timestamp: Number.NaN }, routed),
    ).resolves.toMatchObject({ state: 'FAILED' });
    await expect(
      service.deliver({ ...event, timestamp: now + 60_001 }, routed),
    ).resolves.toMatchObject({ state: 'FAILED' });
    jest.spyOn(formatter, 'routing').mockReturnValue(['x'.repeat(4097)]);
    await expect(service.deliver(event, routed)).resolves.toMatchObject({
      state: 'FAILED',
      code: 'INVALID_DASHBOARD_TEXT_SIZE',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('ignores unhandled TASK/unknown text and gives navigation a controlled reply only', async () => {
    await expect(
      service.deliver(event, { kind: 'unhandled' }),
    ).resolves.toMatchObject({ state: 'SKIPPED' });
    expect(send).not.toHaveBeenCalled();
    if (routed.kind !== 'dashboard') throw new Error('Expected dashboard');
    await service.deliver(event, {
      kind: 'navigation',
      action: 'NEXT',
      sender: routed.sender,
    });
    expect(send).toHaveBeenCalledWith(
      event.number,
      expect.stringContaining('No page has changed.'),
    );
  });
});
