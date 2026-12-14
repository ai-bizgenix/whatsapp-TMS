import type { Task } from '../dashboard/types';
import { isAdminRole, isSupervisorRole } from '../lib/roles.mjs';

export const taskStatusLabels: Record<Task['status'], string> = {
  IN_PROGRESS: 'In Progress',
  COMPLETED: 'Completed',
};

export function taskListView(task: Pick<Task, 'status' | 'awaitingDailySubmission'>, employee: boolean) {
  return task.status === 'COMPLETED' && !(employee && task.awaitingDailySubmission) ? 'done' : 'active';
}

export function taskWorkflow(
  task: Pick<Task, 'status' | 'assignedEmployeeIds' | 'canManage' | 'canForward' | 'forwardedByMe'>,
  viewer: { id: string; roles: string[] } | null | undefined,
) {
  const owner = isAdminRole(viewer?.roles);
  const supervisor = isSupervisorRole(viewer?.roles);
  const showForwarded = supervisor && task.forwardedByMe === true;
  const assignee =
    !!viewer &&
    (supervisor || (viewer.roles.length === 1 && viewer.roles[0] === 'EMPLOYEE')) &&
    task.assignedEmployeeIds.includes(viewer.id);
  return {
    canEdit: (owner || (supervisor && task.canManage === true && !showForwarded)) && task.status !== 'COMPLETED',
    canProgress: assignee && !showForwarded && task.status === 'IN_PROGRESS',
    canForward: supervisor && task.canForward === true && !showForwarded,
    showForwarded,
  };
}
