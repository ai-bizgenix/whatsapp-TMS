'use strict';

const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const {
  CreateTmsBaseline1795055400036,
} = require('../src/database/migration/1795055400036-CreateTmsBaseline.ts');
const {
  readMigrationLedger,
  reconcileMigrationLedger,
  schemaFingerprint,
} = require('../src/database/baseline-reconciliation.ts');

const baseline = CreateTmsBaseline1795055400036;
const { AddTaskShop1795055400037 } = require('../src/database/migration/1795055400037-AddTaskShop.ts');
const { seedDevelopment } = require('../src/database/demo-seed.ts');
const { verifyPassword } = require('../src/modules/auth/credentials.ts');

function readSchemaFingerprint(source) {
  return source.transaction(async (manager) => {
    await manager.query('SET TRANSACTION READ ONLY');
    await manager.query('SET LOCAL search_path = pg_catalog, public');
    return schemaFingerprint(manager.queryRunner);
  });
}

async function businessState(source) {
  const relations = await source.query(`
    SELECT pg_catalog.quote_ident(c.relname) AS name, c.relkind AS kind,
      pg_catalog.pg_get_userbyid(c.relowner) AS owner, c.relacl::text AS grants
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'S')
      AND c.relname NOT IN ('migrations', 'migrations_id_seq')
    ORDER BY c.relname`);
  const data = [];
  for (const relation of relations) {
    const [row] = await source.query(
      relation.kind === 'S'
        ? `SELECT last_value::text AS value, is_called FROM public.${relation.name}`
        : `SELECT COALESCE(jsonb_agg(to_jsonb(item) ORDER BY to_jsonb(item)), '[]'::jsonb)::text AS value
           FROM public.${relation.name} AS item`,
    );
    data.push(row);
  }
  const functions = await source.query(`
    SELECT p.proname AS name, pg_catalog.pg_get_userbyid(p.proowner) AS owner,
      p.proacl::text AS grants
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
    ORDER BY p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)`);
  return { relations, data, functions };
}

module.exports = async function verifyBaseline({
  populated,
  archivedMigrations,
  freshOptions,
  freshRuntimeOptions,
  referenceOptions,
  testFreshApplication,
}) {
  await populated.query('CREATE DATABASE tms_fresh_baseline');
  await populated.query('CREATE DATABASE tms_schema_reference');
  const fresh = new DataSource({ ...freshOptions, migrations: [baseline] });
  const replay = new DataSource({
    ...referenceOptions,
    migrations: archivedMigrations,
  });
  const existing = new DataSource({
    ...referenceOptions,
    migrations: [baseline],
  });
  const forward = new DataSource({ ...freshOptions, migrations: [baseline, AddTaskShop1795055400037] });
  const freshRuntime = new DataSource(freshRuntimeOptions);
  try {
    await replay.initialize();
    assert.equal(
      (await replay.runMigrations({ transaction: 'all' })).length,
      archivedMigrations.length,
    );
    await fresh.initialize();
    assert.deepEqual(
      (await fresh.runMigrations({ transaction: 'all' })).map(
        ({ name }) => name,
      ),
      [baseline.name],
    );
    assert.deepEqual(await fresh.runMigrations({ transaction: 'all' }), []);
    const expectedFingerprint = await readSchemaFingerprint(fresh);
    assert.equal(await readSchemaFingerprint(replay), expectedFingerprint);
    // Keep the reconciliation fixture on the archived schema while the main
    // application fixture exercises the forward migration.
    await replay.query("INSERT INTO public.companies (name, whatsapp_prefix, timezone) VALUES ('Existing fixture', 'FIXTURE', 'Asia/Kolkata')");
    const originalLedger = await readMigrationLedger(replay);
    const originalBusinessState = await businessState(replay);
    assert.equal(
      originalLedger.at(-1)?.name,
      'RemoveRowLevelSecurity1795055400035',
    );
    await existing.initialize();
    await assert.rejects(
      existing.runMigrations({ transaction: 'all' }),
      /empty|fresh|existing|populated|initialized/i,
    );
    assert.deepEqual(await readMigrationLedger(replay), originalLedger);

    const reconcile = (approval) =>
      replay.transaction((manager) =>
        reconcileMigrationLedger(manager.queryRunner, approval),
      );
    await assert.rejects(
      reconcile({
        schemaFingerprint: expectedFingerprint,
        ledger: originalLedger.slice(1),
      }),
      /backup|ledger|history/i,
    );
    await assert.rejects(
      reconcile({
        schemaFingerprint: '0'.repeat(64),
        ledger: originalLedger,
      }),
      /schema|fingerprint/i,
    );
    assert.deepEqual(await readMigrationLedger(replay), originalLedger);
    await reconcile({
      schemaFingerprint: expectedFingerprint,
      ledger: originalLedger,
    });
    const reconciled = await readMigrationLedger(replay);
    assert.equal(reconciled.length, 1);
    assert.equal(reconciled[0].name, baseline.name);
    assert.ok(reconciled[0].id > originalLedger.at(-1).id);
    assert.deepEqual(await existing.runMigrations({ transaction: 'all' }), []);
    assert.deepEqual(await businessState(replay), originalBusinessState);
    assert.equal(await readSchemaFingerprint(replay), expectedFingerprint);

    await forward.initialize();
    assert.deepEqual((await forward.runMigrations({ transaction: 'all' })).map(({ name }) => name),
      [AddTaskShop1795055400037.name]);
    const fixture = { NODE_ENV: 'development', TMS_DEV_ADMIN_PASSWORD: 'seed-fixture-password' };
    await assert.rejects(forward.transaction(manager =>
      seedDevelopment(manager, { ...fixture, NODE_ENV: 'production' })), /requires development/);
    await forward.transaction(manager => seedDevelopment(manager, fixture));
    const before = await businessState(forward);
    await forward.transaction(manager => seedDevelopment(manager, fixture));
    assert.deepEqual(await businessState(forward), before);
    const [owner] = await forward.query("SELECT password_hash, role FROM public.users WHERE email = 'admin1@tms.com'");
    assert.equal(owner.role, 'ADMIN');
    assert.notEqual(owner.password_hash, fixture.TMS_DEV_ADMIN_PASSWORD);
    assert.equal(await verifyPassword(fixture.TMS_DEV_ADMIN_PASSWORD, owner.password_hash), true);
    assert.deepEqual(await forward.query(`SELECT c.whatsapp_prefix AS code, count(s.id)::int AS shops
      FROM public.companies c LEFT JOIN public.subcategories s ON s.company_id = c.id
      GROUP BY c.whatsapp_prefix ORDER BY 1`), [{ code: 'AN', shops: 0 }, { code: 'PARAS SAREE ART', shops: 2 }]);
    assert.deepEqual(await forward.query("SELECT code FROM public.subcategories ORDER BY code"), [{ code: 'PDC' }, { code: 'PSA' }]);

    await fresh.query(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO tms_auth_runtime',
    );
    await fresh.query(
      'GRANT EXECUTE ON FUNCTION public.provision_company(uuid, integer, text, text, text[], boolean, text) TO tms_auth_runtime',
    );
    await freshRuntime.initialize();
    await testFreshApplication(fresh, freshRuntime);
    console.log(
      'PASS: fresh baseline matches archived replay, populated data and privileges survive ledger reconciliation, and fresh provisioning and WhatsApp sessions work.',
    );
  } finally {
    for (const source of [freshRuntime, existing, forward, fresh, replay]) {
      if (source.isInitialized) await source.destroy();
    }
  }
};
