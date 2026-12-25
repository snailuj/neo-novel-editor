// Rules for a server given a list of names at the clone's top (--folders): it serves what is
// listed, and the app's own names, and nothing else, by exact name; a path that goes through
// a link is refused, since it could lead anywhere; and a refusal leaves the disk as it was.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listFolders } from '../../../server/folders.ts';

const LIST = ['inbox', 'lore', 'projects', 'sources', 'writing', 'INDEX.html'];

test('a list serves what is below its folders, its files by exact name, and the app\'s own names', () => {
  const folders = listFolders(LIST);
  for (const p of [
    'inbox/a.html', 'lore/People/Ann.html', 'writing/x', 'INDEX.html',
    'library.json', 'book-fox-1/chapters/c1.html', '.neo/pages/lore/a.html.json', 'Unsaved/note.html',
  ]) assert.equal(folders.serves(p), true, p);
});

test('a list serves no other name, no case variant, no folder by itself and nothing below a listed file', () => {
  const folders = listFolders(LIST);
  for (const p of [
    '_meta/tool.py', '.claude/x', '_deprecated/old.html', 'secret.txt', 'wiki/a.html',
    'Inbox/a.html', 'INBOX/a.html', '_META/tool.py', 'index.html', 'INDEX.HTML', 'Library.json', 'Book-fox-1/book.json', 'unsaved/note.html',
    'inbox', 'inbox/', 'book-fox-1', '.neo', 'INDEX.html/x', 'library.json/x', 'inboxes/a.html', 'lore.html', '',
  ]) assert.equal(folders.serves(p), false, p);
});

test('a list names itself in wire form, folders ending in a slash, sorted, the app\'s own among them', () => {
  assert.deepEqual(listFolders(['writing', 'INDEX.html', 'inbox']).names(),
    ['.neo/', 'INDEX.html', 'Unsaved/', 'book-*/', 'inbox/', 'library.json', 'writing/']);
});
