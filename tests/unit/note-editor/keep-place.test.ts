// Rule: when the note is changed from outside, the caret stays in its cell only where that is
// certain: its row is the one row in the note with its words, before and after, or no more
// than one cell's words changed. Then it is at the same place in its words, and the cell on
// screen is not drawn again under it. Otherwise it leaves the table, and so do the keys.

import { afterEach, describe, expect, it } from './kit.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { cellWithCaret, inCell, mount, press, pressOn, select, tableCell, type } from './mount.ts';

afterEach(() => { document.body.replaceChildren(); });

const row = (...cells: string[]) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
const table = (head: string[], ...rows: string[][]) => `<table>\n<thead>\n<tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>\n</thead>\n<tbody>\n${rows.map((r) => row(...r)).join('\n')}\n</tbody>\n</table>`;
const note = (body: string, above = 'Above.', below = 'Below.') => `<body>\n<p>${above}</p>\n${body}\n<p>${below}</p>\n</body>\n`;

const HEAD = ['Day', 'High', 'Low'];
const MON = ['Monday', '05:10', '11:20'];
const WED = ['Wednesday', '06:47', '12:58'];
/** Tuesday, with the caret in its last cell. */
const TUE = ['Tuesday', '', '12|:08'];

const wide = ([a, b, c]: string[], added: string) => [a!, added, b!, c!];

// what the file holds after the change, with a | where the caret should then be
const CHANGES: [string, string][] = [
  ['a row added above', note(table(HEAD, MON, ['Moonday', '1', '2'], TUE, WED))],
  ['a row added below', note(table(HEAD, MON, TUE, ['Moonday', '1', '2'], WED))],
  ['the row above taken out', note(table(HEAD, TUE, WED))],
  ['the row below taken out', note(table(HEAD, MON, TUE))],
  ['every other row changed', note(table(HEAD, ['Monday', '05:12', '11:22'], TUE, ['Wednesday', '', '']))],
  ['another cell of its row changed', note(table(HEAD, MON, ['Tuesday', '05:58', '12|:08'], WED))],
  ['the name of its row changed', note(table(HEAD, MON, ['Tues', '', '12|:08'], WED))],
  ['the name of its row and another cell of it changed', note(table(HEAD, MON, ['Tues', '05:58', '12:08'], WED), 'Above.', '|Below.')],
  ['its own words changed and a row put in', note(table(HEAD, MON, ['Moonday', '1', '2'], ['Tuesday', '', '12:09'], WED), 'Above.', '|Below.')],
  ['two columns swapped', note(table(['Day', 'Low', 'High'], ['Monday', '11:20', '05:10'], ['Tuesday', '12|:08', ''], ['Wednesday', '12:58', '06:47']))],
  ['the text on both sides changed', note(table(HEAD, MON, TUE, WED), 'Over it.', 'Under it.')],
  ['words added behind the caret in its cell', note(table(HEAD, MON, ['Tuesday', '', '12|:08 or so'], WED))],
  ['words added before the caret in its cell', note(table(HEAD, MON, ['Tuesday', '', 'at 12|:08'], WED))],
  ['rows put in another order', note(table(HEAD, WED, TUE, MON))],
  ['a row gone above and one come below', note(table(HEAD, TUE, WED, ['Thursday', '07:38', '13:49']))],
  ['a column added before its own', note(table(wide(HEAD, 'Wind'), wide(MON, 'west'), wide(TUE, ''), wide(WED, 'east')))],
  ['the column before its own taken out', note(table(['Day', 'Low'], ['Monday', '11:20'], ['Tuesday', '12|:08'], ['Wednesday', '12:58']))],
  ['its heading changed', note(table(['Day', 'High', 'Lowest'], MON, TUE, WED))],
  ['another table put above it', note(`${table(['Boat'], ['Gull'])}\n${table(HEAD, MON, TUE, WED)}`)],
  ['the table written afresh with other layout', note(table(HEAD, MON, TUE, WED).replace('<table>', '<table class="tide">').replaceAll('<tr>', '  <tr id="r">').replace('<td>12|', '<td title="low">12|'))],
  ['its own row taken out', note(table(HEAD, MON, WED), 'Above.', '|Below.')],
  ['its own column taken out', note(table(['Day', 'High'], ['Monday', '05:10'], ['Tuesday', ''], ['Wednesday', '06:47']), 'Above.', '|Below.')],
  ['its row swapped for another', note(table(HEAD, MON, ['Thursday', '07:38', '13:49'], WED), 'Above.', '|Below.')],
  ['its row swapped for another with nothing in its cell', note(table(HEAD, MON, ['Thursday', '07:38', ''], WED), 'Above.', '|Below.')],
  ['the table taken out', note('<p>Gone.</p>', 'Above.', '|Below.')],
  ['the table and all under it taken out', '<body>\n<p>Above.|</p>\n</body>\n'],
];

describe('a change from outside, with the caret in a cell', () => {
  const start = note(table(HEAD, MON, TUE, WED)).replace('|', '');
  for (const [name, marked] of CHANGES) {
    it(`${name}: the caret is where it should be`, () => {
      const editor = mount(start);
      pressOn(tableCell(editor, 2, 2));
      select(inCell(editor), 2);
      expect(cellWithCaret(editor)!.textContent).toBe('12:08');
      const [cell, box] = [cellWithCaret(editor), document.activeElement];
      const now = marked.replace('|', '');
      editor.update(now);
      expect(editor.getDoc()).toBe(now);
      expect(editor.view.state.selection.main.head).toBe(marked.indexOf('|'));
      const stays = /<td[^>]*>[^<]*\|/.test(marked);
      if (stays) {
        expect(cellWithCaret(editor)).toBe(cell);
        expect(document.activeElement).toBe(box);
        type(inCell(editor), 'X');
      } else {
        expect(cellWithCaret(editor)).toBe(null);
        expect(document.activeElement).toBe(editor.view.contentDOM);
        type(editor, 'X');
      }
      expect(editor.getDoc()).toBe(marked.replace('|', 'X'));
      const shown = [...editor.view.dom.querySelectorAll('.hne-table table')].map((t) => [...t.querySelectorAll('td, th')].map((el) => (el.querySelector('.cm-content') ?? el).textContent));
      const wanted = [...new DOMParser().parseFromString(editor.getDoc(), 'text/html').querySelectorAll('table')].map((t) => [...t.querySelectorAll('td, th')].map((el) => el.textContent));
      expect(shown).toEqual(wanted);
      editor.run('undo');
      expect(editor.getDoc()).toBe(now);
    });
  }

  const plain = (...rows: string[][]) => `<table>\n${rows.map((r) => row(...r)).join('\n')}\n</table>`;
  const list = (...rows: string[]) => plain(...rows.map((r) => [r]));
  const TWO = ['Day', 'High'];
  const [W, W2] = [table(TWO, ['Monday', '1|'], ['Tuesday', '2']), table(TWO, ['Monday', '8'], ['Tuesday', '9'])];
  const bare = (text: string) => text.replace('|', '');
  const link = (page: string) => `<a href="${page}.html">Keeper</a>`;

  // each note as it was, with the caret's cell and place marked, and as the other hand leaves it
  const ALIKE: [string, string, string][] = [
    ['a table with the same headings put above', W, `${W2}\n<p>x</p>\n${W}`],
    ['the same table put above', W, `${bare(W)}\n<p>x</p>\n${bare(W)}`],
    ['the first of two tables with the same headings taken out', `${W}\n<p>x</p>\n${W2}`, W2],
    ['the second of two tables with the same headings taken out', `${W}\n<p>x</p>\n${W2}`, W],
    ['the first of two tables alike taken out', `${W}\n<p>x</p>\n${bare(W)}`, bare(W)],
    ['two tables with the same headings swapped', `${W}\n<p>x</p>\n${W2}`, `${W2}\n<p>x</p>\n${W}`],
    ['a list with a row put in above and one taken out below', list('buy rope|', 'oil bell', 'ring tide', 'sweep'), list('wake keeper', 'buy rope|', 'oil bell', 'ring tide')],
    ['two rows of a list swapped', list('buy rope|', 'oil bell', 'ring tide'), list('oil bell', 'buy rope|', 'ring tide')],
    ['a list\'s own row written over', list('buy rope|', 'oil bell'), list('wake keeper', 'oil bell')],
    ['two rows with one name swapped', table(TWO, ['Monday', '1|'], ['Monday', '2'], ['Tuesday', '3']), table(TWO, ['Monday', '2'], ['Monday', '1|'], ['Tuesday', '3'])],
    ['with no headings, the first two rows swapped', plain(['yes', 'no'], ['no|', 'yes'], ['gull', 'tern']), plain(['no|', 'yes'], ['yes', 'no'], ['gull', 'tern'])],
    ['with no headings, a row put in above', plain(['yes', 'no'], ['gull|', 'tern']), plain(['no', 'yes'], ['yes', 'no'], ['gull|', 'tern'])],
    ['its row put in a second time', plain(['yes', 'no'], ['gull|', 'tern']), plain(['yes', 'no'], ['gull', 'tern'], ['gull', 'tern'])],
    ['the first of two rows alike taken out', plain(['gull|', 'tern'], ['gull', 'tern'], ['yes', 'no']), plain(['gull', 'tern'], ['yes', 'no'])],
    ['of rows alike, words changed in another', plain(['gull', 'tern'], ['gull|', 'tern'], ['yes', 'no']), plain(['gull', 'skua'], ['gull|', 'tern'], ['yes', 'no'])],
    ['an empty row filled in and an empty one put under it', plain(['gull', 'tern'], ['|', '']), plain(['gull', 'tern'], ['skua', 'auk'], ['', ''])],
    ['an empty row left as it was', plain(['gull', 'tern'], ['|', '']), plain(['gull', 'terns'], ['|', ''])],
    ['a name put to its empty cell', plain(['gull', 'tern'], ['', '|']), plain(['gull', 'tern'], ['skua', ''])],
    ['two rows that read alike but for where they link swapped', plain([link('a'), '1|'], [link('b'), '1']), plain([link('b'), '1'], [link('a'), '1|'])],
    ['lines with Windows ends put in before the caret', plain(['gull', 'te|rn']), plain(['gull', 'at\r\n\r\nte|rn'])],
    ['words put in at the caret', plain(['gull', 'tern|']), plain(['gull', 'tern| and auk'])],
  ];
  for (const [name, was, marked] of ALIKE) {
    it(`${name}: the caret is in the same cell or in none`, () => {
      const [before, now] = [note(bare(was)), note(marked)];
      const editor = mount(before);
      select(editor, note(was).indexOf('|'));
      expect(cellWithCaret(editor)).not.toBe(null);
      editor.update(bare(now));
      expect(editor.getDoc()).toBe(bare(now));
      const stays = now.includes('|');
      expect(cellWithCaret(editor) !== null).toBe(stays);
      type(stays ? inCell(editor) : editor, 'X');
      if (stays) expect(editor.getDoc()).toBe(now.replace('|', 'X'));
      // the letter is at the start of a paragraph under a table
      else expect(editor.getDoc().replace(/(<\/table>\n<p>)X/, '$1')).toBe(now);
      expect(editor.getDoc()).not.toBe(bare(now));
    });
  }

  it('knows neither of two tables alike once the text around them has moved', () => {
    const twin = plain(['gull', 'tern']);
    const editor = mount(`<p>a</p>\n${twin}\n<p>b</p>\n${twin}\n<p>c</p>`);
    pressOn(tableCell(editor, 0, 0));
    editor.update(`${twin}\n<p>a</p>\n${twin}\n<p>b</p>\n<p>c</p>`);
    expect(cellWithCaret(editor)).toBe(null);
  });

  describe('where every table of the note stands as it was', () => {
    const week = (first: string) => table(HEAD, ['Monday', first, ''], ['Tuesday', '', ''], ['', '', ''], ['', '', '']);
    const [ONE, TWO_] = [week('5'), week('')];
    const both = (a: string, b: string, c: string, tables = [ONE, TWO_]) => `<body>\n<p>${a}</p>\n${tables[0]}\n<p>${b}</p>\n${tables[1]}\n<p>${c}</p>\n</body>\n`;
    // the other hand's note, and whether the caret in a blank row of the second table stays
    const HANDS: [string, string, string, boolean][] = [
      ['the text changed in two places', both('a', 'b', 'c'), both('x', 'b', 'z'), true],
      ['the text changed in every place', both('a', 'b', 'c'), both('x', 'y', 'z'), true],
      ['the text around two tables swapped', both('a', 'b', 'c'), both('b', 'a', 'c'), true],
      ['the text changed and a value put in the other table', both('a', 'b', 'c'), both('x', 'b', 'c', [week('6'), TWO_]), false],
      ['the text changed and the tables swapped', both('a', 'b', 'c'), both('x', 'b', 'c', [TWO_, ONE]), false],
      ['the text changed and the table doubled', both('a', 'b', 'c'), both('x', `b</p>\n${TWO_}\n<p>y`, 'c'), false],
      ['the text changed and the other table taken out', both('a', 'b', 'c'), both('x', 'b', 'c').replace(`${ONE}\n`, ''), false],
      ['the text around two tables alike swapped', both('a', 'b', 'c', [TWO_, TWO_]), both('b', 'a', 'c', [TWO_, TWO_]), false],
      ['two tables alike, and the text changed in two places', both('a', 'b', 'c', [TWO_, TWO_]), both('x', 'b', 'z', [TWO_, TWO_]), false],
    ];
    for (const [name, before, now, stays] of HANDS) {
      it(`${name}: a caret in a blank row ${stays ? 'stays there' : 'leaves the table'}`, () => {
        const editor = mount(before);
        pressOn(tableCell(editor, 3, 1, 1));
        const cell = cellWithCaret(editor);
        expect(cell).not.toBe(null);
        editor.update(now);
        expect(editor.getDoc()).toBe(now);
        expect(cellWithCaret(editor)).toBe(stays ? tableCell(editor, 3, 1, 1) : null);
      });
    }
  });

  it('does not take a row of a table with headings that repeat for its own, gone with its table', () => {
    const [short, long] = [table(['Day', 'Low'], ['Tuesday', '12:08']), table(['', '', 'Day', '', 'Low'], ['', '', 'Tuesday', '', '12:08'])];
    for (const [was, now, own] of [[`${short}\n${long}`, long, 0], [`${long}\n${short}`, short, 0], [`${short}\n${long}`, short, 1]] as const) {
      const editor = mount(note(was));
      const cells = [...editor.view.dom.querySelectorAll('.hne-table')][own]!.querySelectorAll('td');
      pressOn(cells[cells.length - 1]!);
      editor.update(note(now));
      expect(cellWithCaret(editor)).toBe(null);
    }
  });

  it('keeps a caret from the text out of a table that comes where its text was', () => {
    const [first, second] = [plain(['gull']), table(TWO, ['tern', '2'], ['auk', '3'])];
    const before = `<body>\n<p>Above.</p>\n${first}\n<p>Under.</p>\n${second}\n<p>End.</p>\n</body>\n`;
    for (const at of [0, 3, 6]) {
      const editor = mount(before);
      select(editor, before.indexOf('Under.') + at);
      const now = `<body>\n<p>Above.</p>\n${second}\n<p>Under.</p>\n${first}\n<p>End.</p>\n</body>\n`;
      editor.update(now);
      expect(cellWithCaret(editor)).toBe(null);
      type(editor, 'X');
      expect(editor.getDoc().replace(/(<p>\w*)X/, '$1')).toBe(now);
      expect(editor.getDoc()).not.toBe(now);
      editor.destroy();
    }
  });

  it('keeps neither end of a selection in the text in a table that comes where its words were', () => {
    const before = '<body>\n<p>Above 66.</p>\n<p>End.</p>\n</body>\n';
    const own = plain(['gull', 'tern']);
    const now = before.replace('66.</p>', `319.</p>\n${own}`);
    const [word, close, next] = [before.indexOf('66.') + 2, before.indexOf('</p>') + 4, before.indexOf('End.') + 1];
    for (const [anchor, head] of [[word, close], [close, word], [word, next], [next, word]] as const) {
      const editor = mount(before);
      select(editor, anchor, head);
      editor.update(now);
      type(editor, 'X');
      expect(editor.getDoc()).toContain(own);
      editor.destroy();
    }
  });

  it('leaves the caret in no table where a note is nothing but tables', () => {
    const editor = mount(plain(['gull', 'tern']));
    pressOn(tableCell(editor, 0, 0));
    editor.update(`${plain(['skua', '1'])}\n${plain(['auk', '2'])}`);
    expect(cellWithCaret(editor)).toBe(null);
  });

  it('of two rows alike but for the caret\'s cell, keeps to its own or leaves', () => {
    const twins = [['Monday', '1'], ['Monday', '2'], ['Monday', '3']];
    for (const [caret, gone] of [[1, 0], [1, 2], [2, 0], [0, 1], [1, 1]] as const) {
      const editor = mount(note(table(['Day', 'High'], ...twins)));
      pressOn(tableCell(editor, caret + 1, 1));
      editor.update(note(table(['Day', 'High'], ...twins.filter((_, i) => i !== gone))));
      const words = cellWithCaret(editor)?.textContent ?? 'out';
      expect(caret === gone ? ['out'] : ['out', twins[caret]![1]]).toContain(words);
      editor.destroy();
    }
  });

  it('knows an empty cell in a row that reads differently for no cell of its own', () => {
    const editor = mount(note(table(HEAD, MON, TUE, WED).replace('|', '')));
    pressOn(tableCell(editor, 2, 1));
    editor.update(note(table(HEAD, MON, ['Thursday', '', '13:49'], WED)));
    expect(cellWithCaret(editor)).toBe(null);
  });

  it('tells rows with the same first cell apart by the rest of their words, wherever they go', () => {
    const rows = [['', 'gull', '1'], ['', 'tern', '2'], ['', 'skua', '3']];
    const editor = mount(note(table(['', 'Bird', 'Seen'], ...rows)));
    pressOn(tableCell(editor, 2, 2));
    editor.update(note(table(['', 'Bird', 'Seen'], rows[2]!, ['', 'auk', '4'], rows[1]!, ['', 'gull', '5'])));
    expect(cellWithCaret(editor)?.textContent).toBe('2');
    type(inCell(editor), 'X');
    expect(editor.getDoc()).toContain('<tr><td></td><td>tern</td><td>X2</td></tr>');
  });

  it('leaves a caret in the text where it is', () => {
    const editor = mount(start);
    select(editor, start.indexOf('Below.') + 3);
    editor.update(start.replace('05:10', '05:11').replace('Above.', 'Over it.'));
    expect(cellWithCaret(editor)).toBe(null);
    type(editor, 'X');
    expect(editor.getDoc()).toContain('<p>BelXow.</p>');
  });
});

// Rule: a selection never holds words the writer did not select. When another hand writes over
// the words around it, nothing of it is left but the caret, and the other hand's words are safe.
describe('a selection inside words another hand writes over', () => {
  const text = '<body>\n<p>Above.</p>\n<p>Middle</p>\n</body>\n';
  const cell = '<body>\n<table><tr><td>Day</td><td>Middle</td></tr></table>\n<p>Below.</p>\n</body>\n';
  const ways: [string, string, (editor: HtmlEditor, anchor: number, head: number, over: () => void) => void][] = [
    ['in the text', text, (e, anchor, head, over) => { select(e, anchor, head); over(); }],
    ['in the text as HTML', text, (e, anchor, head, over) => { e.setMode('source'); select(e, anchor, head); over(); }],
    ['that an undo gives back', text, (e, anchor, head, over) => { select(e, anchor, head); select(e, text.indexOf('Above')); over(); press(e, 'u', { ctrlKey: true }); }],
    ['in a cell', cell, (e, anchor, head, over) => { select(e, anchor, head); over(); expect(cellWithCaret(e)?.textContent).toBe('Tap'); }],
  ];
  for (const [name, start, act] of ways) {
    it(`is a caret there, and a letter takes none of them: ${name}`, () => {
      const at = start.indexOf('iddl');
      for (const [anchor, head] of [[at, at + 4], [at + 4, at]] as const) {
        const editor = mount(start);
        act(editor, anchor, head, () => editor.update(start.replace('Middle', 'Tap')));
        const { main } = editor.view.state.selection;
        expect([main.empty, main.from, main.to]).toEqual([true, at - 1, at - 1]);
        type(cellWithCaret(editor) ? inCell(editor) : editor, 'x');
        expect(editor.getDoc()).toBe(start.replace('Middle', 'xTap'));
        editor.destroy();
      }
    });
  }
});
