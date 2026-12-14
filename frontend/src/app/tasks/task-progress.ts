import type { Task } from '../dashboard/types';
import { api } from '../lib/api';

export const taskProgressNoteLimit = 2000;

type ProgressBody = {
  action: 'PROGRESS' | 'COMPLETED' | 'INCOMPLETE';
  note?: string;
  quantityDone?: string;
  incompleteReason?: string;
  requestKey: string;
  photo?: File;
};

function progressBody({ photo, ...fields }: ProgressBody) {
  if (!photo) return JSON.stringify(fields);
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined) form.set(name, value);
  }
  form.set('photo', photo);
  return form;
}

export function saveTaskProgress(task: Pick<Task, 'id' | 'companyId'>, fields: ProgressBody) {

  return api<Task>('/tasks/' + encodeURIComponent(task.id) + '/progress', {
    method: 'POST',
    headers: { 'x-company-id': task.companyId },
    body: progressBody(fields),
  });
}

export function saveTemporaryTaskProgress(task: Pick<Task, 'id' | 'companyId'>, assignmentId: string,
  fields: Omit<ProgressBody, 'quantityDone'>, signal?: AbortSignal) {
  return api<Task>(`/tasks/${encodeURIComponent(task.id)}/temporary-assignments/${encodeURIComponent(assignmentId)}/progress`, {
    method: 'POST', headers: { 'x-company-id': task.companyId }, signal,
    body: progressBody(fields),
  });
}
