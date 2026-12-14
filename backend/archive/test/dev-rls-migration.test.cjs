const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  RemoveDevelopmentRowLevelSecurity1795055400034,
} = require('../migrations/1795055400034-RemoveDevelopmentRowLevelSecurity.ts');

const developmentUrl =
  'postgres://neondb_owner:synthetic@ep-withered-glade-bidis6qo.c-5.ap-southeast-1.aws.neon.tech:5432/neondb';
const migration = new RemoveDevelopmentRowLevelSecurity1795055400034();

test.beforeEach((t) => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  });
});

function fixture({
  url = developmentUrl,
  active = true,
  authorized = true,
  catalog = [],
  cleared = true,
} = {}) {
  const queries = [];
  const runner = {
    connection: { options: { type: 'postgres', url } },
    isTransactionActive: active,
    async connect() {
      return { connection: { stream: { encrypted: true, authorized } } };
    },
    async query(sql) {
      queries.push(sql);
      if (sql.includes('current_database()'))
        return [{ database: 'neondb', role: 'neondb_owner' }];
      if (sql.includes('array_agg')) return catalog;
      return [{ clean: cleared }];
    },
  };
  return { runner, queries };
}

test('Dev RLS migration locks and alters only the reviewed tables', async () => {
  const { runner, queries } = fixture();
  await migration.up(runner);
  assert.equal(queries.length, 5);
  assert.match(queries[0], /current_database\(\)/);
  assert.match(queries[1], /SET LOCAL lock_timeout = '5s'/);
  assert.match(queries[1], /LOCK TABLE .* IN ACCESS EXCLUSIVE MODE/);
  assert.equal(queries[1].match(/public\."\w+"/g).length, 19);
  assert.match(queries[2], /pg_catalog\.pg_policy/);
  assert.equal(queries[3].match(/DROP POLICY IF EXISTS/g).length, 21);
  assert.equal(
    queries[3].match(/NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY/g)
      .length,
    19,
  );
  assert.doesNotMatch(
    queries[3],
    /public\."(?:users|migrations|revoked_web_sessions)"/,
  );
});

test('Dev RLS migration rejects wrong destinations, missing transactions and unverified TLS before SQL', async () => {
  for (const [options, message] of [
    [
      { url: developmentUrl.replace(/\/neondb$/, '/other') },
      /approved development/,
    ],
    [{ active: false }, /migration transaction/],
    [{ authorized: false }, /certificate-verified TLS/],
  ]) {
    const { runner, queries } = fixture(options);
    await assert.rejects(migration.up(runner), message);
    assert.deepEqual(queries, []);
  }
});

test('Dev RLS migration rejects unreviewed flags or policies before DDL', async () => {
  for (const table of [
    { name: 'users', enabled: false, forced: true, policies: [] },
    { name: 'tasks', enabled: true, forced: true, policies: ['unexpected'] },
  ]) {
    const { runner, queries } = fixture({ catalog: [table] });
    await assert.rejects(migration.up(runner), /unreviewed row-level security/);
    assert.equal(queries.length, 3);
    assert.ok(queries.every((sql) => !sql.includes('DROP POLICY')));
  }
});

test('Dev RLS migration fails the transaction if RLS remains after DDL', async () => {
  const { runner } = fixture({ cleared: false });
  await assert.rejects(migration.up(runner), /settings remain/);
});
