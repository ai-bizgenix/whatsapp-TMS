import { createTask } from 'node-cron';
import { TaskRecurrenceScheduler } from './task-recurrence-scheduler';
import type { TaskRecurrenceService } from './task-recurrence.service';

jest.mock('./task-recurrence.service', () => ({
  TaskRecurrenceService: jest.fn(),
}));
jest.mock('node-cron', () => ({ createTask: jest.fn() }));

it('runs once at startup, prevents local overlap, and drains on shutdown', async () => {
  let tick: () => Promise<void>;
  let finishRun: () => void;
  const runDue = jest
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishRun = resolve;
        }),
    )
    .mockResolvedValue(undefined);
  const task = { start: jest.fn(), destroy: jest.fn() };
  jest.mocked(createTask).mockImplementation((_expression, callback) => {
    tick = callback as () => Promise<void>;
    return task as unknown as ReturnType<typeof createTask>;
  });
  const scheduler = new TaskRecurrenceScheduler({
    runDue,
  } as unknown as TaskRecurrenceService);
  expect(createTask).not.toHaveBeenCalled();

  await scheduler.start();
  await scheduler.start();
  expect(createTask).toHaveBeenCalledTimes(1);
  expect(createTask).toHaveBeenCalledWith('* * * * *', expect.any(Function), {
    name: 'repeat-tasks',
    timezone: 'Asia/Kolkata',
    noOverlap: true,
  });
  expect(task.start).toHaveBeenCalledTimes(1);

  const overlappingTick = tick();
  expect(runDue).toHaveBeenCalledTimes(1);
  finishRun();
  await overlappingTick;
  await tick();
  expect(runDue).toHaveBeenCalledTimes(2);

  await scheduler.onModuleDestroy();
  expect(task.destroy).toHaveBeenCalledTimes(1);
});
