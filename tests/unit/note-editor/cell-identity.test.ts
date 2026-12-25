// Rule: whatever another hand does to a note's tables, the caret is in the very cell it was
// in, or in no cell, and the next letter goes where the caret is; and an undo or redo changes
// the cell its edit was made in, or no cell. Which cell is which is kept here, by a number no
// word of the note tells, because rows, tables and whole columns of words repeat.

import { afterEach, describe, expect, it, mock } from './kit.ts';
import { redoDepth, undoDepth } from '@codemirror/commands';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { cellWithCaret, inCell, mount, press, pressOn, select, type } from './mount.ts';
import { random, type Random } from './random.ts';

const STEPS = 60;
const BASE_SEED = Number(process.env['HNE_SEED'] ?? 20261225);
const SEEDS = Number(process.env['HNE_SEEDS'] ?? 30);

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
const linesIn = (note: readonly Block[]): Cell[][] => tablesIn(note).flatMap((t) => [...(t.heads ? [t.heads] : []), ...t.rows]);

function drawn(note: readonly Block[]): string {
  const row = (tag: string, cells: Cell[]) => `<tr>${cells.map((c) => `<${tag}>${c.words}</${tag}>`).join('')}</tr>`;
  const table = ({ heads, rows, oneLine }: Table) => ['<table>', ...(heads ? [row('th', heads)] : []), ...rows.map((r) => row('td', r)), '</table>'].join(oneLine ? '' : '\n');
  return `<body>\n${note.map((b) => (isTable(b) ? table(b) : `<p>${b.text}</p>`)).join('\n')}\n<p>End.</p>\n</body>\n`;
}

const copyNote = (note: readonly Block[]): Block[] =>
  note.map((b) => (isTable(b) ? { ...b, heads: b.heads && b.heads.map((c) => ({ ...c })), rows: b.rows.map((r) => r.map((c) => ({ ...c }))) } : { ...b }));

const swap = <T>(list: T[], a: number, b: number): void => { [list[a], list[b]] = [list[b]!, list[a]!]; };
const move = <T>(list: T[], from: number, to: number): void => { list.splice(to, 0, ...list.splice(from, 1)); };

type Act = (note: Block[], rng: Random) => void;
const onRows = (act: (rows: Cell[][], rng: Random, table: Table) => void): Act => (note, rng) => {
  const table = rng.pick(tablesIn(note));
  act(table.rows, rng, table);
};
const put = (rows: Cell[][], rng: Random, row: Cell[]): void => { if (rows.length < 6) rows.splice(rng.int(rows.length + 1), 0, row); };

/** What another hand does to a note, one thing each. A change that leaves the text as it was is none. */
const ACTS: Record<string, Act> = {
  'text changed': (note, rng) => { const p = note.find((b) => !isTable(b)); if (p && !isTable(p)) p.text = `Above ${rng.int(1000)}.`; },
  'cell changed': (note, rng) => { rng.pick(cellsIn(note)).words = rng.pick(WORDS); },
  'row added': onRows((rows, rng, table) => { put(rows, rng, newRow(rng, table.heads?.length ?? rows[0]!.length)); }),
  'row doubled': onRows((rows, rng) => { put(rows, rng, copyOf(rng.pick(rows))); }),
  'row removed': onRows((rows, rng) => { if (rows.length > 1) rows.splice(rng.int(rows.length), 1); }),
  'rows swapped': onRows((rows, rng) => { swap(rows, rng.int(rows.length), rng.int(rows.length)); }),
  'row moved': onRows((rows, rng) => { move(rows, rng.int(rows.length), rng.int(rows.length)); }),
  'table added': (note, rng) => { if (tablesIn(note).length < 4) note.splice(rng.int(note.length + 1), 0, newTable(rng)); },
  'table doubled': (note, rng) => {
    const from = rng.pick(tablesIn(note));
    if (tablesIn(note).length < 4) note.splice(rng.int(note.length + 1), 0, { ...from, heads: from.heads && copyOf(from.heads), rows: from.rows.map(copyOf) });
  },
  'table removed': (note, rng) => { if (tablesIn(note).length > 1) note.splice(note.indexOf(rng.pick(tablesIn(note))), 1); },
  'tables swapped': (note, rng) => { swap(note, note.indexOf(rng.pick(tablesIn(note))), note.indexOf(rng.pick(tablesIn(note)))); },
  'table moved': (note, rng) => { move(note, note.indexOf(rng.pick(tablesIn(note))), rng.int(note.length)); },
};

/** What each cell of a note holds, in order, by a parser the editor does not use for it. */
function held(doc: string): string[] {
  const out: string[] = [];
  const visit = (node: DefaultTreeAdapterMap['parentNode']): void => {
    for (const child of node.childNodes) {
      const at = 'tagName' in child && /^t[dh]$/.test(child.tagName) ? child.sourceCodeLocation : null;
      if (at) out.push(doc.slice(at.startTag!.endOffset, at.endTag!.startOffset));
      else if ('childNodes' in child) visit(child);
    }
  };
  visit(parse(doc, { sourceCodeLocationInfo: true }));
  return out;
}

interface Tally { stayed: Set<string>; left: Set<string>; steps: number; kept: number; lost: number; undone: number; refused: number; oneColumn: number; bare: number; alike: number }

class Trial {
  note: Block[];
  readonly editor: HtmlEditor;
  /** The cells whose edits each event of the history holds, or null for one in the text. */
  private done: Set<number | null>[] = [];
  private gone: Set<number | null>[] = [];
  private readonly rng: Random;
  private readonly tally: Tally;

  constructor(rng: Random, tally: Tally) {
    this.rng = rng;
    this.tally = tally;
    this.note = [{ text: 'Above.' }, ...Array.from({ length: 1 + rng.int(3) }, () => newTable(rng)), { text: 'Under.' }];
    this.editor = mount(drawn(this.note));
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

  /** Does something in the editor, and returns the cells whose words it changed. */
  private change(act: () => void): number[] {
    act();
    const cells = cellsIn(this.note);
    const now = held(this.editor.getDoc());
    expect(now).toHaveLength(cells.length);
    const changed = cells.filter((c, i) => c.words !== now[i]);
    cells.forEach((c, i) => { c.words = now[i]!; });
    return changed.map((c) => c.id);
  }

  /** Text outside the tables belongs to the model too. */
  private readText(): void {
    const texts = [...this.editor.getDoc().replace(/<table>[\s\S]*?<\/table>/g, '').matchAll(/<p>(.*?)<\/p>/g)].map((m) => m[1]!);
    for (const block of this.note) if (!isTable(block)) block.text = texts.shift()!;
    this.end = texts.shift()!;
  }
  private end = 'End.';
  private source(note = this.note): string { return drawn(note).replace('End.', this.end); }

  /** True once the note is past what is kept of it here. */
  over = false;

  type(act: () => void): void {
    const at = this.caret();
    const { state } = this.editor.view;
    const before = undoDepth(state);
    const changed = this.change(act);
    expect(changed.filter((id) => id !== at), 'typing changed another cell than the caret\'s').toEqual([]);
    this.readText();
    const after = undoDepth(this.editor.view.state);
    for (let i = before; i < after; i++) this.done[i] = new Set([at]);
    this.done.length = after;
    this.done.at(-1)?.add(at);
    this.gone.length = redoDepth(this.editor.view.state);
  }

  /** One letter, where the caret is, or over what an undo has selected. */
  letter(): void {
    const at = this.caret();
    const doc = this.editor.getDoc();
    const { empty } = this.editor.view.state.selection.main;
    this.type(() => type(at === null ? this.editor : inCell(this.editor), 'x'));
    if (empty) expect(this.editor.getDoc()).toHaveLength(doc.length + 1);
    if (at !== null) expect(this.caret()).toBe(at);
  }

  enter(): void {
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

  back(command: 'undo' | 'redo'): void {
    const [from, to] = command === 'undo' ? [this.done, this.gone] : [this.gone, this.done];
    const depth = () => (command === 'undo' ? [undoDepth, redoDepth] : [redoDepth, undoDepth]).map((f) => f(this.editor.view.state));
    const [before, head, at] = [this.editor.getDoc(), this.editor.view.state.selection.main.head, this.caret()];
    const cells = from.at(-1);
    const changed = this.change(() => { this.editor.run(command); });
    if (!cells) return expect(this.editor.getDoc()).toBe(before);
    this.readText();
    // letters typed in a paragraph that has gone since come back beside the tables: no matter here, but no text of this note
    this.over = cells.has(null) && this.source() !== this.editor.getDoc();
    from.length = depth()[0]!;
    if (depth()[1]! > to.length) to.push(cells);
    to.length = depth()[1]!;
    expect(changed.filter((id) => !cells.has(id)), `${command} changed a cell its edit was not made in`).toEqual([]);
    if (this.editor.getDoc() === before && !cells.has(null)) {
      // an edit can put back the very letters it took out, and then the caret is in its cell
      if (!cells.has(this.caret())) expect([this.editor.view.state.selection.main.head, this.caret()], `${command} did nothing and moved the caret`).toEqual([head, at]);
      this.tally.refused++;
    } else if (changed.length) {
      expect(this.caret(), `${command} left the caret in another cell than the one it changed`).toBe(changed[0]);
      this.tally.undone++;
    }
  }

  /** Another hand does one thing, or two at once. */
  outside(twice: boolean): void {
    const names = Array.from({ length: twice ? 2 : 1 }, () => this.rng.pick(Object.keys(ACTS)));
    const [was, own] = [this.note, this.caret()];
    const next = copyNote(was);
    for (const name of names) ACTS[name]!(next, this.rng);
    const [before, after] = [this.source(was), this.source(next)];
    if (before === after) return;
    expect(this.editor.getDoc()).toBe(before);
    this.editor.update(after);
    this.note = next;
    expect(this.editor.getDoc()).toBe(after);
    this.done.length = undoDepth(this.editor.view.state);
    this.gone.length = redoDepth(this.editor.view.state);
    const now = this.caret();
    if (own === null) return expect(now, `${names} put a caret in the text into a cell`).toBe(null);
    if (twice) expect(now === null || now === own || this.tellsNoneApart(was, own, now), `${names} moved the caret to another cell`).toBe(true);
    else expect([own, null], `${names} moved the caret to another cell`).toContain(now);
    if (!twice && this.plainlyThere(names[0]!, was, own)) expect(now, `${names} lost a cell that is plainly there`).toBe(own);
    this.count(names.join(), was, own, now);
    this.letter();
  }

  /** After two things at once, a cell nothing written could tell from the caret's: its row reads the same, or no other cell of the note changed. */
  private tellsNoneApart(was: Block[], own: number, now: number): boolean {
    const [before, after] = [cellsIn(was), cellsIn(this.note)];
    const lineOf = (note: Block[], id: number) => linesIn(note).find((line) => line.some((c) => c.id === id))!;
    const reads = (line: Cell[], id: number) => JSON.stringify([line.map((c) => c.words), line.findIndex((c) => c.id === id)]);
    if (reads(lineOf(was, own), own) === reads(lineOf(this.note, now), now)) return true;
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

const STEP: [weight: number, act: (trial: Trial) => void][] = [
  [3, (t) => t.enter()],
  [5, (t) => t.letter()],
  [2, (t) => t.erase()],
  [7, (t) => t.back('undo')],
  [4, (t) => t.back('redo')],
  [6, (t) => t.outside(false)],
  [2, (t) => t.outside(true)],
];

function run(seed: number, tally: Tally): void {
  const rng = random(seed);
  const trial = new Trial(rng, tally);
  const log: string[] = [];
  try {
    for (let i = 0; i < STEPS && !trial.over; i++, tally.steps++) {
      if (trial.caret() === null && rng.next() < 0.7) trial.enter();
      let at = rng.int(STEP.reduce((sum, [weight]) => sum + weight, 0));
      const step = STEP.findIndex(([weight]) => (at -= weight) < 0);
      log.push(`step ${i}, ${STEP[step]![1]}, in ${JSON.stringify(trial.editor.getDoc())} at ${trial.editor.view.state.selection.main.head}`);
      STEP[step]![1](trial);
    }
  } catch (cause) {
    throw new Error(`seed ${seed}\n${log.slice(-Number(process.env['HNE_LOG'] ?? 3)).join('\n')}\nnow ${JSON.stringify(trial.editor.getDoc())}\n${cause}`);
  } finally {
    trial.editor.destroy();
  }
}

describe('which cell the caret and the undo history are in', () => {
  it('is known for certain, or it is none, whatever another hand does to the tables', () => {
    mock.method(console, 'warn', () => {});
    const tally: Tally = { stayed: new Set(), left: new Set(), steps: 0, kept: 0, lost: 0, undone: 0, refused: 0, oneColumn: 0, bare: 0, alike: 0 };
    for (let i = 0; i < SEEDS; i++) run(BASE_SEED + i * 7919, tally);
    const { stayed, left, ...counts } = tally;
    console.log(`${SEEDS} seeds: ${JSON.stringify(counts)}`);
    // every act left the caret in its cell at some time, and those that take a cell out moved it
    expect([...stayed].filter((n) => n in ACTS).sort()).toEqual(Object.keys(ACTS).sort());
    for (const name of ['row removed', 'table removed']) expect([...left]).toContain(name);
    expect([...left]).not.toContain('text changed');
    expect(counts.steps).toBeGreaterThan(SEEDS * STEPS * 0.8);
    for (const [what, times] of Object.entries(counts)) expect(times, what).toBeGreaterThan(SEEDS);
  });
});
