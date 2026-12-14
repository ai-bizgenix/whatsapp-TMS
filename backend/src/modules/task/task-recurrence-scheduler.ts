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
      .catch(() => {
        this.logger.error('Could not check for due repeat tasks.');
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
