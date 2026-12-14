import type { Task } from '../dashboard/types';

export function taskDetailsText(
  task: Pick<Task, 'title' | 'description' | 'referenceId' | 'departmentName'>,
  { dueDate, shop }: { dueDate?: string; shop?: string } = {},
) {
  const taskDetails = [`Task: ${task.title.trim()}`];
  const description = task.description?.trim();
  if (description) taskDetails.push(`Description:\n${description}`);

  const fields = [
    ['Due date', dueDate],
    ['Reference ID', task.referenceId],
    ['Shop', shop],
    ['Department', task.departmentName],
  ].flatMap(([name, value]) => value?.trim() ? [`${name}: ${value.trim()}`] : []);
  if (fields.length) taskDetails.push(fields.join('\n'));

  return taskDetails.join('\n\n');
}
