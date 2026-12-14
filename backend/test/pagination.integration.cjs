'use strict';

const assert = require('node:assert/strict');

module.exports = async function verifyPagination({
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
}) {
  const request = (method, path, session = adminSession, tenant = company.id) =>
    call(method, path, session, tenant);
  const get = async (path, query, session, tenant) =>
    (
      await request(
        'get',
        path + '?' + new URLSearchParams(query),
        session,
        tenant,
      ).expect(200)
    ).body;
  const ids = (items) => items.map(({ id }) => id);
  const supervisor = storeLeads[0].session;
  const lead = (
    await upgraded.query(
      'SELECT user_id FROM public.company_memberships WHERE company_id = $1 AND employee_id = $2',
      [company.id, storeLeads[0].leader.id],
    )
  )[0].user_id;
  const member = (
    await upgraded.query(
      'SELECT user_id FROM public.company_memberships WHERE company_id = $1 AND employee_id = $2',
      [company.id, staff.id],
    )
  )[0].user_id;

  const createTask = async (
    suffix,
    department,
    employee,
    tenant = company.id,
  ) =>
    (
      await request('post', '/tasks', adminSession, tenant)
        .send({
          title: 'Pagination fixture ' + suffix,
          dueDate: '2030-10-01',
          assignedEmployeeIds: [employee],

          departmentId: department.id,
        })
        .expect(201)
    ).body;
  const [first, second, third] = await Promise.all(
    ['a', 'b', 'c'].map((name) => createTask(name, floor, staff.id)),
  );
  const stockWork = await createTask('stock', stock, excluded.id);
  const siteWork = await createTask(
    'estate',
    accountsA,
    linked.employeeId,
    otherCompany.id,
  );
  const laterSiteWork = await createTask(
    'estate two',
    accountsA,
    linked.employeeId,
    otherCompany.id,
  );
  const order = [first.id, second.id, third.id].sort();
  await upgraded.query(
    "UPDATE public.tasks SET created_at = '2024-03-01T00:00:00Z' WHERE id = ANY($1::uuid[])",
    [order],
  );
  const taskFilter = {
    search: 'Pagination fixture',

    departmentId: floor.id,
    status: 'IN_PROGRESS',
    assignee: staff.id,
    perPage: '2',
  };
  for (const [page, expected] of [
    [1, order.slice(0, 2)],
    [2, order.slice(2)],
  ]) {
    for (const actor of [adminSession, supervisor, sharedSession]) {
      const result = await get(
        '/tasks',
        { ...taskFilter, page: String(page) },
        actor,
      );
      assert.deepEqual(
        [ids(result.items), result.page, result.perPage, result.total],
        [expected, page, 2, 3],
      );
    }
  }
  const directTask = await get('/tasks/' + first.id, {});
  assert.deepEqual(
    (
      await get('/tasks', {
        ...taskFilter,
        perPage: '1',
        page: String(order.indexOf(first.id) + 1),
      })
    ).items,
    [directTask],
  );
  assert.deepEqual(
    await get('/tasks', { ...taskFilter, search: 'nothing matches this' }),
    { items: [], total: 0, page: 1, perPage: 2 },
  );
  assert.deepEqual(
    (
      await get(
        '/tasks',
        {
          ...taskFilter,

          departmentId: stock.id,
          assignee: excluded.id,
        },
        supervisor,
      )
    ).items,
    [],
  );
  assert.ok(
    !(
      await get(
        '/tasks',
        { search: 'Pagination fixture', perPage: '25' },
        sharedSession,
        otherCompany.id,
      )
    ).items.some(({ id }) => order.includes(id)),
  );
  assert.equal(
    (
      await get(
        '/tasks',
        { search: 'Pagination fixture', perPage: '1' },
        adminSession,
        otherCompany.id,
      )
    ).total,
    2,
  );
  assert.ok(
    Array.isArray(await get('/tasks', { search: 'Pagination fixture' })),
  );

  const createEmployee = async (name, department) =>
    (
      await request('post', '/employees')
        .send({
          name,
          loginEnabled: false,
          roles: ['EMPLOYEE'],
          organizationDepartmentIds: [department.id],
        })
        .expect(201)
    ).body;
  const roster = [
    await createEmployee('Roster paging α', floor),
    await createEmployee('Roster paging α', floor),
    await createEmployee('Roster paging B', floor),
  ];
  await createEmployee('Roster paging Stock', stock);
  const expectedRoster = [roster[2].id, ...[roster[0].id, roster[1].id].sort()];
  const rosterFilter = {
    search: 'Roster paging',
    departmentId: floor.id,
    perPage: '2',
  };
  for (const actor of [adminSession, supervisor]) {
    const firstPage = await get('/employees', rosterFilter, actor);
    const lastPage = await get(
      '/employees',
      { ...rosterFilter, page: '999' },
      actor,
    );
    assert.deepEqual(
      [firstPage.total, firstPage.page, lastPage.total, lastPage.page],
      [3, 1, 3, 2],
    );
    assert.deepEqual(
      [...ids(firstPage.items), ...ids(lastPage.items)],
      expectedRoster,
    );
  }
  assert.deepEqual(
    await get(
      '/employees',
      { departmentId: stock.id, perPage: '2' },
      supervisor,
    ),
    { items: [], total: 0, page: 1, perPage: 2 },
  );
  const sharedInEstate = await get(
    '/employees',
    { search: 'Shared Accounts', departmentId: accountsA.id, perPage: '1' },
    adminSession,
    otherCompany.id,
  );
  assert.deepEqual(
    [sharedInEstate.total, ids(sharedInEstate.items)],
    [1, [linked.employeeId]],
  );
  assert.equal(
    (
      await get('/employees', {
        search: 'Shared Employee',
        departmentId: floor.id,
        page: '1',
      })
    ).perPage,
    25,
  );
  assert.ok(
    Array.isArray(await get('/employees', { search: 'Roster paging' })),
  );
  for (const query of [
    'page[]=1',
    'perPage=101',
    'page=0',
    'page=1&page=2',
    'search[]=wrong',
  ]) {
    await request('get', '/employees?' + query).expect(400);
  }
  await request('get', '/employees?page=1', sharedSession).expect(403);
  await request('get', '/employees?page=1', supervisor, otherCompany.id).expect(
    403,
  );

  const inbox = '/assistance';
  const old = await get(inbox, { perPage: '100' });
  const stamp = '2020-08-01T10:00:00.000Z';
  async function thread(tenant, task, sender, recipient, length = 1) {
    const [conversation] = await upgraded.query(
      `INSERT INTO public.assistance_conversations (company_id, task_id, requester_user_id, recipient_user_id, updated_at)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenant, task.id, sender, recipient, stamp],
    );
    const messages = length
      ? await upgraded.query(
          `INSERT INTO public.assistance_messages (company_id, conversation_id, sender_user_id, content, created_at)
       SELECT $1, $2, $3, 'Pagination message ' || index, $4 FROM generate_series(1, $5::integer) AS series(index)
       RETURNING id`,
          [tenant, conversation.id, sender, stamp, length],
        )
      : [];
    return {
      ...conversation,
      companyId: tenant,
      updatedAt: stamp,
      messages: ids(messages).sort(),
    };
  }
  const main = await thread(company.id, first, member, adminSession.id, 26);
  const colleague = await thread(company.id, first, member, lead);
  const stockOnly = await thread(company.id, stockWork, lead, adminSession.id);
  const siteOne = await thread(
    otherCompany.id,
    siteWork,
    member,
    adminSession.id,
  );
  const siteTwo = await thread(
    otherCompany.id,
    laterSiteWork,
    member,
    adminSession.id,
  );
  const empty = await thread(company.id, second, member, adminSession.id, 0);
  const expectedInbox = [...old.items, main, stockOnly, siteOne, siteTwo].sort(
    (a, b) =>
      Date.parse(b.updatedAt) - Date.parse(a.updatedAt) ||
      a.id.localeCompare(b.id),
  );
  const received = [];
  for (let page = 1; page <= Math.ceil(expectedInbox.length / 2); page++) {
    const data = await get(inbox, { page: String(page), perPage: '2' });
    assert.deepEqual(
      [data.total, data.page, data.perPage],
      [expectedInbox.length, page, 2],
    );
    received.push(...ids(data.items));
  }
  assert.deepEqual(received, ids(expectedInbox));
  assert.equal(new Set(received).size, received.length);
  const leadInbox = await get(inbox, { perPage: '100' }, supervisor);
  assert.ok(leadInbox.items.some(({ id }) => id === colleague.id));
  assert.ok(
    !leadInbox.items.some(({ id }) => id === main.id || id === siteOne.id),
  );
  const employeeInbox = await get(inbox, { perPage: '100' }, sharedSession);
  for (const conversation of [main, colleague, siteOne, siteTwo]) {
    assert.ok(employeeInbox.items.some(({ id }) => id === conversation.id));
  }
  assert.ok(!employeeInbox.items.some(({ id }) => id === stockOnly.id));
  await request('get', inbox + '/' + main.id, supervisor).expect(404);
  await request(
    'get',
    inbox + '/' + main.id,
    sharedSession,
    otherCompany.id,
  ).expect(404);
  await request(
    'get',
    inbox + '/' + main.id,
    adminSession,
    unauthorized.id,
  ).expect(403);
  await request('get', inbox + '/' + empty.id, adminSession).expect(404);

  const firstThread = await get(inbox + '/' + main.id, {}, sharedSession);
  const lastThread = await get(
    inbox + '/' + main.id,
    { page: String(Number.MAX_SAFE_INTEGER) },
    sharedSession,
  );
  assert.deepEqual(
    [firstThread.total, firstThread.page, firstThread.perPage, lastThread.page],
    [26, 1, 25, 2],
  );
  assert.deepEqual(
    [...ids(firstThread.messages), ...ids(lastThread.messages)],
    main.messages,
  );
  const taskOptions = inbox + '/tasks/' + first.id;
  for (const page of [1, 2]) {
    const options = await get(
      taskOptions,
      { page: String(page), perPage: '1' },
      sharedSession,
    );
    assert.deepEqual(
      [options.total, options.page, options.perPage],
      [2, page, 1],
    );
    assert.deepEqual(options.recipients, []);
    assert.deepEqual(ids(options.conversations), [
      [main.id, colleague.id].sort()[page - 1],
    ]);
  }
  const taskEmpty = await get(
    inbox + '/tasks/' + third.id,
    { page: '10' },
    sharedSession,
  );
  assert.deepEqual(
    [taskEmpty.conversations, taskEmpty.total, taskEmpty.page],
    [[], 0, 1],
  );
  for (const route of [inbox, inbox + '/' + main.id, taskOptions]) {
    for (const query of [
      'page=0',
      'perPage=101',
      'page[]=1',
      'page=1&perPage=1&perPage=2',
    ]) {
      await request(
        'get',
        route + '?' + query,
        route === inbox ? adminSession : sharedSession,
      ).expect(400);
    }
  }
  console.log(
    'PASS: database task, roster, and assistance pages, totals, ordering, and company and participant isolation.',
  );
};
