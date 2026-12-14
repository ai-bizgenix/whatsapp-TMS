import { Fragment } from 'react';

type Person = { id: string; name: string; active?: boolean };

export function TemporaryEmployeeBadge() {
  return <span className="inline-block rounded-full bg-[var(--workspace-accent-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--workspace-primary)]">Temporary</span>;
}

export function TaskAssigneeNames({ employees, temporaryEmployees = [], empty = 'Unassigned' }: {
  employees: readonly (Person & { assignmentType?: 'TEMPORARY' })[];
  temporaryEmployees?: readonly Person[];
  empty?: string;
}) {
  if (!employees.length && !temporaryEmployees.length) return empty;

  const assignees = [
    ...employees.map((person) => ({ person, temporary: person.assignmentType === 'TEMPORARY' })),
    ...temporaryEmployees.map((person) => ({ person, temporary: true })),
  ];

  return assignees.map(({ person, temporary }, index) => (
    <Fragment key={`${temporary ? 'temporary' : 'regular'}-${person.id}`}>
      {index > 0 ? ', ' : null}
      {person.name}
      {temporary ? (
        <>{' '}<TemporaryEmployeeBadge />
          {person.active === false ? <span className="text-xs font-normal text-[var(--muted)]"> (archived)</span> : null}
        </>
      ) : null}
    </Fragment>
  ));
}
