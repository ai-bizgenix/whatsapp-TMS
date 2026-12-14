import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RenameOrganizationSubcategories1795055400032 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE public.organization_subcategories RENAME TO subcategories;
      ALTER TABLE public.subcategories
        RENAME CONSTRAINT organization_subcategories_pkey TO subcategories_pkey;
      ALTER TABLE public.subcategories
        RENAME CONSTRAINT organization_subcategories_name_check TO subcategories_name_check;
      ALTER TABLE public.subcategories
        RENAME CONSTRAINT organization_subcategories_company_id_id_key TO subcategories_company_id_id_key;
      ALTER INDEX public.uq_organization_subcategory_name RENAME TO uq_subcategory_name;

      ALTER TABLE public.companies
        DROP COLUMN business_type,
        ADD COLUMN allows_subcategories boolean NOT NULL DEFAULT true,
        ADD CONSTRAINT ck_companies_shop_prefix_reserved CHECK (whatsapp_prefix NOT IN ('PSA', 'PDC'));

      -- A disabled company has no eligible parent key. The FK also blocks
      -- changing a populated company to company-only scope.
      ALTER TABLE public.companies
        ADD COLUMN subcategory_parent_id uuid GENERATED ALWAYS AS
          (CASE WHEN allows_subcategories THEN id END) STORED,
        ADD CONSTRAINT uq_companies_subcategory_parent_id UNIQUE (subcategory_parent_id);

      ALTER TABLE public.subcategories
        DROP CONSTRAINT organization_subcategories_company_id_fkey,
        ADD CONSTRAINT fk_subcategories_enabled_company
          FOREIGN KEY (company_id) REFERENCES public.companies (subcategory_parent_id),
        ADD COLUMN code varchar(32),
        ADD CONSTRAINT uq_subcategories_code UNIQUE (code),
        ADD CONSTRAINT ck_subcategories_code CHECK (code ~ '^[A-Z][A-Z0-9]{0,31}$' AND code <> 'AN');
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Restore the pre-migration backup to recover the retired business types and pre-cutover schema.',
    );
  }
}
