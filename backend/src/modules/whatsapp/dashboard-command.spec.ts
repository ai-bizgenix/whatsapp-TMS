import { parseDashboardCommand } from './dashboard-command';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('locked WhatsApp dashboard commands', () => {
  it.each([
    ['ALL TASKS', { kind: 'query', command: 'ALL TASKS', status: 'ALL' }],
    [
      'PENDING TASKS',
      { kind: 'query', command: 'PENDING TASKS', status: 'PENDING' },
    ],
    [
      'COMPLETED TASKS',
      { kind: 'query', command: 'COMPLETED TASKS', status: 'COMPLETED' },
    ],
    ['NEXT', { kind: 'navigation', action: 'NEXT' }],
    ['PREVIOUS', { kind: 'navigation', action: 'PREVIOUS' }],
    ['BACK', { kind: 'navigation', action: 'BACK' }],
    [
      'ALL TASKS 02 DEC 2026',
      {
        kind: 'query',
        command: 'ALL TASKS',
        status: 'ALL',
        date: '2026-12-02',
      },
    ],
  ])('recognizes %s', (input, expected) => {
    expect(parseDashboardCommand(input)).toEqual(expected);
  });

  it.each([' all tasks ', '\tAlL\t TASKS\r\n', 'ALL\n\nTASKS'])(
    'normalizes case and whitespace in %j',
    (input) => {
      expect(parseDashboardCommand(input)).toEqual({
        kind: 'query',
        command: 'ALL TASKS',
        status: 'ALL',
      });
    },
  );

  it('normalizes the date case and spaces, with strict English month abbreviations', () => {
    expect(parseDashboardCommand(' all  tasks\t02\tdec  2026 ')).toEqual({
      kind: 'query',
      command: 'ALL TASKS',
      status: 'ALL',
      date: '2026-12-02',
    });
    expect(parseDashboardCommand('ALL TASKS 29 FEB 2028')).toMatchObject({
      date: '2028-02-29',
    });
  });

  it.each([
    '31 NOV 2026',
    '29 FEB 2026',
    '00 DEC 2026',
    '32 JAN 2026',
    '02 XYZ 2026',
    '02 DEC 0000',
    '2 DEC 2026',
    '02 DECEMBER 2026',
    '2026-12-02',
    '02/12/2026',
    'tomorrow',
    'today',
    '02 DEC 2026 company-id',
    '02 DEC 2026 12:00',
  ])('rejects invalid or inferred date %s', (date) => {
    expect(parseDashboardCommand('ALL TASKS ' + date)).toEqual({
      kind: 'invalid',
      reason: 'INVALID_DATE',
    });
  });

  it.each([
    'NEXT 2',
    'PREVIOUS please',
    'BACK company',
    'PENDING TASKS 02 DEC 2026',
    'COMPLETED TASKS ALL',
  ])('rejects extra arguments in %s', (input) => {
    expect(parseDashboardCommand(input)).toEqual({
      kind: 'invalid',
      reason: 'INVALID_COMMAND',
    });
  });

  it.each([
    '',
    'Hi',
    'ALL',
    'ALL TASK',
    'TASKS',
    'STATUS',
    'TODAY TASKS',
    'show all tasks',
    'please show pending tasks',
    'go back',
    'show next page',
    'tasks for tomorrow',
    'completed my tasks',
  ])('leaves unknown commands and natural language unhandled: %j', (input) => {
    expect(parseDashboardCommand(input)).toEqual({ kind: 'unhandled' });
  });

  it.each([
    'TASK',
    'TASK\nTitle: ALL TASKS',
    ' TASK \r\nDescription: NEXT',
    'TASK\nALL TASKS 02 DEC 2026',
  ])('never claims valid or invalid structured TASK bodies: %j', (input) => {
    expect(parseDashboardCommand(input)).toEqual({ kind: 'unhandled' });
  });
});
