import type { Task } from './types';

export function splitSupervisorTasks<T extends Pick<Task, 'assignedEmployeeIds' | 'canManage' | 'forwardedByMe'>>(
  tasks: readonly T[],
  supervisorId: string,
) {
  const own: T[] = [];
  const team: T[] = [];

  for (const task of tasks) {
    if (task.assignedEmployeeIds.includes(supervisorId) || task.forwardedByMe === true) own.push(task);
    else if (task.canManage === true) team.push(task);
  }

  return { own, team };
}
