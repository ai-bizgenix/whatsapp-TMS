type ParsedDeadline =
  | {
      kind: 'PARSED';
      title: string;
      dueAt: string | null;
      dueDisplay: string | null;
    }
  | { kind: 'INVALID_DEADLINE'; reason: string };

const indiaTimeZone = 'Asia/Kolkata';
const indiaOffsetMs = 330 * 60_000;
const endOfDay = '23:59:59';
const months = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const deadlineDisplay = new Intl.DateTimeFormat('en-GB', {
  timeZone: indiaTimeZone,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hourCycle: 'h12',
});

export function formatShortcutDeadline(deadline: Date): string {
  return deadlineDisplay
    .format(deadline)
    .replace(
      /\s+(am|pm)$/iu,
      (_, period: string) => ` ${period.toUpperCase()}`,
    );
}

function deadlineError(reason: string): ParsedDeadline {
  return { kind: 'INVALID_DEADLINE', reason };
}

function clockTime(value: string): string | undefined {
  const time = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?$/u.exec(value);
  if (!time) return;
  const hour = Number(time[1]);
  const minute = Number(time[2] ?? '0');
  if (hour < 1 || hour > 12 || minute > 59) return;
  const hour24 = (hour % 12) + (time[3] === 'p' ? 12 : 0);
  return `${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`;
}

function monthNumber(value: string): number | undefined {
  const index = months.findIndex(
    (month) => month === value || month.slice(0, 3) === value,
  );
  if (index >= 0) return index + 1;
}

function resemblesMonth(word: string): boolean {
  if (word.length < 4) return false;
  return months.some((name) => {
    if (name.startsWith(word) || (name.length > 3 && word.startsWith(name)))
      return true;
    if (name.length !== word.length) return false;
    const differences = [...word].flatMap((letter, index) =>
      letter === name[index] ? [] : [index],
    );
    const [first, second] = differences;
    return (
      differences.length === 1 ||
      (differences.length === 2 &&
        second === first + 1 &&
        word[first] === name[second] &&
        word[second] === name[first])
    );
  });
}

function looksLikeDeadline(value: string): boolean {
  if (
    !value ||
    /^(?:today|tomorrow|tonight|yesterday|noon|midnight|eod)(?=\s|[.!?]|$)/u.test(
      value,
    ) ||
    /^(?:(?:next|this|last) )?(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)(?=\s|[.!?]|$)/u.test(
      value,
    ) ||
    /^(?:next|this|last) (?:business day|week|month|year|morning|afternoon|evening)(?=\s|[.!?]|$)/u.test(
      value,
    ) ||
    /^end of (?:(?:the|this|next) )?(?:day|week|month|year)\b/u.test(value) ||
    /^\d{1,4}(?::\d|\s*[ap]\.?\s*m\b|\s+(?:ist|utc|gmt|o'clock)\b|[- ]?ish\b|[.,!?]?$)/u.test(
      value,
    ) ||
    /^\d{1,4}[./-]\d{1,4}(?:[./-]\d{1,4})?(?=$|[.!?]$|\s+(?:am|pm|ist|utc|gmt|today|tomorrow)\b)/u.test(
      value,
    )
  )
    return true;

  const monthFirst = /^([a-z]+) \d{1,2}\b/u.exec(value);
  if (monthFirst && monthNumber(monthFirst[1]) !== undefined) return true;

  const calendar = /^\d{1,2} ([a-z]+)\b/u.exec(value);
  if (!calendar) return false;
  const month = calendar[1];
  if (monthNumber(month) !== undefined) return true;
  const afterMonth = value.slice(calendar[0].length).trim();
  return (
    /^\d{4}(?:\s|[.!?]|$)/u.test(afterMonth) ||
    (!!clockTime(afterMonth) && resemblesMonth(month)) ||
    (/^[.!?]?$/u.test(afterMonth) && resemblesMonth(month))
  );
}

function localDateTime(day: string, time: string): Date | undefined {
  const calendar = new Date(`${day}T00:00:00Z`);
  if (
    !/^(?!0000)\d{4}-\d{2}-\d{2}$/u.test(day) ||
    !Number.isFinite(calendar.valueOf()) ||
    calendar.toISOString().slice(0, 10) !== day
  )
    return;
  return new Date(`${day}T${time}+05:30`);
}

function interpretDeadline(value: string, today: Date): Date | undefined {
  const clock = clockTime(value);
  if (clock) return localDateTime(today.toISOString().slice(0, 10), clock);

  const relative = /^(today|tomorrow)(?: (.+))?$/u.exec(value);
  if (relative) {
    const day = new Date(today.valueOf());
    if (relative[1] === 'tomorrow') day.setUTCDate(day.getUTCDate() + 1);
    const time = relative[2] ? clockTime(relative[2]) : endOfDay;
    if (time) return localDateTime(day.toISOString().slice(0, 10), time);
    return;
  }

  const calendar = /^(\d{1,2}) ([a-z]+)(?: (\d{4})(?!\d))?(?: (.+))?$/u.exec(
    value,
  );
  if (!calendar) return;
  const [, day, monthName, year, timeText] = calendar;
  const month = monthNumber(monthName);
  const time = timeText ? clockTime(timeText) : endOfDay;
  if (!month || !time) return;

  const todayKey = today.toISOString().slice(0, 10);
  const monthDay = `${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`;
  // Unspecified years roll over only when the calendar day has already passed.
  const currentYear = today.getUTCFullYear();
  const chosenYear =
    year ??
    String(monthDay < todayKey.slice(5) ? currentYear + 1 : currentYear);
  return localDateTime(`${chosenYear}-${monthDay}`, time);
}

export function parseShortcutDeadline(
  text: string,
  timestamp: number = Date.now(),
): ParsedDeadline {
  const markers = [
    ...text.matchAll(
      /(?<![\p{L}\p{M}\p{N}_-])by(?:\s*[:：]\s*|(?=\s|$)\s*)/giu,
    ),
  ];
  const clauses = markers.flatMap((marker, index) => {
    const end = markers[index + 1]?.index ?? text.length;
    const value = text
      .slice(marker.index + marker[0].length, end)
      .normalize('NFKC')
      .trim()
      .replace(/\s+/gu, ' ')
      .toLowerCase();
    return looksLikeDeadline(value)
      ? [{ start: marker.index, end, value }]
      : [];
  });
  if (!clauses.length) {
    return {
      kind: 'PARSED',
      title: text.trim(),
      dueAt: null,
      dueDisplay: null,
    };
  }
  if (clauses.length !== 1 || clauses[0].end !== text.length) {
    return deadlineError('Give a single deadline at the end of the task.');
  }

  const { start, value } = clauses[0];
  const indiaClock = new Date(timestamp + indiaOffsetMs);
  if (!Number.isFinite(indiaClock.valueOf())) {
    return deadlineError(
      'A valid message time is needed to interpret the deadline.',
    );
  }
  const deadline = interpretDeadline(value.replace(/[.!?]$/u, ''), indiaClock);
  if (!deadline) {
    return deadlineError(
      'Use a deadline such as by 6 PM, by tomorrow 5 PM, or by 10 December.',
    );
  }
  if (deadline.valueOf() <= timestamp) {
    return deadlineError('Choose a deadline after the message time.');
  }
  return {
    kind: 'PARSED',
    title: text.slice(0, start).trimEnd(),
    dueAt: deadline.toISOString(),
    dueDisplay: formatShortcutDeadline(deadline),
  };
}
