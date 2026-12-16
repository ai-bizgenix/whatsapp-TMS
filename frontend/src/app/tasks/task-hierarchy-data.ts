export type HierarchyStage =
  | 'WAITING'
  | 'SUPERVISOR_REVIEW'
  | 'ADMIN_REVIEW'
  | 'EMPLOYEE_REWORK'
  | 'SUPERVISOR_REWORK'
  | 'SUPERSEDED';

export type HierarchyEvent = {
  id: string;
  type: 'EMPLOYEE_UPDATE_RECEIVED' | 'SUPERVISOR_UPDATE' | 'SUPERVISOR_REJECTED'
    | 'SUPERVISOR_APPROVED' | 'SUPERVISOR_REPORT_SUBMITTED' | 'ADMIN_REJECTED'
    | 'RETURNED_TO_SUPERVISOR' | 'REVIEW_SUPERSEDED';
  actorRole: 'EMPLOYEE' | 'SUPERVISOR' | 'ADMIN';
  actorUserId: string;
  actorName?: string | null;
  message: string | null;
  hasPhoto?: boolean;
  occurredAt: string;
  stage: HierarchyStage | null;
  revision: number | null;
  reportId: string | null;
  taskId: string | null;
  assignmentId: string | null;
  itemId: string | null;
};

export type HierarchyReviewItem = {
  id: string;
  taskId: string;
  title: string;
  assignmentId: string;
  employeeId: string;
  employeeUserId: string;
  employeeName: string;
  temporaryEmployeeId?: string | null;
  temporaryEmployeeName?: string | null;
  localDate: string;
  progressUpdateId: string;
  note: string | null;
  hasPhoto: boolean;
  photoWebViewLink?: string | null;
  progressKind: 'PROGRESS' | 'COMPLETED';
  recordedAt: string;
  supervisorUserId: string | null;
  adminUserId: string | null;
  supervisorReportId: string | null;
  stage: HierarchyStage;
  revision: number;
  active: boolean;
  events: HierarchyEvent[];
};

export type HierarchyRetainedTask = {
  taskId: string;
  assignmentId: string;
  title: string;
  message: string | null;
  hasProgressToday?: boolean;
};

export type HierarchyReport = {
  id: string;
  localDate: string;
  submittedAt: string;
  latestSubmittedAt?: string;
  decisions: HierarchyEvent[];
};

export type TaskHierarchy = {
  items: HierarchyReviewItem[];
  retainedTasks: HierarchyRetainedTask[];
  report: HierarchyReport | null;
  reportFollowUpPending?: boolean;
  submittedSupervisorUpdates?: {
    id: string;
    taskId: string;
    assignmentId: string;
    message: string;
    temporaryEmployeeId?: string | null;
    temporaryEmployeeName?: string | null;
    progressUpdateId?: string | null;
    hasPhoto?: boolean;
  }[];
};

export type HierarchyMutationResult = {
  items: HierarchyReviewItem[];
  retainedTask?: HierarchyRetainedTask;
  report?: HierarchyReport | null;
};

const stageLabels: Record<HierarchyStage, string> = {
  WAITING: 'Waiting for review',
  SUPERVISOR_REVIEW: 'Supervisor review',
  ADMIN_REVIEW: 'Admin review',
  EMPLOYEE_REWORK: 'Returned to employee',
  SUPERVISOR_REWORK: 'Returned to supervisor',
  SUPERSEDED: 'Newer update submitted',
};

export function hierarchyStageLabel(stage: HierarchyStage) {
  return stageLabels[stage];
}

export function hierarchyRejectionRemarks(events: readonly HierarchyEvent[]) {
  return events.filter(({ type, message }) => message &&
    (type === 'SUPERVISOR_REJECTED' || type === 'ADMIN_REJECTED'));
}

export function reviewEmployeeName(item: HierarchyReviewItem) {
  return item.temporaryEmployeeName ? `${item.employeeName} for ${item.temporaryEmployeeName}` : item.employeeName;
}

function reviewBranch(item: HierarchyReviewItem) {
  return item.temporaryEmployeeId ? `report:${item.assignmentId}` : item.employeeId;
}

export function supervisorReviewRows(items: readonly HierarchyReviewItem[]) {
  const itemsByTask = new Map<string, HierarchyReviewItem[]>();
  for (const item of items) {
    const taskItems = itemsByTask.get(item.taskId);
    if (taskItems) taskItems.push(item);
    else itemsByTask.set(item.taskId, [item]);
  }

  return new Map([...itemsByTask].map(([taskId, taskItems]) => {
    const latest = new Map<string, HierarchyReviewItem>();
    const remarks = new Map<string, HierarchyEvent[]>();
    for (const item of taskItems) {
      const branch = reviewBranch(item);
      const prior = latest.get(branch);
      if (!prior || (item.active && !prior.active) ||
        (item.active === prior.active && Date.parse(item.recordedAt) > Date.parse(prior.recordedAt))) latest.set(branch, item);
      const itemRemarks = hierarchyRejectionRemarks(item.events);
      if (itemRemarks.length) remarks.set(item.assignmentId, [...(remarks.get(item.assignmentId) ?? []), ...itemRemarks]);
    }
    const evidence = [...latest.values()];
    const actions = [...evidence, ...taskItems.filter((item) => item.active &&
      item.stage === 'SUPERVISOR_REWORK' && latest.get(reviewBranch(item))?.id !== item.id)];
    return [taskId, { evidence, actions, remarks }];
  }));
}

export function employeeHierarchyByTask(items: readonly HierarchyReviewItem[], keyBy: 'taskId' | 'assignmentId' = 'taskId') {
  const byTask = new Map<string, { latest: HierarchyReviewItem; rejection?: HierarchyEvent }>();
  for (const item of items) {
    if (!item.active) continue;
    const prior = byTask.get(item[keyBy]);
    const latest = !prior || Date.parse(item.recordedAt) > Date.parse(prior.latest.recordedAt)
      ? item : prior.latest;
    let rejection = prior?.rejection;
    for (const event of item.events) {
      const returned = event.type === 'SUPERVISOR_REJECTED' ||
        (event.type === 'ADMIN_REJECTED' && event.stage === 'EMPLOYEE_REWORK');
      if (returned && event.message && (!rejection || Date.parse(event.occurredAt) > Date.parse(rejection.occurredAt))) {
        rejection = event;
      }
    }
    byTask.set(item[keyBy], { latest, rejection });
  }
  return byTask;
}

export function employeeNeedsFreshUpdate(rejection: HierarchyEvent, latestProgressAt?: string | null) {
  return !latestProgressAt || !(Date.parse(latestProgressAt) > Date.parse(rejection.occurredAt));
}

export function supervisorHasFollowUp(item: Pick<HierarchyReviewItem, 'active' | 'stage' | 'events' | 'supervisorUserId'>) {
  if (!item.active || item.stage !== 'SUPERVISOR_REWORK') return false;
  const lastReturnIndex = item.events.findLastIndex(({ type, actorRole, stage }) =>
    type === 'ADMIN_REJECTED' && actorRole === 'ADMIN' && stage === 'SUPERVISOR_REWORK');
  if (lastReturnIndex < 0) return false;

  const lastReturn = item.events[lastReturnIndex];
  // Older events can lack a revision. The server orders their exact recorded timestamps.
  return item.events.slice(lastReturnIndex + 1).some((event) =>
    event.type === 'SUPERVISOR_UPDATE' && event.actorRole === 'SUPERVISOR' &&
    event.stage === 'SUPERVISOR_REWORK' && event.actorUserId === item.supervisorUserId && Boolean(event.message) &&
    (event.revision !== null && lastReturn.revision !== null
      ? event.revision > lastReturn.revision
      : event.occurredAt !== lastReturn.occurredAt));
}

export function mergeHierarchyMutation(data: TaskHierarchy, change: HierarchyMutationResult, localDate: string): TaskHierarchy {
  const items = new Map(data.items.map((item) => [item.id, item]));
  for (const item of change.items) {
    if ((items.get(item.id)?.revision ?? 0) <= item.revision) items.set(item.id, item);
  }
  const saved = change.retainedTask;
  const submitted = change.report?.localDate === localDate ? change.report : null;
  return {
    items: [...items.values()],
    retainedTasks: submitted ? [] : data.retainedTasks.map((task) => task.assignmentId === saved?.assignmentId ? saved : task),
    report: submitted ?? data.report,
    ...(data.reportFollowUpPending === undefined ? {} : { reportFollowUpPending: data.reportFollowUpPending && !submitted }),
  };
}
