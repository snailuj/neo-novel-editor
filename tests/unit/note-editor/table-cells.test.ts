// Rule: a cell that cannot be typed into takes the caret, passes it on and says why, and
// never changes; every table keeps its way into its HTML; and whatever has the focus is named.

import { runScopeHandlers } from '@codemirror/view';
import { afterEach, describe, expect, it } from './kit.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { cellWithCaret, copy, host, inCell, mount, paste, press, pressOn, select, tableCell, type } from './mount.ts';

afterEach(() => { document.body.replaceChildren(); });

const FILLED = `<body>
<p>Above.</p>
<!-- hoard-table
where:
  project: self
columns: [page, stage, setting]
-->
<table>
<thead>
<tr><th>Page</th><th>Stage</th><th>Setting</th></tr>
</thead>
<tbody>
<tr><td><a href="keeper.html">Keeper</a></td><td>baby</td><td>Harbour</td></tr>
<tr><td><a href="ebb.html">Ebb</a></td><td>child</td><td></td></tr>
</tbody>
</table>
<!-- /hoard-table 0123abcd -->
<p>Below.</p>
</body>
`;
const MIXED = '<body>\n<p>Above.</p>\n<table>\n<tr><th>Day</th><th>Signals</th></tr>\n<tr><td>Monday</td><td><ul><li>one</li><li>two</li></ul></td></tr>\n<tr><td>Tuesday</td><td>none</td></tr>\n</table>\n<p>Below.</p>\n</body>\n';

const said = (editor: HtmlEditor) => editor.view.dom.querySelector('.hne-table-say')!.textContent;
const named = () => document.activeElement!.getAttribute('aria-label');
const at = (editor: HtmlEditor) => { const cell = cellWithCaret(editor); return cell && `${(cell.parentElement as HTMLTableRowElement).rowIndex},${cell.cellIndex}`; };

/** Why the buttons for rows and columns are off there, which is said in every cell of it. */
const SETS = 'The librarian sets the rows and columns of this table.';

describe('a table the librarian fills in', () => {
  it('locks its headings and page names, which take the caret, say why and never change', () => {
    for (const [row, col, why] of [[0, 1, 'The librarian writes these headings'], [1, 0, 'This name comes from another note'], [2, 0, 'This name comes from another note']] as const) {
      const editor = mount(FILLED);
      pressOn(tableCell(editor, row, col), row === 0 ? {} : { button: 2 });
      expect(at(editor)).toBe(`${row},${col}`);
      expect(said(editor)).toContain(why);
      const typed = inCell(editor);
      expect(document.activeElement).toBe(typed.view.contentDOM);
      expect(typed.view.contentDOM.getAttribute('aria-readonly')).toBe('true');
      expect(typed.view.contentDOM.isContentEditable || typed.view.contentDOM.contentEditable === 'true').toBe(false);
      select(typed, 0, typed.view.state.doc.length);
      for (const key of ['Backspace', 'Delete']) press(typed, key);
      press(typed, 'b', { ctrlKey: true });
      press(typed, 'Enter', { shiftKey: true });
      paste(typed, { text: 'x' });
      expect(copy(typed, 'cut')['text/plain']).toBe(tableCell(editor, row, col).textContent);
      expect(editor.run('bold')).toBe(false);
      expect(editor.getDoc()).toBe(FILLED);
      press(typed, 'ArrowRight');
      expect(at(editor)).toBe(`${row},${col + 1}`);
      if (row) expect(said(editor)).toBe(SETS);
      editor.destroy();
    }
  });

  it('takes typing in its other cells and keeps the librarian\'s comments', () => {
    const editor = mount(FILLED);
    pressOn(tableCell(editor, 1, 1));
    expect([said(editor), inCell(editor).view.contentDOM.getAttribute('aria-readonly')]).toEqual([SETS, null]);
    select(inCell(editor), 0, 4);
    type(inCell(editor), 'adult');
    expect(editor.getDoc()).toBe(FILLED.replace('>baby<', '>adult<'));
  });

  it('says what an empty cell or a format will do, for as long as it is so', () => {
    const editor = mount(FILLED);
    pressOn(tableCell(editor, 2, 2));
    expect(said(editor)).toContain('changes nothing in the other note');
    type(inCell(editor), 'Bell');
    expect(said(editor)).toBe(SETS);
    select(inCell(editor), 0, 4);
    press(inCell(editor), 'b', { ctrlKey: true });
    expect(said(editor)).toContain('plain words');
    editor.run('undo');
    expect(said(editor)).toBe(SETS);
    press(inCell(editor), 'Escape');
    expect(said(editor)).toBe('');
  });

  it('says nothing of the kind in a table of the writer\'s own', () => {
    const editor = mount(FILLED.replace(/<!--[\s\S]*?-->\n/g, ''));
    for (const [row, col] of [[0, 1], [1, 0], [2, 2]] as const) {
      pressOn(tableCell(editor, row, col), { button: 2 });
      expect([at(editor), said(editor), inCell(editor).view.state.readOnly]).toEqual([`${row},${col}`, row ? '' : 'The heading row stays while the table does.', false]);
    }
  });
});

describe('a cell that holds blocks', () => {
  it('keeps them as they are, takes the caret, says why, and offers its HTML', () => {
    const editor = mount(MIXED);
    pressOn(tableCell(editor, 1, 0));
    const list = tableCell(editor, 1, 1).innerHTML;
    press(inCell(editor), 'Tab');
    const cell = tableCell(editor, 1, 1);
    expect([at(editor), document.activeElement, cell.innerHTML]).toEqual(['1,1', cell, list]);
    expect(said(editor)).toContain('a list or paragraphs');
    const edit = editor.view.dom.querySelector<HTMLButtonElement>('.hne-block-edit')!;
    // behind the dots as in any other cell: open, they lie over the text
    expect(edit.hidden).toBe(true);
    editor.view.dom.querySelector<HTMLButtonElement>('.hne-table-more')!.click();
    expect([edit.hidden, document.activeElement]).toEqual([false, cell]);
    const pressed = (key: string) => cell.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    pressed('x');
    pressed('Backspace');
    expect(editor.getDoc()).toBe(MIXED);
    pressed('ArrowDown');
    expect([at(editor), edit.hidden]).toEqual(['2,1', true]);
    expect(inCell(editor).view.state.readOnly).toBe(false);
  });

  it('has no format and no command to give: none changes the note, there or in the text above', () => {
    // undo and redo are the note's, and have nothing to do yet
    const names = ['bold', 'italic', 'strike', 'code', 'link', 'paragraph', 'heading1', 'heading2', 'heading3', 'bulletList', 'numberedList', 'taskList', 'quote', 'rule', 'undo', 'redo'] as const;
    // a list, and the librarian's heading and page name
    for (const [doc, row, col] of [[MIXED, 1, 1], [FILLED, 0, 1], [FILLED, 1, 0]] as const) {
      for (const name of names) {
        const editor = mount(doc.replace('Above.', '<b>Above.</b>'));
        const before = editor.getDoc();
        pressOn(tableCell(editor, row, col));
        const caret = editor.view.state.selection.main.head;
        expect([name, [...editor.active()], editor.run(name), editor.getDoc() === before, editor.view.state.selection.main.head]).toEqual([name, [], false, true, caret]);
        editor.destroy();
      }
    }
    // and in a cell that is typed into they work
    const editor = mount(MIXED);
    pressOn(tableCell(editor, 2, 1));
    select(inCell(editor), 0, 4);
    expect(editor.run('bold')).toBe(true);
    expect([[...editor.active()], editor.getDoc()]).toEqual([['bold'], MIXED.replace('none', '<strong>none</strong>')]);
  });

  it('opens its table as HTML with Enter', () => {
    const editor = mount(MIXED);
    pressOn(tableCell(editor, 1, 1));
    tableCell(editor, 1, 1).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(editor.view.dom.querySelector('.hne-source-block')!.textContent).toBe('<table>');
    expect(document.activeElement).toBe(editor.view.contentDOM);
    type(editor, 'X');
    expect(editor.getDoc()).toBe(MIXED.replace('<ul>', 'X<ul>'));
  });
});

describe('the strip under a table', () => {
  const more = (editor: HtmlEditor) => editor.view.dom.querySelector<HTMLButtonElement>('.hne-table-more')!;
  const edit = (editor: HtmlEditor) => editor.view.dom.querySelector<HTMLButtonElement>('.hne-block-edit')!;

  it('holds the way into the HTML behind "...", which leaves the caret in its cell', () => {
    const editor = mount(MIXED);
    pressOn(tableCell(editor, 2, 1));
    const box = document.activeElement;
    expect([more(editor).getAttribute('aria-expanded'), edit(editor).hidden]).toEqual(['false', true]);
    expect(pressOn(more(editor))).toBe(false);
    more(editor).click();
    expect([more(editor).getAttribute('aria-expanded'), edit(editor).hidden]).toEqual(['true', false]);
    expect(document.activeElement).toBe(box);
    more(editor).click();
    expect([more(editor).getAttribute('aria-expanded'), edit(editor).hidden]).toEqual(['false', true]);
  });

  it('opens the table as HTML with the caret where it was, and draws it again once the caret has left', () => {
    const editor = mount(MIXED);
    pressOn(tableCell(editor, 2, 1));
    select(inCell(editor), 2);
    const { head } = editor.view.state.selection.main;
    expect(editor.getDoc().slice(head, head + 2)).toBe('ne');
    edit(editor).click();
    expect(editor.view.dom.querySelector('.hne-table')).toBe(null);
    expect([document.activeElement, editor.view.state.selection.main.head]).toEqual([editor.view.contentDOM, head]);
    type(editor, 'o');
    select(editor, MIXED.indexOf('Above.'));
    expect(tableCell(editor, 2, 1).textContent).toBe('noone');
    expect(cellWithCaret(editor)).toBe(null);
  });

  it('is reached and left by keyboard, by the app\'s way of handing on Esc too', () => {
    const editor = mount(MIXED);
    pressOn(tableCell(editor, 2, 1));
    const escape = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    for (const leave of [() => document.activeElement!.dispatchEvent(escape()), () => runScopeHandlers(editor.view, escape(), 'editor')]) {
      press(inCell(editor), 'F10', { altKey: true });
      expect(document.activeElement).toBe(editor.view.dom.querySelector('.hne-table-act'));
      more(editor).focus();
      more(editor).click();
      leave();
      expect([at(editor), document.activeElement, edit(editor).hidden]).toEqual(['2,1', inCell(editor).view.contentDOM, true]);
    }
    runScopeHandlers(editor.view, escape(), 'editor');
    expect([at(editor), document.activeElement]).toEqual([null, editor.view.contentDOM]);
    // nothing left to leave, so the app may end the editing
    expect(runScopeHandlers(editor.view, escape(), 'editor')).toBe(false);
  });
});

describe('a locked cell in an app that takes the focus away when the mouse goes up', () => {
  // NEO does this in its side pane to all that is not a text field (app/startup.js)
  const drop = () => (document.activeElement as HTMLElement).blur();
  const let_go = (target: Element) => target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  afterEach(() => { document.removeEventListener('mouseup', drop, true); });

  it('keeps the focus, whatever is pressed while it has it', () => {
    document.addEventListener('mouseup', drop, true);
    for (const [doc, row, col] of [[FILLED, 1, 0], [MIXED, 1, 1]] as const) {
      const editor = mount(doc);
      const cell = tableCell(editor, row, col);
      for (const pressed of [cell, editor.view.dom.querySelector('.hne-table-more')!]) {
        pressOn(pressed, { button: 2 });
        expect(cell.contains(document.activeElement)).toBe(true);
        let_go(pressed);
        expect(cell.contains(document.activeElement)).toBe(true);
      }
      editor.destroy();
      let_go(document.body);
      expect(document.activeElement).toBe(document.body);
      document.body.replaceChildren();
    }
  });

  it('does not take the focus back from where the writer has gone', () => {
    const editor = mount(FILLED);
    pressOn(tableCell(editor, 1, 0), { button: 2 });
    drop();
    let_go(document.body);
    expect(document.activeElement).toBe(document.body);
    editor.focus();
    const other = document.body.appendChild(document.createElement('input'));
    const go = () => other.focus();
    document.addEventListener('mouseup', go, { capture: true, once: true });
    let_go(other);
    expect(document.activeElement).toBe(other);
  });
});

describe('links in a cell', () => {
  const watched = () => {
    const opened: [string, boolean][] = [];
    const editor = mount(FILLED, { host: { ...host, openLink: (href, newTab) => { opened.push([href, newTab]); } } });
    return { editor, opened };
  };
  const link = (editor: HtmlEditor) => tableCell(editor, 1, 0).querySelector('.hne-link')!;
  const click = (target: Element, type: 'click' | 'auxclick', init: MouseEventInit = {}) => {
    pressOn(target, init);
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
  };

  it('open with a press, which puts the caret in the cell, or in a new tab where that is asked for, and it stays', () => {
    const { editor, opened } = watched();
    const { head } = editor.view.state.selection.main;
    click(link(editor), 'click', { ctrlKey: true });
    click(link(editor), 'auxclick', { button: 1 });
    expect([cellWithCaret(editor), editor.view.state.selection.main.head]).toEqual([null, head]);
    click(link(editor), 'click');
    expect(opened).toEqual([['keeper.html', true], ['keeper.html', true], ['keeper.html', false]]);
    expect(at(editor)).toBe('1,0');
    click(tableCell(editor, 1, 1), 'click');
    expect([opened.length, at(editor)]).toEqual([3, '1,1']);
  });

  it('open from the keyboard in a locked cell, wherever the caret stands in it', () => {
    const { editor, opened } = watched();
    pressOn(tableCell(editor, 1, 1));
    press(inCell(editor), 'Tab', { shiftKey: true });
    press(inCell(editor), 'Enter', { ctrlKey: true });
    expect([at(editor), opened]).toEqual(['1,0', [['keeper.html', false]]]);
  });

  it('look as they do in the text, and only a safe one keeps its address', () => {
    const editor = mount('<body>\n<table><tr><td><a href="keeper.html">a</a></td><td><a href="gone.html">b</a></td><td><a href="javascript:alert(1)">c</a></td><td><a href="https://tide.example/">d</a></td></tr></table>\n</body>');
    const links = [...editor.view.dom.querySelectorAll('td .hne-link')].map((el) => [el.textContent, el.getAttribute('data-href'), el.classList.contains('hne-link-missing')]);
    expect(links).toEqual([['a', 'keeper.html', false], ['b', 'gone.html', true], ['c', null, false], ['d', 'https://tide.example/', false]]);
  });
});

describe('what a screen reader is told', () => {
  it('names the cell by its column and its row, as those now read', () => {
    const editor = mount(MIXED);
    pressOn(tableCell(editor, 2, 1));
    expect(named()).toBe('Signals, Tuesday');
    press(inCell(editor), 'Tab', { shiftKey: true });
    expect(named()).toBe('Day, row 3');
    editor.update(MIXED.replace('>Day<', '>Date<'));
    expect(named()).toBe('Date, row 3');
    pressOn(tableCell(editor, 0, 1));
    expect(named()).toBe('Heading of column 2');
  });

  it('is given real rows, cells and headings, and one text box in the caret\'s cell', () => {
    const editor = mount(MIXED);
    const table = editor.view.dom.querySelector('table')!;
    expect([table.rows.length, table.querySelectorAll('th').length, table.querySelectorAll('td').length]).toEqual([3, 2, 4]);
    expect(table.querySelectorAll('[role="textbox"]').length).toBe(0);
    pressOn(tableCell(editor, 0, 0));
    expect(table.querySelectorAll('[role="textbox"]').length).toBe(1);
    expect(editor.view.dom.querySelector('.hne-table-strip')!.getAttribute('role')).toBe('toolbar');
  });
});
