import type { DatabasePage } from '../core/database-page';
import type { WhatsAppRoutingResult } from './whatsapp-command-router.service';
import type { DashboardTask } from './whatsapp-dashboard.service';
import {
  dashboardTextParts,
  WhatsAppDashboardMessageService,
  type DashboardHierarchyRow,
} from './whatsapp-dashboard-message.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('WhatsApp dashboard presentation', () => {
  const formatter = new WhatsAppDashboardMessageService();
  const context = { date: '2026-12-02', status: 'ALL' as const };
  const counts = { total: 4, pending: 1, inProgress: 2, completed: 1 };
  const company = {
    ...counts,
    companyId: 'internal-company-uuid',
    companyName: 'Company One',
  };
  const row: DashboardHierarchyRow = {
    ...counts,
    id: 'internal-hierarchy-uuid',
    name: 'Store A',
  };
  const task: DashboardTask = {
    id: 'internal-task-uuid',
    referenceId: 'TSK-A12345',
    title: 'Pack sarees',
    description: 'Full task instructions.\nKeep this entire description.',
    companyId: company.companyId,
    companyName: company.companyName,
    subcategoryId: row.id,
    subcategoryName: row.name,
    departmentId: 'internal-department-uuid',
    departmentName: 'Sales',
    status: 'IN_PROGRESS',
    createdAt: new Date('2026-12-01T20:00:00Z'),
    dueDate: new Date('2026-12-02T12:00:00Z'),
    creatorId: 'creator-is-not-assigner',
    originalAssignerId: 'original-is-not-current',
    assignedEmployeeIds: ['internal-employee-uuid'],
    assignments: [
      {
        assignmentId: 'internal-assignment-uuid',
        employeeId: 'internal-employee-uuid',
        employeeName: 'Employee One',
        assignedById: 'actual-assignment-actor',
        assignedByName: 'Actual Supervisor',
        assignedByRole: 'SUPERVISOR',
        status: 'IN_PROGRESS',
      },
    ],
  };

  function root(
    role: 'ADMIN' | 'SUPERVISOR' | 'EMPLOYEE',
  ): Extract<WhatsAppRoutingResult, { kind: 'dashboard' }> {
    const views =
      role === 'ADMIN'
        ? (['ALL'] as const)
        : role === 'SUPERVISOR'
          ? (['MY_TASKS', 'ASSIGNED_TASKS'] as const)
          : (['FROM_ADMIN', 'FROM_SUPERVISOR', 'ALL_MY_TASKS'] as const);
    return {
      kind: 'dashboard',
      command: 'ALL TASKS',
      ...context,
      sender: {
        number: '+919000000001',
        userId: 'internal-user-uuid',
        role,
        memberships: [],
      },
      views: views.map((view) => ({
        view,
        companies: [
          company,
          {
            ...company,
            companyId: 'second-company-uuid',
            companyName: 'Company Two',
          },
        ],
      })),
    };
  }
  function page(items: DashboardTask[] = [task]): DatabasePage<DashboardTask> {
    return { items, total: 12, page: 1, perPage: 5 };
  }
  const text = (parts: string[]) => parts.join('\n');
  const content = (parts: string[]) =>
    parts.map((part) => part.replace(/^\[Part \d+\/\d+\]\n/, '')).join('');

  it('shows the Admin overall multi-company counts and next action without selecting a company', () => {
    const result = text(formatter.routing(root('ADMIN')));
    expect(result).toContain(
      'TMS TASK DASHBOARD\nCreated: 02 DEC 2026 (Asia/Kolkata)',
    );
    expect(result).toContain(
      'OVERALL\nTotal: 8 | Pending: 2 | In progress: 4 | Completed: 2',
    );
    expect(result).toContain('Company One\nTotal: 4');
    expect(result).toContain('Company Two\nTotal: 4');
    expect(result).toContain('Company selection is the next dashboard action.');
    expect(result).not.toContain('internal-');
  });

  it('shows exactly the two Supervisor sections using each supplied authorized dataset', () => {
    const routed = root('SUPERVISOR');
    routed.views[0].companies[0] = {
      ...company,
      total: 2,
      pending: 1,
      inProgress: 1,
      completed: 0,
    };
    routed.views[1].companies = [
      {
        ...company,
        companyName: 'Personally assigned work',
        total: 1,
        pending: 1,
        inProgress: 0,
        completed: 0,
      },
    ];
    const result = text(formatter.routing(routed));
    expect(result.match(/^MY TASKS$/gm)).toHaveLength(1);
    expect(result.match(/^ASSIGNED TASKS$/gm)).toHaveLength(1);
    expect(result).toContain(
      'ASSIGNED TASKS\nTotal: 1 | Pending: 1 | In progress: 0 | Completed: 0',
    );
    expect(result).not.toContain('FROM ADMIN');
    expect(result).not.toContain('FROM SUPERVISOR');
  });

  it('shows exactly the three Employee sections without grouping from creator fields or recalculating page counts', () => {
    const result = text(formatter.routing(root('EMPLOYEE')));
    for (const section of ['FROM ADMIN', 'FROM SUPERVISOR', 'ALL MY TASKS'])
      expect(result.match(new RegExp('^' + section + '$', 'gm'))).toHaveLength(
        1,
      );
    expect(result).not.toContain('creator-is-not-assigner');
    expect(result).not.toContain('ASSIGNED TASKS');
  });

  it('formats company, subcategory and department summaries from query counts', () => {
    expect(text(formatter.company(company, context))).toContain(
      'COMPANY: Company One\n\nTotal: 4',
    );
    expect(
      text(formatter.subcategories(company.companyName, [row], context)),
    ).toContain('SUBCATEGORIES\n\nStore A\nTotal: 4');
    expect(
      text(
        formatter.departments(
          company.companyName,
          row.name,
          [{ ...row, name: 'Sales' }],
          context,
        ),
      ),
    ).toContain('Subcategory: Store A\n\nDEPARTMENTS\n\nSales');
  });

  it('handles empty company and hierarchy results without inventing counts', () => {
    const routed = root('ADMIN');
    routed.views[0].companies = [];
    expect(text(formatter.routing(routed))).toContain(
      'No companies available.',
    );
    expect(text(formatter.subcategories('Company', [], context))).toContain(
      'No subcategories available.',
    );
    expect(
      text(formatter.departments('Company', 'Store', [], context)),
    ).toContain('No departments available.');
  });

  it('shows no assigned tasks and no tasks when authorized counts are zero', () => {
    const routed = root('SUPERVISOR');
    for (const view of routed.views)
      view.companies = [
        { ...company, total: 0, pending: 0, inProgress: 0, completed: 0 },
      ];
    const result = text(formatter.routing(routed));
    expect(result).toContain('No assigned tasks.');
    expect(result).toContain('No tasks found.');
  });

  it.each(['ADMIN', 'SUPERVISOR', 'EMPLOYEE'] as const)(
    'formats a five-task %s list with references and no descriptions or per-row creation dates',
    (role) => {
      const items = Array.from({ length: 5 }, (_, i) => ({
        ...task,
        id: 'internal-' + i,
        referenceId: `TSK-A1234${i}`,
        title: 'Task ' + i,
      }));
      const result = text(
        formatter.taskList(page(items), {
          ...context,
          role,
          view:
            role === 'ADMIN'
              ? 'ALL'
              : role === 'SUPERVISOR'
                ? 'MY_TASKS'
                : 'ALL_MY_TASKS',
        }),
      );
      expect(result.match(/TSK-A1234\d/g)).toHaveLength(5);
      expect(result).toContain('Task 0');
      expect(result).toContain('In progress');
      expect(result).toContain('Due: 02 Dec 2026, 17:30 (Asia/Kolkata)');
      expect(result).toContain('Page 1 of 3 | Total: 12');
      expect(result).not.toContain(task.description);
      expect(result.match(/Created:/g)).toHaveLength(1);
      expect(result).not.toContain('internal-');
      expect(result.includes('Assigned To: Employee One')).toBe(
        role !== 'EMPLOYEE',
      );
    },
  );

  it('rejects an overfull page explicitly instead of silently dropping a task', () => {
    const result = formatter.taskList(
      page(Array.from({ length: 6 }, () => task)),
      { ...context, role: 'ADMIN', view: 'ALL' },
    );
    expect(text(result)).toContain('up to five tasks');
    expect(text(result)).not.toContain(task.referenceId);
  });

  it('formats an empty task page', () => {
    expect(
      text(
        formatter.taskList(
          { ...page([]), total: 0 },
          { ...context, role: 'EMPLOYEE', view: 'ALL_MY_TASKS' },
        ),
      ),
    ).toContain('No tasks found.');
  });

  it('uses the current assignment actor for details, not creator or original assigner', () => {
    const result = text(formatter.taskDetail(task));
    for (const field of [
      'TASK DETAILS | TSK-A12345',
      'Task: Pack sarees',
      'Company: Company One',
      'Subcategory: Store A',
      'Department: Sales',
      'Assigned To: Employee One',
      'Assigned By: Actual Supervisor',
      'Status: In progress',
      'Due: 02 Dec 2026, 17:30 (Asia/Kolkata)',
      task.description,
    ])
      expect(result).toContain(field);
    expect(result).not.toContain(task.creatorId);
    expect(result).not.toContain(task.originalAssignerId);
    expect(result).not.toContain('internal-');
  });

  it('preserves per-person assignment actors on multiple-assignee task details', () => {
    const result = text(
      formatter.taskDetail({
        ...task,
        assignments: [
          ...task.assignments,
          {
            ...task.assignments[0],
            employeeId: 'other',
            employeeName: 'Employee Two',
            assignedById: 'admin',
            assignedByName: 'Actual Admin',
            assignedByRole: 'ADMIN',
          },
        ],
      }),
    );
    expect(result).toContain('Assigned To: Employee One, Employee Two');
    expect(result).toContain(
      'Assigned By: Employee One: Actual Supervisor; Employee Two: Actual Admin',
    );
  });

  it('uses safe missing-field fallbacks and never displays UUIDs as references', () => {
    const result = text(
      formatter.taskDetail({
        ...task,
        referenceId: task.id,
        companyName: undefined,
        subcategoryName: null,
        subcategoryId: null,
        departmentName: undefined,
        departmentId: null,
        assignments: [],
        description: '',
        dueDate: null,
      }),
    );
    for (const field of [
      'Reference unavailable',
      'Company: Unavailable',
      'Subcategory: Not categorized',
      'Department: Not assigned to a department',
      'Assigned To: Unavailable',
      'Assigned By: Unavailable',
      'Due: Unavailable',
      'No description provided.',
    ])
      expect(result).toContain(field);
    expect(result).not.toContain(task.id);
  });

  it.each([
    'NO_COMPANIES',
    'NO_SUBCATEGORIES',
    'NO_DEPARTMENTS',
    'NO_TASKS',
    'NO_ASSIGNED_TASKS',
    'DETAIL_UNAVAILABLE',
    'UNAUTHORIZED',
    'INVALID_CONTEXT',
    'UNAVAILABLE',
  ] as const)('provides a safe %s response', (reason) => {
    const result = formatter.error(reason);
    expect(result[0]).toBeTruthy();
    expect(result[0]).not.toMatch(/SQL|uuid|stack|token/i);
  });

  it('handles routing errors and navigation without inventing navigation state', () => {
    expect(formatter.routing({ kind: 'unhandled' })).toEqual([]);
    expect(
      text(
        formatter.routing({ kind: 'rejected', reason: 'AUTHORIZATION_FAILED' }),
      ),
    ).toContain('do not have access');
    expect(
      text(formatter.routing({ kind: 'invalid', reason: 'INVALID_DATE' })),
    ).toContain('DD MMM YYYY');
    expect(
      text(formatter.routing({ kind: 'invalid', reason: 'INVALID_COMMAND' })),
    ).toContain('Invalid dashboard command');
    expect(text(formatter.taskDetail(null))).toBe('Task details unavailable.');
    expect(
      text(
        formatter.routing({
          kind: 'navigation',
          action: 'NEXT',
          sender: root('ADMIN').sender,
        }),
      ),
    ).toContain('No page has changed.');
  });

  it.each(['PENDING', 'COMPLETED'] as const)(
    'labels the exact %s query filter without changing counts',
    (status) => {
      const routed = { ...root('ADMIN'), status };
      const result = text(formatter.routing(routed));
      expect(result).toContain(
        status === 'PENDING'
          ? 'Filter: Pending + In progress'
          : 'Filter: Completed',
      );
      expect(result).toContain('Total: 8');
    },
  );

  it('preserves oversized full descriptions across numbered parts within 4096 characters', () => {
    const description = 'Full description 🌺\n'.repeat(650);
    const parts = formatter.taskDetail({ ...task, description });
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 4096)).toBe(true);
    expect(content(parts)).toContain(description);
  });

  it.each([4096, 4097, 20000])(
    'splits %s characters deterministically without loss',
    (size) => {
      const input = 'a'.repeat(size - 2) + '🌺';
      const parts = dashboardTextParts(input);
      expect(content(parts)).toBe(input);
      expect(parts).toEqual(dashboardTextParts(input));
      expect(parts.every((part) => part.length <= 4096)).toBe(true);
      expect(parts.every((part) => !/[\uD800-\uDBFF]$/.test(part))).toBe(true);
    },
  );

  it('does not invent zero counts when a summary field is unavailable', () => {
    expect(
      text(formatter.company({ ...company, total: undefined }, context)),
    ).toContain('Counts unavailable.');
  });
});
