'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { DataSource } = require('typeorm');
const { databaseOptions } = require('../src/database/connection-options.ts');
const {
  createDriveFixture,
  verifyTaskProgressPhotos,
} = require('./task-progress-photos.integration.cjs');
const verifyTaskDailyUpdate = require('./task-daily-update.integration.cjs');
const verifyTaskHierarchy = require('./task-hierarchy.integration.cjs');
const {
  verifyHierarchyTaskReport,
  verifyTemporaryTaskReport,
} = require('./daily-task-report.integration.cjs');
const verifyTemporaryEmployees = require('./temporary-employees.integration.cjs');

async function main() {
  const config = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  for (const connection of [config.admin, config.runtime]) {
    const url = new URL(connection);
    assert.equal(url.protocol, 'postgresql:');
    assert.equal(url.hostname, '127.0.0.1');
    assert.match(url.pathname, /^\/tms_progress_app(?:_\d+)?$/);
    assert.ok(url.port);
    assert.equal(url.search, '');
    assert.equal(url.hash, '');
  }
  const upgraded = new DataSource(
    databaseOptions({ DATABASE_URL: config.admin }),
  );
  const runtime = new DataSource(
    databaseOptions({ DATABASE_URL: config.runtime }),
  );
  const dataSource = require.resolve('../src/database/data-source.ts');
  require.cache[dataSource] = {
    id: dataSource,
    filename: dataSource,
    loaded: true,
    exports: { ensureDataSourceInitialized: async () => runtime },
  };
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  const { Test } = require('@nestjs/testing');
  const http = require('supertest');
  const { issueSessionToken } = require('../src/modules/auth/credentials.ts');
  const { CoreService } = require('../src/modules/core/core.service.ts');
  const { AssistanceModule } = require('../src/modules/assistance/assistance.module.ts');
  const { TaskService } = require('../src/modules/task/task.service.ts');
  const { TaskController } = require('../src/modules/task/task.controller.ts');
  const {
    TaskRescheduleController, TaskRescheduleNotificationsController,
  } = require('../src/modules/task/task-reschedule.controller.ts');
  const { TaskRescheduleService } = require('../src/modules/task/task-reschedule.service.ts');
  const { DashboardService } = require('../src/modules/dashboard/dashboard.service.ts');
  const { TaskDeletionNotificationsController } = require('../src/modules/task/task-deletion-notifications.controller.ts');
  const { TaskDeletionNotifications } = require('../src/modules/task/task-deletion-notifications.ts');
  const { TaskReportingNotificationsController } = require('../src/modules/task/task-reporting-notifications.controller.ts');
  const { TaskReportingNotifications } = require('../src/modules/task/task-reporting-notifications.ts');
  const {
    EmployeeController,
  } = require('../src/modules/employee/employee.controller.ts');
  const {
    EmployeeService,
  } = require('../src/modules/employee/employee.service.ts');
  const {
    ReportController,
  } = require('../src/modules/report/report.controller.ts');
  const {
    ReportPhotoController,
  } = require('../src/modules/report/report-photo.controller.ts');
  const { ReportService } = require('../src/modules/report/report.service.ts');
  const {
    WhatsAppSupervisorActionsService,
  } = require('../src/modules/whatsapp/whatsapp-supervisor-actions.service.ts');
  const {
    TemporaryEmployeesController,
  } = require('../src/modules/temporary-employees/temporary-employees.controller.ts');
  const {
    TemporaryEmployeesService,
  } = require('../src/modules/temporary-employees/temporary-employees.service.ts');

  let app;
  try {
    await upgraded.initialize();
    await runtime.initialize();
    const [{ empty }] = await upgraded.query(
      'SELECT NOT EXISTS (SELECT FROM public.companies) AS empty',
    );
    assert.equal(
      empty,
      true,
      'The app fixture requires a fresh disposable database.',
    );
    const [{ installed }] = await upgraded.query(
      "SELECT to_regclass('public.task_comments') IS NOT NULL AS installed",
    );
    assert.equal(installed, true);
    const [company, otherCompany] = await upgraded.query(
      "INSERT INTO public.companies (name, whatsapp_prefix, timezone, allows_subcategories) VALUES ('Saree fixture', 'PARAS SAREE ART', 'Asia/Kolkata', true), ('Real estate fixture', 'AN', 'Asia/Kolkata', false) RETURNING id",
    );
    const [psa, pdc] = await upgraded.query(
      "INSERT INTO public.subcategories (company_id, name, code) VALUES ($1, 'PSA', 'PSA'), ($1, 'PDC', 'PDC') RETURNING id",
      [company.id],
    );
    const [floor, stock, accountsA] = await upgraded.query(
      "INSERT INTO public.departments (company_id, name, subcategory_id) VALUES ($1, 'Floor', $3), ($1, 'Stock', $4), ($2, 'Accounts', NULL) RETURNING id, name",
      [company.id, otherCompany.id, psa.id, pdc.id],
    );
    const [admin] = await upgraded.query(
      "INSERT INTO public.users (email, display_name, password_hash, role) VALUES ('admin@handoff.invalid', 'Admin', 'unused', 'ADMIN') RETURNING id",
    );
    await upgraded.query(
      "INSERT INTO public.company_memberships (company_id, user_id, role) VALUES ($1, $3, 'ADMIN'), ($2, $3, 'ADMIN')",
      [company.id, otherCompany.id, admin.id],
    );
    const session = ({ id }) => ({ id, bearer: issueSessionToken(id, 1) });
    const storeLeads = [];
    for (const [name, department] of [
      ['First', floor],
      ['Second', stock],
    ]) {
      const [leader] = await upgraded.query(
        'INSERT INTO public.employees (company_id, name) VALUES ($1, $2) RETURNING id',
        [company.id, name],
      );
      const [user] = await upgraded.query(
        "INSERT INTO public.users (email, display_name, password_hash, role) VALUES ($1, $2, 'unused', 'SUPERVISOR') RETURNING id",
        [name.toLowerCase() + '@handoff.invalid', name],
      );
      await upgraded.query(
        "INSERT INTO public.company_memberships (company_id, user_id, role, employee_id) VALUES ($1, $2, 'SUPERVISOR', $3)",
        [company.id, user.id, leader.id],
      );
      await upgraded.query(
        "INSERT INTO public.supervisor_departments (company_id, supervisor_user_id, department_id, role) VALUES ($1, $2, $3, 'SUPERVISOR')",
        [company.id, user.id, department.id],
      );
      await upgraded.query(
        'INSERT INTO public.employee_departments (company_id, employee_id, department_id) VALUES ($1, $2, $3)',
        [company.id, leader.id, department.id],
      );
      storeLeads.push({ leader, session: session(user) });
    }

    const core = new CoreService();
    const drive = createDriveFixture();
    const tasks = new TaskService(core, undefined, undefined, drive.service);
    const module = await Test.createTestingModule({
      imports: [AssistanceModule],
      controllers: [
        TaskRescheduleController,
        TaskRescheduleNotificationsController,
        TaskController,
        TaskDeletionNotificationsController,
        TaskReportingNotificationsController,
        EmployeeController,
        ReportController,
        ReportPhotoController,
        TemporaryEmployeesController,
      ],
      providers: [
        { provide: CoreService, useValue: core },
        { provide: TaskService, useValue: tasks },
        TaskRescheduleService,
        TaskDeletionNotifications,
        TaskReportingNotifications,
        { provide: EmployeeService, useValue: new EmployeeService(core) },
        { provide: ReportService, useValue: new ReportService(core) },
        TemporaryEmployeesService,
      ],
    }).compile();
    app = module.createNestApplication({ logger: ['error'] });
    await app.init();
    const request = http(app.getHttpServer());
    const call = (method, path, credentials, companyId) =>
      request[method](path)
        .set(
          'Authorization',
          credentials.bearer ? 'Bearer ' + credentials.bearer : '',
        )
        .set('X-Company-Id', companyId);
    const login = async (email) => {
      const [user] = await upgraded.query(
        'SELECT id FROM public.users WHERE email = $1',
        [email],
      );
      return session(user);
    };
    const fixtures = {
      call,
      adminSession: session(admin),
      login,
      loginPassword: 'disposable-password',
      company,
      otherCompany,
      floor,
      stock,
      accountsA,
      storeLeads,
      upgraded,
    };
    const verifyReschedules = () => require('./task-reschedule.integration.cjs')({
      ...fixtures, reschedules: module.get(TaskRescheduleService), dashboard: new DashboardService(core),
    });
    if (process.argv[3] === '--push-only') {
      await require('./web-push.integration.cjs')({ ...fixtures, core });
      return;
    }
    if (process.argv[3] === '--reschedules-only') {
      await verifyReschedules();
      return;
    }
    await require('./task-forwarding.integration.cjs')(fixtures);
    const excluded = (
      await call('post', '/employees', fixtures.adminSession, company.id)
        .send({
          name: 'Other shop worker',
          roles: ['EMPLOYEE'],
          loginEnabled: false,
          organizationDepartmentIds: [stock.id],
        })
        .expect(201)
    ).body;
    await require('./task-forwarding-protection.integration.cjs')({
      ...fixtures,
      excluded,
    });
    await verifyTaskProgressPhotos({ ...fixtures, drive });
    await verifyTaskDailyUpdate({ ...fixtures, drive });
    const hierarchy = await verifyTaskHierarchy(fixtures);
    await verifyHierarchyTaskReport({ ...fixtures, hierarchy });

    // Use the real selection service and task writer with a local provider stub.
    const [supervisor] = storeLeads;
    const number = '+12025550100';
    const channel = 'local-handoff-fixture';
    const contextId = 'local-assign-message';
    const replyId = 'local-selected-employee';
    process.env.WHATSAPP_PHONE_NUMBER_ID = channel;
    await upgraded.query(
      'UPDATE public.employees SET whatsapp_number = $2 WHERE id = $1',
      [supervisor.leader.id, number],
    );
    const [recipient] = await upgraded.query(
      "SELECT id FROM public.employees WHERE company_id = $1 AND name = 'Forwarding Fixture Alice'",
      [company.id],
    );
    const task = (
      await call('post', '/tasks', fixtures.adminSession, company.id)
        .send({
          title: 'WhatsApp handoff fixture',
          departmentId: floor.id,
          assignedEmployeeIds: [supervisor.leader.id],
        })
        .expect(201)
    ).body;
    const [source] = await upgraded.query(
      'SELECT id FROM public.task_assignments WHERE company_id = $1 AND task_id = $2',
      [company.id, task.id],
    );
    await upgraded.query(
      `INSERT INTO public.whatsapp_messages
         (company_id, provider_channel_id, direction, kind, state, provider_message_id,
          outbound_intent_key, peer_number, employee_id, task_id, assignment_id, content)
       VALUES ($1, $2, 'OUTBOUND', 'REPLY', 'SUBMITTED', $3, $4, $5, $6, $7, $8, $9::jsonb)`,
      [
        company.id,
        channel,
        contextId,
        'supervisor-assignment:' + source.id,
        number,
        supervisor.leader.id,
        task.id,
        source.id,
        JSON.stringify({
          purpose: 'SUPERVISOR_TASK_ASSIGNED',
          departmentId: floor.id,
          supervisorId: supervisor.session.id,
          authVersion: 1,
          expiresAt: Date.now() + 60000,
          offers: [{ id: replyId, employeeId: recipient.id }],
        }),
      ],
    );
    const actor = await core.actor('Bearer ' + supervisor.session.bearer);
    const replies = [];
    const enqueued = [];
    const dispatched = [];
    const actions = new WhatsAppSupervisorActionsService(
      core,
      {
        resolve: async () => ({
          actor,
          memberships: [{ companyId: company.id }],
        }),
      },
      tasks,
      {
        sendText: async (peer, text) => {
          replies.push({ peer, text });
          return { state: 'SUBMITTED', messageId: 'local-provider-response' };
        },
      },
      {
        enqueue: async (_manager, _company, _actor, assignments) => {
          enqueued.push(...assignments);
          return ['local-employee-intent'];
        },
        dispatch: async (_actor, _company, intents) =>
          dispatched.push(...intents),
      },
    );
    const event = {
      channel,
      number,
      contextId,
      replyId,
      replyType: 'list_reply',
      timestamp: Date.now(),
      messageId: 'local-inbound-action',
    };
    await actions.receive(event);
    await actions.receive(event);
    const [active] = await upgraded.query(
      'SELECT id, employee_id, status FROM public.task_assignments WHERE company_id = $1 AND task_id = $2 AND unassigned_at IS NULL',
      [company.id, task.id],
    );
    assert.equal(active.employee_id, recipient.id);
    assert.equal(active.status, 'IN_PROGRESS');
    const [retired] = await upgraded.query(
      'SELECT unassigned_at FROM public.task_assignments WHERE id = $1',
      [source.id],
    );
    assert.ok(retired.unassigned_at);
    assert.deepEqual(enqueued, [active.id]);
    assert.deepEqual(dispatched, ['local-employee-intent']);
    assert.deepEqual(replies, [
      { peer: number, text: 'Task forwarded to the selected employee.' },
    ]);
    console.log(
      'PASS: WhatsApp selection uses the same handoff and the existing mocked outbound flow once.',
    );
    await verifyTemporaryEmployees(fixtures);
    await require('./temporary-progress.integration.cjs')({
      ...fixtures,
      drive,
    });
    await verifyTemporaryTaskReport(fixtures);
    await require('./temporary-reporting.integration.cjs')(fixtures);
    await verifyReschedules();
  } finally {
    if (app) await app.close();
    for (const source of [runtime, upgraded])
      if (source.isInitialized) await source.destroy();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
