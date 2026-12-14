import type { MissingDatePolicy, RepeatFrequency, TaskRepeatDraft } from './task-repeat';

const weekdays = [
  { day: 1, label: 'Mon', color: 'border-sky-700 text-sky-800 aria-pressed:bg-sky-700' },
  { day: 2, label: 'Tue', color: 'border-emerald-700 text-emerald-800 aria-pressed:bg-emerald-700' },
  { day: 3, label: 'Wed', color: 'border-violet-700 text-violet-800 aria-pressed:bg-violet-700' },
  { day: 4, label: 'Thu', color: 'border-amber-700 text-amber-800 aria-pressed:bg-amber-800' },
  { day: 5, label: 'Fri', color: 'border-rose-700 text-rose-800 aria-pressed:bg-rose-700' },
  { day: 6, label: 'Sat', color: 'border-teal-700 text-teal-800 aria-pressed:bg-teal-700' },
  { day: 0, label: 'Sun', color: 'border-indigo-700 text-indigo-800 aria-pressed:bg-indigo-700' },
];

const monthDates = Array.from({ length: 31 }, (_, index) => index + 1);

function toggleDay(days: number[], day: number) {
  return days.includes(day) ? days.filter((value) => value !== day) : [...days, day];
}

export function TaskRepeatFields({ draft, disabled, minimumStartDate, onChange }: {
  draft: TaskRepeatDraft;
  disabled: boolean;
  minimumStartDate?: string;
  onChange: (draft: TaskRepeatDraft) => void;
}) {
  const field = 'workspace-field mt-1 block min-h-11 w-full rounded-lg border px-3 py-2.5 text-sm';
  const label = 'block min-w-0 text-xs font-medium';

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3 rounded-lg border border-[var(--line)] p-3">
      <legend className="px-1 text-xs font-semibold">Repeat schedule</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          Repeat frequency
          <select className={field} value={draft.frequency}
            onChange={(event) => onChange({ ...draft, frequency: event.target.value as RepeatFrequency })}>
            <option value="DAILY">Every day</option>
            <option value="WEEKLY">Every week</option>
            <option value="MONTHLY">Every month</option>
          </select>
        </label>
        <label className={label}>
          Start date (optional)
          <input type="date" className={field} min={minimumStartDate} value={draft.startDate}
            onChange={(event) => onChange({ ...draft, startDate: event.target.value })} />
        </label>
        {draft.frequency === 'WEEKLY' ? (
          <fieldset className="min-w-0 sm:col-span-2">
            <legend className="text-xs font-medium">Days of the week</legend>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {weekdays.map(({ day, label, color }) => (
                <button type="button" key={day} aria-pressed={draft.weekdays.includes(day)}
                  className={`size-11 shrink-0 rounded-full border text-sm font-medium aria-pressed:font-bold aria-pressed:text-white ${color}`}
                  onClick={() => onChange({ ...draft, weekdays: toggleDay(draft.weekdays, day) })}>
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
        ) : null}
        {draft.frequency === 'MONTHLY' ? (
          <>
            <fieldset className="min-w-0 sm:col-span-2">
              <legend className="text-xs font-medium">Days of the month</legend>
              <div className="mt-1 grid max-w-80 grid-cols-7 gap-1.5">
                {monthDates.map((day) => (
                  <button type="button" key={day} aria-pressed={draft.monthDays.includes(day)}
                    className="aspect-square min-w-0 rounded-lg border border-[var(--line)] bg-[var(--workspace-field-bg)] text-sm aria-pressed:border-[var(--workspace-primary)] aria-pressed:bg-[var(--workspace-primary)] aria-pressed:font-bold aria-pressed:text-white"
                    onClick={() => {
                      const monthDays = toggleDay(draft.monthDays, day);
                      const missingDatePolicy = monthDays.some((value) => value >= 29) ? draft.missingDatePolicy : '';
                      onChange({ ...draft, monthDays, missingDatePolicy });
                    }}>
                    {day}
                  </button>
                ))}
              </div>
            </fieldset>
            {draft.monthDays.some((day) => day >= 29) ? (
              <label className={label}>
                If the month is shorter
                <select required className={field} value={draft.missingDatePolicy}
                  onChange={(event) => onChange({ ...draft, missingDatePolicy: event.target.value as MissingDatePolicy | '' })}>
                  <option value="" disabled>Choose an option</option>
                  <option value="LAST_DAY">Assign on the last day</option>
                  <option value="SKIP">{draft.monthDays.length === 1 ? 'Skip that month' : 'Skip unavailable dates'}</option>
                </select>
              </label>
            ) : null}
          </>
        ) : null}
        <label className={label}>
          End date (optional)
          <input type="date" className={field} min={draft.startDate || undefined} value={draft.endDate}
            onChange={(event) => onChange({ ...draft, endDate: event.target.value })} />
        </label>
        <label className={label}>
          Days after the scheduled date (optional)
          <input type="number" className={field} min={0} step={1} value={draft.dueAfterDays}
            onChange={(event) => onChange({ ...draft, dueAfterDays: event.target.value })} />
        </label>
        {draft.dueAfterDays !== '' ? (
          <label className={label}>
            Due time in India (optional)
            <input type="time" className={field} value={draft.dueTime}
              onChange={(event) => onChange({ ...draft, dueTime: event.target.value })} />
          </label>
        ) : null}
      </div>
      <p className="text-xs text-[var(--muted)]">
        Assignments are scheduled for midnight India time. Enter 0 for a same-day deadline. A deadline without a time falls at the end of that day.
      </p>
    </fieldset>
  );
}
