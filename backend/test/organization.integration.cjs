'use strict';

const assert = require('node:assert/strict');
const { Test } = require('@nestjs/testing');
const request = require('supertest');
const { CoreService } = require('../src/modules/core/core.service.ts');
const { AuthModule } = require('../src/modules/auth/auth.module.ts');
const { CompanyModule } = require('../src/modules/company/company.module.ts');
const { TaskModule } = require('../src/modules/task/task.module.ts');
const {
  WhatsAppModule,
} = require('../src/modules/whatsapp/whatsapp.module.ts');
const {
  MetaWhatsappClient,
} = require('../src/modules/whatsapp/meta-whatsapp.client.ts');
const {
  WhatsAppNotificationWindowTracker,
} = require('../src/modules/whatsapp/notification-window-tracker.ts');
const {
  AssistanceModule,
} = require('../src/modules/assistance/assistance.module.ts');
const {
  DashboardModule,
} = require('../src/modules/dashboard/dashboard.module.ts');
const { ReportModule } = require('../src/modules/report/report.module.ts');
const {
  EmployeeModule,
} = require('../src/modules/employee/employee.module.ts');

module.exports = async function verifyOrganization({
  core,
  runtime,
  upgraded,
  adminSession,
  company,
  otherCompany,
  existingEmployee,
  legacyDepartment,
  login,
  loginPassword,
}) {
  const replies = [];
  const interactiveMessages = [];
  const employeeTemplates = [];
  const legacyTemplates = [];
  const delivery = { assignmentFails: false };
  const module = await Test.createTestingModule({
    imports: [
      AuthModule,
      CompanyModule,
      EmployeeModule,
      TaskModule,
      AssistanceModule,
      DashboardModule,
      ReportModule,
      WhatsAppModule,
    ],
  })
    .overrideProvider(CoreService)
    .useValue(core)
    .overrideProvider(WhatsAppNotificationWindowTracker)
    .useValue(new WhatsAppNotificationWindowTracker(null))
    .overrideProvider(MetaWhatsappClient)
    .useValue({
      sendText: async (number, message) => {
        replies.push({ number, message });
        return { state: 'SUBMITTED', messageId: 'fixture-text-' + replies.length };
      },
      sendInteractive: async (number, payload) => {
        const messageId = 'fixture-interactive-' + (interactiveMessages.length + 1);
        interactiveMessages.push({ number, payload, messageId });
        return { state: 'SUBMITTED', messageId };
      },
      sendEmployeeAssignment: async (number, template, values) => {
        employeeTemplates.push({
          number,
          name: template.name,
          language: template.language,
          values: template.body.map((field) => values[field]),
        });
        return delivery.assignmentFails
          ? { state: 'FAILED', code: 'META_131000' }
          : {
              state: 'SUBMITTED',
              messageId: 'fixture-employee-template-' + employeeTemplates.length,
            };
      },
      sendAssignment: async (number, values, description, headerTaskId) => {
        legacyTemplates.push({
          number,
          values,
          description,
          ...(headerTaskId === undefined ? {} : { headerTaskId }),
        });
        return {
          state: 'SUBMITTED',
          messageId: 'fixture-legacy-template-' + legacyTemplates.length,
        };
      },
    })
    .compile();
  const app = module.createNestApplication({ rawBody: true });
  app.setGlobalPrefix('api');
  await app.init();
  try {
    const http = request(app.getHttpServer());
    const call = (method, path, session = adminSession, companyId) => {
      const result = http[method]('/api' + path).set(
        'Authorization',
        session.bearer,
      );
      return companyId ? result.set('X-Company-Id', companyId) : result;
    };
    const garment = `/companies/${company.id}/organization`;
    const estates = `/companies/${otherCompany.id}/organization`;
    const [unauthorized] =
      await upgraded.query(`INSERT INTO public.companies (name, whatsapp_prefix, timezone)
      VALUES ('Unrelated Fixture', 'UNRELATED', 'Asia/Kolkata') RETURNING id`);
    const initial = await call('get', garment).expect(200);
    assert.ok(initial.body.uncategorizedDepartments.some(({ id }) => id === legacyDepartment.id));
    assert.deepEqual(initial.body.subcategories, []);
    const legacyEmployee = await call(
      'get',
      `/employees/${existingEmployee.id}`,
      adminSession,
      company.id,
    ).expect(200);
    assert.equal(legacyEmployee.body.department, 'Inside');
    assert.deepEqual(
      legacyEmployee.body.organizationAssignments.map(({ departmentName, subcategoryName }) => ({
        departmentName,
        subcategoryName,
      })),
      [{ departmentName: 'Inside', subcategoryName: null }],
    );
    const createUnit = async (base, name) =>
      (await call('post', base).send({ name }).expect(201)).body;
    const floor = legacyDepartment;
    const storeA = await createUnit(garment + '/subcategories', 'Production');
    const production = storeA;
    const storeB = await createUnit(garment + '/subcategories', 'Store B');
    const siteA = await createUnit(estates + '/subcategories', 'Site A');
    const siteB = await createUnit(estates + '/subcategories', 'Site B');
    const departments = (base, shop) => base + '/subcategories/' + shop.id + '/departments';
    await call('post', garment + '/subcategories')
      .send({ name: ' production ' })
      .expect(409);
    await call('post', garment + '/subcategories')
      .send({ name: ' ' })
      .expect(400);
    await call('patch', estates + '/subcategories/' + production.id)
      .send({ name: 'Unauthorized move' })
      .expect(404);
    const adopted = await call(
      'patch',
      garment + '/subcategories/' + production.id + '/departments/' + floor.id,
    )
      .send({})
      .expect(200);
    assert.equal(adopted.body.id, legacyDepartment.id);
    const stock = await createUnit(departments(garment, storeB), 'Stock');
    const accountsA = await createUnit(departments(estates, siteA), 'Accounts');
    const accountsB = await createUnit(departments(estates, siteB), 'Accounts');
    await call('post', departments(estates, siteA)).send({ name: '  accounts  ' }).expect(409);
    const operationsPath = estates + '/subcategories/' + siteA.id;
    await call('patch', operationsPath + '/departments/' + floor.id)
      .send({ name: 'Wrong company' })
      .expect(404);
    await call('patch', operationsPath)
      .send({ name: 'Field operations' })
      .expect(200);
    const structure = (await call('get', estates).expect(200)).body;
    assert.equal(structure.subcategories[0].name, 'Field operations');
    assert.deepEqual(
      new Set(structure.subcategories.flatMap(({ departments }) => departments.map(({ id }) => id))),
      new Set([accountsA.id, accountsB.id]),
    );
    const siteBSpare = await createUnit(
      departments(estates, siteB),
      'Operations',
    );
    await call('post', departments(estates, storeA))
      .send({ name: 'Wrong company' })
      .expect(404);
    assert.deepEqual(
      (await call('get', garment).expect(200)).body.subcategories.map((group) =>
        group.departments.map(({ name }) => name),
      ),
      [['Floor'], ['Stock']],
    );

    const employeeDraft = (name, email, organizationDepartmentIds) => ({
      name,
      loginEnabled: !!email,
      loginEmail: email,
      password: email ? loginPassword : undefined,
      roles: ['EMPLOYEE'],
      organizationDepartmentIds,
    });
    const save = (companyId, body) =>
      call('post', '/employees', adminSession, companyId).send(body);
    await save(
      company.id,
      employeeDraft('Duplicate placement', undefined, [floor.id, floor.id]),
    ).expect(400);
    await save(
      company.id,
      employeeDraft('Foreign site', undefined, [accountsA.id]),
    ).expect(400);
    const staff = (
      await save(
        company.id,
        employeeDraft('Shared Employee', 'organization-shared@tms.invalid', [
          floor.id,
        ]),
      ).expect(201)
    ).body;
    const excluded = (
      await save(
        company.id,
        employeeDraft('Store B Employee', undefined, [stock.id]),
      ).expect(201)
    ).body;
    assert.equal(staff.organizationAssignments[0].subcategoryName, storeA.name);
    const storeRoster = (
      await call(
        'get',
        '/employees?departmentId=' + stock.id,
        adminSession,
        company.id,
      ).expect(200)
    ).body;
    assert.deepEqual(
      storeRoster.map(({ id }) => id),
      [excluded.id],
    );
    await call('patch', departments(garment, storeA) + '/' + floor.id)
      .send({ name: 'Floor', active: false })
      .expect(409);
    const assignShared = garment + `/employees/${staff.id}/memberships`;
    await call('post', assignShared)
      .send({ companyId: unauthorized.id })
      .expect(403);
    const originalSession = await login('organization-shared@tms.invalid');
    assert.equal(originalSession.id, staff.id);
    assert.equal(originalSession.memberships.length, 1);
    assert.deepEqual(
      (
        await call('get', garment, originalSession).expect(200)
      ).body.subcategories.map(({ id }) => id),
      [storeA.id],
    );
    await call('get', estates, originalSession).expect(403);

    const linked = (
      await call('post', assignShared)
        .send({ companyId: otherCompany.id })
        .expect(201)
    ).body;
    await call('post', assignShared)
      .send({ companyId: otherCompany.id })
      .expect(409);
    await call(
      'patch',
      `/employees/${linked.employeeId}`,
      adminSession,
      otherCompany.id,
    )
      .send({
        name: 'Changed login',
        loginEnabled: true,
        loginEmail: 'someone-else@tms.invalid',
        roles: ['EMPLOYEE'],
      })
      .expect(400);
    const estateStaff = (
      await call(
        'patch',
        `/employees/${linked.employeeId}`,
        adminSession,
        otherCompany.id,
      )
        .send({
          name: 'Shared Accounts',
          loginEnabled: true,
          loginEmail: 'organization-shared@tms.invalid',
          roles: ['EMPLOYEE'],
          organizationDepartmentIds: [accountsA.id, accountsB.id],
        })
        .expect(200)
    ).body;
    assert.deepEqual(
      estateStaff.organizationAssignments.map(({ departmentId }) => departmentId),
      [accountsA.id, accountsB.id],
    );
    assert.equal(
      (
        await call(
          'get',
          `/employees/${staff.id}`,
          adminSession,
          company.id,
        ).expect(200)
      ).body.name,
      'Shared Employee',
    );
    const sharedSession = await login('organization-shared@tms.invalid');
    assert.deepEqual(
      new Set(sharedSession.memberships.map(({ employeeId }) => employeeId)),
      new Set([staff.id, linked.employeeId]),
    );
    assert.deepEqual(
      new Set(
        (await call('get', '/companies', sharedSession).expect(200)).body.map(
          ({ id }) => id,
        ),
      ),
      new Set([company.id, otherCompany.id]),
    );
    for (const [country, employee] of [
      [company.id, staff.id],
      [otherCompany.id, linked.employeeId],
      [company.id, staff.id],
    ]) {
      const profile = (
        await call('get', '/auth/session', sharedSession, country).expect(200)
      ).body;
      assert.equal(profile.companyId, country);
      assert.equal(profile.id, employee);
      assert.equal(
        profile.name,
        country === company.id ? 'Shared Employee' : 'Shared Accounts',
      );
      assert.equal(profile.memberships.length, 2);
    }
    await call('get', '/auth/session', sharedSession, unauthorized.id).expect(
      403,
    );
    await call(
      'get',
      `/companies/${unauthorized.id}/organization`,
      sharedSession,
    ).expect(403);
    const estateScope = (await call('get', estates, sharedSession).expect(200))
      .body;
    assert.deepEqual(
      estateScope.subcategories.map((group) =>
        group.departments.map(({ id }) => id),
      ),
      [[accountsA.id], [accountsB.id]],
    );
    assert.ok(!JSON.stringify(estateScope).includes(siteBSpare.id));
    const [accountCount] = await upgraded.query(
      "SELECT count(*)::int AS count FROM public.users WHERE email = 'organization-shared@tms.invalid'",
    );
    assert.equal(accountCount.count, 1);

    const addLead = (number) =>
      save(company.id, {
        name: `Store Supervisor ${number}`,
        loginEnabled: true,
        loginEmail: `organization-supervisor-${number}@tms.invalid`,
        password: loginPassword,
        roles: ['SUPERVISOR'],
        supervisorDepartments: [],
        supervisorOrganizationDepartmentIds: [floor.id],
      });
    const storeLeads = [];
    for (const number of [1, 2]) {
      const leader = (await addLead(number).expect(201)).body;
      assert.deepEqual(
        leader.supervisedDepartmentIds,
        [floor.id],
      );
      const session = await login(
        `organization-supervisor-${number}@tms.invalid`,
      );
      storeLeads.push({ leader, session });
      assert.deepEqual(
        (
          await call('get', '/employees', session, company.id).expect(200)
        ).body.map(({ id }) => id),
        [staff.id],
      );
      await call(
        'get',
        `/employees/${excluded.id}`,
        session,
        company.id,
      ).expect(404);
      const restrictedRoster = await call(
        'get',
        '/employees?departmentId=' + stock.id,
        session,
        company.id,
      ).expect(200);
      assert.deepEqual(restrictedRoster.body, []);
      assert.deepEqual(
        (await call('get', garment, session).expect(200)).body.subcategories.map(
          ({ id }) => id,
        ),
        [storeA.id],
      );
      await call('post', garment + '/subcategories', session)
        .send({ name: 'Forbidden category' })
        .expect(403);
    }
    await require('./task-department.integration.cjs')({
      call,
      adminSession,
      sharedSession,
      storeLeads,
      company,
      otherCompany,
      unauthorized,
      storeA,
      storeB,
      siteA,
      siteB,
      floor,
      stock,
      accountsA,
      accountsB,
      staff,
      excluded,
      linked,
      upgraded,
    });
    await call('patch', `/employees/${staff.id}`, adminSession, company.id)
      .send({
        name: 'Shared Employee',
        loginEnabled: true,
        loginEmail: 'organization-shared@tms.invalid',
        roles: ['EMPLOYEE'],
        organizationDepartmentIds: [floor.id],
      })
      .expect(200);
    await require('./task-history.integration.cjs')({
      call,
      adminSession,
      sharedSession,
      login,
      loginPassword,
      company,
      otherCompany,
      storeA,
      floor,
      storeB,
      stock,
      excluded,
      staff,
      storeLeads,
      runtime,
      upgraded,
    });
    await require('./task-outcome.integration.cjs')({
      call,
      adminSession,
      sharedSession,
      company,
      otherCompany,
      unauthorized,
      storeA,
      floor,
      staff,
      storeLeads,
      upgraded,
    });
    await require('./reports.integration.cjs')({
      call,
      upgraded,
      adminSession,
      sharedSession,
      company,
      otherCompany,
      unauthorized,
      storeA,
      storeB,
      siteA,
      siteB,
      floor,
      stock,
      accountsA,
      accountsB,
      staff,
      excluded,
      linked,
      storeLeads,
    });
    await require('./task-validation.integration.cjs')({
      call,
      company,
      otherCompany,
      unauthorized,
      adminSession,
      sharedSession,
      storeA,
      floor,
      staff,
      storeLeads,
    });
    await require('./pagination.integration.cjs')({
      call,
      upgraded,
      adminSession,
      sharedSession,
      company,
      otherCompany,
      unauthorized,
      storeA,
      storeB,
      siteA,
      floor,
      stock,
      accountsA,
      staff,
      excluded,
      linked,
      storeLeads,
    });
    await call('patch', `/employees/${staff.id}`, adminSession, company.id)
      .send({
        name: 'Shared Employee',
        loginEnabled: false,
        roles: ['EMPLOYEE'],
      })
      .expect(200);
    await call('get', '/auth/session', sharedSession, company.id).expect(403);
    const remaining = (
      await call('get', '/auth/session', sharedSession).expect(200)
    ).body;
    assert.deepEqual(
      remaining.memberships.map(({ companyId }) => companyId),
      [otherCompany.id],
    );
    assert.equal(remaining.id, linked.employeeId);
    const fresh = (
      await call('post', '/companies')
        .send({ name: 'Flexible Workspace', description: '', status: 'active' })
        .expect(201)
    ).body;
    const freshPath = `/companies/${fresh.id}/organization`;
    assert.deepEqual(fresh.departments, []);
    const first = await createUnit(
      freshPath + '/subcategories',
      'Service lines',
    );
    const second = await createUnit(
      freshPath + '/subcategories',
      'Shared services',
    );
    const planning = await createUnit(
      `${freshPath}/subcategories/${first.id}/departments`,
      'Planning',
    );
    const support = await createUnit(
      `${freshPath}/subcategories/${second.id}/departments`,
      'Support',
    );
    await call('post', `${freshPath}/subcategories/${first.id}/departments`)
      .send({ name: '  planning  ' })
      .expect(409);
    const secondPlanning = await createUnit(
      `${freshPath}/subcategories/${second.id}/departments`,
      'Planning',
    );
    await assert.rejects(
      runtime.query(
        'INSERT INTO public.departments (company_id, name, subcategory_id) VALUES ($1, $2, $3)',
        [fresh.id, 'Foreign placement', production.id],
      ),
      (error) => error.code === '23503',
    );
    await call('patch', `/companies/${fresh.id}`)
      .send({
        name: 'Flexible Workspace',
        description: 'Updated',
        status: 'active',
      })
      .expect(200);
    const freshStructure = (await call('get', freshPath).expect(200)).body;
    assert.deepEqual(
      freshStructure.subcategories.map(({ departments }) =>
        departments.map(({ id }) => id),
      ),
      [[planning.id], [secondPlanning.id, support.id]],
    );
    const newStaff = (
      await save(fresh.id, {
        ...employeeDraft('Planner', 'planner@tms.invalid', [
          planning.id,
          support.id,
        ]),
      }).expect(201)
    ).body;
    assert.deepEqual(
      new Set(
        newStaff.organizationAssignments.map(
          ({ departmentId }) => departmentId,
        ),
      ),
      new Set([planning.id, support.id]),
    );
    const compliance = await createUnit(
      freshPath + '/departments',
      'Compliance',
    );
    await call('patch', `${freshPath}/departments/${compliance.id}`)
      .send({ name: 'Risk and compliance' })
      .expect(200);
    const dispatch = await createUnit(departments(freshPath, first), 'Dispatch');
    const inventory = await createUnit(departments(freshPath, second), 'Inventory');
    const logistics = await createUnit(departments(freshPath, first), 'Logistics');
    const assignments = [
      planning.id,
      support.id,
      dispatch.id,
      inventory.id,
      logistics.id,
    ];
    const updatedStaff = (
      await call('patch', `/employees/${newStaff.id}`, adminSession, fresh.id)
        .send(employeeDraft('Planner', 'planner@tms.invalid', assignments))
        .expect(200)
    ).body;
    assert.deepEqual(
      new Set(
        updatedStaff.organizationAssignments.map(
          ({ departmentId }) => departmentId,
        ),
      ),
      new Set(assignments),
    );
    await assert.rejects(
      runtime.query(
        'INSERT INTO public.employee_departments (company_id, employee_id, department_id) VALUES ($1, $2, $3)',
        [fresh.id, newStaff.id, dispatch.id],
      ),
      (error) => error.code === '23505',
    );
    await call(
      'patch',
      `${freshPath}/subcategories/${first.id}/departments/${planning.id}`,
    )
      .send({ active: false })
      .expect(409);
    const dashboard = (
      await call('get', '/dashboard', adminSession, fresh.id).expect(200)
    ).body;
    assert.ok(dashboard.departments.some(({ id }) => id === planning.id));
    const lead = storeLeads[0];
    const shareLead = (departmentIds) =>
      call('post', `${garment}/employees/${lead.leader.id}/memberships`).send({
        companyId: fresh.id,
        supervisedDepartmentIds: departmentIds,
      });
    await shareLead([]).expect(400);
    await shareLead([floor.id]).expect(400);
    const linkedLead = (
      await shareLead([planning.id, dispatch.id, logistics.id]).expect(201)
    ).body;
    await shareLead([planning.id]).expect(409);
    const switchedLead = (
      await call('get', '/auth/session', lead.session, fresh.id).expect(200)
    ).body;
    assert.equal(switchedLead.id, linkedLead.employeeId);
    assert.deepEqual(switchedLead.roles, ['SUPERVISOR']);
    const leadDashboard = (
      await call('get', '/dashboard', lead.session, fresh.id).expect(200)
    ).body;
    assert.deepEqual(
      new Set(leadDashboard.departments.map(({ id }) => id)),
      new Set([planning.id, dispatch.id, logistics.id]),
    );
    const scopedTask = {
      title: 'Test scoped assistance',
      dueDate: '2030-01-11',
      departmentId: dispatch.id,
      assignedEmployeeIds: [newStaff.id],
    };
    const leadTask = (
      await call('post', '/tasks', lead.session, fresh.id)
        .send(scopedTask)
        .expect(201)
    ).body;
    const planner = await login('planner@tms.invalid');
    await call('post', `/assistance/tasks/${leadTask.id}`, planner, fresh.id)
      .send({ message: 'Please clarify the intake requirements.' })
      .expect(201);
    const outOfScopeTask = (
      await call('post', '/tasks', adminSession, fresh.id)
        .send({ ...scopedTask, departmentId: inventory.id })
        .expect(201)
    ).body;
    const emptySite = await createUnit(
      freshPath + '/subcategories',
      'Future site',
    );
    await call('post', '/tasks', adminSession, fresh.id)
      .send({
        title: 'Task assigned across departments',
        dueDate: '2000-01-01',
        assignedEmployeeIds: [newStaff.id],
      })
      .expect(201);
    const workload = (
      await call('get', '/dashboard/workload', adminSession, fresh.id).expect(200)
    ).body;
    assert.equal(workload.companyId, fresh.id);
    const group = (id) => workload.groups.find((item) => item.id === id);
    assert.equal(workload.stats.total, 3);
    assert.deepEqual(workload.stats.counts, { IN_PROGRESS: 3, COMPLETED: 0 });
    assert.equal(workload.stats.overdue, 1);
    assert.equal(group(first.id).stats.total, 2);
    assert.equal(group(second.id).stats.total, 2);
    assert.equal(group(first.id).stats.overdue, 1);
    const firstDepartments = group(first.id).departments;
    assert.equal(firstDepartments.find(({ id }) => id === dispatch.id).stats.total, 2);
    assert.equal(firstDepartments.find(({ id }) => id === planning.id).stats.total, 1);
    assert.equal(group('central').stats.total, 0);
    assert.equal(group(emptySite.id).stats.total, 0);
    assert.deepEqual(group(emptySite.id).departments, []);
    await call('get', '/dashboard/workload', lead.session, fresh.id).expect(403);
    await call('get', '/dashboard/workload', planner, fresh.id).expect(403);
    await call(
      'post',
      `/assistance/tasks/${outOfScopeTask.id}`,
      lead.session,
      fresh.id,
    )
      .send({ message: 'This department is outside the assigned scope.' })
      .expect(404);
    await require('./whatsapp-task.integration.cjs')({
      http,
      upgraded,
      adminSession,
      loginPassword,
      company: fresh,
      employee: newStaff,
      supervisor: { id: linkedLead.employeeId, name: switchedLead.name },
      subcategory: first,
      department: dispatch,
      outsideScope: { subcategory: second, department: inventory },
      replies,
      interactiveMessages,
      employeeTemplates,
      legacyTemplates,
      delivery,
    });
    await call('patch', `/companies/${fresh.id}`)
      .send({ name: fresh.name, description: '', status: 'inactive' })
      .expect(200);
    const inactiveStructure = await call('get', freshPath, adminSession).expect(200);
    assert.equal(inactiveStructure.body.subcategories.length, 3);
    assert.ok(inactiveStructure.body.subcategories
      .find(({ id }) => id === first.id).departments.some(({ id }) => id === planning.id));
    await call('get', freshPath + '?scope=tasks', adminSession).expect(403);
    await call('get', '/dashboard/workload', adminSession, fresh.id).expect(403);
    await call('get', freshPath, lead.session).expect(403);

    const [realEstate] = await upgraded.query(
      `INSERT INTO public.companies (name, whatsapp_prefix, timezone, allows_subcategories)
       VALUES ('Paras Real Estate', 'AN', 'Asia/Kolkata', false)
       RETURNING id`,
    );
    await upgraded.query(
      `INSERT INTO public.company_memberships (company_id, user_id, role)
       SELECT $1, user_id, role FROM public.company_memberships
       WHERE company_id = $2 AND user_id = $3`,
      [realEstate.id, company.id, adminSession.id],
    );
    const realEstatePath = `/companies/${realEstate.id}/organization`;
    await call('post', realEstatePath + '/subcategories')
      .send({ name: 'Site' })
      .expect(403);
    const central = await createUnit(realEstatePath + '/departments', 'Central');
    assert.deepEqual(
      (await call('get', realEstatePath).expect(200)).body,
      {
        allowsSubcategories: false,
        subcategories: [],
        uncategorizedDepartments: [central],
      },
    );
    const reservedPrefix = (
      await call('post', '/companies')
        .send({ name: 'PSA', description: '', status: 'active' })
        .expect(201)
    ).body;
    assert.equal(reservedPrefix.whatsappPrefix, 'PSA-COMPANY');
    await require('./task-forwarding-protection.integration.cjs')({
      call,
      adminSession,
      login,
      loginPassword,
      company,
      otherCompany,
      floor,
      stock,
      excluded,
      storeLeads,
      upgraded,
    });
    await require('./task-forwarding.integration.cjs')({
      call,
      adminSession,
      login,
      loginPassword,
      company,
      otherCompany,
      floor,
      stock,
      accountsA,
      storeLeads,
      upgraded,
    });
    console.log(
      'PASS: stores and sites, scoped rosters and departments, Supervisor boundaries, and shared login and switching.',
    );
  } finally {
    await app.close();
  }
};
