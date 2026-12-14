import type { MigrationInterface, QueryRunner } from 'typeorm';

const tenantTables = [
  'companies',
  'departments',
  'employees',
  'company_memberships',
  'tasks',
  'task_assignments',
  'daily_report_snapshots',
  'whatsapp_messages',
  'task_progress_updates',
  'task_reminder_deliveries',
] as const;

// The trusted server must set this GUC transaction-locally after authorization.
// Guard the UUID cast so missing, empty, or invalid settings deny access.
const companyContext = `
  CASE
    WHEN pg_catalog.current_setting('tms.company_id', true)
      ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN pg_catalog.current_setting('tms.company_id', true)::uuid
  END
`;

const provisionSignature =
  'public.provision_company(uuid, integer, text, text, text[], boolean, text)';

// Policies do not confer privileges. Runtime roles and grants need a reviewed matrix.
export class AddTenantPolicies1795055400014 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of tenantTables) {
      const tenantKey = table === 'companies' ? 'id' : 'company_id';
      await queryRunner.query(
        `ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`,
      );
      await queryRunner.query(
        `ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY`,
      );
      await queryRunner.query(`
        CREATE POLICY company_scope ON public.${table}
          USING (${tenantKey} = (${companyContext}))
          WITH CHECK (${tenantKey} = (${companyContext}))
      `);
    }
    // The trusted application sets account context in the membership discovery transaction.
    // Other users' memberships and all operational tables remain company-scoped.
    await queryRunner.query(`
      CREATE POLICY account_memberships ON public.company_memberships
        FOR SELECT USING (user_id::text = pg_catalog.current_setting('tms.user_id', true))
    `);
    await queryRunner.query(`
      CREATE FUNCTION public.provision_company(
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
        PERFORM pg_catalog.set_config('tms.company_id', company_id_to_create::text, true);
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
      $provision$
    `);
    await queryRunner.query(
      `REVOKE ALL ON FUNCTION ${provisionSignature} FROM PUBLIC`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP FUNCTION ${provisionSignature}`);
    await queryRunner.query(
      'DROP POLICY account_memberships ON public.company_memberships',
    );
    for (const table of [...tenantTables].reverse()) {
      await queryRunner.query(`DROP POLICY company_scope ON public.${table}`);
      await queryRunner.query(
        `ALTER TABLE public.${table} NO FORCE ROW LEVEL SECURITY`,
      );
      await queryRunner.query(
        `ALTER TABLE public.${table} DISABLE ROW LEVEL SECURITY`,
      );
    }
  }
}
