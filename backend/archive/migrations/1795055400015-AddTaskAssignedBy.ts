import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTaskAssignedBy1795055400015 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE public.tasks
      ADD COLUMN assigned_by uuid,
      ADD CONSTRAINT fk_tasks_assigned_by FOREIGN KEY (assigned_by)
        REFERENCES public.users (id) ON UPDATE RESTRICT ON DELETE RESTRICT`);
    await queryRunner.query(`UPDATE public.tasks t SET assigned_by = u.id
      FROM public.users u WHERE u.id = t.created_by_user_id AND u.role = 'ADMIN'
        AND t.assigned_by IS NULL`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE public.tasks DROP COLUMN assigned_by');
  }
}
