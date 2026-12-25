// Rule: when the note is changed from outside, the caret stays in its cell for as long as
// that cell can be told from the others, at the same place in its words, and otherwise leaves
// the table. It never ends in another cell. The cell on screen is not drawn again under it.

import { afterEach, describe, expect, it } from './kit.ts';
import { align } from '../../../src/note-editor/keep-place.ts';
import { cellWithCaret, inCell, mount, pressOn, select, tableCell, type } from './mount.ts';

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
  ['the name of its row changed', note(table(HEAD, MON, ['Tues', '05:58', '12|:08'], WED))],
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

  it('tells rows with the same first cell apart by the rest of their words', () => {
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

it('finds where a name went only when that is certain', () => {
  const cases: [string, string, number, number | null][] = [
    ['abc', 'abc', 1, 1], ['abc', 'xabc', 1, 2], ['abc', 'bc', 1, 0], ['abc', 'ac', 1, null], ['abc', 'cba', 1, 1], ['abcd', 'badc', 0, 1],
    ['abc', 'axc', 1, null], ['aba', 'a', 1, null], ['abcab', 'xbybz', 1, null], ['aa', 'aaa', 1, 1],
  ];
  for (const [was, now, i, to] of cases) expect([was, now, i, align([...was], [...now], i)]).toEqual([was, now, i, to]);
});
