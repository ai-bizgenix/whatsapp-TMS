import { WhatsAppDashboardNavigationService } from './whatsapp-dashboard-navigation.service';
import type {
  DashboardAction,
  DashboardContext,
  DashboardFrame,
  DashboardIdentity,
  DashboardSession,
} from './dashboard-session';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

const ids = {
  companyId: '00000000-0000-4000-8000-000000000001',
  subcategoryId: '00000000-0000-4000-8000-000000000002',
  departmentId: '00000000-0000-4000-8000-000000000003',
  taskId: '00000000-0000-4000-8000-000000000004',
};
type Role = DashboardIdentity['role'];
const hierarchies: Record<Role, DashboardFrame['level'][]> = {
  ADMIN: ['COMPANIES', 'SUBCATEGORIES', 'DEPARTMENTS', 'TASKS', 'DETAIL'],
  SUPERVISOR: ['SECTIONS', 'STATUS', 'TASKS', 'DETAIL'],
  EMPLOYEE: ['SECTIONS', 'STATUS', 'TASKS', 'DETAIL'],
};
function fixture(
  role: Role = 'ADMIN',
  level: DashboardFrame['level'] = 'DETAIL',
) {
  const frames: DashboardFrame[] = hierarchies[role]
    .slice(0, hierarchies[role].indexOf(level) + 1)
    .map((current, index) => ({
      level: current,
      date: '2026-12-01',
      status: role !== 'ADMIN' && index >= 2 ? 'COMPLETED' : 'PENDING',
      view:
        role === 'ADMIN'
          ? 'ALL'
          : index === 0
            ? undefined
            : role === 'SUPERVISOR'
              ? 'MY_TASKS'
              : 'ALL_MY_TASKS',
      page: current === 'TASKS' ? 2 : 1,
      choicePage: 1,
      ...(current === 'TASKS'
        ? {
            pagination: {
              binding: 'a'.repeat(64),
              anchors: [
                null,
                { time: '2026-12-01T12:00:00.000000Z', id: ids.taskId },
              ],
            },
          }
        : {}),
      ...(role === 'ADMIN'
        ? Object.fromEntries(Object.entries(ids).slice(0, index))
        : {
            ...(index === 3 ? { companyId: ids.companyId } : {}),
            ...(current === 'DETAIL' ? { taskId: ids.taskId } : {}),
          }),
    }));
  const context: DashboardContext = {
    ...frames.at(-1),
    trail: frames.slice(0, -1),
  };
  return {
    version: 2,
    expired: false,
    expiresAt: new Date('2099-01-01T00:00:00Z'),
    role,
    authVersion: 1,
    context,
    offers: [],
  } satisfies DashboardSession;
}
function validate(session: unknown, role: Role = 'ADMIN') {
  const validator = WhatsAppDashboardNavigationService.prototype as unknown as {
    validSession(session: unknown, who: Partial<DashboardIdentity>): void;
  };
  validator.validSession(session, { role, authVersion: 1 });
}
function offer(session: DashboardSession, action: DashboardAction, index = 0) {
  session.offers.push({
    token: 'td_' + String(index).padStart(32, 'A'),
    action,
    messageId: 'wamid.offered',
  });
}

describe('persisted dashboard session validation', () => {
  it.each([null, ids.departmentId])(
    'accepts the approved Admin null-subcategory path with department %s',
    (departmentId) => {
      const session = fixture();
      for (const frame of [...session.context.trail, session.context]) {
        if (frame.subcategoryId !== undefined) frame.subcategoryId = null;
        if (frame.departmentId !== undefined) frame.departmentId = departmentId;
      }
      expect(() => validate(session)).not.toThrow();
    },
  );
  it('rejects No department under a categorized parent and rejects null company/task IDs', () => {
    for (const field of ['companyId', 'departmentId', 'taskId'] as const) {
      const session = fixture();
      session.context[field] = null;
      expect(() => validate(session)).toThrow();
    }
    const parent = fixture('ADMIN', 'DEPARTMENTS');
    offer(parent, { type: 'DEPARTMENT', departmentId: null });
    expect(() => validate(parent)).toThrow();
  });
  it.each(
    Object.entries(hierarchies).flatMap(([role, levels]) =>
      levels.map((level) => [role as Role, level] as const),
    ),
  )('accepts the complete %s hierarchy at %s', (role, level) => {
    expect(() => validate(fixture(role, level), role)).not.toThrow();
  });

  it('preserves the task-list page in the trail while detail uses page one', () => {
    const session = fixture();
    expect(session.context.page).toBe(1);
    expect(session.context.trail.at(-1).page).toBe(2);
    expect(() => validate(session)).not.toThrow();
  });

  it('accepts a persisted Date returned by structuredClone across the Jest realm', () => {
    const session = structuredClone(fixture());
    expect(Object.prototype.toString.call(session.expiresAt)).toBe(
      '[object Date]',
    );
    expect(() => validate(session)).not.toThrow();
  });

  it.each([
    undefined,
    null,
    '',
    '2026-02-30',
    '2026-13-01',
    '01-12-2026',
    20261201,
    {},
    [],
  ])('rejects a missing or malformed stored date: %p', (date) => {
    const session = fixture();
    Object.assign(session.context, { date });
    expect(() => validate(session)).toThrow();
  });

  it('rejects a missing ancestor date instead of defaulting it to today', () => {
    const session = fixture();
    delete session.context.trail[0].date;
    expect(() => validate(session)).toThrow();
  });

  it.each([
    ['SUBCATEGORIES', 'companyId'],
    ['DEPARTMENTS', 'companyId'],
    ['DEPARTMENTS', 'subcategoryId'],
    ['TASKS', 'companyId'],
    ['TASKS', 'subcategoryId'],
    ['TASKS', 'departmentId'],
    ['DETAIL', 'companyId'],
    ['DETAIL', 'subcategoryId'],
    ['DETAIL', 'departmentId'],
    ['DETAIL', 'taskId'],
  ] as const)('requires %s context field %s', (level, key) => {
    const session = fixture('ADMIN', level);
    delete session.context[key];
    expect(() => validate(session)).toThrow();
  });

  it.each(['SUPERVISOR', 'EMPLOYEE'] as const)(
    '%s requires company/task fields and forbids Admin hierarchy fields',
    (role) => {
      for (const key of ['companyId', 'taskId'] as const) {
        const session = fixture(role);
        delete session.context[key];
        expect(() => validate(session, role)).toThrow();
      }
      for (const key of ['subcategoryId', 'departmentId'] as const) {
        const session = fixture(role);
        session.context[key] = ids[key];
        expect(() => validate(session, role)).toThrow();
      }
      const status = fixture(role, 'STATUS');
      status.context.companyId = ids.companyId;
      expect(() => validate(status, role)).toThrow();
    },
  );

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, undefined])(
    'rejects invalid pagination/version %p',
    (value) => {
      for (const field of ['page', 'choicePage'] as const) {
        const session = fixture('ADMIN', 'TASKS');
        Object.assign(session.context, { [field]: value });
        expect(() => validate(session)).toThrow();
      }
      const session = fixture();
      Object.assign(session, { version: value });
      expect(() => validate(session)).toThrow();
    },
  );

  it.each([
    (s: DashboardSession) => {
      s.context.status = 'INVALID' as never;
    },
    (s: DashboardSession) => {
      s.context.companyId = 'not-a-uuid';
    },
    (s: DashboardSession) => {
      s.context.view = 'MY_TASKS';
    },
    (s: DashboardSession) => {
      s.context.date = '2026-12-02';
    },
    (s: DashboardSession) => {
      s.context.departmentId = ids.companyId;
    },
    (s: DashboardSession) => {
      s.context.trail.reverse();
    },
    (s: DashboardSession) => {
      s.context.trail.pop();
    },
    (s: DashboardSession) => {
      s.context.trail[0].status = 'ALL';
    },
    (s: DashboardSession) => {
      s.context.trail[1].view = 'ALL_MY_TASKS';
    },
    (s: DashboardSession) => {
      s.context.trail[0].companyId = ids.companyId;
    },
    (s: DashboardSession) => {
      Object.assign(s.context, { unexpectedFilter: 'ALL' });
    },
    (s: DashboardSession) => {
      Object.assign(s, { expiresAt: null });
    },
  ])('rejects inconsistent/malformed stored context case %#', (corrupt) => {
    const session = fixture();
    corrupt(session);
    expect(() => validate(session)).toThrow();
  });

  it.each(['SUPERVISOR', 'EMPLOYEE'] as const)(
    'rejects a %s session with another role’s view',
    (role) => {
      const session = fixture(role, 'STATUS');
      session.context.view =
        role === 'SUPERVISOR' ? 'FROM_ADMIN' : 'ASSIGNED_TASKS';
      expect(() => validate(session, role)).toThrow();
    },
  );

  it.each([
    ['COMPANIES', { type: 'COMPANY', companyId: ids.companyId }],
    [
      'SUBCATEGORIES',
      { type: 'SUBCATEGORY', subcategoryId: ids.subcategoryId },
    ],
    ['DEPARTMENTS', { type: 'DEPARTMENT', departmentId: ids.departmentId }],
    ['TASKS', { type: 'TASK', taskId: ids.taskId }],
  ] as const)('accepts a matching offered selection at %s', (level, action) => {
    const session = fixture('ADMIN', level);
    offer(session, action);
    expect(() => validate(session)).not.toThrow();
  });

  it.each(['SUPERVISOR', 'EMPLOYEE'] as const)(
    'accepts %s section and compound company/status offers',
    (role) => {
      const root = fixture(role, 'SECTIONS');
      offer(root, {
        type: 'SECTION',
        view: role === 'SUPERVISOR' ? 'ASSIGNED_TASKS' : 'FROM_ADMIN',
      });
      expect(() => validate(root, role)).not.toThrow();
      const status = fixture(role, 'STATUS');
      offer(status, {
        type: 'STATUS',
        status: 'PENDING',
      });
      expect(() => validate(status, role)).not.toThrow();
    },
  );

  it.each([
    { type: 'COMPANY', companyId: ids.companyId },
    { type: 'TASK', taskId: 'invalid' },
    { type: 'SECTION', view: 'ALL' },
    { type: 'STATUS', companyId: ids.companyId, status: 'INVALID' },
    { type: 'TASK', taskId: ids.taskId, unexpectedField: ids.companyId },
    { type: 'INVALID' },
    null,
  ])('rejects malformed or wrong-level offers %p', (action) => {
    const session = fixture('ADMIN', 'TASKS');
    offer(session, action as DashboardAction);
    expect(() => validate(session)).toThrow();
  });

  it('rejects duplicate tokens and invalid controls, while accepting valid BACK/PREVIOUS', () => {
    const session = fixture('ADMIN', 'TASKS');
    offer(session, { type: 'BACK' });
    offer(session, { type: 'PREVIOUS' }, 1);
    expect(() => validate(session)).not.toThrow();
    offer(session, { type: 'NEXT' });
    expect(() => validate(session)).toThrow();
    const detail = fixture();
    offer(detail, { type: 'NEXT' });
    expect(() => validate(detail)).toThrow();
    const root = fixture('ADMIN', 'COMPANIES');
    offer(root, { type: 'BACK' });
    expect(() => validate(root)).toThrow();
  });
});
