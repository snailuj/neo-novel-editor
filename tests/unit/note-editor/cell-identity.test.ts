// Rule: whatever another hand does to a note's tables, the caret is in the very cell it was
// in, or in no cell, and the next letter goes where the caret is; and an undo or redo changes
// the cell its edit was made in, or no cell; and a table goes only with a selection over it, or by
// another hand; and a row or column the writer adds or takes out goes where it was asked for, and
// an undo of that puts the note back as it was, or where another hand came between, between the
// very rows or columns it stood between, or it does nothing; and what the editor holds of the note
// is what a fresh read of its text gives, after every step. Which cell is which is kept here, by a
// number no word of the note tells, because rows, tables and whole columns of words repeat.

import { afterEach, describe, expect, it, mock } from './kit.ts';
import { deleteLineBoundaryBackward, deleteLineBoundaryForward, isolateHistory, redoDepth, undoDepth } from '@codemirror/commands';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { EditorView } from '@codemirror/view';
import { MapMode, type ChangeSet } from '@codemirror/state';
import { alter } from '../../../src/note-editor/cell-moves.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import type { Act as Asked } from '../../../src/note-editor/shape.ts';
import { assertHeld } from './held.ts';
import { cellWithCaret, inCell, mount, press, pressOn, select, type } from './mount.ts';
import { random, type Random } from './random.ts';

const STEPS = 80;
const BASE_SEED = Number(process.env['HNE_SEED'] ?? 20261225);
const SEEDS = Number(process.env['HNE_SEEDS'] ?? 40);

afterEach(() => { document.body.replaceChildren(); mock.restoreAll(); });

interface Cell { id: number; words: string }
interface Table { heads: Cell[] | null; rows: Cell[][]; oneLine: boolean }
type Block = Table | { text: string };

const HEADS = [null, null, ['Day'], ['Day', 'High'], ['Day', 'High'], ['Day', 'High', 'Low']];
// few of them, so that rows and tables often read alike, and two that read alike but are not
const WORDS = ['', '', 'gull', 'tern', 'Monday', '<a href="a.html">Keeper</a>', '<a href="b.html">Keeper</a>'];

let ids = 0;
const cell = (words: string): Cell => ({ id: ids++, words });
const copyOf = (cells: readonly Cell[]): Cell[] => cells.map((c) => cell(c.words));
const newRow = (rng: Random, width: number): Cell[] => Array.from({ length: width }, () => cell(rng.pick(WORDS)));

function newTable(rng: Random): Table {
  const heads = rng.pick(HEADS);
  const width = heads?.length ?? 1 + rng.int(2);
  return { heads: heads && heads.map(cell), rows: Array.from({ length: 1 + rng.int(4) }, () => newRow(rng, width)), oneLine: rng.next() < 0.3 };
}

const isTable = (block: Block): block is Table => 'rows' in block;
const tablesIn = (note: readonly Block[]): Table[] => note.filter(isTable);
const cellsIn = (note: readonly Block[]): Cell[] => tablesIn(note).flatMap((t) => [...(t.heads ?? []), ...t.rows.flat()]);
const linesOf = ({ heads, rows }: Table): Cell[][] => [...(heads ? [heads] : []), ...rows];
const linesIn = (note: readonly Block[]): Cell[][] => tablesIn(note).flatMap(linesOf);
const numbers = (table: Table): number[][] => linesOf(table).map((line) => line.map((c) => c.id));

function drawn(note: readonly Block[]): string {
  const row = (tag: string, cells: Cell[]) => `<tr>${cells.map((c) => `<${tag}>${c.words}</${tag}>`).join('')}</tr>`;
  const table = ({ heads, rows, oneLine }: Table) => ['<table>', ...(heads ? [row('th', heads)] : []), ...rows.map((r) => row('td', r)), '</table>'].join(oneLine ? '' : '\n');
  return `<body>\n${note.map((b) => (isTable(b) ? table(b) : `<p>${b.text}</p>`)).join('\n')}\n</body>\n`;
}

const copyNote = (note: readonly Block[]): Block[] =>
  note.map((b) => (isTable(b) ? { ...b, heads: b.heads && b.heads.map((c) => ({ ...c })), rows: b.rows.map((r) => r.map((c) => ({ ...c }))) } : { ...b }));

/** A note read back from its text, its cells taking their numbers from a list in order. */
function readBack(doc: string, ids: readonly number[]): Block[] {
  const words = cellsAt(doc).map((c, i) => ({ id: ids[i]!, words: c.words }));
  return [...doc.matchAll(/<table>[^]*?<\/table>|<p>(.*?)<\/p>/g)].map(([source, text]) => {
    if (text !== undefined) return { text };
    const rows = source.split('<tr>').slice(1).map((row) => ({ head: row.startsWith('<th>'), cells: words.splice(0, row.split(/<t[dh]>/).length - 1) }));
    const heads = rows[0]?.head ? rows.shift()!.cells : null;
    return { heads, rows: rows.map((row) => row.cells), oneLine: !source.includes('\n') };
  });
}

const swap = <T>(list: T[], a: number, b: number): void => { [list[a], list[b]] = [list[b]!, list[a]!]; };
const move = <T>(list: T[], from: number, to: number): void => { list.splice(to, 0, ...list.splice(from, 1)); };

type Act = (note: Block[], rng: Random) => void;
const onRows = (act: (rows: Cell[][], rng: Random, table: Table) => void): Act => (note, rng) => {
  const table = rng.pick(tablesIn(note));
  act(table.rows, rng, table);
};
const put = (rows: Cell[][], rng: Random, row: Cell[]): void => { if (rows.length < 6) rows.splice(rng.int(rows.length + 1), 0, row); };

/** Rows of a table that read alike are numbered in the order they were in, since no text tells that they changed places. */
function alikeInOrder(note: readonly Block[], was: readonly Block[]): void {
  const order = new Map(cellsIn(was).map((c, i) => [c.id, i]));
  const place = (line: Cell[]) => order.get(line[0]!.id) ?? Infinity;
  const reads = (line: Cell[]) => line.map((c) => c.words).join('|');
  for (const { rows } of tablesIn(note)) {
    for (const words of new Set(rows.map(reads))) {
      const spots = rows.flatMap((line, i) => (reads(line) === words ? [i] : []));
      const lines = spots.map((i) => rows[i]!).sort((a, b) => Math.sign(place(a) - place(b)) || 0);
      spots.forEach((spot, i) => { rows[spot] = lines[i]!; });
    }
  }
}

/** What another hand does to a note, one thing each. A change that leaves the text as it was is none. */
const ACTS: Record<string, Act> = {
  'text changed': (note, rng) => { const p = note.find((b) => !isTable(b)); if (p && !isTable(p)) p.text = `Above ${rng.int(1000)}.`; },
  'cell changed': (note, rng) => { rng.pick(cellsIn(note)).words = rng.pick(WORDS); },
  'row added': onRows((rows, rng, table) => { put(rows, rng, newRow(rng, table.heads?.length ?? rows[0]!.length)); }),
  'row doubled': onRows((rows, rng) => { put(rows, rng, copyOf(rng.pick(rows))); }),
  'row removed': onRows((rows, rng) => { if (rows.length > 1) rows.splice(rng.int(rows.length), 1); }),
  'rows swapped': onRows((rows, rng) => { swap(rows, rng.int(rows.length), rng.int(rows.length)); }),
  'row moved': onRows((rows, rng) => { move(rows, rng.int(rows.length), rng.int(rows.length)); }),
  'column added': (note, rng) => {
    const table = rng.pick(tablesIn(note));
    const at = rng.int(table.rows[0]!.length + 1);
    if (table.rows[0]!.length < 4) for (const line of linesOf(table)) line.splice(at, 0, cell(rng.pick(WORDS)));
  },
  'column removed': (note, rng) => {
    const table = rng.pick(tablesIn(note));
    const at = rng.int(table.rows[0]!.length);
    if (table.rows[0]!.length > 1) for (const line of linesOf(table)) line.splice(at, 1);
  },
  'table added': (note, rng) => { if (tablesIn(note).length < 4) note.splice(rng.int(note.length + 1), 0, newTable(rng)); },
  'table doubled': (note, rng) => {
    const from = rng.pick(tablesIn(note));
    if (tablesIn(note).length < 4) note.splice(rng.int(note.length + 1), 0, { ...from, heads: from.heads && copyOf(from.heads), rows: from.rows.map(copyOf) });
  },
  // the same rows with more columns, whose headings are blank, so that they repeat (only in a step of its own)
  'table doubled wider': (note, rng) => {
    const from = rng.pick(tablesIn(note));
    if (tablesIn(note).length > 3 || linesOf(from)[0]!.length > 3) return;
    const at = rng.int(linesOf(from)[0]!.length + 1);
    const wide = (cells: readonly Cell[]) => copyOf(cells).toSpliced(at, 0, cell(''), cell(''));
    note.splice(rng.int(note.length + 1), 0, { ...from, heads: from.heads && wide(from.heads), rows: from.rows.map(wide) });
  },
  'table removed': (note, rng) => { if (tablesIn(note).length > 1) note.splice(note.indexOf(rng.pick(tablesIn(note))), 1); },
  'table replaced': (note, rng) => { note.splice(note.indexOf(rng.pick(tablesIn(note))), 1, { text: `New words ${rng.int(1000)}` }); },
  'tables swapped': (note, rng) => { swap(note, note.indexOf(rng.pick(tablesIn(note))), note.indexOf(rng.pick(tablesIn(note)))); },
  'table moved': (note, rng) => { move(note, note.indexOf(rng.pick(tablesIn(note))), rng.int(note.length)); },
};

const BY_CHANCE = Object.keys(ACTS).filter((name) => name !== 'table doubled wider');

type Way = 'row' | 'column' | 'table';
/** What the writer asks for at a cell: the note after it, worked out here, with the caret's cell. */
interface Wanted { note: Block[]; caret: number | null; way: Way; /** Where a redo has the caret, if elsewhere: a blank row goes before the caret leaves its table. */ again?: number | null }

/** A cell's table in a note, and its row and column there, a row of headings counted. */
function placeIn(note: readonly Block[], id: number): { table: Table; row: number; col: number } {
  const table = tablesIn(note).find((t) => cellsIn([t]).some((c) => c.id === id))!;
  const row = linesOf(table).findIndex((line) => line.some((c) => c.id === id));
  return { table, row, col: linesOf(table)[row]!.findIndex((c) => c.id === id) };
}

const blanks = (line: readonly unknown[]): Cell[] => line.map(() => cell(''));

/** What each button does to a table, and the cell the caret is in after it; null for one that is not to be had there. A row counts under the headings. */
const ASKED: Record<Asked, (table: Table, row: number, col: number) => Cell | null> = {
  'row-below': ({ rows }, row) => rows.splice(row + 1, 0, blanks(rows[0]!)) && rows[row + 1]![0]!,
  'row-above': ({ rows }, row) => (row < 0 ? null : rows.splice(row, 0, blanks(rows[0]!)) && rows[row]![0]!),
  'remove-row': ({ rows }, row, col) => (row < 0 || rows.length === 1 ? null : rows.splice(row, 1) && (rows[row] ?? rows[row - 1]!)[col]!),
  'column-after': (table, row, col) => { for (const line of linesOf(table)) line.splice(col + 1, 0, cell('')); return lineAt(table, row)[col + 1]!; },
  'column-before': (table, row, col) => { for (const line of linesOf(table)) line.splice(col, 0, cell('')); return lineAt(table, row)[col]!; },
  'remove-column': (table, row, col) => {
    if (table.rows[0]!.length === 1) return null;
    for (const line of linesOf(table)) line.splice(col, 1);
    return lineAt(table, row)[col] ?? lineAt(table, row)[col - 1]!;
  },
  'remove-table': () => null,
};
const lineAt = ({ heads, rows }: Table, row: number): Cell[] => (row < 0 ? heads! : rows[row]!);

function wanted(was: readonly Block[], at: number, act: Asked): Wanted | null {
  const note = copyNote(was);
  const { table, row, col } = placeIn(note, at);
  const under = table.heads ? row - 1 : row;
  if (act === 'remove-table') {
    if (table.rows[0]!.length > 1 && (under < 0 || table.rows.length > 1)) return null;
    note.splice(note.indexOf(table), 1, { text: '' });
    return { note, caret: null, way: 'table' };
  }
  const caret = ASKED[act](table, under, col);
  return caret && { note, caret: caret.id, way: act.includes('row') ? 'row' : 'column' };
}

/** Where the words of each cell of a note start and what they are, in order, by a parser the editor does not use for it. */
function cellsAt(doc: string): { from: number; words: string }[] {
  const out: { from: number; words: string }[] = [];
  const visit = (node: DefaultTreeAdapterMap['parentNode']): void => {
    for (const child of node.childNodes) {
      const at = 'tagName' in child && /^t[dh]$/.test(child.tagName) ? child.sourceCodeLocation : null;
      // a row an undo puts back inside a cell another hand moved there ends that cell with no tag of its own
      if (at) out.push({ from: at.startTag!.endOffset, words: doc.slice(at.startTag!.endOffset, at.endTag?.startOffset ?? at.endOffset) });
      else if ('childNodes' in child) visit(child);
    }
  };
  visit(parse(doc, { sourceCodeLocationInfo: true }));
  return out;
}

interface Tally { stayed: Set<string>; left: Set<string>; steps: number; kept: number; lost: number; undone: number; cut: number; beside: number; back: number; refused: number; oneColumn: number; bare: number; alike: number; rows: number; columns: number; tables: number; barred: number; pastEnd: number; exact: number; between: number; turned: number }

/** A row, column or table the writer put in or took out, as an undo or redo has to leave it. */
interface Shaped {
  way: Way;
  /** The cells that came or went. */
  own: number[];
  /** The note before and after, and the caret's cell in it. */
  notes: [Block[], Block[]];
  carets: [number | null, number | null];
  /** How many times another hand had been at the note, or an undo was refused, by then. */
  outsides: number;
}

/** What one event of the history did. */
interface Done {
  /** The cells whose words it holds, and null for the text around them. */
  cells: Set<number | null>;
  /** The cells it took out of the note, in order. */
  out: number[];
  /** Two cuts in one, whose cells come back in an order not kept here. */
  mixed?: boolean;
  shaped?: Shaped;
  /** What was undone on top of this one, or could not be, left the caret in the text or beside its cell, and CodeMirror keeps that as where a redo of this one has it. */
  astray?: boolean;
  /** How many times it was undone or done again. CodeMirror keeps the caret for the first of each; after later ones it can be where it was before or after another edit. */
  turns?: number;
  /** The last undo or redo of it was refused, so the next one of it has nothing to bring back. */
  stood?: boolean;
}

/** Whether what an undo or redo brought or took out stands where it did, by the rows or columns beside it, and nothing else is moved. */
function standsAs(way: Way, own: number[], went: boolean, was: Block[], now: Block[], then: Block[]): boolean {
  // the note with the cells in it, as it is and as it was then
  const [bigger, smaller] = went ? [was, now] : [now, was];
  if (way === 'table') {
    const at = bigger.findIndex((b) => isTable(b) && cellsIn([b])[0]!.id === own[0]);
    return JSON.stringify(bigger.toSpliced(at, 1, { text: '' })) === JSON.stringify(smaller);
  }
  const mine = (note: Block[]) => numbers(placeIn(note, own[0]!).table);
  if (way === 'column') return went || JSON.stringify(mine(now)) === JSON.stringify(mine(then));
  const beside = (rows: number[][]) => { const at = rows.findIndex((row) => row.join() === own.join()); return JSON.stringify([rows[at - 1], rows[at], rows[at + 1]]); };
  return went || beside(mine(now)) === beside(mine(then));
}

/** How often the editor said that it refused an edit. */
let refusals = 0;

class Trial {
  note: Block[];
  readonly editor: HtmlEditor;
  private done: Done[] = [];
  private gone: Done[] = [];
  private readonly rng: Random;
  private readonly tally: Tally;
  /** Another hand at the note, or an undo refused for it: the history past that one goes by places in a text that never was. */
  private outsides = 0;
  /** What was done to the text since the last look. */
  private changes: ChangeSet[] = [];

  constructor(rng: Random, tally: Tally) {
    this.rng = rng;
    this.tally = tally;
    this.note = [{ text: 'Above.' }, ...Array.from({ length: 1 + rng.int(3) }, () => newTable(rng)), { text: 'Under.' }, { text: 'End.' }];
    this.editor = mount(drawn(this.note), { extensions: [EditorView.updateListener.of((u) => { if (u.docChanged) this.changes.push(u.changes); })] });
  }

  /** The number of the cell with the caret, and it is the one the note's own selection is in. */
  caret(): number | null {
    const on = cellWithCaret(this.editor);
    if (!on) return null;
    const shown = [...this.editor.view.dom.querySelectorAll('.hne-table td, .hne-table th')];
    const cells = cellsIn(this.note);
    expect(shown).toHaveLength(cells.length);
    return cells[shown.indexOf(on)]!.id;
  }

  /**
   * Does something in the editor, and tells which cells' words it changed, which it took out and
   * where cells came that were not there. A cell is followed by its place, through each change made.
   */
  private change(act: () => void): { changed: number[]; out: number[]; came: number[] } {
    const was = cellsAt(this.editor.getDoc());
    const cells = cellsIn(this.note);
    this.changes = [];
    act();
    const doc = this.editor.getDoc();
    const now = cellsAt(doc);
    const ids: number[] = now.map(() => -1);
    const [changed, out]: number[][] = [[], []];
    was.forEach(({ from, words }, i) => {
      const to = this.changes.reduce<number | null>((at, c) => at === null ? null : c.mapPos(at, -1, MapMode.TrackBefore), from);
      const index = now.findIndex((c) => c.from === to);
      if (index < 0) return out!.push(cells[i]!.id);
      ids[index] = cells[i]!.id;
      if (now[index]!.words !== words) changed!.push(cells[i]!.id);
    });
    this.ids = ids;
    this.settle();
    return { changed: changed!, out: out!, came: ids.flatMap((id, i) => (id < 0 ? [i] : [])) };
  }
  private ids: number[] = [];

  /** Takes over what the editor holds. The trial ends where that is no note of the kind kept here, such as letters or a row put back where their block has gone, or a row cut from the HTML in a table with more or fewer columns. */
  private settle(): void {
    this.note = readBack(this.editor.getDoc(), this.ids);
    const even = tablesIn(this.note).every((t) => linesOf(t).every((line) => line.length === t.rows[0]!.length));
    this.over ||= !even || drawn(this.note) !== this.editor.getDoc();
  }

  /** True once the note is past what is kept of it here. */
  over = false;

  type(act: () => void): void {
    const at = this.caret();
    const before = undoDepth(this.editor.view.state);
    const { from, to } = this.editor.view.state.selection.main;
    const cells = cellsIn(this.note);
    const selected = cellsAt(this.editor.getDoc()).flatMap((c, i) => (from < c.from && c.from + c.words.length < to ? [cells[i]!.id] : []));
    const { changed, out, came } = this.change(act);
    expect(out.filter((id) => !selected.includes(id)), 'a table went with no selection over it').toEqual([]);
    expect(changed.filter((id) => id !== at), 'typing changed another cell than the caret\'s').toEqual([]);
    expect(came, 'typing made a cell').toEqual([]);
    if (at !== null) expect(out, 'typing in a cell took one out').toEqual([]);
    this.keep(before, { cells: new Set([at, ...out]), out });
  }

  /** Adds what was done to the event of the history it went into. */
  private keep(before: number, { cells, out }: Done): void {
    const after = undoDepth(this.editor.view.state);
    for (let i = before; i < after; i++) this.done[i] = { cells: new Set(), out: [] };
    this.done.length = after;
    const event = this.done.at(-1);
    cells.forEach((id) => event?.cells.add(id));
    if (event && out.length) Object.assign(event, event.out.length ? { mixed: true } : { out });
    this.gone.length = redoDepth(this.editor.view.state);
    if (out.length) this.tally.cut++;
  }

  /** One letter, where the caret is, or over what an undo has selected. */
  letter(): void {
    const at = this.caret();
    const doc = this.editor.getDoc();
    const { empty, head } = this.editor.view.state.selection.main;
    this.type(() => type(at === null ? this.editor : inCell(this.editor), 'x'));
    if (empty) this.wentInAt(head, doc, at !== null);
    if (at !== null) expect(this.caret()).toBe(at);
  }

  /**
   * The letter is all that went in, and it is where the caret was. Between two blocks there is no
   * line: there it goes to the end of the text on one side, or in a paragraph of its own where
   * both sides are tables or an end of the note. An undo can leave the caret inside a tag, which
   * is as good as in front of it.
   */
  private wentInAt(caret: number, doc: string, inside: boolean): void {
    const head = caret - (/<\/?\w*$/.exec(doc.slice(0, caret))?.[0].length ?? 0);
    const now = this.editor.getDoc();
    const alone = now.split('<p>').length > doc.split('<p>').length;
    const at = this.editor.view.state.selection.main.head - (alone ? '<p>x' : 'x').length;
    expect(now, 'more or less than the letter went in').toBe(`${doc.slice(0, at)}${alone ? '<p>x</p>' : 'x'}${doc.slice(at)}`);
    if (inside || /<p>[^<]*$/.test(doc.slice(0, head))) expect([alone, at], 'the letter is not where the caret was').toEqual([false, head]);
    else if (alone) {
      expect(`${doc.slice(0, at)}|${doc.slice(at)}`, 'a paragraph too many').toMatch(/(?:<\/table>|<body>)\s*\|\s*(?:<table>|<\/body>)/);
      expect(doc.slice(Math.min(at, head), Math.max(at, head)).trim(), 'the paragraph is not where the caret was').toBe('');
    } else expect(doc.slice(Math.min(at, head), Math.max(at, head)), 'the letter went past something').toMatch(/^(?:<\/?p>|\s)*$/);
  }

  enter(): void {
    if (!cellsIn(this.note).length) return;
    pressOn(this.rng.pick([...this.editor.view.dom.querySelectorAll('.hne-table td, .hne-table th')]));
    const { length } = inCell(this.editor).view.state.doc;
    select(inCell(this.editor), this.rng.pick([0, length]));
  }

  erase(): void {
    if (this.caret() === null) return;
    const small = inCell(this.editor);
    select(small, 0, small.view.state.doc.length);
    this.type(() => press(small, 'Backspace'));
  }

  /** Letters over all the words of a cell, selected from either end, then some of those selected, an undo that gives them back, and a letter over those. */
  retype(): void {
    if (this.caret() === null) return;
    const small = inCell(this.editor);
    const { length } = small.view.state.doc;
    const ends: [number, number] = [0, length];
    if (this.rng.next() < 0.5) ends.reverse();
    this.editor.view.dispatch({ annotations: isolateHistory.of('full') });
    select(small, ...ends);
    for (let i = 0; i < 4; i++) this.letter();
    const [a, b] = [this.rng.int(4), this.rng.int(4)];
    select(inCell(this.editor), a, b);
    this.back('undo');
    this.letter();
  }

  /** Words selected in the text, from either end, that another hand changes at once, and a letter. */
  selected(): void {
    const spots = [...this.editor.getDoc().matchAll(/<p>(.*?)<\/p>\n/g)];
    const spot = this.rng.pick(spots);
    const at = spot.index + 3 + this.rng.int(spot[1]!.length + 1);
    const past = spot.index + spot[0].length;
    const next = this.editor.getDoc().startsWith('<p>', past) ? 3 : 0;
    const ends: [number, number] = [at, past + this.rng.pick([-1, 0, next])];
    if (this.rng.next() < 0.5) ends.reverse();
    select(this.editor, ...ends);
    if (this.caret() !== null) return;
    this.outside(false, ['text changed', 'table added']);
    this.letter();
  }

  /** The writer presses a key that deletes, once or twice, in the text next to a table, at times in an empty line put there first. */
  eraseBeside(): void {
    const back = this.rng.next() < 0.5;
    const doc = this.editor.getDoc();
    const spots = [...doc.matchAll(back ? /<\/table>\n<p>/g : /<\/p>\n<table>/g)];
    if (!spots.length) return;
    const spot = this.rng.pick(spots);
    const table = tablesIn(this.note)[doc.slice(0, spot.index + 1).split('<table>').length - (back ? 2 : 1)]!;
    const to = cellsIn([table]).at(back ? -1 : 0)!.id;
    const paragraphs = this.note.filter((b) => !isTable(b)).length;
    select(this.editor, back ? spot.index + spot[0].length : spot.index);
    const blank = this.rng.next() < 0.4;
    if (blank) {
      this.type(() => press(this.editor, 'Enter'));
      if (back) press(this.editor, 'ArrowLeft');
    }
    const { length } = this.editor.getDoc();
    const key = this.rng.next();
    this.type(() => {
      // what Cmd with the key does on a Mac
      if (key < 0.2) (back ? deleteLineBoundaryBackward : deleteLineBoundaryForward)(this.editor.view);
      else press(this.editor, back ? 'Backspace' : 'Delete', { ctrlKey: key < 0.5 });
    });
    expect(this.caret(), 'the caret is not in the cell next to it').toBe(to);
    expect(this.note.filter((b) => !isTable(b)).length <= paragraphs, 'an empty line stayed, or one with words went').toBe(true);
    if (!blank && !doc.includes('<p></p>')) expect(this.editor.getDoc()).toHaveLength(length);
    this.tally.beside++;
  }

  /** The writer deletes a selection from the text above a table to the text below it. */
  cutOver(): void {
    const spots = [...this.editor.getDoc().matchAll(/<p>(.*?)<\/p>(?:\n<table>[^]*?<\/table>)+\n<p>/g)];
    if (!spots.length) return;
    const spot = this.rng.pick(spots);
    select(this.editor, spot.index + 3 + this.rng.int(spot[1]!.length + 1), spot.index + spot[0].length + this.rng.int(2));
    this.editor.view.dispatch({ annotations: isolateHistory.of('before') });
    this.type(() => press(this.editor, 'Backspace'));
  }

  /** The writer cuts a row, or a whole table, out of the HTML. */
  cutHtml(what: 'row' | 'table'): void {
    const doc = this.editor.getDoc();
    const found = [...doc.matchAll(what === 'row' ? /<tr><td>[^]*?<\/tr>\n?/g : /<table>[^]*?<\/table>\n/g)];
    // a table keeps its last row that is not one of headings
    const free = found.filter((m) => what === 'table' || /<\/td><\/tr>\n?$/.test(doc.slice(0, m.index)) || doc.startsWith('<tr>', m.index + m[0].length));
    if (!free.length) return;
    const at = this.rng.pick(free);
    this.editor.setMode('source');
    const before = undoDepth(this.editor.view.state);
    const { changed, out } = this.change(() => {
      this.editor.view.dispatch({ changes: { from: at.index, to: at.index + at[0].length }, userEvent: 'delete.cut', annotations: isolateHistory.of('full') });
    });
    expect([changed, out.length > 0]).toEqual([[], true]);
    this.keep(before, { cells: new Set([null, ...out]), out });
    if (this.rng.next() < 0.5) this.back('undo');
    this.editor.setMode('live');
  }

  /** A button of the strip. Where it is not to be had nothing at all happens. */
  ask(): void {
    if (this.caret() === null) this.enter();
    const at = this.caret();
    if (at === null) return;
    const { table } = placeIn(this.note, at);
    // the whole table is to be had in few of them, so it is asked for more often there
    const small = table.rows.length === 1 || table.rows[0]!.length === 1;
    const act = this.rng.pick([...(Object.keys(ASKED) as Asked[]), ...(small ? ['remove-table', 'remove-table'] as const : [])]);
    if (table.rows.length > 7 && /^row/.test(act) || table.rows[0]!.length > 5 && /^column/.test(act)) return;
    const want = wanted(this.note, at, act);
    this.shape(act, () => { expect(alter(this.editor.view, act), act).toBe(want !== null); }, want);
  }

  /** Tab in a table's last cell, or Enter in its last row: one more row, or a blank last one goes and the caret is in what comes next. */
  leaveBelow(): void {
    const table = this.rng.pick(tablesIn(this.note));
    if (!table || table.rows.length > 7) return;
    const key = this.rng.pick(['Tab', 'Enter']);
    const last = table.rows.at(-1)!;
    const from = key === 'Tab' ? last.at(-1)! : this.rng.pick(last);
    pressOn([...this.editor.view.dom.querySelectorAll('.hne-table td, .hne-table th')][cellsIn(this.note).indexOf(from)]!);
    const blank = last.every((c) => c.words === '');
    let want = wanted(this.note, from.id, blank ? 'remove-row' : 'row-below');
    if (blank) {
      const past = this.note[this.note.indexOf(table) + 1]!;
      want = { way: 'row', note: this.note, ...want, again: want?.caret ?? null, caret: isTable(past) ? cellsIn([past])[0]!.id : null };
    } else if (key === 'Enter') want!.caret = placeIn(want!.note, want!.caret!).table.rows.at(-1)![last.indexOf(from)]!.id;
    const small = inCell(this.editor);
    this.shape(key, () => {
      press(small, key);
      // held, it does no more
      for (let i = 0; i < 3; i++) press(cellWithCaret(this.editor) ? inCell(this.editor) : this.editor, key, { repeat: true });
    }, want);
    this.tally.pastEnd++;
  }

  /** Does something to the shape of a table, and holds all of the note to what was wanted. */
  private shape(name: string, act: () => void, want: Wanted | null): void {
    const [note, own, doc, before] = [this.note, this.caret(), this.editor.getDoc(), undoDepth(this.editor.view.state)];
    const had = new Set(cellsIn(note).map((c) => c.id));
    const { changed, out } = this.change(act);
    const next = want?.note ?? note;
    expect(this.editor.getDoc(), `${name} did something else`).toBe(drawn(next));
    expect(changed, `${name} changed the words of a cell`).toEqual([]);
    const ids = cellsIn(next).map((c) => c.id);
    expect(this.ids, `${name} did it to other cells`).toEqual(ids.map((id) => (had.has(id) ? id : -1)));
    this.ids = ids;
    this.settle();
    expect(this.caret(), `${name} left the caret in another cell`).toBe(want ? want.caret : own);
    if (this.editor.getDoc() === doc) {
      expect(undoDepth(this.editor.view.state)).toBe(before);
      this.tally.barred++;
      return;
    }
    this.keep(before, { cells: new Set([null]), out });
    expect(this.done.length, `${name} is not one step`).toBe(before + 1);
    const { way } = want!;
    this.done.at(-1)!.shaped = { way, own: [...out, ...ids.filter((id) => !had.has(id))], notes: [note, next], carets: [own, want!.again ?? want!.caret], outsides: this.outsides };
    this.tally[`${way}s`]++;
  }

  back(command: 'undo' | 'redo'): void {
    const live = this.editor.getMode() === 'live';
    const [from, to] = command === 'undo' ? [this.done, this.gone] : [this.gone, this.done];
    const depth = () => (command === 'undo' ? [undoDepth, redoDepth] : [redoDepth, undoDepth]).map((f) => f(this.editor.view.state));
    const caret = () => [this.editor.view.state.selection.main.head, live ? this.caret() : null];
    const [note, before, at] = [this.note, this.editor.getDoc(), caret()];
    const event = from.at(-1);
    const refusedBefore = refusals;
    const { changed, out, came } = this.change(() => { this.editor.run(command); });
    if (!event) return expect(this.editor.getDoc()).toBe(before);
    from.length = depth()[0]!;
    if (depth()[1]! > to.length) to.push(event);
    to.length = depth()[1]!;
    const { cells } = event;
    event.turns = (event.turns ?? 0) + 1;
    // what was cut in the HTML goes back wherever its place has moved to, into a cell too
    this.over ||= !event.shaped && came.length > 0 && changed.length > 0;
    if (this.over) return;
    if (event.stood) expect(this.editor.getDoc(), `${command} wrote what was never taken out`).toBe(before);
    event.stood = refusals > refusedBefore;
    expect(changed.filter((id) => !cells.has(id)), `${command} changed a cell its edit was not made in`).toEqual([]);
    if (event.shaped) return this.shapedBack(event.shaped, event.turns, command, note, at, out, came);
    if (cells.has(null) && this.done.length) this.done.at(-1)!.astray = true;
    if (out.length || came.length) return this.brought(event, out, came);
    if (this.editor.getDoc() === before && !cells.has(null)) {
      // an edit can put back the very letters it took out, and then the caret is in its cell
      if (!live || !cells.has(this.caret())) expect(caret(), `${command} did nothing and moved the caret`).toEqual(at);
      this.tally.refused++;
      this.outsides++;
    } else if (changed.length && live && !cells.has(null) && !event.astray && event.turns < 3) {
      expect(this.caret(), `${command} left the caret in another cell than the one it changed`).toBe(changed[0]);
      this.tally.undone++;
    }
  }

  /** An undo or redo of a row, column or table: exact, or none at all once another hand has been there, and never between other rows or columns. */
  private shapedBack({ way, own, notes, carets, outsides }: Shaped, turns: number, command: 'undo' | 'redo', was: Block[], caret: (number | null)[], out: number[], came: number[]): void {
    const to = command === 'undo' ? 0 : 1;
    const clean = outsides === this.outsides;
    const live = this.editor.getMode() === 'live';
    if (this.editor.getDoc() === drawn(was)) {
      expect(clean, `${command} of a ${way} did nothing`).toBe(false);
      expect([this.editor.view.state.selection.main.head, live ? this.caret() : null], `${command} did nothing and moved the caret`).toEqual(caret);
      this.tally.turned++;
      this.outsides++;
      for (const event of [...this.done.slice(-1), ...this.gone.slice(-2)]) event.astray = true;
      return;
    }
    if (out.length) expect(out, `${command} took out other cells`).toEqual(own);
    else expect(came, `${command} brought more or less than went`).toHaveLength(own.length);
    came.forEach((index, i) => { this.ids[index] = own[i]!; });
    this.settle();
    expect(this.over, `${command} of a ${way} left a note not as one is`).toBe(false);
    expect(standsAs(way, own, out.length > 0, was, this.note, notes[to]), `${command} of a ${way} landed in another place`).toBe(true);
    if (clean) expect(this.editor.getDoc(), `${command} is not exact`).toBe(drawn(notes[to]));
    const now = this.caret();
    const beside = tablesIn(notes[to]).map((t) => numbers(t).flat()).filter((ids) => carets.some((id) => id !== null && ids.includes(id))).flat();
    if (live && clean && turns < 3) expect(now, `${command} left the caret elsewhere`).toBe(carets[to]);
    else if (live && turns < 3 && now !== null) expect(numbers(placeIn(this.note, now).table).flat().some((id) => beside.includes(id)), `${command} left the caret in another table`).toBe(true);
    if (now !== carets[to] && this.done.length) this.done.at(-1)!.astray = true;
    this.tally[clean ? 'exact' : 'between']++;
  }

  /** An undo or redo took cells out or gave them back, as only a cut does. */
  private brought(event: Done, out: number[], came: number[]): void {
    expect(event.cells.has(null), 'an edit in a cell took one out or put one in').toBe(true);
    if (out.length && came.length || event.mixed || (came.length && came.length !== event.out.length)) {
      this.over = true;
      return;
    }
    came.forEach((index, i) => { this.ids[index] = event.out[i]!; });
    if (out.length) event.out = out;
    this.settle();
    if (came.length) this.tally.back++;
  }

  /** Another hand does one thing, or two at once. */
  outside(twice: boolean, asked?: string[]): void {
    const names = asked ?? Array.from({ length: twice ? 2 : 1 }, () => this.rng.pick(tablesIn(this.note).length ? BY_CHANCE : ['text changed', 'table added']));
    const [was, own] = [this.note, this.caret()];
    const next = copyNote(was);
    // the last paragraph stays where it is, so that there is always text to go to below a table
    const end = next.pop()!;
    for (const name of names) if (tablesIn(next).length || name === 'text changed' || name === 'table added') ACTS[name]!(next, this.rng);
    next.push(end);
    alikeInOrder(next, was);
    const [before, after] = [drawn(was), drawn(next)];
    if (before === after) return;
    this.outsides++;
    expect(this.editor.getDoc()).toBe(before);
    this.editor.update(after);
    this.note = next;
    expect(this.editor.getDoc()).toBe(after);
    this.done.length = undoDepth(this.editor.view.state);
    this.gone.length = redoDepth(this.editor.view.state);
    // a copy, and in the same breath its original changed or gone: from here on no text tells which is which
    this.over = twice && /doubled/.test(names.join());
    const now = this.caret();
    if (own === null) return expect(now, `${names} put a caret in the text into a cell`).toBe(null);
    if (twice) expect(now === null || now === own || this.tellsNoneApart(was, own, now), `${names} moved the caret to another cell`).toBe(true);
    else expect([own, null], `${names} moved the caret to another cell`).toContain(now);
    if (!twice && this.plainlyThere(names[0]!, was, own)) expect(now, `${names} lost a cell that is plainly there`).toBe(own);
    this.count(names.join(), was, own, now);
    assertHeld(this.editor);
    this.letter();
  }

  /** After two things at once, a cell nothing written could tell from the caret's: its row reads the same, or no other cell of the note changed. */
  private tellsNoneApart(was: Block[], own: number, now: number): boolean {
    const [before, after] = [cellsIn(was), cellsIn(this.note)];
    const lineOf = (note: Block[], id: number) => linesIn(note).find((line) => line.some((c) => c.id === id))!;
    const reads = (line: Cell[], id: number) => JSON.stringify([line.map((c) => c.words), line.findIndex((c) => c.id === id)]);
    if (reads(lineOf(was, own), own) === reads(lineOf(this.note, now), now)) return true;
    // or it reads the same under the headings both tables have, where one has more
    const named = (note: Block[], id: number) => {
      const { table: { heads }, col } = placeIn(note, id);
      return { own: heads?.[col]!.words, line: new Map(heads?.map((h, i) => [h.words, lineOf(note, id)[i]!.words])) };
    };
    const [few, many] = [named(was, own), named(this.note, now)].sort((a, b) => a.line.size - b.line.size) as [ReturnType<typeof named>, ReturnType<typeof named>];
    if (few.line.size && few.own === many.own && [...few.line].every(([head, words]) => many.line.get(head) === words)) return true;
    const shape = (note: Block[]) => JSON.stringify(tablesIn(note).map((t) => [!!t.heads, t.rows.map((r) => r.length)]));
    const index = before.findIndex((c) => c.id === own);
    return shape(was) === shape(this.note) && after[index]!.id === now && before.filter((c, i) => c.words !== after[i]!.words).length <= 1;
  }

  /** The cases that must not be lost: nothing in the caret's row changed, and no row reads as it does. */
  private plainlyThere(name: string, was: Block[], own: number): boolean {
    const row = linesIn(was).find((line) => line.some((c) => c.id === own))!;
    const reads = (line: Cell[]) => line.map((c) => c.words).join('|');
    const alone = (note: Block[]) => linesIn(note).filter((line) => reads(line) === reads(row)).length === 1;
    const still = linesIn(this.note).some((line) => line.map((c) => c.id).join() === row.map((c) => c.id).join() && reads(line) === reads(row));
    if (!still) return false;
    return name === 'text changed' || name === 'cell changed' || (row.some((c) => c.words) && alone(was) && alone(this.note));
  }

  private count(name: string, was: Block[], own: number, now: number | null): void {
    (now === null ? this.tally.left : this.tally.stayed).add(name);
    if (now === null) this.tally.lost++;
    else this.tally.kept++;
    const table = tablesIn(was).find((t) => cellsIn([t]).some((c) => c.id === own))!;
    if (table.rows[0]!.length === 1) this.tally.oneColumn++;
    if (!table.heads) this.tally.bare++;
    const rows = linesIn(was).map((line) => line.map((c) => c.words).join('|'));
    if (new Set(rows).size < rows.length) this.tally.alike++;
  }
}

function inTurn(trial: Trial, ...acts: (() => void)[]): void {
  for (const act of acts) {
    if (trial.over) return;
    act();
    assertHeld(trial.editor);
  }
}

const STEP: [weight: number, act: (trial: Trial) => void][] = [
  [3, (t) => t.enter()],
  [5, (t) => t.letter()],
  [2, (t) => t.erase()],
  [7, (t) => t.back('undo')],
  [4, (t) => t.back('redo')],
  [6, (t) => t.outside(false)],
  [2, (t) => t.outside(true)],
  [1, (t) => t.cutOver()],
  [2, (t) => t.eraseBeside()],
  [1, (t) => t.cutHtml('row')],
  [0.5, (t) => t.cutHtml('table')],
  [1, (t) => t.retype()],
  // seldom, because it can join two paragraphs, which ends the trial
  [0.4, (t) => t.selected()],
  // another hand between a letter and its undo, and a letter on top of it at times
  [3, (t) => inTurn(t, () => t.letter(), () => t.outside(false), () => t.back('undo'), () => t.back('redo'))],
  [1, (t) => inTurn(t, () => t.letter(), () => t.outside(false), () => t.back('undo'), () => t.back('undo'), () => t.back('redo'))],
  // a table goes that has its like in the note, with more columns
  [1, (t) => inTurn(t, () => t.outside(false, ['table doubled wider']), () => t.enter(), () => t.outside(false, ['table removed']))],
  [10, (t) => t.ask()],
  [2, (t) => t.leaveBelow()],
  // another hand between a row or column and its undo, a letter on top of it at times
  [4, (t) => inTurn(t, () => t.ask(), () => t.outside(false), () => t.back('undo'), () => t.back('undo'), () => t.back('redo'))],
];

function run(seed: number, tally: Tally): void {
  const rng = random(seed);
  const trial = new Trial(rng, tally);
  const log: string[] = [];
  try {
    for (let i = 0; i < STEPS && !trial.over; i++, tally.steps++) {
      if (trial.caret() === null && rng.next() < 0.7) trial.enter();
      let at = rng.next() * STEP.reduce((sum, [weight]) => sum + weight, 0);
      const step = STEP.findIndex(([weight]) => (at -= weight) < 0);
      log.push(`step ${i}, ${STEP[step]![1]}, in ${JSON.stringify(trial.editor.getDoc())} at ${trial.editor.view.state.selection.main.head}`);
      STEP[step]![1](trial);
      assertHeld(trial.editor);
    }
  } catch (cause) {
    throw new Error(`seed ${seed}\n${log.slice(-Number(process.env['HNE_LOG'] ?? 3)).join('\n')}\nnow ${JSON.stringify(trial.editor.getDoc())}\n${cause}`);
  } finally {
    trial.editor.destroy();
  }
}

describe('which cell the caret and the undo history are in', () => {
  it('is known for certain, or it is none, whatever another hand does to the tables', () => {
    mock.method(console, 'warn', () => { refusals++; });
    const tally: Tally = { stayed: new Set(), left: new Set(), steps: 0, kept: 0, lost: 0, undone: 0, cut: 0, beside: 0, back: 0, refused: 0, oneColumn: 0, bare: 0, alike: 0, rows: 0, columns: 0, tables: 0, barred: 0, pastEnd: 0, exact: 0, between: 0, turned: 0 };
    for (let i = 0; i < SEEDS; i++) run(BASE_SEED + i * 7919, tally);
    const { stayed, left, ...counts } = tally;
    console.log(`${SEEDS} seeds: ${JSON.stringify(counts)}`);
    // every act left the caret in its cell at some time, and those that take a cell out moved it
    expect([...stayed].filter((n) => n in ACTS).sort()).toEqual(Object.keys(ACTS).sort());
    for (const name of ['row removed', 'table removed', 'table replaced']) expect([...left]).toContain(name);
    expect([...left]).not.toContain('text changed');
    expect(counts.steps).toBeGreaterThan(SEEDS * STEPS * 0.4);
    for (const [what, times] of Object.entries(counts)) expect(times, what).toBeGreaterThan(SEEDS / 4);
  });
});
