// Selection is scoped to the current authenticated session.
let selection = { session: '', id: '', revision: 0 };

export function getCompanyId(session: string) {
  return selection.session === session ? selection.id : '';
}

export function setCompanyId(session: string, id: string) {
  if (selection.session === session && selection.id === id) return;
  selection = { session, id, revision: selection.revision + 1 };
}

export function getCompanyRevision(session: string) {
  return selection.session === session ? selection.revision : 0;
}
