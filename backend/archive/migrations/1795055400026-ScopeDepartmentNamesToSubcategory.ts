import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ScopeDepartmentNamesToSubcategory1795055400026 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE UNIQUE INDEX uq_departments_subcategory_name
        ON public.departments (company_id, subcategory_id, lower(btrim(name)))
        NULLS NOT DISTINCT WHERE location_id IS NULL;
      DROP INDEX public.uq_departments_company_name;
      ALTER INDEX public.uq_departments_subcategory_name
        RENAME TO uq_departments_company_name;
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    // PostgreSQL refuses the rollback if names now repeat across subcategories.
    await runner.query(`
      CREATE UNIQUE INDEX uq_departments_legacy_company_name
        ON public.departments (company_id, lower(btrim(name)))
        WHERE location_id IS NULL;
      DROP INDEX public.uq_departments_company_name;
      ALTER INDEX public.uq_departments_legacy_company_name
        RENAME TO uq_departments_company_name;
    `);
  }
}
