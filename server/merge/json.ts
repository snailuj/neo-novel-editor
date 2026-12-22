// A three-way merge of JSON by key. Plain objects merge key by key, as deep as they go.
// A list of strings, numbers, booleans and nulls merges as a list (so two devices that
// each added a chapter keep both in chapterOrder); any other list is one value. Where both
// sides changed one key differently the server's value stays and the clash is reported.
import { merge3 } from './sequence.ts';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Obj = { [key: string]: Json };

export interface JsonClash { key: string[]; server?: unknown; offline?: unknown }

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

/** `undefined` stands for a key that is absent. */
function mergeValue(b: Json | undefined, s: Json | undefined, o: Json | undefined, key: string[], clashes: JsonClash[]): Json | undefined {
  if (same(s, o) || same(o, b)) return s;
  if (same(s, b)) return o;
  if (isObj(s) && isObj(o) && (b === undefined || isObj(b))) {
    const base: Obj = b ?? {};
    const out: Obj = {};
    for (const k of [...Object.keys(s), ...Object.keys(o).filter((k) => !Object.hasOwn(s, k))]) {
      const v = mergeValue(own(base, k), own(s, k), own(o, k), [...key, k], clashes);
      // defineProperty, not assignment: a key named __proto__ is data here and must stay a key.
      if (v !== undefined) Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
    }
    // A key the server deleted and the offline side left alone stays deleted: nothing to add.
    return out;
  }
  if (isFlatList(s) && isFlatList(o) && (b === undefined || isFlatList(b))) {
    const pieces = merge3(b ?? [], s, o, (x) => JSON.stringify(x));
    if (pieces.every((p) => p.kind === 'ok')) {
      const merged = pieces.flatMap((p) => (p.kind === 'ok' ? p.items : []));
      // An item each side moved somewhere else would stand in both places.
      const times = (list: Json[]) => list.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<Json, number>());
      const [inServer, inOffline] = [times(s), times(o)];
      if ([...times(merged)].every(([x, n]) => n <= Math.max(inServer.get(x) ?? 0, inOffline.get(x) ?? 0))) return merged;
    }
  }
  const clash: JsonClash = { key };
  if (s !== undefined) clash.server = s;
  if (o !== undefined) clash.offline = o;
  clashes.push(clash);
  return s;
}

export function mergeJson(base: unknown, server: unknown, offline: unknown): { value: unknown; clashes: JsonClash[] } {
  const clashes: JsonClash[] = [];
  const value = mergeValue(base as Json, server as Json, offline as Json, [], clashes);
  return { value, clashes };
}

/** Merges three JSON texts, laid out as the server's copy is; null when any of them does not parse. */
export function mergeJsonText(base: string, server: string, offline: string): { text: string; clashes: JsonClash[] } | null {
  let parsed: [unknown, unknown, unknown];
  try {
    parsed = [JSON.parse(base), JSON.parse(server), JSON.parse(offline)];
  } catch {
    return null;
  }
  const { value, clashes } = mergeJson(...parsed);
  const indent = /^[[{]\r?\n([ \t]+)/.exec(server)?.[1] ?? (/\n/.test(server.trim()) ? 2 : undefined);
  const newline = /\r?\n$/.exec(server)?.[0] ?? '';
  let text = JSON.stringify(value, null, indent);
  if (newline === '\r\n' || /\r\n/.test(server)) text = text.replace(/\n/g, '\r\n');
  return { text: text + newline, clashes };
}
