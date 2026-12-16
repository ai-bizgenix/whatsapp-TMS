import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateWebPush1795055400056 implements MigrationInterface {
  async up(runner: QueryRunner) {
    if (!runner.isTransactionActive)
      throw new Error('Create Web Push storage in a transaction.');
    await runner.query(`
      CREATE TABLE public.web_push_devices (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        endpoint text NOT NULL UNIQUE, p256dh text NOT NULL, auth_secret text NOT NULL,
        user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
        session_fingerprint text NOT NULL, auth_version integer NOT NULL,
        expires_at timestamptz NOT NULL, subscribed_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX ix_web_push_devices_user ON public.web_push_devices(user_id);
      CREATE TABLE public.web_push_deliveries (
        device_id uuid NOT NULL REFERENCES public.web_push_devices(id) ON DELETE CASCADE,
        kind text NOT NULL, event_id uuid NOT NULL, created_at timestamptz NOT NULL,
        attempts integer NOT NULL DEFAULT 0, next_attempt timestamptz DEFAULT now(),
        PRIMARY KEY (device_id, kind, event_id)
      );
      CREATE INDEX ix_web_push_due ON public.web_push_deliveries(next_attempt) WHERE next_attempt IS NOT NULL;
      REVOKE ALL ON public.web_push_devices, public.web_push_deliveries FROM PUBLIC;
    `);
  }

  async down(runner: QueryRunner) {
    if (!runner.isTransactionActive)
      throw new Error('Revert Web Push storage in a transaction.');
    await runner.query(
      'LOCK TABLE public.web_push_devices, public.web_push_deliveries IN ACCESS EXCLUSIVE MODE',
    );
    const [row] = await runner.query(
      'SELECT EXISTS (SELECT 1 FROM public.web_push_devices) AS populated',
    );
    if (row.populated)
      throw new Error('Cannot revert while device subscriptions exist.');
    await runner.query(
      'DROP TABLE public.web_push_deliveries, public.web_push_devices',
    );
  }
}
