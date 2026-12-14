import type { MigrationInterface, QueryRunner } from 'typeorm';
import { DatabaseSafetyError } from '../../src/database/connection-options';
import { publicRowLevelSecurityCleared } from '../development-database';

const companyScope = { company_scope: '*' };

// Use the task-before-assignment lock order from migration 0033.
const reviewedPolicies = new Map<string, Readonly<Record<string, string>>>([
  ['tasks', companyScope],
  ['task_assignments', companyScope],
  ['assistance_conversations', companyScope],
  ['assistance_messages', companyScope],
  ['assistance_notifications', companyScope],
  ['companies', companyScope],
  ['daily_report_snapshots', companyScope],
  ['departments', companyScope],
  ['employee_departments', companyScope],
  ['employees', companyScope],
  ['subcategories', companyScope],
  ['supervisor_departments', companyScope],
  ['task_progress_updates', companyScope],
  ['task_reminder_deliveries', companyScope],
  ['whatsapp_messages', companyScope],
  ['company_memberships', { ...companyScope, account_memberships: 'r' }],
  ['task_assignment_history', { company_read: 'r', company_append: 'a' }],
  ['whatsapp_dashboard_events', { dashboard_sender_scope: '*' }],
  ['whatsapp_dashboard_sessions', { dashboard_sender_scope: '*' }],
]);

type RelationSecurity = {
  name: string;
  kind: string;
  enabled: boolean;
  forced: boolean;
  policy: string | null;
  command: string | null;
  standardRoles: boolean | null;
};

type ProvisionSecurity = {
  oid: string;
  owner: string;
  acl: string;
  restricted: boolean;
};

async function provisionSecurity(runner: QueryRunner) {
  const [security]: ProvisionSecurity[] = await runner.query(`
    SELECT p.oid::text AS oid, p.proowner::text AS owner, p.proacl::text AS acl,
      p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog'] AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
        WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
      ) AS restricted
    FROM pg_catalog.pg_proc p
    WHERE p.oid = pg_catalog.to_regprocedure(
      'public.provision_company(pg_catalog.uuid,pg_catalog.int4,pg_catalog.text,pg_catalog.text,pg_catalog.text[],pg_catalog.bool,pg_catalog.text)'
    )
  `);
  return security;
}

export class RemoveRowLevelSecurity1795055400035 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) {
      throw new DatabaseSafetyError(
        'Remove row-level security in a migration transaction.',
      );
    }

    // Only reviewed identifiers are interpolated into DDL.
    const tables = [...reviewedPolicies.keys()].map(
      (name) => `ONLY public."${name}"`,
    );
    await runner.query(`
      SET LOCAL lock_timeout = '5s';
      SET LOCAL statement_timeout = '30s';
      LOCK TABLE ${tables.join(', ')} IN ACCESS EXCLUSIVE MODE;
    `);

    const catalog: RelationSecurity[] = await runner.query(`
      SELECT c.relname AS name, c.relkind AS kind, c.relrowsecurity AS enabled,
        c.relforcerowsecurity AS forced, p.polname AS policy, p.polcmd AS command,
        p.polpermissive AND p.polroles = ARRAY[0::oid] AS "standardRoles"
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_catalog.pg_policy p ON p.polrelid = c.oid
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'f')
    `);
    for (const relation of catalog) {
      const policies = reviewedPolicies.get(relation.name);
      if (
        (policies && relation.kind !== 'r') ||
        (!policies && (relation.enabled || relation.forced)) ||
        (relation.policy !== null &&
          (!relation.standardRoles ||
            policies?.[relation.policy] !== relation.command))
      ) {
        throw new DatabaseSafetyError(
          'The public schema contains unreviewed row-level security settings.',
        );
      }
    }

    const provisionBefore = await provisionSecurity(runner);
    if (provisionBefore?.restricted !== true) {
      throw new DatabaseSafetyError(
        'Company provisioning is missing or has unreviewed execution privileges.',
      );
    }

    await runner.query(
      [...reviewedPolicies]
        .flatMap(([name, policies]) => {
          const table = `public."${name}"`;
          return [
            ...Object.keys(policies).map(
              (policy) => `DROP POLICY IF EXISTS "${policy}" ON ${table};`,
            ),
            `ALTER TABLE ONLY ${table} NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY;`,
          ];
        })
        .join('\n'),
    );

    await runner.query(`
      CREATE OR REPLACE FUNCTION public.provision_company(
        owner_id uuid, owner_version integer, company_name text, company_description text,
        department_names text[], active boolean, preferred_prefix text
      ) RETURNS TABLE (id uuid, name varchar, description varchar, whatsapp_prefix varchar, is_active boolean)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
      AS $provision$
      DECLARE
        company_id_to_create uuid := pg_catalog.gen_random_uuid();
        candidate text;
        reserved boolean := false;
      BEGIN
        IF pg_catalog.current_setting('tms.user_id', true) IS DISTINCT FROM owner_id::text THEN
          RAISE EXCEPTION 'Owner context is required' USING ERRCODE = '42501';
        END IF;
        PERFORM 1 FROM public.users u WHERE u.id = owner_id
          AND u.role = 'ADMIN' AND u.auth_version = owner_version AND u.is_active FOR SHARE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Active Owner is required' USING ERRCODE = '42501';
        END IF;
        FOR attempt IN 1..2 LOOP
          candidate := CASE WHEN attempt = 1 THEN preferred_prefix
            ELSE pg_catalog.rtrim(pg_catalog.left(preferred_prefix, 23)) || '-' ||
              pg_catalog.upper(pg_catalog.left(company_id_to_create::text, 8)) END;
          INSERT INTO public.companies (id, name, description, whatsapp_prefix, timezone, is_active)
            VALUES (company_id_to_create, company_name, company_description, candidate, 'Asia/Kolkata', active)
            ON CONFLICT ON CONSTRAINT uq_companies_whatsapp_prefix DO NOTHING;
          reserved := FOUND;
          EXIT WHEN reserved;
        END LOOP;
        IF NOT reserved THEN
          RAISE EXCEPTION 'Company prefix is already reserved' USING ERRCODE = '23505';
        END IF;
        INSERT INTO public.company_memberships (company_id, user_id, role)
          VALUES (company_id_to_create, owner_id, 'ADMIN');
        INSERT INTO public.departments (company_id, name)
          SELECT company_id_to_create, department FROM pg_catalog.unnest(department_names) AS input(department);
        RETURN QUERY SELECT c.id, c.name, c.description, c.whatsapp_prefix, c.is_active
          FROM public.companies c WHERE c.id = company_id_to_create;
      END;
      $provision$;

      CREATE FUNCTION public.reject_task_assignment_history_mutation()
      RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog
      AS $history$
      BEGIN
        RAISE EXCEPTION 'Task assignment history is append-only.' USING ERRCODE = '42501';
      END;
      $history$;

      CREATE TRIGGER task_assignment_history_append_only
        BEFORE UPDATE OR DELETE OR TRUNCATE ON public.task_assignment_history
        FOR EACH STATEMENT EXECUTE FUNCTION public.reject_task_assignment_history_mutation();
      ALTER TABLE public.task_assignment_history ENABLE ALWAYS TRIGGER task_assignment_history_append_only;
      REVOKE ALL ON FUNCTION public.reject_task_assignment_history_mutation() FROM PUBLIC;
    `);

    const provisionAfter = await provisionSecurity(runner);
    if (
      provisionAfter?.restricted !== true ||
      provisionAfter.oid !== provisionBefore.oid ||
      provisionAfter.owner !== provisionBefore.owner ||
      provisionAfter.acl !== provisionBefore.acl
    ) {
      throw new DatabaseSafetyError('Company provisioning privileges changed.');
    }
    if (!(await publicRowLevelSecurityCleared(runner))) {
      throw new DatabaseSafetyError(
        'Row-level security settings remain in the public schema.',
      );
    }
  }

  async down(): Promise<void> {
    throw new DatabaseSafetyError(
      'Restoring row-level security requires a reviewed forward migration.',
    );
  }
}
