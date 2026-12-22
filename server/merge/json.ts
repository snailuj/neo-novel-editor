// A three-way merge of JSON by key. Plain objects merge key by key, as deep as they go. A
// list of strings, numbers, booleans and nulls merges as a list (so two devices that each
// added a chapter keep both in chapterOrder) under mergeLists' narrow rule; any other list is
// one value. Where both sides changed one value differently there is no merge at all.
import type { Kept } from './report.ts';
import { mergeLists } from './sequence.ts';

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

/** Thrown inside a merge where the two sides cannot both stand. */
class Clash extends Error {}

/** `undefined` stands for a key that is absent. */
function mergeValue(b: Json | undefined, s: Json | undefined, o: Json | undefined, rules: ReadonlyMap<string, Rule>, kept: Kept[]): Json | undefined {
  if (same(s, o) || same(o, b)) return s;
  if (same(s, b)) return o;
  if (isObj(s) && isObj(o) && (b === undefined || isObj(b))) {
    const base: Obj = b ?? {};
    const out: Obj = {};
    for (const k of [...Object.keys(s), ...Object.keys(o).filter((k) => !Object.hasOwn(s, k))]) {
      const [bv, sv, ov] = [own(base, k), own(s, k), own(o, k)];
      const ruled = same(sv, ov) || same(ov, bv) || same(sv, bv) ? null : rules.get(k)?.(bv, sv, ov);
      const v = ruled ? ruled.value : mergeValue(bv, sv, ov, NO_RULES, kept);
      if (ruled?.dropped) kept.push({ kind: 'value', key: [k], server: sv, offline: ov });
      // defineProperty, not assignment: a key named __proto__ is data here and must stay a key.
      if (v !== undefined) Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  if (isFlatList(b) && isFlatList(s) && isFlatList(o)) {
    const merged = mergeLists(b, s, o, (x) => JSON.stringify(x));
    if (merged !== null) return merged;
  }
  throw new Clash();
}

/**
 * Merges three JSON texts, laid out as the server's copy is; null when the two sides clash or
 * one of the texts does not parse. `rules` holds the top-level keys that merge in a way of their
 * own where both sides changed them; `kept` holds what one of them dropped.
 */
export function mergeJsonText(base: string, server: string, offline: string, rules = NO_RULES): { text: string; kept: Kept[] } | null {
  const kept: Kept[] = [];
  let value: Json | undefined;
  try {
    value = mergeValue(JSON.parse(base), JSON.parse(server), JSON.parse(offline), rules, kept);
  } catch (e) {
    if (e instanceof Clash || e instanceof SyntaxError) return null;
    throw e;
  }
  const indent = /^[[{]\r?\n([ \t]+)/.exec(server)?.[1] ?? (/\n/.test(server.trim()) ? 2 : undefined);
  const newline = /\r?\n$/.exec(server)?.[0] ?? '';
  let text = JSON.stringify(value, null, indent);
  if (newline === '\r\n' || /\r\n/.test(server)) text = text.replace(/\n/g, '\r\n');
  return { text: text + newline, kept };
}
