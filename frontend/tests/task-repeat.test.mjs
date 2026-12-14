import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newRepeatRequestId, parseTaskRepeat, repeatTaskStatus, repeatTiming, taskRepeatDraft } from '../src/app/tasks/task-repeat.ts';

const draft = { ...taskRepeatDraft(), startDate: '2026-01-01' };

test('daily schedules omit irrelevant frequency fields and can have no deadline', () => {
  assert.deepEqual(parseTaskRepeat({ ...draft, weekdays: [2], monthDays: [31], missingDatePolicy: 'SKIP' }), {
    frequency: 'DAILY', startDate: '2026-01-01', endDate: null, dueAfterDays: null, dueTime: null,
  });
  assert.equal(repeatTiming(parseTaskRepeat(draft)), 'Daily, except Sundays');
});

test('blank start dates are omitted from all recurrence payloads', () => {
  for (const fields of [
    { frequency: 'DAILY' },
    { frequency: 'WEEKLY', weekdays: [1, 0] },
    { frequency: 'MONTHLY', monthDays: [2, 28] },
  ]) {
    const schedule = parseTaskRepeat({ ...taskRepeatDraft(), ...fields, endDate: '2026-01-31' });
    assert.equal(Object.hasOwn(schedule, 'startDate'), false);
    assert.equal(schedule.endDate, '2026-01-31');
  }
});

test('weekly schedules require weekdays and serialize them in calendar order', () => {
  assert.throws(() => parseTaskRepeat({ ...draft, frequency: 'WEEKLY' }), /Choose at least one/);
  const schedule = parseTaskRepeat({ ...draft, frequency: 'WEEKLY', weekdays: [6, 0, 6] });
  assert.deepEqual(schedule.weekdays, [0, 6]);
  assert.equal(repeatTiming(schedule), 'Weekly on Sunday, Saturday');
});

test('days 29–31 require a short-month rule, with both choices preserved', () => {
  for (const day of [29, 30, 31]) {
    const monthly = { ...draft, frequency: 'MONTHLY', monthDays: [5, day] };
    assert.throws(() => parseTaskRepeat(monthly), /month does not have a selected day/);
    assert.equal(parseTaskRepeat({ ...monthly, missingDatePolicy: 'SKIP' }).missingDatePolicy, 'SKIP');
    assert.equal(parseTaskRepeat({ ...monthly, missingDatePolicy: 'LAST_DAY' }).missingDatePolicy, 'LAST_DAY');
  }
  assert.equal(parseTaskRepeat({ ...draft, frequency: 'MONTHLY', monthDays: [28] }).missingDatePolicy, undefined);
});

test('monthly schedules require valid dates and serialize multiple selections uniquely in order', () => {
  const monthly = { ...draft, frequency: 'MONTHLY' };
  for (const monthDays of [[], [0], [32], [1.5], ['5']]) {
    assert.throws(() => parseTaskRepeat({ ...monthly, monthDays }), /at least one day of the month/);
  }
  const schedule = parseTaskRepeat({ ...monthly, monthDays: [15, 31, 1, 31], missingDatePolicy: 'SKIP' });
  assert.deepEqual(schedule.monthDays, [1, 15, 31]);
  assert.equal(Object.hasOwn(schedule, 'monthDay'), false);
  assert.equal(repeatTiming(schedule), 'Monthly on days 1, 15, 31, skipping unavailable days');
  assert.deepEqual(taskRepeatDraft(schedule).monthDays, [1, 15, 31]);
});

test('a legacy monthly occurrence opens with its original date and policy selected', () => {
  const saved = { frequency: 'MONTHLY', startDate: '2026-01-01', monthDay: 31, missingDatePolicy: 'LAST_DAY' };
  const restored = taskRepeatDraft(saved);
  assert.deepEqual(restored.monthDays, [31]);
  assert.equal(restored.missingDatePolicy, 'LAST_DAY');
  assert.equal(repeatTiming(saved), 'Monthly on day 31, or the last day');
});

test('relative due dates accept zero and optional India time and validate the schedule range', () => {
  const schedule = parseTaskRepeat({ ...draft, dueAfterDays: '0', dueTime: '18:00', endDate: '2026-01-01' });
  assert.equal(schedule.dueAfterDays, 0);
  assert.equal(schedule.dueTime, '18:00');
  assert.equal(taskRepeatDraft(schedule).dueAfterDays, '0');
  assert.equal(parseTaskRepeat({ ...draft, dueAfterDays: '2' }).dueTime, null);
  assert.throws(() => parseTaskRepeat({ ...draft, dueAfterDays: '-1' }), /whole number/);
  assert.throws(() => parseTaskRepeat({ ...draft, endDate: '2025-12-31' }), /on or after/);
  assert.throws(() => parseTaskRepeat({ ...draft, startDate: '2026-02-30' }), /valid start date/);
});

test('the management page distinguishes paused and ended schedules', () => {
  assert.equal(repeatTaskStatus({ isActive: true, nextExecutionDate: '2026-01-01' }), 'Running');
  assert.equal(repeatTaskStatus({ isActive: false, nextExecutionDate: '2026-01-01' }), 'Paused');
  assert.equal(repeatTaskStatus({ isActive: true, nextExecutionDate: null }), 'Ended');
  assert.equal(repeatTaskStatus({ isActive: false, nextExecutionDate: null }), 'Ended');
});

test('repeat creation IDs are unique version 4 UUIDs', () => {
  const first = newRepeatRequestId();
  assert.match(first, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
  assert.notEqual(first, newRepeatRequestId());
});
