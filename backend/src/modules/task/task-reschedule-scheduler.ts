import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { ScheduledTask } from 'node-cron';
import { TaskRescheduleService } from './task-reschedule.service';

@Injectable()
export class TaskRescheduleScheduler implements OnModuleDestroy {
  private readonly logger = new Logger(TaskRescheduleScheduler.name);
  private task?: ScheduledTask;
  private running?: Promise<void>;

  constructor(private readonly requests: TaskRescheduleService) {}

  async start() {
    const { createTask } = await import('node-cron');
    if (this.task) return;
    this.task = createTask('* * * * *', () => this.run(), {
      name: 'reschedule-reactivation',
      timezone: 'Asia/Kolkata',
      noOverlap: true,
    });
    await this.task.start();
    void this.run();
  }

  private run() {
    if (!this.running) {
      this.running = this.requests
        .runDue()
        .then(() => undefined)
        .catch(() => this.logger.error('Could not release due reschedules.'))
        .finally(() => {
          this.running = undefined;
        });
    }
    return this.running;
  }

  async onModuleDestroy() {
    await this.task?.destroy();
    await this.running;
  }
}
