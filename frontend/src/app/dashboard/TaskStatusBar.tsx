import type { CompanyOverview } from './company-overview';
import styles from './admin-dashboard.module.css';

export const dashboardTaskStatuses = ['IN_PROGRESS', 'COMPLETED'] as const;

export function TaskStatusBar({ counts, total }: Pick<CompanyOverview, 'counts' | 'total'>) {
  return (
    <span className={styles.statusBar} aria-hidden="true">
      {total > 0 && dashboardTaskStatuses.map((status) => (
        <span key={status} data-status={status} style={{ width: `${counts[status] / total * 100}%` }} />
      ))}
    </span>
  );
}
