export type RepeatFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';
export type MissingDatePolicy = 'LAST_DAY' | 'SKIP';

export type TaskRepeat = {
  frequency: RepeatFrequency;
  weekdays?: number[] | null;
  monthDays?: number[] | null;
  monthDay?: number | null;
  missingDatePolicy?: MissingDatePolicy | null;
  startDate: string;
  endDate?: string | null;
  dueAfterDays?: number | null;
  dueTime?: string | null;
};

type TaskRepeatInput = Omit<TaskRepeat, 'startDate'> & { startDate?: string };

export type RepeatTaskSchedule = {
  id: string;
  companyId: string;
  title: string;
  description: string;
  shopId: string | null;
  departmentId: string | null;
  assignedEmployeeIds: string[];
  temporaryEmployeeIds: string[];
  assignees: { id: string; name: string; temporary: boolean }[];
  targetQuantity: number | null;
  quantityUnit: string | null;
  isImportant: boolean;
  repeat: TaskRepeat;
  isActive: boolean;
  nextExecutionDate: string | null;
};

export type TaskRepeatDraft = {
  frequency: RepeatFrequency;
  weekdays: number[];
  monthDays: number[];
  missingDatePolicy: MissingDatePolicy | '';
  startDate: string;
  endDate: string;
  dueAfterDays: string;
  dueTime: string;
};

export const repeatWeekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function selectedMonthDays(repeat?: TaskRepeatInput) {
  return repeat?.monthDays ?? (repeat?.monthDay == null ? [] : [repeat.monthDay]);
}

export function taskRepeatDraft(repeat?: TaskRepeatInput): TaskRepeatDraft {
  return {
    frequency: repeat?.frequency ?? 'DAILY',
    weekdays: repeat?.weekdays ?? [],
    monthDays: selectedMonthDays(repeat),
    missingDatePolicy: repeat?.missingDatePolicy ?? '',
    startDate: repeat?.startDate ?? '',
    endDate: repeat?.endDate ?? '',
    dueAfterDays: repeat?.dueAfterDays?.toString() ?? '',
    dueTime: repeat?.dueTime ?? '',
  };
}

function calendarDate(value: string) {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const instant = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(instant.valueOf()) && instant.toISOString().slice(0, 10) === value;
}

export function parseTaskRepeat(draft: TaskRepeatDraft): TaskRepeatInput {
  if (draft.startDate && !calendarDate(draft.startDate)) throw new Error('Enter a valid start date.');
  if (draft.endDate && (!calendarDate(draft.endDate) || (draft.startDate && draft.endDate < draft.startDate))) {
    throw new Error('Enter an end date on or after the start date.');
  }

  const repeat: TaskRepeatInput = {
    frequency: draft.frequency,
    ...(draft.startDate ? { startDate: draft.startDate } : {}),
    endDate: draft.endDate || null,
    dueAfterDays: null,
    dueTime: null,
  };

  if (draft.frequency === 'WEEKLY') {
    if (!draft.weekdays.length || draft.weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
      throw new Error('Choose at least one day of the week.');
    }
    repeat.weekdays = [...new Set(draft.weekdays)].sort((first, second) => first - second);
  }

  if (draft.frequency === 'MONTHLY') {
    if (!draft.monthDays.length || draft.monthDays.some((day) => !Number.isInteger(day) || day < 1 || day > 31)) {
      throw new Error('Choose at least one day of the month from 1 to 31.');
    }
    repeat.monthDays = [...new Set(draft.monthDays)].sort((first, second) => first - second);
    if (repeat.monthDays.some((day) => day >= 29)) {
      if (!draft.missingDatePolicy) throw new Error('Choose what happens when a month does not have a selected day.');
      repeat.missingDatePolicy = draft.missingDatePolicy;
    }
  }

  if (draft.dueAfterDays !== '') {
    const days = Number(draft.dueAfterDays);
    if (!/^\d+$/.test(draft.dueAfterDays) || !Number.isSafeInteger(days)) {
      throw new Error('Enter a whole number of days for the due date.');
    }
    if (draft.dueTime && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(draft.dueTime)) {
      throw new Error('Enter a valid due time.');
    }
    repeat.dueAfterDays = days;
    repeat.dueTime = draft.dueTime || null;
  }

  return repeat;
}

export function repeatTiming(repeat: TaskRepeatInput) {
  if (repeat.frequency === 'WEEKLY') return `Weekly on ${(repeat.weekdays ?? []).map((day) => repeatWeekdays[day]).join(', ')}`;
  if (repeat.frequency === 'MONTHLY') {
    const days = selectedMonthDays(repeat);
    const missing = repeat.missingDatePolicy === 'LAST_DAY' ? ', or the last day' :
      repeat.missingDatePolicy === 'SKIP' ? (days.length === 1 ? ', skipping shorter months' : ', skipping unavailable days') : '';
    return `Monthly on ${days.length === 1 ? 'day' : 'days'} ${days.join(', ')}${missing}`;
  }
  return 'Daily, except Sundays';
}

export function repeatTaskStatus({ isActive, nextExecutionDate }: Pick<RepeatTaskSchedule, 'isActive' | 'nextExecutionDate'>) {
  if (!nextExecutionDate) return 'Ended';
  return isActive ? 'Running' : 'Paused';
}

export function newRepeatRequestId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // getRandomValues is also available when the workspace is opened over LAN HTTP.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
