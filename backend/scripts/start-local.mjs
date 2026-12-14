import 'dotenv/config';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { access, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

if (process.env.TMS_ISOLATED_TEST === '1' || process.env.NODE_ENV === 'test') {
  throw new Error('start:local is forbidden in the isolated harness.');
}

const projectDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const databaseDir = path.join(projectDir, '.local', 'postgres');
const require = createRequire(import.meta.url);
const { Client } = require('pg');
const { databaseOptions } = require('../src/database/connection-options.ts');
const {
  requireNonSuperuser,
} = require('../src/database/connection-verification.ts');
const options = databaseOptions(process.env);

if (options.url || options.host !== '127.0.0.1') {
  throw new Error('start:local requires DATABASE_URL to use 127.0.0.1.');
}

const postgres = new EmbeddedPostgres({
  databaseDir,
  user: options.username,
  password: options.password,
  port: options.port,
  persistent: true,
  onLog: (message) => console.log(`[postgres] ${message}`),
  onError: (message) => console.error(`[postgres] ${message}`),
});

let backend;
let stopping = false;

async function requireDatabase() {
  const client = new Client({
    host: options.host,
    port: options.port,
    database: options.database,
    user: options.username,
    password: options.password,
    ssl: options.ssl,
  });

  try {
    await client.connect();
    await requireNonSuperuser({
      query: async (sql) => (await client.query(sql)).rows,
    });
  } finally {
    await client.end();
  }
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function removeStalePostmasterPid() {
  const pidFile = path.join(databaseDir, 'postmaster.pid');
  if (!(await fileExists(pidFile))) {
    return;
  }

  const pid = Number.parseInt(
    (await readFile(pidFile, 'utf8')).split(/\r?\n/, 1)[0],
    10,
  );
  if (Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(pid, 0);
      return;
    } catch (error) {
      if (error?.code !== 'ESRCH') {
        throw error;
      }
    }
  }

  await unlink(pidFile);
  console.log('Removed stale local PostgreSQL PID file.');
}

async function stop(exitCode = 0) {
  if (stopping) {
    return;
  }

  stopping = true;
  if (backend && !backend.killed) {
    backend.kill('SIGTERM');
  }

  await postgres.stop().catch((error) => {
    console.error('Could not stop local PostgreSQL cleanly:', error);
  });
  process.exitCode = exitCode;
}

async function main() {
  const isInitialized = await fileExists(path.join(databaseDir, 'PG_VERSION'));
  if (!isInitialized) {
    throw new Error(
      'start:local requires an existing PostgreSQL cluster in .local/postgres.',
    );
  }
  await removeStalePostmasterPid();
  await postgres.start();
  await requireDatabase();

  const nestCli = path.join(
    projectDir,
    'node_modules',
    '@nestjs',
    'cli',
    'bin',
    'nest.js',
  );
  backend = spawn(process.execPath, [nestCli, 'start', '--watch'], {
    cwd: projectDir,
    env: process.env,
    stdio: 'inherit',
  });
  backend.once('error', async (error) => {
    console.error('Could not start the backend:', error);
    await stop(1);
  });
  backend.once('exit', async (code) => {
    await stop(code ?? 1);
  });
}

process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());

main().catch(async (error) => {
  console.error('Local backend startup failed:', error);
  await stop(1);
});
