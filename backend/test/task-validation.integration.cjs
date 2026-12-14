'use strict';

const assert = require('node:assert/strict');

module.exports = async function verifyTaskValidation({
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
}) {
  const { leader, session: supervisor } = storeLeads[0];
  const companyId = company.id;
  const request = (verb, path, session = adminSession, selected = companyId) =>
    call(verb, path, session, selected);
  const tasks = (query = {}, session = adminSession, selected = companyId) =>
    request('get', '/tasks?' + new URLSearchParams(query), session, selected);
  const prefix = 'Runtime validation fixture';
  const dueDate = '2030-07-10';
  const draft = (suffix, assignedEmployeeIds = [staff.id]) => ({
    title: prefix + ' ' + suffix,
    dueDate,
    assignedEmployeeIds,

    departmentId: floor.id,
  });
  const first = (
    await request('post', '/tasks').send(draft('first')).expect(201)
  ).body;
  const second = (
    await request('post', '/tasks')
      .send({
        ...draft('second', [staff.id, leader.id]),
        dueDate: '2030-07-10T09:30:00+05:30',
        targetQuantity: '1.25',
        quantityUnit: 'box',
      })
      .expect(201)
  ).body;
  const path = '/tasks/' + first.id;
  const ids = (rows) => rows.map(({ id }) => id);
  const list = async (query, session) =>
    (await tasks(query, session).expect(200)).body;
  const common = { search: prefix };
  const both = [second.id, first.id];

  const unfiltered = await list({});
  assert.ok(Array.isArray(unfiltered));
  assert.deepEqual(ids(await list({ ...common, employeeIds: staff.id })), both);
  assert.deepEqual(
    ids(await list({ ...common, employeeIds: staff.id + ',' + leader.id })),
    both,
  );
  assert.deepEqual(ids(await list({ ...common, dueDate })), both);
  assert.deepEqual(
    ids(await list({ ...common, dueDate: '2030-07-10T23:30:00-04:00' })),
    both,
  );
  for (const datePeriod of ['2030', '2030-07', '2030-07-10']) {
    assert.deepEqual(ids(await list({ ...common, datePeriod })), both);
  }
  assert.deepEqual(
    ids(
      await list({
        ...common,
        status: 'IN_PROGRESS',
        assignee: staff.id,

        departmentId: floor.id,
        department: 'Floor',
      }),
    ),
    both,
  );
  assert.deepEqual(ids(await list({ ...common, work: 'mine' }, supervisor)), [
    second.id,
  ]);
  assert.deepEqual(ids(await list({ ...common, work: 'team' }, supervisor)), [
    first.id,
  ]);
  assert.deepEqual(await list({ ...common, page: '2', perPage: '1' }), {
    items: [first],
    page: 2,
    perPage: 1,
    total: 2,
  });
  assert.deepEqual(await list({ ...common, page: '9', perPage: '1' }), {
    items: [first],
    page: 2,
    perPage: 1,
    total: 2,
  });
  const defaultSize = await list({ ...common, page: '1' });
  assert.deepEqual(
    [ids(defaultSize.items), defaultSize.page, defaultSize.perPage],
    [both, 1, 25],
  );
  const supportedNumberStrings = await list({
    ...common,
    page: '1e0',
    perPage: '0x2',
  });
  assert.deepEqual(
    [
      ids(supportedNumberStrings.items),
      supportedNumberStrings.page,
      supportedNumberStrings.perPage,
    ],
    [both, 1, 2],
  );
  assert.deepEqual(
    ids(
      await list({
        ...common,
        page: '',
        perPage: '',
        status: '',
        employeeIds: '',
        openOnly: '',
        dueDate: '',
      }),
    ),
    both,
  );

  const invalidQueries = [
    { 'search[term]': prefix },
    { 'search[]': prefix },
    { search: prefix + '\0' },
    { 'employeeIds[]': staff.id },
    { 'employeeIds[id]': staff.id },
    { employeeIds: staff.id + ',' },
    { employeeIds: ',' + staff.id },
    { employeeIds: 'no-id' },
    { 'openOnly[enabled]': 'true' },
    { 'openOnly[]': 'true' },
    { 'status[]': 'PENDING' },
    { status: 'UNKNOWN' },
    { 'dueDate[day]': dueDate },
    { dueDate: '2030-02-30T07:00:00Z' },
    { dueDate: '0000-01-01' },
    { 'datePeriod[]': '2030-07' },
    { datePeriod: '2030/07' },
    { 'work[]': 'mine' },
    { 'department[name]': 'Floor' },
    { department: 'Floor\0' },
    { 'assignee[]': staff.id },
    { 'supervisor[]': leader.id },
    { 'departmentId[]': floor.id },
    { page: '0' },
    { page: '1.5' },
    { page: '9007199254740992' },
    { 'page[v]': '1' },
    { 'page[]': '1' },
    { perPage: '101' },
    { perPage: '-1' },
    { 'perPage[]': '1' },
  ];
  for (const query of invalidQueries) await tasks(query).expect(400);
  for (const query of [
    'search=a&search=b',
    'employeeIds=' + staff.id + '&employeeIds=' + leader.id,
    'page=1&page=2',
    'page=1&perPage=1&perPage=2',
  ]) {
    await request('get', '/tasks?' + query).expect(400);
  }
  await tasks({ work: 'unsupported' }, supervisor).expect(400);

  const assigneesPath = '/tasks/assignees?';
  await request(
    'get',
    assigneesPath +
      new URLSearchParams({

        departmentId: floor.id,
        taskId: first.id,
      }),
  ).expect(200);
  await request(
    'get',
    assigneesPath +
      new URLSearchParams({
        'departmentId[]': floor.id,
      }),
  ).expect(400);
  await request(
    'get',
    assigneesPath +
      new URLSearchParams({

        departmentId: floor.id,
        'taskId[]': first.id,
      }),
  ).expect(400);
  await request('get', '/tasks/invalid-id').expect(400);

  const malformed = [
    { title: ['one'] },
    { title: 'Broken\0title' },
    { description: { text: 'detail' } },
    { description: 'Broken\0description' },
    { dueDate: { date: dueDate } },
    { dueDate: '0000-01-01' },
    { isImportant: 'true' },
    { isImportant: 1 },
    { isImportant: [true] },
    { isImportant: null },
    { assignedEmployeeIds: staff.id },
    { assignedEmployeeIds: [staff.id, {}] },
    { targetQuantity: false },
    { quantityUnit: false },
    { quantityUnit: 0 },
    { targetQuantity: 1, quantityUnit: 'box\0' },
    { departmentId: [floor.id] },
    { departmentId: { id: floor.id } },
    { status: {} },
  ];
  for (const fields of malformed) {
    await request('post', '/tasks')
      .send({ ...draft('rejected'), ...fields })
      .expect(400);
    await request('patch', path)
      .send({ ...draft('rejected'), ...fields })
      .expect(400);
  }
  await request('post', '/tasks')
    .send([draft('array')])
    .expect(400);
  await request('patch', path)
    .send([draft('array')])
    .expect(400);
  await request('post', '/tasks').send({ items: {} }).expect(400);
  await request('post', '/tasks')
    .send({ items: [draft('bulk rollback'), []] })
    .expect(400);
  assert.deepEqual(await list({ search: prefix + ' bulk rollback' }), []);
  const edited = (
    await request('patch', path)
      .send({
        ...draft('first'),
        description: null,
        targetQuantity: null,
        quantityUnit: '',
      })
      .expect(200)
  ).body;
  assert.deepEqual(
    [edited.id, edited.description, edited.targetQuantity],
    [first.id, '', null],
  );
  const editedWithoutQuantity = (
    await request('patch', '/tasks/' + second.id)
      .send({ ...draft('second', [staff.id, leader.id]), description: 'Updated instructions' })
      .expect(200)
  ).body;
  assert.deepEqual(
    [editedWithoutQuantity.description, editedWithoutQuantity.targetQuantity, editedWithoutQuantity.quantityUnit],
    ['Updated instructions', 1.25, 'box'],
  );

  const progress = (body) =>
    request('post', path + '/progress', sharedSession).send(body);
  await progress([{ action: 'STARTED' }]).expect(400);
  for (const body of [
    { action: ['STARTED'] },
    { action: 'PROGRESS', note: 'Invalid request key', requestKey: { key: first.id } },
    { action: 'PROGRESS', note: ['text'] },
    { action: 'PROGRESS', note: 'Broken\0note' },
    { action: 'PROGRESS', quantityDone: [] },
    { action: 'INCOMPLETE', incompleteReason: { reason: 'missing' } },
  ])
    await progress(body).expect(400);
  await request('post', path + '/progress', sharedSession)
    .field('action', 'PROGRESS')
    .field('action', 'COMPLETED')
    .expect(400);
  await progress({
    action: 'COMPLETED',
    note: 'Verified with a valid request.',
  }).expect(201);
  assert.deepEqual(ids(await list({ ...common, openOnly: 'true' })), [
    second.id,
  ]);
  assert.deepEqual(ids(await list({ ...common, openOnly: 'false' })), both);
  for (const endpoint of ['/updates', '/assignment-history']) {
    for (const query of [
      'page[]=1',
      'page[n]=1',
      'page=0',
      'perPage=0',
      'pageSize[]=1',
      'pageSize=101',
      'perPage=1&perPage=2',
    ]) {
      await request('get', path + endpoint + '?' + query).expect(400);
    }
    await request('get', path + endpoint + '?perPage=1&pageSize[x]=1').expect(
      400,
    );
    const standard = (await request('get', path + endpoint).expect(200)).body;
    assert.deepEqual([standard.page, standard.perPage], [1, 25]);
    const aliased = (
      await request('get', path + endpoint + '?pageSize=1').expect(200)
    ).body;
    assert.deepEqual([aliased.perPage, aliased.items.length], [1, 1]);
    const precedence = (
      await request('get', path + endpoint + '?perPage=2&pageSize=1').expect(
        200,
      )
    ).body;
    assert.equal(precedence.perPage, 2);
  }

  await tasks({ ...common, department: 'Floor' }, sharedSession).expect(403);
  await tasks(
    { ...common, 'search[]': prefix },
    adminSession,
    unauthorized.id,
  ).expect(403);
  await request('get', path, sharedSession, otherCompany.id).expect(404);
  await request(
    'get',
    path + '/updates',
    sharedSession,
    otherCompany.id,
  ).expect(404);
  const bulk = await request('post', '/tasks')
    .send({
      items: [
        { ...draft('bulk one'), isImportant: true },
        { ...draft('bulk two'), isImportant: false },
      ],
    })
    .expect(201);
  assert.equal(bulk.body.ids.length, 2);
  const importanceById = new Map(
    (await list({ search: prefix + ' bulk' })).map(({ id, isImportant }) => [
      id,
      isImportant,
    ]),
  );
  assert.deepEqual(
    bulk.body.ids.map((id) => importanceById.get(id)),
    [true, false],
  );

  const overdue = { ...draft('overdue importance'), dueDate: '2000-01-01' };
  const manual = (
    await request('post', '/tasks', supervisor)
      .send({ ...overdue, isImportant: true })
      .expect(201)
  ).body;
  assert.equal(manual.isImportant, true);

  const importancePath = '/tasks/' + manual.id;
  const read = (await request('get', importancePath, sharedSession).expect(200))
    .body;
  assert.equal(read.isImportant, true);
  await request('patch', importancePath, sharedSession)
    .send({ ...overdue, isImportant: false })
    .expect(403);
  const retained = (
    await request('patch', importancePath)
      .send({ ...overdue, dueDate })
      .expect(200)
  ).body;
  assert.equal(retained.isImportant, true);
  const cleared = (
    await request('patch', importancePath, supervisor)
      .send({ ...overdue, isImportant: false })
      .expect(200)
  ).body;
  assert.equal(cleared.isImportant, false);
  const defaultImportance = (
    await request('post', '/tasks')
      .send({ ...overdue, title: prefix + ' default importance' })
      .expect(201)
  ).body;
  assert.equal(defaultImportance.isImportant, false);
  console.log(
    'PASS: task validation, pagination, scoped authorization, and persisted task importance.',
  );
};
