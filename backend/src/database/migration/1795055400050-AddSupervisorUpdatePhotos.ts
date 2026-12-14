import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSupervisorUpdatePhotos1795055400050 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Add Supervisor update photos in a transaction.');

    await runner.query(`
      ALTER TABLE public.task_hierarchy_events
        ADD COLUMN photo_bytes bytea,
        ADD COLUMN photo_mime text,
        ADD CONSTRAINT ck_task_hierarchy_supervisor_update_photo CHECK (
          (photo_bytes IS NULL AND photo_mime IS NULL) OR (
            event_type = 'SUPERVISOR_UPDATE' AND actor_role = 'SUPERVISOR'
            AND item_id IS NOT NULL AND photo_bytes IS NOT NULL AND photo_mime IS NOT NULL
            AND photo_mime IN ('image/jpeg', 'image/png', 'image/webp')
            AND octet_length(photo_bytes) BETWEEN 1 AND 2097152
          )
        );
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error(
        'Revert Supervisor update photo storage in a transaction.',
      );

    await runner.query(
      'LOCK TABLE public.task_hierarchy_events IN ACCESS EXCLUSIVE MODE',
    );
    const [result]: { has_photos: boolean }[] = await runner.query(`
      SELECT EXISTS (
        SELECT 1 FROM public.task_hierarchy_events WHERE photo_bytes IS NOT NULL
      ) AS has_photos
    `);
    if (result?.has_photos !== false)
      throw new Error(
        'Preserve saved Supervisor update photos before reverting.',
      );

    await runner.query(`
      ALTER TABLE public.task_hierarchy_events
        DROP CONSTRAINT ck_task_hierarchy_supervisor_update_photo,
        DROP COLUMN photo_mime,
        DROP COLUMN photo_bytes;
    `);
  }
}
