import { parseTaskCommand } from './task-command';
import { MetaWhatsappClient } from './meta-whatsapp.client';

const requiredTask = [
  'TASK',
  '',
  'Company: Paras Saree',
  'Subcategory: Store 1',
  'Department: Dispatch',
  'Title: Pack 200 sarees',
  'Assign To: Paras',
  'Due Date: 27-11-2026',
];
const task = [...requiredTask, 'Description: Pack and label: 200 sarees.'];

describe('WhatsApp TASK syntax', () => {
  it('parses a structured message with CRLF and preserves colons in values', () => {
    expect(parseTaskCommand(task.join('\r\n'))).toEqual({
      company: 'Paras Saree',
      subcategory: 'Store 1',
      department: 'Dispatch',
      title: 'Pack 200 sarees',
      assignee: 'Paras',
      dueDate: '2026-11-27',
      displayDate: '27-11-2026',
      description: 'Pack and label: 200 sarees.',
      isImportant: false,
    });
  });

  it('marks a task important only from the explicit Important field', () => {
    expect(
      parseTaskCommand([...task, 'Important: YeS'].join('\n'))?.isImportant,
    ).toBe(true);
    expect(
      parseTaskCommand(
        task.join('\n').replace('Pack 200', 'Important: Pack 200'),
      )?.isImportant,
    ).toBe(false);
  });

  it.each(['Important:', 'Important: true', 'Important: no'])(
    'rejects the unsupported marker %s',
    (marker) => {
      expect(() => parseTaskCommand([...task, marker].join('\n'))).toThrow(
        'Check the value for Important.',
      );
    },
  );

  it('rejects duplicate Important fields', () => {
    expect(() =>
      parseTaskCommand(
        [...task, 'Important: yes', 'Important: yes'].join('\n'),
      ),
    ).toThrow('Important must appear once.');
  });

  it.each(requiredTask.slice(2))('requires %s', (line) => {
    expect(() =>
      parseTaskCommand(task.filter((value) => value !== line).join('\n')),
    ).toThrow(line.split(':')[0] + ' is required.');
  });

  it.each([
    ['omitted', []],
    ['empty', ['Description:']],
    ['whitespace-only', ['Description:  \t  ']],
  ])('normalizes %s description to an empty string', (_label, lines) => {
    expect(parseTaskCommand([...requiredTask, ...lines].join('\n'))).toEqual({
      ...parseTaskCommand(task.join('\n')),
      description: '',
    });
  });

  it('rejects a duplicate description even when the second value is empty', () => {
    expect(() =>
      parseTaskCommand([...task, 'Description:'].join('\n')),
    ).toThrow('Description must appear once.');
  });

  it('keeps the 10,000-character description limit', () => {
    const text = 'x'.repeat(10_000);
    const body = [...requiredTask, 'Description: ' + text].join('\n');
    expect(parseTaskCommand(body)?.description).toBe(text);
    expect(() => parseTaskCommand(body + 'x')).toThrow(
      'Check the value for Description.',
    );
  });

  it.each([
    ['NUL', '\u0000'],
    ['control character', '\u0001'],
    ['tab within text', '\t'],
    ['DEL', '\u007f'],
  ])('rejects %s in a description', (_label, character) => {
    const body = [
      ...requiredTask,
      'Description: Pack' + character + 'today',
    ].join('\n');
    expect(() => parseTaskCommand(body)).toThrow(
      'Check the value for Description.',
    );
  });

  it.each(['2026-11-27', '31-11-2026', '29-02-2026', '01-01-0000'])(
    'rejects invalid date %s',
    (date) => {
      const body = task.join('\n').replace('27-11-2026', date);
      expect(() => parseTaskCommand(body)).toThrow('DD-MM-YYYY');
    },
  );

  it('rejects duplicate and unknown fields and ignores non-task messages', () => {
    expect(() =>
      parseTaskCommand([...task, 'Title: Again'].join('\n')),
    ).toThrow('Title must appear once.');
    expect(() => parseTaskCommand([...task, 'ID: 123'].join('\n'))).toThrow(
      'Use the TASK fields, one per line. Description is optional.',
    );
    expect(parseTaskCommand('PARAS: CONFIRM obsolete')).toBeNull();
  });
});

describe('Meta WhatsApp transport', () => {
  const client = new MetaWhatsappClient();
  const original = process.env;
  const assignmentValues = [
    'Paras',
    'Paras Saree',
    'Store 1',
    'Dispatch',
    'Pack',
    '27-11-2026',
  ];
  const description = 'Pack and label: 200 sarees.';
  const taskId = 'TSK-A7K29P';
  const response = (body: object, status = 200) =>
    new Response(JSON.stringify(body), { status });
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    process.env = {
      NODE_ENV: 'development',
      WHATSAPP_PHONE_NUMBER_ID: '123456',
      WHATSAPP_GRAPH_API_TOKEN: 'fixture-token',
      WHATSAPP_GRAPH_API_VERSION: 'v25.0',
      WHATSAPP_TASK_ASSIGNMENT_LANGUAGE: 'en_US',
    };
    fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(response({ messages: [{ id: 'wamid.fixture' }] }));
  });

  afterEach(() => {
    process.env = original;
    jest.restoreAllMocks();
  });

  it('reports submission only after receiving a provider message ID', async () => {
    await expect(client.sendText('+919000001001', 'Created')).resolves.toEqual({
      state: 'SUBMITTED',
      messageId: 'wamid.fixture',
    });
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v25.0/123456/messages');
    expect(options.headers.Authorization).toBe('Bearer fixture-token');
    expect(JSON.parse(options.body)).toEqual({
      messaging_product: 'whatsapp',
      to: '919000001001',
      type: 'text',
      text: { body: 'Created' },
    });
  });

  it.each([undefined, null, '   '])(
    'sends a nonempty seventh parameter for a missing description (%s)',
    async (missingDescription) => {
      await client.sendAssignment(
        '+919000001001',
        assignmentValues,
        missingDescription,
      );
      const template = JSON.parse(fetchMock.mock.calls[0][1].body).template;
      expect(template.components[0].parameters).toEqual(
        [...assignmentValues, 'No description provided.'].map((text) => ({
          type: 'text',
          text,
        })),
      );
    },
  );

  it('sends TASK_ASSIGNED header and body parameters as separate components', async () => {
    const bodyValues = [
      'Paras',
      taskId,
      'Admin Name',
      'Paras Saree',
      'Store 1',
      'Dispatch',
      'Pack',
      '27-11-2026',
    ];
    await client.sendAssignment(
      '+919000001001',
      bodyValues,
      description,
      taskId,
    );

    const template = JSON.parse(fetchMock.mock.calls[0][1].body).template;
    expect(template.components).toEqual([
      {
        type: 'header',
        parameters: [{ type: 'text', text: taskId }],
      },
      {
        type: 'body',
        parameters: [...bodyValues, description].map((text) => ({
          type: 'text',
          text,
        })),
      },
    ]);
    expect(template.components[0].parameters[0].text).toBe(
      template.components[1].parameters[1].text,
    );
  });

  it('preserves sanitized Meta diagnostics and reports rendered parameter lengths', async () => {
    const taskId = 'TSK-A7K29P';
    const assignee = 'Sensitive Assignee';
    const assignedBy = 'Sensitive Admin';
    const company = 'Sensitive Company';
    const subcategory = 'Sensitive Subcategory';
    const department = 'Dispatch';
    const title = 'Sensitive Task Title';
    const dueDate = '27-11-2026';
    const privateDescription = 'Sensitive description containing 12345';
    const values = [
      assignee,
      taskId,
      assignedBy,
      company,
      subcategory,
      department,
      title,
      dueDate,
    ];
    fetchMock.mockResolvedValue(
      response(
        {
          error: {
            code: 132005,
            message: values.join(' | ') + ' | ' + privateDescription,
            error_subcode: 2494108,
            error_data: { details: privateDescription },
            fbtrace_id: 'AbC123_trace-456',
          },
        },
        400,
      ),
    );

    const result = await client.sendAssignment(
      '+919000001001',
      values,
      privateDescription,
      taskId,
    );

    expect(result).toMatchObject({
      state: 'FAILED',
      code: 'META_132005',
      metaError: {
        code: 132005,
        error_subcode: 2494108,
        fbtrace_id: 'AbC123_trace-456',
      },
      assignmentTemplateDiagnostics: {
        headerRenderedLength: 41,
        bodyParameterLengths: [18, 10, 15, 17, 21, 8, 20, 10, 38],
        renderedBodyLength: 343,
      },
    });
    expect(result.state).toBe('FAILED');
    if (result.state !== 'FAILED') throw new Error('Expected Meta rejection');
    expect(result.metaError?.message).toBeDefined();
    expect(result.metaError?.error_data?.details).toBeDefined();
    const diagnostics = JSON.stringify(result);
    for (const sensitive of [
      '+919000001001',
      'fixture-token',
      assignee,
      taskId,
      assignedBy,
      company,
      subcategory,
      department,
      title,
      privateDescription,
    ]) {
      expect(diagnostics).not.toContain(sensitive);
    }
  });

  it('skips Meta when the assignment template language is missing', async () => {
    delete process.env.WHATSAPP_TASK_ASSIGNMENT_LANGUAGE;
    await expect(
      client.sendAssignment('+919000001001', assignmentValues, description),
    ).resolves.toEqual({
      state: 'FAILED',
      code: 'ASSIGNMENT_TEMPLATE_NOT_CONFIGURED',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses WHATSAPP_GRAPH_API_TOKEN for both sends and sanitizes Meta error 190', async () => {
    process.env.WHATSAPP_GRAPH_API_TOKEN = ' rotated-fixture-token ';
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        response(
          {
            error: {
              code: 190,
              error_subcode: 463,
              message: 'private token validation details',
            },
          },
          401,
        ),
      ),
    );

    const expected = { state: 'FAILED', code: 'META_190' };
    await expect(
      client.sendText('+919000001001', 'Assigned'),
    ).resolves.toMatchObject(expected);
    await expect(
      client.sendAssignment('+919000001002', assignmentValues, description),
    ).resolves.toMatchObject(expected);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, request] of fetchMock.mock.calls) {
      expect(request.headers.Authorization).toBe(
        'Bearer rotated-fixture-token',
      );
    }
  });

  it('records a sanitized provider rejection and distinguishes an uncertain outcome', async () => {
    fetchMock.mockResolvedValueOnce(
      response(
        { error: { code: 131000, message: 'private provider detail' } },
        400,
      ),
    );
    await expect(
      client.sendText('+919000001001', 'Created'),
    ).resolves.toMatchObject({
      state: 'FAILED',
      code: 'META_131000',
    });
    fetchMock.mockResolvedValueOnce(response({}));
    await expect(client.sendText('+919000001001', 'Created')).resolves.toEqual({
      state: 'UNCERTAIN',
      code: 'MISSING_PROVIDER_MESSAGE_ID',
    });
    fetchMock.mockRejectedValueOnce(new Error('synthetic timeout'));
    await expect(client.sendText('+919000001001', 'Created')).resolves.toEqual({
      state: 'UNCERTAIN',
      code: 'META_TRANSPORT_ERROR',
    });
  });
});
