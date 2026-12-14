const assert = require('node:assert/strict');
const test = require('node:test');
const {
  RemoveRowLevelSecurity1795055400035,
} = require('../migrations/1795055400035-RemoveRowLevelSecurity.ts');

const migration = new RemoveRowLevelSecurity1795055400035();
const restrictedProvision = {
  oid: '101',
  owner: '20',
  acl: '{owner=X/owner,runtime=X/owner}',
  restricted: true,
};

function catalogRow(overrides = {}) {
  return {
    name: 'companies',
    kind: 'r',
    enabled: true,
    forced: true,
    policy: 'company_scope',
    command: '*',
    standardRoles: true,
    ...overrides,
  };
}

function mockRunner({
  catalog = [catalogRow()],
  provisionBefore = restrictedProvision,
  provisionAfter = restrictedProvision,
  clean = true,
} = {}) {
  const queries = [];
  const provision = [provisionBefore, provisionAfter];
  return {
    isTransactionActive: true,
    queries,
    async query(sql) {
      queries.push(sql);
      if (sql.includes('pg_catalog.to_regprocedure'))
        return [provision.shift()];
      if (sql.includes('AS "standardRoles"')) return catalog;
      if (sql.includes('AS clean')) return [{ clean }];
      return [];
    },
  };
}

test('standard removal locks and clears reviewed tables and preserves the provisioning and history guards', async () => {
  const runner = mockRunner({
    catalog: [
      catalogRow(),
      catalogRow({
        name: 'company_memberships',
        policy: 'account_memberships',
        command: 'r',
      }),
      catalogRow({
        name: 'task_assignment_history',
        policy: 'company_append',
        command: 'a',
      }),
    ],
  });

  await migration.up(runner);
  const [
    locks,
    inspect,
    provisionBefore,
    remove,
    replacement,
    provisionAfter,
    postcondition,
  ] = runner.queries;
  assert.match(locks, /SET LOCAL lock_timeout = '5s'/);
  assert.match(locks, /SET LOCAL statement_timeout = '30s'/);
  assert.match(
    locks,
    /LOCK TABLE ONLY public\."tasks", ONLY public\."task_assignments".*ACCESS EXCLUSIVE MODE/,
  );
  assert.match(inspect, /LEFT JOIN pg_catalog.pg_policy/);
  assert.match(provisionBefore, /pg_catalog.aclexplode/);
  assert.match(provisionBefore, /pg_catalog\.uuid,pg_catalog\.int4,pg_catalog\.text,pg_catalog\.text,pg_catalog\.text\[\],pg_catalog\.bool,pg_catalog\.text/);
  assert.equal(provisionAfter, provisionBefore);
  assert.equal(remove.match(/DROP POLICY IF EXISTS/g).length, 21);
  assert.equal(
    remove.match(/NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY/g)
      .length,
    19,
  );
  assert.match(
    replacement,
    /CREATE OR REPLACE FUNCTION public\.provision_company/,
  );
  assert.match(replacement, /SECURITY DEFINER SET search_path = pg_catalog/);
  assert.match(replacement, /current_setting\('tms\.user_id', true\)/);
  assert.match(replacement, /u\.role = 'ADMIN'.*u\.auth_version.*FOR SHARE/);
  assert.doesNotMatch(replacement, /set_config/);
  assert.match(replacement, /BEFORE UPDATE OR DELETE OR TRUNCATE/);
  assert.match(
    replacement,
    /ENABLE ALWAYS TRIGGER task_assignment_history_append_only/,
  );
  assert.doesNotMatch(replacement, /GRANT\s+.*\bON\s+TABLE\b/i);
  assert.match(postcondition, /namespace\.nspname = 'public'/);
  assert.match(
    postcondition,
    /relrowsecurity OR relation\.relforcerowsecurity/,
  );
  assert.match(postcondition, /pg_catalog.pg_policy/);
});

test('standard removal accepts a clean schema left by historical Dev removal', async () => {
  const runner = mockRunner({
    catalog: [
      catalogRow({
        enabled: false,
        forced: false,
        policy: null,
        command: null,
        standardRoles: null,
      }),
    ],
  });
  await migration.up(runner);
  assert.match(runner.queries.at(-1), /AS clean/);
});

test('standard removal stops before DDL if the transaction is missing or the catalog has drifted', async () => {
  const outsideTransaction = mockRunner();
  outsideTransaction.isTransactionActive = false;
  await assert.rejects(
    migration.up(outsideTransaction),
    /migration transaction/,
  );
  assert.deepEqual(outsideTransaction.queries, []);

  for (const relation of [
    catalogRow({ name: 'unreviewed_table', policy: null }),
    catalogRow({ policy: 'unreviewed_policy' }),
    catalogRow({ command: 'w' }),
    catalogRow({ standardRoles: false }),
    catalogRow({ kind: 'p' }),
  ]) {
    const runner = mockRunner({ catalog: [relation] });
    await assert.rejects(migration.up(runner), /unreviewed row-level security/);
    assert.equal(runner.queries.length, 2);
  }
});

test('standard removal rejects unexpected company provisioning privileges or remaining RLS', async () => {
  const invalidProvisioning = mockRunner({
    provisionBefore: { ...restrictedProvision, restricted: false },
  });
  await assert.rejects(
    migration.up(invalidProvisioning),
    /unreviewed execution privileges/,
  );
  assert.equal(invalidProvisioning.queries.length, 3);

  await assert.rejects(
    migration.up(
      mockRunner({ provisionAfter: { ...restrictedProvision, owner: '21' } }),
    ),
    /provisioning privileges changed/,
  );
  await assert.rejects(
    migration.up(mockRunner({ clean: false })),
    /settings remain/,
  );
  await assert.rejects(migration.down(), /reviewed forward migration/);
});
