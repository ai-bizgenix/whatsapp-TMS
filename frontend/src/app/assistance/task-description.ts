import type { AssistanceConversation } from './assistance-api';

type TaskDetails = Pick<AssistanceConversation, 'taskDescription' | 'companyName' | 'subcategoryName' | 'departmentName'>;

export function assistanceTaskDescription({ taskDescription, companyName, subcategoryName, departmentName }: TaskDetails) {
  const description = taskDescription?.trim() ?? '';
  if (!companyName || !subcategoryName || !departmentName) return description;

  // Seeded tasks begin with the same organizational details already shown in Assistance.
  const prefix = `${companyName}, ${subcategoryName}, ${departmentName}.`;
  if (!description.startsWith(prefix)) return description;

  const body = description.slice(prefix.length);
  return !body || /^\s/.test(body) ? body.trimStart() : description;
}
