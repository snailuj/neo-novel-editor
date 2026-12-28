// What the properties block over a note shows and writes (note-properties.ts draws it): which
// fields there are and in what order, what each one offers, what is off the library's lists,
// and the note's new text for each edit. Pure.
import { addressStep, noteHref, pathFrom, propertyTags } from '../../librarian/html-note.ts';
import { LIST_KEYS, propertyTag, type PropertyWrite, removeProperty, removeValue, setProperty, type WriteOptions } from '../../librarian/note-props.ts';
import type { KnownProperties } from '../names/types.ts';
import { t } from '../say.ts';
import { fold, foldQuery, originalSpan } from '../search/fold.ts';

/** Where a value leads: by an address, or by a note's name. */
export type LeadsTo = { href: string } | { name: string };

export interface RowValue {
  /** As the tag holds it, a topic as its [[link]]. */
  raw: string;
  text: string;
  to: LeadsTo | null;
}

export interface Row {
  key: string;
  label: string;
  values: RowValue[];
  /** It takes one value after another, each by itself. */
  many: boolean;
  /** Read and never written: a nested name that NEO does not know. */
  locked: boolean;
  /** Its name is not one the library's scheme has. */
  odd: boolean;
  /** Those of its values that are not on the set list of them. */
  strange: string[];
}

export interface Offer {
  value: string;
  /** What tells it from another of the same name. */
  detail: string;
  /** The field has this value. */
  now: boolean;
  /** The letters that were typed, as [from, to) in the value. */
  ranges: readonly (readonly [number, number])[];
  /** The address of the note offered. */
  href?: string;
  /** The property offered, where it is one that is chosen. */
  key?: string;
}

/** A note as the matcher finds it. */
export interface NoteFound {
  title: string;
  href: string;
  detail?: string;
  alias?: string;
  ranges?: readonly (readonly [number, number])[];
}

/** One change to one property. `at` is where the value taken off stood among the others. */
export type Change = { set: string } | { add: string } | { off: string; at: number };

const LABELS: ReadonlyMap<string, () => string> = new Map([
  ['type', () => t('Type')],
  ['setting', () => t('Setting')],
  ['project', () => t('Project')],
  ['draft_status', () => t('Draft status')],
  ['tags', () => t('Tags')],
  ['topics', () => t('Topics')],
  ['aliases', () => t('Old names')],
  ['stage', () => t('Stage')],
  ['role', () => t('Role')],
  ['format', () => t('Format')],
  ['pipeline.state', () => t('Pipeline state')],
  ['pipeline.venue', () => t('Pipeline venue')],
  ['pipeline.date', () => t('Pipeline date')],
  ['wg-word-goal', () => t('Word goal')],
  ['wg-daily-word-goal', () => t('Daily word goal')],
]);
const ORDER = [...LABELS.keys()];
const PIPELINE = ORDER.filter((key) => key.startsWith('pipeline.'));
/** What NEO or the librarian writes, by the name before the dot. */
const KEPT: ReadonlySet<string> = new Set(['created', 'modified', 'provenance', 'legacy_frontmatter']);
const NAME = /^[A-Za-z0-9_-]+$/;
/** How many are offered where no list is set: the box narrows the rest. */
const OFFERED = 8;

const topOf = (key: string) => (key.includes('.') ? key.slice(0, key.indexOf('.')) : key);
/** What is listed under a key, which may be a name every object has. */
export const own = <T>(of: Record<string, T> | undefined, key: string): T | undefined => (of && Object.hasOwn(of, key) ? of[key] : undefined);
const folded = (text: string) => foldQuery(text);

export function labelOf(key: string): string {
  const words = key.replace(/[._-]+/g, ' ').trim() || key;
  return LABELS.get(key)?.() ?? words.charAt(0).toUpperCase() + words.slice(1);
}

/** What comes before the note's words, which holds every property. */
export function headOf(html: string): string {
  const body = html.search(/<body\b/i);
  return body === -1 ? html : html.slice(0, body);
}

/** The name a value of a topic is a link by, and the words it shows. */
function linkIn(raw: string): { name: string; text: string } {
  const inner = /^\[\[([^[\]]+)\]\]$/.exec(raw)?.[1] ?? raw;
  const bar = inner.indexOf('|');
  const target = bar === -1 ? inner : inner.slice(0, bar);
  return { name: target.replace(/(.)#.*$/s, '$1').trim(), text: (bar === -1 ? '' : inner.slice(bar + 1).trim()) || target };
}

function valueOf(key: string, raw: string, to: string | undefined): RowValue {
  if (to !== undefined) return { raw, text: raw.slice(2, -2), to: { href: to.split('/').map(addressStep).join('/') } };
  if (key !== 'topics' && key !== 'project') return { raw, text: raw, to: null };
  const { name, text } = linkIn(raw);
  return { raw, text, to: { name } };
}

function rowOf(key: string, values: RowValue[], known: KnownProperties | null): Row {
  const fixed = own(known?.fixed, key);
  return {
    key, label: labelOf(key), values,
    many: LIST_KEYS.has(key) || values.length > 1,
    locked: key.includes('.') && !PIPELINE.includes(key),
    odd: !!known && !known.keys.includes(topOf(key)),
    strange: fixed ? values.filter(({ raw }) => !fixed.includes(raw)).map(({ raw }) => raw) : [],
  };
}

/** Each property with a value, by its whole name, in file order. */
function valuesIn(html: string): Map<string, RowValue[]> {
  const tags = [...propertyTags(html)];
  // as the librarian reads it, a name with nested ones has no plain value
  const nested = new Set(tags.filter((tag) => tag.sub).map((tag) => tag.name));
  const out = new Map<string, RowValue[]>();
  for (const { name, sub, value, to } of tags) {
    if (!value.trim() || (!sub && nested.has(name))) continue;
    const key = sub ? `${name}.${sub}` : name;
    // of two equal nested names the last wins
    out.set(key, [...(sub ? [] : out.get(key) ?? []), valueOf(key, value, to)]);
  }
  return out;
}

const place = (key: string) => (ORDER.includes(key) ? ORDER.indexOf(key) : ORDER.length);
/** In the order the block has them: those it knows, then the note's own names as the file has them. */
const inOrder = (rows: readonly Row[]): Row[] => rows.toSorted((a, b) => place(a.key) - place(b.key));

/** The fields of a note. */
export const rowsOf = (html: string, known: KnownProperties | null): Row[] =>
  inOrder([...valuesIn(html)].filter(([key]) => !KEPT.has(topOf(key))).map(([key, values]) => rowOf(key, values, known)));

/** The fields with one for this property, empty where the note does not have it. */
export const withField = (rows: readonly Row[], key: string, known: KnownProperties | null): Row[] =>
  (rows.some((row) => row.key === key) ? [...rows] : inOrder([...rows, rowOf(key, [], known)]));

/** The days NEO keeps, and where the note came from. */
export function footOf(html: string): { created: string; modified: string; from: string } {
  const held = valuesIn(html);
  const first = (key: string) => held.get(key)?.[0]?.text ?? '';
  return { created: first('created'), modified: first('modified'), from: ['provenance.author', 'provenance.origin', 'provenance'].map(first).filter(Boolean).join(', ') };
}

/** What the folded block says of the note. */
export const summaryOf = (rows: readonly Row[]): string =>
  ['type', 'project', 'draft_status'].flatMap((key) => rows.find((row) => row.key === key)?.values.map(({ text }) => text) ?? []).join(', ');

/** Where the typed letters are in some words: null when they are not, none for no letters. */
function lettersIn(text: string, query: string): [number, number][] | null {
  if (!query) return [];
  const words = fold(text);
  const at = words.text.indexOf(query);
  if (at === -1) return null;
  const { off, len } = originalSpan(text, words.at, at, at + query.length);
  return [[off, off + len]];
}

function topicsOffered(row: Row, typed: string, notes: (query: string) => readonly NoteFound[]): Offer[] {
  const held = new Set(row.values.flatMap(({ text, to }) => [text, to && 'name' in to ? to.name : text]).map(folded));
  const found = notes(typed).filter(({ title }) => !held.has(folded(title)));
  const alike = (title: string) => found.filter((note) => folded(note.title) === folded(title)).length > 1;
  return found.slice(0, OFFERED).map(({ title, href, detail = '', alias, ranges = [] }) => ({
    value: title, href, now: false,
    detail: [alias === undefined ? '' : t('Also called {name}', { name: alias }), alike(title) ? detail : ''].filter(Boolean).join(', '),
    // the letters are the old name's when that is what answered
    ranges: alias === undefined ? ranges : [],
  }));
}

/**
 * The values a field offers for what is typed in it, null before anything is. A set list that has
 * no such word is offered whole: the word is off it, and these are what is on it.
 */
export function offersFor(row: Row, typed: string | null, known: KnownProperties | null, notes: (query: string) => readonly NoteFound[]): Offer[] {
  if (row.key === 'topics') return topicsOffered(row, (typed ?? '').trim(), notes);
  const fixed = own(known?.fixed, row.key);
  const all = fixed ?? own(known?.used, row.key)?.map(({ value }) => value) ?? [];
  const held = row.values.map(({ raw }) => raw);
  const offer = (query: string) => all.flatMap((value): Offer[] => {
    const ranges = row.many && held.includes(value) ? null : lettersIn(value, query);
    return ranges ? [{ value, detail: '', now: held.includes(value), ranges }] : [];
  });
  const found = offer(folded(typed ?? ''));
  return fixed ? (found.length ? found : offer('')) : found.slice(0, OFFERED);
}

/** The row an arrow lights next in rows laid out in lines of `cols`; -1 is the box. Down goes down a column, then to the top of the next. */
export function step(at: number, way: string, count: number, cols: number): number {
  if (way === 'ArrowLeft') return at % cols > 0 ? at - 1 : at;
  if (way === 'ArrowRight') return at % cols < cols - 1 && at + 1 < count ? at + 1 : at;
  const order = [-1, ...Array.from({ length: count }, (_, i) => i).sort((a, b) => a % cols - b % cols || a - b)];
  return order.at((order.indexOf(at) + (way === 'ArrowUp' ? -1 : 1)) % order.length)!;
}

/** The names a note can still be given: those of the library's scheme that it lacks and may be written. */
export function addable(rows: readonly Row[], typed: string | null, known: KnownProperties | null): (Offer & { key: string })[] {
  const held = new Set(rows.map((row) => row.key));
  const parts = held.has('pipeline') ? [] : PIPELINE;
  const query = folded(typed ?? '');
  return (known?.keys ?? []).filter((key) => !KEPT.has(key)).flatMap((key) => (key === 'pipeline' ? parts : [key]))
    .filter((key) => !held.has(key) && (folded(labelOf(key)).includes(query) || key.includes(query)))
    .map((key) => ({ key, value: labelOf(key), detail: '', now: false, ranges: lettersIn(labelOf(key), query) ?? [] }));
}

/** Whether a tag of this name reads back as a property: some are a web page's own. */
const isProperty = (key: string) => [...propertyTags(propertyTag(key, 'x', { path: '' }))].length === 1;

/** The property a typed name is, or why it cannot be one. A name the note or the library has is that one in any letter case. */
export function nameTyped(typed: string, rows: readonly Row[], known: KnownProperties | null): { key: string } | { why: string } {
  const name = typed.trim();
  const small = name.toLowerCase();
  if (KEPT.has(topOf(small))) return { why: t('NEO keeps {name} itself.', { name }) };
  // the names of the block's own are known without the library's lists
  const names = [...rows.map((row) => row.key), ...addable(rows, null, known).map((one) => one.key), ...ORDER];
  const key = names.find((one) => one === name) ?? names.find((one) => one.toLowerCase() === small || folded(labelOf(one)) === folded(name));
  if (key !== undefined) return { key };
  if (small === 'pipeline') return { why: t('Choose which part of the pipeline: its state, its venue or its date.') };
  if (!NAME.test(name)) return { why: t('A property\'s name has letters, digits, - and _ only, with no spaces.') };
  return isProperty(name) ? { key: name } : { why: t('Web pages use {name} for something else. Choose another name.', { name }) };
}

/** Whether a typed word is on none of the words of a set list, nor the start of one. */
export const offList = (typed: string, fixed: readonly string[] | undefined): boolean =>
  !!fixed && !!typed.trim() && !fixed.some((value) => folded(value).includes(folded(typed)));

/** A typed word as the set list has it, whatever its letter case; else as it was typed. */
export function settled(typed: string, fixed: readonly string[] | undefined): string {
  const word = typed.trim();
  return fixed?.find((value) => folded(value) === folded(word)) ?? word;
}

/** The note a topic leads to. */
const pageOf = ({ to }: RowValue, { path, find }: WriteOptions): string | null => {
  if (!to) return null;
  return 'name' in to ? find?.(to.name) ?? null : pathFrom(path, noteHref(to.href)!.file);
};

/** The values with one more, unless it is there: a topic by any name of its note. */
function withOne(key: string, held: readonly RowValue[], word: string, options: WriteOptions): string[] {
  const raws = held.map(({ raw }) => raw);
  if (key !== 'topics') return raws.includes(word) ? raws : [...raws, word];
  const raw = /^\[\[.*\]\]$/.test(word) ? word : `[[${word}]]`;
  const made = valueOf(key, raw, undefined);
  const page = pageOf(made, options);
  const name = (value: RowValue) => (value.to && 'name' in value.to ? value.to.name : value.text).normalize('NFC').toLowerCase();
  const there = held.some((value) => name(value) === name(made) || (page !== null && pageOf(value, options) === page));
  return there ? raws : [...raws, raw];
}

/** The note's text with one change made to one property as it now stands, and `modified` brought to the day. */
export function edited(html: string, key: string, change: Change, options: WriteOptions): PropertyWrite {
  if (KEPT.has(topOf(key))) return { html, wrote: false, refused: t('NEO keeps {name} itself.', { name: key }) };
  // a name of the writer's own is one the note may carry, and the lists may not have been read
  const may = { ...options, vocabulary: [...options.vocabulary, topOf(key)] };
  if ('set' in change) return change.set ? setProperty(html, key, change.set, may) : removeProperty(html, key, may);
  const held = valuesIn(html).get(key) ?? [];
  const raws = held.map(({ raw }) => raw);
  if ('add' in change) return change.add ? setProperty(html, key, withOne(key, held, change.add, may), may) : { html, wrote: false, refused: null };
  const at = raws[change.at] === change.off ? change.at : raws.indexOf(change.off);
  if (at === -1) return { html, wrote: false, refused: null };
  return removeValue(html, key, at, may);
}
