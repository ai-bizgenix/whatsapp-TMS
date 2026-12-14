import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadCompanyOverviews, summarizeCompany } from '../src/app/dashboard/company-overview.ts';

const company = { id: 'company-a', name: 'Company A', status: 'active' };
const india = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata' });
const dayKey = (timestamp) => india.format(timestamp);

test('counts work by status and separates overdue tasks from remaining deadlines in India time', () => {
  const now = Date.parse('2026-11-22T17:00:00Z');
  const tasks = [
    { id: 'past', status: 'IN_PROGRESS', dueDate: '2026-11-22T16:00:00Z' },
    { id: 'today', status: 'IN_PROGRESS', dueDate: '2026-11-22T18:00:00Z' },
    { id: 'tomorrow', status: 'IN_PROGRESS', dueDate: '2026-11-22T19:00:00Z' },
    { id: 'done', status: 'COMPLETED', dueDate: '2026-11-21T18:00:00Z' },
    { id: 'unscheduled', status: 'IN_PROGRESS', dueDate: null },
  ].map((task) => ({ ...task, title: task.id }));

  const summary = summarizeCompany(company, tasks, now, dayKey);
  assert.deepEqual(summary.counts, { IN_PROGRESS: 4, COMPLETED: 1 });
  assert.equal(summary.total, 5);
  assert.equal(summary.overdue, 1);
  assert.equal(summary.dueToday, 1);
  assert.deepEqual(summary.deadlines.map(({ id, overdue }) => [id, overdue]), [
    ['past', true],
    ['today', false],
  ]);
  assert.ok(summary.deadlines.every((deadline) => deadline.company.id === company.id));
});

test('loads a large company list with bounded concurrency and publishes individual failures', async () => {
  const companies = Array.from({ length: 17 }, (_, id) => ({ ...company, id: String(id) }));
  const results = new Map();
  let pending = 0;
  let peak = 0;

  await loadCompanyOverviews(
    companies,
    async (row) => {
      peak = Math.max(peak, ++pending);
      await new Promise((resolve) => setImmediate(resolve));
      pending--;
      if (row.id === '6') throw new Error('Unavailable');
      return summarizeCompany(row, [], 0, dayKey);
    },
    (id, result) => results.set(id, result),
    () => true,
  );

  assert.equal(peak, 4);
  assert.equal(results.size, companies.length);
  assert.equal(results.get('6'), null);
  assert.equal(results.get('16').total, 0);
});

test('leaving the dashboard discards outstanding results and stops queued loads', async () => {
  const companies = Array.from({ length: 10 }, (_, id) => ({ ...company, id: String(id) }));
  let current = true;
  const pending = [];
  const load = loadCompanyOverviews(
    companies,
    () => new Promise((resolve) => pending.push(resolve)),
    () => assert.fail('An obsolete request published data.'),
    () => current,
  );
  current = false;
  for (const resolve of pending) resolve(null);
  await load;
  assert.equal(pending.length, 4);
});
