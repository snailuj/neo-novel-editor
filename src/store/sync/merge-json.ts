import type { Json } from '../types.ts';

// The window writes library.json and its sidecars whole, from what it last read. A pull may
// have changed the file since, so a blind write would drop the other device's change. This
// three-way merge keeps both: `base` is what the window last saw, `ours` what it writes now,
// `disk` the file as it is. It goes down the tree: objects merge key by key, lists entry by
// entry (records by their `id`, distinct strings by value; see listLike), and a value
// only one side changed takes that side's. Lists follow the rule of the window's own sidecar
// merge (app/cards.js mergeSidecar): an entry either side added stays, one either side removed
// goes unless the other side changed it, and one both kept is merged in turn, so a book added
// to a shelf there survives the shelf's rename here. A list keeps the order of the side that
// reordered it; when both reordered it, ours is kept as the order, a conflict, and the entries
// either side added or removed still count. A list not of records or ids is one value.
// Where both sides changed one value
// differently, the window's wins and the place is listed in `conflicts`, for the caller to
// keep the disk copy aside.

export interface Merged { value: Json; conflicts: string[] }

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isObject = (v: unknown): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v);
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const keyOf = (e: Json) => (isObject(e) && typeof e.id === 'string' ? `id:${e.id}` : JSON.stringify(e));
/**
 * A list that merges entry by entry: records each with its own string `id`, or distinct strings
 * (book ids on a shelf). Anything else (numbers, repeats, records without ids) is one value,
 * whose order or position may mean something, so a change on both sides is a conflict.
 */
function listLike(list: Json[]): boolean {
  const keys = list.map((e) => (isObject(e) && typeof e.id === 'string' ? `id:${e.id}` : typeof e === 'string' ? JSON.stringify(e) : null));
  return keys.every((k) => k !== null) && new Set(keys).size === keys.length && (keys.every((k) => k!.startsWith('id:')) || keys.every((k) => !k!.startsWith('id:')));
}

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
  if (Array.isArray(ours) && Array.isArray(disk) && listLike(ours) && listLike(disk) && (!Array.isArray(base) || listLike(base))) {
    const b = Array.isArray(base) ? base : [];
    const B = new Map(b.map((e) => [keyOf(e), e]));
    const D = new Map(disk.map((e) => [keyOf(e), e]));
    const O = new Map(ours.map((e) => [keyOf(e), e]));
    // the order of the entries both sides hold
    const shared = (list: Json[], other: Map<string, Json>) => list.map(keyOf).filter((k) => other.has(k));
    const [orderO, orderD] = [shared(ours, D), shared(disk, O)];
    const orderB = b.map(keyOf).filter((k) => O.has(k) && D.has(k));
    const theirsLeads = !same(orderO, orderD) && !same(orderD, orderB) && same(orderO, orderB);
    // both reordered it differently: ours is the order kept, and entries still come and go
    if (!theirsLeads && !same(orderO, orderD) && !same(orderD, orderB)) conflicts.push(at || '(whole file)');
    const oursLead = !theirsLeads;
    const [first, second] = oursLead ? [ours, disk] : [disk, ours];
    const other = oursLead ? D : O;
    const out: Json[] = [];
    for (const e of first) {
      const k = keyOf(e);
      const where = `${at}[${k}]`;
      if (other.has(k)) out.push(oursLead ? merge(B.get(k), e, other.get(k), where, conflicts) : merge(B.get(k), other.get(k), e, where, conflicts));
      else if (!B.has(k)) out.push(e); // added on this side
      else if (!same(B.get(k), e)) { conflicts.push(where); out.push(e); } // changed here, removed there: kept
    }
    const firstKeys = new Set(first.map(keyOf));
    for (const e of second) {
      const k = keyOf(e);
      if (firstKeys.has(k)) continue;
      if (!B.has(k)) out.push(e); // added on the other side
      else if (!same(B.get(k), e)) { conflicts.push(`${at}[${k}]`); out.push(e); } // changed there, removed here: kept
    }
    return out;
  }
  conflicts.push(at || '(whole file)');
  return ours;
}
