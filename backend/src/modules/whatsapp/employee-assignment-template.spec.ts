import { getEmployeeAssignmentTemplate } from './employee-assignment-template';
import { MetaWhatsappClient } from './meta-whatsapp.client';

const channel = '123456';
const number = '+919000001002';
const values = {
  employeeName: 'Stock Associate',
  assignedBy: 'Dispatch Supervisor',
  title: 'Prepare stock count',
  dueDate: '18-12-2026',
};

describe('Employee assignment template contract', () => {
  const client = new MetaWhatsappClient();
  const original = process.env;
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    process.env = {
      NODE_ENV: 'development',
      WHATSAPP_PHONE_NUMBER_ID: channel,
      WHATSAPP_GRAPH_API_TOKEN: 'fixture-token',
      WHATSAPP_GRAPH_API_VERSION: 'v25.0',
      WHATSAPP_TASK_ASSIGNMENT_LANGUAGE: 'en_US',
    };
    fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ messages: [{ id: 'wamid.fixture' }] })),
      );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = original;
  });

  it.each([
    ['absent', undefined],
    ['stale', '{"name":"_tms_task_assignment","language":"en_US"}'],
    ['malformed', 'invalid JSON'],
  ])(
    'uses the exact fixed payload with %s old contract configuration',
    async (_label, oldContract) => {
      if (oldContract !== undefined) {
        process.env.WHATSAPP_EMPLOYEE_ASSIGNMENT_TEMPLATE_CONTRACT =
          oldContract;
      }
      const template = getEmployeeAssignmentTemplate(channel);
      expect(template).toBeDefined();
      await expect(
        client.sendEmployeeAssignment(number, template, values),
      ).resolves.toEqual({
        state: 'SUBMITTED',
        messageId: 'wamid.fixture',
      });
      const [url, request] = fetchMock.mock.calls[0];
      expect(url).toBe('https://graph.facebook.com/v25.0/123456/messages');
      expect(JSON.parse(request.body)).toEqual({
        messaging_product: 'whatsapp',
        to: '919000001002',
        type: 'template',
        template: {
          name: 'new_task_assigned',
          language: { code: 'en' },
          components: [
            {
              type: 'body',
              parameters: [
                { type: 'text', text: values.employeeName },
                { type: 'text', text: values.assignedBy },
                { type: 'text', text: values.title },
                { type: 'text', text: values.dueDate },
              ],
            },
          ],
        },
      });
    },
  );

  it.each(['', 'wrong-sender', '1'.repeat(129)])(
    'rejects an invalid sender ID (%s)',
    (invalidChannel) => {
      expect(getEmployeeAssignmentTemplate(invalidChannel)).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, null, '', ' \t\r\n ', '\u0001'])(
    'rejects a missing Employee display name (%p)',
    async (employeeName) => {
      const template = getEmployeeAssignmentTemplate(channel);
      await expect(
        client.sendEmployeeAssignment(number, template, {
          ...values,
          employeeName,
        }),
      ).resolves.toEqual({
        state: 'FAILED',
        code: 'EMPLOYEE_TEMPLATE_VALUES_INVALID',
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('refuses to send when the configured Meta channel changes', async () => {
    const template = getEmployeeAssignmentTemplate(channel);
    process.env.WHATSAPP_PHONE_NUMBER_ID = '654321';
    await expect(
      client.sendEmployeeAssignment(number, template, values),
    ).resolves.toEqual({
      state: 'FAILED',
      code: 'EMPLOYEE_TEMPLATE_CHANNEL_CHANGED',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('defers when Graph configuration is invalid', async () => {
    const template = getEmployeeAssignmentTemplate(channel);
    process.env.WHATSAPP_GRAPH_API_VERSION = 'invalid';
    await expect(
      client.sendEmployeeAssignment(number, template, values),
    ).resolves.toEqual({
      state: 'FAILED',
      code: 'GRAPH_NOT_CONFIGURED',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
