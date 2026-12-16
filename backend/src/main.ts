import 'dotenv/config';
import { DatabaseSafetyError } from './database/connection-options';
import { JwtConfigurationError } from './modules/auth/session-config';
import { connectionErrorMessage } from './database/connection-errors';
import { isIsolatedTest } from './testing/isolation';

async function bootstrap() {
  const configuredPort = process.env.PORT ?? '5010';
  const port = Number(configuredPort);
  if (!/^\d+$/.test(configuredPort) || port < 1 || port > 65535) {
    console.error('PORT must be an integer between 1 and 65535.');
    process.exitCode = 1;
    return;
  }

  const { createApp } = await import('./create-app');
  const app = await createApp();
  await app.listen(port, '0.0.0.0');
  if (!isIsolatedTest()) {
    const { TaskRecurrenceScheduler } =
      await import('./modules/task/task-recurrence-scheduler');
    const { TaskRescheduleScheduler } =
      await import('./modules/task/task-reschedule-scheduler');
    app.enableShutdownHooks();
    try {
      await app.get(TaskRecurrenceScheduler).start();
      await app.get(TaskRescheduleScheduler).start();
    } catch (error) {
      await app.close();
      throw error;
    }
  }
}

void bootstrap().catch((error) => {
  console.error(
    error instanceof DatabaseSafetyError ||
      error instanceof JwtConfigurationError
      ? error.message
      : connectionErrorMessage(error),
  );
  process.exitCode = 1;
});
