import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { blobId } from '../../../src/store/sync/blob.ts';
import { inListsCase, isSynced, localPath, readFolders } from '../../../src/store/sync/paths.ts';

// Rule: the version the device computes for some bytes is the one git (and so the server) gives them.
test('blobId equals git hash-object for empty, text and binary bytes', () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'neo-blob-'));
  for (const bytes of [Buffer.alloc(0), Buffer.from('<p>Héllo</p>\n'), Buffer.from([0, 255, 10, 13, 0])]) {
    const file = path.join(dir, 'f');
    fs.writeFileSync(file, bytes);
    assert.equal(blobId(bytes), execFileSync('git', ['hash-object', file], { encoding: 'utf8' }).trim());
  }
});

// Rule: only library files travel; device-only files and anything outside the copy never do.
test('isSynced keeps library files and drops device-only and unsafe paths', () => {
  for (const p of ['library.json', 'book-a/chapters/c1.html', 'wiki/Page.html', '.neo/marks/x.json', 'book-a/notes.html.bak']) assert.ok(isSynced(p), p);
  for (const p of ['.neo-sync/state.json', '.git/HEAD', '_catalog.txt', 'Backups/x.zip', 'Exports/a.pdf', 'neo-errors.log', 'book-a/book.json.tmp', 'library.json.bak', 'book-a/book.json.bak',
    'book-a/.c1.html.icloud', '.Neo-Sync/journal.jsonl', 'backups/x.zip', 'EXPORTS/a.pdf', 'Neo-Errors.log', 'book-a/.DS_Store', '.making/book-a/book.json', '.Making/book-a/chapters/c1.html', '../x', 'a/../b', '/abs', 'a//b', 'a\\b', '', 'C:/x']) assert.ok(!isSynced(p), p);
});

test('localPath joins a synced path under the root and refuses anything else', () => {
  const root = path.join(tmpdir(), 'lib');
  assert.equal(localPath(root, 'book-a/chapters/c1.html'), path.join(root, 'book-a', 'chapters', 'c1.html'));
  assert.throws(() => localPath(root, '../x'), /\[store:bad_name\]/);
});

// Rule: with the server's list, a path travels exactly when the server would take it (server/folders.ts), and is still no device-only one.
test('isSynced follows the server\'s list as the server does: names at the top, in their exact case', () => {
  const list = readFolders(['library.json', 'book-*/', '.neo/', 'Unsaved/', 'Conflicts/', 'inbox/', 'lore/', 'INDEX.html']);
  for (const p of ['library.json', 'INDEX.html', 'lore/a.html', 'lore/deep/er/a.html', 'inbox/.hidden', 'book-a/book.json', 'book-/x', '.neo/marks/x.json', 'Unsaved/w.html']) assert.ok(isSynced(p, list), p);
  for (const p of ['private/a.html', 'lore', 'lore/', 'Lore/a.html', 'lore2/a.html', 'xlore/a.html', 'private/lore/a.html', 'index.html', 'INDEX.html/a', 'library.json.x', 'book-a', 'Book-a/x', 'mybook-a/x', '_meta/LOG.md', 'stray.html']) assert.ok(!isSynced(p, list), p);
  for (const p of ['lore/a.tmp', 'lore/../private/a.html', 'lore//a.html', 'book-a/book.json.bak']) assert.ok(!isSynced(p, list), p);
  assert.ok(!isSynced('Backups/x.zip', ['Backups/']), 'a list cannot send what is only this device\'s');
  // a note's comments, and what the app keeps for it, go with the note
  for (const p of ['.neo/marks/lore/a.html.json', '.neo/pages/lore/deep/a.html.json', '.neo/pages/renames.json', '.neo/book-a/chapters/c1.json']) assert.ok(isSynced(p, list), p);
  for (const p of ['.neo/marks/wiki/a.html.json', '.neo/pages/writing/deep/a.html.json']) assert.deepEqual([isSynced(p, list), isSynced(p)], [false, true], p);
  assert.ok(!isSynced('.neo/marks/lore/a.html.json', ['lore/']), 'and only where the server takes them');
});

// Rule: only capitals at the top change, to the list's own, and a file is never taken for a folder.
test('inListsCase gives a name at the top the list\'s capitals and leaves everything else as it is', () => {
  const list = ['book-*/', '.neo/', 'lore/', 'Unsaved/', 'INDEX.html'];
  for (const [p, as] of [['Lore/Deep/A.html', 'lore/Deep/A.html'], ['UNSAVED/w.html', 'Unsaved/w.html'], ['Book-Abc/Chapters/C1.html', 'book-Abc/Chapters/C1.html'], ['index.HTML', 'INDEX.html']]) assert.equal(inListsCase(p, list), as);
  for (const p of ['lore/A.html', 'Lore', 'Lore2/a.html', 'Index.html/a', 'Private/Lore/a.html', 'boo/k.html', 'book-abc/x']) assert.equal(inListsCase(p, list), p);
});

test('no list is no list, and one that cannot be read is an error, never everything', () => {
  assert.equal(readFolders(undefined), undefined);
  for (const bad of [null, [], '', 'lore/', {}, 7, true, [7], ['lore/', null], [''], ['/'], ['*/'], ['lo*re/'], ['lore/deep/'], ['/lore']]) assert.throws(() => readFolders(bad), /folders/, JSON.stringify(bad));
});
