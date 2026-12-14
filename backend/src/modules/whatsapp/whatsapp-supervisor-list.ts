import { randomUUID } from 'node:crypto';
import {
  interactiveLabel,
  type DashboardInteractive,
} from './dashboard-interactive';

export const supervisorAssignmentPurpose = 'SUPERVISOR_TASK_ASSIGNED';
export const supervisorEmployeeListPurpose = 'SUPERVISOR_TASK_EMPLOYEE_LIST';
export const supervisorListLifetimeMs = 15 * 60_000;
export const supervisorMaxListRows = 10;
export const supervisorEmployeePageSize = 8;

export type SupervisorOffer = { id: string } & (
  | { employeeId: string }
  | { offset: number }
);
export type SupervisorSelectionContext = {
  departmentId: string;
  supervisorId: string;
  authVersion: number;
  expiresAt: number;
  offers: SupervisorOffer[];
};

export function buildSupervisorEmployeeList({
  items,
  hasMore,
  offset,
  body,
  selection,
}: {
  items: { employeeId: string; name: string }[];
  hasMore: boolean;
  offset: number;
  body: string;
  selection: Omit<SupervisorSelectionContext, 'offers'>;
}) {
  const maxEmployees =
    offset > 0 || hasMore ? supervisorEmployeePageSize : supervisorMaxListRows;
  const offers: SupervisorOffer[] = [];
  const rows = items
    .slice(0, maxEmployees)
    .map(({ employeeId, name }, index) => {
      const id = 'st_' + randomUUID();
      offers.push({ id, employeeId });
      return {
        id,
        title: interactiveLabel(
          name.replace(/[\u0000-\u001f\u007f]/g, ' '),
          24,
        ),
        description: `Employee ${offset + index + 1}`,
      };
    });
  const sections = [{ title: 'Employees', rows }];
  const navigation: typeof rows = [];
  const addPage = (title: string, pageOffset: number) => {
    const id = 'st_' + randomUUID();
    offers.push({ id, offset: pageOffset });
    navigation.push({ id, title, description: 'Browse employees' });
  };
  if (offset > 0) addPage('Previous page', offset - supervisorEmployeePageSize);
  if (hasMore) addPage('Next page', offset + supervisorEmployeePageSize);
  if (navigation.length) sections.push({ title: 'Pages', rows: navigation });
  const list: Extract<DashboardInteractive, { type: 'list' }> = {
    type: 'list',
    body: { text: body },
    action: { button: 'Forward to Employee', sections },
  };
  return { list, selection: { ...selection, offers } };
}
