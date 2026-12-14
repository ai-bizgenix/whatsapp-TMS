import type { PaginatedResponse, Task, TemporaryEmployee } from '../dashboard/types';

export type DirectoryEmployee = TemporaryEmployee & {
  companyName?: string;
  departmentName?: string | null;
  creatorName?: string | null;
};

export type TemporaryProgress = {
  id: string;
  assignmentId?: string;
  action: string;
  note: string | null;
  incompleteReason: string | null;
  recordedAt: string;
  actorName: string | null;
  previousStatus: Task['status'] | null;
  newStatus: Task['status'] | null;
};

export type TemporaryAssignment = {
  id: string;
  assignmentType: 'TEMPORARY';
  assignedByUserId: string;
  assignedByName: string | null;
  assignedSupervisorName: string | null;
  assignedAt: string;
  unassignedAt: string | null;
  status: Task['status'];
  latestProgress: TemporaryProgress | null;
};

export type DirectoryTask = Pick<Task, 'id' | 'referenceId' | 'title' | 'description' | 'dueDate' | 'status' | 'departmentId' | 'departmentName' | 'companyId'> & {
  temporaryEmployeeAssignments: TemporaryAssignment[];
};

export type TemporaryEmployeeSummary = {
  totalTasks: number;
  completedTasks: number;
  inProgressTasks: number;
  remainingTasks: number;
  activeTasks: number;
  historicalTasks: number;
  incompleteActiveTasks: number;
};

export type TemporaryEmployeeTasks = PaginatedResponse<DirectoryTask> & { summary: TemporaryEmployeeSummary };

export const temporaryDirectoryPath = '/temporary-employees';

export function temporaryEmployeePath(id: string) {
  return temporaryDirectoryPath + '/' + encodeURIComponent(id);
}

export function directoryTaskPath(employeeId: string, taskId?: string) {
  const path = temporaryEmployeePath(employeeId) + '/tasks';
  return taskId ? path + '/' + encodeURIComponent(taskId) + '/progress' : path;
}

export function archiveWarning(incompleteTasks: number) {
  if (!incompleteTasks) return null;
  return incompleteTasks === 1
    ? 'This employee has 1 unfinished task. Its assignment and progress will remain in place.'
    : `This employee has ${incompleteTasks} unfinished tasks. Their assignments and progress will remain in place.`;
}

export function displayedTemporaryAssignment(assignments: readonly TemporaryAssignment[]) {
  return assignments.findLast(({ unassignedAt }) => !unassignedAt) ?? assignments.at(-1);
}
