import type { QueryRunner } from 'typeorm';
import { DatabaseSafetyError } from './connection-options';

/** Validate the client TLS socket and database identity on the same connection. */
export async function verifyNeonRunner(
  runner: Pick<QueryRunner, 'connect' | 'query'>,
  expected: URL,
) {
  const client = await runner.connect();
  const socket = client?.connection?.stream;
  if (socket?.encrypted !== true || socket?.authorized !== true) {
    throw new DatabaseSafetyError(
      'Connected database transport is not certificate-verified TLS.',
    );
  }
  const [identity] = await runner.query(
    'SELECT current_database() AS database, current_user AS role',
  );
  if (
    identity?.database !== decodeURIComponent(expected.pathname.slice(1)) ||
    identity?.role !== decodeURIComponent(expected.username)
  ) {
    throw new DatabaseSafetyError(
      'Connected database identity did not match the approved target.',
    );
  }
}

export async function requireNonSuperuser(runner: Pick<QueryRunner, 'query'>) {
  const [role] = await runner.query(
    'SELECT NOT rolsuper AS safe FROM pg_catalog.pg_roles WHERE rolname = current_user',
  );
  if (role?.safe !== true) {
    throw new DatabaseSafetyError(
      'The API requires a non-superuser database login.',
    );
  }
}

export async function verifyNeonRuntime(
  runner: Pick<QueryRunner, 'connect' | 'query'>,
  target: URL,
) {
  await verifyNeonRunner(runner, target);
  await requireNonSuperuser(runner);
}
