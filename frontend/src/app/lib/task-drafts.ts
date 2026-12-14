export type TaskDraftValue = { title: string; description: string; completed: boolean };

function sameDraft(left: TaskDraftValue, right: TaskDraftValue) {
  return left.title === right.title && left.description === right.description && left.completed === right.completed;
}

/** Preserve user edits and off-page drafts while refreshing clean values from the server. */
export function mergeTaskDrafts(
  current: Record<string, TaskDraftValue>,
  previousServer: Record<string, TaskDraftValue>,
  incoming: Record<string, TaskDraftValue>,
) {
  const next = { ...current };
  for (const [id, server] of Object.entries(incoming)) {
    const draft = current[id];
    const previous = previousServer[id];
    const dirty = draft && previous && !sameDraft(draft, previous);
    next[id] = dirty ? draft : server;
  }
  return next;
}

/** Accept successful saves without discarding edits made while the save was in flight. */
export function clearSubmittedTaskDrafts(current: Record<string, TaskDraftValue>, submitted: Record<string, TaskDraftValue>) {
  const next = { ...current };
  for (const [id, sent] of Object.entries(submitted)) {
    if (current[id] && sameDraft(current[id], sent)) delete next[id];
  }
  return next;
}
