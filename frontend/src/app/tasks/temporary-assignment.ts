export function temporaryAssignmentChange(saved: readonly string[], selected: string[]) {
  return saved.length === selected.length && saved.every((id) => selected.includes(id))
    ? {}
    : { temporaryEmployeeIds: selected };
}

export function mergeTemporaryAssignmentDraft(
  saved: readonly string[],
  selected: readonly string[],
  latest: readonly string[],
) {
  const removed = new Set(saved.filter((id) => !selected.includes(id)));
  const added = selected.filter((id) => !saved.includes(id));
  return [...new Set([...latest.filter((id) => !removed.has(id)), ...added])];
}
