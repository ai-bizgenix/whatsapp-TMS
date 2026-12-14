import { readFileSync } from 'fs';
import { resolve } from 'path';
import { Socket } from 'net';
import { databaseOptions } from '../database/connection-options';
type Environment = Record<string, string | undefined>;

export function isIsolatedTest(env: Environment = process.env): boolean {
  return (
    env.TMS_ISOLATED_TEST === '1' ||
    env.NODE_ENV === 'test' ||
    !!env.JEST_WORKER_ID
  );
}

export function assertIsolatedTest(env: Environment = process.env): void {
  if (env.TMS_ISOLATED_TEST !== '1')
    throw new Error('Tests require the isolated harness launcher.');
  if (!(Socket.prototype.connect as any)[Symbol.for('tms.networkGuard')])
    throw new Error('Network isolation preload is required.');
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32)
    throw new Error('A generated harness signing secret is required.');
  for (const key of Object.keys(env)) {
    if (
      key === 'DOTENV_CONFIG_PATH' &&
      env[key] === resolve(__dirname, '../../../.local/harness-empty.env') &&
      readFileSync(env[key], 'utf8') === ''
    )
      continue;
    if (/^(PG|WHATSAPP_|DOTENV_CONFIG_)/.test(key) && env[key]) {
      throw new Error(`Unexpected inherited configuration: ${key}`);
    }
  }
}

export function assertDatabaseDestination(options: {
  host?: unknown;
  port?: unknown;
  database?: unknown;
  username?: unknown;
  password?: unknown;
  url?: unknown;
  ssl?: unknown;
}): void {
  if (!isIsolatedTest()) return;
  assertIsolatedTest();
  const expected = databaseOptions(process.env);
  if (
    expected.url ||
    expected.host !== '127.0.0.1' ||
    expected.port !== 55432 ||
    !['tms_test', 'tms_baseline'].includes(expected.database ?? '') ||
    expected.username !== 'tms_harness' ||
    !expected.password ||
    expected.ssl
  ) {
    throw new Error(
      'Database destination is outside the disposable harness contract.',
    );
  }
  if (
    options.url ||
    options.host !== expected.host ||
    options.port !== expected.port ||
    options.database !== expected.database ||
    options.username !== expected.username ||
    options.password !== expected.password ||
    options.ssl
  ) {
    throw new Error(
      'Effective DataSource options differ from the isolated destination.',
    );
  }
}
