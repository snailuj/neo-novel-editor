// A three-way merge of JSON by key. Plain objects merge key by key, as deep as they go. A
// list of records that each have an id of their own (marks, replies) merges record by record.
// A list of strings, numbers, booleans and nulls merges as a list under mergeLists' narrow
// rule. Any other list is one value. Where both sides changed one value differently there is
// no merge at all, unless the caller asks for the server's value to stand and be told of it.
import { mergeIds } from './ids.ts';
import type { Kept } from './report.ts';
import { mergeLists } from '../../src/hoard/sequence.ts';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Obj = { [key: string]: Json };

/**
 * Merges one key that both sides changed, `undefined` standing for an absent key; null when it
 * does not apply. `dropped` when something of the offline value is not in the result and the writer must hear of it.
 */
export type Rule = (base: Json | undefined, server: Json | undefined, offline: Json | undefined) => { value: Json | undefined; dropped?: boolean } | null;
const NO_RULES: ReadonlyMap<string, Rule> = new Map();

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFlatList = (v: unknown): v is Json[] => Array.isArray(v) && v.every((x) => x === null || typeof x !== 'object');

/** obj[k] only when obj holds k itself, so `__proto__` or `constructor` never reads the prototype. */
const own = (obj: Obj, k: string): Json | undefined => (Object.hasOwn(obj, k) ? obj[k] : undefined);

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && same(own(a, k), own(b, k)));
  }
  return false;
}

/** The records by id, in order; null unless each item is an object with an `id` string of its own. */
function records(v: Json | undefined): Map<string, Json> | null {
  if (!Array.isArray(v)) return null;
  const out = new Map<string, Json>();
  for (const x of v) {
    if (!isObj(x) || typeof x.id !== 'string' || out.has(x.id)) return null;
    out.set(x.id, x);
  }
  return out;
}

/** Thrown inside a merge where the two sides cannot both stand. */
class Clash extends Error {}

export interface MergeOptions {
  /** Top-level keys that merge in a way of their own where both sides changed them. */
  rules?: ReadonlyMap<string, Rule>;
  /** On a clash the server's value stands and the offline one goes in `kept`, instead of no merge at all. */
  serverStands?: boolean;
  /** Runs on the three parsed values, base, server and offline, before they are merged. */
  prepare?: (sides: [Json, Json, Json]) => [Json, Json, Json];
}
interface Run { rules: ReadonlyMap<string, Rule>; serverStands: boolean; kept: Kept[] }

/** `undefined` stands for a key that is absent; `key` is the way to this value from the top. */
function mergeValue(b: Json | undefined, s: Json | undefined, o: Json | undefined, run: Run, key: string[]): Json | undefined {
  if (same(s, o) || same(o, b)) return s;
  if (same(s, b)) return o;
  if (isObj(s) && isObj(o) && (b === undefined || isObj(b))) {
    const base: Obj = b ?? {};
    const out: Obj = {};
    for (const k of [...Object.keys(s), ...Object.keys(o).filter((k) => !Object.hasOwn(s, k))]) {
      const [bv, sv, ov] = [own(base, k), own(s, k), own(o, k)];
      const ruled = key.length > 0 || same(sv, ov) || same(ov, bv) || same(sv, bv) ? null : run.rules.get(k)?.(bv, sv, ov);
      const v = ruled ? ruled.value : mergeValue(bv, sv, ov, run, [...key, k]);
      if (ruled?.dropped) run.kept.push({ kind: 'value', key: [k], server: sv, offline: ov });
      // defineProperty, not assignment: a key named __proto__ is data here and must stay a key.
      if (v !== undefined) Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  const [rb, rs, ro] = [b === undefined ? new Map<string, Json>() : records(b), records(s), records(o)];
  if (rb && rs && ro) {
    // A record one side removed and the other changed is no plain removal: mergeValue judges it,
    // or where the server's list stands on a clash, the changed one stays, as if just added.
    const torn = [...rb].filter(([id, r]) => (!rs.has(id) && ro.has(id) && !same(r, ro.get(id))) || (!ro.has(id) && rs.has(id) && !same(r, rs.get(id)))).map(([id]) => id);
    if (run.serverStands) for (const id of torn) rb.delete(id);
    const { ids, orderDropped } = mergeIds([...rb.keys()], [...rs.keys()], [...ro.keys()]);
    if (run.serverStands && orderDropped) run.kept.push({ kind: 'value', key, server: [...rs.keys()], offline: [...ro.keys()] });
    if (run.serverStands || (!orderDropped && torn.length === 0)) return ids.map((id) => mergeValue(rb.get(id), rs.get(id), ro.get(id), run, [...key, id]) as Json);
  }
  if (isFlatList(b) && isFlatList(s) && isFlatList(o)) {
    const merged = mergeLists(b, s, o, (x) => JSON.stringify(x));
    if (merged !== null) return merged;
  }
  if (!run.serverStands || key.length === 0) throw new Clash();
  run.kept.push({ kind: 'value', key, ...(s === undefined ? {} : { server: s }), ...(o === undefined ? {} : { offline: o }) });
  return s;
}

/**
 * Merges three JSON texts, laid out as the server's copy is; null when the two sides clash or
 * one of the texts does not parse. `kept` holds each offline value that is not in the result.
 */
export function mergeJsonText(base: string, server: string, offline: string, { rules = NO_RULES, serverStands = false, prepare = (sides) => sides }: MergeOptions = {}): { text: string; kept: Kept[] } | null {
  const run: Run = { rules, serverStands, kept: [] };
  let value: Json | undefined;
  try {
    const [b, s, o] = prepare([JSON.parse(base), JSON.parse(server), JSON.parse(offline)]);
    value = mergeValue(b, s, o, run, []);
  } catch (e) {
    if (e instanceof Clash || e instanceof SyntaxError) return null;
    throw e;
  }
  const indent = /^[[{]\r?\n([ \t]+)/.exec(server)?.[1] ?? (/\n/.test(server.trim()) ? 2 : undefined);
  const newline = /\r?\n$/.exec(server)?.[0] ?? '';
  let text = JSON.stringify(value, null, indent);
  if (newline === '\r\n' || /\r\n/.test(server)) text = text.replace(/\n/g, '\r\n');
  return { text: text + newline, kept: run.kept };
}
