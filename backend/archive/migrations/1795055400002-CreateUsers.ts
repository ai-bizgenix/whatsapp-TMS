import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateUsers1795055400002 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        CREATE TABLE public.users (
          id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
          email varchar(254) NOT NULL,
          display_name varchar(120) NOT NULL,
          password_hash text NOT NULL,
          role public.application_role NOT NULL,
          is_active boolean NOT NULL DEFAULT true,
          auth_version integer NOT NULL DEFAULT 1,
          whatsapp_number varchar(16),
          whatsapp_verified_at timestamptz,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT uq_users_email UNIQUE (email),
          CONSTRAINT uq_users_id_role UNIQUE (id, role),
          CONSTRAINT ck_users_email CHECK (email = lower(btrim(email)) AND btrim(email) <> ''),
          CONSTRAINT ck_users_display_name CHECK (btrim(display_name) <> ''),
          CONSTRAINT ck_users_password_hash CHECK (btrim(password_hash) <> ''),
          CONSTRAINT ck_users_auth_version CHECK (auth_version >= 1),
          CONSTRAINT ck_users_whatsapp_number CHECK (whatsapp_number IS NULL OR whatsapp_number ~ '^[+][1-9][0-9]{1,14}$'),
          CONSTRAINT ck_users_whatsapp_verified CHECK (whatsapp_verified_at IS NULL OR whatsapp_number IS NOT NULL),
          CONSTRAINT ck_users_whatsapp_role CHECK (whatsapp_number IS NULL OR role = 'ADMIN')
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_users_whatsapp_number
          ON public.users (whatsapp_number)
          WHERE whatsapp_number IS NOT NULL
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        DROP TABLE public.users RESTRICT
      `,
    );
  }
}
