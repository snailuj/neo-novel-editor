// Rules for a server given a list of names at the clone's top (--folders): it serves what is
// listed, and the app's own names, and nothing else, by exact name; a path that goes through
// a link is refused, since it could lead anywhere; and a refusal leaves the disk as it was.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../server/folders.ts';
import { createServer } from '../../../server/http.ts';
import { openTree } from '../../../server/tree.ts';
import { captureLog, openTestTree, refused, type Hoard } from './hoard.ts';
import { clientFor } from './support.ts';
import { LIST, seedVault, UNSERVED, vault, write } from './vault.ts';

test('a list serves what is below its folders, its files by exact name, and the app\'s own names', () => {
  const folders = listFolders(LIST);
  for (const p of [
    'inbox/a.html', 'lore/People/Ann.html', 'writing/x', 'INDEX.html',
    'library.json', 'book-fox-1/chapters/c1.html', '.neo/pages/lore/a.html.json', 'Unsaved/note.html',
    'Conflicts/note.html', 'Deleted Books/book-fox-1/chapters/c1.html',
  ]) assert.equal(folders.serves(p), true, p);
});

test('every folder the app itself writes to is served, whatever the list says', () => {
  // the names are written out here, so that a folder dropped from the code's own list is seen
  for (const list of [[], ['inbox'], ['Deleted Books'], LIST]) {
    for (const folder of ['.neo', 'Conflicts', 'Unsaved', 'Deleted Books']) {
      assert.equal(listFolders(list).serves(`${folder}/x.json`), true, `${folder} with ${list.join(',')}`);
    }
    for (const other of ['Deleted', 'deleted books', 'Deleted Books.old']) assert.equal(listFolders(list).serves(`${other}/x.json`), false, other);
  }
});

test('a list serves no other name, no case variant, no folder by itself and nothing below a listed file', () => {
  const folders = listFolders(LIST);
  for (const p of [
    '_meta/tool.py', '.claude/x', '_deprecated/old.html', 'secret.txt', 'wiki/a.html',
    'Inbox/a.html', 'INBOX/a.html', '_META/tool.py', 'index.html', 'INDEX.HTML', 'Library.json', 'Book-fox-1/book.json', 'unsaved/note.html', 'conflicts/note.html',
    'inbox', 'Conflicts', 'inbox/', 'book-fox-1', '.neo', 'INDEX.html/x', 'library.json/x', 'inboxes/a.html', 'lore.html', '',
  ]) assert.equal(folders.serves(p), false, p);
});

test('a list names itself in wire form, folders ending in a slash, sorted, the app\'s own among them', () => {
  assert.deepEqual(listFolders(['writing', 'INDEX.html', 'inbox']).names(),
    ['.neo/', 'Conflicts/', 'Deleted Books/', 'INDEX.html', 'Unsaved/', 'book-*/', 'inbox/', 'library.json', 'writing/']);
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
  assert.deepEqual(state.folders, ['.neo/', 'Conflicts/', 'Deleted Books/', 'INDEX.html', 'Unsaved/', 'book-*/', 'inbox/', 'library.json', 'lore/', 'projects/', 'sources/', 'writing/']);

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

test('a server that begins to serve one more of the app\'s own folders starts a new epoch and tells no device of a delete', async (t) => {
  const h = vault(t);
  write(h.repo, 'Deleted Books/book-0/book.json', '{"id":"book-0"}');
  const first = await opened(h, LIST);
  // the index as a server that did not serve Deleted Books saved it
  const file = path.join(h.state, 'state.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(saved.scope.includes('"Deleted Books/",'));
  saved.scope = saved.scope.replace('"Deleted Books/",', '');
  delete saved.entries['Deleted Books/book-0/book.json'];
  writeFileSync(file, JSON.stringify(saved));

  const now = await opened(h, LIST);
  assert.notEqual(now.epoch, first.epoch);
  assert.deepEqual(now.gone, []);
  assert.deepEqual(now.paths, first.paths);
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

  forget(); // the start above recorded it again
  const listed = await opened({ ...h, library: '' }, LIST);
  assert.notEqual(listed.epoch, first.epoch);
  assert.deepEqual(listed.gone, []);
});

test('an index of a list is saved in a format an older server sets aside, and one of a library folder in the format it reads', async (t) => {
  const h = { ...vault(t), library: 'library' };
  seedVault(path.join(h.repo, 'library'));
  const saved = () => JSON.parse(readFileSync(path.join(h.state, 'state.json'), 'utf8'));
  const one = await opened(h, null);
  assert.equal(saved().format, 1);
  const list = await opened({ ...h, library: '' }, LIST);
  assert.equal(saved().format, 2);
  assert.equal((await opened({ ...h, library: '' }, LIST)).epoch, list.epoch, 'which this server reads');
  const back = await opened(h, null);
  assert.equal(saved().format, 1);
  assert.notEqual(back.epoch, one.epoch);
  assert.deepEqual([back.gone, back.lines.some((l) => l.msg === 'state.corrupt')], [[], false]);
});

test('one start with nothing changed records what an older index was built for, so the next start over another folder reports no deletes', async (t) => {
  const h = { ...vault(t), library: 'library' };
  seedVault(path.join(h.repo, 'library'));
  write(h.repo, 'shelf/c.html', 'c');
  const first = await opened(h, null);
  const file = path.join(h.state, 'state.json');
  const { scope, ...old } = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(scope);
  writeFileSync(file, JSON.stringify(old));
  const same = await opened(h, null);
  assert.deepEqual([same.epoch, same.seq], [first.epoch, first.seq], 'the start that records it changes nothing else');
  const moved = await opened({ ...h, library: 'shelf' }, null);
  assert.notEqual(moved.epoch, first.epoch);
  assert.deepEqual([moved.paths, moved.gone], [['c.html'], []]);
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

/** Everything in the clone but git's own, so a test can say the disk is as it was. */
function onDisk(top: string, rel = ''): Record<string, string> {
  return Object.assign({}, ...readdirSync(path.join(top, rel), { withFileTypes: true }).filter((e) => e.name !== '.git').map((e) => {
    const p = rel === '' ? e.name : `${rel}/${e.name}`;
    if (e.isSymbolicLink()) return { [p]: `-> ${readlinkSync(path.join(top, p))}` };
    return e.isDirectory() ? { [`${p}/`]: '', ...onDisk(top, p) } : { [p]: readFileSync(path.join(top, p), 'utf8') };
  }));
}

/** A served tree as the server opens it, behind its HTTP API. */
async function serving(t: Parameters<typeof vault>[0], h: Hoard) {
  const tree = await openTree({ repo: h.repo, library: '', state: h.state, log: captureLog().log, folders: listFolders(LIST) });
  const server = createServer(tree, { log: () => {}, signIn: 'open-for-tests' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await tree.close(); });
  return { tree, client: clientFor(server) };
}

/** Links out of the served names: folders into _meta, a listed folder that is one, and one that leads nowhere. */
function links(top: string): void {
  symlinkSync(path.join(top, '_meta'), path.join(top, 'inbox', 'link'), 'junction');
  symlinkSync(path.join(top, '_meta'), path.join(top, 'writing'), 'junction');
  symlinkSync(path.join(top, 'gone'), path.join(top, 'inbox', 'dangling'), 'junction');
}

const REFUSED_PATHS = [
  ...Object.keys(UNSERVED), '_meta/new.py', 'new.txt', 'wiki/a.html',
  'Inbox/a.html', 'INBOX/a.html', '_META/tool.py',
  'inbox/link', 'inbox/link/tool.py', 'inbox/link/new.py', 'writing/tool.py', 'inbox/dangling', 'inbox/dangling/new.html',
];

test('every read, write, delete and move of a path that is not served is refused, and the disk is left as it was', async (t) => {
  const h = vault(t);
  links(h.repo);
  const { tree, client } = await serving(t, h);
  const before = onDisk(h.repo);
  const held = (await client.get('inbox/a.html')).headers.etag as string;
  const version = held.replaceAll('"', '');
  for (const p of REFUSED_PATHS) {
    const tries = {
      get: await client.get(p),
      create: await client.put(p, 'words', { 'If-None-Match': '*' }),
      update: await client.put(p, 'words', { 'If-Match': held }),
      delete: await client.del(p, version),
      from: await client.move(p, 'inbox/stolen.html', version),
      to: await client.move('inbox/a.html', p, version),
    };
    for (const [what, reply] of Object.entries(tries)) {
      assert.deepEqual([reply.status, reply.json?.code], [403, 'not_served'], `${what} ${p}`);
      assert.ok(reply.json.message.includes(p), `${what} ${p}: ${reply.json.message}`);
    }
  }
  assert.deepEqual(onDisk(h.repo), before);
  const named = tree.changes(0, 500).changes.map((c) => c.path);
  assert.deepEqual(named.filter((p) => REFUSED_PATHS.includes(p)), []);
});

test('the same requests are accepted for served paths, folders that are not there yet included', async (t) => {
  const h = vault(t);
  links(h.repo);
  const { client } = await serving(t, h);
  for (const p of ['inbox/new.html', 'inbox/deep/er/new.html', 'projects/first.html']) {
    const made = await client.put(p, 'words', { 'If-None-Match': '*' });
    assert.equal(made.status, 200, p);
    assert.equal((await client.get(p)).body.toString(), 'words', p);
    const changed = await client.put(p, 'more words', { 'If-Match': `"${made.json.version}"` });
    assert.equal(changed.status, 200, p);
    const moved = await client.move(p, 'lore/moved.html', changed.json.version);
    assert.equal(moved.status, 200, p);
    assert.equal(existsSync(path.join(h.repo, p)), false, p);
    assert.equal((await client.del('lore/moved.html', moved.json.version)).status, 200, p);
  }
});

test('a file that turns into a link is told to devices as gone, and no rescan reads through a link or an unserved name', async (t) => {
  const h = vault(t);
  links(h.repo);
  const { tree } = await serving(t, h);
  const seq = tree.currentSeq();
  rmSync(path.join(h.repo, 'inbox/a.html'));
  symlinkSync(path.join(h.repo, '_meta'), path.join(h.repo, 'inbox/a.html'), 'junction');
  write(h.repo, 'lore/new.html', 'new');
  const paths = ['inbox/a.html', 'inbox/link/tool.py', 'writing/tool.py', '_meta/tool.py', 'secret.txt', 'lore/new.html'];
  assert.equal(await tree.exclusive((held) => held.rescan(paths)), 2);
  assert.equal(await tree.rescan(paths), 0);
  assert.deepEqual(tree.changes(seq, 500).changes.map((c) => [c.path, c.version === null]), [['inbox/a.html', true], ['lore/new.html', false]]);
  assert.deepEqual(['_meta/tool.py', 'secret.txt', 'inbox/link/tool.py'].map((p) => tree.version(p)), [null, null, null]);
  assert.ok(tree.version('lore/b.html'));
});

test('a file that is a link to one outside the list is neither listed nor read', async (t) => {
  const h = vault(t);
  symlinkSync(path.join(h.repo, 'secret.txt'), path.join(h.repo, 'inbox/alias.html'));
  const { tree, client } = await serving(t, h);
  assert.equal(await tree.rescan(['inbox/alias.html']), 0);
  assert.equal(tree.version('inbox/alias.html'), null);
  assert.equal((await client.get('inbox/alias.html')).status, 403);
});

test('a path that climbs out of a listed folder by itself is refused before the disk is looked at', async (t) => {
  const { tree } = await serving(t, vault(t));
  const climbs = 'inbox/../_meta/tool.py';
  for (const call of [tree.read(climbs), tree.put(climbs, Buffer.from('x'), {}), tree.remove(climbs, 'v'), tree.move(climbs, 'inbox/b.html', 'v'), tree.move('inbox/a.html', climbs, 'v')]) {
    await refused(call, 'bad_path', 400);
  }
  assert.equal((await tree.read('inbox/a.html')).bytes.toString(), '<p>a</p>', 'the twin: a path that stays is read');
});
