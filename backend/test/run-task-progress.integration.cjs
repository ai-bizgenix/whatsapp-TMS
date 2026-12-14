'use strict';

// node -r ts-node/register/transpile-only test/run-task-progress.integration.cjs --disposable [--with-app]
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { randomBytes, randomInt } = require('node:crypto');
const {
  mkdtemp,
  readdir,
  readFile,
  rm,
  unlink,
  writeFile,
} = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DataSource } = require('typeorm');
const { schemaFingerprint } = require('../src/database/baseline-schema.ts');
const { databaseOptions } = require('../src/database/connection-options.ts');
const { activeMigrations } = require('../src/database/neon-cli.ts');
const verifyTaskProgressMigrations = require('./task-progress-migrations.integration.cjs');

async function main() {
  const withApp = process.argv.includes('--with-app');
  assert.deepEqual(
    process.argv.slice(2),
    withApp ? ['--disposable', '--with-app'] : ['--disposable'],
    'Explicitly approve use of a disposable local cluster.',
  );
  const backend = path.resolve(__dirname, '..');
  const migrationRoot = path.join(backend, 'src', 'database', 'migration');
  const sourceFiles = (await readdir(migrationRoot)).filter((name) =>
    name.endsWith('.ts'),
  );
  assert.equal(sourceFiles.length, activeMigrations.length);
  for (const name of sourceFiles) {
    const sql = await readFile(path.join(migrationRoot, name), 'utf8');
    assert.doesNotMatch(
      sql,
      /\b(?:create|alter|drop)\s+policy\b|\b(?:enable|disable|force|no\s+force)\s+row\s+level\s+security\b|\bset\s+(?:(?:local|session)\s+)?row_security\b/i,
      name,
    );
  }

  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  const binaries = await import(
    '@embedded-postgres/' + platform + '-' + process.arch
  );
  const base = process.platform === 'win32' ? backend : path.resolve(tmpdir());
  const directory = await mkdtemp(path.join(base, '.task-progress-pg-'));
  const cluster = path.join(directory, 'cluster');
  const passwordFile = path.join(directory, 'password');
  const port = randomInt(49152, 65536);
  const username = 'tms_task_fixture';
  const password = randomBytes(24).toString('hex');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !/^(?:PG|DATABASE_URL$|DATABASE_MIGRATION_URL$|NEON_EXPECTED_HOST$|DOTENV_CONFIG_|WHATSAPP_|GOOGLE_DRIVE_)/i.test(
          name,
        ),
    ),
  );
  const connection = (database, user = username, secret = password) =>
    'postgresql://' +
    user +
    ':' +
    secret +
    '@127.0.0.1:' +
    port +
    '/' +
    database;
  const options = (database) =>
    databaseOptions({ DATABASE_URL: connection(database) });
  const pgOptions = { env, windowsHide: true, encoding: 'utf8' };
  const connections = [];
  const open = async (database, migrations = []) => {
    const source = new DataSource({ ...options(database), migrations });
    connections.push(source);
    return source.initialize();
  };
  let postgres;
  let postgresLog = '';
  try {
    await writeFile(passwordFile, password + '\n', { flag: 'wx' });
    const initialized = spawnSync(
      binaries.initdb,
      [
        '--pgdata=' + cluster,
        '--auth=scram-sha-256',
        '--username=' + username,
        '--pwfile=' + passwordFile,
        '--encoding=UTF8',
        '--locale=C',
      ],
      pgOptions,
    );
    await unlink(passwordFile);
    if (initialized.error) throw initialized.error;
    assert.equal(initialized.status, 0, initialized.stderr);
    await new Promise((resolve, reject) => {
      postgres = spawn(
        binaries.postgres,
        [
          '-D',
          cluster,
          '-p',
          String(port),
          '-c',
          'listen_addresses=127.0.0.1',
          '-c',
          'unix_socket_directories=',
        ],
        pgOptions,
      );
      postgres.on('error', reject);
      postgres.on('close', (code) =>
        reject(
          new Error(
            'Could not start disposable PostgreSQL (' +
              code +
              ').\n' +
              postgresLog,
          ),
        ),
      );
      postgres.stderr.on('data', (entry) => {
        postgresLog = (postgresLog + entry).slice(-4000);
        if (
          postgresLog.includes('database system is ready to accept connections')
        )
          resolve();
      });
    });

    const admin = await open('postgres');
    await admin.query('CREATE DATABASE tms_progress_upgrade');
    await admin.query('CREATE DATABASE tms_progress_app');
    const prior = await open(
      'tms_progress_upgrade',
      activeMigrations.slice(0, 3),
    );
    assert.equal((await prior.runMigrations({ transaction: 'all' })).length, 3);
    await verifyTaskProgressMigrations(options('tms_progress_upgrade'));
    const fresh = await open('tms_progress_app', activeMigrations);
    assert.deepEqual(
      (await fresh.runMigrations({ transaction: 'all' })).map(
        ({ name }) => name,
      ),
      activeMigrations.map(({ name }) => name),
    );
    const [{ comments }] = await fresh.query(
      "SELECT to_regclass('public.task_comments')::text AS comments",
    );
    assert.equal(comments, 'task_comments');
    assert.equal(
      await schemaFingerprint(fresh, { requireNullableTaskDueDate: true }),
      await schemaFingerprint(prior, { requireNullableTaskDueDate: true }),
    );
    console.log('PASS: fresh and populated upgrade schemas match.');
    if (withApp) {
      const runtime = 'tms_task_runtime';
      const runtimePassword = randomBytes(24).toString('hex');
      await admin.query(
        `CREATE ROLE ${runtime} LOGIN PASSWORD '${runtimePassword}'`,
      );
      await fresh.query(`GRANT USAGE ON SCHEMA public TO ${runtime}`);
      await fresh.query(
        `GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO ${runtime}`,
      );
      await fresh.query(`
        GRANT DELETE ON public.employee_departments, public.supervisor_departments,
          public.task_progress_photo_uploads TO ${runtime}`);
      await fresh.query(`
        GRANT EXECUTE ON FUNCTION public.provision_company(uuid, integer, text, text, text[], boolean, text)
        TO ${runtime}`);
      const config = path.join(directory, 'disposable.json');
      await writeFile(
        config,
        JSON.stringify({
          admin: connection('tms_progress_app'),
          runtime: connection('tms_progress_app', runtime, runtimePassword),
        }),
        { flag: 'wx' },
      );
      const app = spawnSync(
        process.execPath,
        [
          '-r',
          'ts-node/register/transpile-only',
          'test/task-handoff-disposable.cjs',
          config,
        ],
        { cwd: backend, env, stdio: 'inherit', windowsHide: true },
      );
      if (app.error) throw app.error;
      assert.equal(app.status, 0, 'The disposable handoff API suite failed.');
    }
  } finally {
    for (const source of connections.reverse()) {
      if (source.isInitialized) await source.destroy();
    }
    if (postgres?.pid && postgres.exitCode === null) {
      const stopped = spawnSync(
        binaries.pg_ctl,
        ['-D', cluster, '-m', 'fast', 'stop'],
        pgOptions,
      );
      assert.equal(stopped.status, 0, stopped.stderr);
    }
    assert.equal(path.dirname(path.resolve(directory)), base);
    await rm(directory, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
