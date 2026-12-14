import { BadRequestException } from '@nestjs/common';

const fields = {
  Company: 120,
  Subcategory: 120,
  Department: 80,
  Title: 255,
  'Assign To': 120,
  'Due Date': 10,
  Description: 10000,
  Important: 3,
};

export function parseTaskCommand(body: string) {
  const [header, ...lines] = body.trim().split(/\r?\n/);
  if (header.trim() !== 'TASK') return null;

  const values = new Map<string, string>();
  for (const line of lines) {
    if (!line.trim()) continue;
    const colon = line.indexOf(':');
    const label = line.slice(0, colon).trim();
    if (colon < 1 || !Object.prototype.hasOwnProperty.call(fields, label)) {
      throw new BadRequestException(
        'Use the TASK fields, one per line. Description is optional.',
      );
    }
    if (values.has(label)) {
      throw new BadRequestException(label + ' must appear once.');
    }
    values.set(label, line.slice(colon + 1).trim());
  }
  for (const [label, max] of Object.entries(fields)) {
    const value = values.get(label) ?? '';
    if (!value && label !== 'Description' && label !== 'Important') {
      throw new BadRequestException(label + ' is required.');
    }
    if (
      (label !== 'Due Date' && value.length > max) ||
      (label === 'Important' && values.has(label) && !/^yes$/iu.test(value)) ||
      /[\u0000-\u001f\u007f]/.test(value)
    ) {
      throw new BadRequestException('Check the value for ' + label + '.');
    }
  }

  const displayDate = values.get('Due Date');
  const dateParts = /^(\d{2})-(\d{2})-(\d{4})$/.exec(displayDate);
  const dueDate = dateParts?.slice(1).reverse().join('-');
  const parsed = new Date(dueDate + 'T00:00:00Z');
  if (
    !dueDate ||
    dateParts[3] === '0000' ||
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== dueDate
  ) {
    throw new BadRequestException('Use a valid due date in DD-MM-YYYY format.');
  }

  return {
    company: values.get('Company'),
    subcategory: values.get('Subcategory'),
    department: values.get('Department'),
    title: values.get('Title'),
    assignee: values.get('Assign To'),
    dueDate,
    displayDate,
    description: values.get('Description') ?? '',
    isImportant: values.has('Important'),
  };
}

export type TaskCommand = NonNullable<ReturnType<typeof parseTaskCommand>>;
