import type { MigrationInterface, QueryRunner } from 'typeorm';
import { DatabaseSafetyError } from '../../src/database/connection-options';
import { verifyNeonRunner } from '../../src/database/connection-verification';
import {
  isDevelopmentRlsTarget,
  publicRowLevelSecurityCleared,
} from '../development-database';

// Keep the task-before-assignment lock order used by migration 0033.
const companyTables = [
  'tasks',
  'task_assignments',
  'assistance_conversations',
  'assistance_messages',
  'assistance_notifications',
  'companies',
  'daily_report_snapshots',
  'departments',
  'employee_departments',
  'employees',
  'subcategories',
  'supervisor_departments',
  'task_progress_updates',
  'task_reminder_deliveries',
  'whatsapp_messages',
];

const reviewedPolicies = new Map<string, readonly string[]>([
  ...companyTables.map((table): [string, string[]] => [
    table,
    ['company_scope'],
  ]),
  ['company_memberships', ['company_scope', 'account_memberships']],
  ['task_assignment_history', ['company_read', 'company_append']],
  ['whatsapp_dashboard_events', ['dashboard_sender_scope']],
  ['whatsapp_dashboard_sessions', ['dashboard_sender_scope']],
]);

type TableSecurity = {
  name: string;
  enabled: boolean;
  forced: boolean;
  policies: string[];
};

export class RemoveDevelopmentRowLevelSecurity1795055400034 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    const options = runner.connection.options;
    const target =
      options.type === 'postgres' && options.url
        ? new URL(options.url)
        : undefined;
    if (!target || !isDevelopmentRlsTarget(target)) {
      throw new DatabaseSafetyError(
        'Row-level security removal requires the approved development database.',
      );
    }
    if (!runner.isTransactionActive) {
      throw new DatabaseSafetyError(
        'Run development row-level security removal in a migration transaction.',
      );
    }
    await verifyNeonRunner(runner, target);

    // Only the reviewed names below are interpolated into DDL. Read catalog
    // state under the same locks so policies cannot change on these tables.
    const tables = [...reviewedPolicies.keys()].map(
      (name) => `public."${name}"`,
    );
    await runner.query(`
      SET LOCAL lock_timeout = '5s';
      LOCK TABLE ${tables.join(', ')} IN ACCESS EXCLUSIVE MODE;
    `);
    const catalog: TableSecurity[] = await runner.query(`
      SELECT c.relname AS name, c.relrowsecurity AS enabled,
        c.relforcerowsecurity AS forced,
        COALESCE(array_agg(p.polname::text ORDER BY p.polname)
          FILTER (WHERE p.polname IS NOT NULL), ARRAY[]::text[]) AS policies
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_catalog.pg_policy p ON p.polrelid = c.oid
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'f')
      GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity
    `);
    for (const table of catalog) {
      const policies = reviewedPolicies.get(table.name);
      if (
        (!policies && (table.enabled || table.forced)) ||
        table.policies.some((policy) => !policies?.includes(policy))
      ) {
        throw new DatabaseSafetyError(
          'The development database contains unreviewed row-level security settings.',
        );
      }
    }

    const ddl = [...reviewedPolicies].flatMap(([name, policies]) => {
      const table = `public."${name}"`;
      return [
        ...policies.map(
          (policy) => `DROP POLICY IF EXISTS "${policy}" ON ${table};`,
        ),
        `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY;`,
      ];
    });
    await runner.query(ddl.join('\n'));
    if (!(await publicRowLevelSecurityCleared(runner))) {
      throw new DatabaseSafetyError(
        'Row-level security settings remain in the development database.',
      );
    }
  }

  async down(): Promise<void> {
    throw new DatabaseSafetyError(
      'Restoring row-level security requires a reviewed forward migration for the current development schema.',
    );
  }
}
