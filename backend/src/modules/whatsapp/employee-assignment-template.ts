export type EmployeeAssignmentValues = {
  employeeName: string;
  assignedBy: string;
  title: string;
  dueDate: string;
};

const fixedEmployeeAssignmentTemplate = {
  name: 'new_task_assigned',
  language: 'en',
  body: ['employeeName', 'assignedBy', 'title', 'dueDate'],
} as const;

export type EmployeeAssignmentTemplate =
  typeof fixedEmployeeAssignmentTemplate & {
    readonly phoneNumberId: string;
  };

export function getEmployeeAssignmentTemplate(
  channel: string,
): EmployeeAssignmentTemplate | undefined {
  if (!/^\d{1,128}$/.test(channel)) return;
  return { ...fixedEmployeeAssignmentTemplate, phoneNumberId: channel };
}

export function employeeAssignmentText(value: unknown) {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim()
    : '';
}
