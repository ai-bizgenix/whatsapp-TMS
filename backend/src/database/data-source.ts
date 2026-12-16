import 'dotenv/config';
import { DataSource } from 'typeorm';
import type { PostgresDriver } from 'typeorm/driver/postgres/PostgresDriver';
import { assertDatabaseDestination } from '../testing/isolation';
import { installSqlMeasurements } from '../testing/metrics';
import { databaseOptions } from './connection-options';
import { retryDnsInitialization } from './connection-errors';
import { verifyNeonRuntime } from './connection-verification';

class DestinationGuardedDataSource extends DataSource {
  private initializing?: Promise<this>;

  initialize(): Promise<this> {
    assertDatabaseDestination(this.options);
    if (this.initializing) return this.initializing;
    if (this.isInitialized) return Promise.resolve(this);
    const pending = retryDnsInitialization(async () => {
      try {
        return await super.initialize();
      } catch (error) {
        // TypeORM opens the pool before its startup metadata queries complete.
        // At that point destroy() cannot run because isInitialized is still false.
        const driver = this.driver as PostgresDriver;
        if (!this.isInitialized && driver.master) {
          try {
            await driver.disconnect();
          } catch (cleanupError) {
            throw new AggregateError(
              [error, cleanupError],
              'Database startup and connection cleanup failed.',
            );
          }
        }
        throw error;
      }
    })
      .then(async (source) => {
        const runner = source.createQueryRunner();
        try {
          if (source.options.type !== 'postgres')
            throw new Error('PostgreSQL is required.');
          const { url } = source.options;
          const target = url ? new URL(url) : null;
          if (target) await verifyNeonRuntime(runner, target);
        } catch (error) {
          await runner.release();
          await source.destroy();
          throw error;
        }
        await runner.release();
        return source;
      })
      .finally(() => {
        if (this.initializing === pending) this.initializing = undefined;
      });
    this.initializing = pending;
    return pending;
  }
}

export const AppDataSource = new DestinationGuardedDataSource(
  databaseOptions(process.env),
);
installSqlMeasurements(AppDataSource);

export async function ensureDataSourceInitialized() {
  await AppDataSource.initialize();

  return AppDataSource;
}

export async function closeDataSource() {
  if (AppDataSource.isInitialized) {
    await AppDataSource.destroy();
  }
}
