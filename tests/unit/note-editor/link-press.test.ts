import './kit.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mount } from './mount.ts';

// Rule: a link in a block shown whole can be reached and followed from the keyboard, and says it is a link.
test('links in a block shown whole take the focus, and those in a table\'s cells leave Tab to the cells', () => {
  const link = (words: string) => `<a href="Here.html">${words}</a>`;
  const { view } = mount(`<p>a</p>\n<div>${link('one')} and <a href="javascript:x()">none</a></div>\n<table>\n<tr><td>${link('two')}</td></tr>\n</table>`);
  const found = [...view.contentDOM.querySelectorAll<HTMLElement>('.hne-block .hne-link, .hne-table .hne-link')].map((el) => [el.textContent, el.tabIndex, el.getAttribute('role')]);
  assert.deepEqual(found, [['one', 0, 'link'], ['none', -1, null], ['two', -1, null]]);
});
