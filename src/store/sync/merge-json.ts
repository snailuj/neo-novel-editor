import type { Json } from '../types.ts';

// The window writes library.json and its sidecars whole, from what it last read. A pull may
// have changed the file since, so a blind write would drop the other device's change. This
// three-way merge keeps both: `base` is what the window last saw, `ours` what it writes now,
// `disk` the file as it is. It goes down the tree: objects merge key by key, lists entry by
// entry (an entry is matched by its `id`, or by the whole entry when it has none), and a value
// only one side changed takes that side's. Lists follow the rule of the window's own sidecar
// merge (app/cards.js mergeSidecar): an entry either side added stays, one either side removed
// goes unless the other side changed it, and one both kept is merged in turn, so a book added
// to a shelf there survives the shelf's rename here. Where both sides changed one value
// differently, the window's wins and the place is listed in `conflicts`, for the caller to
// keep the disk copy aside.

export interface Merged { value: Json; conflicts: string[] }

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isObject = (v: unknown): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v);
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const keyOf = (e: Json) => (isObject(e) && typeof e.id === 'string' ? `id:${e.id}` : JSON.stringify(e));

export function mergeJson(base: Json, ours: Json, disk: Json): Merged {
  const conflicts: string[] = [];
  return { value: merge(base, ours, disk, '', conflicts), conflicts };
}

function merge(base: Json, ours: Json, disk: Json, at: string, conflicts: string[]): Json {
  if (same(ours, disk) || same(base, disk)) return ours;
  if (same(base, ours)) return disk;
  if (isObject(ours) && isObject(disk)) {
    const b = isObject(base) ? base : {};
    const out: [string, Json][] = [];
    for (const k of new Set([...Object.keys(ours), ...Object.keys(disk), ...Object.keys(b)])) {
      const [inB, inO, inD] = [has(b, k), has(ours, k), has(disk, k)];
      const where = at ? `${at}.${k}` : k;
      if (inO && inD) out.push([k, merge(inB ? b[k] : undefined, ours[k], disk[k], where, conflicts)]);
      else if (inO) { if (!inB || !same(b[k], ours[k])) { if (inB) conflicts.push(where); out.push([k, ours[k]]); } } // removed there: goes unless changed here
      else if (inD) { if (!inB || !same(b[k], disk[k])) { if (inB) conflicts.push(where); out.push([k, disk[k]]); } } // removed here: goes unless changed there
    }
    // fromEntries, not assignment, so a "__proto__" key stays a key
    return Object.fromEntries(out);
  }
  if (Array.isArray(ours) && Array.isArray(disk)) {
    const B = new Map((Array.isArray(base) ? base : []).map((e) => [keyOf(e), e]));
    const D = new Map(disk.map((e) => [keyOf(e), e]));
    const O = new Set(ours.map(keyOf));
    const out: Json[] = [];
    for (const e of ours) {
      const k = keyOf(e);
      const where = `${at}[${k}]`;
      if (D.has(k)) out.push(merge(B.get(k), e, D.get(k), where, conflicts));
      else if (!B.has(k)) out.push(e); // added here
      else if (!same(B.get(k), e)) { conflicts.push(where); out.push(e); } // changed here, removed there: kept
    }
    for (const e of disk) {
      const k = keyOf(e);
      if (O.has(k)) continue;
      if (!B.has(k)) out.push(e); // added there
      else if (!same(B.get(k), e)) { conflicts.push(`${at}[${k}]`); out.push(e); } // changed there, removed here: kept
    }
    return out;
  }
  conflicts.push(at || '(whole file)');
  return ours;
}
