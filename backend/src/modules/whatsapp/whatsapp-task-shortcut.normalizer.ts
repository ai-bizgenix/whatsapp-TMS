export function normalizeShortcutLookup(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[’‘ʼ]/gu, "'")
    .replace(/[‐‑]/gu, '-')
    .replace(/[,:;|–—]/gu, ' ')
    .replace(/\s+-\s+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase();
}
