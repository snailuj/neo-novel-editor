// Whether a local file holds words the server's copy of it lacks, asked before that copy replaces it.

const TEXT = /\.(html?|md|txt|bak)$/i;
const textOf = (bytes: Uint8Array | null) => (bytes === null ? '' : Buffer.from(bytes).toString('utf8'));

function stringsIn(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string') into.add(value);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) stringsIn(v, into);
  return into;
}

const parse = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };

/**
 * For a page: any word that stands more often here than there. For JSON: any string with a space
 * in it that is not there. Ids, times and commit names are made anew on the server, so a string
 * without a space (a one-word note among them) says nothing. Other files are not read.
 */
export function lacksWords(p: string, local: Uint8Array, server: Uint8Array | null): boolean {
  if (TEXT.test(p)) {
    const words = (bytes: Uint8Array | null) => textOf(bytes).replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean);
    const there = new Map<string, number>();
    for (const w of words(server)) there.set(w, (there.get(w) ?? 0) + 1);
    return words(local).some((w) => { const n = there.get(w) ?? 0; there.set(w, n - 1); return n <= 0; });
  }
  if (!p.endsWith('.json')) return false;
  const there = stringsIn(parse(textOf(server)));
  return [...stringsIn(parse(textOf(local)))].some((v) => /\S\s+\S/.test(v) && !there.has(v));
}
