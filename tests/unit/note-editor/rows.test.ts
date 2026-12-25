// Rule: a row or column goes in or comes out where the caret says, in one step that one undo
// takes back, caret and all; and after another hand has changed the table, an undo or redo of
// it gives exactly that row or column back, between the very cells it stood between, or does
// not touch the note.

import { afterEach, describe, expect, it, mock } from './kit.ts';
import { redoDepth, undoDepth } from '@codemirror/commands';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { alter } from '../../../src/note-editor/cell-moves.ts';
import { throughCell, reshape, trusted } from '../../../src/note-editor/state.ts';
import type { Act } from '../../../src/note-editor/shape.ts';
import { assertHeld } from './held.ts';
import { cellWithCaret, inCell, mount, pressOn, select, tableCell, type } from './mount.ts';

afterEach(() => { document.body.replaceChildren(); mock.restoreAll(); });

const HEAD = '<tr><th>Day</th><th>High</th></tr>\n';
const MON = '<tr><td>Monday</td><td>05:10</td></tr>\n';
const TUE = '<tr><td>Tuesday</td><td id="t"><b>05:58</b> &amp; late</td></tr>\n';
const WED = '<tr><td>Wednesday</td><td>06:47</td></tr>\n';
const BLANK = '<tr><td></td><td></td></tr>\n';
const note = (...rows: string[]) => `<body>\n<p>Above.</p>\n<table>\n${rows.join('')}</table>\n<p>Below.</p>\n</body>\n`;
const NOTE = note(HEAD, MON, TUE, WED);

const enter = (editor: HtmlEditor, row: number, col: number) => { pressOn(tableCell(editor, row, col)); };
/** The caret's cell by row and column and how far into its words the caret is, or the line of text it is in. */
function where(editor: HtmlEditor): string {
  const cell = cellWithCaret(editor);
  const { state } = editor.view;
  if (!cell) return state.doc.lineAt(state.selection.main.head).text;
  expect(cell.contains(document.activeElement), 'the caret\'s cell has no focus').toBe(true);
  return `${(cell.parentElement as HTMLTableRowElement).rowIndex},${cell.cellIndex}:${inCell(editor).view.state.selection.main.head}`;
}
const act = (editor: HtmlEditor, what: Act) => { const done = alter(editor.view, what); assertHeld(editor); return done; };
const run = (editor: HtmlEditor, command: 'undo' | 'redo') => { editor.run(command); assertHeld(editor); };
const quiet = () => mock.method(console, 'warn', () => {});

describe('adding and taking out', () => {
  // what is asked for in which cell, the note then, and the cell with the caret
  const CASES: [Act, [number, number], string, string][] = [
    ['row-below', [1, 1], note(HEAD, MON, BLANK, TUE, WED), '2,0:0'],
    ['row-below', [3, 0], note(HEAD, MON, TUE, WED, BLANK), '4,0:0'],
    ['row-below', [0, 1], note(HEAD, BLANK, MON, TUE, WED), '1,0:0'],
    ['row-above', [1, 1], note(HEAD, BLANK, MON, TUE, WED), '1,0:0'],
    ['column-after', [2, 0], NOTE.replaceAll('day</td>', 'day</td><td></td>').replace('Day</th>', 'Day</th><th></th>'), '2,1:0'],
    ['column-before', [0, 0], NOTE.replaceAll('<tr><td>', '<tr><td></td><td>').replace('<tr><th>', '<tr><th></th><th>'), '0,0:0'],
    ['remove-row', [2, 1], note(HEAD, MON, WED), '2,1:5'],
    ['remove-row', [3, 0], note(HEAD, MON, TUE), '2,0:7'],
    ['remove-column', [2, 0], NOTE.replace(/<t[dh]>\w+day<\/t[dh]>/g, '').replace('<th>Day</th>', ''), '2,0:23'],
    ['remove-column', [2, 1], NOTE.replace(/<td>\d.*?<\/td>/g, '').replace(/<td id.*?<\/td>/, '').replace('<th>High</th>', ''), '2,0:7'],
  ];
  for (const [what, [row, col], after, caret] of CASES) {
    it(`${what} from ${row},${col}: one step there, back and there again, and the caret with it`, () => {
      const editor = mount(NOTE);
      enter(editor, row, col);
      const { length } = inCell(editor).view.state.doc;
      // some letters are part of what comes back
      select(inCell(editor), length);
      type(inCell(editor), 'xy');
      const [typed, at] = [editor.getDoc(), where(editor)];
      expect(typed).not.toBe(NOTE);
      expect([act(editor, what), where(editor)]).toEqual([true, caret]);
      const [there, depth] = [editor.getDoc(), undoDepth(editor.view.state)];
      expect(there.replace('xy', '')).toBe(after);
      run(editor, 'undo');
      expect([editor.getDoc(), where(editor), undoDepth(editor.view.state)]).toEqual([typed, at, depth - 1]);
      run(editor, 'redo');
      expect([editor.getDoc(), where(editor)]).toEqual([there, caret]);
      // and typing goes on in the cell the caret is in, as a step of its own
      type(inCell(editor), 'z');
      const more = editor.getDoc();
      expect(more).not.toBe(there);
      run(editor, 'undo');
      expect(editor.getDoc()).toBe(there);
      while (undoDepth(editor.view.state)) run(editor, 'undo');
      expect(editor.getDoc()).toBe(NOTE);
      while (redoDepth(editor.view.state)) run(editor, 'redo');
      expect(editor.getDoc()).toBe(more);
    });
  }

  it('takes the table for an empty line with the caret in it, and gives it back whole', () => {
    const start = note(HEAD, TUE);
    const editor = mount(start);
    enter(editor, 1, 1);
    const at = where(editor);
    expect(act(editor, 'remove-table')).toBe(true);
    const bare = '<body>\n<p>Above.</p>\n<p></p>\n<p>Below.</p>\n</body>\n';
    expect([editor.getDoc(), where(editor)]).toEqual([bare, '<p></p>']);
    expect(document.activeElement).toBe(editor.view.contentDOM);
    type(editor, 'x');
    expect(editor.getDoc()).toBe(bare.replace('<p></p>', '<p>x</p>'));
    run(editor, 'undo');
    run(editor, 'undo');
    expect([editor.getDoc(), where(editor)]).toEqual([start, at]);
    run(editor, 'redo');
    expect([editor.getDoc(), where(editor)]).toEqual([bare, '<p></p>']);
  });

  it('does nothing, and says no, where it is barred or not offered, or no cell has the caret', () => {
    const editor = mount(NOTE);
    const nothing = (what: Act) => { expect([what, act(editor, what), editor.getDoc(), undoDepth(editor.view.state)]).toEqual([what, false, NOTE, 0]); };
    nothing('row-below');
    enter(editor, 0, 0);
    nothing('remove-row');
    nothing('row-above');
    nothing('remove-table');
  });
});

describe('undo and redo after another hand changed the note', () => {
  const [SUN, NEW] = ['<tr><td>Sunday</td><td>04:20</td></tr>\n', '<tr><td>Thursday</td><td>07:38</td></tr>\n'];
  /** Rows as another hand leaves them, from the rows it finds. */
  type Hand = (rows: string[]) => string[];
  const rowsOf = (doc: string) => doc.match(/<tr>.*\n/g)!;
  const HANDS: Record<string, Hand> = {
    'a row put in far above': ([h, ...rest]) => [h!, SUN, ...rest],
    'a row put at the end': (rows) => [...rows, NEW],
    'the rows turned round': ([h, ...rest]) => [h!, ...rest.reverse()],
    'the last two rows swapped': (rows) => [...rows.slice(0, -2), rows.at(-1)!, rows.at(-2)!],
    'the first row of the body taken out': ([h, , ...rest]) => [h!, ...rest],
    'the last row taken out': (rows) => rows.slice(0, -1),
    'every row changed': (rows) => rows.map((r) => r.replace(/day/g, 'tide')),
    'words changed in the first row of the body': ([h, first, ...rest]) => [h!, first!.replace(/\d\d:\d\d/, '05:12'), ...rest],
    'a column put in': (rows) => rows.map((r) => r.replace(/<\/t([dh])>/, '</t$1><t$1>west</t$1>')),
    'a column put at the end': (rows) => rows.map((r) => r.replace('</tr>', '<td>west</td></tr>')),
    'the first column taken out': (rows) => rows.map((r) => r.replace(/<t[dh]>.*?<\/t[dh]>/, '')),
    'the row doubled': ([h, first, ...rest]) => [h!, first!, first!, ...rest],
  };
  const cells = (row: string) => row.match(/<t[dh][^>]*>.*?<\/t[dh]>/g)!;
  /** No two cells of these notes read alike, so a row is known by any of its own. */
  const same = (a: string | undefined, b: string | undefined) => a === b || (!!a && !!b && cells(a).some((c) => cells(b).includes(c)));

  /** What the undo may give: the rows with the taken one back between its old neighbours, or the column back in the very rows. */
  function exact(was: string[], taken: string[], now: string[]): string | null {
    if (taken.length === was.length - 1) {
      const at = was.findIndex((r, i) => r !== taken[i]);
      const [over, below] = [was[at - 1], was[at + 1]];
      const i = now.findIndex((r, k) => same(r, over) && same(now[k + 1], below));
      return i < 0 ? null : now.toSpliced(i + 1, 0, was[at]!).join('');
    }
    const col = cells(was[0]!).findIndex((c, i) => c !== cells(taken[0]!)[i]);
    // a row changed in other cells is still that row
    return now.length === was.length ? now.map((r, k) => `<tr>${cells(r).toSpliced(col, 0, cells(was[k]!)[col]!).join('')}</tr>\n`).join('') : null;
  }

  for (const [name, hand] of Object.entries(HANDS)) {
    for (const [what, row, col] of [['remove-row', 2, 0], ['remove-row', 1, 1], ['remove-row', 3, 1], ['remove-column', 2, 1]] as const) {
      it(`${what} from ${row},${col}, then ${name}: it comes back whole in its place or not at all`, () => {
        quiet();
        const editor = mount(NOTE);
        enter(editor, row, col);
        act(editor, what);
        const taken = rowsOf(editor.getDoc());
        editor.update(note(...hand(taken)));
        const theirs = editor.getDoc();
        run(editor, 'undo');
        const back = editor.getDoc();
        if (back === theirs) return;
        expect(back).toBe(note(exact(rowsOf(NOTE), taken, hand(taken))!));
        run(editor, 'redo');
        expect(editor.getDoc()).toBe(theirs);
      });
    }
  }

  it('is not refused where the row or column plainly has its place', () => {
    const kept = (what: Act, [row, col]: [number, number], name: keyof typeof HANDS) => {
      const editor = mount(NOTE);
      enter(editor, row, col);
      act(editor, what);
      const taken = rowsOf(editor.getDoc());
      editor.update(note(...HANDS[name]!(taken)));
      run(editor, 'undo');
      expect([what, name, editor.getDoc()]).toEqual([what, name, note(exact(rowsOf(NOTE), taken, HANDS[name]!(taken))!)]);
    };
    kept('remove-row', [3, 1], 'a row put in far above');
    kept('remove-row', [2, 1], 'a row put at the end');
    kept('remove-row', [2, 1], 'words changed in the first row of the body');
    // all the words left in a row are what a column goes back beside
    const editor = mount(NOTE);
    enter(editor, 2, 0);
    act(editor, 'remove-column');
    editor.update(editor.getDoc().replace('Above.', 'Over it.'));
    run(editor, 'undo');
    expect(editor.getDoc()).toBe(NOTE.replace('Above.', 'Over it.'));
    // which row it was is not known by words that are new
    quiet();
    act(editor, 'remove-column');
    const theirs = editor.getDoc().replace('05:10', '05:12');
    editor.update(theirs);
    run(editor, 'undo');
    expect(editor.getDoc()).toBe(theirs);
  });

  it('puts back no row into a cell, and none out of a table that has gone', () => {
    quiet();
    for (const what of ['remove-row', 'remove-column', 'row-below', 'column-after'] as const) {
      for (const theirs of [NOTE.replace(/<table>[^]*<\/table>/, '<p>New words</p>'), NOTE.replace(/<table>[^]*<\/table>\n/, ''), note(WED), note(`<tr><td colspan="2">${HEAD}</td></tr>\n`.replace(HEAD, 'one')), note(HEAD, WED, TUE, MON).replaceAll('\n<tr>', '<tr>')]) {
        const editor = mount(NOTE);
        enter(editor, 2, 0);
        act(editor, what);
        editor.update(theirs);
        run(editor, 'undo');
        expect([what, editor.getDoc()]).toEqual([what, theirs]);
        run(editor, 'redo');
        expect([what, editor.getDoc()]).toEqual([what, theirs]);
        editor.destroy();
      }
    }
  });

  it('keeps to the empty line a table left, or gives the table back nowhere', () => {
    quiet();
    const start = note(HEAD, TUE);
    for (const [change, kept] of [
      [(doc: string) => doc.replace('Above.', 'Over it.'), true],
      [(doc: string) => doc.replace('<p></p>', '<p>New words</p>'), false],
      [(doc: string) => doc.replace('<p></p>\n', ''), false],
      [(doc: string) => doc.replace('<p></p>', '<table><tr><td><p></p></td></tr></table>'), false],
    ] as const) {
      const editor = mount(start);
      enter(editor, 1, 0);
      act(editor, 'remove-table');
      const theirs = change(editor.getDoc());
      editor.update(theirs);
      run(editor, 'undo');
      expect(editor.getDoc()).toBe(kept ? start.replace('Above.', 'Over it.') : theirs);
      if (!kept) continue;
      // made again, it goes whole; but not once another hand has been in it
      run(editor, 'redo');
      expect(editor.getDoc()).toBe(theirs);
      run(editor, 'undo');
      const more = editor.getDoc().replace('</table>', `${WED}</table>`);
      editor.update(more);
      run(editor, 'redo');
      expect(editor.getDoc()).toBe(more);
    }
  });

  it('holds the words typed in a row to that row, when it has been out and is back', () => {
    quiet();
    const editor = mount(NOTE);
    enter(editor, 2, 0);
    type(inCell(editor), 'x');
    const typed = editor.getDoc();
    act(editor, 'remove-row');
    run(editor, 'undo');
    expect(editor.getDoc()).toBe(typed);
    const swapped = typed.replace(MON, '').replace(WED, WED + MON);
    editor.update(swapped);
    run(editor, 'undo');
    expect(editor.getDoc()).toBe(swapped.replace('xTuesday', 'Tuesday').replace('Tuesdayx', 'Tuesday'));
    expect(editor.getDoc()).not.toBe(swapped);
  });

  it('works the same in HTML view', () => {
    quiet();
    const editor = mount(NOTE);
    enter(editor, 2, 0);
    act(editor, 'remove-row');
    editor.setMode('source');
    editor.run('undo');
    expect(editor.getDoc()).toBe(NOTE);
    editor.run('redo');
    const swapped = note(WED, HEAD, MON);
    editor.update(swapped);
    editor.run('undo');
    expect(editor.getDoc()).toBe(swapped);
  });
});

describe('an edit that says it adds or takes out a row and does not', () => {
  it('is refused whole', () => {
    const warned = quiet();
    const start = NOTE.indexOf(TUE);
    const line = NOTE.indexOf('<p>Above.');
    const wrong = [
      [start + 8, start + 8, 'x'], [start, start + TUE.length - 6, ''], [start + 8, start + 8, BLANK], [3, 3, BLANK],
      [NOTE.indexOf('<p>Below'), NOTE.indexOf('<p>Below'), BLANK],
      // a table for a line with words, and an empty line for one
      [line, line + '<p>Above.</p>'.length, `<table>${BLANK}</table>`], [line, line + '<p>Above.</p>'.length, '<p></p>'],
    ] as const;
    for (const [from, to, insert] of wrong) {
      const editor = mount(NOTE);
      editor.view.dispatch({ changes: { from, to, insert }, effects: reshape.of(''), annotations: trusted.of(true), userEvent: 'input.table' });
      expect([from, editor.getDoc(), undoDepth(editor.view.state)]).toEqual([from, NOTE, 0]);
      editor.view.dispatch({ changes: { from, to, insert }, effects: [reshape.of(''), throughCell.of(start + 8)], annotations: trusted.of(true), userEvent: 'input.table' });
      expect(editor.getDoc()).toBe(NOTE);
    }
    expect(warned.mock.callCount()).toBe(2 * wrong.length);
  });
});
