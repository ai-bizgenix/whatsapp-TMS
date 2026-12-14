import type { Employee, Task } from '../dashboard/types';

type Read = <T>(path: string, init?: RequestInit) => Promise<T>;

/** Keep the complete directory and scoped work fresh; session owns viewer identity. */
export function loadEmployeeDetailRequests(
  read: Read,
  employeeId: string,
  signal: AbortSignal,
  companyId?: string,
): Promise<[Employee[], Task[]]> {
  const scope = encodeURIComponent(employeeId);
  const init = companyId ? { signal, headers: { 'x-company-id': companyId } } : { signal };
  return Promise.all([
    read<Employee[]>('/employees', init),
    read<Task[]>(`/tasks?employeeIds=${scope}`, init),
  ]);
}
