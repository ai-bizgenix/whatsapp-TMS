import { BadRequestException } from '@nestjs/common';
import { requireTaskBody } from './task-validation';

type MissingDatePolicy = 'LAST_DAY' | 'SKIP';

type RepeatSchedule =
  | {
      frequency: 'DAILY';
      weekdays: [];
      monthDays: [];
      missingDatePolicy: null;
    }
  | {
      frequency: 'WEEKLY';
      weekdays: number[];
      monthDays: [];
      missingDatePolicy: null;
    }
  | {
      frequency: 'MONTHLY';
      weekdays: [];
      monthDays: number[];
      missingDatePolicy: MissingDatePolicy | null;
    };

export type TaskRepeat = RepeatSchedule & {
  startDate: string;
  endDate: string | null;
  dueAfterDays: number | null;
  dueTime: string | null;
};

const dayMilliseconds = 86_400_000;
const kolkataFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function utcDate(date: string) {
  return new Date(`${date}T00:00:00Z`);
}

function calendarDate(date: Date) {
  const year = date.getUTCFullYear();
  return year >= 1 && year <= 9999 ? date.toISOString().slice(0, 10) : null;
}

function readDate(value: unknown, message: string) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    calendarDate(utcDate(value)) !== value
  )
    throw new BadRequestException(message);
  return value;
}

function plusDays(date: string, days: number) {
  return calendarDate(
    new Date(utcDate(date).valueOf() + days * dayMilliseconds),
  );
}

function readSchedule(input: Record<string, unknown>): RepeatSchedule {
  const { frequency, weekdays, monthDay, monthDays, missingDatePolicy } = input;
  if (
    frequency !== 'DAILY' &&
    frequency !== 'WEEKLY' &&
    frequency !== 'MONTHLY'
  )
    throw new BadRequestException('Choose a repeat frequency.');

  if (
    frequency !== 'MONTHLY' &&
    (monthDay != null ||
      (monthDays != null && (!Array.isArray(monthDays) || monthDays.length)) ||
      missingDatePolicy != null)
  )
    throw new BadRequestException(
      'Month days are only used for monthly repeats.',
    );
  if (
    frequency !== 'WEEKLY' &&
    weekdays != null &&
    (!Array.isArray(weekdays) || weekdays.length)
  )
    throw new BadRequestException('Weekdays are only used for weekly repeats.');

  if (frequency === 'WEEKLY') {
    if (
      !Array.isArray(weekdays) ||
      !weekdays.length ||
      weekdays.length > 7 ||
      [...weekdays].some((day) => !Number.isInteger(day) || day < 0 || day > 6)
    )
      throw new BadRequestException('Choose at least one valid weekday.');
    return {
      frequency,
      weekdays: [...new Set<number>(weekdays)].sort((a, b) => a - b),
      monthDays: [],
      missingDatePolicy: null,
    };
  }

  if (frequency === 'MONTHLY') {
    const days = monthDays ?? [monthDay];
    if (
      !Array.isArray(days) ||
      !days.length ||
      days.length > 31 ||
      [...days].some((day) => !Number.isInteger(day) || day < 1 || day > 31)
    )
      throw new BadRequestException(
        'Choose at least one month day between 1 and 31.',
      );
    const selected = [...new Set<number>(days)].sort((a, b) => a - b);
    if (monthDay != null && (selected.length !== 1 || selected[0] !== monthDay))
      throw new BadRequestException('The selected month days conflict.');
    const policy =
      missingDatePolicy === 'LAST_DAY' || missingDatePolicy === 'SKIP'
        ? missingDatePolicy
        : null;
    if (
      policy === null &&
      (selected.some((day) => day >= 29) || missingDatePolicy != null)
    )
      throw new BadRequestException(
        'Choose what to do for months without that day.',
      );
    return {
      frequency,
      weekdays: [],
      monthDays: selected,
      missingDatePolicy: policy,
    };
  }

  return { frequency, weekdays: [], monthDays: [], missingDatePolicy: null };
}

export function parseTaskRepeat(
  value: unknown,
  today = kolkataDate(),
): TaskRepeat {
  requireTaskBody(value);
  const input = value as Record<string, unknown>;
  const schedule = readSchedule(input);
  // An implicit start uses the next scheduled midnight. An explicit date is inclusive.
  const startDate = readDate(
    input.startDate ?? nextCalendarDate(today),
    'Enter a valid repeat start date.',
  );
  const endDate =
    input.endDate == null
      ? null
      : readDate(input.endDate, 'Enter a valid repeat end date.');
  if (endDate !== null && endDate < startDate)
    throw new BadRequestException(
      'The repeat end date must be on or after the start date.',
    );

  const dueAfterDays =
    typeof input.dueAfterDays === 'number' ? input.dueAfterDays : null;
  if (
    input.dueAfterDays != null &&
    (dueAfterDays === null ||
      !Number.isSafeInteger(dueAfterDays) ||
      dueAfterDays < 0 ||
      !plusDays(endDate ?? startDate, dueAfterDays))
  )
    throw new BadRequestException(
      'Enter a valid number of days until the task is due.',
    );

  const dueTime = typeof input.dueTime === 'string' ? input.dueTime : null;
  if (
    input.dueTime != null &&
    (dueTime === null ||
      !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(dueTime) ||
      dueAfterDays === null)
  )
    throw new BadRequestException(
      'Choose a due day and enter a valid due time.',
    );

  return { ...schedule, startDate, endDate, dueAfterDays, dueTime };
}

export function kolkataDate(now = new Date()) {
  const parts = new Map(
    kolkataFormatter.formatToParts(now).map(({ type, value }) => [type, value]),
  );
  return `${parts.get('year')?.padStart(4, '0')}-${parts.get('month')}-${parts.get('day')}`;
}

export function nextCalendarDate(date: string) {
  return plusDays(date, 1);
}

function nextMonthlyDate(
  first: string,
  days: readonly number[],
  missingDatePolicy: MissingDatePolicy | null,
) {
  const month = utcDate(first);
  let firstDay = month.getUTCDate();
  month.setUTCDate(1);
  while (calendarDate(month)) {
    const last = new Date(month);
    last.setUTCMonth(month.getUTCMonth() + 1, 0);
    const lastDay = last.getUTCDate();
    const candidate = Math.min(
      ...days
        .filter((day) => day <= lastDay || missingDatePolicy === 'LAST_DAY')
        .map((day) => Math.min(day, lastDay))
        .filter((day) => day >= firstDay),
    );
    if (Number.isFinite(candidate)) {
      month.setUTCDate(candidate);
      return calendarDate(month);
    }
    firstDay = 1;
    month.setUTCMonth(month.getUTCMonth() + 1);
  }
  return null;
}

export function nextRepeatDate(
  repeat: TaskRepeat,
  fromInclusive: string | null,
) {
  if (fromInclusive === null) return null;
  const first =
    fromInclusive < repeat.startDate ? repeat.startDate : fromInclusive;
  if (repeat.endDate !== null && first > repeat.endDate) return null;

  let candidate: string | null = first;
  if (repeat.frequency === 'WEEKLY') {
    const weekday = utcDate(first).getUTCDay();
    const days = Math.min(
      ...repeat.weekdays.map((day) => (day - weekday + 7) % 7),
    );
    candidate = plusDays(first, days);
  } else if (repeat.frequency === 'MONTHLY') {
    candidate = nextMonthlyDate(
      first,
      repeat.monthDays,
      repeat.missingDatePolicy,
    );
  } else if (utcDate(first).getUTCDay() === 0) {
    candidate = nextCalendarDate(first);
  }

  if (
    candidate === null ||
    (repeat.endDate !== null && candidate > repeat.endDate) ||
    (repeat.dueAfterDays !== null && !plusDays(candidate, repeat.dueAfterDays))
  )
    return null;
  return candidate;
}

export function repeatDueDate(repeat: TaskRepeat, occurrenceDate: string) {
  if (repeat.dueAfterDays === null) return null;
  const day = plusDays(occurrenceDate, repeat.dueAfterDays);
  if (!day)
    throw new BadRequestException('The repeat due date is out of range.');
  const time = repeat.dueTime === null ? '23:59:59' : `${repeat.dueTime}:00`;
  return new Date(`${day}T${time}+05:30`).toISOString();
}
