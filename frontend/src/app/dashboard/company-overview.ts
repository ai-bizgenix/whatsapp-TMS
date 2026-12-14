import type { Company } from '../companies/company-types';
import type { Task } from './types';

export const deadlinePreviewSize = 5;
const concurrency = 4;

export type Deadline = {
  id: string;
  title: string;
  company: Company;
  time: number;
  overdue: boolean;
};

export type WorkloadStats = {
  total: number;
  counts: Record<Task['status'], number>;
  overdue: number;
  dueToday: number;
};

export type CompanyOverview = WorkloadStats & {
  deadlines: Deadline[];
};

export type DepartmentWorkload = { id: string; name: string; stats: WorkloadStats };
export type WorkloadGroup = DepartmentWorkload & { departments: DepartmentWorkload[] };
export type CompanyWorkload = { companyId: string; stats: WorkloadStats; groups: WorkloadGroup[] };

export function summarizeCompany(
  company: Company,
  tasks: readonly Pick<Task, 'id' | 'title' | 'status' | 'dueDate'>[],
  now: number,
  dayKey: (timestamp: number) => string,
): CompanyOverview {
  const counts = { IN_PROGRESS: 0, COMPLETED: 0 };
  const today = dayKey(now);
  let overdue = 0;
  let dueToday = 0;
  const deadlines: Deadline[] = [];

  for (const task of tasks) {
    counts[task.status]++;
    if (task.status === 'COMPLETED' || !task.dueDate) continue;
    const time = Date.parse(task.dueDate);
    if (!Number.isFinite(time)) continue;
    const isOverdue = time < now;
    if (isOverdue) overdue++;
    else if (dayKey(time) === today) dueToday++;
    else continue;
    deadlines.push({ id: task.id, title: task.title, company, time, overdue: isOverdue });
  }

  deadlines.sort((left, right) => left.time - right.time);
  return {
    total: tasks.length,
    counts,
    overdue,
    dueToday,
    deadlines: deadlines.slice(0, deadlinePreviewSize),
  };
}

export async function loadCompanyOverviews<T>(
  companies: readonly Company[],
  load: (company: Company) => Promise<T>,
  publish: (companyId: string, result: T | null) => void,
  isCurrent: () => boolean,
) {
  let next = 0;

  async function loadNext() {
    while (isCurrent() && next < companies.length) {
      const company = companies[next++];
      const result = await load(company).catch(() => null);
      if (isCurrent()) publish(company.id, result);
    }
  }

  await Promise.all(Array.from({ length: Math.min(companies.length, concurrency) }, loadNext));
}
