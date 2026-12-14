import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddOrganizationSubcategories1795055400024 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE public.companies ADD COLUMN single_location_placement boolean NOT NULL DEFAULT false;
      ALTER TABLE public.companies NO FORCE ROW LEVEL SECURITY;
      UPDATE public.companies SET single_location_placement = true WHERE business_type = 'GARMENT';
      ALTER TABLE public.companies FORCE ROW LEVEL SECURITY;

      ALTER TABLE public.organization_locations ALTER COLUMN business_type DROP NOT NULL;
      ALTER TABLE public.organization_locations ADD CONSTRAINT fk_organization_locations_company
        FOREIGN KEY (company_id) REFERENCES public.companies (id);

      CREATE TABLE public.organization_subcategories (
        id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
        company_id uuid NOT NULL REFERENCES public.companies (id),
        name varchar(120) NOT NULL CHECK (btrim(name) <> ''),
        UNIQUE (company_id, id)
      );
      CREATE UNIQUE INDEX uq_organization_subcategory_name
        ON public.organization_subcategories (company_id, lower(btrim(name)));

      ALTER TABLE public.organization_subcategories ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.organization_subcategories FORCE ROW LEVEL SECURITY;
      CREATE POLICY company_scope ON public.organization_subcategories
        USING (company_id::text = pg_catalog.current_setting('tms.company_id', true))
        WITH CHECK (company_id::text = pg_catalog.current_setting('tms.company_id', true));

      ALTER TABLE public.departments ADD COLUMN subcategory_id uuid;
      ALTER TABLE public.departments ADD CONSTRAINT fk_departments_subcategory
        FOREIGN KEY (company_id, subcategory_id) REFERENCES public.organization_subcategories (company_id, id);
      CREATE INDEX ix_departments_subcategory ON public.departments (company_id, subcategory_id)
        WHERE subcategory_id IS NOT NULL;
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Reverting requires preserving subcategories and locations created without a business type.',
    );
  }
}
