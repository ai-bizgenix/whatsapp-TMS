import assert from 'node:assert/strict';
import test from 'node:test';
import { indiaCalendarDate } from '../src/app/lib/date.ts';
import { collectRequests, freezeStages, latestAssignmentReplies, matchesRequest, openStages, orderRequests, pageRequests, requestQuery } from '../src/app/tasks/freeze-requests.ts';

const filters = { departmentId: '', shopId: '', supervisor: '', assignee: '', temporaryEmployeeId: '', datePeriod: '' };
const row = { companyId: 'a', id: 'request-a', departmentId: null, routingDepartmentIds: ['department-a'],
  temporaryEmployeeId: 'worker-a', employeeId: null, referenceId: 'T-001', employeeName: 'Amita',
  taskTitle: 'Prepare samples', reason: 'Awaiting delivery', effectiveDueAt: '2026-12-14T18:30:00.000Z',
  frozenAt: '2026-12-01T12:00:00Z' };

test('request queries send only supported scope, stage and pagination, with distinct role workflow stages', () => {
  assert.deepEqual(Object.fromEntries(requestQuery('history', '', 2, 25)), { scope: 'history', page: '2', perPage: '25' });
  assert.equal(requestQuery('open', 'AWAITING_SUPERVISOR_REPLY', 1, 10).get('stage'), 'AWAITING_SUPERVISOR_REPLY');
  assert.equal(freezeStages.AWAITING_SUPERVISOR_REPLY, 'Returned to Supervisor');
  assert.ok(openStages.includes('APPROVED_FROZEN'));
  assert.ok(!openStages.includes('RETURNED_TO_EMPLOYEE'));
});

test('filters use actual assignment employee IDs, routing departments and Kolkata effective dates', () => {
  assert.ok(matchesRequest(row, { ...filters, departmentId: 'department-a', temporaryEmployeeId: 'worker-a',
    datePeriod: '2026-12-15' }, ' t-001 ', indiaCalendarDate));
  assert.ok(!matchesRequest(row, { ...filters, departmentId: 'other' }, '', indiaCalendarDate));
  assert.ok(!matchesRequest(row, { ...filters, assignee: 'collector-a' }, '', indiaCalendarDate));
  assert.ok(!matchesRequest(row, { ...filters, datePeriod: '2026-12-14' }, '', indiaCalendarDate));
  assert.ok(!matchesRequest(row, filters, 'unrelated', indiaCalendarDate));
  assert.ok(matchesRequest({ ...row, effectiveDueAt: null }, filters, 'delivery', indiaCalendarDate));
});

test('a notification finds a closed request on later pages without accepting a different company', async () => {
  const pages = [];
  const read = async (company, query) => {
    assert.equal(company, 'a');
    assert.equal(query.get('scope'), 'all');
    const page = Number(query.get('page'));
    pages.push(page);
    return { items: page === 1 ? [{ ...row, companyId: 'b' }] : [row], total: 201, page, perPage: 100 };
  };
  assert.deepEqual(await collectRequests(read, 'a', 'all', '', row.id), [row]);
  assert.deepEqual(pages, [1, 2]);
});

test('selects the latest actual supervisor reply separately for each assignment on the same task', () => {
  const first = { ...row, taskId: 'task', assignmentId: 'own', stage: 'RETURNED_TO_EMPLOYEE',
    supervisorMessage: 'Use the revised schedule.', supervisorRepliedAt: '2026-12-02T10:00:00Z' };
  const later = { ...first, id: 'follow-up', supervisorMessage: 'Collect the order today.', supervisorRepliedAt: '2026-12-03T10:00:00Z' };
  const collected = { ...first, assignmentId: 'collected', supervisorMessage: 'Confirm the headcount.' };
  const replies = latestAssignmentReplies([later, collected, first,
    { ...later, stage: 'SUPERVISOR_REJECTED', supervisorMessage: 'Different decision' },
    { ...later, supervisorRepliedAt: null }, { ...later, supervisorRepliedAt: 'invalid' }]);
  assert.equal(replies.size, 2);
  assert.equal(replies.get('own'), later);
  assert.equal(replies.get('collected'), collected);
});

test('combine, order and paginate all authorized companies before rendering local filters', async () => {
  const returned = await collectRequests(async (company, query) => {
    const page = Number(query.get('page'));
    const other = { ...row, id: 'request-b', frozenAt: '2026-12-12T09:00:00Z' };
    return { items: page === 1 ? [row] : [row, other], page, perPage: 100, total: 102 };
  }, 'a', 'open', '');
  assert.equal(returned.length, 2);
  const recent = { ...row, id: 'request-c', companyId: 'c', frozenAt: '2026-12-16T09:00:00Z' };
  const sorted = orderRequests([...returned, recent]);
  assert.deepEqual(pageRequests(sorted, 1, 2).items.map((r) => r.id), ['request-c', 'request-b']);
  assert.deepEqual(pageRequests(sorted, 4, 2), { items: [row], total: 3, page: 2, perPage: 2 });
});
