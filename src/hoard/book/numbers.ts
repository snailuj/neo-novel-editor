// What a browser writes before each item of a numbered list. The converter and its check both
// ask here: a browser holds these numbers in its layout, where no reading of its words can find a
// wrong one, so tests/e2e/book-reference.spec.mjs holds this file against the browser's own. Pure.
import { markup, nest, type Open } from '../../librarian/html-note.ts';

interface List { start: number | null; reversed: boolean; type: string; items: { at: number; value: number | null; type: string }[] }

const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const TYPES = /^[1aAiI]$/;
const ROMAN: readonly [number, string][] = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];

/** A tag's attributes by name, the first of a name being the one that counts. */
function attributesOf(attrs: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, name, a, b, c] of attrs.matchAll(ATTRIBUTE)) {
    const key = name!.toLowerCase();
    if (!found.has(key)) found.set(key, a ?? b ?? c ?? '');
  }
  return found;
}

/** A whole number as HTML reads one: what follows it does not count, and one too large is none. */
function whole(text = ''): number | null {
  const n = Number(/^[ \t\n\r\f]*([+-]?\d+)/.exec(text)?.[1] ?? NaN);
  return Math.abs(n) < 2 ** 31 ? n : null;
}

function letters(n: number): string {
  let out = '';
  for (let left = n; left > 0; left = Math.floor((left - 1) / 26)) out = String.fromCharCode(97 + ((left - 1) % 26)) + out;
  return out;
}

function roman(n: number): string {
  let left = n;
  return ROMAN.map(([value, sign]) => {
    const times = Math.floor(left / value);
    left %= value;
    return sign.repeat(times);
  }).join('');
}

/** A number in a list's own signs, or in figures where they have none for it. */
function written(n: number, type: string): string {
  const kind = type.toLowerCase();
  if (n < 1 || (kind === 'i' && n > 3999) || !/[ai]/.test(kind)) return String(n);
  const text = kind === 'a' ? letters(n) : roman(n);
  return type === kind ? text : text.toUpperCase();
}

/** "3." or "c." for each <li> of a numbered list, by where its tag stands in the page. */
export function itemNumbers(html: string): Map<number, string> {
  const stack: Open[] = [];
  const lists = new Map<Open, List>();
  for (const m of markup(html)) {
    nest(stack, m);
    if (m.closes || (m.tag !== 'ol' && m.tag !== 'li')) continue;
    const given = attributesOf(m.attrs);
    const type = TYPES.exec(given.get('type') ?? '')?.[0] ?? '';
    if (m.tag === 'ol') lists.set(stack.at(-1)!, { start: whole(given.get('start')), reversed: given.has('reversed'), type, items: [] });
    else lists.get(stack.findLast((o) => o.tag === 'ol' || o.tag === 'ul')!)?.items.push({ at: m.at, value: whole(given.get('value')), type });
  }
  const out = new Map<number, string>();
  for (const { start, reversed, type, items } of lists.values()) {
    let next = start ?? (reversed ? items.length : 1);
    for (const item of items) {
      const n = item.value ?? next;
      out.set(item.at, `${written(n, item.type || type)}.`);
      next = reversed ? n - 1 : n + 1;
    }
  }
  return out;
}
