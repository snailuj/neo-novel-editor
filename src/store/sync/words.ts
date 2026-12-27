// Whether one copy of a file holds words the other lacks, asked before the other replaces it.

const TEXT = /\.(html?|md|txt|bak)$/i;
const textOf = (bytes: Uint8Array | null) => (bytes === null ? '' : Buffer.from(bytes).toString('utf8'));

function stringsIn(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string') into.add(value);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) stringsIn(v, into);
  return into;
}

const parse = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };

const TIME = /^\d{4}-\d\d-\d\d(T[\d:.]+Z?)?$/;

/**
 * For a page: any word that stands more often in `a` than in `b`. For JSON: any string of `a`
 * that is not in `b`, times left out. `prose` counts only JSON strings with a space in them,
 * for two copies whose ids and commit names were made apart; a one-word note then says nothing.
 * Another kind of file cannot be compared: it answers true, or false with `prose`.
 */
export function holdsMore(p: string, a: Uint8Array, b: Uint8Array | null, { prose = false } = {}): boolean {
  if (TEXT.test(p)) {
    const words = (bytes: Uint8Array | null) => textOf(bytes).replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean);
    const there = new Map<string, number>();
    for (const w of words(b)) there.set(w, (there.get(w) ?? 0) + 1);
    return words(a).some((w) => { const n = there.get(w) ?? 0; there.set(w, n - 1); return n <= 0; });
  }
  if (!p.endsWith('.json')) return !prose;
  const there = stringsIn(parse(textOf(b)));
  return [...stringsIn(parse(textOf(a)))].some((v) => !there.has(v) && (prose ? /\S\s+\S/.test(v) : !TIME.test(v)));
}
