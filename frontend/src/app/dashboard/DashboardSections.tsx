import Link from 'next/link';
import type { ReactNode } from 'react';
import { WorkspaceIcon, type WorkspaceIconName } from '../../components/WorkspaceIcon';
import { formatDateInIndia } from '../lib/date';
import type { AdminOverview } from './dashboard-overview';

export const dashboardGrid = 'grid min-w-0 gap-3 md:grid-cols-2 xl:gap-4';
const linkStyle = 'inline-flex min-h-11 max-w-full items-center rounded-sm py-1 font-semibold text-[var(--workspace-primary)] underline-offset-4 hover:underline sm:min-h-8';

export function tasksHref(companyId: string, filters: Record<string, string> = {}) {
  return '/tasks?' + new URLSearchParams({ company: companyId, ...filters });
}

export function ProfileLink({ companyId, id, name }: { companyId: string; id: string; name: string }) {
  return <Link className={linkStyle} href={'/employees/' + encodeURIComponent(id) + '?company=' + encodeURIComponent(companyId)}>{name}</Link>;
}

export function DashboardSection({ title, icon, date, action, children }: {
  title: string;
  icon: WorkspaceIconName;
  date?: string;
  action?: { href: string; label: string };
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="workspace-panel min-w-0 self-start [overflow-wrap:anywhere]">
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[var(--line)] px-4 py-3 sm:px-5">
        <h2 className="flex min-w-0 items-center gap-2 text-lg font-semibold">
          <WorkspaceIcon name={icon} className="size-5 shrink-0 text-[var(--workspace-primary)]" />
          {title}
        </h2>
        {date && <time dateTime={date} className="text-sm text-[var(--muted)]">{formatDateInIndia(date)}</time>}
        {action && <Link href={action.href} className={linkStyle + ' gap-1 text-sm'}>
          {action.label}<WorkspaceIcon name="arrow-up-right" className="size-4" />
        </Link>}
      </header>
      <div className="divide-y divide-[var(--line)] px-4 sm:px-5">{children}</div>
    </section>
  );
}

type ListItem = { id: string; content: ReactNode };

export function DashboardGroup({ label, empty, items }: { label: string; empty: string; items: ListItem[] }) {
  const preview = 3;
  const list = (rows: ListItem[]) => (
    <ul aria-label={label} className="grid">
      {rows.map(({ id, content }) => <li key={id}>{content}</li>)}
    </ul>
  );
  return (
    <div className="py-2.5 text-base">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-semibold">{label}</h3>
        {items.length > 0 && <span className="font-medium tabular-nums text-[var(--muted)]">{items.length}</span>}
      </div>
      <div className="mt-1 text-[var(--muted)]">
        {items.length ? list(items.slice(0, preview)) : <p>{empty}</p>}
        {items.length > preview && (
          <details>
            <summary className="w-fit cursor-pointer rounded-sm py-3 font-semibold text-[var(--workspace-primary)] focus-visible:outline-2 sm:py-1.5">
              {items.length - preview} more<span className="sr-only"> in {label}</span>
            </summary>
            {list(items.slice(preview))}
          </details>
        )}
      </div>
    </div>
  );
}

export function WorkLink({ href, title, detail }: { href: string; title: string; detail?: string }) {
  return (
    <Link href={href} className="group flex min-h-11 items-center justify-between gap-2 rounded-sm py-1 text-[var(--workspace-primary)] sm:min-h-8">
      <span className="min-w-0">
        <span className="font-semibold underline-offset-4 group-hover:underline">{title}</span>
        {detail && <span className="block text-[var(--muted)]">{detail}</span>}
      </span>
      <WorkspaceIcon name="arrow-up-right" className="size-4 shrink-0" />
    </Link>
  );
}

export function MetricList({ rows }: { rows: { label: string; value: number }[] }) {
  return (
    <dl className="divide-y divide-[var(--line)]">
      {rows.map(({ label, value }) => (
        <div key={label} className="flex items-baseline justify-between gap-3 py-2.5">
          <dt>{label}</dt>
          <dd className="font-semibold tabular-nums">{value.toLocaleString('en-IN')}</dd>
        </div>
      ))}
    </dl>
  );
}

export function TaskOverview({ tasks, companyId, temporaryAssignments }: {
  tasks: AdminOverview['tasks']; companyId: string; temporaryAssignments?: number;
}) {
  return (
    <DashboardSection title="Task Overview" icon="list-todo" action={{ href: tasksHref(companyId), label: 'View tasks' }}>
      <MetricList rows={[
        { label: 'In progress', value: tasks.inProgress },
        { label: 'Completed', value: tasks.completed },
        { label: 'Overdue', value: tasks.overdue },
        ...(temporaryAssignments === undefined ? [] : [{ label: 'Temporary employee assignments', value: temporaryAssignments }]),
      ]} />
    </DashboardSection>
  );
}
