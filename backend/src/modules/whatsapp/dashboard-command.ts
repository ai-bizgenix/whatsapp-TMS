import { dashboardDay } from './whatsapp-dashboard.service';

export type DashboardNavigation = 'NEXT' | 'PREVIOUS' | 'BACK';
export type DashboardQueryCommand =
  | 'ALL TASKS'
  | 'PENDING TASKS'
  | 'COMPLETED TASKS';
export type ParsedDashboardCommand =
  | { kind: 'unhandled' }
  | { kind: 'invalid'; reason: 'INVALID_COMMAND' | 'INVALID_DATE' }
  | { kind: 'navigation'; action: DashboardNavigation }
  | {
      kind: 'query';
      command: DashboardQueryCommand;
      status: 'ALL' | 'PENDING' | 'COMPLETED';
      date?: string;
    };

const months = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
];

export function parseDashboardCommand(body: string): ParsedDashboardCommand {
  // Mirror only the existing TASK heading check; leave its complete body and parser untouched.
  if (body.trim().split(/\r?\n/)[0].trim() === 'TASK')
    return { kind: 'unhandled' };
  const text = body.trim().replace(/\s+/g, ' ').toUpperCase();
  if (text === 'NEXT' || text === 'PREVIOUS' || text === 'BACK')
    return { kind: 'navigation', action: text };
  if (text === 'PENDING TASKS' || text === 'COMPLETED TASKS') {
    return {
      kind: 'query',
      command: text,
      status: text === 'PENDING TASKS' ? 'PENDING' : 'COMPLETED',
    };
  }
  if (text === 'ALL TASKS')
    return { kind: 'query', command: text, status: 'ALL' };
  if (text.startsWith('ALL TASKS ')) {
    const match = /^ALL TASKS (\d{2}) ([A-Z]{3}) (\d{4})$/.exec(text);
    if (!match || !months.includes(match[2]))
      return { kind: 'invalid', reason: 'INVALID_DATE' };
    const date = `${match[3]}-${String(months.indexOf(match[2]) + 1).padStart(2, '0')}-${match[1]}`;
    try {
      dashboardDay(date);
      return { kind: 'query', command: 'ALL TASKS', status: 'ALL', date };
    } catch {
      return { kind: 'invalid', reason: 'INVALID_DATE' };
    }
  }
  // Reserved command prefixes with extra arguments are invalid, never navigation or TASK creation.
  if (/^(?:PENDING TASKS|COMPLETED TASKS|NEXT|PREVIOUS|BACK)\s/.test(text))
    return { kind: 'invalid', reason: 'INVALID_COMMAND' };
  return { kind: 'unhandled' };
}
