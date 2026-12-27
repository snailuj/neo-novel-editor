// The files of a book made from a page: each picked section as a chapter of NEO's own
// HTML, its smaller headings and callouts as placeholder flags, its footnotes on their
// markers. Export keeps only <p>, so a chapter is a run of <p> and nothing else. Pure.
import { escapeAttr, escapeHtml } from '../../librarian/html-note.ts';
import type { BookDraft, Sticky } from '../../store/types.ts';
import { bodyWords, inNote, noteIds, notesFor, PageError, rowsAt, runsOf, sectionsAt, type Notes, type Page, type Section } from './page.ts';
import { fold, plain, without, type Run, type Unit } from './source.ts';

export interface DraftOptions {
  /** The page's id, as pages.* names it. */
  madeFrom: string;
  /** The book's title; the page's where absent. */
  title?: string;
  /** The page of the project the book belongs to, named the same way. */
  hub?: string;
  newId?: (prefix: string) => string;
}

const BREAK = '<p class="scene-break">***</p>';
// arrows and carets, with or without the selector that keeps one from being an emoji; at least one of them
const ARROWS = /^[ \u00a0]*(?:[\^\u2038\u23ce\u2190-\u21ff\u2900-\u297f\u2b00-\u2b11\u2b60-\u2bb8](?:\ufe0e|\ufe0f)?[ \u00a0]*)+$/;

// the shape app/find.js gives a chapter; the time alone repeats within one draft
function defaultIds(): (prefix: string) => string {
  const made = new Set<string>();
  return (prefix) => {
    let id = '';
    do id = prefix + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    while (made.has(id));
    made.add(id);
    return id;
  };
}

const words = (run: Run) => (run.raw ? run.text : escapeHtml(run.text));

/** Runs as inline HTML, always well formed. A number in `notes` becomes its footnote marker. */
function inline(runs: readonly Run[], notes: ReadonlyMap<string, string> = new Map()): string {
  let open: string[] = [];
  let out = '';
  const move = (to: string[]) => {
    let same = 0;
    while (same < open.length && open[same] === to[same]) same++;
    out += open.slice(same).reverse().map((tag) => `</${tag}>`).join('') + to.slice(same).map((tag) => `<${tag}>`).join('');
    open = to;
  };
  for (const run of runs) {
    const note = run.ref === undefined ? undefined : notes.get(run.ref);
    // NEO numbers its markers itself, so the page's superscript goes
    move(note === undefined ? run.tags : run.tags.filter((tag) => tag !== 'sup'));
    out += note === undefined ? words(run) : `<span class="fn" contenteditable="false" data-note="${note}">\u200B</span>`;
  }
  move([]);
  return out;
}

// ---- footnotes ----------------------------------------------------------------------------

/** The note's first line without its number, where a sign says it is one: <sup>1</sup>, 1. 1) or [1]. A bare number is a word. */
function unnumbered(line: Run[], numbers: ReadonlySet<string>): Run[] {
  const text = plain(line);
  const after = line.findIndex((r) => r.raised === undefined || r.raised !== line[0]!.raised);
  const raised = plain(after === -1 ? line : line.slice(0, after));
  for (const n of numbers) {
    if ([n, `${n}.`, `${n})`, `[${n}]`].includes(raised.trim())) return without(line, new Set(raised.split('').keys()));
    // a star or a dagger is no word, so it needs no sign
    const signs = [`[${n}]`, `${n}.`, `${n})`, ...(/^\d/.test(n) ? [] : [n])];
    const found = signs.find((sign) => `${text} `.startsWith(`${sign} `));
    if (found) return without(line, new Set(found.split('').keys()));
  }
  return line;
}

/** The line without its ways back: links within the page that show an arrow and no word. The words round one stay parted. */
function withoutArrows(line: readonly Run[]): Run[] {
  const shown = new Map<number, string>();
  for (const r of line) if (r.back !== undefined) shown.set(r.link!, (shown.get(r.link!) ?? '') + r.text);
  return fold(line.map((r) => (r.back !== undefined && ARROWS.test(shown.get(r.link!)!) ? { tags: [], text: ' ' } : r)));
}

/** A note's words for data-note: its block's, without its number and any arrow back. */
function noteValue(page: Page, id: string): string {
  // every number that leads here, wherever it stands
  const numbers = new Set(page.units.flatMap(runsOf)
    .flatMap((r) => (r.ref === id ? [r.text.replace(/^\[|\]$/g, '')] : [])));
  const lines = page.units.filter((u) => u.ids.includes(id))
    .flatMap((u) => (u.t === 'line' || (u.t === 'break' && u.runs.length) ? [u.runs] : u.t === 'callout' ? u.lines : []))
    .map(withoutArrows);
  if (lines[0]) lines[0] = unnumbered(lines[0], numbers);
  return lines.map((runs) => runs.map((r) => (r.raw ? r.text : escapeAttr(r.text))).join('')).join(' ')
    .replace(/[ \t\n\r\f]+/g, ' ').replace(/^ | $/g, '');
}

// ---- chapters -----------------------------------------------------------------------------

/** `text`: the words of each note taken. */
type WordedNotes = Notes & { text: ReadonlyMap<string, string> };

interface Body { html: string; stickies: Sticky[] }

const flagText = (unit: Unit) => (unit.t === 'heading' ? plain(unit.runs) : unit.t === 'callout' ? unit.lines.map(plain).join('\n') : null);

/** A chapter's paragraphs and flags from its section's words. */
function chapterBody(units: readonly Unit[], notes: WordedNotes, chapterId: string, newId: (prefix: string) => string): Body {
  // null is a scene break
  const paras: (string | null)[] = [];
  const stickies: Sticky[] = [];
  let flags = '';
  const addBreak = () => {
    if (paras.length && paras.at(-1) !== null) paras.push(null);
  };
  for (const unit of units) {
    if (inNote(unit, notes.taken)) continue;
    const note = flagText(unit);
    if (note !== null) {
      const id = newId('s-');
      stickies.push({ id, chapterId, text: note, resolved: false });
      flags += `<span class="ph-mark" data-sid="${id}" contenteditable="false">\u2691</span>`;
    } else if (unit.t === 'break') addBreak();
    else if (unit.t === 'line') {
      // a number within a note stays a number
      paras.push(flags + escapeHtml(unit.marker) + inline(unit.runs, inNote(unit, notes.all) ? undefined : notes.text));
      flags = '';
    }
  }
  if (paras.at(-1) === null) paras.pop();
  if (flags && paras.length) paras[paras.length - 1] += flags;
  else if (flags) paras.push(flags);
  const html = paras.map((p) => (p === null ? BREAK : `<p>${p}</p>`)).join('');
  return { html: html || '<p><br></p>', stickies };
}

/** A part's page is its title and nothing more. */
function partBody(section: Section): string {
  const title = inline(section.heading!.runs.map((r) => ({ ...r, tags: [] })));
  return `<p>${title || '<br>'}</p>`;
}

function chosen(page: Page, level: number | null, picked: ReadonlySet<string>): Section[] {
  const rows = new Map(rowsAt(page, level).map((row) => [row.id, row]));
  for (const id of picked) {
    const row = rows.get(id);
    if (!row) throw new PageError('unknown_row', `The page has no row ${id} at this level`);
    if (row.refused) throw new PageError('refused', `${row.title ?? id} holds what a book cannot (${row.refused.what})`);
  }
  return sectionsAt(page, level).filter((s) => picked.has(s.id));
}

export function draftBook(page: Page, level: number | null, picked: Iterable<string>, options: DraftOptions): BookDraft {
  const newId = options.newId ?? defaultIds();
  const sections = chosen(page, level, new Set(picked));
  const found = notesFor(noteIds(page), sections);
  const notes = { ...found, text: new Map([...found.taken].map((id) => [id, noteValue(page, id)])) };
  const draft: BookDraft = {
    meta: {
      title: options.title ?? page.title, ...(page.wordGoal && { wordGoal: page.wordGoal }),
      chapterOrder: [], chapterTitles: {}, chapterKinds: {}, wordCount: 0, madeFrom: options.madeFrom,
      ...(options.hub !== undefined && { hub: options.hub }),
    },
    chapters: {},
    stickies: [],
  };
  const { meta, chapters, stickies } = draft;
  for (const section of sections) {
    const id = newId('ch-');
    meta.chapterOrder.push(id);
    if (section.kind === 'part') {
      meta.chapterKinds[id] = 'part';
      chapters[id] = partBody(section);
      continue;
    }
    if (section.heading) meta.chapterTitles[id] = plain(section.heading.runs);
    else meta.chapterKinds[id] = 'unnumbered';
    const body = chapterBody(section.units, notes, id, newId);
    chapters[id] = body.html;
    meta.wordCount += bodyWords(section.units, notes);
    stickies.push(...body.stickies);
  }
  return draft;
}
