// Which notes a region shows. The one implementation of its `where`: the reconciler asks it
// the same question of a note with an edit applied. Ported from hoard's tables/query.py. Pure.
import { FrontmatterError, type Frontmatter, isMapping, split } from '../frontmatter.ts';
import { pageName } from '../links.ts';
import { getLogger } from '../log.ts';
import { byCodePoint, casefold } from '../py.ts';
import { type Layout, startsWithAny } from '../scheme.ts';
import type { Note } from '../vault.ts';
import { valueText } from './render.ts';
import type { Spec } from './spec.ts';

const log = getLogger('librarian.tables.query');

export type Candidate = readonly [relpath: string, fm: Frontmatter];

/** Keys matched on a slash prefix: `tide` takes `tide/neap`, never `tideway`. */
const PREFIX_KEYS = new Set(['setting', 'project']);

/** Whether a note may be a row: not one set aside, captured, kept as it is or tooling's. */
export function isCandidate(relpath: string, layout: Layout): boolean {
  return !relpath.startsWith('.')
    && !startsWithAny(relpath, [...layout.asIsDirs, layout.deprecatedDir, ...layout.captureDirs, '_meta/', '_sync/']);
}

export function candidatesOf(notes: Iterable<Note>, layout: Layout,
  propertiesOf: (relpath: string, text: string) => Frontmatter = (_, text) => split(text).fm ?? {}): Candidate[] {
  const out: Candidate[] = [];
  for (const [relpath, text] of notes) {
    if (!isCandidate(relpath, layout)) continue;
    try {
      out.push([relpath, propertiesOf(relpath, text)]);
    } catch (err) {
      if (!(err instanceof FrontmatterError)) throw err;
      log.info(`${relpath} has properties that do not read and is no row (lint FM2 reports it)`);
    }
  }
  return out;
}

const scalarText = (v: unknown) => (v === null || v === undefined || Array.isArray(v) || isMapping(v) ? null : typeof v === 'string' ? v : valueText(v));

/** Whether a note's value has what is wanted; a list on either side means any of it. */
function holds(key: string, value: unknown, wanted: unknown): boolean {
  if (Array.isArray(wanted)) return wanted.some((w) => holds(key, value, w));
  if (Array.isArray(value)) return value.some((v) => holds(key, v, wanted));
  const [text, want] = [scalarText(value), scalarText(wanted)];
  if (text === null || want === null) return false;
  return text === want || (PREFIX_KEYS.has(key) && text.startsWith(`${want}/`));
}

/** Whether a note passes a `where`, `self` being the hub's own value; a hub with none takes nothing. */
export function matches(fm: Frontmatter, where: Spec['where'], hostFm: Frontmatter): boolean {
  return Object.entries(where).every(([key, wanted]) => holds(key, fm[key], wanted === 'self' ? hostFm[key] ?? null : wanted));
}

/** The rows of a region in the order it renders them, and what to say of its `self`. */
export function select(candidates: readonly Candidate[], spec: Spec, hostFm: Frontmatter, ladder: readonly string[]): { rows: Candidate[]; findings: string[] } {
  const findings = Object.entries(spec.where)
    .filter(([key, wanted]) => wanted === 'self' && (hostFm[key] ?? null) === null)
    .map(([key]) => `host page carries no \`${key}\`: add one, or name a literal value in the spec`);
  const by = spec.sort ?? spec.columns[0]!;
  // the ladder's rungs in order; a gap or a word off the ladder comes after them
  const rank = (text: string) => {
    if (by !== 'draft_status') return text === '' ? 1 : 0;
    const rung = ladder.indexOf(text);
    return rung === -1 ? ladder.length : rung;
  };
  const rows = candidates.filter(([, fm]) => matches(fm, spec.where, hostFm))
    .map((row) => ({ row, text: valueText(by === 'page' ? pageName(row[0]) : row[1][by]) }))
    .sort((a, b) => rank(a.text) - rank(b.text) || byCodePoint(casefold(a.text), casefold(b.text))
      || byCodePoint(a.text, b.text) || byCodePoint(a.row[0], b.row[0]))
    .map(({ row }) => row);
  return { rows, findings };
}
