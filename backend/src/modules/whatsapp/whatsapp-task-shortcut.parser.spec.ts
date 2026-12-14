import { normalizeShortcutLookup } from './whatsapp-task-shortcut.normalizer';
import { parseTaskShortcut } from './whatsapp-task-shortcut.parser';

const inboundTime = Date.parse('2026-12-05T08:00:00Z');

describe('WhatsApp task shortcut parsing', () => {
  it.each([
    [
      'PSA Amit TASK Pack 200 sarees by 6 PM',
      'PSA',
      'Amit',
      'Pack 200 sarees',
      '2026-12-05T12:30:00.000Z',
    ],
    [
      'PSA Amit Supervisor TASK Pack 200 sarees by 6 PM',
      'PSA',
      'Amit Supervisor',
      'Pack 200 sarees',
      '2026-12-05T12:30:00.000Z',
    ],
    [
      'PSA Production Amit TASK Pack 200 sarees',
      'PSA',
      'Production Amit',
      'Pack 200 sarees',
      null,
    ],
    [
      'PSA Production Supervisor Amit TASK Pack 200 sarees',
      'PSA',
      'Production Supervisor Amit',
      'Pack 200 sarees',
      null,
    ],
    [
      'PDC Rahul TASK Check pending stock by tomorrow 5 PM',
      'PDC',
      'Rahul',
      'Check pending stock',
      '2026-12-06T11:30:00.000Z',
    ],
    [
      'AN Suresh TASK Prepare property agreement by 10 December',
      'AN',
      'Suresh',
      'Prepare property agreement',
      '2026-12-10T18:29:59.000Z',
    ],
    [
      'Amit TASK Pack 200 sarees by 6 PM',
      null,
      'Amit',
      'Pack 200 sarees',
      '2026-12-05T12:30:00.000Z',
    ],
    [
      '  pSa, Quality Control; Amit  Kumar Supervisor  tAsK: Pack  by hand  ',
      'PSA',
      'Quality Control; Amit Kumar Supervisor',
      'Pack  by hand',
      null,
    ],
    [
      'an - Supervisor Quality Control Aditi Rao - task — Keep TASK labels together',
      'AN',
      'Supervisor Quality Control Aditi Rao',
      'Keep TASK labels together',
      null,
    ],
    ['PdC—Rahul TaSk: Check stock', 'PDC', 'Rahul', 'Check stock', null],
    ['ＰＳＡ：Amit ＴＡＳＫ：Check stock', 'PSA', 'Amit', 'Check stock', null],
    [
      'PSA Amit department="Task Processing" role=Employee TASK Check stock',
      'PSA',
      'Amit department="Task Processing" role=Employee',
      'Check stock',
      null,
    ],
    [
      'PSA Amit department = "Production TASK Operations" TASK Pack',
      'PSA',
      'Amit department = "Production TASK Operations"',
      'Pack',
      null,
    ],
    [
      'PSA "Amit TASK Sharma" TASK Pack',
      'PSA',
      '"Amit TASK Sharma"',
      'Pack',
      null,
    ],
    [
      'PSA Amit TASK Pack "TASK" materials',
      'PSA',
      'Amit',
      'Pack "TASK" materials',
      null,
    ],
    [
      'Amit shop=PSA department="Customer Service" TASK Check stock',
      null,
      'Amit shop=PSA department="Customer Service"',
      'Check stock',
      null,
    ],
  ])('parses %s', (body, code, recipient, title, dueAt) => {
    expect(parseTaskShortcut(body, inboundTime)).toMatchObject({
      kind: 'PARSED',
      code,
      recipient,
      title,
      dueAt,
      dueDisplay: dueAt ? expect.stringMatching(/ (AM|PM)$/u) : null,
      isImportant: false,
    });
  });

  it('strips the explicit Important marker before parsing the title and deadline', () => {
    expect(
      parseTaskShortcut(
        'PSA Amit TASK: [iMportant] Pack 200 sarees by 6 PM',
        inboundTime,
      ),
    ).toMatchObject({
      kind: 'PARSED',
      code: 'PSA',
      recipient: 'Amit',
      title: 'Pack 200 sarees',
      dueAt: '2026-12-05T12:30:00.000Z',
      isImportant: true,
    });
  });

  it.each([
    'Important stock for tonight',
    'Review [Important] stock',
    '[Important]Stock',
  ])('preserves %j as ordinary title text', (title) => {
    expect(
      parseTaskShortcut(`PSA Amit TASK ${title}`, inboundTime),
    ).toMatchObject({
      kind: 'PARSED',
      title,
      isImportant: false,
    });
  });

  it.each([
    'Amit Pack sarees',
    'PSA Amit TASKS Pack sarees',
    'PSA Amit TASKING Pack sarees',
    'PSA Amit RETASK Pack sarees',
    'PSA Amit sub-task Pack sarees',
    'PSA Amit TASK_1 Pack sarees',
    'TASK\nTitle: Pack sarees',
    'ALL TASKS',
    'PSA TASK Pack sarees',
    'PSA Amit TASK Check\u0000 stock',
    `PSA Amit TASK ${'x'.repeat(256)}`,
  ])('rejects invalid shortcut syntax in %j', (body) => {
    expect(parseTaskShortcut(body, inboundTime).kind).toBe('INVALID_COMMAND');
  });

  it.each([
    'PSA Amit TASK',
    'PSA Amit TASK :   ',
    'PSA Amit TASK by 6 PM',
    'PSA Amit TASK [Important]',
  ])('requires a title in %j', (body) => {
    expect(parseTaskShortcut(body, inboundTime).kind).toBe('MISSING_TASK_TEXT');
  });

  it('propagates deadline clarification without exposing the given text', () => {
    expect(parseTaskShortcut('PSA Amit TASK Pack by 6', inboundTime)).toEqual({
      kind: 'INVALID_DEADLINE',
      reason: expect.stringContaining('Use a deadline'),
    });
  });
});

describe('WhatsApp task shortcut normalization', () => {
  it.each([
    ['  Asha\u00a0 Rao  ', 'asha rao'],
    ['  Mu\u0301nia  O’Neil  ', "múnia o'neil"],
    ['  जनार्दन  शिंदे  ', 'जनार्दन शिंदे'],
    ['  Ａｍｉｔ— Quality   Control  ', 'amit quality control'],
    ['Anne‑Marie', 'anne-marie'],
  ])(
    'normalizes lookup text %j without dropping significant characters',
    (input, expected) => {
      expect(normalizeShortcutLookup(input)).toBe(expected);
    },
  );
});
