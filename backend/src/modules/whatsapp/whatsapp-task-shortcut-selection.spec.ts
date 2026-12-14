import { validDashboardInteractive } from './dashboard-interactive';
import {
  pendingShortcutContext,
  readShortcutContext,
  shortcutMenu,
  shortcutSelectionLifetime,
} from './whatsapp-task-shortcut-selection';
import type {
  ShortcutCandidate,
  ShortcutPlacement,
  ShortcutResolution,
} from './whatsapp-task-shortcut.types';

describe('WhatsApp shortcut selection rendering and context', () => {
  function uuid(index: number) {
    return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  }

  const placement: ShortcutPlacement = {
    companyId: uuid(100),
    companyCode: 'Paras Saree Art',
    code: 'PSA',
    shopId: uuid(101),
    shopCode: 'PSA',
    departmentId: uuid(102),
    departmentName: 'Production',
  };

  function candidate(
    index: number,
    employeeName: string,
    departmentName?: string,
  ): ShortcutCandidate {
    return {
      employeeId: uuid(index),
      employeeName,
      employeeRole: 'EMPLOYEE',
      placements: [
        departmentName === undefined
          ? placement
          : {
              ...placement,
              departmentId: uuid(index + 300),
              departmentName,
            },
      ],
      score: null,
    };
  }

  function result(
    role: ShortcutResolution['actor']['role'],
    candidates: ShortcutCandidate[],
  ): ShortcutResolution {
    return {
      kind: 'EXACT_MULTIPLE',
      matchMethod: 'EXACT',
      actor: { userId: uuid(200), role, authVersion: 1 },
      nameQuery: 'Amit',
      title: 'Pack 200 sarees',
      dueAt: null,
      dueDisplay: null,
      isImportant: false,
      candidates,
    };
  }

  const masks = new Map([
    [uuid(1), '+91 XXXXX 12345'],
    [uuid(2), '+91 XXXXX 67890'],
  ]);

  it('builds the Admin body, rows and UUID offers from the same ordered candidates', () => {
    const selected = result('ADMIN', [
      candidate(2, 'Amit Sharma'),
      candidate(1, 'Amit More', 'Quality Control'),
    ]);
    const menu = shortcutMenu(selected, masks);
    expect(menu).toBeDefined();
    const { list, offers } = menu!;
    const rows = list.action.sections.flatMap((section) => section.rows);
    expect(offers.map(({ employeeId }) => employeeId)).toEqual([
      uuid(2),
      uuid(1),
    ]);
    expect(rows).toEqual(
      offers.map(({ id, title, description }) => ({ id, title, description })),
    );
    expect(list.body.text.split('\n').slice(2)).toEqual([
      'Amit Sharma · PSA · Production',
      'Amit More · PSA · Quality Control',
    ]);
    expect(rows.every(({ id }) => /^tsc_[a-f\d-]{36}$/.test(id))).toBe(true);
    expect(new Set(rows.map(({ id }) => id)).size).toBe(rows.length);
    for (const { employeeId } of selected.candidates)
      expect(JSON.stringify(list)).not.toContain(employeeId);
    expect(validDashboardInteractive(list)).toBe(true);
  });

  it('uses the mask keyed by UUID for Supervisor rows even when the names are identical', () => {
    const menu = shortcutMenu(
      result('SUPERVISOR', [
        candidate(2, 'Amit Sharma'),
        candidate(1, 'Amit Sharma'),
      ]),
      masks,
    );
    expect(menu?.list.body.text.split('\n').slice(2)).toEqual([
      'Amit Sharma · +91 XXXXX 67890',
      'Amit Sharma · +91 XXXXX 12345',
    ]);
    expect(menu?.list.action.sections[0].rows).toEqual([
      {
        id: menu?.offers[0].id,
        title: 'Amit Sharma',
        description: masks.get(uuid(2)),
      },
      {
        id: menu?.offers[1].id,
        title: 'Amit Sharma',
        description: masks.get(uuid(1)),
      },
    ]);
  });

  it('requires refinement for an incomplete set of masks or indistinguishable labels', () => {
    const sameName = [
      candidate(1, 'Ａmit Sharma'),
      candidate(2, 'Amit\t Sharma'),
    ];
    expect(shortcutMenu(result('ADMIN', sameName), masks)).toBeUndefined();
    expect(
      shortcutMenu(
        result('SUPERVISOR', sameName),
        new Map([[uuid(1), '+91 XXXXX 12345']]),
      ),
    ).toBeUndefined();
    expect(
      shortcutMenu(
        result('SUPERVISOR', sameName),
        new Map([
          [uuid(1), '+91 XXXXX 12345'],
          [uuid(2), '+91 XXXXX 12345'],
        ]),
      ),
    ).toBeUndefined();
  });

  it('does not render a raw phone passed as a mask or included in a label', () => {
    const candidates = [
      candidate(1, 'Amit +91 (90000) 01527', 'Production 90000-01527'),
      candidate(2, 'Amit More'),
    ];
    const unmasked = '+919000001527';
    expect(
      shortcutMenu(
        result('SUPERVISOR', candidates),
        new Map([
          [uuid(1), unmasked],
          [uuid(2), '+91 XXXXX 67890'],
        ]),
      ),
    ).toBeUndefined();
    const menu = shortcutMenu(result('ADMIN', candidates), masks);
    expect(menu?.list.body.text).toContain(
      'Amit [number hidden] · PSA · Production [number hidden]',
    );
    expect(JSON.stringify(menu?.list)).not.toContain('90000');
  });

  it('requires refinement if the same employee appears with different placements', () => {
    expect(
      shortcutMenu(
        result('ADMIN', [
          candidate(1, 'Amit Sharma'),
          candidate(1, 'Amit Sharma', 'Quality Control'),
        ]),
        masks,
      ),
    ).toBeUndefined();
  });

  it('renders all ten allowed candidates and refuses an eleventh candidate', () => {
    const candidates = Array.from({ length: 11 }, (_, index) =>
      candidate(index + 1, `Amit ${index + 1}`),
    );
    const menu = shortcutMenu(result('ADMIN', candidates.slice(0, 10)), masks);
    expect(menu?.offers).toHaveLength(10);
    expect(menu?.list.action.sections[0].rows).toHaveLength(10);
    expect(shortcutMenu(result('ADMIN', candidates), masks)).toBeUndefined();
  });

  it('refines on an overlong title or department field instead of truncating candidate labels', () => {
    expect(
      shortcutMenu(
        result('ADMIN', [
          candidate(1, 'Ab'.repeat(12), 'c'.repeat(66)),
          candidate(2, 'Amit More'),
        ]),
        masks,
      ),
    ).toBeDefined();
    expect(
      shortcutMenu(
        result('ADMIN', [
          candidate(1, 'a'.repeat(25)),
          candidate(2, 'Amit More'),
        ]),
        masks,
      ),
    ).toBeUndefined();
    expect(
      shortcutMenu(
        result('ADMIN', [
          candidate(1, 'Amit Sharma', 'c'.repeat(67)),
          candidate(2, 'Amit More'),
        ]),
        masks,
      ),
    ).toBeUndefined();
  });

  it('persists the versioned draft, bound actor, offers, expiry and consumption marker', () => {
    const selected = result('ADMIN', [
      candidate(1, 'Amit Sharma'),
      candidate(2, 'Amit More'),
    ]);
    const { offers } = shortcutMenu(selected, masks)!;
    const createdAt = Date.parse('2026-12-01T10:00:00Z');
    const oldDraft = { title: selected.title, dueAt: null, dueDisplay: null };
    const draft = { ...oldDraft, isImportant: true };
    const actor = { ...selected.actor, employeeId: null };
    const context = pendingShortcutContext(actor, draft, offers, createdAt);
    expect(context).toEqual({
      purpose: 'TASK_SHORTCUT_COMMAND',
      version: 1,
      actor,
      draft,
      offers,
      createdAt,
      expiresAt: createdAt + shortcutSelectionLifetime,
      status: 'PENDING',
    });
    expect(readShortcutContext(JSON.parse(JSON.stringify(context)))).toEqual(
      context,
    );
    expect(readShortcutContext({ ...context, draft: oldDraft })?.draft).toEqual(
      {
        ...oldDraft,
        isImportant: false,
      },
    );
    expect(
      readShortcutContext({
        ...context,
        draft: { ...oldDraft, isImportant: 'true' },
      }),
    ).toBeUndefined();
    expect(
      readShortcutContext({ ...context, status: 'CONSUMED' })?.status,
    ).toBe('CONSUMED');
    expect(
      readShortcutContext({ ...context, expiresAt: context.expiresAt + 1 }),
    ).toBeUndefined();
    expect(
      readShortcutContext({ ...context, offers: [offers[0], offers[0]] }),
    ).toBeUndefined();
  });
});
