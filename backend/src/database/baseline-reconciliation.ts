import type { QueryRunner } from 'typeorm';
import { schemaFingerprint } from './baseline-schema';
import { DatabaseSafetyError } from './connection-options';
import {
  developmentLegacyMigrationName,
  standardLegacyMigrationNames,
} from './legacy-migration-names';
import { CreateTmsBaseline1795055400036 } from './migration/1795055400036-CreateTmsBaseline';

export { schemaFingerprint };

export const baselineName = CreateTmsBaseline1795055400036.name;
export const baselineTimestamp = '1795055400036';
const migrationLock = 1414353696;

export interface MigrationLedgerEntry {
  id: number;
  timestamp: string;
  name: string;
}

type LedgerRunner = Pick<QueryRunner, 'query'>;

export async function lockMigrations(runner: LedgerRunner) {
  const [lock] = await runner.query(
    'SELECT pg_catalog.pg_try_advisory_xact_lock($1, 1) AS acquired',
    [migrationLock],
  );
  if (lock?.acquired !== true) {
    throw new DatabaseSafetyError('Another migration command is running.');
  }
}

export async function readMigrationLedger(
  runner: LedgerRunner,
): Promise<MigrationLedgerEntry[]> {
  const [ledger] = await runner.query(
    "SELECT pg_catalog.to_regclass('public.migrations') IS NOT NULL AS present",
  );
  if (!ledger?.present) return [];
  return runner.query(
    'SELECT id, timestamp::text, name FROM public.migrations ORDER BY id',
  );
}

export function hasAppliedBaseline(ledger: MigrationLedgerEntry[]) {
  return (
    ledger.length === 1 &&
    ledger[0].name === baselineName &&
    ledger[0].timestamp === baselineTimestamp
  );
}

/** The caller supplies a separately saved ledger export and a fresh baseline reference. */
export async function reconcileMigrationLedger(
  runner: Pick<QueryRunner, 'query' | 'isTransactionActive'>,
  approved: {
    schemaFingerprint: string;
    ledger: readonly MigrationLedgerEntry[];
  },
) {
  if (!runner.isTransactionActive) {
    throw new DatabaseSafetyError('Reconciliation requires a transaction.');
  }
  if (
    !/^[a-f0-9]{64}$/.test(approved.schemaFingerprint) ||
    !approved.ledger.length
  ) {
    throw new DatabaseSafetyError(
      'Provide the approved schema fingerprint and ledger backup.',
    );
  }

  await lockMigrations(runner);
  await runner.query("SET LOCAL lock_timeout = '5s'");
  await runner.query("SET LOCAL statement_timeout = '30s'");
  await runner.query('SET LOCAL search_path = pg_catalog, public');
  await runner.query('LOCK TABLE public.migrations IN ACCESS EXCLUSIVE MODE');
  const ledger = await readMigrationLedger(runner);
  if (
    ledger.length !== approved.ledger.length ||
    ledger.some((row, index) => {
      const saved = approved.ledger[index];
      return (
        row.id !== saved.id ||
        row.timestamp !== saved.timestamp ||
        row.name !== saved.name
      );
    })
  ) {
    throw new DatabaseSafetyError(
      'The migration ledger differs from the approved backup.',
    );
  }

  const names = new Set(ledger.map(({ name }) => name));
  const standard = new Set<string>(standardLegacyMigrationNames);
  if (
    names.size !== ledger.length ||
    !standardLegacyMigrationNames.every((name) => names.has(name)) ||
    ledger.some(
      ({ name, timestamp }) =>
        timestamp !== name.slice(-13) ||
        (!standard.has(name) && name !== developmentLegacyMigrationName),
    )
  ) {
    throw new DatabaseSafetyError(
      'The migration ledger is not the supported legacy chain through 0035.',
    );
  }
  if ((await schemaFingerprint(runner)) !== approved.schemaFingerprint) {
    throw new DatabaseSafetyError(
      'The existing schema differs from the approved baseline.',
    );
  }

  await runner.query(
    'DELETE FROM public.migrations WHERE id = ANY($1::integer[])',
    [ledger.map(({ id }) => id)],
  );
  await runner.query(
    'INSERT INTO public.migrations (timestamp, name) VALUES ($1, $2)',
    [baselineTimestamp, baselineName],
  );
  if (!hasAppliedBaseline(await readMigrationLedger(runner))) {
    throw new DatabaseSafetyError(
      'The reconciled migration ledger is invalid.',
    );
  }
}
