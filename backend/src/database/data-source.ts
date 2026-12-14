import 'dotenv/config';
import { DataSource } from 'typeorm';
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
    const pending = retryDnsInitialization(() => super.initialize())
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
