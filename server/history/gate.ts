// The pre-commit gate: the checks every commit runs over the files it stages. A page
// (an .html file of any tree, pages/identity.ts) is HTML with its frontmatter in a sidecar,
// or in its own <meta> tags for an ordinary HTML note, so of hoard's lint only the frontmatter rules still have their
// input; the rest read Markdown lines and callouts. Prose is never judged: the gate reads
// a page only for the block ids and the citations ([[Page#^id]]) it holds.
//
// What a finding does is the commit's business (commit.ts): a writer's commit logs it
// and goes ahead, a librarian edit is refused.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  validateHoardChangeV1, validateHoardMarksV1, validateHoardPageV1,
} from '../../src/generated/validators.cjs';
import { FrontmatterError } from '../../src/librarian/frontmatter.ts';
import { isHtmlNote, noteProperties } from '../../src/librarian/html-note.ts';
import { checkNote } from '../../src/librarian/lint.ts';
import { ManifestError, parseManifest } from '../../src/librarian/manifest.ts';
import { type Scheme, schemeFrom } from '../../src/librarian/scheme.ts';
import { isUnread, PageRefused, parseId, READ_TREES, titleOf, TREES, type Tree } from '../../src/hoard/pages/identity.ts';
import { titleIndex, type Titled } from '../../src/hoard/pages/titles.ts';
import { SCHEME_FILE } from '../../src/hoard/scheme-file.ts';
import { linkOn } from './links.ts';
import { blockIds, citationsIn } from './citations.ts';
import { LIBRARY_LAYOUT, PAGE_PATH } from './layout.ts';

export type GateRule = 'Sidecar-Fits-Its-Schema' | 'Frontmatter-Fits-The-Scheme' | 'Block-Ids-Citable' | 'Citations-Resolve' | 'Hoard-Check-Passes';

export interface Finding {
  /** The file, relative to the library, with forward slashes. */
  path: string;
  rule: GateRule;
  message: string;
}

export interface StagedFile {
  path: string;
  text: string;
}

export interface CheckContext {
  /** The library's .neo/scheme.json, or null when it has none; read only if a page is staged. */
  schemeText(): string | null;
  /**
   * Every page of the library, of every tree; called at most once, and only when a staged
   * page holds a citation. Absent, no citation is judged.
   */
  pages?(): Titled[];
  /** A page's html by id, or null when it is not there. */
  pageHtml?(id: string): string | null;
}

export { SCHEME_FILE };

type Validator = { (data: unknown): boolean; errors?: { instancePath: string; message?: string }[] | null };

// A page's frontmatter lives in its sidecar, in the page store, or in the file itself for an
// ordinary HTML note. The patterns leave out the rename journal, .neo/pages/.rename.json.
const IN_TREE = String.raw`(?:${TREES.join('|')})\/(?:[^/.][^/]*\/)*[^/.][^/]*\.html\.json$`;
const PAGE_SIDECAR = new RegExp(String.raw`^\.neo\/pages\/${IN_TREE}`);
const PAGE_MARKS = new RegExp(String.raw`^\.neo\/marks\/${IN_TREE}`);
const SIDECARS: { match: RegExp; validate: Validator }[] = [
  { match: /^\.neo\/book-[^/]+\/chapters\/[^/]+\.json$/, validate: validateHoardMarksV1 },
  { match: PAGE_SIDECAR, validate: validateHoardPageV1 },
  { match: PAGE_MARKS, validate: validateHoardMarksV1 },
];
const BLOCK_ID = /\sdata-block="([^"]*)"/g;
// What a citation's [[Page#^id]] can name, as wiki/convert.ts reads a page's own ^id.
const CITABLE = /^[A-Za-z0-9-]+$/;
// FN1 and AT2 judge a page's path and a generator on an author body; neither applies to
// a sidecar whose page path is made up here.
const FRONTMATTER_RULE = /^(?:FM|PR)\d+ /;

/** A note's file, which the gate judges and a citation can name: a safe page id of a tree of notes, so no blank. */
function isPageFile(rel: string): boolean {
  if (!(TREES as readonly string[]).includes(rel.slice(0, rel.indexOf('/'))) || isUnread(rel)) return false;
  try {
    parseId(rel);
    return true;
  } catch (err) {
    if (err instanceof PageRefused) return false;
    throw err;
  }
}

const why =(v: Validator) => (v.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? 'is invalid'}`).join('; ');

function parsed(text: string): { value: unknown } | { error: string } {
  try {
    return { value: JSON.parse(text) };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

function checkSidecar(file: StagedFile, validate: Validator): string | null {
  const read = parsed(file.text);
  if ('error' in read) return `will not parse: ${read.error}`;
  return validate(read.value) ? null : `does not fit its schema: ${why(validate)}`;
}

function checkChanges(text: string): string | null {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.trim()) continue;
    const bad = checkSidecar({ path: '', text: lines[i]! }, validateHoardChangeV1);
    if (bad) return `line ${i + 1} ${bad}`;
  }
  return null;
}

function checkManifest(text: string): string | null {
  try {
    parseManifest(text);
    return null;
  } catch (err) {
    if (!(err instanceof ManifestError)) throw err;
    return err.message;
  }
}

// A repeated id is not judged: the first paragraph holding it owns it, as Enter copies
// the attribute onto the new paragraph (wiki/convert.ts).
function uncitableIds(file: StagedFile): Finding[] {
  return [...file.text.matchAll(BLOCK_ID)].map((m) => m[1]!).filter((id) => !CITABLE.test(id))
    .map((id) => ({ path: file.path, rule: 'Block-Ids-Citable' as const, message: `block id '${id}' cannot be cited (letters, digits and hyphens only)` }));
}

// JSON is YAML, so the frontmatter goes back into a note as a flow mapping that reads
// back exactly: every string stays a string.
function frontmatterFindings(file: StagedFile, frontmatter: unknown, scheme: Scheme): Finding[] {
  const text = frontmatter === null ? '' : `---\n${JSON.stringify(frontmatter)}\n---\n`;
  const prefix = `${PAGE_PATH}: `;
  return checkNote(PAGE_PATH, text, { scheme, layout: LIBRARY_LAYOUT })
    .map((f) => (f.startsWith(prefix) ? f.slice(prefix.length) : f))
    .filter((f) => FRONTMATTER_RULE.test(f))
    .map((message) => ({ path: file.path, rule: 'Frontmatter-Fits-The-Scheme' as const, message }));
}

/** The frontmatter findings of an ordinary HTML note, whose properties are in the file; none for NEO's own pages. */
function noteFindings(file: StagedFile, scheme: () => Scheme | null): Finding[] {
  if (!isHtmlNote(file.text)) return [];
  const judged = scheme();
  if (!judged) return [];
  try {
    return frontmatterFindings(file, noteProperties(file.text), judged);
  } catch (err) {
    if (!(err instanceof FrontmatterError)) throw err;
    return [{ path: file.path, rule: 'Frontmatter-Fits-The-Scheme', message: err.message }];
  }
}

/** Findings for the staged files, in the order given; none for a file the gate has no rule for. */
export function checkFiles(files: readonly StagedFile[], context: CheckContext): Finding[] {
  const findings: Finding[] = [];
  const sidecar = (path: string, message: string | null) => {
    if (message) findings.push({ path, rule: 'Sidecar-Fits-Its-Schema', message });
  };
  // A library that names no scheme has made no promise about its frontmatter, so none is
  // judged: the neutral scheme would flag every imported page's own vocabulary.
  let scheme: Scheme | null | undefined;
  const schemeOnce = (): Scheme | null => {
    if (scheme !== undefined) return scheme;
    scheme = null;
    const text = context.schemeText();
    if (text === null) return scheme;
    try {
      scheme = schemeFrom(JSON.parse(text), SCHEME_FILE);
    } catch (err) {
      sidecar(SCHEME_FILE, `will not load, so no frontmatter is judged: ${(err as Error).message}`);
    }
    return scheme;
  };

  // The library is listed once, and only for a page that cites; a staged page counts as
  // listed and is read from the commit, not the disk.
  const staged = new Map(files.filter((f) => isPageFile(f.path)).map((f) => [f.path, f.text]));
  let titles: ReturnType<typeof titleIndex<Titled>> | null | undefined;
  const titlesOnce = () => {
    if (titles !== undefined || !context.pages) return titles ?? null;
    const listed = context.pages();
    const known = new Set(listed.map((p) => p.id));
    const extra = [...staged.keys()].filter((id) => !known.has(id))
      .map((id) => ({ id, tree: id.slice(0, id.indexOf('/')) as Tree, title: titleOf(id) }));
    titles = titleIndex([...listed, ...extra]);
    return titles;
  };
  const htmlOf = (id: string) => staged.get(id) ?? context.pageHtml?.(id) ?? null;

  for (const file of files) {
    if (staged.has(file.path)) {
      findings.push(...uncitableIds(file), ...noteFindings(file, schemeOnce));
      const cites = citationsIn(file.text);
      const index = cites.length ? titlesOnce() : null;
      for (const c of cites) {
        if (!index) break;
        const target = index.resolve(c.target);
        const message = !target ? `${c.link} names no page`
          : blockIds(htmlOf(target.id) ?? '').has(c.id) ? null : `${c.link} names no block '${c.id}' in ${target.id}`;
        if (message) findings.push({ path: file.path, rule: 'Citations-Resolve', message });
      }
    } else if (file.path === '.neo/changes.jsonl') {
      sidecar(file.path, checkChanges(file.text));
    } else if (file.path === '.neo/manifest.jsonl') {
      sidecar(file.path, checkManifest(file.text));
    } else if (file.path === SCHEME_FILE) {
      const read = parsed(file.text);
      if ('error' in read) sidecar(file.path, `will not parse: ${read.error}`);
      else {
        try {
          schemeFrom(read.value, SCHEME_FILE);
        } catch (err) {
          sidecar(file.path, (err as Error).message);
        }
      }
    } else {
      const kind = SIDECARS.find((s) => s.match.test(file.path));
      if (!kind) continue;
      const bad = checkSidecar(file, kind.validate);
      sidecar(file.path, bad);
      if (!bad && PAGE_SIDECAR.test(file.path)) {
        const judged = schemeOnce();
        const page = JSON.parse(file.text) as { frontmatter: unknown };
        if (judged) findings.push(...frontmatterFindings(file, page.frontmatter, judged));
      }
    }
  }
  return findings;
}

const SHOWN = 20;

/** The findings box's words: held files first, then one line per finding, cut at SHOWN lines. */
export function describeFindings(findings: readonly Finding[], held: readonly string[]): { message: string; detail: string } {
  if (!findings.length && !held.length) {
    return {
      message: 'No file committed since NEO started has a finding.',
      detail: 'NEO checks the wiki\'s pages and hoard\'s files each time it commits.',
    };
  }
  const counts = [
    findings.length ? `${findings.length} finding${findings.length === 1 ? '' : 's'}` : '',
    held.length ? `${held.length} librarian edit${held.length === 1 ? '' : 's'} held out of history until ${held.length === 1 ? 'it is' : 'they are'} fixed` : '',
  ].filter(Boolean);
  const lines = [
    ...(held.length ? ['Held out of history:', ...held, ...(findings.length ? [''] : [])] : []),
    ...findings.map((f) => `${f.path}: ${f.message}`),
  ];
  const cut = lines.length > SHOWN ? [...lines.slice(0, SHOWN), `and ${lines.length - SHOWN} more, in neo-errors.log.`] : lines;
  return { message: `${counts.join(', and ')}.`, detail: cut.join('\n') };
}

/** A librarian edit the gate refused: nothing was committed, and these are why. */
export class GateRefused extends Error {
  override name = 'GateRefused';
  readonly findings: Finding[];
  /** Nothing was found: hoard's check could not run, so the same edit may pass later. */
  readonly unrun: boolean;

  constructor(findings: Finding[], unrun = false) {
    super(`the gate refused the librarian's edit: ${findings.map((f) => `${f.path}: ${f.message}`).join('; ')}`);
    this.findings = findings;
    this.unrun = unrun;
  }
}

type Level = 'error' | 'warn' | 'info' | 'debug';

export interface GateOptions {
  library: () => string;
  log: (level: Level, message: string, data?: unknown) => void;
  /** Whether the library serves a path (the server's --folders); absent, all of it. */
  serves?: (path: string) => boolean;
}

/**
 * The gate as the commits use it. It reads the staged files from the library, keeps the
 * findings of each file it judged until a commit of that file passes, and holds a
 * refused edit's files out of the writer's commits. Held files are kept in memory only:
 * after a restart, the recovered commit takes them.
 */
export class Gate {
  readonly #o: GateOptions;
  readonly #findings = new Map<string, Finding[]>();
  readonly #held = new Set<string>();
  #waiting: ReadonlySet<string> = new Set();

  constructor(options: GateOptions) {
    this.#o = options;
  }

  /** Files a refused librarian edit left, and those that wait for the check; the writer's commits leave them out. */
  held(): string[] {
    return [...new Set([...this.#held, ...this.#waiting])].sort();
  }

  /** Those of a refused edit alone. */
  refused(): string[] {
    return [...this.#held];
  }

  /** Pages with words of the librarian's that hoard's check has yet to judge. Only the next try frees one, never a save: the words are still in it. */
  waiting(): ReadonlySet<string> {
    return this.#waiting;
  }

  setWaiting(pages: ReadonlySet<string>): void {
    const fresh = [...pages].filter((p) => !this.#waiting.has(p));
    if (fresh.length) this.#o.log('warn', 'git.gate: words of the librarian\'s wait for hoard\'s check, so their pages wait too', { pages: fresh });
    this.#waiting = pages;
  }

  /** Every finding still standing, by file. */
  findings(): Finding[] {
    return [...this.#findings.keys()].sort().flatMap((p) => this.#findings.get(p)!);
  }

  /** The writer saved this file: it is theirs again, and their next commit takes it. */
  saved(rel: string): void {
    if (this.#held.delete(rel)) this.#o.log('info', 'git.gate: the writer saved a held file, so their next commit takes it', { path: rel });
  }

  /** A refused edit's files are the writer's again: put back as they were, or to be so by the next commit. */
  release(paths: readonly string[], why = 'a refused edit was put back'): void {
    const freed = paths.filter((rel) => this.#held.delete(rel));
    if (freed.length) this.#o.log('info', `git.gate: ${why}; its files are no longer held`, { paths: freed });
  }

  /** What the gate finds in `files`, whose text may be other than the library's. */
  check(files: readonly StagedFile[], blocking = true): Finding[] {
    const library = this.#o.library();
    const start = performance.now();
    const found = checkFiles(files, {
      schemeText: () => readOrNull(library, SCHEME_FILE),
      pages: () => listPages(library, (message, data) => this.#o.log('warn', message, data)).filter((p) => this.#o.serves?.(p.id) !== false),
      pageHtml: (id) => readOrNull(library, id),
    });
    this.#o.log('debug', 'git.gate', { files: files.length, findings: found.length, blocking, ms: Math.round(performance.now() - start) });
    return found;
  }

  /** Refuses a librarian commit: its files are held, and GateRefused is thrown. */
  refuse(staged: readonly string[], found: Finding[], unrun = false): never {
    for (const rel of staged) this.#held.add(rel);
    this.#o.log('warn', 'git.gate: a librarian edit was refused; its words stay on disk, out of history until fixed', { findings: found });
    throw new GateRefused(found, unrun);
  }

  /**
   * Judges the staged files (deleted ones and links are skipped). A librarian edit with a finding
   * throws GateRefused and holds its files; any other commit logs what is new and goes on.
   */
  judge(staged: readonly string[], blocking: boolean): void {
    const library = this.#o.library();
    const files: StagedFile[] = [];
    for (const rel of staged) {
      const text = readOrNull(library, rel);
      if (text !== null) files.push({ path: rel, text });
    }
    const found = this.check(files, blocking);
    if (blocking && found.length) this.refuse(staged, found);
    for (const rel of staged) this.#held.delete(rel);
    const byFile = Map.groupBy(found, (f) => f.path);
    for (const rel of staged) {
      const now = byFile.get(rel) ?? [];
      const was = new Set((this.#findings.get(rel) ?? []).map((f) => `${f.rule}|${f.message}`));
      const fresh = now.filter((f) => !was.has(`${f.rule}|${f.message}`));
      if (fresh.length) this.#o.log('warn', `git.gate: ${rel} was committed with ${fresh.length === 1 ? 'a finding' : `${fresh.length} findings`}`, { findings: fresh });
      if (now.length) this.#findings.set(rel, now);
      else this.#findings.delete(rel);
    }
  }
}

/** Every page of the trees of notes, listed from disk; a folder that will not list is logged and left out. */
function listPages(library: string, warn: (message: string, data?: unknown) => void): Titled[] {
  const pages: Titled[] = [];
  const walk = (tree: Tree, rel: string) => {
    const dir = path.join(library, tree, ...(rel ? rel.split('/') : []));
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') warn(`git.gate: ${dir} does not list, so its pages are left out of citations`, String(err));
      return;
    }
    for (const d of entries) {
      if (d.name.startsWith('.')) continue;
      const at = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(tree, at);
      else if (d.isFile() && d.name.endsWith('.html')) pages.push({ id: `${tree}/${at}`, tree, title: titleOf(at) });
    }
  };
  for (const tree of READ_TREES) walk(tree, '');
  return pages;
}

/**
 * A regular file's text; null for one that is gone, and for anything else a commit can name: git
 * stores a link as a link, and a folder where a file was, or a file where its folder was, is that file gone.
 */
function readOrNull(library: string, rel: string): string | null {
  const file = path.join(library, rel);
  try {
    return linkOn(library, rel) === null && lstatSync(file).isFile() ? readFileSync(file, 'utf8') : null;
  } catch (err) {
    if (['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return null;
    throw err;
  }
}
