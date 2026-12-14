import {
  kolkataDate,
  nextCalendarDate,
  nextRepeatDate,
  parseTaskRepeat,
  repeatDueDate,
} from './task-recurrence-dates';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const daily = { frequency: 'DAILY', startDate: '2026-12-14' };

describe('repeat task dates', () => {
  it('uses the Kolkata calendar date on either side of midnight', () => {
    expect(kolkataDate(new Date('2026-12-31T18:29:59.999Z'))).toBe(
      '2026-12-31',
    );
    expect(kolkataDate(new Date('2026-12-31T18:30:00.000Z'))).toBe(
      '2027-01-01',
    );
  });

  it('uses inclusive start and end dates for daily repeats', () => {
    const schedule = parseTaskRepeat({ ...daily, endDate: '2026-12-15' });
    expect(nextRepeatDate(schedule, '2026-12-10')).toBe('2026-12-14');
    expect(nextRepeatDate(schedule, '2026-12-15')).toBe('2026-12-15');
    expect(nextRepeatDate(schedule, '2026-12-16')).toBeNull();
  });

  it('defaults a daily start to tomorrow in Kolkata and skips every Sunday', () => {
    const beforeMidnight = kolkataDate(new Date('2026-12-18T18:29:59.999Z'));
    const afterMidnight = kolkataDate(new Date('2026-12-18T18:30:00.000Z'));
    const saturday = parseTaskRepeat({ frequency: 'DAILY' }, beforeMidnight);
    const sunday = parseTaskRepeat({ frequency: 'DAILY' }, afterMidnight);

    expect(nextRepeatDate(saturday, beforeMidnight)).toBe('2026-12-19');
    expect(nextRepeatDate(sunday, afterMidnight)).toBe('2026-12-21');
    expect(nextRepeatDate(sunday, '2026-12-27')).toBe('2026-12-28');
  });

  it('skips an explicit daily Sunday start, including when Sunday is the end', () => {
    const input = { frequency: 'DAILY', startDate: '2026-12-20' };
    const schedule = parseTaskRepeat(input);
    expect(schedule.startDate).toBe('2026-12-20');
    expect(nextRepeatDate(schedule, '2026-12-19')).toBe('2026-12-21');
    expect(
      nextRepeatDate(
        parseTaskRepeat({ ...input, endDate: input.startDate }),
        input.startDate,
      ),
    ).toBeNull();
  });

  it('picks the closest weekly occurrence across a year boundary', () => {
    const schedule = parseTaskRepeat({
      ...daily,
      frequency: 'WEEKLY',
      weekdays: [5, 0, 5],
    });
    expect(schedule.weekdays).toEqual([0, 5]);
    expect(nextRepeatDate(schedule, '2026-12-31')).toBe('2027-01-01');
    expect(nextRepeatDate(schedule, '2027-01-01')).toBe('2027-01-01');
    expect(nextRepeatDate(schedule, '2027-01-02')).toBe('2027-01-03');
  });

  it('starts optional weekly repeats at the next selected weekday and includes Sunday', () => {
    const input = { frequency: 'WEEKLY', weekdays: [0, 3] };
    const sunday = '2026-12-20';
    expect(nextRepeatDate(parseTaskRepeat(input, sunday), sunday)).toBe(
      '2026-12-23',
    );
    expect(
      nextRepeatDate(parseTaskRepeat({ ...input, startDate: sunday }), sunday),
    ).toBe(sunday);
    expect(
      nextRepeatDate(parseTaskRepeat(input, '2026-12-18'), '2026-12-18'),
    ).toBe(sunday);
    expect(
      nextRepeatDate(
        parseTaskRepeat({ ...input, startDate: '2026-12-21' }),
        sunday,
      ),
    ).toBe('2026-12-23');
  });

  it.each([
    ['LAST_DAY', '2028-02-01', '2028-02-29'],
    ['LAST_DAY', '2027-02-01', '2027-02-28'],
    ['SKIP', '2028-02-01', '2028-03-31'],
    ['SKIP', '2027-04-01', '2027-05-31'],
    ['SKIP', '2026-12-01', '2026-12-31'],
  ])('handles month-end policy %s starting %s', (policy, from, expected) => {
    const schedule = parseTaskRepeat({
      frequency: 'MONTHLY',
      monthDay: 31,
      missingDatePolicy: policy,
      startDate: '2026-12-01',
    });
    expect(nextRepeatDate(schedule, from)).toBe(expected);
  });

  it('uses day 29 in leap-year February and skips it in other years', () => {
    const schedule = parseTaskRepeat({
      frequency: 'MONTHLY',
      monthDay: 29,
      missingDatePolicy: 'SKIP',
      startDate: '2027-01-01',
    });
    expect(nextRepeatDate(schedule, '2027-02-01')).toBe('2027-03-29');
    expect(nextRepeatDate(schedule, '2028-02-01')).toBe('2028-02-29');
  });

  it('sorts and deduplicates month days and uses the closest date without an explicit start', () => {
    const schedule = parseTaskRepeat(
      { frequency: 'MONTHLY', monthDays: [19, 2, 9, 2] },
      '2026-12-09',
    );
    expect(schedule.monthDays).toEqual([2, 9, 19]);
    expect(nextRepeatDate(schedule, schedule.startDate)).toBe('2026-12-19');
    expect(nextRepeatDate(schedule, '2026-12-31')).toBe('2027-01-02');
  });

  it('generates one monthly date when multiple selections map to the last day', () => {
    const schedule = parseTaskRepeat({
      frequency: 'MONTHLY',
      monthDays: [15, 28, 29, 30, 31],
      missingDatePolicy: 'LAST_DAY',
      startDate: '2027-02-16',
    });
    expect(nextRepeatDate(schedule, '2027-02-01')).toBe('2027-02-28');
    expect(nextRepeatDate(schedule, nextCalendarDate('2027-02-28'))).toBe(
      '2027-03-15',
    );
    expect(nextRepeatDate(schedule, '2028-02-29')).toBe('2028-02-29');
    expect(nextRepeatDate(schedule, nextCalendarDate('2028-02-29'))).toBe(
      '2028-03-15',
    );
  });

  it('skips missing monthly dates while keeping other selected dates in that month', () => {
    const schedule = parseTaskRepeat({
      frequency: 'MONTHLY',
      monthDays: [15, 29, 30, 31],
      missingDatePolicy: 'SKIP',
      startDate: '2027-01-01',
    });
    expect(nextRepeatDate(schedule, '2027-02-01')).toBe('2027-02-15');
    expect(nextRepeatDate(schedule, '2027-02-16')).toBe('2027-03-15');
    expect(nextRepeatDate(schedule, '2028-02-16')).toBe('2028-02-29');
    expect(nextRepeatDate(schedule, '2028-04-16')).toBe('2028-04-29');
    expect(nextRepeatDate(schedule, '2028-04-30')).toBe('2028-04-30');
  });

  it('accepts a legacy month day and a matching singleton when both are sent', () => {
    const input = { frequency: 'MONTHLY', monthDay: 15, startDate: null };
    expect(parseTaskRepeat(input, '2027-04-10').monthDays).toEqual([15]);
    expect(
      parseTaskRepeat({ ...input, monthDays: [15] }, '2027-04-10').monthDays,
    ).toEqual([15]);
  });

  it('returns no occurrence when the next monthly match falls past the end', () => {
    const schedule = parseTaskRepeat({
      frequency: 'MONTHLY',
      monthDay: 31,
      missingDatePolicy: 'SKIP',
      startDate: '2027-04-01',
      endDate: '2027-05-30',
    });
    expect(nextRepeatDate(schedule, '2027-04-01')).toBeNull();
  });

  it('preserves no deadline and calculates day offsets in Kolkata', () => {
    expect(repeatDueDate(parseTaskRepeat(daily), '2026-12-31')).toBeNull();
    expect(
      repeatDueDate(
        parseTaskRepeat({ ...daily, dueAfterDays: 0 }),
        '2026-12-31',
      ),
    ).toBe('2026-12-31T18:29:59.000Z');
    expect(
      repeatDueDate(
        parseTaskRepeat({ ...daily, dueAfterDays: 1, dueTime: '00:15' }),
        '2026-12-31',
      ),
    ).toBe('2026-12-31T18:45:00.000Z');
    expect(
      repeatDueDate(
        parseTaskRepeat({ ...daily, dueAfterDays: 2, dueTime: '09:00' }),
        '2028-02-28',
      ),
    ).toBe('2028-03-01T03:30:00.000Z');
  });

  it('stops at the supported calendar boundary', () => {
    const schedule = parseTaskRepeat({
      ...daily,
      startDate: '9999-12-30',
      dueAfterDays: 1,
    });
    expect(nextRepeatDate(schedule, '9999-12-30')).toBe('9999-12-30');
    expect(nextRepeatDate(schedule, '9999-12-31')).toBeNull();
    expect(nextCalendarDate('9999-12-31')).toBeNull();
    expect(nextCalendarDate('2028-02-28')).toBe('2028-02-29');
    expect(nextCalendarDate('2027-02-28')).toBe('2027-03-01');
  });

  it.each([
    [{ frequency: 'YEARLY' }, /frequency/],
    [{ startDate: '2026-02-29' }, /start date/],
    [{ endDate: '2026-12-13' }, /end date/],
    [{ frequency: 'WEEKLY' }, /weekday/],
    [{ frequency: 'WEEKLY', weekdays: [7] }, /weekday/],
    [{ frequency: 'WEEKLY', weekdays: ['1'] }, /weekday/],
    [{ weekdays: [1] }, /weekly/],
    [{ frequency: 'MONTHLY', monthDay: 29 }, /months without that day/],
    [
      { frequency: 'MONTHLY', monthDay: 31, missingDatePolicy: 'CLAMP' },
      /months without that day/,
    ],
    [{ frequency: 'MONTHLY', monthDay: 32 }, /month day/],
    [{ frequency: 'MONTHLY', monthDays: [] }, /month day/],
    [{ frequency: 'MONTHLY', monthDays: [2, '3'] }, /month day/],
    [{ frequency: 'MONTHLY', monthDays: [2, 32] }, /month day/],
    [{ frequency: 'MONTHLY', monthDays: [1, 30] }, /months without that day/],
    [
      { frequency: 'MONTHLY', monthDays: [1, 2], monthDay: 1 },
      /month days conflict/,
    ],
    [{ monthDays: [1] }, /monthly/],
    [{ dueAfterDays: -1 }, /number of days/],
    [{ dueAfterDays: 1.5 }, /number of days/],
    [{ dueTime: '09:00' }, /due day/],
    [{ dueAfterDays: 1, dueTime: '24:00' }, /due time/],
  ])('rejects an invalid repeat %j', (overrides, error) => {
    expect(() => parseTaskRepeat({ ...daily, ...overrides })).toThrow(error);
  });
});
