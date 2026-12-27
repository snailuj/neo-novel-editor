import './kit.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteSigns } from '../../../src/hoard/marks/note-signs.ts';
import { noteWords } from '../../../src/hoard/marks/note-words.ts';
import { host, mount } from './mount.ts';

// Rule: a link in a block shown whole can be reached and followed from the keyboard, and says it is a link.
test('links in a block shown whole take the focus, and those in a table\'s cells leave Tab to the cells', () => {
  const link = (words: string) => `<a href="Here.html">${words}</a>`;
  const { view } = mount(`<p>a</p>\n<div>${link('one')} and <a href="javascript:x()">none</a></div>\n<table>\n<tr><td>${link('two')}</td></tr>\n</table>`);
  const found = [...view.contentDOM.querySelectorAll<HTMLElement>('.hne-block .hne-link, .hne-table .hne-link')].map((el) => [el.textContent, el.tabIndex, el.getAttribute('role')]);
  assert.deepEqual(found, [['one', 0, 'link'], ['none', -1, null], ['two', -1, null]]);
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
