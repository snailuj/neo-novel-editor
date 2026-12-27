// What the window needs to draw its list before a page becomes a book: the heading levels,
// the one it would split on, and at a chosen level the parts and chapters with what each
// holds. Pure.
import { isHtmlNote, propertyTags } from '../../librarian/html-note.ts';
import { plain, readSource, type Heading, type Line, type Refusal, type Unit } from './source.ts';

export type PageErrorCode = 'not_a_note' | 'refused' | 'unknown_row';

export class PageError extends Error {
  readonly code: PageErrorCode;
  constructor(code: PageErrorCode, message: string) {
    super(message);
    this.name = 'PageError';
    this.code = code;
  }
}

export interface Page {
  html: string;
  title: string;
  /** The page's own heading, which stays on the page; null for none. */
  ownHeading: string | null;
  own: Heading | null;
  levels: { level: number; count: number }[];
  /** The level to split on; null when the whole page is one chapter. */
  guess: number | null;
  wordGoal: number | null;
  /** The page's words in order, its own heading left out. */
  units: Unit[];
}

export interface Row {
  id: string;
  kind: 'part' | 'chapter';
  title: string | null;
  /** Those that print in its body. A part has none; nor does a flag, or a note another chapter takes in. */
  words: number;
  refused: Refusal | null;
  startsTicked: boolean;
  /** The part it is in. */
  under: string | null;
  changes: { flags: number; links: number; lists: number; footnotes: number };
}

/** A part or a chapter: the heading that starts it, and what stands before the next one. */
export interface Section {
  id: string;
  kind: 'part' | 'chapter';
  heading: Heading | null;
  units: Unit[];
  under: string | null;
}

// ---- words --------------------------------------------------------------------------------

// NEO's own count (countWords in app/core.js), so a new book's total does not move when opened
const SEGMENTED = [
  { lang: 'th', chars: /[\u0E00-\u0E7F]/ },
  { lang: 'lo', chars: /[\u0E80-\u0EFF]/ },
  { lang: 'my', chars: /[\u1000-\u109F]/ },
  { lang: 'km', chars: /[\u1780-\u17FF]/ },
];

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const script = SEGMENTED.find((s) => s.chars.test(trimmed));
  if (script) return [...new Intl.Segmenter(script.lang, { granularity: 'word' }).segment(trimmed)].filter((part) => part.isWordLike).length;
  return (trimmed.match(/\S+/g) ?? []).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

function wordsIn(unit: Unit): number {
  if (unit.t === 'line' || unit.t === 'heading') return countWords(plain(unit.runs));
  return unit.t === 'callout' ? unit.lines.reduce((n, runs) => n + countWords(plain(runs)), 0) : 0;
}

const sum = <T>(list: readonly T[], of: (item: T) => number) => list.reduce((n, item) => n + of(item), 0);

// ---- reading ------------------------------------------------------------------------------

const isHeading = (u: Unit): u is Heading => u.t === 'heading';
const hasWords = (u: Unit) => u.t === 'line' || u.t === 'callout' || u.t === 'heading';

/** The opening h1, when it is the only h1 or has no words between it and the next heading. */
function ownHeading(units: readonly Unit[]): Heading | null {
  const headings = units.filter(isHeading);
  const [first, next] = headings;
  if (first?.level !== 1) return null;
  if (headings.filter((h) => h.level === 1).length === 1) return first;
  const between = units.slice(units.indexOf(first) + 1, units.indexOf(next!));
  return between.some(hasWords) ? null : first;
}

/** The words under each heading at a level, up to the next heading at it or above. */
function sectionWords(units: readonly Unit[], level: number): number[] {
  const out: number[] = [];
  let open = false;
  for (const unit of units) {
    if (unit.t === 'heading' && unit.level <= level) {
      open = unit.level === level;
      if (open) out.push(0);
    } else if (open) out[out.length - 1]! += wordsIn(unit);
  }
  return out;
}

function guessLevel(units: readonly Unit[], levels: Page['levels']): number | null {
  const short = levels.find(({ level, count }) => count >= 2 && sectionWords(units, level).every((n) => n <= 10_000));
  const most = levels.toSorted((a, b) => b.count - a.count || a.level - b.level)[0];
  return (short ?? most)?.level ?? null;
}

function levelsOf(units: readonly Unit[]): Page['levels'] {
  const byLevel = Map.groupBy(units.filter(isHeading), (h) => h.level);
  return [...byLevel].map(([level, found]) => ({ level, count: found.length })).sort((a, b) => a.level - b.level);
}

function wordGoal(html: string): number | null {
  const value = [...propertyTags(html)].find((p) => p.name === 'wg-word-goal')?.value.trim() ?? '';
  return /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : null;
}

/** `title` is the page's as a browser reads it (document.title), or its file's name where that is empty. */
export function readPage(html: string, title: string): Page {
  if (!isHtmlNote(html)) throw new PageError('not_a_note', 'Only an HTML note can be made into a book');
  const source = readSource(html);
  const own = ownHeading(source);
  const units = source.filter((u) => u !== own);
  const levels = levelsOf(units);
  return {
    html, title, own, ownHeading: own && plain(own.runs),
    levels, guess: guessLevel(units, levels), wordGoal: wordGoal(html), units,
  };
}

// ---- footnotes ----------------------------------------------------------------------------

export const runsOf = (u: Unit) => (u.t === 'line' || u.t === 'heading' ? u.runs : u.t === 'callout' ? u.lines.flat() : []);
const refsOf = (u: Unit) => runsOf(u).flatMap((r) => r.ref ?? []);

/** The ids a footnote number can turn into a note: a block with words, no heading, and not the number itself. */
export function noteIds(page: Page): Set<string> {
  const ids = new Set(page.units.flatMap(refsOf));
  for (const unit of page.units) {
    const spoiled = unit.t === 'heading' ? unit.ids : refsOf(unit).filter((id) => unit.ids.includes(id));
    for (const id of spoiled) ids.delete(id);
  }
  const worded = new Set(page.units.filter(hasWords).flatMap((u) => u.ids));
  return new Set([...ids].filter((id) => worded.has(id)));
}

export const inNote = (u: Unit, notes: ReadonlySet<string>) => u.ids.some((id) => notes.has(id));

/** The paragraph lines whose footnote numbers become notes: none that is itself part of a note. */
export function referring(units: readonly Unit[], notes: ReadonlySet<string>): Line[] {
  return units.filter((u): u is Line => u.t === 'line' && !inNote(u, notes));
}

export interface Notes {
  /** Every block a number leads to. */
  all: ReadonlySet<string>;
  /** Those a picked chapter refers to: each leaves its place for the marker. */
  taken: ReadonlySet<string>;
}

export function notesFor(all: ReadonlySet<string>, picked: readonly Section[]): Notes {
  const refs = picked.filter((s) => s.kind === 'chapter').flatMap((s) => referring(s.units, all)).flatMap(refsOf);
  return { all, taken: new Set(refs.filter((id) => all.has(id))) };
}

/** NEO's count of a chapter's body: a marker is no word. */
export function bodyWords(units: readonly Unit[], notes: Notes): number {
  return sum(units.filter((u): u is Line => u.t === 'line' && !inNote(u, notes.taken)), (line) => {
    // a number within a note stays a number
    const words = line.runs.filter((run) => run.ref === undefined || inNote(line, notes.all) || !notes.taken.has(run.ref));
    return countWords(line.marker + plain(words));
  });
}

// ---- sections -----------------------------------------------------------------------------

/** The sections at a level: a heading above it starts a part, one at it a chapter; null splits on nothing. */
export function sectionsAt(page: Page, level: number | null): Section[] {
  const at = level ?? 0;
  const out: Section[] = [];
  const parts: { level: number; id: string }[] = [];
  let current: Section | null = null;
  // a list or a break before a chapter's first words waits for the chapter
  let held: Unit[] = [];
  // an id says which heading a section starts at, or follows: the check counts headings too
  let headings = 0;
  const start = (kind: Section['kind'], heading: Heading | null) => {
    const id = `${heading ? 'head' : 'lead'}-${headings}`;
    const section: Section = { id, kind, heading, units: held, under: parts.at(-1)?.id ?? null };
    held = [];
    out.push(section);
    return section;
  };
  for (const unit of page.units) {
    if (unit.t === 'heading') headings++;
    if (unit.t === 'heading' && unit.level < at) {
      while (parts.length && parts.at(-1)!.level >= unit.level) parts.pop();
      held = [];
      const part = start('part', unit);
      parts.push({ level: unit.level, id: part.id });
      current = null;
    } else if (unit.t === 'heading' && unit.level === at) current = start('chapter', unit);
    else if (!current && (unit.t === 'break' || unit.t === 'list')) held.push(unit);
    else (current ??= start('chapter', null)).units.push(unit);
  }
  return out;
}

/** What keeps a section out of a book: its own, or that of a footnote it would take in. */
function refusal(page: Page, section: Section, notes: ReadonlySet<string>): Refusal | null {
  const referred = new Set(referring(section.units, notes).flatMap(refsOf));
  const own = [...(section.heading?.bad ?? []), ...section.units.flatMap((u) => (u.t === 'bad' ? [u.bad] : u.t === 'heading' ? u.bad : []))];
  const taken = page.units.flatMap((u) => (u.t === 'bad' && u.ids.some((id) => referred.has(id)) ? [u.bad] : []));
  return own[0] ?? taken[0] ?? null;
}

function rowOf(section: Section, notes: Notes, refused: Refusal | null): Row {
  const { units, heading, id, kind, under } = section;
  const words = kind === 'part' ? 0 : bodyWords(units, notes);
  return {
    id, kind, title: heading && plain(heading.runs), words, refused, startsTicked: words > 0 && !refused, under,
    changes: {
      flags: units.filter((u) => u.t === 'heading' || u.t === 'callout').length,
      links: (heading?.links ?? 0) + sum(units, (u) => ('links' in u ? u.links : 0)),
      lists: units.filter((u) => u.t === 'list').length,
      footnotes: referring(units, notes.all).flatMap(refsOf).filter((id) => notes.all.has(id)).length,
    },
  };
}

/**
 * The rows at a level. A note leaves its place when a picked chapter refers to it, so the words
 * are those of a book of the rows `picked`: every row a book can hold where absent.
 */
export function rowsAt(page: Page, level: number | null, picked?: ReadonlySet<string>): Row[] {
  const sections = sectionsAt(page, level);
  const all = noteIds(page);
  const refused = new Map(sections.map((s) => [s.id, refusal(page, s, all)]));
  const notes = notesFor(all, sections.filter((s) => (picked ? picked.has(s.id) : !refused.get(s.id))));
  const rows = sections.map((s) => rowOf(s, notes, refused.get(s.id)!));
  // from the last, so a part in a part is settled before the one it is in
  for (const part of rows.toReversed()) {
    if (part.kind === 'part') part.startsTicked = !part.refused && rows.some((r) => r.under === part.id && r.startsTicked);
  }
  return rows;
}
