// The table regions of a note: an opening `<!-- hoard-table` comment holding a YAML spec,
// the generated block, and a closing `<!-- /hoard-table DIGEST [pending] -->` comment.
// Anything that cannot be read is a finding, never skipped in silence. Offsets index the
// file's own text. Ported from hoard's tables/spec.py. Pure.
import { FrontmatterError, isMapping, loadYaml } from '../frontmatter.ts';
import { getLogger } from '../log.ts';
import { type Token, attr, tokens } from './html.ts';

const log = getLogger('librarian.tables.spec');

export interface Spec {
  where: Record<string, unknown>;
  columns: string[];
  sort?: string;
}

export interface Region {
  /** The line the opening marker is on. */
  line: number;
  /** Null where the spec would not read: the region stays, to carry the report. */
  spec: Spec | null;
  digest: string | null;
  pending: boolean;
  /** Where the spec comment ends, and where the closing comment starts and ends. */
  after: number;
  close: number;
  closeEnd: number;
  /** The block between them, the spec's line and the one blank line after it left out. */
  start: number;
  end: number;
}

export interface Finding {
  line: number | null;
  message: string;
}

const OPEN = /^ hoard-table(?=\s|$)/;
const CLOSE = ' /hoard-table';

/** The stamp of a closing marker, or the word in it that no run writes. */
function stampOf(words: string): { digest: string | null; pending: boolean } | { bad: string } {
  const out = { digest: null as string | null, pending: false };
  for (const [at, word] of words.split(/\s+/).filter(Boolean).entries()) {
    if (at === 0 && /^[0-9a-f]{8}$/.test(word)) out.digest = word;
    else if (at === 1 && out.digest && word === 'pending') out.pending = true;
    else if (at === 0 && word === 'pending') out.pending = true;
    else return { bad: word };
  }
  return out;
}

function blockBounds(html: string, after: number, close: number): { start: number; end: number } {
  let start = after;
  for (let n = 0; n < 2; n++) start += /^[ \t]*\r?\n/.exec(html.slice(start, close))?.[0].length ?? 0;
  const end = close - (/\r?\n$/.exec(html.slice(0, close))?.[0].length ?? 0);
  return { start, end: Math.max(start, end) };
}

const lineOf = (html: string, at: number) => html.slice(0, at).split('\n').length;

const unclosed = 'the hoard-table region opened here is unclosed -- add a closing `<!-- /hoard-table -->` comment, or delete the opening one if the table is not wanted';

/** The region two marker comments make, or the finding that says why there is none. */
function regionOf(html: string, open: Token, close: Token, vocabulary: readonly string[], findings: Finding[]): Region[] {
  const line = lineOf(html, open.at);
  const stamp = stampOf(close.comment!.slice(CLOSE.length));
  if ('bad' in stamp) {
    findings.push({ line, message: `the closing marker carries the unrecognised token \`${stamp.bad}\` -- it reads \`<!-- /hoard-table DIGEST [pending] -->\`; fix or remove the token` });
    return [];
  }
  const words = open.comment!;
  const { spec, problem } = parseSpec(words.includes('\n') ? words.slice(words.indexOf('\n') + 1) : '', vocabulary);
  if (problem !== null) findings.push({ line, message: problem });
  return [{ line, spec, ...stamp, after: open.end, close: close.at, closeEnd: close.end, ...blockBounds(html, open.end, close.at) }];
}

/** Every region of a note, in order. One inside the writer's own callout is left alone, and said. */
export function findRegions(html: string, vocabulary: readonly string[]): { regions: Region[]; findings: Finding[] } {
  const regions: Region[] = [];
  const findings: Finding[] = [];
  const quotes: boolean[] = [];
  let open: Token | null = null;
  for (const token of tokens(html)) {
    if (token.tag === 'blockquote') {
      if (token.closing) quotes.pop();
      else quotes.push(attr(token.attrs, 'data-callout')?.toLowerCase() === 'human');
    } else if (open && token.comment?.startsWith(CLOSE)) {
      regions.push(...regionOf(html, open, token, vocabulary, findings));
      open = null;
    } else if (!open && token.comment !== null && OPEN.test(token.comment)) {
      if (quotes.includes(true)) findings.push({ line: lineOf(html, token.at), message: 'a hoard-table region here sits inside a human callout, so the generator skips it -- move it out of the callout if it should be generated' });
      else open = token;
    }
  }
  if (open) findings.push({ line: lineOf(html, open.at), message: unclosed });
  return { regions, findings };
}

const INSIDE = 'the spec inside the opening `<!-- hoard-table` comment';
const scalar = (v: unknown) => v !== null && v !== undefined && !Array.isArray(v) && !isMapping(v);

function whereProblem(where: unknown): string | null {
  if (where === undefined || where === null) return 'spec has no `where` key -- add one, e.g. `where: {project: self}`';
  if (!isMapping(where)) return 'the spec\'s `where` is not a mapping -- write one `key: value` line per filter';
  if ('page' in where) return 'the spec\'s `where` names the reserved `page`, each row\'s identity -- filter on a property such as `project`';
  const bad = Object.keys(where).find((k) => !scalar(where[k]));
  return bad === undefined ? null : `the spec's \`where\` value for \`${bad}\` is not a scalar -- give \`${bad}\` one value, or \`self\``;
}

function columnsProblem(columns: unknown, vocabulary: readonly string[]): string | null {
  if (columns === undefined || columns === null) return 'spec has no `columns` key -- add one, e.g. `columns: [page, draft_status]`';
  if (!Array.isArray(columns) || columns.some((c) => typeof c !== 'string')) return 'the spec\'s `columns` is not a list of keys -- write it as `columns: [page, draft_status]`';
  if (!columns.length) return 'the spec\'s `columns` list is empty -- add at least `page`';
  const outside = (columns as string[]).find((c) => c !== 'page' && !vocabulary.includes(c));
  return outside === undefined ? null : `the spec's \`columns\` names \`${outside}\`, which is not in the vocabulary -- use a property key or the reserved \`page\``;
}

function sortProblem(sort: unknown, columns: unknown): string | null {
  if (sort === undefined || sort === null) return null;
  if (typeof sort !== 'string') return 'the spec\'s `sort` is not a column name';
  return Array.isArray(columns) && !columns.includes(sort) ? `the spec's \`sort\` names \`${sort}\`, which is not in its \`columns\`` : null;
}

function yamlOf(text: string): { value: unknown } | { problem: string } {
  try {
    return { value: loadYaml(text) };
  } catch (err) {
    if (!(err instanceof FrontmatterError)) throw err;
    log.warning(`hoard-table spec YAML failed to parse: ${err.message}`);
    return { problem: `${INSIDE} is not valid YAML (${err.message.replace(/^malformed frontmatter: /, '')})` };
  }
}

/** The spec a comment holds, or the first thing wrong with it: a half-read spec renders nothing. */
export function parseSpec(text: string, vocabulary: readonly string[]): { spec: Spec | null; problem: string | null } {
  const read = yamlOf(text);
  if ('problem' in read) return { spec: null, problem: read.problem };
  const parsed = read.value;
  if (!isMapping(parsed)) return { spec: null, problem: `${INSIDE} is not a YAML mapping -- write \`where:\` and \`columns:\` keys` };
  const { where, columns, sort } = parsed;
  const problem = whereProblem(where) ?? columnsProblem(columns, vocabulary) ?? sortProblem(sort, columns);
  if (problem !== null) return { spec: null, problem };
  return { spec: { where, columns, ...(typeof sort === 'string' ? { sort } : {}) } as Spec, problem: null };
}
