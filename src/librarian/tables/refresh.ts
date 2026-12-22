// One run of the status tables: render each region from the notes' properties, read a changed
// cell back into the note it shows, and splice the tables into their pages. `--check` takes
// the same path up to the writing. A writer's bytes are written over only where the run can
// account for them. Ported from hoard's tables/apply.py. Disk and git arrive as `io`.
import { createHash } from 'node:crypto';
import { FrontmatterError, type Frontmatter } from '../frontmatter.ts';
import { noteHref, noteProperties, pathFrom, propertyTags, textOf } from '../html-note.ts';
import { isFence, key as nameKey, pageName } from '../links.ts';
import { getLogger } from '../log.ts';
import { setProperty } from '../note-props.ts';
import { PageIndex } from '../page-index.ts';
import { type Find, pageFinder } from '../relink-html.ts';
import { type Layout, type Scheme, startsWithAny } from '../scheme.ts';
import type { Note } from '../vault.ts';
import { attr } from './html.ts';
import { type Stray, alike, cellsAt, onlyWords, pageWords, soleLink, strayHeading, strayTag, strayUnder, wordedTopic } from './placed.ts';
import { type Candidate, candidatesOf, select } from './query.ts';
import { type Table, pageOf, parseTable, readCell } from './read-table.ts';
import { type Grid, type Reconciled, type SourceEdit, mergeEdits, reconcileRegion } from './reconcile.ts';
import { type Linking, LIST_SEP, cellHtml, headerText, pageLink, parseCallout, renderCallout, renderTable, valueText } from './render.ts';
import { type Region, type Spec, findRegions } from './spec.ts';

const log = getLogger('librarian.tables');

export interface TablesIo {
  /** A file's text exactly as it is. */
  read(rel: string): string;
  write(rel: string, text: string): void;
  /** Throws where a write of `rel` would be refused. */
  writable(rel: string): void;
  /** The page as the newest commit that changed how often `digest` is in it left it, or null. */
  committed(rel: string, digest: string): string | null;
}

export interface TablesRun {
  /** Every note as the checks read it, and the attachments. */
  notes: readonly Note[];
  attachments: readonly string[];
  layout: Layout;
  scheme: Scheme;
  /** YYYY-MM-DD, for `modified`. */
  today: string;
  check: boolean;
  io: TablesIo;
}

interface Library extends TablesRun {
  index: PageIndex;
  /** The page a name leads to, saying when two pages answer. */
  finder: Find;
  paths: ReadonlySet<string>;
  /** The notes that may be rows, with their properties as the run leaves them. */
  rows: Map<string, Frontmatter>;
  /** Each file as this run first read it; an edited note's, once written, as it will be. */
  held: Map<string, string>;
}

/** What one region carries from the reading of its page to the writing of it. */
interface Work {
  host: string;
  hostFm: Frontmatter;
  region: Region;
  origin: string;
  /** The block's own text, line ends as \n. */
  block: string;
  /** The words each row's page link shows now. */
  words: ReadonlyMap<string, string>;
  renderable: boolean;
  /** What the region's own spec or selection says, without the line. */
  said: string[];
}

interface Host {
  rel: string;
  work: Work[];
}

const digestOf = (block: string) => createHash('sha256').update(block, 'utf8').digest('hex').slice(0, 8);
const lf = (text: string) => text.replace(/\r\n/g, '\n');
const at = (rel: string, line: number | null, message: string) => (line === null ? `${rel}: ${message}` : `${rel}:${line}: ${message}`);

function fileOf(lib: Library, rel: string): string {
  let text = lib.held.get(rel);
  if (text === undefined) lib.held.set(rel, (text = lib.io.read(rel)));
  return text;
}

/** The pages a note's topic links lead to, by the name each reads as, in the note's order. */
function heldTopics(html: string, rel: string): Map<string, string[]> {
  const held = new Map<string, string[]>();
  for (const { name, at, end } of propertyTags(html)) {
    const to = name === 'topics' ? noteHref(attr(html.slice(at, end), 'href') ?? '') : null;
    if (!to) continue;
    const page = pathFrom(rel, to.file);
    held.set(nameKey(page), [...held.get(nameKey(page)) ?? [], page]);
  }
  return held;
}

/**
 * The page a name leads to in one cell or property: the address `row`'s note itself holds
 * for it as a topic, else the one page of that name. A name two pages contest is nobody's.
 */
function finder(lib: Library, row: string | null): (name: string) => string | null {
  const held = row === null ? null : heldTopics(fileOf(lib, row), row);
  return (name) => {
    const pages = name.includes('/') ? undefined : held?.get(nameKey(name));
    if (pages) return pages.length > 1 ? pages.shift()! : pages[0]!;
    return lib.index.resolve(name) ? lib.finder(name).page ?? null : null;
  };
}

/** How the cell of `row` under `key` writes its links. */
const linking = (lib: Library, host: string, row: string, key: string): Linking => ({ path: host, find: finder(lib, key === 'topics' ? row : null) });

// ---- reading cells -----------------------------------------------------------------------

/** A table as the reconciler reads it, its columns under the keys given. */
function gridOf(lib: Library, host: string, table: Table, columns: string[], pageAt: number): Grid {
  return { columns, rows: table.rows.map((row) => ({ ...pageOf(lib, host, row[pageAt] ?? ''), cells: row.map(readCell) })) };
}

const wordsIn = (name: string): string[] => name.toLowerCase().match(/[\p{L}\p{N}'’_-]+/gu) ?? [];

/** Whether a link's words are the page's name or a short form of it: its words, in order, among the name's. */
function shortens(words: string, name: string): boolean {
  const long = wordsIn(name);
  let from = 0;
  return wordsIn(words).length > 0 && wordsIn(words).every((word) => (from = long.indexOf(word, from) + 1) > 0);
}

/** The words the writer's or the converter's page links show, where they still name their page. */
function shownWords(grid: Grid | null, table: Table | null, pageAt: number): Map<string, string> {
  const out = new Map<string, string>();
  for (const [i, row] of (grid?.rows ?? []).entries()) {
    const shown = textOf(table!.rows[i]![pageAt] ?? '').replace(/^\[\[(?:[^\]|]*\|)?|\]\]$/g, '').trim();
    if (row.page !== null && shortens(shown, pageName(row.page))) out.set(row.page, shown);
  }
  return out;
}

// ---- rendering ---------------------------------------------------------------------------

/** The cells of one row as they are to be written. */
function cellsOf(lib: Library, work: Pick<Work, 'host' | 'words'>, spec: Spec, [rel, fm]: Candidate): string[] {
  return spec.columns.map((key) => (key === 'page'
    ? pageLink(work.host, rel, work.words.get(rel) ?? pageName(rel))
    : cellHtml(valueText(fm[key]), linking(lib, work.host, rel, key))));
}

const tableOf = (spec: Spec, rows: readonly string[][]) => renderTable(spec.columns.map(headerText), rows);

function rowsOf(lib: Library, work: Work, spec: Spec): Candidate[] {
  const got = select([...lib.rows], spec, work.hostFm, lib.scheme.draftStatuses);
  work.said.push(...got.findings.filter((f) => !work.said.includes(f)));
  return got.rows;
}

// ---- reading a region ---------------------------------------------------------------------

/** The block the last run wrote, from git: its table as read, and what it recorded. */
interface Written {
  block: string;
  table: Table;
  base: Grid;
  baseVault: Map<string, string>;
  unattributed: Map<string, string>;
}

function recover(lib: Library, work: Work): Written | null {
  const { host, region: { digest } } = work;
  const text = digest === null ? null : lib.io.committed(host, digest);
  for (const region of text === null ? [] : findRegions(text, lib.scheme.vocabulary).regions) {
    const block = lf(text!.slice(region.start, region.end));
    // only a block the stamp is of is what a run wrote: a converted or hand-changed one is not
    if (region.digest !== digest || digestOf(block) !== digest || !region.spec) continue;
    const read = parseTable(block);
    if (!('table' in read)) continue;
    const baseVault = new Map<string, string>();
    const unattributed = new Map<string, string>();
    for (const { target, key, value, old, unattributed: blind } of parseCallout(block)) {
      for (const page of [target, lib.index.resolveAny(target)?.relpath ?? target]) {
        baseVault.set(`${page}\0${key}`, old);
        if (blind) unattributed.set(`${page}\0${key}`, value);
      }
    }
    const base = gridOf(lib, host, read.table, region.spec.columns, region.spec.columns.indexOf('page'));
    return { block, table: read.table, base, baseVault, unattributed };
  }
  log.info(`no earlier write of the region stamped ${digest} in ${host} is in git`);
  return null;
}

// ---- what may be written over -------------------------------------------------------------

/** The line of the page that a place in a region's block is on. */
const lineAt = (lib: Library, work: Work, place: number) => fileOf(lib, work.host).slice(0, work.region.start).split('\n').length + work.block.slice(0, place).split('\n').length - 1;

const NOWHERE = ['which no run wrote there and no note\'s property can hold', 'take it out, or move it outside the markers,'] as const;
const WORDED = ['which gives a topic words of its own, and a topic has none', 'make the link\'s words the page\'s name again, or take the link out,'] as const;

const unplaceable = (lib: Library, work: Work, { at, found, why: [what, remedy] = NOWHERE }: Stray) => `UNPLACEABLE: line ${lineAt(lib, work, at)} holds \`${found}\`, ${what}, so the table is left as it is -- ${remedy} and rerun \`librarian tables\``;

/** What is wrong with the frame of a table, its cells apart: its tags, its headings, what stands under it. */
function strayFrame(lib: Library, work: Work, spec: Spec, table: Table, last: Written | null): string | null {
  const tag = strayTag(work.block, table);
  if (tag) return unplaceable(lib, work, tag);
  // a different number of columns is the reconciler's to report
  const head = table.header.length === spec.columns.length ? strayHeading(work.block, table, spec.columns) : null;
  if (head) return `UNPLACEABLE: line ${lineAt(lib, work, head.at)} heads a column \`${head.found}\` where the spec has \`${head.wanted}\`, so the table is left as it is -- put the headings back in the order of \`columns\`, or empty the block and rerun \`librarian tables\``;
  const under = strayUnder(work.block, last?.block ?? null);
  return under && `UNPLACEABLE: line ${lineAt(lib, work, under.at)}: the block quote under the table holds \`${under.found}\`, which is not as a run wrote it -- move your words outside the markers, delete the block quote, and rerun \`librarian tables\``;
}

/** The first cell that holds something no run wrote and no note can hold. Every row has its page by now. */
function strayCell(lib: Library, work: Work, spec: Spec, table: Table, current: Grid, last: Written | null, now: ReadonlyMap<string, string[]>): Stray | null {
  const starts = cellsAt(work.block);
  const pageAt = spec.columns.indexOf('page');
  for (const [i, row] of table.rows.entries()) {
    const page = current.rows[i]!.page!;
    const left = last?.table.rows[last.base.rows.findIndex((r) => r.page === page)];
    // the words the last run showed for this page, or for one that is gone since: a rename
    const shownBefore = new Set(last?.table.rows.filter((_, n) => [page, null].includes(last.base.rows[n]!.page))
      .map((cells) => pageWords(cells[last.base.columns.indexOf('page')] ?? '')));
    for (const [c, inner] of row.entries()) {
      const key = spec.columns[c]!;
      const was = left?.[last!.base.columns.indexOf(key)];
      if (alike(inner, now.get(page)![c]!) || (was !== undefined && alike(inner, was))) continue;
      const at = starts[(i + 1) * spec.columns.length + c]!;
      const worded = key === 'topics' ? wordedTopic(readCell(inner), lib.rows.get(page)!['topics']) : null;
      if (worded !== null) return { at, found: worded, why: WORDED };
      const fine = c === pageAt
        ? soleLink(inner, work.host, page, finder(lib, null)) && (shortens(pageWords(inner), pageName(page)) || shownBefore.has(pageWords(inner)))
        : onlyWords(inner, cellHtml(readCell(inner), linking(lib, work.host, page, key)), work.host);
      if (!fine) return { at, found: inner };
    }
  }
  return null;
}

interface Reading {
  work: Work;
  edits: SourceEdit[];
  findings: string[];
}

/** One region with a spec: what it should hold, and what its cells ask of the notes. */
function readTable(lib: Library, work: Work, spec: Spec): Reading {
  const reading: Reading = { work, edits: [], findings: [] };
  const rows = rowsOf(lib, work, spec);
  if (work.block.trim() === '') return reading;
  const read = parseTable(work.block);
  const table = 'table' in read ? read.table : null;
  const pageAt = spec.columns.indexOf('page');
  const current = table && gridOf(lib, work.host, table, table.header, pageAt);
  work.words = shownWords(current, table, pageAt);
  const generated = rows.map((row) => cellsOf(lib, work, spec, row));
  const { digest, pending } = work.region;
  // a block that is what the last run stamped holds no edit, however stale it is
  if (!pending && (digestOf(work.block) === digest || work.block === tableOf(spec, generated))) return reading;
  if (current === null) {
    work.renderable = false;
    reading.findings.push('problem' in read ? read.problem : '');
    return reading;
  }
  const got = judge(lib, work, spec, table!, current, rows, generated);
  work.renderable = got.renderable;
  return { work, edits: got.edits, findings: got.findings };
}

/** What a region that has been changed by hand asks of the notes, or why it is left as it is. */
function judge(lib: Library, work: Work, spec: Spec, table: Table, current: Grid, rows: readonly Candidate[], generated: string[][]): Reconciled {
  const last = recover(lib, work);
  // a block that is as the last run stamped it holds only what that run wrote
  const untouched = digestOf(work.block) === work.region.digest;
  const leave = (finding: string): Reconciled => ({ edits: [], findings: [finding], renderable: false });
  const frame = untouched ? null : strayFrame(lib, work, spec, table, last);
  if (frame !== null) return leave(frame);
  const got = reconcileRegion({
    current, spec, origin: work.origin, hostFm: work.hostFm,
    base: last?.base ?? null, baseVault: last?.baseVault ?? new Map(), unattributed: last?.unattributed ?? new Map(),
    generated: rows.map(([relpath, fm], i) => ({ relpath, fm, cells: generated[i]!.map(readCell) })),
  });
  if (untouched || !got.renderable) return got;
  const cell = strayCell(lib, work, spec, table, current, last, new Map(rows.map(([relpath], i) => [relpath, generated[i]!])));
  return cell ? leave(unplaceable(lib, work, cell)) : got;
}

function readRegion(lib: Library, host: string, hostFm: Frontmatter, region: Region, problems: readonly string[]): Reading {
  const block = lf(fileOf(lib, host).slice(region.start, region.end));
  const work: Work = { host, hostFm, region, origin: `${host}:${region.line}`, block, words: new Map(), renderable: true, said: [] };
  if (region.spec) return readTable(lib, work, region.spec);
  // with no spec, the callout may stand only where nothing of anyone's does
  work.said = [...problems];
  work.renderable = block.trim() === '' || (digestOf(block) === region.digest && !region.pending);
  return { work, edits: [], findings: [] };
}

function readHost(lib: Library, rel: string, findings: string[], edits: SourceEdit[]): Host {
  let hostFm: Frontmatter;
  try {
    hostFm = lib.rows.get(rel) ?? noteProperties(fileOf(lib, rel));
  } catch (err) {
    if (!(err instanceof FrontmatterError)) throw err;
    log.warning(`${rel} has properties that do not read: ${err.message}`);
    findings.push(at(rel, null, `this page's properties are malformed (${err.message}) and its hoard-table regions are not serviced this run -- fix them and rerun`));
    return { rel, work: [] };
  }
  const found = findRegions(fileOf(lib, rel), lib.scheme.vocabulary);
  findings.push(...found.findings.map((f) => at(rel, f.line, f.message)));
  const work = found.regions.map((region) => {
    const reading = readRegion(lib, rel, hostFm, region, found.findings.filter((f) => f.line === region.line).map((f) => f.message));
    findings.push(...reading.findings.map((f) => at(rel, region.line, f)));
    edits.push(...reading.edits);
    return reading.work;
  });
  return { rel, work };
}

// ---- markers where no table may be ---------------------------------------------------------

function markdownMarker(text: string): boolean {
  let fenced = false;
  return text.split('\n').some((line) => {
    if (isFence(line)) fenced = !fenced;
    return !fenced && line.startsWith('<!-- hoard-table');
  });
}

/** What to say of a note that holds a marker and cannot host a table, or null. */
function stray(lib: Library, rel: string, markdown: string): string | null {
  const hosts = lib.layout.librarianAuthoredDirs;
  const inHosts = startsWithAny(rel, hosts);
  if (rel.endsWith('.md')) {
    if (!markdownMarker(markdown)) return null;
    if (inHosts) return at(rel, null, 'a hoard-table region opens here, but this page is Markdown and only an HTML note hosts one -- convert it to an HTML note first');
  } else {
    if (inHosts) return null;
    const found = findRegions(fileOf(lib, rel), lib.scheme.vocabulary);
    if (!found.regions.length && !found.findings.length) return null;
  }
  return at(rel, null, `a hoard-table region opens here, but ${rel} is outside the zones that may host one -- only ${hosts.map((d) => `\`${d}\``).join(' and ')} pages may carry a table region; move it to one of those, or remove the marker`);
}

// ---- writing the notes ---------------------------------------------------------------------

/** Each staged edit applied to its note's text, a refusal recorded on the edit. Nothing is written. */
function predict(lib: Library, edits: readonly SourceEdit[], findings: string[]): { after: Map<string, string>; lines: string[] } {
  const after = new Map<string, string>();
  const lines: string[] = [];
  // `modified` last: any other write to a note dates it, over a day that was typed
  const dated = (e: SourceEdit) => Number(e.key === 'modified');
  for (const edit of edits.filter((e) => e.refused === null).toSorted((a, b) => dated(a) - dated(b))) {
    const { relpath, key, value, old } = edit;
    const got = setProperty(after.get(relpath) ?? fileOf(lib, relpath), key, value, { today: lib.today, vocabulary: lib.scheme.vocabulary, path: relpath, find: finder(lib, relpath) });
    if (got.refused !== null) {
      edit.refused = got.refused;
      findings.push(at(relpath, null, got.refused));
    } else if (got.wrote) {
      after.set(relpath, got.html);
      lines.push(`${relpath}: ${key}: ${old} -> ${typeof value === 'string' ? value : value.join(LIST_SEP)}`);
    }
  }
  return { after, lines };
}

/** Takes out of the writes, and refuses, a note that changed since this run read it. */
function dropChanged(lib: Library, after: Map<string, string>, edits: readonly SourceEdit[], findings: string[]): void {
  for (const rel of after.keys()) {
    if (lib.io.read(rel) === lib.held.get(rel)) continue;
    const why = 'Not written: the note changed while this run was working on it -- rerun `librarian tables`.';
    for (const edit of edits.filter((e) => e.relpath === rel)) edit.refused ??= why;
    findings.push(at(rel, null, why));
    after.delete(rel);
  }
}

// ---- writing the pages ---------------------------------------------------------------------

/** The block a region is to hold, or null to leave it. */
function finalBlock(lib: Library, work: Work, refused: readonly SourceEdit[]): { block: string; pending: boolean } | null {
  const { spec } = work.region;
  if (!work.renderable) return null;
  if (!spec) return { block: renderCallout(work.said, []), pending: false };
  const rows = rowsOf(lib, work, spec);
  const cells = rows.map((row) => cellsOf(lib, work, spec, row));
  const failures = [];
  // a refused cell stays as it was typed, over the vault's own value
  for (const edit of refused) {
    const row = rows.findIndex(([rel]) => rel === edit.relpath);
    if (!spec.columns.includes(edit.key)) continue;
    if (row === -1) {
      // nowhere to write what was typed, so the table that holds it stays
      work.said.push(`\`${edit.relpath}\`'s \`${edit.key}\` value \`${valueText(edit.value)}\` was not written (${edit.refused}) and its row no longer matches the table's filter, so the table is left as it is -- put the value in the note yourself, take the row out of the table, and rerun \`librarian tables\``);
      return null;
    }
    cells[row]![spec.columns.indexOf(edit.key)] = cellHtml(valueText(edit.value), linking(lib, work.host, edit.relpath, edit.key));
    failures.push({ page: pageName(edit.relpath), key: edit.key, value: edit.value, old: edit.old, reason: edit.refused! });
  }
  const callout = renderCallout([], failures);
  return { block: callout ? `${tableOf(spec, cells)}\n\n${callout}` : tableOf(spec, cells), pending: failures.length > 0 };
}

/** The page with one region's block and closing marker replaced, one blank line after the spec. */
function splice(html: string, region: Region, block: string, pending: boolean): string {
  const eol = html.includes('\r\n') ? '\r\n' : '\n';
  const closing = `<!-- /hoard-table ${digestOf(block)}${pending ? ' pending' : ''} -->`;
  return `${html.slice(0, region.after)}${eol}${eol}${block.replace(/\n/g, eol)}${eol}${closing}${html.slice(region.closeEnd)}`;
}

/** A page rendered afresh and not yet written: the text it was made from, the text it is to hold. */
interface Rendered {
  rel: string;
  was: string;
  out: string;
  changed: number;
}

/** Renders every region of a page; returns it where it is to be written. */
function renderHost(lib: Library, { rel, work }: Host, text: string, edits: readonly SourceEdit[], findings: string[], stale: string[]): Rendered[] {
  let out = text;
  let changed = 0;
  // found again, for a property written into the head has moved them; from the last back, so the earlier keep their places
  const places = findRegions(text, lib.scheme.vocabulary).regions;
  for (const [i, one] of [...work.entries()].toReversed()) {
    const { region, block: held, origin } = one;
    const made = finalBlock(lib, one, edits.filter((e) => e.refused !== null && e.origins.includes(origin)));
    findings.push(...one.said.filter(() => region.spec).map((message) => at(rel, region.line, message)));
    if (!made || (made.block === held && digestOf(held) === region.digest && made.pending === region.pending)) continue;
    changed++;
    out = splice(out, places[i]!, made.block, made.pending);
    if (lib.check) stale.push(at(rel, region.line, `STALE -- the generator would rewrite this ${region.spec ? 'table' : 'region\'s callout'}; rerun \`librarian tables\` to refresh it.`));
  }
  return changed && !lib.check ? [{ rel, was: text, out, changed }] : [];
}

/** Writes a rendered page, unless it changed meanwhile; returns the regions rewritten. */
function writeHost(lib: Library, { rel, was, out, changed }: Rendered, findings: string[]): number {
  if (lib.io.read(rel) !== was) {
    findings.push(at(rel, null, 'the page changed while this run was working on it, so nothing was written to it; rerun `librarian tables` once it has settled'));
    return 0;
  }
  lib.io.write(rel, out);
  log.info(`wrote ${rel} (${changed} region(s))`);
  return changed;
}

/** Writes the notes and then the pages. Every file is asked for before the first is written, so that a refusal leaves the library as it was. */
function writeAll(lib: Library, after: ReadonlyMap<string, string>, pages: readonly Rendered[], findings: string[]): number {
  for (const rel of [...after.keys(), ...pages.map((p) => p.rel)]) lib.io.writable(rel);
  for (const [rel, text] of after) lib.io.write(rel, text);
  return pages.reduce((n, page) => n + writeHost(lib, page, findings), 0);
}

/** The whole run: the report's lines, and whether the exit is to be 1. */
export function refresh(run: TablesRun): { lines: string[]; dirty: boolean } {
  const lib: Library = {
    ...run, index: PageIndex.fromNotes(run.notes, run.attachments), finder: pageFinder(run.notes, run.attachments, run.layout),
    paths: new Set(run.notes.map(([rel]) => rel)), rows: new Map(), held: new Map(),
  };
  lib.rows = new Map(candidatesOf(run.notes, run.layout));
  const findings: string[] = [];
  const edits: SourceEdit[] = [];
  const hosts: Host[] = [];
  for (const [rel, markdown] of run.notes) {
    const said = stray(lib, rel, markdown);
    if (said !== null) findings.push(said);
    else if (rel.endsWith('.html') && startsWithAny(rel, run.layout.librarianAuthoredDirs)) hosts.push(readHost(lib, rel, findings, edits));
  }
  const merged = mergeEdits(edits);
  findings.push(...merged.findings);
  const { after, lines } = predict(lib, merged.edits, findings);
  if (!run.check) dropChanged(lib, after, merged.edits, findings);
  // the tables are rendered from what each note will hold: its properties, and where its topic links lead
  for (const [rel, text] of after) {
    lib.held.set(rel, text);
    if (lib.rows.has(rel)) lib.rows.set(rel, noteProperties(text));
  }
  const stale: string[] = [];
  const pages = hosts.flatMap((host) => renderHost(lib, host, lib.held.get(host.rel)!, merged.edits, findings, stale));
  const written = run.check ? 0 : writeAll(lib, after, pages, findings);
  log.info(`${hosts.length} host page(s), ${hosts.reduce((n, h) => n + h.work.length, 0)} region(s), ${merged.edits.length} edit(s) staged, ${after.size} note(s) edited, ${written} region(s) rewritten`);
  const report = run.check ? [...findings, ...stale, ...lines] : findings;
  return { lines: report, dirty: report.length > 0 };
}
