export type DashboardInteractive =
  | {
      type: 'list';
      body: { text: string };
      action: {
        button: string;
        sections: {
          title: string;
          rows: { id: string; title: string; description?: string }[];
        }[];
      };
    }
  | {
      type: 'button';
      body: { text: string };
      action: {
        buttons: { type: 'reply'; reply: { id: string; title: string } }[];
      };
    };

const text = (value: unknown, max: number) =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= max &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);

// Current Meta Cloud API list/reply-button shapes, without optional headers/footers.
export function validDashboardInteractive(
  input: DashboardInteractive,
): boolean {
  if (!input || !text(input.body?.text, input.type === 'list' ? 4096 : 1024))
    return false;
  if (input.type === 'list') {
    const sections = input.action?.sections;
    if (
      !text(input.action?.button, 20) ||
      !Array.isArray(sections) ||
      !sections.length ||
      sections.length > 10
    )
      return false;
    if (
      sections.some(
        (s) =>
          !s || !text(s.title, 24) || !Array.isArray(s.rows) || !s.rows.length,
      )
    )
      return false;
    const rows = sections.flatMap((s) => s.rows);
    return (
      rows.length <= 10 &&
      rows.every(
        (r) =>
          r &&
          text(r.id, 200) &&
          text(r.title, 24) &&
          (r.description === undefined || text(r.description, 72)),
      ) &&
      new Set(rows.map((r) => r.id)).size === rows.length
    );
  }
  if (input.type === 'button') {
    const buttons = input.action?.buttons;
    return (
      Array.isArray(buttons) &&
      buttons.length >= 1 &&
      buttons.length <= 3 &&
      buttons.every(
        (b) =>
          b &&
          b.type === 'reply' &&
          text(b.reply?.id, 256) &&
          text(b.reply?.title, 20) &&
          !/[*_~`]/.test(b.reply.title),
      ) &&
      new Set(buttons.map((b) => b.reply?.id)).size === buttons.length &&
      new Set(buttons.map((b) => b.reply?.title)).size === buttons.length
    );
  }
  return false;
}

export function interactiveLabel(value: string, max: number) {
  const clean = value.replace(/\s+/g, ' ').trim() || 'Unavailable';
  if (clean.length <= max) return clean;
  let end = max - 1;
  if (/[\uD800-\uDBFF]/.test(clean[end - 1])) end--;
  return clean.slice(0, end) + '…';
}
