// Rule: a library opened on a list of names never takes an unserved file into a commit, a
// feed entry or an answer of its history, while git itself still keeps the whole clone.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../server/folders.ts';
import { createServer } from '../../../server/http.ts';
import { commits, git, openWithHistory, pushFrom, syncHoard } from './history-support.ts';
import { refused, tempHoard, type Hoard } from './hoard.ts';
import { clientFor } from './support.ts';
import { LIST, UNSERVED, vault, write } from './vault.ts';

type T = Parameters<typeof openWithHistory>[0];

const folders = () => listFolders(LIST);
const seedAll = (top: string) => { git(top, 'add', '-A'); git(top, 'commit', '-q', '-m', 'seed'); };
const status = (top: string) => git(top, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).sort();

async function http(t: { after(fn: () => unknown): void }, tree: Parameters<typeof createServer>[0]) {
  const server = createServer(tree, { log: () => {}, signIn: 'open-for-tests' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  return clientFor(server);
}

/** A vault cloned from a bare remote, with a second clone for another writer. */
function syncVault(t: T): Hoard & { remote: string; other: string } {
  const h = syncHoard(t);
  pushFrom(h.other, { ...UNSERVED, 'inbox/a.html': '<p>a</p>', 'inbox/old.bak': 'v1', 'lore/b.html': '<p>b</p>' }, 'a vault');
  git(h.repo, 'pull', '-q', 'origin', 'main');
  return { ...h, library: '' };
}

test('the idle commit of a served vault takes a note captured into a folder the clone did not have yet, and leaves unserved changes as they were', async (t) => {
  const h = vault(t);
  rmSync(path.join(h.repo, 'inbox'), { recursive: true });
  seedAll(h.repo);
  write(h.repo, '_meta/tool.py', 'print(2)\n');
  write(h.repo, '.claude/new', 'untracked');
  write(h.repo, 'secret.txt', 'changed');
  const unserved = [' M _meta/tool.py', ' M secret.txt', '?? .claude/new'];
  const l = await openWithHistory(t, h, { folders: folders() });
  assert.deepEqual([commits(h.repo).length, status(h.repo), existsSync(path.join(h.repo, 'inbox'))], [1, unserved, false], 'the baseline');
  const client = await http(t, l.tree);

  const put = await client.put('inbox/Milk.html', '<p>milk</p>', { 'If-None-Match': '*' });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  await l.time.advance(60_000);
  await l.history.drained();

  const made = commits(h.repo);
  assert.deepEqual([made.length, made[0].checkpoint, made[0].files], [2, 'idle', ['inbox/Milk.html']]);
  assert.deepEqual(status(h.repo), unserved);
});

test('a pull that changes served and unserved files updates both on disk through git, and the feed names only the served one', async (t) => {
  const h = syncVault(t);
  const l = await openWithHistory(t, h, { folders: folders(), syncSeconds: 300 });
  const { seq } = await l.tree.state();
  pushFrom(h.other, { '_meta/tool.py': 'print(2)\n', '_deprecated/new.html': '<p>gone</p>', 'inbox/a.html': '<p>a, again</p>' });

  const synced = await l.sync.runOnce();
  assert.equal(synced.state, 'ok', synced.message);
  assert.deepEqual(l.tree.changes(seq, 500).changes.map((c) => c.path), ['inbox/a.html']);
  assert.equal(readFileSync(path.join(h.repo, '_meta', 'tool.py'), 'utf8'), 'print(2)\n');
  assert.equal(readFileSync(path.join(h.repo, '_deprecated', 'new.html'), 'utf8'), '<p>gone</p>');
});

test('a pull that brings links to an unserved page, a new one and one in a served page\'s place, tells devices of neither and only that the page is gone', async (t) => {
  const h = syncVault(t);
  // git for Windows writes a link as a file holding its target unless it is told to make links
  for (const clone of [h.repo, h.other]) git(clone, 'config', 'core.symlinks', 'true');
  pushFrom(h.other, { '_meta/secret.html': '<p>secret</p>' });
  git(h.repo, 'pull', '-q', 'origin', 'main');
  const l = await openWithHistory(t, h, { folders: folders(), syncSeconds: 300 });
  const client = await http(t, l.tree);
  const { seq } = await l.tree.state();
  rmSync(path.join(h.other, 'lore/b.html'));
  for (const at of ['inbox/link.html', 'lore/b.html']) symlinkSync('../_meta/secret.html', path.join(h.other, at));
  symlinkSync('../_meta', path.join(h.other, 'inbox/folder'));
  seedAll(h.other);
  pushFrom(h.other, { 'inbox/plain.html': '<p>plain</p>' });

  const synced = await l.sync.runOnce();
  assert.equal(synced.state, 'ok', synced.message);
  assert.equal(readFileSync(path.join(h.repo, 'inbox/link.html'), 'utf8'), '<p>secret</p>', 'the link is there, and leads to the page');
  assert.deepEqual(l.tree.changes(seq, 500).changes.map((c) => [c.path, c.version === null]), [['lore/b.html', true], ['inbox/plain.html', false]]);
  for (const at of ['inbox/link.html', 'lore/b.html', 'inbox/folder/secret.html']) assert.equal((await client.get(at)).json.code, 'not_served', at);
});

test('a tracked page with a pipe in its place stops the pull and the push, and the state names it, until it is a file again', { skip: process.platform === 'win32' }, async (t) => {
  const h = syncVault(t);
  const l = await openWithHistory(t, h, { folders: folders(), syncSeconds: 300 });
  assert.equal((await l.sync.runOnce()).state, 'ok', 'the baseline');
  rmSync(path.join(h.repo, 'lore/b.html'));
  execFileSync('mkfifo', [path.join(h.repo, 'lore/b.html')]);
  await l.sync.runOnce();
  const told = async () => ((await l.tree.state()).history as { sync: { state: string; message: string } }).sync;
  const { state, message } = await told();
  assert.equal(state, 'error');
  assert.match(message, /has a pipe, a folder or a link in its place, must be a file the server can read again\): lore\/b\.html$/);
  rmSync(path.join(h.repo, 'lore/b.html'));
  write(h.repo, 'lore/b.html', '<p>again</p>');
  await l.sync.runOnce();
  assert.equal((await told()).state, 'ok');
});

test('a blocked pull of a served vault says which changed files are ignored and held back, each with its own cure, and one that meets a changed unserved file says how many', async (t) => {
  const h = syncVault(t);
  const l = await openWithHistory(t, h, { folders: folders(), syncSeconds: 300 });
  assert.equal((await l.sync.runOnce()).state, 'ok', 'the baseline');
  write(h.repo, 'secret.txt', 'changed');
  write(h.repo, 'inbox/old.bak', 'v2');
  write(h.repo, 'lore/b.html', '<p>a librarian edit the gate refused</p>');
  const commit = l.history.commit;
  l.history.commit = async () => null;

  const blocked = await l.sync.runOnce();
  assert.equal(blocked.state, 'error');
  const parts = blocked.message.split('; ');
  assert.equal(parts.length, 2, blocked.message);
  const named = { 'inbox/old.bak': /git rm --cached inbox\/old\.bak/, 'lore/b.html': /held back from history/ };
  for (const [file, bucket] of Object.entries(named)) {
    assert.deepEqual(parts.filter((part) => part.includes(file)).map((part) => bucket.test(part)), [true], `${file} in ${blocked.message}`);
  }
  assert.doesNotMatch(blocked.message, /secret/);

  l.history.commit = commit;
  git(h.repo, 'checkout', '--', 'inbox/old.bak');
  pushFrom(h.other, { 'secret.txt': 'theirs' });
  const met = await l.sync.runOnce();
  assert.equal(met.state, 'error');
  assert.match(met.message, /^files the server does not commit .*: 1 file the server does not serve, named in its log$/);
});

test('the history of a served vault blames a served page, and neither blames nor shows a file the list does not serve', async (t) => {
  const h = vault(t);
  write(h.repo, 'wiki/x.html', '<p>unlisted</p>\n');
  seedAll(h.repo);
  const l = await openWithHistory(t, h, { folders: folders() });
  const head = (await l.history.head())!;

  assert.deepEqual((await l.history.blame({ page: 'lore/b.html' })).map((line) => line.who), ['author']);
  assert.equal(await l.history.show(head, 'lore/b.html'), '<p>b</p>');
  await refused(l.history.blame({ page: 'wiki/x.html' }), 'not_served', 403);
  assert.equal(await l.history.show(head, 'wiki/x.html'), null);
  assert.equal(await l.history.show(head, 'secret.txt'), null);
});

test('the history of a served vault holds a deleted book where it went, though the list never named that folder', async (t) => {
  const h = vault(t);
  write(h.repo, 'book-1/chapters/c1.html', '<p>The lamps were lit.</p>');
  seedAll(h.repo);
  const l = await openWithHistory(t, h, { folders: folders() });
  const client = await http(t, l.tree);
  for (const name of ['chapters/c1.html', 'book.json']) {
    const moved = await client.move(`book-1/${name}`, `Deleted Books/book-1/${name}`, l.tree.version(`book-1/${name}`)!);
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
  }
  await l.time.advance(60_000);
  await l.history.drained();

  assert.deepEqual(status(h.repo), [], 'nothing is left uncommitted');
  assert.equal(git(h.repo, 'show', 'HEAD:Deleted Books/book-1/chapters/c1.html'), '<p>The lamps were lit.</p>');
  assert.deepEqual(git(h.repo, 'ls-tree', '-r', '--name-only', 'HEAD', '--', 'book-1', 'Deleted Books').split('\n').filter(Boolean), ['Deleted Books/book-1/book.json', 'Deleted Books/book-1/chapters/c1.html']);
});

test('a list is refused over a repo folder that is not the top of its clone, since the names are the top\'s', async (t) => {
  const h = vault(t);
  seedAll(h.repo);
  const below = { ...h, repo: path.join(h.repo, 'lore') };
  await assert.rejects(openWithHistory(t, below, { folders: folders() }), /--folders needs --repo to be the top of its clone/);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: h.repo, encoding: 'utf8' }), '');
});

test('a list does not open over a clone whose top holds a served name in another spelling, whichever name it is, and says both', async (t) => {
  // [what the clone holds, the served name it would be taken for, the list]
  const cases: [string, string, string[]?][] = [
    ['lore/b.html', 'Lore', ['Lore', 'inbox']], ['index.html', 'INDEX.html'], ['LORE/x.html', 'lore'],
    ['unsaved/mine.html', 'Unsaved'], ['conflicts/x.html', 'Conflicts'], ['Library.json', 'library.json'], ['.NEO/x.json', '.neo'],
    ['Book-1/book.json', 'book-*'], ['cafe\u0301/x.html', 'caf\u00e9', ['caf\u00e9']],
  ];
  for (const [held, served, list] of cases) {
    const h = tempHoard(t, '');
    write(h.repo, held, 'mine');
    seedAll(h.repo);
    const error = await openWithHistory(t, h, { folders: listFolders(list ?? LIST) }).then(() => null, (e: Error) => e);
    const top = held.split('/')[0]!;
    assert.ok(error, held);
    assert.ok(error.message.includes(JSON.stringify(top)) && error.message.includes(JSON.stringify(served)), `${held}: ${error.message}`);
    assert.match(error.message, /rename it/i, held);
    assert.equal(readFileSync(path.join(h.repo, held), 'utf8'), 'mine');
  }
});

test('a list opens when the clone spells every served name as it is served, with near names and a file no book could be beside them', async (t) => {
  const h = vault(t);
  for (const near of ['Lores/x.html', 'book.html', 'Book-list.md', 'Unsaved/note.html']) write(h.repo, near, 'near');
  seedAll(h.repo);
  const { tree } = await openWithHistory(t, h, { folders: folders() });
  assert.ok(tree.version('Unsaved/note.html'));
  assert.ok(tree.version('book-1/book.json'));
});

test('a list opens with a warning for each name it was given that is missing or is of the other kind, and for no name of the app\'s own', async (t) => {
  const h = tempHoard(t, '');
  write(h.repo, 'inbox/a.html', 'a');
  write(h.repo, 'INDEX.html', 'i');
  write(h.repo, 'NOTES.html/inner.html', 'a folder');
  write(h.repo, 'sources', 'a file');
  seedAll(h.repo);
  const { lines } = await openWithHistory(t, h, { folders: listFolders(['inbox', 'INDEX.html', 'NOTES.html', 'sources', 'typo', 'typo.html']) });
  const warned = lines.filter((l) => l.level === 'warn' && l.msg.startsWith('folders.'));
  assert.deepEqual(warned.map((l) => [l.msg, l.name]), [
    ['folders.wrong_kind', 'NOTES.html'], ['folders.wrong_kind', 'sources'], ['folders.missing', 'typo.html'], ['folders.missing', 'typo'],
  ]);
});

test('a file that may not be read stops neither the start nor a commit, and no device is told that it is gone or new', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const h = vault(t);
  seedAll(h.repo);
  const first = await openWithHistory(t, h, { folders: folders() });
  const { seq } = await first.tree.state();
  const known = first.tree.version('lore/b.html');
  assert.ok(known, 'the baseline: the devices know it');
  await first.close();
  write(h.repo, 'inbox/locked.html', '<p>locked</p>');
  for (const rel of ['lore/b.html', 'inbox/locked.html']) chmodSync(path.join(h.repo, rel), 0);
  write(h.repo, 'inbox/new.html', '<p>new</p>');

  const l = await openWithHistory(t, h, { folders: folders() });
  assert.deepEqual(l.tree.changes(seq, 500).changes.map((c) => c.path), ['inbox/new.html']);
  assert.equal(l.tree.version('lore/b.html'), known);
  assert.deepEqual(commits(h.repo)[0].files, ['inbox/new.html']);
  assert.deepEqual(l.lines.filter((line) => line.msg.startsWith('reconcile.unreadable')).map((line) => line.paths), [['inbox/locked.html', 'lore/b.html']]);
});
