import type { PaginatedResponse, Task } from '../dashboard/types';

export function orderCompanyTasks(tasks: Task[]) {
  return tasks.sort((left, right) =>
    (Date.parse(right.createdAt ?? '') || 0) - (Date.parse(left.createdAt ?? '') || 0) ||
    (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

export function pageCompanyTasks(tasks: Task[], page: number, perPage: number): PaginatedResponse<Task> {
  const total = tasks.length;
  const selectedPage = Math.min(page, Math.max(1, Math.ceil(total / perPage)));
  return { items: tasks.slice((selectedPage - 1) * perPage, selectedPage * perPage),
    total, page: selectedPage, perPage };
}
