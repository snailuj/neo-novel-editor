// Rule: in a table the librarian fills in, a draft status is a button where the page has one to
// give, and is never typed into; what stands under a caret there, and what a key or a press does,
// is the page's. Every other cell, and every table that waits for a ruling, is as it was.
import { describe, expect, it } from './kit.ts';
import { cellWithCaret, host, mount, pressOn, select, tableCell, type } from './mount.ts';
import { holdsUndo } from '../../../src/note-editor/held-undo.ts';
import { statusCells, type StatusCells } from '../../../src/note-editor/status-cell.ts';
import { trusted } from '../../../src/note-editor/state.ts';

const row = (name: string, status: string) => `<tr><td><a href="${name}.html">${name}</a></td><td>${status}</td><td>2026-11-02</td></tr>`;
const note = (rows: string[], { columns = '[page, draft_status, modified]', stamp = '0123abcd' } = {}) => `<body>
<p>Above.</p>
<!-- hoard-table
where: {project: self}
columns: ${columns}
-->

<table>
<thead>
<tr><th>Page</th><th>Draft status</th><th>Modified</th></tr>
</thead>
<tbody>
${rows.join('\n')}
</tbody>
</table>
<!-- /hoard-table ${stamp} -->
<p>Below.</p>
</body>
`;
const HUB = note([row('Ebb', 'updraft'), row('Weir', ''), row('Gone', 'pantsing')]);

function withStatuses(doc = HUB, readOnly = false) {
  const asked: string[] = [];
  const page: StatusCells = {
    look: (cell, words) => {
      const name = /href="([^"]*)\.html"/.exec(cell)?.[1] ?? '';
      return { id: name, label: `Draft status of ${name}, ${words || 'none'}`, odd: words === 'half done' ? 'not on the list' : '', fixed: name === 'Gone' ? 'It leads to no note.' : '' };
    },
    press: (_view, button) => { asked.push(button.dataset['page']!); },
    foot: (_state, { where }, rows) => `${rows} of ${JSON.stringify(where)}`,
  };
  const editor = mount(doc, { host, readOnly, extensions: [statusCells.of(page)] });
  return { editor, asked };
}
const buttonAt = (editor: Parameters<typeof tableCell>[0], at: number) => tableCell(editor, at, 1).querySelector('button')!;

describe('a draft status in a filled-in table', () => {
  it('is a button that says whose it is, what it is, and what is odd about it', () => {
    const { editor } = withStatuses(note([row('Ebb', 'updraft'), row('Weir', ''), row('Gone', 'half done')]));
    const [ebb, weir, gone] = [1, 2, 3].map((at) => buttonAt(editor, at));
    expect([ebb!.getAttribute('aria-label'), ebb!.textContent, ebb!.getAttribute('aria-haspopup')]).toEqual(['Draft status of Ebb, updraft', 'updraft▾', 'listbox']);
    expect(weir!.textContent).toBe('▾');
    // one that cannot be changed says so, and shows no way in
    expect([gone!.textContent, gone!.getAttribute('aria-disabled'), gone!.getAttribute('aria-haspopup'), gone!.title]).toEqual(['half done not on the list', 'true', null, 'It leads to no note.']);
    expect(tableCell(editor, 1, 2).querySelector('button')).toBeNull();
    expect(editor.view.dom.querySelector('.hne-table-foot')!.textContent).toBe('3 of {"project":"self"}');
  });

  it('takes the caret and the keyboard, and no typing; a press and Enter ask the page, and a letter or a key held down does nothing', () => {
    const { editor, asked } = withStatuses();
    pressOn(buttonAt(editor, 1));
    expect(cellWithCaret(editor)).toBe(tableCell(editor, 1, 1));
    expect(document.activeElement).toBe(buttonAt(editor, 1));
    buttonAt(editor, 1).click();
    expect(asked).toEqual(['Ebb']);
    const key = (name: string, repeat = false) => {
      const event = new KeyboardEvent('keydown', { key: name, repeat, bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(event);
      return event.defaultPrevented;
    };
    // the browser makes a press of these two
    expect([key('Enter'), key(' ')]).toEqual([false, false]);
    expect(key('r')).toBe(true);
    expect([key('Enter', true), key(' ', true)]).toEqual([true, true]);
    expect(asked).toEqual(['Ebb']);
    key('Delete');
    key('Backspace');
    expect(editor.getDoc()).toBe(HUB);
    // the arrows and Tab go on through the table
    key('ArrowDown');
    expect(document.activeElement).toBe(buttonAt(editor, 2));
    key('Tab');
    expect(cellWithCaret(editor)).toBe(tableCell(editor, 2, 2));
  });

  it('keeps its button, and the keyboard on it, as its word changes', () => {
    const { editor } = withStatuses();
    pressOn(buttonAt(editor, 1));
    const was = buttonAt(editor, 1);
    const at = editor.getDoc().indexOf('updraft');
    editor.view.dispatch({ changes: { from: at, to: at + 7, insert: 'revised' }, annotations: trusted.of(true) });
    expect(buttonAt(editor, 1)).toBe(was);
    expect([was.textContent, was.getAttribute('aria-label')]).toEqual(['revised▾', 'Draft status of Ebb, revised']);
    expect(document.activeElement).toBe(was);
    // a row that shows another note now is that note's
    editor.update(editor.getDoc().replaceAll('Weir', 'Neap'));
    expect(buttonAt(editor, 2).dataset['page']).toBe('Neap');
  });

  it('is pressed in a note that is only read', () => {
    const { editor, asked } = withStatuses(HUB, true);
    pressOn(buttonAt(editor, 1));
    buttonAt(editor, 1).click();
    expect(asked).toEqual(['Ebb']);
    expect(buttonAt(editor, 1).tabIndex).toBe(0);
    editor.setReadOnly(false);
    expect(buttonAt(editor, 1).tabIndex).toBe(-1);
  });

  it('is typed into as ever where the page gives none, or the table is not an ordinary one', () => {
    const plain = mount(HUB);
    expect(buttonAt(plain, 1)).toBeNull();
    for (const [what, doc] of [
      ['waits for a ruling', note([row('Ebb', 'updraft')], { stamp: '0123abcd pending' })],
      ['has no names to go by', note([row('Ebb', 'updraft')], { columns: '[setting, draft_status, modified]' })],
      ['has another number of columns', note([row('Ebb', 'updraft')], { columns: '[page, draft_status]' })],
      ['has it under no heading of its own', note([row('Ebb', 'updraft')], { columns: '[page, stage, modified]' })],
      ['holds more than words', note([row('Ebb', '<b>updraft</b>')])],
    ] as const) {
      const { editor } = withStatuses(doc);
      expect([what, buttonAt(editor, 1)]).toEqual([what, null]);
    }
  });
});

describe('an undo that has to wait', () => {
  it('is kept from the note while the page holds it, and goes through when it does not', () => {
    let held = true;
    const asked: boolean[] = [];
    const editor = mount(HUB, { extensions: [holdsUndo.of((tr) => { asked.push(tr.isUserEvent('undo')); return held ? 'waits' : null; })] });
    select(editor, HUB.indexOf('Above.'));
    type(editor, 'x');
    const typed = editor.getDoc();
    editor.run('undo');
    expect(editor.getDoc()).toBe(typed);
    held = false;
    editor.run('undo');
    expect(editor.getDoc()).toBe(HUB);
    held = true;
    editor.run('redo');
    expect(editor.getDoc()).toBe(HUB);
    // typing is not asked about
    expect(asked).toEqual([true, true, false]);
  });

  it('that the page lets go late leaves the caret in the words it is in, and one that is only the note\'s goes back to its place', () => {
    let says: 'caret stays' | null = 'caret stays';
    const editor = mount(HUB, { extensions: [holdsUndo.of(() => says)] });
    const caret = () => editor.view.state.selection.main.head;
    const typed = () => {
      select(editor, HUB.indexOf('Above.'));
      type(editor, 'x');
      select(editor, editor.getDoc().indexOf('Below.') + 3);
    };
    typed();
    editor.run('undo');
    expect([editor.getDoc(), caret()]).toEqual([HUB, HUB.indexOf('Below.') + 3]);
    editor.run('redo');
    expect(caret()).toBe(HUB.indexOf('Below.') + 4);
    editor.run('undo');
    says = null;
    typed();
    editor.run('undo');
    expect([editor.getDoc(), caret()]).toEqual([HUB, HUB.indexOf('Above.')]);
  });
});
