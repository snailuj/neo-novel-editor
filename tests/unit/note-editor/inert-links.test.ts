import './kit.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { NoteHost } from '../../../src/note-editor/host.ts';
import { renderInert } from '../../../src/note-editor/render.ts';

// Rule: a link in a piece shown whole says where it leads and whether that is there, unless it leads where no press may follow.
const host: NoteHost = { resourceUrl: () => null, linkExists: (href) => href === 'Here.html', openLink: () => {}, noteNamed: (title) => ({ title, href: `${title}.html` }), noteAt: () => null, openName: () => {}, suggestNotes: () => [] };
const linkIn = (href: string) => {
  const span = renderInert(document, `<table><tr><td><a href="${href}">words</a></td></tr></table>`, host).querySelector('.hne-link')!;
  return { words: span.textContent, to: span.getAttribute('data-href'), missing: span.classList.contains('hne-link-missing') };
};

test('a link in a table has its address, and one to no note is marked', () => {
  assert.deepEqual(linkIn('Here.html'), { words: 'words', to: 'Here.html', missing: false });
  assert.deepEqual(linkIn('Gone.html'), { words: 'words', to: 'Gone.html', missing: true });
  assert.deepEqual(linkIn('https://example.com/'), { words: 'words', to: 'https://example.com/', missing: false });
});

test('one that would run something has no address to follow', () => {
  assert.deepEqual(linkIn('javascript:alert(1)'), { words: 'words', to: null, missing: false });
});
