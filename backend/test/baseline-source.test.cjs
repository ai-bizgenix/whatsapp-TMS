const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { schemaFingerprint } = require('../src/database/baseline-schema.ts');
const {
  CreateTmsBaseline1795055400036,
} = require('../src/database/migration/1795055400036-CreateTmsBaseline.ts');
const {
  MakeTaskDueDateNullable1795055400038,
} = require('../src/database/migration/1795055400038-MakeTaskDueDateNullable.ts');
const {
  AddGoogleDriveConnection1795055400042,
} = require('../src/database/migration/1795055400042-AddGoogleDriveConnection.ts');
const {
  AddDriveTaskProgressPhotos1795055400043,
} = require('../src/database/migration/1795055400043-AddDriveTaskProgressPhotos.ts');
const {
  AddTaskImportance1795055400044,
} = require('../src/database/migration/1795055400044-AddTaskImportance.ts');

const root = path.resolve(__dirname, '..');
const baselinePath = 'src/database/migration/1795055400036-CreateTmsBaseline.ts';
const provisioningPath = 'src/modules/company/company.service.ts';

function* sourceFiles(directory) {
  for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true })) {
    const name = `${directory}/${entry.name}`;
    if (entry.isDirectory()) yield* sourceFiles(name);
    else if (/\.(?:[cm]?js|ts|sql)$/.test(name) && !/\.spec\.ts$/.test(name)) yield name;
  }
}

test('active backend source cannot create policies or depend on row security settings', () => {
  for (const directory of ['src', 'scripts', 'api']) {
    for (const file of sourceFiles(directory)) {
      const source = readFileSync(path.join(root, file), 'utf8');
      assert.doesNotMatch(
        source,
        /\b(?:create|alter|drop)\s+policy\b|\b(?:enable|disable|force)\s+row\s+level\s+security\b|\bset\s+(?:(?:local|session)\s+)?row_security\b|\brow_security_active\s*\(/i,
        file,
      );
      for (const setting of source.matchAll(
        /\b(current_setting|set_config)\s*\(\s*(['"])((?:app|tms)\.[\w.]+)\2/gi,
      )) {
        assert.equal(setting[3], 'tms.user_id', file);
        assert.ok(
          (file === baselinePath && setting[1] === 'current_setting') ||
            (file === provisioningPath && setting[1] === 'set_config'),
          file,
        );
      }
    }
  }
});

test('reporting storage ties receipts to the exact assignment evidence and the matching review route', () => {
  const sql = readFileSync(path.join(root, 'src/database/migration/1795055400054-CreateTemporaryReportingResponsibilities.ts'), 'utf8')
    .replace(/\s+/g, ' ');
  assert.match(sql, /PRIMARY KEY \(company_id, assignment_id\)/);
  assert.match(sql, /PRIMARY KEY \(company_id, progress_update_id\)/);
  assert.match(sql, /CHECK \(num_nonnulls\(hierarchy_item_id, supervisor_report_id\) = 1\)/);
  assert.match(sql, /FOREIGN KEY \(company_id, assignment_id, progress_update_id\) REFERENCES public.task_progress_updates \(company_id, assignment_id, id\)/);
  assert.match(sql, /recipient.assignment_type = 'TEMPORARY'/);
  assert.match(sql, /source.id::text = person.entry #>> '\{forwarding,sourceAssignmentId\}'/);
  assert.match(sql, /h.assignment_id = r.assignment_id AND h.actor_user_id = r.supervisor_user_id/);
  assert.match(sql, /h.event_type = 'SUPERVISOR_REPORT_SUBMITTED'/);
  assert.match(sql, /p.recorded_at <= h.occurred_at/);
  assert.match(sql, /UNIQUE \(company_id, assignment_id, revision, recipient_user_id\)/);
});

test('baseline refuses to create objects in a populated schema or outside a transaction', async () => {
  const migration = new CreateTmsBaseline1795055400036();
  const calls = [];
  const runner = {
    isTransactionActive: false,
    query: async (statement) => {
      calls.push(statement);
      return [{ populated: true }];
    },
  };
  await assert.rejects(migration.up(runner), /in a transaction/);
  assert.deepEqual(calls, []);
  runner.isTransactionActive = true;
  await assert.rejects(migration.up(runner), /empty public schema/);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /pg_catalog\.pg_class/);
  await assert.rejects(migration.down(), /cannot be reverted/);
});

test('schema verification ignores generated NOT NULL names but keeps definitions and validation', async () => {
  const statements = [];
  await schemaFingerprint({
    query: async (sql) => {
      statements.push(sql);
      return statements.length === 1 ? [{ ready: true }] : [];
    },
  });
  assert.match(
    statements[1],
    /CASE WHEN c\.contype = 'n' THEN pg_catalog\.pg_get_constraintdef\(c\.oid\)\s+ELSE c\.conname::text END/,
  );
  assert.match(
    statements[1],
    /jsonb_build_array\(pg_catalog\.pg_get_constraintdef\(c\.oid\), c\.convalidated\)/,
  );
  assert.match(statements[1], /a\.attnotnull/);
});

test('the 0038 schema contract checks nullability and the default in the observed fingerprint', async () => {
  const options = { requireNullableTaskDueDate: true };
  const catalog = (definition) => ({
    query: async (sql) => sql.includes('AS ready')
      ? [{ ready: true }]
      : definition
        ? [{ kind: 'column', object: 'tasks.due_at', definition: JSON.stringify(definition) }]
        : [],
  });
  const nullable = [null, 'timestamp with time zone', false, '', '', null, null, null];
  assert.equal(
    await schemaFingerprint(catalog(nullable), options),
    await schemaFingerprint(catalog(nullable)),
  );
  for (const drift of [
    undefined,
    [null, 'timestamp with time zone', true, '', '', null, null, null],
    [null, 'timestamp with time zone', false, '', '', 'now()', null, null],
  ]) {
    await assert.rejects(
      schemaFingerprint(catalog(drift), options),
      /public\.tasks\.due_at.*nullable.*no default/,
    );
  }
});

test('task deadline migration changes only nullability in either direction', async () => {
  const statements = [];
  const migration = new MakeTaskDueDateNullable1795055400038();
  const runner = { query: async (sql) => statements.push(sql) };

  await migration.up(runner);
  await migration.down(runner);

  assert.deepEqual(statements, [
    'ALTER TABLE public.tasks ALTER COLUMN due_at DROP NOT NULL',
    'ALTER TABLE public.tasks ALTER COLUMN due_at SET NOT NULL',
  ]);
  const hasMissingDeadline = new Error('column due_at contains null values');
  await assert.rejects(
    migration.down({
      query: async () => {
        throw hasMissingDeadline;
      },
    }),
    (error) => error === hasMissingDeadline,
  );
});

test('Drive connection migration creates and seeds a restricted singleton for encrypted credentials', async () => {
  const statements = [];
  const migration = new AddGoogleDriveConnection1795055400042();
  await migration.up({ query: async (sql) => statements.push(sql) });

  assert.equal(statements.length, 1);
  const [sql] = statements;
  assert.match(sql, /CREATE TABLE public\.google_drive_connection/);
  assert.match(sql, /id boolean PRIMARY KEY DEFAULT true CHECK \(id\)/);
  assert.match(sql, /google_account_id IS NOT NULL\s+OR \(refresh_token_ciphertext IS NULL AND folder_id IS NULL\)/);
  assert.match(sql, /folder_ready boolean NOT NULL DEFAULT false CHECK \(NOT folder_ready OR folder_id IS NOT NULL\)/);
  assert.match(sql, /\(oauth_state_hash IS NULL\) = \(oauth_session_ciphertext IS NULL\)/);
  assert.match(sql, /\(oauth_state_hash IS NULL\) = \(oauth_state_expires_at IS NULL\)/);
  assert.match(sql, /\(oauth_state_hash IS NULL OR oauth_attempt_id IS NOT NULL\)/);
  assert.match(sql, /REVOKE ALL ON TABLE public\.google_drive_connection FROM PUBLIC/);
  assert.match(sql, /INSERT INTO public\.google_drive_connection \(id\) VALUES \(true\)/);
  await assert.rejects(migration.down(), /preserves its credentials/);
});

test('Drive photo migration adds metadata without rewriting legacy progress and scopes reservations to an assignment', async () => {
  const statements = [];
  const migration = new AddDriveTaskProgressPhotos1795055400043();
  await migration.up({ query: async (sql) => statements.push(sql) });

  assert.equal(statements.length, 1);
  const [sql] = statements;
  assert.match(sql, /ALTER TABLE public\.task_progress_updates/);
  assert.match(sql, /kind IN \('COMPLETED', 'INCOMPLETE'\)[\s\S]*octet_length\(photo_bytes\) BETWEEN 1 AND 2097152/);
  const driveCheck = sql.slice(sql.indexOf("kind IN ('PROGRESS'"), sql.indexOf('CREATE UNIQUE INDEX'));
  for (const field of ['photo_drive_file_id', 'photo_drive_web_view_link', 'photo_size_bytes', 'photo_sha256']) {
    assert.match(sql, new RegExp(`ADD COLUMN ${field} (?:text|integer),`));
    assert.match(driveCheck, new RegExp(`${field} IS NOT NULL`));
  }
  assert.doesNotMatch(sql, /DROP COLUMN|(?:UPDATE|DELETE FROM|TRUNCATE TABLE) public\.task_progress_updates/i);
  assert.match(sql, /ON public\.task_progress_updates \(photo_drive_file_id\)\s+WHERE photo_drive_file_id IS NOT NULL/);
  assert.match(sql, /CREATE TABLE public\.task_progress_photo_uploads/);
  assert.match(sql, /PRIMARY KEY \(company_id, assignment_id, operation_key\)/);
  assert.match(sql, /UNIQUE \(company_id, assignment_id, client_request_key\)/);
  assert.match(sql, /FOREIGN KEY \(company_id, assignment_id\)\s+REFERENCES public\.task_assignments \(company_id, id\)/);
  await assert.rejects(migration.down(), /preserves photo links and unfinished uploads/);
});

test('task importance migration gives existing and new tasks a false default', async () => {
  const migration = new AddTaskImportance1795055400044();
  const statements = [];
  await migration.up({ query: async (sql) => statements.push(sql) });

  assert.deepEqual(statements, [
    'ALTER TABLE public.tasks ADD COLUMN is_important boolean NOT NULL DEFAULT false',
  ]);
  await assert.rejects(migration.down(), /preserves saved Important flags/);
});
