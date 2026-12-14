import { parseShortcutDeadline } from './whatsapp-task-shortcut.deadline';
import { normalizeShortcutLookup } from './whatsapp-task-shortcut.normalizer';
import type { ShortcutCode } from './whatsapp-task-shortcut.types';

type ParsedShortcut =
  | {
      kind: 'PARSED';
      code: ShortcutCode | null;
      recipient: string;
      title: string;
      dueAt: string | null;
      dueDisplay: string | null;
      isImportant: boolean;
    }
  | {
      kind: 'INVALID_COMMAND' | 'MISSING_TASK_TEXT' | 'INVALID_DEADLINE';
      reason: string;
    };

const codes: readonly ShortcutCode[] = ['AN', 'PSA', 'PDC'];
const separators = /^[\s,;:|–—，；：｜]+|[\s,;:|–—，；：｜]+$/gu;

function taskKeyword(body: string) {
  // Quoted names and qualifier values can contain the literal word TASK.
  const tokens =
    /"[^"\r\n]*"|(^|[\s,;:|–—，；：｜])[TＴ][AＡ][SＳ][KＫ](?=$|[\s,;:|–—，；：｜])/giu;
  for (const token of body.matchAll(tokens)) {
    if (token[1] !== undefined) return token;
  }
}

export function hasTaskShortcutMarker(body: string): boolean {
  const keyword = taskKeyword(body);
  return !!keyword && /\p{L}/u.test(body.slice(0, keyword.index));
}

export function parseTaskShortcut(
  body: string,
  timestamp?: number,
): ParsedShortcut {
  if (
    typeof body !== 'string' ||
    body.length > 4096 ||
    body.includes('\u0000')
  ) {
    return {
      kind: 'INVALID_COMMAND',
      reason: 'Check the shortcut text and length.',
    };
  }

  // The first standalone TASK separates the recipient phrase from the title.
  const keyword = taskKeyword(body);
  if (!keyword) {
    return {
      kind: 'INVALID_COMMAND',
      reason: 'Put TASK between the recipient and task text.',
    };
  }
  const prefix = body.slice(0, keyword.index).replace(separators, '');
  const firstWord = /^[^\s,;:|–—，；：｜]+/u.exec(prefix)?.[0] ?? '';
  const code =
    codes.find(
      (value) => value === normalizeShortcutLookup(firstWord).toUpperCase(),
    ) ?? null;
  const recipient = (code ? prefix.slice(firstWord.length) : prefix)
    .replace(separators, '')
    .replace(/^-\s+/u, '')
    .replace(/\s+-$/u, '')
    .replace(/\s+/gu, ' ');
  if (!/\p{L}/u.test(recipient)) {
    return {
      kind: 'INVALID_COMMAND',
      reason: 'Enter the recipient name before TASK.',
    };
  }

  const taskText = body
    .slice(keyword.index + keyword[0].length)
    .replace(/^[\s,;:|–—，；：｜]+/u, '')
    .replace(/^-(?:\s+|$)/u, '')
    .trimEnd();
  const importantMarker = /^\[important\](?:$|[\s,;:|–—，；：｜]+)/iu.exec(
    taskText,
  );
  const parsed = parseShortcutDeadline(
    taskText.slice(importantMarker?.[0].length ?? 0),
    timestamp,
  );
  if (parsed.kind !== 'PARSED') return parsed;
  if (!parsed.title) {
    return { kind: 'MISSING_TASK_TEXT', reason: 'Enter task text after TASK.' };
  }
  if (parsed.title.length > 255) {
    return {
      kind: 'INVALID_COMMAND',
      reason: 'Task text must be 255 characters or fewer.',
    };
  }
  return { ...parsed, code, recipient, isImportant: importantMarker !== null };
}
