import { DatabaseSafetyError } from './connection-options';

type LookupFailure = { code?: string; syscall?: string; errors?: unknown[] };

export function isDnsLookupFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const failure = error as LookupFailure;
  if (Array.isArray(failure.errors) && failure.errors.length) {
    return failure.errors.every(isDnsLookupFailure);
  }
  return (
    failure.syscall === 'getaddrinfo' &&
    ['ENOTFOUND', 'EAI_AGAIN'].includes(failure.code || '')
  );
}

/** Retry only failed name resolution before a connection, never SQL or business writes. */
export async function retryDnsInitialization<T>(
  initialize: () => Promise<T>,
  wait: (milliseconds: number) => Promise<void> = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
  report: (message: string) => void = (message) => console.warn(message),
): Promise<T> {
  const delays = [500, 1500];
  for (let attempt = 0; ; attempt++) {
    try {
      return await initialize();
    } catch (error) {
      if (!isDnsLookupFailure(error) || attempt >= delays.length) throw error;
      report(
        `Database DNS lookup unavailable; retrying connection (${attempt + 2}/3).`,
      );
      await wait(delays[attempt]);
    }
  }
}

/** Never return raw driver messages: they may contain SQL, parameters or credentials. */
export function connectionErrorMessage(error: unknown): string {
  if (error instanceof DatabaseSafetyError) return error.message;
  const failure =
    error && typeof error === 'object'
      ? (error as { code?: string; errors?: unknown[]; driverError?: unknown })
      : {};
  if (failure.driverError) return connectionErrorMessage(failure.driverError);
  if (isDnsLookupFailure(error))
    return 'Cannot resolve the database hostname after three attempts. Check your internet/VPN/DNS and copy the current connection URL from the Neon Console. No server was started.';
  if (Array.isArray(failure.errors) && failure.errors.length)
    return connectionErrorMessage(failure.errors[0]);
  switch (failure.code) {
    case 'EACCES':
    case 'EPERM':
      return 'Database connection blocked by a permission, sandbox or firewall rule. Allow this development connection to the Neon host on port 5432; do not disable TLS.';
    case 'ECONNREFUSED':
      return 'Database connection refused. Check the database host/port and whether PostgreSQL or the Neon endpoint is available.';
    case 'ETIMEDOUT':
      return 'Database connection timed out. Check your network/firewall and Neon endpoint availability.';
    case '28P01':
      return 'Database authentication failed. Check the username and password in backend/.env.';
    case '3D000':
      return 'The configured database does not exist. Check the database name in backend/.env.';
    case '42P01':
      return 'Database schema is incomplete. Check that the configured database already has the schema required by this backend.';
    case 'ENOSPC':
      return 'The machine has insufficient disk space to start the backend.';
    case 'EADDRINUSE':
      return 'The API port is already in use. Stop the other instance or choose another PORT.';
    case 'CERT_HAS_EXPIRED':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
      return 'TLS certificate verification failed. Check your system clock, certificate trust and network proxy; keep TLS verification enabled.';
    default:
      return 'Backend startup failed. Check the database configuration, schema and available API port; credentials and raw driver errors are not printed.';
  }
}
