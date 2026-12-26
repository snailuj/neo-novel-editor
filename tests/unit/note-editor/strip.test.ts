// Rule: the strip under a table offers what works in the caret's cell and turns off, with the
// reason in words, what does not. One press does one thing, and the caret is in a cell after it.
// A mouse or a finger leaves the keyboard in that cell, and a key leaves it on the button, so
// that the same key again presses the same button again, or nothing where that button has gone.

import { afterEach, describe, expect, it, mock } from './kit.ts';
import { undoDepth } from '@codemirror/commands';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { cellWithCaret, inCell, mount, press, pressOn, select, tableCell, type } from './mount.ts';

afterEach(() => { document.body.replaceChildren(); mock.restoreAll(); });

const HEAD = '<tr><th>Day</th><th>High</th></tr>\n';
const MON = '<tr><td>Monday</td><td>05:10</td></tr>\n';
const TUE = '<tr><td>Tuesday</td><td>05:58</td></tr>\n';
const BLANK = '<tr><td></td><td></td></tr>\n';
const note = (...rows: string[]) => `<body>\n<p>Above.</p>\n<table>\n${rows.join('')}</table>\n<p>Below.</p>\n</body>\n`;
const NOTE = note(HEAD, MON, TUE);
const FILLED = note(HEAD, MON, TUE).replace('<table>', '<!-- hoard-table\ncolumns: [page]\n-->\n<table>').replace('</table>', '</table>\n<!-- /hoard-table 0123abcd -->');

const strip = (editor: HtmlEditor, table = 0) => editor.view.dom.querySelectorAll<HTMLElement>('.hne-table-strip')[table]!;
const buttons = (editor: HtmlEditor, table = 0) => [...strip(editor, table).querySelectorAll('button')].filter((b) => !b.hidden);
const off = (b: Element) => b.getAttribute('aria-disabled') === 'true';
const shown = (editor: HtmlEditor, table = 0) => buttons(editor, table).map((b) => `${b.textContent}${off(b) ? ' (off)' : ''}`);
const said = (editor: HtmlEditor) => editor.view.dom.querySelector('.hne-table-say')!.textContent;
const button = (editor: HtmlEditor, words: string) => {
  const found = buttons(editor).find((b) => b.textContent === words);
  if (!found) throw new Error(`no button "${words}" in ${shown(editor).join(', ')}`);
  return found;
};
/** Presses a key on whatever has the keyboard, as a browser does: it clicks a button as Enter goes down, each time it repeats too, and as Space comes up. */
function key(name: string, repeats = 0): void {
  const send = (type: string, repeat = false) => {
    const at = document.activeElement as HTMLElement;
    const goes = at.dispatchEvent(new KeyboardEvent(type, { key: name, repeat, bubbles: true, cancelable: true }));
    if (goes && at.tagName === 'BUTTON' && name === (type === 'keydown' ? 'Enter' : ' ')) at.click();
  };
  for (let i = 0; i <= repeats; i++) send('keydown', i > 0);
  send('keyup');
}
const caretAt = (editor: HtmlEditor): string => {
  const cell = cellWithCaret(editor)!;
  return `${(cell.parentElement as HTMLTableRowElement).rowIndex},${cell.cellIndex}`;
};
const enter = (editor: HtmlEditor, row: number, col: number) => { pressOn(tableCell(editor, row, col)); };
/** The caret's cell, which has the keyboard. */
function where(editor: HtmlEditor): string {
  const cell = cellWithCaret(editor)!;
  expect(cell.contains(document.activeElement), 'the caret\'s cell has no keyboard').toBe(true);
  return caretAt(editor);
}
/** Presses a button as a mouse or a finger does. */
function click(el: HTMLElement, detail = 1): void {
  const leaves = el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail }));
  expect(leaves, 'the press takes the focus').toBe(false);
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));
}

const DOTS = '⋯';
const JOINED = '<tr><td rowspan="2">Monday</td><td>05:10</td></tr>\n<tr><td>17:32</td></tr>\n';

describe('what the strip offers', () => {
  const CASES: [string, string, [number, number], string[], string][] = [
    ['in the body', NOTE, [1, 0], ['+ Row', '+ Column', 'Remove row', 'Remove column', DOTS], ''],
    ['in the last row of the body', note(HEAD, MON), [1, 0], ['+ Row', '+ Column', 'Remove table', 'Remove column', DOTS], ''],
    ['in the last column', '<table><tr><td>a</td></tr><tr><td>b</td></tr></table>', [0, 0], ['+ Row', '+ Column', 'Remove row', 'Remove table', DOTS], ''],
    ['in the last cell of all', '<table><tr><td>a</td></tr></table>', [0, 0], ['+ Row', '+ Column', 'Remove table', DOTS], ''],
    ['in the headings', NOTE, [0, 1], ['+ Row', '+ Column', 'Remove row (off)', 'Remove column', DOTS], 'The heading row stays while the table does.'],
    ['in headings alone', note(HEAD), [0, 1], ['+ Row', '+ Column', 'Remove table', 'Remove column', DOTS], ''],
    ['over a joined cell', note(HEAD, JOINED), [1, 1], ['+ Row (off)', '+ Column', 'Remove row (off)', 'Remove column', DOTS], 'Joined cells here. Use Edit HTML.'],
    ['beside one', note(HEAD, JOINED), [2, 0], ['+ Row', '+ Column', 'Remove row (off)', 'Remove column', DOTS], 'Joined cells here. Use Edit HTML.'],
    ['where a row has no tag', '<table><td>a<td>b<tr><td>c<td>d</table>', [0, 0], ['+ Row (off)', '+ Column', 'Remove row (off)', 'Remove column', DOTS], 'Unusual HTML here. Use Edit HTML.'],
    ['in headings whose group has no end', '<table><thead><tr><th>a</th><th>b</th></tr></table>', [0, 1], ['+ Row (off)', '+ Column', 'Remove table', 'Remove column', DOTS], 'Unusual HTML here. Use Edit HTML.'],
    ['in a table the librarian fills in', FILLED, [1, 1], ['+ Row (off)', '+ Column (off)', 'Remove row (off)', 'Remove column (off)', DOTS], 'The librarian sets the rows and columns of this table.'],
  ];
  for (const [name, start, [row, col], wanted, line] of CASES) {
    it(`${name}: ${wanted.join(', ')}`, () => {
      const editor = mount(start);
      enter(editor, row, col);
      expect([shown(editor), said(editor)]).toEqual([wanted, line]);
      // one that is off keeps its place for a keyboard, does nothing and holds the focus
      const before = editor.getDoc();
      for (const b of buttons(editor).filter(off)) {
        b.focus();
        b.click();
        click(b);
        expect([editor.getDoc(), document.activeElement === b, undoDepth(editor.view.state)]).toEqual([before, true, 0]);
      }
    });
  }

  it('has nothing for rows and columns while no cell of its table has the caret, and each table its own', () => {
    const editor = mount(`${note(HEAD, MON, TUE)}${note(HEAD, MON, TUE)}`);
    expect([shown(editor), shown(editor, 1)]).toEqual([[DOTS], [DOTS]]);
    enter(editor, 1, 0);
    expect([shown(editor).length, shown(editor, 1)]).toEqual([5, [DOTS]]);
    pressOn(tableCell(editor, 1, 0, 1));
    expect([shown(editor), shown(editor, 1).length]).toEqual([[DOTS], 5]);
    press(inCell(editor), 'Escape');
    expect([shown(editor), shown(editor, 1)]).toEqual([[DOTS], [DOTS]]);
  });

  it('reaches the top and the left from the dots, which say what is off there too', () => {
    const editor = mount(NOTE);
    enter(editor, 1, 0);
    click(button(editor, DOTS));
    expect(shown(editor).slice(4)).toEqual([DOTS, 'Add a row above', 'Add a column before', 'Edit HTML']);
    click(button(editor, 'Add a row above'));
    expect([editor.getDoc(), where(editor)]).toEqual([note(HEAD, BLANK, MON, TUE), '1,0']);
    editor.run('undo');
    if (button(editor, DOTS).getAttribute('aria-expanded') !== 'true') click(button(editor, DOTS));
    click(button(editor, 'Add a column before'));
    expect(where(editor)).toBe('1,0');
    expect(editor.getDoc()).toBe(NOTE.replaceAll('<tr><t', '<tr><t0></t0><t').replaceAll(/<t0><\/t0><t([dh])/g, '<t$1></t$1><t$1'));
    // the row over the headings is off, and only once it shows
    enter(editor, 0, 0);
    if (button(editor, DOTS).getAttribute('aria-expanded') !== 'true') click(button(editor, DOTS));
    expect(shown(editor)).toContain('Add a row above (off)');
  });
});

describe('a press', () => {
  const DOES: [string, [number, number], string, string, string][] = [
    ['+ Row', [1, 1], note(HEAD, MON, BLANK, TUE), '2,0', ''],
    ['+ Row', [0, 1], note(HEAD, BLANK, MON, TUE), '1,0', ''],
    ['+ Column', [2, 0], NOTE.replaceAll(/(day|Day)<\/t([dh])>/g, '$1</t$2><t$2></t$2>'), '2,1', ''],
    ['Remove row', [1, 1], note(HEAD, TUE), '1,1', 'Row removed.'],
    ['Remove column', [1, 1], NOTE.replaceAll(/<t([dh])>[^<]*<\/t[dh]><\/tr>/g, '</tr>'), '1,0', 'Column removed.'],
  ];
  for (const [words, [row, col], after, at, line] of DOES) {
    it(`on ${words} from ${row},${col} does it and has the caret in a cell, by mouse and by key`, () => {
      for (const how of ['mouse', 'Enter', ' ']) {
        const editor = mount(NOTE);
        enter(editor, row, col);
        const b = button(editor, words);
        if (how === 'mouse') click(b);
        else {
          b.focus();
          key(how);
          expect(document.activeElement === (b.hidden ? strip(editor) : b), `${how} takes the keyboard off its button`).toBe(true);
        }
        const added = how !== 'mouse' && !line ? `${words.slice(2)} added. Press Esc to type in it.` : line;
        expect([how, editor.getDoc(), caretAt(editor), said(editor)]).toEqual([how, after, at, added]);
        if (how !== 'mouse') key('Escape');
        expect(where(editor)).toBe(at);
        type(inCell(editor), 'x');
        // what was done is said until the writer goes on
        expect(said(editor)).toBe('');
        editor.run('undo');
        editor.run('undo');
        expect([how, editor.getDoc(), where(editor), said(editor)]).toEqual([how, NOTE, `${row},${col}`, row ? '' : 'The heading row stays while the table does.']);
        editor.destroy();
      }
    });
  }

  it('says a second row removed again, and not after the caret has moved', async () => {
    const editor = mount(note(HEAD, MON, TUE, MON, TUE));
    enter(editor, 1, 0);
    click(button(editor, 'Remove row'));
    const line = editor.view.dom.querySelector('.hne-table-say')!;
    const seen: string[] = [];
    new MutationObserver(() => { seen.push(line.textContent!); }).observe(line, { childList: true, characterData: true, subtree: true });
    click(button(editor, 'Remove row'));
    await Promise.resolve();
    expect([editor.getDoc(), seen]).toEqual([note(HEAD, MON, TUE), ['Row removed.']]);
    press(inCell(editor), 'Tab');
    expect(said(editor)).toBe('');
    expect(line.getAttribute('role')).toBe('status');
  });

  it('that is the tail of quick ones is for no button, whatever has come in the place of the first', () => {
    const editor = mount(NOTE);
    enter(editor, 2, 0);
    click(button(editor, 'Remove row'), 1);
    for (const words of ['Remove table', '+ Row', DOTS]) click(button(editor, words), 2);
    expect([editor.getDoc(), shown(editor).includes('Edit HTML')]).toEqual([note(HEAD, MON), false]);
    click(button(editor, 'Remove table'), 1);
    expect(editor.getDoc()).toBe('<body>\n<p>Above.</p>\n<p></p>\n<p>Below.</p>\n</body>\n');
    expect(document.activeElement).toBe(editor.view.contentDOM);
  });

  it('that began in the text, or in another cell or table, presses no button that has come under it, and is no double press after a pause', () => {
    const editor = mount(NOTE.replace('<p>Below.</p>', `<table>\n${HEAD}${MON}${TUE}</table>\n<svg></svg>`));
    const tail = (b: Element) => b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }));
    enter(editor, 2, 0);
    for (const start of [editor.view.contentDOM.querySelector('.cm-line')!, tableCell(editor, 1, 1), tableCell(editor, 2, 0, 1)]) {
      pressOn(start);
      start.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      const [before, table] = [editor.getDoc(), start === tableCell(editor, 2, 0, 1) ? 1 : 0];
      for (const b of strip(editor, table).querySelectorAll('button')) for (const detail of [2, 3]) click(b, detail);
      tail(editor.view.dom.querySelector('.hne-block > .hne-block-edit')!);
      expect([editor.getDoc(), strip(editor, table).querySelector('[aria-expanded=true]'), editor.view.dom.querySelector('.hne-source-block')]).toEqual([before, null, null]);
    }
    click(buttons(editor, 1).find((b) => b.textContent === 'Remove row')!);
    expect(editor.getDoc().match(/<tr>/g)).toHaveLength(5);
    editor.view.dom.querySelector<HTMLElement>('.hne-block > .hne-block-edit')!.click();
    expect(editor.view.dom.querySelectorAll('.hne-source-block').length).toBeGreaterThan(0);
  });

  it('by a mouse leaves the keys that follow to the text, also when the table has gone', () => {
    for (const how of ['mouse', 'Enter', ' ']) {
      const editor = mount(note(HEAD, MON));
      enter(editor, 1, 0);
      if (how === 'mouse') click(button(editor, 'Remove table'));
      else {
        button(editor, 'Remove table').focus();
        key(how);
      }
      const reached: string[] = [];
      editor.view.contentDOM.addEventListener('keydown', (event) => reached.push(event.key), true);
      for (const name of ['Enter', ' ']) key(name);
      expect([how, reached]).toEqual([how, how === 'mouse' ? ['Enter', ' '] : []]);
      editor.destroy();
    }
  });

  for (const name of ['Enter', ' ']) {
    const called = name === ' ' ? 'Space' : name;
    it(`with ${called} held does one thing, and ${called} again presses the button again`, () => {
      // from the last row, from the headings and where the new cell has another tag than the last
      for (const [start, row, words, after] of [
        [NOTE, 2, '+ Row', note(HEAD, MON, TUE, BLANK, BLANK)],
        [NOTE, 0, '+ Row', note(HEAD, BLANK, BLANK, MON, TUE)],
        [note(HEAD, MON, TUE, MON, TUE), 1, 'Remove row', note(HEAD, MON, TUE)],
        [NOTE.replace('<td>Monday</td>', '<th>Monday</th>'), 1, 'Add a column before', NOTE.replace(/<tr><td>Monday<\/td>/, '<tr><th></th><th></th><th>Monday</th>').replace('<th>Day', '<th></th><th></th><th>Day').replace('<td>Tuesday', '<td></td><td></td><td>Tuesday')],
      ] as const) {
        const editor = mount(start);
        enter(editor, row, 0);
        if (words.startsWith('Add')) click(button(editor, DOTS));
        const b = button(editor, words);
        b.focus();
        for (let i = 0; i < 2; i++) key(name, 5);
        expect([words, editor.getDoc(), document.activeElement === b]).toEqual([words, after, true]);
        editor.destroy();
      }
    });

    it(`with ${called} does nothing more once its button has gone`, () => {
      for (const [start, words, after] of [
        [NOTE, 'Remove row', note(HEAD, TUE)],
        [NOTE, 'Remove column', '<body>\n<p>Above.</p>\n<table>\n<tr><th>High</th></tr>\n<tr><td>05:10</td></tr>\n<tr><td>05:58</td></tr>\n</table>\n<p>Below.</p>\n</body>\n'],
        [note(HEAD, MON), 'Remove table', '<body>\n<p>Above.</p>\n<p></p>\n<p>Below.</p>\n</body>\n'],
        [NOTE, 'Edit HTML', NOTE],
      ] as const) {
        const editor = mount(start);
        enter(editor, 1, 0);
        if (words === 'Edit HTML') click(button(editor, DOTS));
        button(editor, words).focus();
        for (let i = 0; i < 4; i++) key(name);
        expect([words, editor.getDoc()]).toEqual([words, after]);
        // and Esc has the caret in the cell, where there is one
        if (editor.view.dom.contains(document.querySelector('.hne-table-strip'))) {
          expect(document.activeElement!.getAttribute('role')).toBe('toolbar');
          key('Escape');
          expect(where(editor)).toBe('1,0');
        }
        editor.destroy();
      }
    });
  }

  it('leaves a word that is being composed in its own cell', () => {
    const editor = mount(NOTE);
    enter(editor, 1, 0);
    const old = inCell(editor).view;
    old.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    expect(old.compositionStarted).toBe(true);
    click(button(editor, '+ Row'));
    expect(inCell(editor).view === old, 'the composing editor went along to the new cell').toBe(false);
    expect([editor.getDoc(), where(editor)]).toEqual([note(HEAD, MON, BLANK, TUE), '2,0']);
  });
});

describe('the strip, for a keyboard', () => {
  it('is gone to with Alt and F10, and left with Escape', () => {
    const editor = mount(NOTE);
    enter(editor, 1, 1);
    select(inCell(editor), 2);
    press(inCell(editor), 'F10', { altKey: true });
    expect(document.activeElement).toBe(button(editor, '+ Row'));
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect([where(editor), inCell(editor).view.state.selection.main.head]).toEqual(['1,1', 2]);
    expect(buttons(editor).every((b) => b.tagName === 'BUTTON' && (b.getAttribute('aria-label') ?? b.textContent)!.length > 5)).toBe(true);
  });

  it('gives the keyboard back to the cell for a letter, before it is typed, and for no key that is not one', () => {
    const editor = mount(NOTE);
    const down = (name: string, mods: KeyboardEventInit = {}) =>
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...mods }));
    enter(editor, 1, 1);
    click(button(editor, DOTS));
    const all = buttons(editor).length;
    const letters = ['t', 'T', '7', '.', 'é', 'Dead', 'Process'];
    for (const [i, name] of Array.from({ length: all + 1 }, (_, n) => letters.map((letter) => [n, letter] as const)).flat()) {
      if (button(editor, DOTS).getAttribute('aria-expanded') !== 'true') click(button(editor, DOTS));
      const from = [...buttons(editor), strip(editor)][i]!;
      for (const [other, mods] of [[' ', {}], ['Shift', {}], ['ArrowDown', {}], ['F5', {}], ['t', { ctrlKey: true }], ['t', { altKey: true }], ['t', { metaKey: true }]] as const) {
        from.focus();
        down(other, mods);
        expect([other, mods, document.activeElement === from]).toEqual([other, mods, true]);
      }
      // the browser types it where the keyboard is then, unless it is told not to
      expect([name, down(name), where(editor)]).toEqual([name, true, '1,1']);
    }
    expect(editor.getDoc()).toBe(NOTE);
  });

  it('keeps the keyboard when the button that had it goes, for no other button to be pressed, and Esc gives it back', () => {
    const editor = mount(note(HEAD, MON, TUE));
    enter(editor, 1, 0);
    button(editor, 'Remove row').focus();
    editor.update(note(HEAD, MON));
    expect([shown(editor)[2], document.activeElement === strip(editor)]).toEqual(['Remove table', true]);
    key('Escape');
    expect(where(editor)).toBe('1,0');
  });
});
