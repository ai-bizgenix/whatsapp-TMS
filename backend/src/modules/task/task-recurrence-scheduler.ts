import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { ScheduledTask } from 'node-cron';
import { TaskRecurrenceService } from './task-recurrence.service';

@Injectable()
export class TaskRecurrenceScheduler implements OnModuleDestroy {
  private readonly logger = new Logger(TaskRecurrenceScheduler.name);
  private task?: ScheduledTask;
  private running?: Promise<void>;

  constructor(private readonly recurrences: TaskRecurrenceService) {}

  async start(): Promise<void> {
    const { createTask } = await import('node-cron');
    if (this.task) return;
    this.task = createTask('* * * * *', () => this.run(), {
      name: 'repeat-tasks',
      timezone: 'Asia/Kolkata',
      noOverlap: true,
    });
    await this.task.start();
    void this.run();
  }

  private run(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.recurrences
      .runDue()
      .then(() => undefined)
      .catch((error: unknown) => {
        const code = (error as { code?: unknown })?.code;
        const details: string[] = [];
        if (
          error instanceof Error &&
          [
            'Connection terminated unexpectedly',
            'timeout exceeded when trying to connect',
            'Connection terminated due to connection timeout',
          ].includes(error.message)
        ) {
          details.push(error.message);
        }
        if (
          typeof code === 'string' &&
          /^(?:[0-9A-Z]{5}|E[A-Z]{4,18})$/.test(code)
        )
          details.push(code);
        this.logger.error(
          ['Could not check for due repeat tasks.', ...details].join(' '),
        );
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  async onModuleDestroy(): Promise<void> {
    await this.task?.destroy();
    await this.running;
  }
}
