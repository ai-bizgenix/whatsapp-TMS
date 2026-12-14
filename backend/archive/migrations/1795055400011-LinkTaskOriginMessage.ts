import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LinkTaskOriginMessage1795055400011 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        ALTER TABLE public.tasks
          ADD CONSTRAINT fk_tasks_origin_message FOREIGN KEY (company_id, origin_message_id)
          REFERENCES public.whatsapp_messages (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        ALTER TABLE public.tasks DROP CONSTRAINT fk_tasks_origin_message
      `,
    );
  }
}
