import { DataSource, type QueryRunner } from 'typeorm';
import { assertDatabaseDestination } from '../testing/isolation';
import { retryDnsInitialization } from './connection-errors';
import {
  checkNeonHost,
  databaseOptions,
  DatabaseSafetyError,
} from './connection-options';
import { verifyNeonRunner } from './connection-verification';

async function inspectConnection(
  options: ReturnType<typeof databaseOptions>,
  target: URL,
) {
  assertDatabaseDestination(options);
  const source = new DataSource(options);
  try {
    await retryDnsInitialization(() => source.initialize());
    const runner = source.createQueryRunner();
    try {
      await verifyNeonRunner(runner, target);
      await runner.startTransaction('REPEATABLE READ');
      try {
        await runner.query('SET TRANSACTION READ ONLY');
        return await inspectPublicSchema(runner);
      } finally {
        await runner.rollbackTransaction();
      }
    } finally {
      await runner.release();
    }
  } finally {
    if (source.isInitialized) await source.destroy();
  }
}

async function inspectPublicSchema(runner: QueryRunner) {
  const [schemaPrivileges] = await runner.query(`
    SELECT pg_catalog.has_schema_privilege('public', 'USAGE') AS schema_usage,
      pg_catalog.has_schema_privilege('public', 'CREATE') AS schema_create,
      pg_catalog.has_database_privilege(current_database(), 'TEMP') AS create_temp`);
  const tables = await runner.query(`
    SELECT c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
      pg_catalog.pg_has_role(c.relowner, 'USAGE') AS owner_privileges,
      pg_catalog.has_table_privilege(c.oid, 'SELECT') AS can_select,
      pg_catalog.has_table_privilege(c.oid, 'INSERT') AS can_insert,
      pg_catalog.has_table_privilege(c.oid, 'UPDATE') AS can_update,
      pg_catalog.has_table_privilege(c.oid, 'DELETE') AS can_delete,
      pg_catalog.has_table_privilege(c.oid, 'TRUNCATE') AS can_truncate
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'f') ORDER BY c.relname`);
  const functions = await runner.query(`
    SELECT p.proname AS name, pg_catalog.pg_get_function_identity_arguments(p.oid) AS arguments,
      p.prosecdef AS security_definer, 'search_path=pg_catalog' = ANY(p.proconfig) AS fixed_search_path,
      pg_catalog.pg_has_role(p.proowner, 'USAGE') AS owner_privileges,
      pg_catalog.has_function_privilege(p.oid, 'EXECUTE') AS can_execute,
      EXISTS (SELECT 1 FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
        WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_can_execute
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p') ORDER BY p.proname, p.oid`);
  const [ledger] = await runner.query(
    "SELECT pg_catalog.to_regclass('public.migrations') IS NOT NULL AS present",
  );
  const migrations = ledger?.present
    ? await runner.query(
        'SELECT id, timestamp::text, name FROM public.migrations ORDER BY id',
      )
    : [];
  const policies = await runner.query(`
    SELECT c.relname AS table, p.polname AS policy, p.polcmd AS command
    FROM pg_catalog.pg_policy p JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' ORDER BY c.relname, p.polname`);
  const eventTriggers = await runner.query(`
    SELECT evtname AS name, evtevent AS event, evtenabled AS enabled
    FROM pg_catalog.pg_event_trigger ORDER BY evtname`);
  return {
    schemaPrivileges,
    tables,
    functions,
    ledgerPresent: ledger?.present,
    migrations,
    policies,
    eventTriggers,
  };
}

export async function reviewNeon(env: NodeJS.ProcessEnv) {
  if (!env.DATABASE_URL || !env.NEON_EXPECTED_HOST) {
    throw new DatabaseSafetyError(
      'Set DATABASE_URL and NEON_EXPECTED_HOST for the read-only review.',
    );
  }
  const options = databaseOptions({ DATABASE_URL: env.DATABASE_URL });
  if (!options.url) {
    throw new DatabaseSafetyError('Provide the Neon connection URL.');
  }
  const target = new URL(options.url);
  checkNeonHost(target, env.NEON_EXPECTED_HOST);
  if (decodeURIComponent(target.pathname) !== '/neondb') {
    throw new DatabaseSafetyError('The connection must point to neondb.');
  }
  const catalog = await inspectConnection(options, target);
  console.log(
    JSON.stringify(
      { database: 'neondb', schema: 'public', ...catalog },
      null,
      2,
    ),
  );
}
