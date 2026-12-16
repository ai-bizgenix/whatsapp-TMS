import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadCompanyOverviews } from '../src/app/dashboard/company-overview.ts';

const company = { id: 'company-a', name: 'Company A', status: 'active' };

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
      return row.id;
    },
    (id, result) => results.set(id, result),
    () => true,
  );

  assert.equal(peak, 4);
  assert.equal(results.size, companies.length);
  assert.equal(results.get('6'), null);
  assert.equal(results.get('16'), '16');
});

test('leaving the workspace discards outstanding results and stops queued loads', async () => {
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
