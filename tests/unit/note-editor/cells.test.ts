// Rule: the cell with the caret is typed into in place. What happens there changes that
// cell's words in the note and no other byte, the note's selection and history stay the only
// ones, and the cell on screen is never drawn again under the caret.

import { deleteCharBackward, deleteCharForward, deleteGroupBackward, deleteLineBoundaryBackward, deleteLineBoundaryForward, deleteToLineEnd, undoDepth } from '@codemirror/commands';
import { runScopeHandlers } from '@codemirror/view';
import { afterEach, describe, expect, it, mock } from './kit.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { readGrid } from '../../../src/note-editor/grid.ts';
import { cellWithCaret, inCell, mount, paste, press, pressOn, select, tableCell, type } from './mount.ts';

const TABLE = "<table>\n<thead>\n<tr><th>Day</th><th>High</th><th>Low</th></tr>\n</thead>\n<tbody>\n<tr><td>Monday</td><td>05:10</td><td>11:20</td></tr>\n<tr><td>Tuesday</td><td></td><td>12:08</td></tr>\n</tbody>\n</table>";
const NOTE = `<body>\n<p>Above.</p>\n${TABLE}\n<p>Below.</p>\n</body>\n`;

afterEach(() => { document.body.replaceChildren(); mock.restoreAll(); });

const enter = (editor: HtmlEditor, row: number, col: number, table = 0) => pressOn(tableCell(editor, row, col, table));

/** Where the caret is: the cell by row and column, or the words of the line. */
function where(editor: HtmlEditor): string {
  const cell = cellWithCaret(editor);
  const { view } = editor;
  if (!cell) return view.state.sliceDoc(...lineAt(editor));
  const focus = document.activeElement;
  if (!cell.contains(focus)) throw new Error(`the caret's cell has no focus, ${focus?.className} has`);
  return `${(cell.parentElement as HTMLTableRowElement).rowIndex},${cell.cellIndex}`;
}
function lineAt(editor: HtmlEditor): [number, number] {
  const { doc, selection } = editor.view.state;
  const line = doc.lineAt(selection.main.head);
  return [line.from, line.to];
}

const tablesIn = (source: string) => [...source.matchAll(/<table[\s\S]*?<\/table\s*>/gi)];

/** Every cell of every table on screen reads as the note's source has it. */
function agrees(editor: HtmlEditor): void {
  const sources = tablesIn(editor.getDoc()).map((m) => m[0]);
  const boxes = [...editor.view.dom.querySelectorAll('.hne-table table')];
  expect(boxes.length).toBe(sources.length);
  for (const [i, source] of sources.entries()) {
    const shown = [...boxes[i]!.querySelectorAll('td, th')].map((el) => (el.querySelector('.cm-content') ?? el).textContent!.replace(/\s+/g, ' ').trim());
    expect(shown).toEqual(readGrid(source)!.cells.map((c) => c.text));
  }
}

const SOURCES: [string, string][] = [
  ['a plain table', NOTE],
  ['odd spacing and capitals', '<body>\n<p>a</p>\n<TABLE class=x >\n  <tr ><TD  id="k" >one</TD >\n\t<td\n>two</td></tr>\n</TABLE  >\n</body>'],
  ['ends left out', '<body>\n<table><tr><td>one<td>two<tr><td>three<td>four</table>\n</body>'],
  ['joined cells', '<body>\n<table><tr><th colspan=2>wide</th><th>c</th></tr><tr><td rowspan="2">tall</td><td>b</td><td>c</td></tr><tr><td>d</td><td>e</td></tr></table>\n</body>'],
  ['cells laid out over lines', '<body>\n<table>\n<tr>\n<td>\n  one\n</td>\n<td>\n</td>\n</tr>\n</table>\n</body>'],
  ['formats, links and references', '<body>\n<table><tr><td><b>bell</b></td><td><a href="keeper.html">Keeper</a> &amp; co</td><td>a<br>b</td></tr></table>\n</body>'],
  ['a table in a list and one in a quote', '<body>\n<ul><li>x<table><tr><td>one</td></tr></table></li></ul>\n<blockquote><table><tr><td>two</td></tr></table></blockquote>\n</body>'],
];

describe('typing in a cell', () => {
  for (const [name, source] of SOURCES) {
    it(`changes that cell and no other byte: ${name}`, () => {
      let cells = 0;
      for (const [t, match] of tablesIn(source).entries()) {
        for (const cell of readGrid(match[0])!.cells) {
          const editor = mount(source);
          pressOn(editor.view.dom.querySelectorAll('.hne-table table')[t]!.querySelectorAll('td, th')[cell.index]!);
          const typed = inCell(editor);
          select(typed, typed.view.state.doc.length);
          type(typed, ' 6 & <i> ');
          const was = match[0].slice(cell.from, cell.to);
          const at = match.index + cell.from + (was.trim() ? was.trimEnd().length : was.length);
          expect([cell.index, editor.getDoc()]).toEqual([cell.index, `${source.slice(0, at)} 6 &amp; &lt;i> ${source.slice(at)}`]);
          agrees(editor);
          editor.destroy();
          cells++;
        }
      }
      expect(cells).toBeGreaterThan(0);
    });
  }

  it('keeps the cell and its editor as they are under the caret, whatever is typed', () => {
    const editor = mount(NOTE);
    enter(editor, 1, 1);
    const cell = tableCell(editor, 1, 1);
    const box = cell.querySelector('.cm-content')!;
    type(inCell(editor), 'abc ');
    press(inCell(editor), 'Backspace');
    press(inCell(editor), 'b', { ctrlKey: true });
    paste(inCell(editor), { text: 'one\ntwo' });
    expect(editor.getDoc()).not.toBe(NOTE);
    expect(tableCell(editor, 1, 1)).toBe(cell);
    expect(cell.querySelector('.cm-content')).toBe(box);
    expect(document.activeElement).toBe(box);
    agrees(editor);
  });

  it('is what the note takes: an edit that would add a cell is shown nowhere', () => {
    const editor = mount(NOTE);
    enter(editor, 1, 1);
    const typed = inCell(editor);
    for (const insert of ['</td><td>', '<table>', '<!--', '</tr>']) {
      typed.view.dispatch({ changes: { from: 0, insert }, filter: false });
      expect([insert, editor.getDoc(), typed.view.state.sliceDoc()]).toEqual([insert, NOTE, '05:10']);
    }
    typed.view.dispatch({ changes: { from: 0, insert: '<i>x</i>' }, filter: false });
    expect(editor.getDoc()).toBe(NOTE.replace('05:10', '<i>x</i>05:10'));
  });

  it('at its edges deletes nothing: Backspace at the start, Delete at the end', () => {
    for (const [row, col, words] of [[1, 1, '05:10'], [2, 1, ''], [0, 0, 'Day']] as const) {
      const editor = mount(NOTE);
      enter(editor, row, col);
      select(inCell(editor), 0);
      press(inCell(editor), 'Backspace');
      press(inCell(editor), 'Backspace', { ctrlKey: true });
      select(inCell(editor), words.length);
      press(inCell(editor), 'Delete');
      press(inCell(editor), 'Delete', { ctrlKey: true });
      expect(editor.getDoc()).toBe(NOTE);
      expect(where(editor)).toBe(`${row},${col}`);
      if (words) press(inCell(editor), 'Backspace');
      expect(editor.getDoc()).toBe(words ? NOTE.replace(words, words.slice(0, -1)) : NOTE);
      editor.destroy();
    }
  });
});

describe('formats in a cell', () => {
  const made = (act: (editor: HtmlEditor) => void, [row, col] = [1, 1] as [number, number]): string => {
    const editor = mount(NOTE);
    enter(editor, row, col);
    act(editor);
    agrees(editor);
    const doc = editor.getDoc();
    const [from, to] = [NOTE.indexOf('05:10'), NOTE.length - NOTE.indexOf('05:10') - 5];
    expect([doc.slice(0, from), doc.slice(doc.length - to)]).toEqual([NOTE.slice(0, from), NOTE.slice(-to)]);
    return doc.slice(from, doc.length - to);
  };
  const all = (editor: HtmlEditor) => select(inCell(editor), 0, inCell(editor).view.state.doc.length);

  it('are the note\'s own: by key, by the app\'s command and by typed marks', () => {
    expect(made((e) => { all(e); press(inCell(e), 'b', { ctrlKey: true }); })).toBe('<strong>05:10</strong>');
    expect(made((e) => { all(e); e.run('italic'); })).toBe('<em>05:10</em>');
    expect(made((e) => { all(e); runScopeHandlers(e.view, new KeyboardEvent('keydown', { key: 'i', ctrlKey: true }), 'editor'); })).toBe('<em>05:10</em>');
    expect(made((e) => { select(inCell(e), 5); type(inCell(e), ' **bell**'); })).toBe('05:10 <strong>bell</strong>');
    expect(made((e) => { all(e); paste(inCell(e), { text: 'https://tide.example/' }); })).toBe('<a href="https://tide.example/">05:10</a>');
  });

  it('are undone apart from the letters typed just after them', () => {
    const editor = mount(NOTE);
    enter(editor, 1, 1);
    select(inCell(editor), 0, 5);
    const seen = [];
    // nothing but edits, because a caret moved between two would part them too
    for (const act of [() => editor.run('bold'), () => type(inCell(editor), 'cd')]) {
      act();
      seen.unshift(editor.getDoc());
    }
    expect(seen).toEqual(['<strong>cd</strong>', '<strong>05:10</strong>'].map((words) => NOTE.replace('05:10', words)));
    const undone = seen.map((doc) => { expect(editor.getDoc()).toBe(doc); return editor.run('undo'); });
    expect([undone, editor.getDoc()]).toEqual([[true, true], NOTE]);
  });

  it('make no blocks: commands refuse, and pasted blocks come in as lines', () => {
    for (const command of ['heading1', 'bulletList', 'taskList', 'quote', 'rule', 'paragraph'] as const) {
      expect([command, made((e) => expect(e.run(command)).toBe(false))]).toEqual([command, '05:10']);
    }
    const warned = mock.method(console, 'warn');
    for (const typed of ['- ', '# ', '> ', '1. ', '[] ', '---']) {
      expect(made((e) => { select(inCell(e), 0); type(inCell(e), typed); })).toBe(`${typed}05:10`);
    }
    // not tried and turned down: never tried
    expect(warned.mock.callCount()).toBe(0);
    warned.mock.restore();
    expect(made((e) => { all(e); paste(inCell(e), { html: '<h1>a</h1><ul><li>b</li><li><b>c</b></li></ul>' }); })).toBe('a<br>b<br><strong>c</strong>');
    expect(made((e) => { select(inCell(e), 2); press(inCell(e), 'Enter', { shiftKey: true }); })).toBe('05<br>:10');
  });
});

const key = (name: string): [string, KeyboardEventInit] => [name.replace(/^(?:Shift|Ctrl)-/, ''), { shiftKey: name.startsWith('Shift-'), ctrlKey: name.startsWith('Ctrl-') }];

describe('moving between cells', () => {
  // from a cell, with the caret at its start or end, to a cell or a line of text
  const MOVES: [string, 'start' | 'end', string, string][] = [
    ['1,1', 'end', 'Tab', '1,2'], ['1,2', 'end', 'Tab', '2,0'], ['0,2', 'start', 'Tab', '1,0'], ['2,2', 'end', 'Tab', '<p>Below.</p>'],
    ['1,1', 'end', 'Shift-Tab', '1,0'], ['2,0', 'end', 'Shift-Tab', '1,2'], ['0,0', 'end', 'Shift-Tab', '<p>Above.</p>'],
    ['0,1', 'end', 'Enter', '1,1'], ['1,1', 'start', 'Enter', '2,1'], ['2,1', 'end', 'Enter', '2,1'],
    ['1,1', 'end', 'ArrowDown', '2,1'], ['2,1', 'end', 'ArrowDown', '<p>Below.</p>'], ['1,1', 'start', 'ArrowUp', '0,1'], ['0,1', 'end', 'ArrowUp', '<p>Above.</p>'],
    ['1,1', 'end', 'ArrowRight', '1,2'], ['1,1', 'start', 'ArrowRight', '1,1'], ['1,2', 'end', 'ArrowRight', '2,0'], ['2,2', 'end', 'ArrowRight', '<p>Below.</p>'],
    ['1,1', 'start', 'ArrowLeft', '1,0'], ['1,1', 'end', 'ArrowLeft', '1,1'], ['2,0', 'start', 'ArrowLeft', '1,2'], ['0,0', 'start', 'ArrowLeft', '<p>Above.</p>'],
    ['1,1', 'end', 'Escape', '<p>Below.</p>'], ['0,0', 'end', 'Shift-ArrowLeft', '0,0'], ['1,1', 'end', 'Shift-ArrowRight', '1,1'],
  ];
  for (const [from, end, name, to] of MOVES) {
    it(`${name} from the ${end} of ${from} goes to ${to}`, () => {
      const editor = mount(NOTE);
      const [row, col] = from.split(',').map(Number) as [number, number];
      enter(editor, row, col);
      const typed = inCell(editor);
      select(typed, end === 'end' ? typed.view.state.doc.length : 0);
      expect(where(editor)).toBe(from);
      press(typed, ...key(name));
      expect(where(editor)).toBe(to);
      expect(editor.getDoc()).toBe(NOTE);
      expect(editor.view.dom.querySelectorAll('.hne-table .cm-editor').length).toBe(to.startsWith('<') ? 0 : 1);
      if (to.startsWith('<')) expect(document.activeElement).toBe(editor.view.contentDOM);
      agrees(editor);
    });
  }

  it('goes in from the text above and below, and only from the edge that touches the table', () => {
    const above = NOTE.indexOf('Above.');
    const below = NOTE.indexOf('Below.');
    for (const [at, name, to] of [
      [above + 6, 'ArrowRight', '0,0'], [above + 6, 'ArrowDown', '0,0'], [below, 'ArrowLeft', '2,2'], [below, 'ArrowUp', '2,0'],
      [above + 3, 'ArrowRight', '<p>Above.</p>'], [below + 2, 'ArrowLeft', '<p>Below.</p>'], [above + 6, 'ArrowLeft', '<p>Above.</p>'], [above + 6, 'Shift-ArrowRight', '<p>Below.</p>'],
    ] as const) {
      const editor = mount(NOTE);
      editor.focus();
      select(editor, at);
      press(editor, ...key(name));
      expect([at, name, where(editor)]).toEqual([at, name, to]);
      editor.destroy();
    }
  });

  it('goes by what stands above and below in a table with joined cells, and on through every cell with Tab', () => {
    const editor = mount('<body>\n<table><tr><th colspan="2">wide</th><th>c</th></tr><tr><td rowspan="2">tall</td><td>b</td><td>c</td></tr><tr><td>d</td><td>e</td></tr></table>\n<p>Below.</p>\n</body>');
    const words = () => cellWithCaret(editor)?.textContent ?? 'out';
    const walk = (...names: string[]) => names.map((name) => { press(inCell(editor), ...key(name)); return words(); });
    enter(editor, 0, 0);
    expect(walk('Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab')).toEqual(['c', 'tall', 'b', 'c', 'd', 'e']);
    expect(walk('Enter')).toEqual(['e']);
    enter(editor, 0, 0);
    expect(walk('ArrowDown', 'ArrowUp', 'Tab', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'Shift-Tab', 'ArrowDown', 'ArrowUp', 'ArrowUp')).toEqual(['tall', 'wide', 'c', 'c', 'e', 'c', 'b', 'd', 'b', 'wide']);
    expect(walk('ArrowDown', 'ArrowDown')).toEqual(['tall', 'out']);
  });

  it('with nothing under the table goes beside it, where typing starts a paragraph', () => {
    const editor = mount(`<body>\n${TABLE}\n</body>`);
    enter(editor, 2, 2);
    press(inCell(editor), 'Tab');
    expect(document.activeElement).toBe(editor.view.contentDOM);
    type(editor, 'x');
    expect(editor.getDoc()).toBe(`<body>\n${TABLE}<p>x</p>\n</body>`);
  });
});

// Rule: a table goes only with a selection over it. A key that deletes, pressed beside one, moves
// the caret as the arrow does there, and takes with it no more than the empty paragraph it was in.
describe('deleting beside a table', () => {
  const [ONE, TWO] = ['<table><tr><td>one</td><td>two</td></tr></table>', '<table><tr><td>three</td><td>four</td></tr></table>'];
  // no cell to put a caret in
  const SHUT = '<table><caption>Shut</caption></table>';
  // the note, a | where the caret is, the keys, what is left (nothing given: all of it) and where the caret goes
  const CASES: [name: string, note: string, side: 'after' | 'before', to: string, left?: string][] = [
    ['the text after it', `<p>a</p>\n${ONE}\n<p>|b</p>`, 'after', '0,1'],
    ['the text before it', `<p>a|</p>\n${ONE}\n<p>b</p>`, 'before', '0,0'],
    ['text in a format', `${ONE}\n<p><b>|b</b></p>`, 'after', '0,1'],
    ['a heading after it', `${ONE}\n<h2>|b</h2>`, 'after', '0,1'],
    ['a list after it', `${ONE}\n<ul><li>|b</li></ul>`, 'after', '0,1'],
    ['the text after a table that is first', `${ONE}\n<p>|b</p>`, 'after', '0,1'],
    ['the text before a table that is last', `<p>a|</p>\n${ONE}`, 'before', '0,0'],
    ['the empty paragraph after it, with more text below', `${ONE}\n<p>|</p>\n<p>b</p>`, 'after', '0,1', `${ONE}\n<p>b</p>`],
    ['the empty paragraph before it, with more text above', `<p>a</p>\n<p>|</p>\n${ONE}`, 'before', '0,0', `<p>a</p>\n${ONE}`],
    ['the one empty paragraph after it', `<p>a</p>\n${ONE}\n<p>|</p>`, 'after', '0,1'],
    ['the one empty paragraph before it', `<p>|</p>\n${ONE}\n<p>b</p>`, 'before', '0,0'],
    ['its own end, with nothing below', `${ONE}|`, 'after', '0,1'],
    ['its own start, with nothing above', `|${ONE}`, 'before', '0,0'],
    ['the text after two in a row', `${ONE}\n${TWO}\n<p>|b</p>`, 'after', '1:0,1'],
    ['the text before two in a row', `<p>a|</p>\n${ONE}\n${TWO}`, 'before', '0,0'],
    ['the empty paragraph between two, for the first', `<p>a</p>\n${ONE}\n<p>|</p>\n${TWO}\n<p>b</p>`, 'after', '0,1', `<p>a</p>\n${ONE}\n${TWO}\n<p>b</p>`],
    ['the empty paragraph between two, for the second', `<p>a</p>\n${ONE}\n<p>|</p>\n${TWO}\n<p>b</p>`, 'before', '1:0,0', `<p>a</p>\n${ONE}\n${TWO}\n<p>b</p>`],
    ['the text after one that is not typed into', `<p>a</p>\n${SHUT}\n<p>|b</p>`, 'after', '<p>a</p>'],
    ['the text before one that is not typed into', `<p>a|</p>\n${SHUT}\n<p>b</p>`, 'before', '<p>b</p>'],
    ['the text after one that is not typed into and is first', `${SHUT}\n<p>|b</p>`, 'after', '<p>b</p>'],
    ['the empty paragraph after one that is not typed into', `<p>a</p>\n${SHUT}\n<p>|</p>\n<p>b</p>`, 'after', '<p>a</p>', `<p>a</p>\n${SHUT}\n<p>b</p>`],
  ];
  /** What a Mac's own keys do: Cmd and Backspace or Delete, and Ctrl with H, D and K, among others. */
  const COMMANDS = { after: { deleteLineBoundaryBackward, deleteCharBackward, deleteGroupBackward }, before: { deleteLineBoundaryForward, deleteCharForward, deleteToLineEnd } };
  const place = (editor: HtmlEditor): string => {
    const cell = cellWithCaret(editor);
    const table = cell && [...editor.view.dom.querySelectorAll('.hne-table table')].indexOf(cell.closest('table')!);
    return `${table ? `${table}:` : ''}${where(editor)}`;
  };
  for (const [name, marked, side, to, left] of CASES) {
    it(`keeps the table, from ${name}`, () => {
      mock.method(console, 'warn', () => {});
      const note = `<body>\n${marked}\n</body>\n`;
      const [at, start] = [note.indexOf('|'), note.replace('|', '')];
      const after = left === undefined ? start : `<body>\n${left}\n</body>\n`;
      for (const [key, inputType] of side === 'after' ? [['Backspace', 'deleteContentBackward'], ['Backspace', 'deleteWordBackward']] : [['Delete', 'deleteContentForward'], ['Delete', 'deleteWordForward']]) {
        const ctrlKey = inputType!.includes('Word');
        const ways: [string, (editor: HtmlEditor) => void][] = [
          [`${key}, Ctrl ${ctrlKey}`, (e) => press(e, key!, { ctrlKey })],
          // a phone's keyboard, or a key the browser knows and the editor does not
          ...Object.entries(COMMANDS[side]).map(([command, run]): [string, (editor: HtmlEditor) => void] => [command, (e) => { run(e.view); }]),
          [inputType!, (e) => { e.view.contentDOM.dispatchEvent(new InputEvent('beforeinput', { inputType: inputType!, bubbles: true, cancelable: true })); }],
        ];
        for (const [way, act] of ways) {
          const editor = mount(start);
          editor.focus();
          select(editor, at);
          expect(editor.view.state.selection.main.head).toBe(at);
          act(editor);
          expect([way, editor.getDoc(), place(editor)]).toEqual([way, after, to]);
          editor.run('undo');
          expect([way, editor.getDoc()]).toEqual([way, start]);
          if (left !== undefined) expect(editor.view.state.selection.main.head).toBe(at);
          editor.destroy();
        }
      }
    });
  }

  it('still deletes what stands nearer, and what else there is to delete', () => {
    for (const [marked, key, left] of [
      [`${ONE}\n<hr>\n<p>|b</p>`, 'Backspace', `${ONE}\n<p>b</p>`],
      [`<p>a|</p>\n<hr>\n${ONE}`, 'Delete', `<p>a</p>\n${ONE}`],
      [`${ONE}\n<p>b|</p>`, 'Backspace', `${ONE}\n<p></p>`],
      [`${ONE}\n<p>|b</p>`, 'Delete', `${ONE}\n<p></p>`],
      [`<p>a</p>\n<p>|b</p>\n${ONE}`, 'Backspace', `<p>ab</p>\n${ONE}`],
      [`${ONE}\n<p>a</p>\n<p>|b</p>`, 'Backspace', `${ONE}\n<p>ab</p>`],
      [`<p>a|</p>\n<p>b</p>\n${ONE}`, 'Delete', `<p>ab</p>\n${ONE}`],
    ] as const) {
      const editor = mount(`<body>\n${marked.replace('|', '')}\n</body>`);
      select(editor, marked.indexOf('|') + 7);
      press(editor, key);
      expect(editor.getDoc()).toBe(`<body>\n${left}\n</body>`);
    }
  });

  it('is not taken by a key that deletes to the end of the line from the middle of the text before it', () => {
    const start = `<body>\n<p>abc</p>\n${ONE}\n<p>z</p>\n</body>`;
    const editor = mount(start);
    select(editor, start.indexOf('bc'));
    deleteToLineEnd(editor.view);
    expect(tablesIn(editor.getDoc()).map((m) => m[0])).toEqual([ONE]);
    expect(editor.getDoc()).toContain('<p>z</p>');
  });

  it('takes no words from a cell the caret came into while the key was held, until it is pressed again', () => {
    for (const [line, key, at] of [['<p>b</p>', 'Backspace', 4], ['<p>a</p>', 'Delete', 3]] as const) {
      const start = `<body>\n<p>a</p>\n${ONE}\n<p>b</p>\n</body>`;
      const editor = mount(start);
      editor.focus();
      select(editor, start.indexOf(line) + at);
      const held = () => (cellWithCaret(editor) ? inCell(editor) : editor);
      press(editor, key);
      for (let i = 0; i < 5; i++) press(held(), key, { repeat: true });
      expect([key, !!cellWithCaret(editor), tablesIn(editor.getDoc())[0]![0]]).toEqual([key, true, ONE]);
      press(held(), key);
      expect(tablesIn(editor.getDoc())[0]![0]).not.toBe(ONE);
      editor.run('undo');
      expect(tablesIn(editor.getDoc())[0]![0]).toBe(ONE);
    }
  });

  it('removes a selected table with either key, and one undo brings it back', () => {
    const start = `<body>\n<p>a</p>\n${ONE}\n<p>b</p>\n</body>`;
    const [from, to] = [start.indexOf('<table'), start.indexOf('\n<p>b')];
    for (const key of ['Backspace', 'Delete']) {
      for (const [anchor, head, left] of [[from, to, '<p>a</p>\n\n<p>b</p>'], [to, from, '<p>a</p>\n\n<p>b</p>'], [to + 4, from - 5, '<p>ab</p>']] as const) {
        const editor = mount(start);
        select(editor, anchor, head);
        press(editor, key);
        expect([key, anchor, editor.getDoc()]).toEqual([key, anchor, `<body>\n${left}\n</body>`]);
        editor.run('undo');
        expect(editor.getDoc()).toBe(start);
        expect(undoDepth(editor.view.state)).toBe(0);
      }
    }
  });

  it('does nothing in a cell that is only read, with a table on either side', () => {
    const start = `<body>\n${ONE}\n<table><tr><td><ul><li>x</li></ul></td></tr></table>\n${TWO}\n</body>`;
    for (const key of ['Backspace', 'Delete']) {
      const editor = mount(start);
      enter(editor, 0, 0, 1);
      cellWithCaret(editor)!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      expect([key, place(editor), editor.getDoc()]).toEqual([key, '1:0,0', start]);
    }
  });

  it('goes into the table by an arrow from an empty paragraph too', () => {
    const start = `<body>\n<p>a</p>\n${ONE}\n<p></p>\n${TWO}\n<p>b</p>\n</body>`;
    for (const [name, to] of [['ArrowLeft', '0,1'], ['ArrowUp', '0,0'], ['ArrowRight', '1:0,0'], ['ArrowDown', '1:0,0']]) {
      const editor = mount(start);
      editor.focus();
      select(editor, start.indexOf('<p></p>') + 3);
      press(editor, name!);
      expect([name, place(editor), editor.getDoc()]).toEqual([name, to, start]);
    }
  });
});

describe('the caret, the note and its history', () => {
  it('undo and redo are one history, and go to the cell or line each change was made in', async () => {
    const editor = mount(NOTE);
    select(editor, NOTE.indexOf('Above.') + 6);
    type(editor, 'A');
    enter(editor, 1, 1);
    select(inCell(editor), 5);
    // letters typed in one go are one step
    type(inCell(editor), 'BB');
    press(inCell(editor), 'Tab');
    type(inCell(editor), 'C');
    // Esc right after a letter closes the list of notes that letter might have opened
    await new Promise((resolve) => { setTimeout(resolve, 150); });
    press(inCell(editor), 'Escape');
    type(editor, 'D');
    const full = editor.getDoc();
    expect(full).toBe(NOTE.replace('Above.', 'Above.A').replace('05:10', '05:10BB').replace('11:20', '11:20C').replace('Below.', 'DBelow.'));
    const target = () => (cellWithCaret(editor) ? inCell(editor) : editor);
    const states: string[] = [];
    for (let i = 0; i < 4; i++) {
      press(target(), 'z', { ctrlKey: true });
      agrees(editor);
      states.push(where(editor));
    }
    expect(states).toEqual(['<p>Below.</p>', '1,2', '1,1', '<p>Above.</p>']);
    expect(editor.getDoc()).toBe(NOTE);
    states.length = 0;
    for (let i = 0; i < 4; i++) {
      if (i % 2) editor.run('redo');
      else press(target(), 'y', { ctrlKey: true });
      agrees(editor);
      states.push(where(editor));
    }
    expect(states).toEqual(['<p>Above.A</p>', '1,1', '1,2', '<p>DBelow.</p>']);
    expect(editor.getDoc()).toBe(full);
  });

  it('gives back words selected from their end, still selected, and types over them', () => {
    const editor = mount(NOTE);
    enter(editor, 1, 0);
    const { length } = inCell(editor).view.state.doc;
    select(inCell(editor), length, 0);
    type(inCell(editor), 'tide');
    select(inCell(editor), 1, 3);
    editor.run('undo');
    expect(editor.getDoc()).toBe(NOTE);
    type(inCell(editor), 'x');
    expect(editor.getDoc()).toBe(NOTE.replace('Monday', 'x'));
  });

  it('undoes a paste apart from the letters typed before it', () => {
    const editor = mount(NOTE);
    enter(editor, 1, 1);
    select(inCell(editor), 5);
    type(inCell(editor), 'BB');
    paste(inCell(editor), { text: 'P' });
    expect(editor.getDoc()).toBe(NOTE.replace('05:10', '05:10BBP'));
    editor.run('undo');
    expect(editor.getDoc()).toBe(NOTE.replace('05:10', '05:10BB'));
    editor.run('undo');
    expect(editor.getDoc()).toBe(NOTE);
  });

  it('keeps a space typed at the end of words the file lays out over lines, and the lines too', () => {
    const source = '<body>\n<table>\n<tr>\n<td>one</td>\n<td>\n  two\n</td>\n</tr>\n</table>\n</body>';
    const editor = mount(source);
    enter(editor, 0, 1);
    select(inCell(editor), 3);
    for (const [i, letter] of [' ', 'b', ' ', 'c'].entries()) {
      type(inCell(editor), letter);
      if (i === 2) editor.update(editor.getDoc().replace('one', 'won'));
      expect(inCell(editor).view.state.sliceDoc()).toBe('two b c'.slice(0, 4 + i));
    }
    expect(editor.getDoc()).toBe(source.replace('one', 'won').replace('two', 'two b c'));
    // an undo from the other cell brings the same words, without the lines round them
    enter(editor, 0, 0);
    editor.run('undo');
    expect([where(editor), inCell(editor).view.state.sliceDoc()]).toEqual(['0,1', 'two']);
  });

  it('answers a phone keyboard that asks for undo with no key', () => {
    const editor = mount(NOTE);
    enter(editor, 1, 1);
    type(inCell(editor), 'B');
    const ask = (inputType: string) => inCell(editor).view.contentDOM.dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }));
    expect(ask('historyUndo')).toBe(false);
    expect(editor.getDoc()).toBe(NOTE);
    ask('historyRedo');
    expect(editor.getDoc()).not.toBe(NOTE);
    expect(where(editor)).toBe('1,1');
  });

  it('brings the cell the caret goes to into view, by keys or an undo, and leaves the table alone while typing', () => {
    const editor = mount(NOTE);
    enter(editor, 1, 1);
    const brought: string[] = [];
    mock.method(Element.prototype, 'scrollIntoView', function (this: HTMLTableCellElement) { brought.push(this.textContent!); });
    const { view } = inCell(editor);
    view.dispatch({ changes: { from: 0, insert: 'B' }, userEvent: 'input.type', scrollIntoView: true });
    expect(editor.getDoc()).toBe(NOTE.replace('05:10', 'B05:10'));
    expect(brought).toEqual([]);
    press(inCell(editor), 'Tab');
    expect(brought).toEqual(['11:20']);
    editor.run('undo');
    expect(brought).toEqual(['11:20', '05:10']);
  });

  it('gives a cell the focus only when the note had it', () => {
    const editor = mount(NOTE);
    const other = document.body.appendChild(document.createElement('input'));
    other.focus();
    select(editor, NOTE.indexOf('05:10'));
    expect(cellWithCaret(editor)).toBe(tableCell(editor, 1, 1));
    editor.update(NOTE.replace('Below.', 'Under.'));
    expect(document.activeElement).toBe(other);
    editor.focus();
    expect(where(editor)).toBe('1,1');
  });

  it('is let go when the note turns read-only or shows as HTML, and taken up again after', () => {
    const editor = mount(NOTE);
    enter(editor, 1, 1);
    type(inCell(editor), 'x');
    editor.setReadOnly(true);
    expect(cellWithCaret(editor)).toBe(null);
    agrees(editor);
    pressOn(tableCell(editor, 1, 2));
    expect(cellWithCaret(editor)).toBe(null);
    editor.setReadOnly(false);
    expect(where(editor)).toBe('1,1');
    editor.setMode('source');
    expect(editor.view.dom.querySelector('.hne-table')).toBe(null);
    expect(document.activeElement).toBe(editor.view.contentDOM);
    press(editor, 'z', { ctrlKey: true });
    expect(editor.getDoc()).toBe(NOTE);
    editor.setMode('live');
    expect(where(editor)).toBe('1,1');
  });
});

// Rule: after a word was cut short, a key goes nowhere only within a second of the one before it and
// while it can be of that word, or end or mend it. No blur leaves the keyboard on the page body.
describe('a word cut short', () => {
  /** The time, which stands still but for what a test adds. */
  let clock = 0;
  const later = (ms: number): void => { clock += ms; };

  /** A note whose cell went while a word was composed in it. */
  function cut(): HtmlEditor {
    mock.method(performance, 'now', () => clock);
    const editor = mount(NOTE);
    enter(editor, 1, 1);
    inCell(editor).view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    type(inCell(editor), 'a');
    const theirs = editor.getDoc().replace('Monday', 'Moonday').replace('Above.', 'Over it.');
    expect(theirs).not.toBe(editor.getDoc());
    editor.update(theirs);
    expect([cellWithCaret(editor), document.activeElement]).toEqual([null, editor.view.dom]);
    return editor;
  }
  /** Presses a key where the focus is, and says whether the browser may still do something with it. */
  const strike = (key: string, init: KeyboardEventInit = {}): boolean =>
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  const WORD = [['d'], ['\u00ea'], ['7'], ['Dead'], ['Process'], ['Unidentified', { isComposing: true }]] as const;

  for (const [key, init] of WORD) {
    it(`takes in ${key} up to a second after the key before, and gives it to the note after that, timer or not`, () => {
      const editor = cut();
      const doc = editor.getDoc();
      for (const ms of [900, 900, 900]) {
        later(ms);
        expect([ms, strike(key, init), document.activeElement === editor.view.dom]).toEqual([ms, false, true]);
      }
      later(1000);
      expect([strike(key, init), document.activeElement === editor.view.contentDOM]).toEqual([true, true]);
      expect(editor.getDoc()).toBe(doc);
    });
  }

  it('ends at a key that mends or ends it, which does nothing in the note however long it is held', () => {
    for (const [key, init] of [['Backspace'], ['Delete'], ['Enter'], [' '], ['.'], ['Backspace', { ctrlKey: true }]] as const) {
      const editor = cut();
      const doc = editor.getDoc();
      expect([key, strike(key, init), document.activeElement === editor.view.contentDOM]).toEqual([key, false, true]);
      expect([key, strike(key, { ...init, repeat: true }), editor.getDoc()]).toEqual([key, false, doc]);
      // the next press is one like any other
      const at = editor.view.state.selection.main.head;
      select(editor, at + 1);
      strike('Backspace');
      expect([key, editor.getDoc()]).toEqual([key, doc.slice(0, at) + doc.slice(at + 1)]);
      editor.destroy();
    }
  });

  it('has the keyboard go back to the note when the focus is taken off, and lets it go where the writer takes it', async () => {
    const tick = () => new Promise((resolve) => { setTimeout(resolve, 5); });
    const editor = cut();
    editor.view.dom.blur();
    await tick();
    expect(document.activeElement).toBe(editor.view.contentDOM);
    const other = document.body.appendChild(document.createElement('input'));
    cut();
    other.focus();
    await tick();
    expect(document.activeElement).toBe(other);
    // the window goes to the back: the focus stays in the page, and the box still answers
    const third = cut();
    third.view.dom.dispatchEvent(new FocusEvent('blur'));
    expect([strike('d'), document.activeElement === third.view.dom]).toEqual([false, true]);
  });
});
