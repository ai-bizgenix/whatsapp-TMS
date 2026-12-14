import {
  matchExactShortcutAssignees,
  matchShortcutAssignees,
} from './whatsapp-task-shortcut.assignee-resolver';
import type {
  ShortcutPlacement,
  ShortcutRosterRow,
} from './whatsapp-task-shortcut.types';

const production: ShortcutPlacement = {
  companyId: '10000000-0000-4000-a000-000000000001',
  companyCode: 'PARAS SAREE ART',
  code: 'PSA',
  shopId: '20000000-0000-4000-a000-000000000001',
  shopCode: 'PSA',
  departmentId: '30000000-0000-4000-a000-000000000001',
  departmentName: 'Production',
};

const stock: ShortcutPlacement = {
  ...production,
  departmentId: '30000000-0000-4000-a000-000000000002',
  departmentName: 'Stock',
};

const pdc: ShortcutPlacement = {
  ...production,
  code: 'PDC',
  shopCode: 'PDC',
  shopId: '20000000-0000-4000-a000-000000000002',
};

function employee(
  suffix: number,
  employeeName: string,
  placement = production,
): ShortcutRosterRow {
  return {
    employeeId: `40000000-0000-4000-a000-${String(suffix).padStart(12, '0')}`,
    employeeName,
    employeeRole: 'EMPLOYEE',
    placement,
  };
}

describe('WhatsApp task shortcut assignee matching', () => {
  it('finds a normalized full-name match and carries the employee UUID and placement', () => {
    const exact = employee(1, 'Amit Sharma');
    expect(matchShortcutAssignees('  AMIT   SHARMA  ', [exact], true)).toEqual({
      kind: 'EXACT_SINGLE',
      matchMethod: 'EXACT',
      candidates: [
        {
          employeeId: exact.employeeId,
          employeeName: exact.employeeName,
          employeeRole: 'EMPLOYEE',
          placements: [production],
          score: null,
        },
      ],
    });
  });

  it('matches a whole given-name token for multiple people in stable name and UUID order', () => {
    const first = employee(1, 'Amit Sharma');
    const second = employee(2, 'Amit Sharma');
    const third = employee(3, 'Amit Verma');
    const rows = [
      third,
      second,
      employee(4, 'Amitabh'),
      employee(5, 'Dev Amit'),
      first,
    ];
    const result = matchExactShortcutAssignees('amit', rows);

    expect(result).toMatchObject({
      kind: 'EXACT_MULTIPLE',
      matchMethod: 'EXACT',
      candidates: [first, second, third].map(({ employeeId }) => ({
        employeeId,
      })),
    });
    expect(matchExactShortcutAssignees('amit', [...rows].reverse())).toEqual(
      result,
    );
  });

  it('excludes fuzzy candidates whenever any exact candidate exists', () => {
    const exact = employee(1, 'Rahul Shah');
    const close = employee(2, 'Rahull Desai');
    expect(matchShortcutAssignees('Rahul', [close, exact], true)).toMatchObject(
      {
        kind: 'EXACT_SINGLE',
        candidates: [{ employeeId: exact.employeeId }],
      },
    );
    expect(matchExactShortcutAssignees('Rahul', [close])).toBeUndefined();
  });

  it('resolves a single reliable fuzzy match with a score and stable placement', () => {
    const match = employee(1, 'Amit Sharma');
    expect(
      matchShortcutAssignees('Amitt', [employee(2, 'Vijay'), match], true),
    ).toMatchObject({
      kind: 'FUZZY_SINGLE',
      matchMethod: 'FUZZY',
      candidates: [
        { employeeId: match.employeeId, placements: [production], score: 0.8 },
      ],
    });
  });

  it('scores an adjacent transposition as one edit across a full name', () => {
    expect(
      matchShortcutAssignees(
        'Rahul Malohtra',
        [employee(1, 'Rahul Malhotra')],
        true,
      ),
    ).toMatchObject({
      kind: 'FUZZY_SINGLE',
      candidates: [{ score: 1 - 1 / 14 }],
    });
  });

  it('returns all above-threshold fuzzy candidates in descending score order', () => {
    const strongest = employee(1, 'Johnathon Smith');
    const runnerUp = employee(2, 'Jonathan Jones');
    expect(
      matchShortcutAssignees('Jonathon', [runnerUp, strongest], true),
    ).toMatchObject({
      kind: 'FUZZY_MULTIPLE',
      matchMethod: 'FUZZY',
      candidates: [
        { employeeId: strongest.employeeId, score: 1 - 1 / 9 },
        { employeeId: runnerUp.employeeId, score: 1 - 1 / 8 },
      ],
    });
  });

  it('respects a configurable threshold and rejects weak or short one-person matches', () => {
    const rows = [employee(1, 'Amit Sharma')];
    expect(
      matchShortcutAssignees('Amitt', rows, true, { threshold: 0.9 }).kind,
    ).toBe('NO_MATCH');
    expect(
      matchShortcutAssignees('Amxz', rows, true, { threshold: 0.7 }).kind,
    ).toBe('NO_MATCH');
    expect(
      matchShortcutAssignees('Ami', rows, true, { threshold: 0.7 }).kind,
    ).toBe('NO_MATCH');
  });

  it('holds a below-threshold near tie for clarification', () => {
    const strongest = employee(1, 'Johnathon Smith');
    const runnerUp = employee(2, 'Jonathan Jones');
    const rows = [runnerUp, strongest];
    expect(
      matchShortcutAssignees('Jonathon', rows, true, { threshold: 0.88 }),
    ).toMatchObject({
      kind: 'AMBIGUOUS_MATCH',
      matchMethod: 'FUZZY',
      candidates: [
        { employeeId: strongest.employeeId },
        { employeeId: runnerUp.employeeId },
      ],
    });
    expect(
      matchShortcutAssignees('Jonathon', rows, true, {
        threshold: 0.88,
        nearTieMargin: 0.01,
      }).kind,
    ).toBe('FUZZY_SINGLE');
  });

  it.each(['Amit', 'Amitt'])(
    'rejects matching %s from an incomplete roster',
    (name) => {
      expect(
        matchShortcutAssignees(name, [employee(1, 'Amit Sharma')], false).kind,
      ).toBe('INCOMPLETE_ROSTER');
    },
  );

  it('uses one person and one placement for duplicate SQL rows', () => {
    const row = employee(1, 'Amit Sharma');
    expect(
      matchShortcutAssignees(
        'Amit',
        [row, { ...row, placement: { ...production } }],
        true,
      ),
    ).toMatchObject({
      kind: 'EXACT_SINGLE',
      candidates: [{ employeeId: row.employeeId, placements: [production] }],
    });
  });

  it.each([
    ['Amit', 'EXACT'],
    ['Amitt', 'FUZZY'],
  ])(
    'retains alternate shop and department placements for %s',
    (name, matchMethod) => {
      const row = employee(1, 'Amit Sharma');
      expect(
        matchShortcutAssignees(
          name,
          [row, { ...row, placement: stock }, { ...row, placement: pdc }],
          true,
        ),
      ).toMatchObject({
        kind: 'AMBIGUOUS_PLACEMENT',
        matchMethod,
        candidates: [
          { employeeId: row.employeeId, placements: [pdc, production, stock] },
        ],
      });
    },
  );

  it('requests a placement clarification if one of several exact people has multiple placements', () => {
    const row = employee(1, 'Amit Sharma');
    const other = employee(2, 'Amit Verma');
    expect(
      matchShortcutAssignees(
        'Amit',
        [other, { ...row, placement: stock }, row],
        true,
      ),
    ).toMatchObject({
      kind: 'AMBIGUOUS_PLACEMENT',
      matchMethod: 'EXACT',
      candidates: [
        { employeeId: row.employeeId, placements: [production, stock] },
        { employeeId: other.employeeId, placements: [production] },
      ],
    });
  });
});
