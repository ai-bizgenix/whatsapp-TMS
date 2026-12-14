import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTypes1795055400001 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        CREATE TYPE public.application_role AS ENUM (
          'ADMIN', 'EMPLOYEE'
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE TYPE public.work_status AS ENUM (
          'PENDING', 'IN_PROGRESS', 'COMPLETED'
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE TYPE public.task_origin AS ENUM (
          'WEB', 'WHATSAPP'
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE TYPE public.progress_kind AS ENUM (
          'STARTED', 'PROGRESS', 'COMPLETED'
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE TYPE public.wa_direction AS ENUM (
          'INBOUND', 'OUTBOUND'
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE TYPE public.wa_kind AS ENUM (
          'INBOUND_MESSAGE', 'INBOUND_ACTION', 'STATUS_CALLBACK', 'TASK_START_PROMPT', 'TASK_REMINDER', 'DAILY_REPORT', 'REPLY'
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE TYPE public.wa_state AS ENUM (
          'RECEIVED', 'PROCESSING', 'PROCESSED', 'REJECTED', 'QUEUED', 'SENDING', 'SUBMITTED', 'FAILED', 'UNCERTAIN', 'SUPPRESSED'
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE TYPE public.wa_delivery_status AS ENUM (
          'SENT', 'DELIVERED', 'READ', 'FAILED'
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE TYPE public.reminder_kind AS ENUM (
          'DAILY_1700'
        )
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        DROP TYPE public.reminder_kind RESTRICT
      `,
    );
    await queryRunner.query(
      `
        DROP TYPE public.wa_delivery_status RESTRICT
      `,
    );
    await queryRunner.query(
      `
        DROP TYPE public.wa_state RESTRICT
      `,
    );
    await queryRunner.query(
      `
        DROP TYPE public.wa_kind RESTRICT
      `,
    );
    await queryRunner.query(
      `
        DROP TYPE public.wa_direction RESTRICT
      `,
    );
    await queryRunner.query(
      `
        DROP TYPE public.progress_kind RESTRICT
      `,
    );
    await queryRunner.query(
      `
        DROP TYPE public.task_origin RESTRICT
      `,
    );
    await queryRunner.query(
      `
        DROP TYPE public.work_status RESTRICT
      `,
    );
    await queryRunner.query(
      `
        DROP TYPE public.application_role RESTRICT
      `,
    );
  }
}
