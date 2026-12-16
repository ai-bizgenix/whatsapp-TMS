import { createTask } from 'node-cron';
import { TaskRescheduleScheduler } from './task-reschedule-scheduler';
import type { TaskRescheduleService } from './task-reschedule.service';

jest.mock('./task-reschedule.service', () => ({
  TaskRescheduleService: jest.fn(),
}));
jest.mock('node-cron', () => ({ createTask: jest.fn() }));

it('checks overdue approvals on startup, coalesces concurrent ticks and drains on shutdown', async () => {
  let complete: (count: number) => void;
  const runDue = jest
    .fn()
    .mockImplementationOnce(
      () => new Promise<number>((resolve) => (complete = resolve)),
    )
    .mockResolvedValue(0);
  let tick: () => Promise<void>;
  const task = { start: jest.fn(), destroy: jest.fn() };
  jest.mocked(createTask).mockImplementation((_schedule, callback) => {
    tick = callback as () => Promise<void>;
    return task as unknown as ReturnType<typeof createTask>;
  });
  const scheduler = new TaskRescheduleScheduler({
    runDue,
  } as unknown as TaskRescheduleService);
  await scheduler.start();
  await scheduler.start();
  expect(createTask).toHaveBeenCalledTimes(1);
  expect(createTask).toHaveBeenCalledWith('* * * * *', expect.any(Function), {
    name: 'reschedule-reactivation',
    timezone: 'Asia/Kolkata',
    noOverlap: true,
  });
  const pending = tick();
  expect(runDue).toHaveBeenCalledTimes(1);
  complete(2);
  await pending;
  await tick();
  expect(runDue).toHaveBeenCalledTimes(2);
  await scheduler.onModuleDestroy();
  expect(task.destroy).toHaveBeenCalledTimes(1);
});
