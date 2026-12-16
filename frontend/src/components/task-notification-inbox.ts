export type TaskNoticeKind = 'deletion' | 'reporting' | 'reschedule';

type NoticeSummary = {
  id: string;
  companyId: string;
  taskTitle: string;
  message: string;
};

type RescheduleNotice = NoticeSummary & {
  kind: 'ADMIN_RETURN' | 'SUPERVISOR_MESSAGE';
  requestId: string;
};
export type TaskNotice = NoticeSummary | RescheduleNotice;

export function rescheduleNoticeHref(notice: RescheduleNotice) {
  return '/tasks?' + new URLSearchParams({ view: 'freeze', requestId: notice.requestId, company: notice.companyId });
}

type TaskInbox = { unread: number; previews: TaskNotice[]; latestChangeId?: string | null };

export function readTaskInbox(kind: TaskNoticeKind, value: unknown, role?: string): TaskInbox | undefined {
  if (!value || typeof value !== 'object') return;
  const inbox = value as Record<string, unknown>;
  const { unread, latestChangeId } = inbox;
  if (typeof unread !== 'number' || !Number.isSafeInteger(unread) || unread < 0 || !Array.isArray(inbox.previews)) return;
  if (kind !== 'deletion' && latestChangeId !== null && typeof latestChangeId !== 'string') return;
  const previews: TaskNotice[] = [];
  const seen = new Set<string>();
  for (const notice of inbox.previews) {
    if (!notice || typeof notice !== 'object') return;
    const { id, companyId, taskTitle } = notice;
    if (typeof id !== 'string' || !id || typeof companyId !== 'string' || !companyId || typeof taskTitle !== 'string') return;
    if (seen.has(id)) continue;
    seen.add(id);
    if (kind === 'reschedule') {
      if (role !== 'EMPLOYEE' && role !== 'SUPERVISOR') return;
      if (notice.kind === 'ADMIN_RETURN' && role !== 'SUPERVISOR') return;
      if (notice.kind !== 'ADMIN_RETURN' && notice.kind !== 'SUPERVISOR_MESSAGE') return;
      if (typeof notice.requestId !== 'string' || !notice.requestId ||
          typeof notice.message !== 'string' || !notice.message.trim()) return;
      previews.push({ id, companyId, taskTitle, kind: notice.kind, requestId: notice.requestId, message: notice.message });
      continue;
    }
    let message: string;
    if (kind === 'deletion') {
      if (notice.actorRole !== 'ADMIN' && notice.actorRole !== 'SUPERVISOR') return;
      message = `Deleted by ${notice.actorRole === 'ADMIN' ? 'Admin' : 'Supervisor'}`;
    } else {
      if (notice.kind !== 'ADDED' && notice.kind !== 'REMOVED') return;
      message = notice.kind === 'ADDED' ? 'Please collect this report.' : 'You no longer need to collect this report.';
    }
    previews.push({ id, companyId, taskTitle, message });
  }
  return { unread, previews, ...(kind !== 'deletion' && { latestChangeId: typeof latestChangeId === 'string' ? latestChangeId : null }) };
}
