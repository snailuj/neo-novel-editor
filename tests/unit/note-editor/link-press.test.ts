import './kit.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteSigns } from '../../../src/hoard/marks/note-signs.ts';
import { noteWords } from '../../../src/hoard/marks/note-words.ts';
import type { EditorView } from '@codemirror/view';
import { host, mount, press } from './mount.ts';

// Rule: a link in a block shown whole can be reached and followed from the keyboard, and says it is a link.
test('links in a block shown whole take the focus, and those in a table\'s cells leave Tab to the cells', () => {
  const link = (words: string) => `<a href="Here.html">${words}</a>`;
  const { view } = mount(`<p>a</p>\n<div>${link('one')} and <a href="javascript:x()">none</a></div>\n<table>\n<tr><td>${link('two')}</td></tr>\n</table>`);
  const found = [...view.contentDOM.querySelectorAll<HTMLElement>('.hne-block .hne-link, .hne-table .hne-link')].map((el) => [el.textContent, el.tabIndex, el.getAttribute('role')]);
  assert.deepEqual(found, [['one', 0, 'link'], ['none', -1, null], ['two', -1, 'link']]);
});

// Rule: one press on a link opens it once, whichever part of the note draws it.
test('a press on a link opens it once: in a cell and in a block shown whole, by address and by name', () => {
  const opened: string[] = [];
  const words = noteWords({ chose: () => {}, toCard: () => false });
  const { view } = mount('<!doctype html>\n<title>Harbour</title>\n<body>\n<p>a</p>\n<div><a href="Boxed.html">one</a> and [[Quay|the quay]]</div>\n<table>\n<tr><td><a href="Cell.html">two</a></td><td>[[Named]]</td></tr>\n</table>\n</body>\n', {
    host: { ...host, openLink: (href) => opened.push(href), openName: (name) => opened.push(`name:${name}`) },
    extensions: [noteSigns('Harbour', () => {}), words.extension],
  });
  words.started(view);
  document.caretRangeFromPoint = () => null;
  const each = [...view.contentDOM.querySelectorAll('.hne-block .hne-link, .hne-table .hne-link')].map((link) => {
    opened.length = 0;
    for (const type of ['mousedown', 'mouseup', 'click']) link.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 }));
    return [link.textContent, ...opened];
  });
  assert.deepEqual(each, [['one', 'Boxed.html'], ['[[Quay|the quay]]', 'name:Quay'], ['two', 'Cell.html'], ['Named', 'name:Named']]);
});

// Rule: a comment goes on what was selected last, in a block shown whole or in the text.
test('words dragged over in a block shown whole are the selection until the text has another, whatever key or press makes it', () => {
  const doc = '<!doctype html>\n<title>Harbour</title>\n<body>\n<p>One two.</p>\n<div>Boxed words here.</div>\n<p>End.</p>\n</body>\n';
  const acts: [string, (view: EditorView) => void, string | null][] = [
    ['Ctrl+A', (view) => press({ view }, 'a', { ctrlKey: true }), null],
    ['Shift+ArrowLeft', (view) => press({ view }, 'ArrowLeft', { shiftKey: true }), null],
    ['Ctrl+C', (view) => press({ view }, 'c', { ctrlKey: true }), 'words'],
    ['Ctrl alone', (view) => press({ view }, 'Control', { ctrlKey: true }), 'words'],
  ];
  for (const [name, act, left] of acts) {
    const words = noteWords({ chose: () => {}, toCard: () => false });
    const { view } = mount(doc, { extensions: [noteSigns('Harbour', () => {}), words.extension] });
    words.started(view);
    const chosen = () => { const { from, to } = words.selected(view); return view.state.sliceDoc(from, to); };
    const box = view.contentDOM.querySelector('.hne-block > :last-child')!;
    document.caretRangeFromPoint = () => null;
    box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 1 }));
    const text = [...box.childNodes].at(-1)!;
    getSelection()!.setBaseAndExtent(text, 6, text, 11);
    window.dispatchEvent(new MouseEvent('mouseup'));
    assert.equal(chosen(), 'words');
    act(view);
    const { from, to } = view.state.selection.main;
    assert.equal(chosen(), left ?? view.state.sliceDoc(from, to), name);
    if (left === null) assert.notEqual(from, to, name);
  }
});
