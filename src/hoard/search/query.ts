// What is typed in the Search section, and what a note's properties make of it. The window
// reads it to leave out what has no properties and to word its messages; the index reads
// the same text again to search.
//
//   query  = (filter | words), in any order, apart by white space
//   filter = ['-'] key ':' value           draft_status:revising   setting:"tilted earth"
//          | ['-'] '[' key [':' value] ']' [deadline]              [setting:tilted earth]
//   key    = a letter, then letters, digits, '_', '-' or '.' (and spaces inside brackets)
//   value  = '"' words '"'    the whole of a property's value
//          | '[[' name ']]'
//          | anything up to white space (up to ']' inside brackets), and outside
//            brackets not starting with '/' or ':'
//
// A token is read in one of three states, chosen where it starts:
//   at a filter   -> taken as a filter, only if white space or the end follows it
//   at a '"'      -> words, up to the '"' that pairs with it, and nothing inside is a filter
//   anything else -> words, up to the next white space
// So `Chapter: one`, `deadline:`, `10:30`, `https://x` and `a::b` are all words. What is left
// once the filters are out is one phrase; quotes round the whole of it are not looked for.
//
// Every filter must hold, and a '-' turns one round. A filter with no value, such as [deadline],
// asks for a value that isn't blank. A key means the property of that whole
// name if any note has one, and otherwise each whose name, or last part after '.' or '_',
// is the key or its plural; '-', '_' and space are the same in a key. A value is found at
// the start of a property's value or of any word in it, folded as words are (fold.ts) with
// '-' and '_' as spaces.
//
// What is offered as this is typed (offers.ts) is read, matched and put in place by the rules here.
//
// Pure.
import { fold, originalSpan, type Folded } from './fold.ts';

export interface Filter {
  /** The filter as typed, for the messages. */
  typed: string;
  /** The key as typed, for saying no note has it. */
  name: string;
  /** The key folded as a property's name is. */
  key: string;
  /** The value folded as a property's value is; null: any value. */
  value: string | null;
  /** true when the value was quoted, so it must be the whole of the property's. */
  whole: boolean;
  not: boolean;
}

export interface Query {
  /** The phrase left once the filters are out; '' for none. */
  words: string;
  filters: Filter[];
}

/** A filter, or words up to the next white space or the quote that pairs with theirs, and where it stands. */
export interface Token {
  start: number;
  end: number;
  filter: Filter | null;
}

/** A filter with the names of the library's properties it means; empty when no note has one. */
export interface Bound extends Filter {
  names: ReadonlySet<string>;
}

export interface Value {
  text: string;
  folded: Folded;
  /** The folded text with '-' and '_' as spaces, unit for unit, for filters. */
  loose: string;
}

export interface Property {
  /** The key as the note has it, such as pipeline.state. */
  key: string;
  /** The key folded as a typed one is. */
  name: string;
  /** Whether plain words look in it: the librarian's bookkeeping is left to a filter. */
  spoken: boolean;
  values: Value[];
}

/** A value of a note's property, and the units of it that matched. */
export interface Shown {
  key: string;
  text: string;
  off: number;
  len: number;
}

const QUOTE = '["“”]';
const QUOTED = `${QUOTE}[^"“”]+${QUOTE}`;
const WIKI = '\\[\\[[^\\]]*\\]\\]';
const KEY = '\\p{L}[\\p{L}\\p{N}_.-]*';
const BARE = new RegExp(`(-)?(${KEY}):(${QUOTED}|${WIKI}|(?![/:])\\S+)(?=\\s|$)`, 'uy');
const BRACKET = new RegExp(`(-)?\\[\\s*(\\p{L}[\\p{L}\\p{N}_. -]*?)\\s*(?::\\s*(${QUOTED}|${WIKI}|[^\\]\\s][^\\]]*?)\\s*)?\\](?=\\s|$)`, 'uy');
// The same two as far as they are typed, up to a letter of the name or of the value.
const VALUE_BEGUN = `${QUOTE}[^"“”]*|\\[\\[[^\\]]*`;
const BARE_BEGUN = new RegExp(`^(-)?(${KEY})(?::(${VALUE_BEGUN}|(?!["“”/:]|\\[\\[)\\S*))?$`, 'u');
const BRACKET_BEGUN = new RegExp(`^(-)?\\[\\s*(?:(\\p{L}[\\p{L}\\p{N}_. -]*?)\\s*(?::\\s*(${VALUE_BEGUN}|(?!["“”]|\\[\\[)[^\\]]*))?)?$`, 'u');
const PAIRED = new RegExp(`${QUOTE}[^"“”]*${QUOTE}`, 'y');
const REST = /\S*/y;
const WHOLE = new RegExp(`^${QUOTE}([^"“”]+)${QUOTE}$`);
const BOOKKEEPING = new Set(['type', 'created', 'modified']);
/** What a note's record of where it came from may say that a reader looks for. */
export const SHOWN_PROVENANCE: ReadonlySet<string> = new Set(['provenance.author', 'provenance.published', 'provenance.url']);

/** A property's name as the names of a library are compared. */
export const keyOf = (name: string) => name.toLowerCase().replace(/[-_\s]+/g, '_');
const loosen = (folded: string) => folded.replace(/[-_]/g, ' ');

/** A value without the marks of a link or a tag it may be typed with. */
const unmarked = (value: string) => value.replace(/\[\[|\]\]/g, '').replace(/^#/, '');
/** A value as a filter for the whole of it is compared: two that give the same are one to search. */
export const needleOf = (value: string) => loosen(fold(value).text).trim();

function filterOf(m: RegExpExecArray): Filter {
  const [typed, dash, name, value] = m;
  const whole = !!value && WHOLE.test(value);
  const bare = whole ? value!.slice(1, -1) : value && unmarked(value);
  return {
    typed, name: name!, key: keyOf(name!), whole, not: !!dash,
    value: bare === undefined ? null : needleOf(bare),
  };
}

function filterAt(text: string, at: number): { filter: Filter; end: number } | null {
  for (const pattern of [BRACKET, BARE]) {
    pattern.lastIndex = at;
    const m = pattern.exec(text);
    if (m) return { filter: filterOf(m), end: pattern.lastIndex };
  }
  return null;
}

/** A filter as far as it is typed. */
export interface Begun {
  not: boolean;
  /** It is one in brackets. */
  bracket: boolean;
  /** The name as typed, '' where a bracket has only been opened. */
  name: string;
  /** What is typed of the value, folded as a filter's is; null before the colon. */
  value: string | null;
}

/** The filter this text is the start of; null when no filter begins so, or it is whole and cannot go on. */
export function begun(text: string): Begun | null {
  const bracket = /^-?\[/.test(text);
  const m = (bracket ? BRACKET_BEGUN : BARE_BEGUN).exec(text);
  if (!m) return null;
  const [, dash, name = '', value] = m;
  return { not: !!dash, bracket, name, value: value === undefined ? null : needleOf(/^["“”]/.test(value) ? value.slice(1) : unmarked(value)) };
}

// Where a token of words ends: past a quoted span that starts it, then at white space.
function wordsEnd(text: string, at: number): number {
  PAIRED.lastIndex = at;
  REST.lastIndex = PAIRED.test(text) ? PAIRED.lastIndex : at;
  REST.test(text);
  return REST.lastIndex;
}

/** Words without the quotes round the whole of them, which say only that they are words. */
export function unquoted(words: string): string {
  const quoted = WHOLE.exec(words);
  return quoted ? quoted[1]!.trim() : words;
}

/** What is typed, a filter or a run of words at a time, as the rules above cut it. */
export function* tokens(text: string): Generator<Token> {
  for (let at = 0; at < text.length;) {
    if (/\s/.test(text[at]!)) {
      at++;
      continue;
    }
    const found = filterAt(text, at);
    const end = found?.end ?? wordsEnd(text, at);
    yield { start: at, end, filter: found?.filter ?? null };
    at = end;
  }
}

export function parseQuery(text: string): Query {
  const filters: Filter[] = [];
  let rest = '';
  let from = 0;
  for (const { start, end, filter } of tokens(text)) {
    if (!filter) continue;
    filters.push(filter);
    rest += text.slice(from, start);
    from = end;
  }
  return { words: unquoted((rest + text.slice(from)).replace(/\s+/g, ' ').trim()), filters };
}

/** The filters as typed, for a message. */
export const saying = (filters: readonly Filter[]) => filters.map((f) => f.typed).join(' ');

/** The filter for a property's whole value, as it would be typed. A property's name starts with a letter, as a typed key does. */
export function filterFor({ property, value: written }: { property: string; value: string }): string {
  // The field holds one line. A double quote of the value's own would end it here, so it is written
  // as the double prime, which ends nothing and folds to the same mark (fold.ts).
  const value = written.replace(/\s+/g, ' ').replace(/["“”]/g, '″');
  return property.includes(' ') ? `[${property}:"${value}"]` : `${property}:"${value}"`;
}

/** A note's properties as search keeps them, each value folded once. */
export function foldProperties(values: Record<string, string[]>): Property[] {
  return Object.entries(values).map(([key, list]) => ({
    key,
    name: keyOf(key),
    spoken: !BOOKKEEPING.has(key) && (!key.startsWith('provenance.') || SHOWN_PROVENANCE.has(key)),
    values: list.map((written) => {
      const text = key === 'topics' ? written.split('|')[0]! : written; // a topic is the page it names, not the words shown for it
      const folded = fold(text);
      return { text, folded, loose: loosen(folded.text) };
    }),
  }));
}

/** The names of a library that a key means, folded as they are. */
export function namesFor(key: string, known: ReadonlySet<string>): ReadonlySet<string> {
  if (known.has(key)) return new Set([key]);
  const wanted = new Set([key, /(?:s|x|z|ch|sh)$/.test(key) ? `${key}es` : `${key}s`]);
  return new Set([...known].filter((name) => wanted.has(name) || wanted.has(name.split(/[._]/).pop()!)));
}

/** Each filter with what it means among the names every note of the library has. */
export function bind(filters: readonly Filter[], known: ReadonlySet<string>): Bound[] {
  return filters.map((f) => ({ ...f, names: namesFor(f.key, known) }));
}

/** Where a value holds what a filter looks for, in its folded units; null when it does not. */
export function spanIn(value: Value, filter: Pick<Filter, 'value' | 'whole'>): { a: number; b: number } | null {
  const needle = filter.value!;
  if (filter.whole) return value.loose.trim() === needle ? { a: 0, b: value.loose.length } : null;
  for (let a = value.loose.indexOf(needle); a >= 0; a = value.loose.indexOf(needle, a + 1)) {
    if (a === 0 || !/[\p{L}\p{N}']/u.test(value.loose[a - 1]!)) return { a, b: a + needle.length };
  }
  return null;
}

function shownAs(key: string, value: Value, a: number, b: number): Shown {
  const span = b > a ? originalSpan(value.text, value.folded.at, a, b) : { off: 0, len: 0 };
  return { key, text: value.text, ...span };
}

// The first value, in the note's own order, that a filter with a value looks for.
function firstFor(properties: readonly Property[], filter: Bound): Shown | null {
  for (const property of properties) {
    if (!filter.names.has(property.name)) continue;
    for (const value of property.values) {
      const span = spanIn(value, filter);
      if (span) return shownAs(property.key, value, span.a, span.b);
    }
  }
  return null;
}

// Whether one of the properties a key means has a value that isn't blank, which is what [key] asks.
const filled = (properties: readonly Property[], { names }: Bound) =>
  properties.some((p) => names.has(p.name) && p.values.some((v) => v.text.trim() !== ''));

/** Whether a note with these properties satisfies every filter. */
export function holds(properties: readonly Property[], filters: readonly Bound[]): boolean {
  return filters.every((f) => f.not !== (f.value === null ? filled(properties, f) : !!firstFor(properties, f)));
}

/** What to show of a note the filters hold for: the value the first of them matched; null when none looks for one. */
export function showing(properties: readonly Property[], filters: readonly Bound[]): Shown | null {
  const asked = filters.find((f) => !f.not && f.value !== null);
  return asked ? firstFor(properties, asked) : null;
}

/** The first value plain words are found in, `folded` being the words as fold.ts leaves them. */
export function spoken(properties: readonly Property[], folded: string): Shown | null {
  for (const property of properties) {
    if (!property.spoken) continue;
    for (const value of property.values) {
      const a = value.folded.text.indexOf(folded);
      if (a >= 0) return shownAs(property.key, value, a, a + folded.length);
    }
  }
  return null;
}
