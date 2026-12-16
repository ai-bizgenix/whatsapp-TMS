import type { Task } from '../dashboard/types';
import { isAdminRole, isSupervisorRole } from '../lib/roles.mjs';

export const taskStatusLabels: Record<Task['status'], string> = {
  IN_PROGRESS: 'In Progress',
  COMPLETED: 'Completed',
};

export function taskListView(task: Pick<Task, 'status' | 'awaitingDailySubmission'>, employee: boolean) {
  return task.status === 'COMPLETED' && !(employee && task.awaitingDailySubmission) ? 'done' : 'active';
}

type Report = NonNullable<Task['reportingAssignments']>[number];
export type EmployeeWorkType = 'all' | 'tasks' | 'reports';

export function reportingInView(report: Report, view: 'active' | 'done', reportPersonId?: string) {
  return !report.frozen && !report.hierarchyCompleted && taskListView(report, true) === view &&
    (!reportPersonId || report.temporaryEmployeeId === reportPersonId);
}

export function employeeTaskInView(task: Task, view: 'active' | 'done', workType: EmployeeWorkType = 'all', reportPersonId?: string) {
  if (task.hierarchyCompleted) return false;
  if (workType !== 'tasks' && task.reportingAssignments?.some((report) => reportingInView(report, view, reportPersonId))) return true;
  return workType !== 'reports' && !task.ownAssignmentFrozen && task.ownAssignmentStatus !== null &&
    task.ownAssignmentInTab !== false && taskListView(task, true) === view;
}

export function canUpdateReport(report: Report, view: 'active' | 'done', dayStatus?: 'NOT_SUBMITTED' | 'SUBMITTED',
  editableAfterSubmission?: readonly string[]) {
  if (view !== 'active' || !reportingInView(report, view)) return false;
  return dayStatus === 'NOT_SUBMITTED' ||
    (dayStatus === 'SUBMITTED' && editableAfterSubmission?.includes(report.assignmentId) === true);
}

export function taskWorkflow(
  task: Pick<Task, 'status' | 'assignedEmployeeIds' | 'canManage' | 'canForward' | 'forwardedByMe' | 'ownAssignmentFrozen'>,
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
    canProgress: assignee && !task.ownAssignmentFrozen && !showForwarded && task.status === 'IN_PROGRESS',
    canForward: supervisor && task.canForward === true && !showForwarded,
    showForwarded,
  };
}
