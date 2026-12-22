import type { Json } from '../types.ts';

// The window writes library.json and its sidecars whole, from what it last read. A pull may
// have changed the file since, so a blind write would drop the other device's change. This
// three-way merge keeps both: `base` is what the window last saw, `ours` what it writes now,
// `disk` the file as it is. Objects merge by top-level key: a key the window changed (added,
// altered or removed) takes its value, any other key keeps the disk's. Lists merge by entry
// (`id`, or the whole entry), by the rule the window's own sidecar merge uses (app/cards.js
// mergeSidecar): an entry either side added stays, one either side removed goes unless the
// other changed it, and one both kept takes the window's version. Anything else: the window's.

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isObject = (v: unknown): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v);

export function mergeJson(base: Json, ours: Json, disk: Json): Json {
  if (isObject(base) && isObject(ours) && isObject(disk)) {
    const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
    const keys = [...new Set([...Object.keys(ours), ...Object.keys(disk), ...Object.keys(base)])];
    const out: [string, Json][] = [];
    for (const k of keys) {
      const mine = has(base, k) !== has(ours, k) || !same(base[k], ours[k]);
      const from = mine ? ours : disk;
      if (has(from, k)) out.push([k, from[k]]);
    }
    // fromEntries, not assignment, so a "__proto__" key stays a key
    return Object.fromEntries(out);
  }
  if (Array.isArray(base) && Array.isArray(ours) && Array.isArray(disk)) {
    const key = (e: Json) => (isObject(e) && typeof e.id === 'string' ? `id:${e.id}` : JSON.stringify(e));
    const B = new Map(base.map((e) => [key(e), JSON.stringify(e)]));
    const O = new Set(ours.map(key));
    const D = new Set(disk.map(key));
    const kept = ours.filter((e) => D.has(key(e)) || !B.has(key(e)) || B.get(key(e)) !== JSON.stringify(e));
    const added = disk.filter((e) => !O.has(key(e)) && !B.has(key(e)));
    return [...kept, ...added];
  }
  return ours;
}
