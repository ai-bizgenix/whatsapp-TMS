import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTaskPriority1795055400029 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE public.tasks
        ADD COLUMN priority text,
        ADD CONSTRAINT ck_tasks_priority CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL'))
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE public.tasks DROP COLUMN priority');
  }
}
