'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { WorkspaceIcon } from '../../components/WorkspaceIcon';
import { CompanyDataUnavailable, useCompanies } from '../companies/company-workspace';
import type { Company } from '../companies/company-types';
import { api } from '../lib/api';
import { formatDateInIndia } from '../lib/date';
import { useLatestRequest } from '../lib/useLatestRequest';
import { taskStatusLabels } from '../tasks/task-presentation';
import { loadCompanyOverviews, type CompanyWorkload, type WorkloadGroup, type WorkloadStats } from './company-overview';
import { dashboardTaskStatuses as statuses, TaskStatusBar } from './TaskStatusBar';
import { OrganizationOverview } from './OrganizationOverview';
import styles from './admin-dashboard.module.css';

const number = new Intl.NumberFormat('en-IN');

export function AdminDashboard() {
  const { companies, loading, error } = useCompanies();
  const active = useMemo(() => companies.filter((company) => company.status === 'active'), [companies]);

  return (
    <div className={`workspace-content ${styles.admin}`}>
      {loading || error ? (
        <CompanyDataUnavailable />
      ) : active.length ? (
        <CompanyOverviewDashboard key={active.map(({ id }) => id).join(',')} companies={active} />
      ) : (
        <div className="workspace-panel space-y-2 p-5 sm:p-6">
          <h2 className="font-semibold">No active companies</h2>
          <Link href="/companies" className="overview-text-action -ml-2">
            Manage companies <WorkspaceIcon name="arrow-up-right" className="size-4" />
          </Link>
        </div>
      )}
    </div>
  );
}

function WorkloadFigures({ stats }: { stats: WorkloadStats }) {
  const figures = [
    { label: 'Total tasks', value: stats.total },
    ...statuses.map((status) => ({ label: taskStatusLabels[status], value: stats.counts[status] })),
    { label: 'Overdue', value: stats.overdue },
    { label: 'Later today', value: stats.dueToday },
  ];

  return (
    <span className={styles.figures}>
      {figures.map(({ label, value }) => (
        <span key={label} className={styles.figure}>
          <span>{label}</span>
          <strong>{number.format(value)}</strong>
        </span>
      ))}
    </span>
  );
}

function WorkloadSection({ group }: { group: WorkloadGroup }) {
  const name = group.id === 'central' ? 'Company-level departments' : group.name;
  const title = <span className={styles.disclosureTitle}>{name}</span>;

  if (!group.departments.length) return (
    <div className={styles.group}>
      {title}
      <WorkloadFigures stats={group.stats} />
      {group.id !== 'unassigned' ? <p className={styles.groupHint}>No departments yet.</p> : null}
    </div>
  );

  return (
    <details className={styles.group}>
      <summary className={styles.groupSummary}>
        <span className={styles.disclosureHeading}>
          {title}
          <span className={styles.groupHint}>{number.format(group.departments.length)} {group.departments.length === 1 ? 'department' : 'departments'}</span>
          <WorkspaceIcon name="chevron-down" className={styles.disclosureIcon} />
        </span>
        <WorkloadFigures stats={group.stats} />
      </summary>
      <ul className={styles.departmentList} aria-label={`Departments in ${name}`}>
        {group.departments.map(({ id, name, stats }) => (
          <li key={id}>
            <h4 className={styles.disclosureTitle}>{name}</h4>
            <WorkloadFigures stats={stats} />
          </li>
        ))}
      </ul>
    </details>
  );
}

function CompanyCard({ company, result, openTasks }: {
  company: Company;
  result: CompanyWorkload | null | undefined;
  openTasks: () => void;
}) {
  const [employeesOpened, setEmployeesOpened] = useState(false);

  return (
    <article className={`workspace-panel ${styles.companyCard}`} aria-label={company.name}>
      <header className={styles.companyHeader}>
        <span className={styles.companyIcon}><WorkspaceIcon name="building-2" className="size-5" /></span>
        <h3>{company.name}</h3>
        <button type="button" onClick={openTasks} aria-label={`View tasks for ${company.name}`} className="overview-text-action shrink-0">
          View tasks <WorkspaceIcon name="arrow-up-right" className="size-4" />
        </button>
      </header>
      {result ? (
        <>
          <div className={styles.companyProgress}>
            <WorkloadFigures stats={result.stats} />
            <TaskStatusBar {...result.stats} />
          </div>
          <div className={styles.companyGroups}>
            <h4>Department workload</h4>
            <p className={styles.groupHint}>Counts follow each department’s current placement.</p>
            {result.groups.length ? result.groups.map((group) => <WorkloadSection key={group.id} group={group} />)
              : <p className={styles.groupHint}>No department workload to show.</p>}
          </div>
          <details className={styles.employees} onToggle={(event) => {
            if (event.currentTarget.open) setEmployeesOpened(true);
          }}>
            <summary className={styles.disclosureHeading}>
              <span className={styles.disclosureTitle}>Employee stats</span>
              <WorkspaceIcon name="chevron-down" className={styles.disclosureIcon} />
            </summary>
            {employeesOpened ? <OrganizationOverview companyId={company.id} employeesOnly /> : null}
          </details>
        </>
      ) : (
        <p role="status" className={styles.companyNotice}>{result === null ? 'Could not load company stats.' : 'Loading company stats…'}</p>
      )}
    </article>
  );
}

function CompanyOverviewDashboard({ companies }: { companies: readonly Company[] }) {
  const router = useRouter();
  const { selectCompany } = useCompanies();
  const requests = useLatestRequest();
  const [results, setResults] = useState(() => new Map<string, CompanyWorkload | null>());
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');

  useEffect(() => {
    const request = requests.begin();
    void loadCompanyOverviews(
      companies,
      async (company) => {
        const workload = await api<CompanyWorkload>('/dashboard/workload', {
          headers: { 'x-company-id': company.id },
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]),
        });
        if (workload.companyId !== company.id) throw new Error('The workload belongs to a different company.');
        return workload;
      },
      (id, result) => setResults((previous) => new Map(previous).set(id, result)),
      request.isCurrent,
    );
    return request.cancel;
  }, [attempt, companies, requests]);

  const summary: WorkloadStats = {
    total: 0,
    counts: { IN_PROGRESS: 0, COMPLETED: 0 },
    overdue: 0,
    dueToday: 0,
  };
  let loaded = 0;
  for (const result of results.values()) {
    if (!result) continue;
    loaded++;
    summary.total += result.stats.total;
    summary.overdue += result.stats.overdue;
    summary.dueToday += result.stats.dueToday;
    for (const status of statuses) summary.counts[status] += result.stats.counts[status];
  }
  const failed = results.size - loaded;
  const pending = companies.length - results.size;
  const showMetricsNotice = pending > 0 || failed > 0;
  const completion = summary.total ? Math.floor(summary.counts.COMPLETED / summary.total * 100) : 0;
  const search = query.trim().toLocaleLowerCase();
  const filtered = companies.filter((company) => company.name.toLocaleLowerCase().includes(search));
  const companyCount = `${number.format(companies.length)} active ${companies.length === 1 ? 'company' : 'companies'}`;

  return (
    <>
      <section className={`${styles.hero} ${styles.workload}`} aria-labelledby="workload-title">
        <header className={styles.workloadHeader}>
          <h2 id="workload-title">Task workload</h2>
          <div className={styles.workloadScope}>
            <span className={styles.scope}>
              <WorkspaceIcon name="building-2" className="size-4" /> {companyCount}
            </span>
            <time className={styles.scope}>
              <WorkspaceIcon name="calendar-days" className="size-4" /> {formatDateInIndia(new Date())}
            </time>
          </div>
        </header>
        <dl className={styles.workloadMetrics}>
          <div>
            <dt>Total tasks</dt>
            <dd>{loaded ? number.format(summary.total) : 'â€”'}</dd>
          </div>
          <div>
            <dt><WorkspaceIcon name="folder-clock" className="size-4" />Overdue</dt>
            <dd>{loaded ? number.format(summary.overdue) : 'â€”'}</dd>
          </div>
          <div>
            <dt><WorkspaceIcon name="calendar-days" className="size-4" />Due later today</dt>
            <dd>{loaded ? number.format(summary.dueToday) : 'â€”'}</dd>
          </div>
        </dl>
        <div className={styles.workloadProgress}>
          <TaskStatusBar {...summary} />
          {summary.total > 0 ? <p>{completion}% completed</p> : null}
        </div>
        <dl className={styles.legend}>
          {statuses.map((status) => (
            <div key={status}>
              <dt><span data-status={status} />{taskStatusLabels[status]}</dt>
              <dd>{loaded ? number.format(summary.counts[status]) : 'â€”'}</dd>
            </div>
          ))}
        </dl>
      </section>

      {showMetricsNotice ? (
        <div className={`workspace-panel ${styles.metricsNotice}`}>
          <p role="status">
            {pending
              ? `Loading company metrics (${number.format(loaded)} of ${number.format(companies.length)} loaded).`
              : `Metrics unavailable for ${number.format(failed)} of ${number.format(companies.length)} companies.`}
          </p>
          {failed && !pending ? (
            <button
              type="button"
              className="overview-text-action shrink-0 whitespace-nowrap"
              onClick={() => { setResults(new Map()); setAttempt((value) => value + 1); }}
            >
              Try again
            </button>
          ) : null}
        </div>
      ) : null}
      <section aria-labelledby="company-breakdown-title" className={styles.companySection}>
        <header className={styles.companyToolbar}>
          <h2 id="company-breakdown-title">Companies</h2>
          {companies.length > 1 ? (
            <div className={styles.companySearch}>
              <MagnifyingGlassIcon aria-hidden="true" className="pointer-events-none absolute top-3.5 left-3 size-4 text-[var(--muted)]" />
              <input
                type="search"
                aria-label="Search companies"
                  placeholder="Search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="workspace-field h-11 w-full rounded-lg border pr-2 pl-9 text-sm"
              />
            </div>
          ) : null}
        </header>
        {filtered.length ? (
          <div className={styles.companyGrid}>
            {filtered.map((company) => <CompanyCard key={company.id} company={company} result={results.get(company.id)}
              openTasks={() => { selectCompany(company.id); router.push('/tasks?company=' + encodeURIComponent(company.id)); }} />)}
          </div>
        ) : <p role="status" className={styles.groupHint}>No companies match your search.</p>}
      </section>
    </>
  );
}

