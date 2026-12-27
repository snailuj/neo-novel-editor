// The safety of typing in a table: whatever is done in a cell, the table keeps its rows and
// cells, and no byte outside that cell changes, but for one empty row or column that goes in
// or one that comes out, with every other cell to the letter. Held over seeded random editing
// of the real editor, by a parser and a comparison the editor does not use for it.

import { afterEach, describe, expect, it, mock } from './kit.ts';
import { history } from '@codemirror/commands';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import type { CommandName, HtmlEditor } from '../../../src/note-editor/index.ts';
import { alter } from '../../../src/note-editor/cell-moves.ts';
import { readDraft } from '../../../src/note-editor/draft.ts';
import { readGrid } from '../../../src/note-editor/grid.ts';
import type { Act } from '../../../src/note-editor/shape.ts';
import { reshape, throughCell, trusted } from '../../../src/note-editor/state.ts';
import { assertHeld } from './held.ts';
import { cellWithCaret, copy, inCell, mount, paste, press, pressOn, select } from './mount.ts';
import { CHARS, MARKERS, PASTES, random, typeChar, type Random } from './random.ts';

const STEPS = 300;
const BASE_SEED = Number(process.env['HNE_SEED'] ?? 20261225);

// The pause lets the closed editors go. Without it the run holds all of them, 2.5 GB, and a Mac
// on GitHub gives node 2 GB.
afterEach(async () => {
  document.body.replaceChildren();
  await new Promise((resolve) => { setTimeout(resolve); });
});

const NOTES: [string, string][] = [
  ['a plain table', '<body>\n<p>Above.</p>\n<table>\n<thead>\n<tr><th>Day</th><th>High</th></tr>\n</thead>\n<tbody>\n<tr><td>Monday</td><td>05:10 at the <b>bell</b></td></tr>\n<tr><td></td><td><a href="keeper.html">Keeper</a> &amp; co<br>gone</td></tr>\n</tbody>\n</table>\n<p>Below.</p>\n</body>\n'],
  ['odd spacing', '<body>\n<p>a</p>\n<TABLE class=x >\n  <tr ><TD  id="k" >one <em>two</em> three</TD >\n\t<td\n>\n  four\n</td></tr>\n<!-- kept --><tr><td> </td><td>&nbsp;x</td></tr>\n</TABLE  >\n<p>b</p>\n</body>'],
  ['ends left out', '<body>\n<p>a</p>\n<table><tr><td>one <i>two</i><td>two<tr><td>three\n<td>four &lt; five</table>\n<p>b</p>\n</body>'],
  ['joined cells', '<body>\n<table><caption>Boats</caption><tr><th colspan=2>wide</th><th>c</th></tr><tr><td rowspan="2">tall</td><td>b</td><td>c</td></tr><tr><td>d</td><td>e</td></tr></table>\n<p>b</p>\n</body>'],
  ['two tables, one filled in', '<body>\n<table><tr><td>x</td></tr></table>\n<!-- hoard-table\nwhere:\n  project: self\ncolumns: [page, stage]\n-->\n<table>\n<thead>\n<tr><th>Page</th><th>Stage</th></tr>\n</thead>\n<tbody>\n<tr><td><a href="keeper.html">Keeper</a></td><td>baby</td></tr>\n</tbody>\n</table>\n<!-- /hoard-table 0123abcd -->\n</body>\n'],
];

const COMMANDS: CommandName[] = ['bold', 'italic', 'strike', 'code', 'link', 'heading1', 'bulletList', 'quote', 'rule'];
const MOVES = ['Tab', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];

const anyCell = (editor: HtmlEditor, rng: Random) => rng.pick(drawn(editor));
const spot = (editor: HtmlEditor, rng: Random) => rng.int(inCell(editor).view.state.doc.length + 1);

type Step = [name: string, weight: number, act: (editor: HtmlEditor, rng: Random) => void];

/** What the browser itself asks for: a change over any stretch of the cell's source, tags and all. */
function raw(editor: HtmlEditor, rng: Random, insert: string, userEvent: string): void {
  const { view } = inCell(editor);
  const [from, to] = [spot(editor, rng), spot(editor, rng)].sort((a, b) => a - b) as [number, number];
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent });
}

const IN_CELL: Step[] = [
  ['type', 26, (e, r) => typeChar(inCell(e), r.pick(CHARS))],
  ['marker', 5, (e, r) => [...r.pick(MARKERS)].forEach((c) => typeChar(inCell(e), c))],
  ['place', 8, (e, r) => select(inCell(e), spot(e, r))],
  ['select', 8, (e, r) => select(inCell(e), spot(e, r), spot(e, r))],
  ['erase', 14, (e, r) => press(inCell(e), r.pick(['Backspace', 'Delete']), { ctrlKey: r.next() < 0.2 })],
  ['new line', 3, (e) => press(inCell(e), 'Enter', { shiftKey: true })],
  ['delete range', 5, (e, r) => raw(e, r, '', r.pick(['delete.selection', 'delete.backward']))],
  ['replace range', 5, (e, r) => raw(e, r, r.pick(['x', '<', '</td>', 'a\n\nb', '<td>']), 'input.type')],
  ['compose', 4, (e, r) => {
    raw(e, r, 'し', 'input.type.compose.start');
    const { view } = inCell(e);
    const to = view.state.selection.main.head;
    if (view.state.sliceDoc(to - 1, to) === 'し') view.dispatch({ changes: { from: to - 1, to, insert: r.pick(['潮', '潮が', '']) }, userEvent: 'input.type.compose' });
  }],
  ['format', 8, (e, r) => { e.run(r.pick(COMMANDS)); }],
  ['paste', 5, (e, r) => paste(inCell(e), r.pick([...PASTES, { html: '<table><tr><td>1</td><td>2</td></tr></table>' }, { text: '</td></tr><tr><td>' }]))],
  ['cut', 2, (e) => { copy(inCell(e), 'cut'); }],
];
const GO: Step[] = [
  ['press', 6, (e, r) => {
    pressOn(anyCell(e, r), { button: 2 });
    // the button comes up, and a moment later the caret settles
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    e.view.dispatch({ selection: e.view.state.selection });
  }],
  ['move', 6, (e, r) => {
    const key = r.pick(MOVES);
    press(inCell(e), key, { shiftKey: key !== 'Enter' && r.next() < 0.3 });
  }],
];
const ACTS: Act[] = ['row-below', 'row-above', 'column-after', 'column-before', 'remove-row', 'remove-column', 'remove-table'];
/** Does something, and brings a table that goes with it straight back. */
function sparing(e: HtmlEditor, act: () => void): void {
  const tables = () => e.view.dom.querySelectorAll('.hne-table').length;
  const count = tables();
  act();
  if (tables() < count) e.run('undo');
}
const RESHAPE: Step = ['reshape', 14, (e, r) => {
  // the press on the way to the button settles a link being typed
  if (readDraft(e.view.state)) {
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    return;
  }
  const { rows } = cellWithCaret(e)!.closest('table')!;
  // a table does not grow for ever
  const act = r.pick(ACTS.filter((a) => /^remove/.test(a) || (/^row/.test(a) ? rows.length < 7 : rows[0]!.cells.length < 6)));
  sparing(e, () => { alter(e.view, act); });
}];
const BACK: Step[] = [['undo', 5, (e) => { e.run('undo'); }], ['redo', 4, (e) => { sparing(e, () => { e.run('redo'); }); }]];
/** An edit that says it was made in the caret's cell, or to its row, and may be anything: a fault in the editor, for the guard to stop. */
const FAULT: Step = ['fault', 6, (e, r) => {
  const { from, to } = cellOf(e);
  const reach = r.pick([0, 0, 12]);
  const near = () => Math.min(Math.max(from - reach + r.int(to - from + 2 * reach + 1), 0), e.getDoc().length);
  const [a, b] = [near(), near()].sort((x, y) => x - y) as [number, number];
  e.view.dispatch({ changes: { from: a, to: b, insert: r.pick(['', 'x', 'y', '<b>', '</td><td>', '</tr><tr><td>', '<p>x</p>', '</table>', '<!--', '<tr><td></td></tr>', '<tr><td></td><td></td></tr>']) }, effects: r.pick([throughCell.of(from), reshape.of('')]), annotations: trusted.of(true), userEvent: 'input.fault' });
}];
const OUTSIDE: Step[] = [['another hand', 6, (e, r) => {
  const doc = e.getDoc();
  const [source, at] = [doc.match(/<table[\s\S]*?<\/table\s*>/i)![0], doc.search(/<table/i)];
  const cell = r.pick(readGrid(source)!.cells);
  e.update(`${doc.slice(0, at + cell.from)}${r.pick(['', 'tide', '<b>gull</b>', source.slice(cell.from, cell.to).trim()])}${doc.slice(at + cell.to)}`);
}], ['rows', 4, (e, r) => {
  const doc = e.getDoc();
  const table = r.pick([...doc.matchAll(/<table[\s\S]*?<\/table\s*>/gi)]);
  const rows = [...table[0].matchAll(/<tr\b[\s\S]*?(?=<tr\b|<\/tbody|<\/thead|<\/table)/gi)];
  const row = r.pick(rows);
  const [at, more] = [table.index + row.index, r.pick([row[0] + row[0], '<tr><td>tide</td></tr>' + row[0]])];
  // a table keeps its last row of cells, and does not grow for ever
  const now = rows.filter(([cells]) => /<t[dh]/i.test(cells)).length === 1 ? more : rows.length > 4 ? '' : r.pick(['', more]);
  e.update(doc.slice(0, at) + now + doc.slice(at + row[0].length));
}]];

function choose(steps: readonly Step[], rng: Random): Step {
  let at = rng.int(steps.reduce((sum, [, weight]) => sum + weight, 0));
  return steps.find(([, weight]) => (at -= weight) < 0)!;
}

/** Each table's rows as how many cells they hold and what those span, by the browser's own parser. */
const shape = (doc: string) => [...new DOMParser().parseFromString(doc, 'text/html').querySelectorAll('table')].map((t) => [...t.rows].map((r) => [...r.cells].map((c) => `${c.tagName}${c.colSpan}${c.rowSpan}`).join(' ')));

/** Where the words of every cell of every table lie in the note. */
function stretches(doc: string): [number, number][] {
  const out: [number, number][] = [];
  const visit = (node: DefaultTreeAdapterMap['parentNode']): void => {
    for (const child of node.childNodes) {
      const at = 'tagName' in child && (child.tagName === 'td' || child.tagName === 'th') ? child.sourceCodeLocation : null;
      if (at) out.push([at.startTag!.endOffset, (at.endTag ?? { startOffset: at.endOffset }).startOffset]);
      else if ('childNodes' in child) visit(child);
    }
  };
  visit(parse(doc, { sourceCodeLocationInfo: true }));
  return out;
}

/** The cell a change was made in, where all of it was made in one. */
function onlyCell(before: string, after: string): number {
  return stretches(before).findIndex(([from, to]) => after.slice(0, from) === before.slice(0, from) && after.endsWith(before.slice(to)) && after.length >= from + before.length - to);
}

/** Where the words of the caret's cell lie in the note. */
function cellOf(editor: HtmlEditor): { from: number; to: number } {
  const [from, to] = stretches(editor.getDoc())[drawn(editor).indexOf(cellWithCaret(editor)!)]!;
  return { from, to };
}
const drawn = (editor: HtmlEditor): Element[] => [...editor.view.dom.querySelectorAll('.hne-table td, .hne-table th')];

/** The words on screen in every cell, against those a browser would show for the note. A [[link]] may show its brackets or not. */
function assertShown(editor: HtmlEditor): void {
  const words = (el: Element) => el.textContent!.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/\s+/g, ' ').trim();
  const shown = drawn(editor).map((el) => words(el.querySelector('.cm-content') ?? el));
  const wanted = [...new DOMParser().parseFromString(editor.getDoc(), 'text/html').querySelectorAll('td, th')].map(words);
  expect(shown).toEqual(wanted);
}

interface Tally {
  /** The note being edited. */
  note: string;
  steps: number;
  changed: number;
  cells: Set<string>;
  took: Set<string>;
  refused: Set<string>;
  /** The steps that put in or took out a row or column. */
  reshaped: Set<string>;
}

/** The rows of a note's tables with each cell to the letter, and all the rest of the note but the space in it. */
function written(doc: string): { rows: string[][]; rest: string } {
  const rows: string[][] = [];
  let [rest, end] = ['', 0];
  const visit = (node: DefaultTreeAdapterMap['parentNode']): void => {
    for (const child of node.childNodes) {
      const at = 'tagName' in child ? child.sourceCodeLocation : null;
      if (at && 'tagName' in child && child.tagName === 'tr') rows.push([]);
      if (at && 'tagName' in child && /^t[dh]$/.test(child.tagName)) {
        rows.at(-1)!.push(doc.slice(at.startOffset, at.endOffset));
        rest += doc.slice(end, at.startOffset);
        end = at.endOffset;
      } else if ('childNodes' in child) visit(child);
    }
  };
  visit(parse(doc, { sourceCodeLocationInfo: true }));
  return { rows, rest: (rest + doc.slice(end)).replace(/\s+/g, '') };
}

/** One row more, or one cell more in each row that reaches so far, and nothing else but space around them. Those that come new are empty. */
function assertOneLine(before: string, after: string): void {
  const [was, now] = [written(before), written(after)];
  const [less, more] = was.rows.flat().length < now.rows.flat().length ? [was, now] : [now, was];
  const without = <T>(list: readonly T[], match: (rest: T[]) => boolean): T | undefined => list.find((_, i) => match(list.toSpliced(i, 1)));
  const same = (a: unknown) => (b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const row = more.rows.length > less.rows.length;
  const line = row ? without(more.rows, same(less.rows)) : more.rows.flatMap((r, i) => (same(r)(less.rows[i]) ? [] : [without(r, same(less.rows[i]))]));
  expect(line?.length && line.every((c) => c !== undefined), 'more or less than one row or column went in or out').toBeTruthy();
  if (more === now) expect(line!.join('').replace(/<t([dh])>\s*<\/t\1>\s*/gi, ''), 'what is new is not empty').toBe('');
  const tags = [...more.rest.matchAll(/<tr[^>]*>(?:<\/tr>)?/gi)].map((m) => more.rest.slice(0, m.index) + more.rest.slice(m.index + m[0].length));
  expect(row ? tags : [more.rest], 'something between the cells changed').toContain(less.rest);
}

/** The steps that may put in or take out a row or a column. */
const RESHAPES = ['move', 'reshape', 'undo', 'redo', 'fault'];

function assertStep(name: string, before: string, after: string, cell: number, drafting: boolean, tally: Tally): void {
  if (name === 'rows') return;
  if (RESHAPES.includes(name) && JSON.stringify(shape(after)) !== JSON.stringify(shape(before))) {
    tally.reshaped.add(name);
    // undoing it gives a row its words back
    return name === 'undo' || name === 'redo' ? assertOneLine(...([before, after].sort((a, b) => b.length - a.length) as [string, string])) : assertOneLine(before, after);
  }
  expect(shape(after), 'the table lost or gained a row or a cell').toEqual(shape(before));
  if (after === before) return;
  // moving on from a link being typed settles it
  if (!drafting) expect(GO.map(([n]) => n), 'a move changed the note').not.toContain(name);
  const at = name === 'undo' || name === 'redo' || name === 'another hand' ? onlyCell(before, after) : cell;
  const [from, to] = stretches(before)[at] ?? [0, 0];
  expect([after.slice(0, from), after.slice(from + after.length - before.length + to - from)], 'bytes outside the cell changed').toEqual([before.slice(0, from), before.slice(to)]);
}

interface Run {
  editor: HtmlEditor;
  steps: readonly Step[];
  rng: Random;
  /** What the editor logged since the last step. */
  complaints: unknown[];
  tally: Tally;
  /** How many cells the note began with. */
  size: number;
}

/** Does one step and holds the note against what it was. */
function takeStep({ editor, steps, rng, complaints, tally, size }: Run, log: string[]): void {
  const cell = drawn(editor).indexOf(cellWithCaret(editor)!);
  const whole = drawn(editor).length === size;
  const before = editor.getDoc();
  const drafting = readDraft(editor.view.state) !== null;
  const [op, , act] = choose(steps, rng);
  const [faulty, shared] = [steps.includes(FAULT), steps.includes(OUTSIDE[0]!)];
  log.push(`${log.length} ${op} in cell ${cell}`);
  try {
    act(editor, rng);
    assertHeld(editor);
    assertStep(op, before, editor.getDoc(), cell, drafting, tally);
    // a fault kept inside the cell can still spoil that cell's own words
    if (!faulty) assertShown(editor);
    // faults are there to be refused, and what another hand wrote over cannot always be undone
    const refused = faulty || (shared && editor.getDoc() === before && BACK.some(([n]) => n === op));
    if (refused && complaints.length) tally.refused.add(op);
    if (refused) complaints.length = 0;
    expect(complaints.map((c) => JSON.stringify(c)), 'the editor logged a warning or an error').toEqual([]);
  } catch (cause) {
    throw new Error(`${log.slice(-6).join('\n  ')}\nbefore: ${JSON.stringify(before)}\nafter:  ${JSON.stringify(editor.getDoc())}\n${cause}`);
  }
  tally.steps++;
  if (editor.getDoc() === before) return;
  tally.changed++;
  tally.took.add(op);
  if (whole && !shared && !faulty && IN_CELL.some(([n]) => n === op)) tally.cells.add(`${tally.note} ${cell}`);
}

function hammer(name: string, start: string, steps: readonly Step[], seed: number, tally: Tally): void {
  tally.note = name;
  const complaints: unknown[] = [];
  const watch = (['warn', 'error'] as const).map((kind) => mock.method(console, kind, (...args: unknown[]) => { complaints.push(args); }));
  const editor = mount(start, { extensions: [history({ minDepth: 100000 })] });
  const run: Run = { editor, steps, rng: random(seed), complaints, tally, size: drawn(editor).length };
  const log: string[] = [];
  try {
    for (let step = 0; step < STEPS; step++) {
      if (!cellWithCaret(editor)) pressOn(anyCell(editor, run.rng), { button: 2 });
      takeStep(run, log);
      // cells stay small enough that the run stays quick
      const { length } = inCellOrNull(editor)?.view.state.doc ?? { length: 0 };
      if (length > 160) { select(inCell(editor), 0, length); press(inCell(editor), 'Backspace'); }
    }
    if (steps.includes(OUTSIDE[0]!)) return;
    for (let now = editor.getDoc(); editor.run('undo'); now = editor.getDoc()) {
      expect(complaints.map((c) => JSON.stringify(c)), `an undo was refused, from ${JSON.stringify(now)}`).toEqual([]);
    }
    expect(editor.getDoc(), 'undo did not return the starting bytes').toBe(start);
  } catch (cause) {
    throw new Error(`note "${name}", seed ${seed}\n  ${cause}`);
  } finally {
    watch.forEach((m) => m.mock.restore());
    editor.destroy();
  }
}
const inCellOrNull = (editor: HtmlEditor) => (cellWithCaret(editor) ? inCell(editor) : null);

describe('random editing in table cells', () => {
  const tally: Tally = { note: '', steps: 0, changed: 0, cells: new Set(), took: new Set(), refused: new Set(), reshaped: new Set() };

  it.each(NOTES)('keeps every row and cell and every byte around the cell, and undoes exactly: %s', (name, start) => {
    for (let round = 0; round < 2; round++) hammer(name, start, [...IN_CELL, ...GO, ...BACK], BASE_SEED + round * 7919 + start.length, tally);
  });

  it.each(NOTES)('and with another hand in the same tables: %s', (name, start) => {
    hammer(name, start, [...IN_CELL, ...GO, ...BACK, ...OUTSIDE], BASE_SEED + 104729 + start.length, tally);
  });

  it.each(NOTES)('and with rows and columns going in and coming out: %s', (name, start) => {
    for (let round = 0; round < 2; round++) hammer(name, start, [...IN_CELL, RESHAPE, ...GO, ...BACK, ...BACK], BASE_SEED + 350377 + round * 7919 + start.length, tally);
  });

  it.each(NOTES)('and with another hand at that: %s', (name, start) => {
    hammer(name, start, [...IN_CELL, RESHAPE, ...GO, ...BACK, ...OUTSIDE], BASE_SEED + 479001 + start.length, tally);
  });

  it.each(NOTES)('and with faults in the editor itself, for the guard to stop: %s', (name, start) => {
    hammer(name, start, [...IN_CELL, FAULT, ...GO, ...BACK], BASE_SEED + 224737 + start.length, tally);
  });

  it('reached every cell that takes typing, and every kind of step changed something', () => {
    // all but the filled-in table's two headings and one page name
    expect(tally.cells.size).toBe(6 + 4 + 4 + 7 + 2);
    expect(tally.steps).toBe(NOTES.length * 7 * STEPS);
    expect(tally.changed).toBeGreaterThan(tally.steps / 3);
    expect([...tally.took].sort()).toEqual([...IN_CELL, RESHAPE, ...GO, FAULT, ...BACK, ...OUTSIDE].map(([n]) => n).filter((n) => !['place', 'select'].includes(n)).sort());
    expect([...tally.refused]).toContain('fault');
    expect([...tally.reshaped]).toEqual(expect.arrayContaining(['move', 'reshape', 'undo', 'redo']));
  });
});
