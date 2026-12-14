import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';

type Environment = Record<string, string | undefined>;
export class DatabaseSafetyError extends Error {}
const safeOptions = {
  type: 'postgres' as const,
  entities: [],
  migrations: [],
  synchronize: false,
  migrationsRun: false,
  dropSchema: false,
  installExtensions: false,
  logging: false,
};

export function checkNeonHost(target: URL, expectedHost: string) {
  if (target.hostname !== expectedHost.trim().toLowerCase()) {
    throw new DatabaseSafetyError(
      'The Neon hostname does not match the selected branch endpoint.',
    );
  }
}

export function neonConnectionUrl(value: string | undefined): URL {
  if (!value?.trim() || /YOUR_|REPLACE_WITH/i.test(value)) {
    throw new DatabaseSafetyError('Provide a complete Neon PostgreSQL URL.');
  }
  let url: URL;
  try {
    url = new URL(value.trim());
    if (
      /[\/\\\s]/.test(decodeURIComponent(url.pathname.slice(1))) ||
      !decodeURIComponent(url.username)
    )
      throw new Error();
  } catch {
    throw new DatabaseSafetyError('Use a complete Neon PostgreSQL URL.');
  }
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !/^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)+\.neon\.tech$/i.test(url.hostname) ||
    !url.username ||
    !url.password ||
    url.pathname.length < 2 ||
    url.hash ||
    (url.port && url.port !== '5432')
  ) {
    throw new DatabaseSafetyError(
      'Use a complete Neon PostgreSQL URL on port 5432.',
    );
  }
  for (const key of url.searchParams.keys()) {
    if (!['sslmode', 'connect_timeout', 'channel_binding'].includes(key)) {
      throw new DatabaseSafetyError(
        'Conflicting or unsupported Neon URL parameters.',
      );
    }
  }
  const channel = url.searchParams.getAll('channel_binding');
  if (
    channel.length > 1 ||
    channel.some((value) => !['require', 'prefer'].includes(value))
  ) {
    throw new DatabaseSafetyError('Unsupported Neon channel_binding setting.');
  }
  url.port = '5432';
  url.searchParams.set('sslmode', 'verify-full');
  url.searchParams.set('connect_timeout', '30');
  return url;
}

export function configuredNeonUrl(env: Environment): URL {
  if (!env.DATABASE_URL?.trim()) {
    throw new DatabaseSafetyError(
      'Set DATABASE_URL to a complete Neon PostgreSQL URL.',
    );
  }
  const target = neonConnectionUrl(env.DATABASE_URL);
  if (env.NEON_EXPECTED_HOST) checkNeonHost(target, env.NEON_EXPECTED_HOST);
  return target;
}

export function databaseOptions(env: Environment): PostgresConnectionOptions {
  if (env.DATABASE_URL) {
    const local = loopbackUrlOptions(env.DATABASE_URL);
    if (local) return local;
  }
  const url = configuredNeonUrl(env);
  // pg lets URL SSL options override the explicit certificate-verification config.
  url.searchParams.delete('sslmode');
  return {
    ...safeOptions,
    schema: 'public',
    url: url.toString(),
    ssl: { rejectUnauthorized: true },
    extra: { max: 3, enableChannelBinding: true },
    connectTimeoutMS: 30000,
  };
}

function loopbackUrlOptions(
  value: string,
): PostgresConnectionOptions | undefined {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (!url || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))
    return;
  try {
    const port = Number(url.port);
    const username = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    const database = decodeURIComponent(url.pathname.slice(1));
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      url.search ||
      url.hash ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      !username ||
      !password ||
      !database ||
      /[\/\\\s]/.test(database)
    )
      throw new Error();
    return {
      ...safeOptions,
      schema: 'public',
      host: url.hostname === '[::1]' ? '::1' : url.hostname,
      port,
      username,
      password,
      database,
      ssl: false,
      extra: { max: 3 },
    };
  } catch {
    throw new DatabaseSafetyError(
      'Set DATABASE_URL to a complete loopback PostgreSQL URL with an explicit port.',
    );
  }
}
