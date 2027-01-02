// The property names and values offered while a search is typed: what is at the caret, what can
// stand there, and the text for each. The field itself and its keys are offers-list.ts. Pure.
//
// The grammar is query.ts's, read through its own functions, so what is offered cannot differ from
// what a search makes of it: an offer is written, read back and matched against the values the
// notes hold before it is shown, and the notes it is said to be in are the notes it finds.
//
// When something is offered (asksFor):
// - a sign of a filter asks for it: a '[', a colon after a name, or a '.' or '_' in a name;
// - plain letters ask for nothing, since every word begins with some. From three of them that
//   begin a name the notes use, or a later part of one, that name is a hint (hintsFor), which
//   the field shows beside itself and not in its list.
//
// The names stand alphabetically, in one order on every machine. The values stand the most used
// first. A hint is one of the few names most used, and those hinted stand alphabetically too.
//
// What an offer puts in place:
// - a name with its colon, before whatever value stands there, in brackets where it has a space;
// - a value as plainly as it can be: `key:value` where that finds this value and no other, and
//   else in quotes, so that `revis` does not find `revising` too. One with a double quote of its
//   own goes in brackets, where it may find longer values with it, and is counted so;
// - the property by its whole name where only the last part of it is typed. `status:` may mean
//   several, and a value was counted in one.
import type { KnownProperties } from '../names/types.ts';
import { addable } from '../wiki/property-rows.ts';
import { originalSpan } from './fold.ts';
import { begun, bind, foldProperties, keyOf, namesFor, parseQuery, SHOWN_PROVENANCE, spanIn, tokens, type Filter, type Value } from './query.ts';

/** The filter that the caret is in, or that begins there. */
export interface Piece {
  start: number;
  end: number;
  /** All of it, as it stands from `start` to `end`. */
  text: string;
  not: boolean;
  bracket: boolean;
  /** The name as typed, up to the caret when that is in it. */
  name: string;
  /** What is typed of the value up to the caret, folded; null when the caret is in the name. */
  value: string | null;
  /** What follows the name that the caret is in: a colon and a value, a bracket, or nothing. */
  tail: string;
}

export interface Offer {
  text: string;
  /** What more is said of it. */
  detail: string;
  /** The letters that were typed, as [from, to) in the text; null when they do not show in it. */
  letters: readonly [number, number] | null;
  /** What stands in the piece's place once it is taken, and where the caret then is in that. */
  words: string;
  caret: number;
  /** How many notes hold it. */
  count: number;
  /** false when a note may be counted twice, for two spellings of the value, so that `count` is the most there can be. */
  sure: boolean;
}

/** A value under all its spellings, and how many notes hold it. */
interface Held {
  value: Value;
  count: number;
  sure: boolean;
}

interface Property {
  /** As a note has it. */
  key: string;
  /** As search compares it. */
  name: string;
  uses: number;
  held: Held[];
}

/** What pages.properties answered, ready to be matched. */
export interface Known {
  properties: Property[];
  /** The names that notes have. */
  used: ReadonlySet<string>;
  /** Every name offered, alphabetically. */
  names: { key: string; name: string; uses: number }[];
}

/** The fewest letters that make a hint of a name. */
const HINT_LETTERS = 3;
const HINTS = 3;
/**
 * The most rows a list of values has: more letters narrow the rest. Names are all listed, for one
 * late in the alphabet may be much used.
 */
export const ROWS = 50;
/** The names that pages.properties gives no values of (OWN in names/note-index.ts), so nothing is said of their use. */
const UNCOUNTED = /^(?:created|modified|aliases|title|provenance)(?:\.|$)/;
/** What the librarian keeps of a note, which is seldom looked for, so it is the last to be hinted. */
const KEPT = /^(?:type|created|modified|provenance)(?:\.|$)/;
const NO_NOTES = 'no notes yet';
/** English whatever the machine's locale, and case aside. */
const alphabetical = new Intl.Collator('en', { sensitivity: 'accent' }).compare;

// ---- what the notes hold -------------------------------------------------------------

/** The one filter that a text is, with a value to look for; null when it is any other thing. */
function filterIn(text: string): Filter | null {
  const { filters, words } = parseQuery(text);
  return filters.length === 1 && !words && filters[0]!.value !== null ? filters[0]! : null;
}

/** Whether a name can be typed in a search. */
const isTypable = (key: string) => filterIn(`[${key}:x]`)?.key === keyOf(key);
const needsBrackets = (key: string) => !filterIn(`${key}:x`);
const spelling = ({ loose }: Value) => loose.trim();

/** The values listed under one name, each once under all its spellings; a blank one is no value. */
function heldIn(lists: readonly [string, readonly { value: string; count: number }[]][]): Held[] {
  const by = new Map<string, Held>();
  for (const [key, list] of lists) {
    foldProperties({ [key]: list.map(({ value }) => value) })[0]!.values.forEach((value, i) => {
      const { count } = list[i]!;
      const same = by.get(spelling(value));
      // the scheme's own spelling adds no note
      if (same) Object.assign(same, { count: same.count + count, sure: same.sure && !count });
      else if (spelling(value)) by.set(spelling(value), { value, count, sure: true });
    });
  }
  return [...by.values()].sort((a, b) => b.count - a.count);
}

/** The names a note may carry, by the library's scheme. */
const namesIn = (answer: KnownProperties): string[] => [
  ...addable([], null, answer).map(({ key }) => key),
  ...['created', 'modified'].filter((key) => answer.keys.includes(key)),
  ...(answer.keys.includes('provenance') ? SHOWN_PROVENANCE : []),
];

export function knownFrom(answer: KnownProperties): Known {
  // a value of a set list that no note has comes after those that some have, in the order of the list
  const lists = [
    ...Object.entries(answer.used),
    ...Object.entries(answer.fixed).map(([key, values]): [string, { value: string; count: number }[]] => [key, values.map((value) => ({ value, count: 0 }))]),
  ].filter(([key]) => isTypable(key));
  const properties = [...Map.groupBy(lists, ([key]) => keyOf(key))].map(([name, same]): Property => {
    const held = heldIn(same);
    return { key: same[0]![0], name, held, uses: held.reduce((n, { count }) => n + count, 0) };
  });
  const uses = new Map(properties.map((property) => [property.name, property]));
  const names = [...Map.groupBy([...properties.map(({ key }) => key), ...namesIn(answer)], keyOf)].map(([name, [key]]) => {
    return { key: key!, name, uses: uses.get(name)?.uses ?? 0 };
  });
  return {
    properties,
    used: new Set(properties.filter((property) => property.uses).map(({ name }) => name)),
    names: names.sort((a, b) => alphabetical(a.key, b.key)),
  };
}

// ---- what is at the caret ------------------------------------------------------------

/** What follows the caret in its own piece; null where that makes it no filter. */
function restOf(rest: string, { bracket, value }: { bracket: boolean; value: string | null }): { tail: string } | null {
  if (value === null) {
    const m = (bracket ? /^[\p{L}\p{N}_. -]*((?::[^\]]*)?\]?)$/u : /^[\p{L}\p{N}_.-]*((?::.*)?)$/u).exec(rest);
    return m && { tail: m[1]! };
  }
  const goesOn = bracket ? /^[^\]]*\]?$/.test(rest) : value !== '' || !/^[/:]/.test(rest);
  return goesOn ? { tail: '' } : null;
}

/** The filter that the caret is in, whole or not; null where it is in words that are none, or in no word. */
export function pieceAt(text: string, caret: number): Piece | null {
  for (const { start, end } of tokens(text)) {
    if (start > caret) return null;
    const typed = text.slice(start, caret);
    const found = begun(typed);
    if (found) {
      const line = end >= caret ? text.slice(caret, end) : /^\S*/.exec(text.slice(caret))![0];
      // a bracket not closed yet runs on into the next one, which is no part of it
      const rest = found.bracket ? line.replace(/\s+-?\[.*$/s, '') : line;
      const after = restOf(rest, found);
      return after && { ...found, ...after, start, end: caret + rest.length, text: typed + rest };
    }
    // in a quote that is still open all is words
    if (/^["“”][^"“”]*$/.test(typed)) return null;
  }
  return null;
}

/** Where a filter can be begun without touching what is there: at the caret, or past the piece it is in, after a space. */
export function spotFor(text: string, caret: number): { at: number; space: boolean } {
  for (const { start, end } of tokens(text)) if (start <= caret && caret <= end) return { at: end, space: true };
  return { at: caret, space: false };
}

/** A filter of which nothing is typed yet; null where the caret stands against a word. */
export function emptyPiece(text: string, caret: number): Piece | null {
  if (/\S/.test(text.slice(Math.max(0, caret - 1), caret + 1))) return null;
  return { start: caret, end: caret, text: '', not: false, bracket: false, name: '', value: null, tail: '' };
}

/** Whether what is typed bears a sign that it is a filter, and not words. */
export const asksFor = ({ bracket, value, tail, name }: Piece): boolean => bracket || value !== null || tail.startsWith(':') || /[._]/.test(name);

// ---- names ---------------------------------------------------------------------------

/** Where in a name the typed letters begin it, or a later part of it; -1 for nowhere. */
function beginsAt(name: string, typed: string): number {
  for (let at = name.indexOf(typed); at !== -1; at = name.indexOf(typed, at + 1)) {
    if (at === 0 || /[._]/.test(name[at - 1]!)) return at;
    if (!typed) break;
  }
  return -1;
}

function nameOffer(piece: Piece, { key, name, uses }: Known['names'][number], from: number, typed: string): Offer {
  const own = needsBrackets(key) && !piece.bracket;
  const lead = `${piece.not ? '-' : ''}${piece.bracket || own ? '[' : ''}${key}:`;
  const value = piece.tail.replace(/^:/, '');
  return {
    text: key, detail: uses || UNCOUNTED.test(name) ? '' : NO_NOTES, count: 0, sure: true,
    letters: typed && name.length === key.length ? [from, from + typed.length] : null,
    words: `${lead}${value}${own && value ? ']' : ''}`, caret: lead.length,
  };
}

/** The names that the typed letters begin, those begun at their start first, and else as they stand. */
function namesBegun(piece: Piece, names: Known['names']) {
  const typed = keyOf(piece.name.trim());
  return names.map((one) => ({ one, at: beginsAt(one.name, typed), typed })).filter(({ at }) => at !== -1)
    .sort((a, b) => Math.sign(a.at) - Math.sign(b.at));
}

const namesOffered = (piece: Piece, found: ReturnType<typeof namesBegun>): Offer[] =>
  found.map(({ one, at, typed }) => nameOffer(piece, one, at, typed));

/** The names that plain letters may be the start of, a few of those that notes have. */
export function hintsFor(piece: Piece, known: Known): Offer[] {
  if (asksFor(piece) || piece.name.length < HINT_LETTERS) return [];
  const found = namesBegun(piece, known.names.filter(({ uses }) => uses));
  // which few: by use, so that the alphabet leaves no much-used name out
  const few = new Set(found.toSorted((a, b) =>
    Number(KEPT.test(a.one.name)) - Number(KEPT.test(b.one.name)) || Math.sign(a.at) - Math.sign(b.at) || b.one.uses - a.one.uses).slice(0, HINTS));
  return namesOffered(piece, found.filter((one) => few.has(one)));
}

// ---- values --------------------------------------------------------------------------

/** The properties that a typed name means: among those notes have, as search takes it, and else among those they may have. */
function meant(typed: string, { properties, used }: Known): Property[] {
  const key = keyOf(typed);
  // a name of its own that nothing is known of is not taken for the last part of another
  if (!used.has(key) && UNCOUNTED.test(key)) return [];
  const among = namesFor(key, used);
  const names = among.size ? among : namesFor(key, new Set(properties.map(({ name }) => name)));
  return properties.filter(({ name }) => names.has(name));
}

/** The values that a filter finds, of those that notes hold; null for a text that is no filter with a value. */
function foundBy(text: string, { properties, used }: Known): Held[] | null {
  const filter = filterIn(text);
  if (!filter) return null;
  const [{ names }] = bind([filter], used) as [ReturnType<typeof bind>[number]];
  return properties.filter(({ name }) => names.has(name)).flatMap(({ held }) => held.filter(({ value, count }) => count && spanIn(value, filter)));
}

/** The texts that may find a value, the plainest first. The last holds as much of it as can be typed at all. */
function waysTo(key: string, value: string, bracket: boolean): string[] {
  const start = value.split(']')[0]!.replace(/[\s"“”]+$/, '');
  const inBrackets = [`[${key}:${value}]`, `[${key}:"${value}"]`, `[${key}:${start}]`];
  return bracket ? inBrackets : [`${key}:${value}`, `${key}:"${value}"`, ...inBrackets];
}

/** The plainest text that finds a value and as few others as can be; null when none finds it. */
function wayTo(key: string, { value }: Held, bracket: boolean, known: Known): { words: string; found: Held[] } | null {
  let best: { words: string; found: Held[] } | null = null;
  for (const words of waysTo(key, value.text.replace(/\s+/g, ' ').trim(), bracket)) {
    const found = foundBy(words, known);
    if (!found || !spanIn(value, filterIn(words)!)) continue;
    if (!best || found.length < best.found.length) best = { words, found };
    if (best.found.length < 2) break;
  }
  return best;
}

/** A value as a reader knows it: a link by the words it shows, or by the page it leads to. */
function readable(value: string): string {
  const [name, words] = (/^\[\[([^[\]]+)\]\]$/.exec(value)?.[1] ?? value).split('|');
  if (words?.trim()) return value.startsWith('[[') ? words.trim() : value;
  return name!.replace(/^(?:\.{0,2}\/)?(?:[^/:]*\/)*([^/]+)\.(?:html|md)$/i, (_, page: string) => unescaped(page)).trim();
}

function unescaped(step: string): string {
  try {
    return decodeURIComponent(step);
  } catch {
    return step; // a stray % is a letter of the name
  }
}

const countOf = (count: number, sure: boolean) =>
  (count ? `${sure ? '' : 'up to '}${count.toLocaleString('en')} note${count === 1 ? '' : 's'}` : NO_NOTES);

function valueOffer(piece: Piece, property: Property, held: Held, known: Known): Offer | null {
  const asTyped = keyOf(piece.name) === property.name;
  const key = asTyped ? piece.name.trim() : property.key;
  const way = wayTo(key, held, piece.bracket || needsBrackets(key), known);
  if (!way) return null;
  const { value } = held;
  const text = readable(value.text);
  const span = piece.value ? spanIn(value, { value: piece.value, whole: false }) : null;
  const letters = span && text === value.text ? originalSpan(text, value.folded.at, span.a, span.b) : null;
  const count = way.found.reduce((n, one) => n + one.count, 0);
  const sure = way.found.length < 2 && way.found.every((one) => one.sure);
  const words = `${piece.not ? '-' : ''}${way.words}`;
  return {
    text, count, sure, words, caret: words.length,
    detail: [asTyped ? '' : property.key, countOf(count, sure)].filter(Boolean).join(' · '),
    letters: letters && [letters.off, letters.off + letters.len],
  };
}

function valuesOffered(piece: Piece, known: Known): Offer[] {
  const typed = { value: piece.value, whole: false };
  const rows = meant(piece.name, known)
    .flatMap((property) => property.held.map((held) => ({ property, held, at: spanIn(held.value, typed)?.a ?? -1 })))
    .filter(({ at }) => at !== -1)
    .sort((a, b) => Math.sign(a.at) - Math.sign(b.at) || b.held.count - a.held.count);
  const offers = new Map<string, Offer>();
  for (const { property, held } of rows) {
    if (offers.size > ROWS) break;
    const offer = valueOffer(piece, property, held, known);
    if (offer && !offers.has(offer.words)) offers.set(offer.words, offer);
  }
  // what is typed in full already is not offered by itself
  const whole = rows.length === 1 && filterIn(piece.text)?.value === spelling(rows[0]!.held.value);
  return whole ? [] : [...offers.values()];
}

/** What can stand in a piece, one more than ROWS where there is more than a list shows. */
export function offersFor(piece: Piece, known: Known): Offer[] {
  if (piece.value !== null) return valuesOffered(piece, known);
  const offers = namesOffered(piece, namesBegun(piece, known.names));
  return offers.length === 1 && offers[0]!.words === piece.text ? [] : offers;
}

/** The most of the offers that a list shows, for the piece they are offered for. */
export const rowsFor = (piece: Piece | null): number => (piece?.value === null ? Infinity : ROWS);

/** Whether a value of a property is to be typed, none of it being there yet. */
export const wantsValue = (piece: Piece, known: Known): boolean =>
  piece.value === '' && namesFor(keyOf(piece.name), new Set(known.names.map(({ name }) => name))).size > 0;
