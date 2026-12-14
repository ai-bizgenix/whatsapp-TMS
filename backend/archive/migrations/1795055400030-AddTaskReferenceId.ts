import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  generateTaskReferenceId,
  taskReferenceIdAttempts,
} from '../../src/modules/task/task-reference';

const batchSize = 500;

export class AddTaskReferenceId1795055400030 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      'ALTER TABLE public.tasks ADD COLUMN reference_id varchar(10)',
    );
    await runner.query('SET LOCAL row_security = off');
    const tasks: { id: string }[] = await runner.query(
      'SELECT id::text AS id FROM public.tasks ORDER BY id',
    );
    const references = new Set<string>();
    const backfill: { id: string; referenceId: string }[] = [];

    for (const task of tasks) {
      let referenceId: string | undefined;
      for (let attempt = 0; attempt < taskReferenceIdAttempts; attempt++) {
        const candidate = generateTaskReferenceId();
        if (!references.has(candidate)) {
          references.add(candidate);
          referenceId = candidate;
          break;
        }
      }
      if (!referenceId)
        throw new Error('Could not generate unique task reference IDs.');
      backfill.push({ id: task.id, referenceId });
    }

    for (let offset = 0; offset < backfill.length; offset += batchSize) {
      const batch = backfill.slice(offset, offset + batchSize);
      const parameters: string[] = [];
      const values = batch.map(({ id, referenceId }, index) => {
        parameters.push(id, referenceId);
        const first = index * 2 + 1;
        return `($${first}::uuid, $${first + 1}::varchar)`;
      });
      await runner.query(
        `UPDATE public.tasks AS task SET reference_id = backfill.reference_id
         FROM (VALUES ${values.join(', ')}) AS backfill(id, reference_id)
         WHERE task.id = backfill.id AND task.reference_id IS NULL`,
        parameters,
      );
    }

    const [verification]: {
      row_count: number;
      null_count: number;
      distinct_count: number;
      invalid_count: number;
    }[] = await runner.query(`
      SELECT count(*)::int AS row_count,
             count(*) FILTER (WHERE reference_id IS NULL)::int AS null_count,
             count(DISTINCT reference_id)::int AS distinct_count,
             count(*) FILTER (
               WHERE reference_id !~ '^TSK-[A-Z0-9]{6}$'
             )::int AS invalid_count
      FROM public.tasks
    `);
    if (
      !verification ||
      verification.null_count !== 0 ||
      verification.distinct_count !== verification.row_count ||
      verification.invalid_count !== 0
    ) {
      throw new Error('Task reference ID backfill verification failed.');
    }

    await runner.query(`
      ALTER TABLE public.tasks
        ALTER COLUMN reference_id SET NOT NULL,
        ADD CONSTRAINT uq_tasks_reference_id UNIQUE (reference_id)
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Reverting task reference IDs would discard permanent identifiers.',
    );
  }
}
