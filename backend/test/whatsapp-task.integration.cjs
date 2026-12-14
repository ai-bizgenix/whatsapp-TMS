'use strict';

const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');

module.exports = async function verifyWhatsAppTasks({
  http,
  upgraded,
  adminSession,
  loginPassword,
  company,
  employee,
  supervisor,
  subcategory,
  department,
  outsideScope,
  replies,
  interactiveMessages,
  employeeTemplates,
  legacyTemplates,
  delivery,
}) {
  const ownerPhone = '+919000001001';
  const employeePhone = '+919000001002';
  const supervisorPhone = '+919000001003';
  const [[owner]] = await upgraded.query(
    "UPDATE public.users SET whatsapp_number = $1, whatsapp_verified_at = now() WHERE email = 'admin@tms.invalid' RETURNING id",
    [ownerPhone],
  );
  const team = {};
  for (const [role, employeeId, number] of [
    ['EMPLOYEE', employee.id, employeePhone],
    ['SUPERVISOR', supervisor.id, supervisorPhone],
  ]) {
    const [membership] = await upgraded.query(
      'SELECT user_id FROM public.company_memberships WHERE company_id = $1 AND employee_id = $2 AND role = $3 AND is_active',
      [company.id, employeeId, role],
    );
    team[role] = membership.user_id;
    await upgraded.query(
      'UPDATE public.employees SET whatsapp_number = $3, whatsapp_verified_at = now() WHERE company_id = $1 AND id = $2',
      [company.id, employeeId, number],
    );
  }
  const config = {
    WHATSAPP_APP_SECRET: 'fixture-secret',
    WHATSAPP_VERIFY_TOKEN: 'fixture-verification',
    WHATSAPP_PHONE_NUMBER_ID: '123456',
    WHATSAPP_TEAM_USER_IDS: Object.values(team).join(','),
    WHATSAPP_TASK_NOTIFICATION_TEST_MODE: 'false',
    TMS_DISABLE_WHATSAPP: 'false',
  };
  const previous = Object.fromEntries(
    [
      ...Object.keys(config),
      'NODE_ENV',
      'CI',
      'VERCEL',
    ].map((key) => [key, process.env[key]]),
  );
  const fields = {
    Company: company.name,
    Subcategory: subcategory.name,
    Department: department.name,
    Title: 'Pack 200 sarees',
    'Assign To': employee.name,
    'Due Date': '27-11-2026',
    Description: 'Pack and label 200 sarees.',
  };
  const command = (changes = {}) =>
    [
      'TASK',
      '',
      ...Object.entries({ ...fields, ...changes })
        .filter(([, value]) => value !== null)
        .map(([key, value]) => key + ': ' + value),
    ].join('\n');
  const send = (
    id,
    phone,
    body,
    { signatureOk = true, channel = config.WHATSAPP_PHONE_NUMBER_ID } = {},
  ) => {
    const raw = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: channel },
                messages: [
                  {
                    id,
                    from: phone.slice(1),
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    ...(typeof body === 'string'
                      ? { type: 'text', text: { body } }
                      : body),
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const digest = createHmac('sha256', config.WHATSAPP_APP_SECRET)
      .update(raw)
      .digest('hex');
    return http
      .post('/api/whatsapp/webhook')
      .set('Content-Type', 'application/json')
      .set(
        'X-Hub-Signature-256',
        'sha256=' + (signatureOk ? digest : '0'.repeat(64)),
      )
      .send(raw)
      .expect(signatureOk ? 200 : 401);
  };
  const tasks = () =>
    upgraded.query(
      `SELECT t.id, t.reference_id, t.department_id, t.created_by_user_id, t.description, t.due_at, a.employee_id, a.id AS assignment_id,
       h.action, h.actor_user_id, h.new_assignees, w.provider_message_id AS inbound_id,
       t.status AS task_status, a.status AS assignment_status,
       a.started_at = a.assigned_at AS started_on_assignment,
       t.started_at = a.started_at AS parent_started_on_assignment,
       NOT EXISTS (
         SELECT 1 FROM public.task_progress_updates p
         WHERE p.company_id = a.company_id AND p.assignment_id = a.id
       ) AS empty_progress_history
     FROM public.tasks t
     JOIN public.task_assignments a ON a.company_id = t.company_id AND a.task_id = t.id
     JOIN public.task_assignment_history h ON h.company_id = t.company_id AND h.task_id = t.id
     JOIN public.whatsapp_messages w ON w.company_id = t.company_id AND w.id = t.origin_message_id
     WHERE t.company_id = $1 AND t.origin = 'WHATSAPP'`,
      [company.id],
    );
  const expectAutoStarted = (saved) => {
    assert.equal(saved.task_status, 'IN_PROGRESS');
    assert.equal(saved.assignment_status, 'IN_PROGRESS');
    assert.equal(saved.started_on_assignment, true);
    assert.equal(saved.parent_started_on_assignment, true);
    assert.equal(saved.empty_progress_history, true);
  };
  const assignedBy = async (userId) => {
    const [{ display_name: name }] = await upgraded.query(
      'SELECT display_name FROM public.users WHERE id = $1',
      [userId],
    );
    return name;
  };
  const expectedEmployeeTemplate = async (number, assignee, actor) => ({
    number,
    name: 'new_task_assigned',
    language: 'en',
    values: [
      assignee.name,
      await assignedBy(actor),
      fields.Title,
      fields['Due Date'],
    ],
  });

  try {
    Object.assign(process.env, config);
    const initialEmployeeTemplates = employeeTemplates.length;
    const initialLegacyTemplates = legacyTemplates.length;
    const initialInteractiveMessages = interactiveMessages.length;
    const verification = { 'hub.mode': 'subscribe', 'hub.challenge': '12345' };
    await http
      .get('/api/whatsapp/webhook')
      .query({ ...verification, 'hub.verify_token': 'wrong' })
      .expect(403);
    await http
      .get('/api/whatsapp/webhook')
      .query({
        ...verification,
        'hub.verify_token': config.WHATSAPP_VERIFY_TOKEN,
      })
      .expect(200, '12345');
    await send('bad-signature', ownerPhone, command(), { signatureOk: false });
    await send('wrong-channel', ownerPhone, command(), { channel: '67890' });
    await send('legacy-format', ownerPhone, 'COMPANY: legacy command');
    assert.equal(replies.length, 0);

    for (const [id, phone, actor, recipient, assignee] of [
      ['admin-employee', ownerPhone, owner.id, employeePhone, employee],
      ['admin-supervisor', ownerPhone, owner.id, supervisorPhone, supervisor],
      [
        'wamid.supervisor-employee',
        supervisorPhone,
        team.SUPERVISOR,
        employeePhone,
        employee,
      ],
    ]) {
      const body = command({ 'Assign To': assignee.name });
      const previousTemplates = employeeTemplates.length;
      if (id === 'admin-employee') {
        await Promise.all([send(id, phone, body), send(id, phone, body)]);
      } else {
        await send(id, phone, body);
      }
      const [saved] = (await tasks()).filter((task) => task.inbound_id === id);
      expectAutoStarted(saved);
      assert.equal(saved.department_id, department.id);
      assert.equal(saved.created_by_user_id, actor);
      assert.equal(saved.actor_user_id, actor);
      assert.equal(saved.action, 'INITIAL');
      assert.deepEqual(saved.new_assignees, [
        { id: assignee.id, name: assignee.name },
      ]);
      assert.equal(saved.employee_id, assignee.id);
      assert.match(saved.reference_id, /^TSK-[A-Z0-9]{6}$/);
      assert.equal(saved.description, fields.Description);
      assert.equal(saved.due_at.toISOString(), '2026-11-27T18:29:59.000Z');
      assert.equal(replies.at(-1).number, phone);
      assert.equal(replies.at(-1).message.split('\n')[0], 'Task assigned successfully!');
      const isSupervisor = assignee.id === supervisor.id;
      assert.deepEqual(
        employeeTemplates.slice(previousTemplates),
        isSupervisor
          ? []
          : [await expectedEmployeeTemplate(recipient, assignee, actor)],
      );
      const intents = await upgraded.query(
        `SELECT content->>'purpose' AS purpose, state, attempt_count, assignment_id, last_error_code
         FROM public.whatsapp_messages
         WHERE company_id = $1 AND task_id = $2 AND direction = 'OUTBOUND'
         ORDER BY purpose`,
        [company.id, saved.id],
      );
      const confirmation = {
        purpose: 'TASK_CREATED',
        state: 'SUBMITTED',
        attempt_count: 1,
        assignment_id: null,
        last_error_code: null,
      };
      assert.deepEqual(
        intents,
        isSupervisor
          ? [
              {
                purpose: 'SUPERVISOR_TASK_ASSIGNED',
                state: 'QUEUED',
                attempt_count: 0,
                assignment_id: saved.assignment_id,
                last_error_code: 'RECIPIENT_WINDOW_UNCONFIRMED',
              },
              confirmation,
            ]
          : [
              {
                purpose: 'EMPLOYEE_TASK_ASSIGNED',
                state: 'SUBMITTED',
                attempt_count: 1,
                assignment_id: saved.assignment_id,
                last_error_code: null,
              },
              confirmation,
            ],
      );
    }
    assert.equal((await tasks()).length, 3);
    assert.equal(replies.length, 3);
    assert.equal(employeeTemplates.length, initialEmployeeTemplates + 2);
    assert.equal(legacyTemplates.length, initialLegacyTemplates);
    assert.equal(interactiveMessages.length, initialInteractiveMessages);
    for (const [id, phone, body, error] of [
      ['unknown-sender', '+919000001099', command(), /Company access/],
      ['employee-blocked', employeePhone, command(), /role cannot/],
      [
        'outside-scope',
        supervisorPhone,
        command({
          Subcategory: outsideScope.subcategory.name,
          Department: outsideScope.department.name,
        }),
        /supervised scope/,
      ],
      [
        'supervisor-recipient',
        supervisorPhone,
        command({ 'Assign To': supervisor.name }),
        /active assignee/,
      ],
      [
        'invalid-company',
        ownerPhone,
        command({ Company: 'Unknown company' }),
        /Company access/,
      ],
      [
        'invalid-subcategory',
        ownerPhone,
        command({ Subcategory: 'Unknown subcategory' }),
        /Subcategory not found/,
      ],
      [
        'invalid-department',
        ownerPhone,
        command({ Department: outsideScope.department.name }),
        /active department/,
      ],
      [
        'invalid-assignee',
        ownerPhone,
        command({ 'Assign To': 'Unknown recipient' }),
        /active assignee/,
      ],
      [
        'missing-field',
        ownerPhone,
        command({ Title: null }),
        /Title is required/,
      ],
      [
        'duplicate-field',
        ownerPhone,
        command() + '\nTitle: duplicate',
        /Title must appear once/,
      ],
    ]) {
      await send(id, phone, body);
      assert.equal(replies.at(-1).number, phone);
      assert.match(replies.at(-1).message, error);
    }
    assert.equal((await tasks()).length, 3);
    assert.equal(employeeTemplates.length, initialEmployeeTemplates + 2);
    assert.equal(legacyTemplates.length, initialLegacyTemplates);

    const rename = (name) =>
      upgraded.query(
        'UPDATE public.employees SET name = $3 WHERE company_id = $1 AND id = $2',
        [company.id, supervisor.id, name],
      );
    await rename(employee.name);
    try {
      await send('ambiguous-assignee', ownerPhone, command());
      assert.match(replies.at(-1).message, /More than one eligible assignee/);
      assert.equal((await tasks()).length, 3);
      assert.equal(employeeTemplates.length, initialEmployeeTemplates + 2);
      assert.equal(legacyTemplates.length, initialLegacyTemplates);
    } finally {
      await rename(supervisor.name);
    }

    delivery.assignmentFails = true;
    await send('provider-failure', ownerPhone, command());
    const allTasks = await tasks();
    assert.equal(allTasks.length, 4);
    const saved = allTasks.find(
      (task) => task.inbound_id === 'provider-failure',
    );
    expectAutoStarted(saved);
    const outcomes = await upgraded.query(
      `SELECT content->>'purpose' AS purpose, state, provider_message_id, last_error_code
       FROM public.whatsapp_messages WHERE company_id = $1 AND task_id = $2 AND direction = 'OUTBOUND'
       ORDER BY purpose`,
      [company.id, saved.id],
    );
    assert.deepEqual(outcomes, [
      {
        purpose: 'EMPLOYEE_TASK_ASSIGNED',
        state: 'FAILED',
        provider_message_id: null,
        last_error_code: 'META_131000',
      },
      {
        purpose: 'TASK_CREATED',
        state: 'SUBMITTED',
        provider_message_id: 'fixture-text-' + replies.length,
        last_error_code: null,
      },
    ]);
    await send('provider-failure', ownerPhone, command());
    assert.equal((await tasks()).length, 4);
    assert.equal(employeeTemplates.length, initialEmployeeTemplates + 3);
    assert.equal(legacyTemplates.length, initialLegacyTemplates);
    delivery.assignmentFails = false;
    console.log(
      'PASS: signed structured WhatsApp tasks, all three role workflows, validation, replay and provider failure.',
    );

    const unverifiedPhone = '+919000005030';
    const { body: unverified } = await http
      .post('/api/employees')
      .set('Authorization', adminSession.bearer)
      .set('X-Company-Id', company.id)
      .send({
        name: 'Unverified notification fixture',
        phone: unverifiedPhone,
        roles: ['EMPLOYEE'],
        loginEnabled: true,
        loginEmail: 'unverified-whatsapp-fixture@tms.invalid',
        password: loginPassword,
        organizationDepartmentIds: [department.id],
      })
      .expect(201);
    assert.equal(unverified.whatsappVerified, false);

    process.env.NODE_ENV = 'development';
    process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'true';
    delete process.env.CI;
    delete process.env.VERCEL;
    const testCommand = command({ 'Assign To': unverified.name });
    const replyCount = replies.length;
    const diagnosticTemplateCount = legacyTemplates.length;
    const employeeTemplateCount = employeeTemplates.length;
    const expectedTestTemplate = (number, assignee) => ({
      number,
      values: [
        assignee.name,
        company.name,
        subcategory.name,
        department.name,
        fields.Title,
        fields['Due Date'],
      ],
      description: fields.Description,
    });
    await send('unverified-no-window', ownerPhone, testCommand);
    assert.equal(replies.length, replyCount);
    await send('unverified-inbound-other-channel', unverifiedPhone, 'Hi', {
      channel: '67890',
    });
    await send('unverified-window-wrong-channel', ownerPhone, testCommand);
    assert.equal(replies.length, replyCount);
    await send('unverified-inbound', unverifiedPhone, 'Hi');
    await send('unverified-wrong-department', ownerPhone, command({
      'Assign To': unverified.name,
      Subcategory: outsideScope.subcategory.name,
      Department: outsideScope.department.name,
    }));
    assert.equal(replies.length, replyCount);
    assert.equal(legacyTemplates.length, diagnosticTemplateCount);
    await send('unverified-local-test', ownerPhone, testCommand);
    assert.equal(replies.length, replyCount);
    assert.deepEqual(legacyTemplates.slice(diagnosticTemplateCount), [
      expectedTestTemplate(unverifiedPhone, unverified),
    ]);
    const [notification] = await upgraded.query(
      `SELECT state, task_id FROM public.whatsapp_messages
       WHERE company_id = $1 AND employee_id = $2 AND content->>'purpose' = 'TASK_NOTIFICATION_TEST'`,
      [company.id, unverified.id],
    );
    assert.deepEqual(notification, { state: 'SUBMITTED', task_id: null });
    assert.equal((await tasks()).length, 4);

    await send('verified-test-window', employeePhone, 'Hi');
    await send('verified-notification-only', ownerPhone, command());
    assert.equal(replies.length, replyCount);
    assert.equal(legacyTemplates.length, diagnosticTemplateCount + 2);
    assert.deepEqual(
      legacyTemplates.at(-1),
      expectedTestTemplate(employeePhone, employee),
    );
    assert.equal(employeeTemplates.length, employeeTemplateCount);
    assert.equal((await tasks()).length, 4);

    process.env.NODE_ENV = 'production';
    await send('unverified-production', ownerPhone, testCommand);
    assert.equal(replies.at(-1).number, ownerPhone);
    assert.match(replies.at(-1).message, /^Task assigned successfully!/);
    const productionTask = (await tasks()).find(
      ({ inbound_id }) => inbound_id === 'unverified-production',
    );
    expectAutoStarted(productionTask);
    assert.equal(productionTask.employee_id, unverified.id);
    assert.deepEqual(employeeTemplates.slice(employeeTemplateCount), [
      await expectedEmployeeTemplate(unverifiedPhone, unverified, owner.id),
    ]);
    assert.equal(legacyTemplates.length, diagnosticTemplateCount + 2);
    const [employeeRecord] = await upgraded.query(
      'SELECT whatsapp_verified_at FROM public.employees WHERE company_id = $1 AND id = $2',
      [company.id, unverified.id],
    );
    assert.equal(employeeRecord.whatsapp_verified_at, null);

    const testSupervisorPhone = '+919000001009';
    const { body: testSupervisor } = await http
      .post('/api/employees')
      .set('Authorization', adminSession.bearer)
      .set('X-Company-Id', company.id)
      .send({
        name: 'Test notification Supervisor',
        phone: testSupervisorPhone,
        roles: ['SUPERVISOR'],
        loginEnabled: true,
        loginEmail: 'test-whatsapp-supervisor@tms.invalid',
        password: loginPassword,
        organizationDepartmentIds: [department.id],
        supervisorOrganizationDepartmentIds: [department.id],
      })
      .expect(201);
    assert.equal(testSupervisor.whatsappVerified, false);
    const [{ user_id: testSupervisorUserId }] = await upgraded.query(
      'SELECT user_id FROM public.company_memberships WHERE company_id = $1 AND employee_id = $2',
      [company.id, testSupervisor.id],
    );
    process.env.WHATSAPP_TEAM_USER_IDS += ',' + testSupervisorUserId;

    await send('test-supervisor-production', testSupervisorPhone, testCommand);
    assert.equal(replies.at(-1).number, testSupervisorPhone);
    assert.match(replies.at(-1).message, /^Task assigned successfully!/);
    const supervisorTask = (await tasks()).find(
      ({ inbound_id }) => inbound_id === 'test-supervisor-production',
    );
    expectAutoStarted(supervisorTask);
    assert.equal(supervisorTask.created_by_user_id, testSupervisorUserId);
    assert.equal(supervisorTask.employee_id, unverified.id);
    assert.deepEqual(employeeTemplates.slice(employeeTemplateCount + 1), [
      await expectedEmployeeTemplate(
        unverifiedPhone,
        unverified,
        testSupervisorUserId,
      ),
    ]);
    assert.equal(legacyTemplates.length, diagnosticTemplateCount + 2);

    process.env.NODE_ENV = 'development';
    const supervisorReplyCount = replies.length;
    await send('test-supervisor-development', testSupervisorPhone, testCommand);
    assert.equal(replies.length, supervisorReplyCount);
    assert.equal(employeeTemplates.length, employeeTemplateCount + 2);
    assert.equal(legacyTemplates.length, diagnosticTemplateCount + 3);
    assert.deepEqual(
      legacyTemplates.at(-1),
      expectedTestTemplate(unverifiedPhone, unverified),
    );
    assert.equal((await tasks()).length, 6);
    const [supervisorRecord] = await upgraded.query(
      'SELECT whatsapp_verified_at FROM public.employees WHERE company_id = $1 AND id = $2',
      [company.id, testSupervisor.id],
    );
    assert.equal(supervisorRecord.whatsapp_verified_at, null);
    console.log('PASS: development notification-only mode, exact inbound window, department scope, and production assignment to registered numbers.');

    process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'false';
    const warmSupervisorCommand = command({ 'Assign To': supervisor.name });
    await send('wamid.admin-supervisor-warm', ownerPhone, warmSupervisorCommand);
    const warmSupervisorTask = (await tasks()).find(
      ({ inbound_id }) => inbound_id === 'wamid.admin-supervisor-warm',
    );
    expectAutoStarted(warmSupervisorTask);
    assert.equal(warmSupervisorTask.employee_id, supervisor.id);
    assert.equal(employeeTemplates.length, employeeTemplateCount + 2);
    assert.equal(legacyTemplates.length, diagnosticTemplateCount + 3);
    const [supervisorMessage] = interactiveMessages.slice(
      initialInteractiveMessages,
    );
    assert.equal(interactiveMessages.length, initialInteractiveMessages + 1);
    assert.equal(supervisorMessage.number, supervisorPhone);
    assert.equal(supervisorMessage.payload.type, 'list');
    assert.deepEqual(supervisorMessage.payload.body, {
      text: [
        '*NEW TASK*',
        '*Task: ' + fields.Title + '*',
        'Assigned by: ' + (await assignedBy(owner.id)),
        'Due date: ' + fields['Due Date'],
      ].join('\n'),
    });
    const [section] = supervisorMessage.payload.action.sections;
    assert.deepEqual(supervisorMessage.payload.action, {
      button: 'Forward to Employee',
      sections: [section],
    });
    assert.equal(section.title, 'Employees');
    assert.deepEqual(section.rows.map(({ title, description }) => ({ title, description })), [
      {
        title: employee.name,
        description: 'Employee 1',
      },
      { title: 'Unverified notification…', description: 'Employee 2' },
    ]);
    for (const { id } of section.rows) assert.match(id, /^st_[a-f0-9-]{36}$/);
    const [supervisorIntent] = await upgraded.query(
      `SELECT state, attempt_count, provider_message_id, content->'offers' AS offers FROM public.whatsapp_messages
       WHERE company_id = $1 AND assignment_id = $2 AND content->>'purpose' = 'SUPERVISOR_TASK_ASSIGNED'`,
      [company.id, warmSupervisorTask.assignment_id],
    );
    assert.deepEqual(supervisorIntent, {
      state: 'SUBMITTED',
      attempt_count: 1,
      provider_message_id: supervisorMessage.messageId,
      offers: [
        { id: section.rows[0].id, employeeId: employee.id },
        { id: section.rows[1].id, employeeId: unverified.id },
      ],
    });

    await send('dashboard-root', ownerPhone, 'ALL TASKS');
    const rootMenu = interactiveMessages.find(
      ({ number, payload }) => number === ownerPhone && payload.type === 'list',
    );
    assert.equal(rootMenu?.number, ownerPhone);
    const choice = rootMenu.payload.action.sections[0].rows[0];
    const dashboardEvent = {
      type: 'interactive',
      context: { id: rootMenu.messageId },
      interactive: { type: 'list_reply', list_reply: { id: choice.id } },
    };
    const sessionState = async () => (
      await upgraded.query(
        `SELECT s.version, s.context->>'level' AS level
         FROM public.whatsapp_dashboard_sessions s
         JOIN public.whatsapp_dashboard_events e USING (sender_key, user_id)
         WHERE e.event_id = 'dashboard-root'`,
      )
    )[0];
    assert.deepEqual(await sessionState(), { version: 1, level: 'COMPANIES' });
    const initialMenus = interactiveMessages.length;
    await send('dashboard-root', ownerPhone, 'ALL TASKS');
    await send('dashboard-wrong-sender', employeePhone, dashboardEvent);
    assert.equal(interactiveMessages.length, initialMenus);
    assert.deepEqual(await sessionState(), { version: 1, level: 'COMPANIES' });
    await send('dashboard-choose-company', ownerPhone, dashboardEvent);
    const chosen = await sessionState();
    assert.equal(chosen.version, 2);
    assert.ok(['SUBCATEGORIES', 'DEPARTMENTS'].includes(chosen.level));
    const resultingMenus = interactiveMessages.length;
    await send('dashboard-choose-company', ownerPhone, dashboardEvent);
    assert.equal(interactiveMessages.length, resultingMenus);
    assert.deepEqual(await sessionState(), chosen);
    console.log('PASS: WhatsApp dashboard session persistence, signed navigation, sender isolation, and replay deduplication.');
  } finally {
    delivery.assignmentFails = false;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};
