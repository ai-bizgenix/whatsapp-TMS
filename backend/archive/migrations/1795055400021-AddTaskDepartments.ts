import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTaskDepartments1795055400021 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE public.tasks ADD COLUMN department_id uuid,
        ADD CONSTRAINT ck_tasks_department_location CHECK (department_id IS NULL OR location_id IS NOT NULL),
        ADD CONSTRAINT fk_tasks_location_department FOREIGN KEY (company_id, location_id, department_id)
          REFERENCES public.departments (company_id, location_id, id);
      CREATE INDEX ix_tasks_location_department_created ON public.tasks
        (company_id, location_id, department_id, created_at DESC, id) WHERE location_id IS NOT NULL;
      CREATE INDEX ix_tasks_department_created ON public.tasks
        (company_id, department_id, created_at DESC, id) WHERE department_id IS NOT NULL;
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Reverting task departments requires preserving recorded department assignments.',
    );
  }
}
