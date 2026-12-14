import { Logger } from '@nestjs/common';
import {
  interactiveLabel,
  validDashboardInteractive,
  type DashboardInteractive,
} from './dashboard-interactive';
import { MetaWhatsappClient } from './meta-whatsapp.client';
import { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';
import { WhatsAppDashboardMessageService } from './whatsapp-dashboard-message.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

const list = (n = 5): DashboardInteractive => ({
  type: 'list',
  body: { text: 'Choose a company' },
  action: {
    button: 'Choose',
    sections: [
      {
        title: 'Companies',
        rows: Array.from({ length: n }, (_, i) => ({
          id: 'td_' + String(i).padStart(32, 'A'),
          title: 'Company ' + i,
          description: 'Tasks available',
        })),
      },
    ],
  },
});
const buttons = (n = 3): DashboardInteractive => ({
  type: 'button',
  body: { text: 'Navigation' },
  action: {
    buttons: Array.from({ length: n }, (_, i) => ({
      type: 'reply',
      reply: {
        id: 'td_' + String(i).padStart(32, 'B'),
        title: ['PREVIOUS', 'NEXT', 'BACK'][i] ?? 'Extra',
      },
    })),
  },
});

describe('Meta dashboard interactive payload contract', () => {
  it.each([1, 5, 10])(
    'accepts a list with %s rows in the supported Cloud API shape',
    (n) => expect(validDashboardInteractive(list(n))).toBe(true),
  );
  it.each([0, 11])('rejects %s list rows before calling Meta', (n) =>
    expect(validDashboardInteractive(list(n))).toBe(false),
  );
  it.each([1, 2, 3])('accepts %s supported reply buttons', (n) =>
    expect(validDashboardInteractive(buttons(n))).toBe(true),
  );
  it.each([0, 4])('rejects %s buttons', (n) =>
    expect(validDashboardInteractive(buttons(n))).toBe(false),
  );
  it('counts rows across all sections, not ten per section', () => {
    const payload = list(6);
    if (payload.type !== 'list') throw new Error();
    payload.action.sections.push({
      title: 'Second',
      rows: Array.from({ length: 5 }, (_, i) => ({
        id: 'second' + i,
        title: 'Row',
      })),
    });
    expect(validDashboardInteractive(payload)).toBe(false);
  });
  it.each(['button', 'section', 'title', 'description', 'id', 'body'] as const)(
    'enforces list %s character limits',
    (field) => {
      const payload = list(1);
      if (payload.type !== 'list') throw new Error();
      const row = payload.action.sections[0].rows[0];
      if (field === 'button') payload.action.button = 'x'.repeat(21);
      if (field === 'section')
        payload.action.sections[0].title = 'x'.repeat(25);
      if (field === 'title') row.title = 'x'.repeat(25);
      if (field === 'description') row.description = 'x'.repeat(73);
      if (field === 'id') row.id = 'x'.repeat(201);
      if (field === 'body') payload.body.text = 'x'.repeat(4097);
      expect(validDashboardInteractive(payload)).toBe(false);
    },
  );
  it('accepts exact list boundaries and rejects duplicate row IDs', () => {
    const payload = list(1);
    if (payload.type !== 'list') throw new Error();
    payload.body.text = 'x'.repeat(4096);
    payload.action.button = 'x'.repeat(20);
    payload.action.sections[0].title = 'x'.repeat(24);
    payload.action.sections[0].rows = [
      {
        id: 'x'.repeat(200),
        title: 'x'.repeat(24),
        description: 'x'.repeat(72),
      },
    ];
    expect(validDashboardInteractive(payload)).toBe(true);
    payload.action.sections[0].rows.push({
      ...payload.action.sections[0].rows[0],
    });
    expect(validDashboardInteractive(payload)).toBe(false);
  });
  it('enforces button body, ID, title and uniqueness constraints', () => {
    const payload = buttons(2);
    if (payload.type !== 'button') throw new Error();
    payload.body.text = 'x'.repeat(1024);
    payload.action.buttons[0].reply = {
      id: 'x'.repeat(256),
      title: 'x'.repeat(20),
    };
    expect(validDashboardInteractive(payload)).toBe(true);
    payload.body.text += 'x';
    expect(validDashboardInteractive(payload)).toBe(false);
    payload.body.text = 'Navigation';
    payload.action.buttons[0].reply.title = 'x'.repeat(21);
    expect(validDashboardInteractive(payload)).toBe(false);
    payload.action.buttons[0].reply = { ...payload.action.buttons[1].reply };
    expect(validDashboardInteractive(payload)).toBe(false);
  });
  it.each([
    null,
    {},
    { type: 'flow' },
    { type: 'button', body: { text: 'body' }, action: { buttons: [null] } },
    {
      type: 'list',
      body: { text: 'body' },
      action: { button: 'Choose', sections: [null] },
    },
  ])('safely rejects unsupported/malformed payload %p', (payload) => {
    expect(validDashboardInteractive(payload as DashboardInteractive)).toBe(
      false,
    );
  });
  it('truncates only menu labels with an explicit ellipsis, without exposing IDs or breaking surrogate pairs', () => {
    expect(interactiveLabel('A'.repeat(23) + '🌺', 24)).toHaveLength(24);
    expect(interactiveLabel('A'.repeat(23) + '🌺', 24)).toContain('…');
    expect(interactiveLabel('  Company\nname  ', 24)).toBe('Company name');
  });
});

describe('Meta interactive transport and service window', () => {
  const original = process.env;
  let client: MetaWhatsappClient;
  let fetch: jest.SpyInstance;
  beforeEach(() => {
    process.env = {
      NODE_ENV: 'development',
      WHATSAPP_PHONE_NUMBER_ID: '123456',
      WHATSAPP_GRAPH_API_TOKEN: 'fixture-token',
      WHATSAPP_GRAPH_API_VERSION: 'v25.0',
    };
    client = new MetaWhatsappClient();
    fetch = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ messages: [{ id: 'wamid.menu' }] })),
      );
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    process.env = original;
    jest.restoreAllMocks();
  });
  it.each([list(), buttons()])(
    'sends a valid %s payload through the existing transport',
    async (payload) => {
      await expect(
        client.sendInteractive('+919000000001', payload),
      ).resolves.toMatchObject({ state: 'SUBMITTED' });
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
        messaging_product: 'whatsapp',
        to: '919000000001',
        type: 'interactive',
        interactive: payload,
      });
    },
  );
  it('does not send an invalid payload or introduce templates', async () => {
    await expect(
      client.sendInteractive('+919000000001', list(11)),
    ).resolves.toEqual({
      state: 'FAILED',
      code: 'INVALID_INTERACTIVE_PAYLOAD',
    });
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([429, 400, 503])(
    'retains safe HTTP %s error semantics',
    async (status) => {
      fetch.mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: 130429, message: 'Company 0 rejected' },
          }),
          { status },
        ),
      );
      const result = await client.sendInteractive('+919000000001', list());
      expect(result).toMatchObject({
        state: status >= 500 ? 'UNCERTAIN' : 'FAILED',
        code: 'META_130429',
      });
      expect(JSON.stringify(result)).not.toContain('Company 0');
    },
  );
  it('retains timeout/transport error handling', async () => {
    fetch.mockRejectedValue(new Error('synthetic timeout'));
    await expect(
      client.sendInteractive('+919000000001', list()),
    ).resolves.toMatchObject({
      state: 'UNCERTAIN',
      code: 'META_TRANSPORT_ERROR',
    });
  });
  it('checks the customer-service window before both text and interactive navigation parts', async () => {
    const replies = new WhatsAppDashboardReplyService(
      new WhatsAppDashboardMessageService(),
      client,
    );
    const event = {
      channel: '123456',
      number: '+919000000001',
      messageId: 'wamid.inbound',
      body: 'NEXT',
      timestamp: Date.now() - 86400000,
    };
    for (const part of ['text', list(), buttons()])
      await expect(
        replies.submitNavigation(event, part),
      ).resolves.toMatchObject({
        state: 'FAILED',
        code: 'SERVICE_WINDOW_EXPIRED',
      });
    expect(fetch).not.toHaveBeenCalled();
  });
});
