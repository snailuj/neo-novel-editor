// The entries a device threw away from Darlings. Once every device has synced none of them may be
// back, unless an undo or a redo on another device put it back, or another device had changed it
// into something else than what was thrown away.
import type { Files } from './oracle.ts';

/** An entry as a list holds it: `key` says which one it is. */
export interface Item { key: string; text: string }

export interface Thrown {
  /** Of each entry thrown away: its text then, and who did it. */
  gone: Map<string, { texts: Set<string>; by: Set<string> }>;
  /** Who changed each entry since the last settle, and who put it back. */
  changed: Map<string, Set<string>>;
  back: Map<string, Set<string>>;
}
export const newThrown = (): Thrown => ({ gone: new Map(), changed: new Map(), back: new Map() });

const entryAt = (p: string, key: string) => `${p} ${key}`;
const mark = (map: Map<string, Set<string>>, at: string, who: string) => map.set(at, (map.get(at) ?? new Set()).add(who));

/** `who` has the list `p` on its disk with `after` in place of `before`, which is what it had read or written there last. */
export function listWritten(thrown: Thrown, p: string, who: string, before: Item[], after: Item[]): void {
  const now = new Map(after.map(({ key, text }) => [key, text]));
  for (const { key, text } of before) {
    const at = entryAt(p, key);
    if (now.has(key)) { if (now.get(key) !== text) mark(thrown.changed, at, who); continue; }
    const { texts, by } = thrown.gone.get(at) ?? { texts: new Set(), by: new Set() };
    thrown.gone.set(at, { texts: texts.add(text), by: by.add(who) });
    thrown.back.get(at)?.delete(who);
  }
}

/** An undo or a redo of `who` put these back in the list `p`. */
export function putBackIn(thrown: Thrown, p: string, who: string, keys: string[]): void {
  for (const key of keys) {
    const at = entryAt(p, key);
    mark(thrown.back, at, who);
    const was = thrown.gone.get(at);
    was?.by.delete(who);
    if (was && !was.by.size) thrown.gone.delete(at);
  }
}

/** All devices have synced: what is back in `server` by nobody's doing. Each is told of once. */
export function thrownBack(thrown: Thrown, step: number, server: Files, read: (text: string) => Item[]): string[] {
  const lists = new Map<string, Map<string, string>>();
  for (const [p, bytes] of server) if (p.endsWith('/darlings.json')) lists.set(p, new Map(read(bytes.toString('utf8')).map(({ key, text }) => [key, text])));
  const out: string[] = [];
  for (const [at, { texts, by }] of thrown.gone) {
    const cut = at.indexOf(' ');
    const [p, key] = [at.slice(0, cut), at.slice(cut + 1)];
    const text = lists.get(p)?.get(key);
    if (text === undefined) continue;
    thrown.gone.delete(at);
    const others = (map: Map<string, Set<string>>) => [...map.get(at) ?? []].some((who) => !by.has(who));
    if (others(thrown.back) || (others(thrown.changed) && !texts.has(text))) continue;
    out.push(`Thrown-Away-Entry-Back step ${step}: ${key} of ${p} was thrown away by ${[...by].join()}, and is there again`);
  }
  thrown.changed.clear();
  thrown.back.clear();
  return out;
}
