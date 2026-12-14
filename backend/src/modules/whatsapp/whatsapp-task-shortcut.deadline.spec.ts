import { parseShortcutDeadline } from './whatsapp-task-shortcut.deadline';

const messageTime = Date.parse('2026-12-05T08:00:00Z');

describe('WhatsApp task shortcut deadlines', () => {
  it.each([
    ['Pack by 6 PM', '2026-12-05T12:30:00.000Z', '5 Dec 2026, 6:00 PM'],
    ['Pack by: 6 PM', '2026-12-05T12:30:00.000Z', '5 Dec 2026, 6:00 PM'],
    [
      'Pack by tomorrow 5 PM',
      '2026-12-06T11:30:00.000Z',
      '6 Dec 2026, 5:00 PM',
    ],
    [
      'Pack by 10 December',
      '2026-12-10T18:29:59.000Z',
      '10 Dec 2026, 11:59 PM',
    ],
    [
      'Pack by 10 Dec 2027 5:15 p.m.',
      '2027-12-10T11:45:00.000Z',
      '10 Dec 2027, 5:15 PM',
    ],
    [
      'Pack by tomorrow 12 AM',
      '2026-12-05T18:30:00.000Z',
      '6 Dec 2026, 12:00 AM',
    ],
    [
      'Pack by tomorrow 12 PM',
      '2026-12-06T06:30:00.000Z',
      '6 Dec 2026, 12:00 PM',
    ],
    [
      'Pack by ２９ February 2028',
      '2028-02-29T18:29:59.000Z',
      '29 Feb 2028, 11:59 PM',
    ],
    ['Pack by 1 January', '2027-01-01T18:29:59.000Z', '1 Jan 2027, 11:59 PM'],
  ])(
    'parses %s using the inbound instant in India',
    (text, dueAt, dueDisplay) => {
      expect(parseShortcutDeadline(text, messageTime)).toMatchObject({
        kind: 'PARSED',
        title: 'Pack',
        dueAt,
        dueDisplay,
      });
    },
  );

  it('uses the India calendar day when UTC still shows the previous year', () => {
    const inbound = Date.parse('2026-12-31T19:00:00Z');
    expect(parseShortcutDeadline('Pack by 6 PM', inbound)).toMatchObject({
      dueAt: '2027-01-01T12:30:00.000Z',
      dueDisplay: expect.stringContaining('1 Jan 2027'),
    });
  });

  it('advances tomorrow across the local year boundary', () => {
    const inbound = Date.parse('2026-12-31T17:00:00Z');
    expect(
      parseShortcutDeadline('Pack by tomorrow 5 PM', inbound),
    ).toMatchObject({
      dueAt: '2027-01-01T11:30:00.000Z',
    });
  });

  it.each([
    'Pack',
    'Pack  by hand',
    'Sort worksheets by 5 groups',
    'Walk by the stock room',
    'Put the by-law on one page',
    'Sort orders by this label',
    "Group entries by tomorrow's orders",
    'Sort receipts by month',
    'Group calls by morning and evening shifts',
    'Shift the schedule by 6 hours',
    'Increase the quantity by 5.5 percent',
    'Divide the work by 2-3 people',
    'Staff it by 6 people',
    'Group by: department',
  ])('keeps ordinary wording and a nullable deadline for %j', (title) => {
    expect(parseShortcutDeadline(title, messageTime)).toEqual({
      kind: 'PARSED',
      title,
      dueAt: null,
      dueDisplay: null,
    });
  });

  it('preserves an earlier ordinary by phrase before a deadline', () => {
    expect(
      parseShortcutDeadline('Pack  by hand by 6 PM', messageTime),
    ).toMatchObject({
      title: 'Pack  by hand',
      dueAt: '2026-12-05T12:30:00.000Z',
    });
  });

  it.each([
    'Pack by 6',
    'Pack by 6:15',
    'Pack by 13 PM',
    'Pack by 6:61 PM',
    'Pack by 31 April',
    'Pack by 29 February 2027',
    'Pack by 5/12/2026',
    'Pack by 2 PM or by 6 PM',
    'Pack by 6 PM or 7 PM',
    'Pack by tomorrow 5',
    'Pack by next Friday',
    'Pack by Dec 10',
    'Pack by 6-ish',
    'Pack by 10 Decembe',
    'Pack by 10 Decembar',
    'Pack by 10 Decmeber',
    'Pack by 10 Dcembr 2026',
    'Pack by',
  ])(
    'requests clarification for malformed or ambiguous deadline %j',
    (text) => {
      expect(parseShortcutDeadline(text, messageTime).kind).toBe(
        'INVALID_DEADLINE',
      );
    },
  );

  it.each([
    'Pack by 1 PM',
    'Pack by 1:30 PM',
    'Pack by 4 Dec 2026',
    'Pack by 5 Dec 1 PM',
  ])('rejects deadlines at or before the message time for %j', (text) => {
    expect(parseShortcutDeadline(text, messageTime)).toMatchObject({
      kind: 'INVALID_DEADLINE',
      reason: 'Choose a deadline after the message time.',
    });
  });
});
