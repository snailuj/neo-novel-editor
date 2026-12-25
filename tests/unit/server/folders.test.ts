// Rules for a server given a list of names at the clone's top (--folders): it serves what is
// listed, and the app's own names, and nothing else, by exact name; a path that goes through
// a link is refused, since it could lead anywhere; and a refusal leaves the disk as it was.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../server/folders.ts';
import { openTree } from '../../../server/tree.ts';
import { captureLog, openTestTree, type Hoard } from './hoard.ts';
import { LIST, seedVault, vault, write } from './vault.ts';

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

test('the tree of a list holds the served files only, and never lists, cleans or logs what is not served', async (t) => {
  const h = vault(t);
  // debris of a crash: the server's to remove at the top and in a served folder, nowhere else
  for (const rel of ['.neo-tmp-top', 'inbox/.neo-tmp-in', '_meta/.neo-tmp-keep', '.claude/.neo-tmp-keep']) write(h.repo, rel, 'half');
  // a file where a listed folder would be, and a folder where a listed file would be
  write(h.repo, 'sources', 'a file, not the folder');
  write(h.repo, 'NOTES.html/inner.html', 'a folder, not the file');
  symlinkSync(path.join(h.repo, '_meta'), path.join(h.repo, 'writing'), 'junction');
  const { lines, log } = captureLog();
  const tree = await openTree({ repo: h.repo, library: '', state: h.state, log, folders: listFolders([...LIST, 'NOTES.html']) });
  t.after(() => tree.close());

  assert.deepEqual(tree.changes(0, 500).changes.map((c) => c.path).sort(),
    ['.neo/pages/lore/b.json', 'INDEX.html', 'book-1/book.json', 'inbox/a.html', 'library.json', 'lore/b.html']);
  assert.equal(existsSync(path.join(h.repo, '.neo-tmp-top')), false, 'the top\'s own debris is removed');
  assert.equal(existsSync(path.join(h.repo, 'inbox/.neo-tmp-in')), false);
  assert.equal(existsSync(path.join(h.repo, '_meta/.neo-tmp-keep')), true);
  assert.equal(existsSync(path.join(h.repo, '.claude/.neo-tmp-keep')), true);
  assert.deepEqual(lines.filter((l) => /_meta|\.claude|_deprecated|secret|NOTES|sources/.test(JSON.stringify(l))), [], 'unserved names are not logged');
  assert.ok(lines.some((l) => l.msg === 'reconcile.skip_special' && l.path === 'writing'), 'a listed folder that is a link is skipped with a word');
});

test('the state of a list names it and no library folder; the state of one folder is as it was', async (t) => {
  const h = vault(t);
  const tree = await openTree({ repo: h.repo, library: '', state: h.state, log: captureLog().log, folders: listFolders(LIST) });
  t.after(() => tree.close());
  const state = await tree.state();
  assert.equal(state.library, '');
  assert.deepEqual(state.folders, ['.neo/', 'INDEX.html', 'Unsaved/', 'book-*/', 'inbox/', 'library.json', 'lore/', 'projects/', 'sources/', 'writing/']);

  const one = { ...vault(t), library: 'library' };
  seedVault(path.join(one.repo, 'library'));
  const old = await openTestTree(one);
  t.after(() => old.tree.close());
  assert.deepEqual(Object.keys(await old.tree.state()), ['epoch', 'seq', 'head', 'library', 'serverTime']);
  assert.equal((await old.tree.state()).library, 'library/');
});

/** Opens the tree, gives what a device sees of it, and closes it. */
async function opened(h: Hoard, list: string[] | null) {
  const { lines, log } = captureLog();
  const tree = await openTree({ repo: h.repo, library: h.library, state: h.state, log, ...(list ? { folders: listFolders(list) } : {}) });
  const { changes, epoch, seq } = tree.changes(0, 500);
  await tree.close();
  return { epoch, seq, changes, gone: changes.filter((c) => c.version === null).map((c) => c.path), paths: changes.map((c) => c.path).sort(), lines };
}

test('taking a name off the list starts a new epoch, so a device never reads it as a delete', async (t) => {
  const h = vault(t);
  const first = await opened(h, LIST);
  assert.ok(first.paths.includes('lore/b.html'), 'the baseline holds the folder about to be taken off');

  rmSync(path.join(h.repo, 'inbox/a.html'));
  const same = await opened(h, [...LIST].reverse());
  assert.equal(same.epoch, first.epoch, 'the same list in another order is the same list');
  assert.deepEqual(same.gone, ['inbox/a.html'], 'and a file that went while the server was down is a delete');

  const shorter = await opened(h, LIST.filter((n) => n !== 'lore'));
  assert.notEqual(shorter.epoch, first.epoch);
  assert.deepEqual(shorter.gone, []);
  assert.equal(shorter.paths.some((p) => p.startsWith('lore/')), false);
  assert.equal(shorter.seq, shorter.paths.length, 'the new index counts from nothing');
  assert.ok(shorter.lines.some((l) => l.msg === 'state.folders_changed'));
});

test('an index saved before the list was recorded is one folder\'s: kept while one folder is served, replaced for a list', async (t) => {
  const h = { ...vault(t), library: 'library' };
  seedVault(path.join(h.repo, 'library'));
  const first = await opened(h, null);
  const file = path.join(h.state, 'state.json');
  const forget = () => {
    const { scope, ...saved } = JSON.parse(readFileSync(file, 'utf8'));
    assert.ok(scope, 'the index records what it was built for');
    writeFileSync(file, JSON.stringify(saved));
  };
  forget();
  const kept = await opened(h, null);
  assert.equal(kept.epoch, first.epoch);
  assert.equal(kept.lines.some((l) => l.msg === 'state.folders_changed'), false);

  const listed = await opened({ ...h, library: '' }, LIST);
  assert.notEqual(listed.epoch, first.epoch);
  assert.deepEqual(listed.gone, []);
});

test('another library folder is another index', async (t) => {
  const h = { ...vault(t), library: 'library' };
  seedVault(path.join(h.repo, 'library'));
  write(h.repo, 'shelf/c.html', 'c');
  const first = await opened(h, null);
  const moved = await opened({ ...h, library: 'shelf' }, null);
  assert.notEqual(moved.epoch, first.epoch);
  assert.deepEqual([moved.paths, moved.gone], [['c.html'], []]);
});
