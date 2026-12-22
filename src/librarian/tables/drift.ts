// Hub entries that no table on the hub shows. A hub's tables select by properties alone, so a
// note the hub lists but whose `project` (or `setting`) lacks the hub's own value never
// reaches one. A report with the `setkey --append` that fixes each, not a check: it leaves the
// exit status alone. Ported from hoard's tables/drift.py. Pure.
import { type Frontmatter, split } from '../frontmatter.ts';
import { noteBlocks, noteProperties } from '../html-note.ts';
import { getLogger } from '../log.ts';
import { PageIndex } from '../page-index.ts';
import type { Layout, Scheme } from '../scheme.ts';
import type { Note } from '../vault.ts';
import { type Candidate, candidatesOf, matches, select } from './query.ts';
import { type Known, pageOf } from './read-table.ts';
import { valueText } from './render.ts';
import { type Spec, findRegions } from './spec.ts';

const log = getLogger('librarian.tables.drift');

/** The folder of the hubs. */
const HUBS = 'projects/';
/** Sections that say where a note is registered or what is missing: a link there is no entry. */
const FOOTERS = new Set(['filing', 'provenance', 'gaps', 'attested in']);

export interface DriftInput {
  notes: readonly Note[];
  attachments: readonly string[];
  layout: Layout;
  scheme: Scheme;
  /** A file's text exactly as it is. */
  read(rel: string): string;
}

/** The link a list item opens with, by its address or typed. */
const OPENING = /^(?:<a\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/a\s*>|\[\[[^\]]*\]\])/i;

/** The line and the opening link of each list item that has one, outside the footer sections: a link further along is no entry. */
function* entries(html: string): Generator<{ line: number; inner: string }> {
  let footer = false;
  for (const block of noteBlocks(html)) {
    if (block.kind === 'h1' || block.kind === 'h2') footer = FOOTERS.has(block.text.trim().toLowerCase());
    else if (!footer && !block.quoted && block.kind === 'li') {
      const link = OPENING.exec(block.inner)?.[0];
      if (link !== undefined) yield { line: html.slice(0, block.start).split('\n').length, inner: link };
    }
  }
}

/** The first `self` key, with the hub's value, that alone keeps a note out of a table; null where none would take it. */
function missing(fm: Frontmatter, specs: readonly Spec[], hostFm: Frontmatter): [key: string, value: string] | null {
  for (const { where } of specs) {
    const others = Object.fromEntries(Object.entries(where).filter(([, v]) => v !== 'self'));
    if (!matches(fm, others, hostFm)) continue;
    const key = Object.keys(where).find((k) => where[k] === 'self' && (hostFm[k] ?? null) !== null && !matches(fm, { [k]: 'self' }, hostFm));
    if (key === undefined) continue;
    const held = hostFm[key];
    return [key, valueText(Array.isArray(held) ? held[0] : held)];
  }
  return null;
}

/** A word of a shell command, quoted where it needs to be, as Python's shlex.quote writes it. */
const quoted = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'"'"'`)}'`);

interface Library extends Known {
  candidates: Candidate[];
  rows: Map<string, Frontmatter>;
  ladder: readonly string[];
}

function hubLines(lib: Library, rel: string, html: string, specs: readonly Spec[]): string[] {
  const hostFm = lib.rows.get(rel) ?? {};
  const shown = new Set(specs.flatMap((spec) => select(lib.candidates, spec, hostFm, lib.ladder).rows.map(([path]) => path)));
  const out: string[] = [];
  for (const { line, inner } of entries(html)) {
    const { page, typed } = pageOf(lib, rel, inner);
    const fm = page === null || shown.has(page) ? undefined : lib.rows.get(page);
    const fix = fm && missing(fm, specs, hostFm);
    if (!fix) continue;
    const [key, value] = fix;
    out.push(`${rel}:${line}: [[${typed.split('#')[0]}]] is listed here but no table on this page shows it, because its \`${key}\` does not name \`${value}\`; \`librarian setkey --append ${quoted(page!)} ${key} ${quoted(value)}\` adds it`);
  }
  return out;
}

/** One report line for each hub entry that no table on its hub shows. */
export function unshownEntries({ notes, attachments, layout, scheme, read }: DriftInput): string[] {
  const candidates = candidatesOf(notes, layout, (rel, markdown) => (rel.endsWith('.html') ? noteProperties(read(rel)) : split(markdown).fm ?? {}));
  const lib: Library = {
    candidates, rows: new Map(candidates), ladder: scheme.draftStatuses,
    paths: new Set(notes.map(([rel]) => rel)), index: PageIndex.fromNotes(notes, attachments),
  };
  const out = notes.filter(([rel]) => rel.startsWith(HUBS) && rel.endsWith('.html')).flatMap(([rel]) => {
    const html = read(rel);
    const specs = findRegions(html, scheme.vocabulary).regions.flatMap((r) => r.spec ?? []);
    return specs.length ? hubLines(lib, rel, html, specs) : [];
  });
  log.info(`${out.length} hub entr(ies) no table shows`);
  return out;
}
