import assert from 'node:assert/strict';
import { test } from 'node:test';
import { orderCompanyTasks, pageCompanyTasks } from '../src/app/tasks/task-list-data.ts';

const companyA = [
  { id: 'b', companyId: 'a', createdAt: '2026-12-06T08:00:00Z' },
  { id: 'd', companyId: 'a', createdAt: '2026-12-04T08:00:00Z' },
];
const companyB = [
  { id: 'a', companyId: 'b', createdAt: '2026-12-06T08:00:00Z' },
  { id: 'c', companyId: 'b', createdAt: '2026-12-05T08:00:00Z' },
];

test('orders the combined tasks before paginating across companies', () => {
  const tasks = orderCompanyTasks([...companyA, ...companyB]);
  assert.deepEqual(pageCompanyTasks(tasks, 1, 3), {
    items: [companyB[0], companyA[0], companyB[1]],
    total: 4,
    page: 1,
    perPage: 3,
  });
  assert.deepEqual(pageCompanyTasks(tasks, 2, 3).items, [companyA[1]]);
});

test('clamps an out-of-range page for empty and populated results', () => {
  assert.deepEqual(pageCompanyTasks([], 5, 25), { items: [], total: 0, page: 1, perPage: 25 });
  assert.equal(pageCompanyTasks(companyA, 5, 1).page, 2);
});
