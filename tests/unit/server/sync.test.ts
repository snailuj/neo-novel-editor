// Rule: a sync cycle never leaves the library in a state a client could misread. What it
// pulls is raised through the tree like any change, its own commits reach the remote, a
// conflict never puts markers on disk, and every outcome is reported
// once and on /v1/state. What follows a conflict the server can settle is in settle.test.ts.
import assert from 'node:assert/strict';
import childProcess, { type ExecFileOptions } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { GitError } from '../../../server/history/runner.ts';
import { createServer } from '../../../server/http.ts';
import { commits, git, longAgo, NEW, openWithHistory, pushFrom, syncHoard } from './history-support.ts';
import { refused } from './hoard.ts';
import { clientFor } from './support.ts';
import { until, within } from './wait.ts';

const lib = (h: { repo: string }, rel: string) => path.join(h.repo, 'library', rel);
const remoteFiles = (h: { remote: string }) => git(h.remote, 'log', 'main', '--format=', '--name-only').split('\n').filter(Boolean).sort();
const SYNC = { syncSeconds: 300 };
/** The sync's next move writes one file, stops, and cannot be undone, until the returned function is called. */
function stick(h: { repo: string }, l: Lib, atMove = () => {}): () => void {
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = (cwd, args, options) => {
    if (args[0] === 'checkout-index') return Promise.reject(new GitError('exit', args, { exitCode: 1, stderr: 'the file is locked' }));
    if (args[0] !== 'merge') return run(cwd, args, options);
    atMove();
    writeFileSync(lib(h, 'wiki/shared.html'), 'shared, ot');
    return Promise.reject(new GitError('exit', args, { exitCode: 1, stderr: 'unable to create file' }));
  };
  return () => { l.history.git.run = run; };
}
type Lib = Awaited<ReturnType<typeof openWithHistory>>;
/** Runs `then` once, just before the next fetch: after the cycle's commit, before its pull. */
function whenFetching(l: Lib, then: () => void): void {
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = (cwd, args, options) => {
    if (args[0] === 'fetch') { l.history.git.run = run; then(); }
    return run(cwd, args, options);
  };
}
/** The other clone puts a folder where the server is editing a file: a clash the server cannot settle (settle.test.ts has those it can). */
const FOLDER_IN_THE_WAY = { 'library/wiki/shared.html': null, 'library/wiki/shared.html/inside.html': 'inside' };

test('a cycle commits what is waiting, pulls what another clone pushed so the tree raises its seq, and pushes the server\'s own commits', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const seqAtOpen = (await l.tree.state()).seq;
  await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });
  pushFrom(h.other, { 'library/wiki/theirs.html': 'theirs', 'library/wiki/shared.html': 'shared v2', 'outside.md': 'not the library' });
  const seqBefore = (await l.tree.state()).seq;

  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);

  const delta = l.tree.changes(seqBefore, 500);
  assert.deepEqual(delta.changes.map((c) => c.path).sort(), ['wiki/shared.html', 'wiki/theirs.html']);
  assert.ok(delta.seq > seqBefore);
  assert.equal((await l.tree.read('wiki/theirs.html')).bytes.toString(), 'theirs');
  assert.equal((await l.tree.read('wiki/shared.html')).bytes.toString(), 'shared v2');
  assert.equal(seqAtOpen < seqBefore, true);

  assert.deepEqual(remoteFiles(h), ['README.md', 'library/wiki/mine.html', 'library/wiki/shared.html', 'library/wiki/shared.html', 'library/wiki/theirs.html', 'outside.md']);
  assert.equal(git(h.remote, 'rev-parse', 'main').trim(), git(h.repo, 'rev-parse', 'HEAD').trim(), 'the remote holds exactly the server\'s HEAD');
  assert.equal(l.history.lastCommit(), git(h.repo, 'rev-parse', 'HEAD').trim());
  const sync = commits(h.repo).find((c) => c.checkpoint === 'sync');
  assert.deepEqual(sync?.devices, ['tablet'], 'the commit made before the pull names the device that wrote');
  assert.equal(git(h.repo, 'status', '--porcelain').trim(), '');
});

test('a path another clone deleted is raised as a delete', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const seq = (await l.tree.state()).seq;
  pushFrom(h.other, { 'library/wiki/shared.html': null });
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.deepEqual(l.tree.changes(seq, 500).changes, [{ path: 'wiki/shared.html', version: null }]);
});

test('a conflict that cannot be settled begins no rebase, writes nothing, keeps the server\'s own commit, and is logged once however many cycles it repeats', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const shared = await l.tree.read('wiki/shared.html');
  await l.tree.put('wiki/shared.html', Buffer.from('shared, server edit'), { ifMatch: shared.version, device: 'tablet' });
  pushFrom(h.other, FOLDER_IN_THE_WAY);
  const seq = (await l.tree.state()).seq;

  const first = await l.sync.runOnce();
  assert.equal(first.state, 'conflict');
  assert.match(first.message, /shared\.html/);
  assert.equal(readFileSync(lib(h, 'wiki/shared.html'), 'utf8'), 'shared, server edit');
  assert.equal(existsSync(path.join(h.repo, '.git', 'rebase-merge')), false);
  assert.equal(existsSync(path.join(h.repo, '.git', 'rebase-apply')), false);
  assert.equal(git(h.repo, 'status', '--porcelain').trim(), '');
  assert.equal((await l.tree.state()).seq, seq, 'a conflict changes nothing the clients see');
  assert.equal(git(h.repo, 'log', '-1', '--format=%s').trim(), 'Writing, before a sync with the remote');

  await l.sync.runOnce();
  await l.sync.runOnce();
  assert.equal(l.lines.filter((x) => x.level === 'error' && x.msg === 'sync.conflict').length, 1);

  const server = createServer(l.tree, { log: () => {}, signIn: 'open-for-tests' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const state = (await clientFor(server).call('GET', '/v1/state')).json;
  assert.equal(state.history.sync.state, 'conflict');
  assert.match(state.history.sync.message, /shared\.html/);
  assert.match(state.history.sync.at, /^\d{4}-\d\d-\d\dT/);
});

test('after a conflict that cannot be settled, the next cycle goes through once the remote has moved on', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const shared = await l.tree.read('wiki/shared.html');
  await l.tree.put('wiki/shared.html', Buffer.from('shared, server edit'), { ifMatch: shared.version, device: 'tablet' });
  pushFrom(h.other, FOLDER_IN_THE_WAY);
  assert.equal((await l.sync.runOnce()).state, 'conflict');
  // The other writer takes the server's version, as a person resolving the clash would.
  git(h.other, 'fetch', '-q', 'origin');
  pushFrom(h.other, { 'library/wiki/shared.html/inside.html': null }, 'the folder goes');
  rmSync(path.join(h.other, 'library/wiki/shared.html'), { recursive: true, force: true });
  pushFrom(h.other, { 'library/wiki/shared.html': 'shared, server edit' }, 'resolved');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(git(h.remote, 'rev-parse', 'main').trim(), git(h.repo, 'rev-parse', 'HEAD').trim());
});

test('a rebase left in progress skips the cycle with a warning, and the next cycle runs once it is gone', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });
  const marker = path.join(h.repo, '.git', 'rebase-merge');
  mkdirSync(marker);
  const skipped = await l.sync.runOnce();
  assert.equal(skipped.state, 'rebase_in_progress');
  assert.ok(l.lines.some((x) => x.level === 'warn' && x.msg.startsWith('sync.skipped') && /rebase/.test(x.msg)));
  assert.equal(git(h.remote, 'log', 'main', '--format=%s').trim(), 'seed', 'nothing was committed or pushed');
  assert.equal(commits(h.repo).some((c) => c.checkpoint === 'sync'), false);

  rmSync(marker, { recursive: true });
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.ok(remoteFiles(h).includes('library/wiki/mine.html'));
});

test('a rejected push is logged and reported, and the next cycle retries it', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const hook = path.join(h.remote, 'hooks', 'pre-receive');
  const flag = path.join(h.root, 'reject');
  writeFileSync(flag, '');
  writeFileSync(hook, `#!/bin/sh\nif [ -e "${flag.replace(/\\/g, '/')}" ]; then echo "refused by the test" >&2; exit 1; fi\n`);
  chmodSync(hook, 0o755);
  await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });

  const rejected = await l.sync.runOnce();
  assert.equal(rejected.state, 'error');
  assert.match(rejected.message, /refused by the test|rejected|declined/);
  assert.equal(l.lines.filter((x) => x.level === 'error' && x.msg === 'sync.failed').length, 1);
  await l.sync.runOnce();
  assert.equal(l.lines.filter((x) => x.level === 'error' && x.msg === 'sync.failed').length, 1, 'the same failure is logged once');

  rmSync(flag);
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.ok(remoteFiles(h).includes('library/wiki/mine.html'));
});

test('a cycle asked for while another runs is skipped with a warning, and does not run twice', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });
  const first = l.sync.runOnce();
  const second = l.sync.runOnce();
  await Promise.all([first, second]);
  assert.ok(l.lines.some((x) => x.level === 'warn' && x.msg.startsWith('sync.skipped') && /still running/.test(x.msg)));
  assert.equal(l.lines.filter((x) => x.msg === 'sync.cycle').length, 1);
});

test('the timer runs a cycle every sync period and not before', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });
  await l.time.advance(299_000);
  assert.equal(l.lines.some((x) => x.msg === 'sync.cycle'), false);
  await l.time.advance(1_000);
  await l.sync.settled();
  assert.equal(l.lines.filter((x) => x.msg === 'sync.cycle').length, 1);
  assert.ok(remoteFiles(h).includes('library/wiki/mine.html'));
  await l.time.advance(300_000);
  await l.sync.settled();
  assert.equal(l.lines.filter((x) => x.msg === 'sync.cycle').length, 2);
});

test('a clone with no origin has the sync off, says so once, and reports off', async (t) => {
  const { tempHoard } = await import('./hoard.ts');
  const h = tempHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  assert.equal(l.sync.status().state, 'off');
  assert.equal((await l.sync.runOnce()).state, 'off');
  assert.equal(l.lines.filter((x) => x.msg.startsWith('sync.off')).length, 1);
  assert.equal(l.time.pending(), 0, 'no timer is armed');
});

test('a sync period of 0 turns the sync off even with an origin', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, { syncSeconds: 0 });
  assert.equal(l.sync.status().state, 'off');
  assert.equal(git(h.remote, 'log', 'main', '--format=%s').trim(), 'seed');
});

test('the push runs after the tree is released, so clients read and write while it is on the wire', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const entered = path.join(h.root, 'push-entered');
  const release = path.join(h.root, 'push-release');
  const hook = path.join(h.remote, 'hooks', 'pre-receive');
  const slash = (p: string) => p.replace(/\\/g, '/');
  writeFileSync(hook, `#!/bin/sh\ntouch "${slash(entered)}"\nwhile [ ! -e "${slash(release)}" ]; do sleep 0.05; done\n`);
  chmodSync(hook, 0o755);
  await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });

  const cycle = l.sync.runOnce();
  try {
    await until(() => existsSync(entered), 'the push at the remote');
    // The hook holds the push until the end of this block, so a read or a write that waits for it
    // never comes. (The server gives up a push after 120 s, so these waits must stay shorter.)
    assert.equal((await within(l.tree.read('wiki/mine.html'), 'a read while the push runs')).bytes.toString(), 'mine');
    await within(l.tree.put('wiki/during.html', Buffer.from('during'), { ...NEW, device: 'tablet' }), 'a write while the push runs');
  } finally {
    // Released and seen out whatever the outcome: clearing up takes the release file away, and the
    // push would then hold the test for the server's 120 s.
    writeFileSync(release, '');
    await cycle.catch(() => {});
  }
  assert.equal((await cycle).state, 'ok');
  assert.ok(remoteFiles(h).includes('library/wiki/mine.html'));
});

test('a tracked file with changes outside the library stops a pull that changes it too, with an error that counts it and a log line that names it, leaves it untouched, and the library is still committed', async (t) => {
  const h = syncHoard(t);
  const notes = Array.from({ length: 12 }, (_, i) => `note-${String(i).padStart(2, '0')}.md`);
  const all = (text: string) => Object.fromEntries(notes.map((note) => [note, text]));
  pushFrom(h.other, all('v1'));
  const l = await openWithHistory(t, h, SYNC);
  assert.equal((await l.sync.runOnce()).state, 'ok', 'the baseline');
  writeFileSync(path.join(h.repo, 'README.md'), 'edited by hand');
  await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });
  pushFrom(h.other, { 'library/wiki/theirs.html': 'theirs', 'README.md': 'theirs' });

  const blocked = await l.sync.runOnce();
  assert.equal(blocked.state, 'error');
  assert.match(blocked.message, /: 1 file the server does not serve, named in its log$/);
  const logged = () => l.lines.filter((x) => x.level === 'error' && x.msg === 'sync.failed').map((x) => String(x.message));
  assert.match(logged()[0]!, /README\.md/);
  assert.equal(readFileSync(path.join(h.repo, 'README.md'), 'utf8'), 'edited by hand');
  assert.deepEqual(git(h.repo, 'status', '--porcelain').trim(), 'M README.md');
  assert.ok(commits(h.repo).some((c) => c.files.includes('library/wiki/mine.html')), 'the library write is committed');
  assert.equal(existsSync(lib(h, 'wiki/theirs.html')), false, 'nothing was pulled');
  await l.sync.runOnce();
  assert.equal(l.lines.filter((x) => x.level === 'error' && x.msg === 'sync.failed').length, 1, 'logged once while the files stay the same');

  // Many such files: the log names ten, and the count of the rest.
  for (const note of notes) writeFileSync(path.join(h.repo, note), 'v2');
  pushFrom(h.other, all('theirs'));
  const many = await l.sync.runOnce();
  assert.equal(many.state, 'error');
  assert.match(many.message, /: 13 files the server does not serve, named in its log$/);
  assert.equal((logged()[1]!.match(/note-\d\d\.md|README\.md/g) ?? []).length, 10);
  assert.match(logged()[1]!, /3 more/);
  assert.equal(l.lines.filter((x) => x.level === 'error' && x.msg === 'sync.failed').length, 2, 'a changed list is logged again');

  git(h.repo, 'checkout', '--', '.');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(readFileSync(lib(h, 'wiki/theirs.html'), 'utf8'), 'theirs');
});

test('a rename another clone pushed is raised as the old path gone and the new one live, with the same version', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const { version } = await l.tree.read('wiki/shared.html');
  const seq = (await l.tree.state()).seq;
  pushFrom(h.other, { 'library/wiki/shared.html': null, 'library/places/shared.html': 'shared v1' });
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.deepEqual(l.tree.changes(seq, 500).changes, [{ path: 'wiki/shared.html', version: null }, { path: 'places/shared.html', version }]);
});

test('the marker is in the state folder exactly while the sync writes the library, whether it moves to the remote\'s commit or to a merge', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const marker = l.history.pullMarker;
  assert.equal(path.dirname(marker), path.resolve(h.state));
  const seen: string[] = [];
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = (cwd, args, options) => {
    if (['fetch', 'merge', 'push'].includes(args[0])) seen.push(`${args[0]} ${existsSync(marker)}`);
    return run(cwd, args, options);
  };
  pushFrom(h.other, { 'library/wiki/theirs.html': 'theirs' });
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(existsSync(marker), false, 'removed after a fast-forward');

  const shared = await l.tree.read('wiki/shared.html');
  await l.tree.put('wiki/shared.html', Buffer.from('shared, server edit'), { ifMatch: shared.version, device: 'tablet' });
  pushFrom(h.other, { 'library/wiki/shared.html': 'shared, other edit' });
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(existsSync(marker), false, 'removed after a merge');
  const cycle = ['fetch false', 'merge true', 'push false'];
  assert.deepEqual(seen, [...cycle, ...cycle], 'present only while files are written');
});

test('a tracked library file the history ignores stops the pull with its own error that says to untrack it, and the sync goes on once it is, over a changed file outside the library', async (t) => {
  const h = syncHoard(t);
  pushFrom(h.other, { 'library/wiki/old.bak': 'v1' });
  const l = await openWithHistory(t, h, SYNC);
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(readFileSync(lib(h, 'wiki/old.bak'), 'utf8'), 'v1', 'the baseline: the ignored file is tracked and pulled');
  writeFileSync(lib(h, 'wiki/old.bak'), 'v2');
  writeFileSync(path.join(h.repo, 'README.md'), 'edited by hand');

  const blocked = await l.sync.runOnce();
  assert.equal(blocked.state, 'error');
  assert.match(blocked.message, /git rm --cached library\/wiki\/old\.bak/);
  assert.doesNotMatch(blocked.message, /README|the server does not/, 'a file outside the library is no part of it');

  git(h.repo, 'rm', '-q', '--cached', 'library/wiki/old.bak');
  git(h.repo, 'commit', '-q', '-m', 'untrack the backup');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(readFileSync(lib(h, 'wiki/old.bak'), 'utf8'), 'v2', 'the file itself is left alone');
  assert.equal(git(h.repo, 'status', '--porcelain', '--untracked-files=no').trim(), 'M README.md');
});

test('while a sync that could not be undone holds the library, put, delete and move answer 503 rebase_in_progress, even one queued behind the cycle, and change neither disk nor index; once it is undone they are accepted', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const { version } = await l.tree.read('wiki/shared.html');
  pushFrom(h.other, { 'library/wiki/shared.html': 'shared, other edit' });
  // A write that arrives while the cycle holds the tree waits in the queue, then meets the hold.
  // It is started in the test's own context, as a device's request would be: one started from inside
  // the hold is the holder's own write and runs at once.
  const outside = AsyncLocalStorage.snapshot();
  let queued: Promise<unknown> | null = null;
  const free = stick(h, l, () => { queued = outside(() => l.tree.put('wiki/queued.html', Buffer.from('queued'), NEW)); });
  const seq = (await l.tree.state()).seq;

  const stuck = await l.sync.runOnce();
  assert.equal(stuck.state, 'rebase_in_progress');
  assert.match(stuck.message, /library reads and writes are refused/, 'the message names both holds');
  const onDisk = readFileSync(lib(h, 'wiki/shared.html'), 'utf8');
  assert.equal(onDisk, 'shared, ot', 'the baseline: a half-written file is on disk');
  assert.ok(queued, 'the baseline: a put was queued while the cycle held the tree');
  await refused(queued!, 'rebase_in_progress', 503);
  await refused(l.tree.put('wiki/new.html', Buffer.from('new'), NEW), 'rebase_in_progress', 503);
  await refused(l.tree.put('wiki/shared.html', Buffer.from('over'), { ifMatch: version }), 'rebase_in_progress', 503);
  await refused(l.tree.remove('wiki/shared.html', version), 'rebase_in_progress', 503);
  await refused(l.tree.move('wiki/shared.html', 'wiki/moved.html', version), 'rebase_in_progress', 503);

  const server = createServer(l.tree, { log: () => {}, signIn: 'open-for-tests' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const client = clientFor(server);
  for (const reply of [
    await client.put('wiki/new.html', 'new', { 'If-None-Match': '*' }),
    await client.del('wiki/shared.html', version),
    await client.move('wiki/shared.html', 'wiki/moved.html', version),
  ]) assert.deepEqual([reply.status, reply.json.code], [503, 'rebase_in_progress']);

  assert.equal(readFileSync(lib(h, 'wiki/shared.html'), 'utf8'), onDisk, 'the file on disk is untouched');
  for (const rel of ['wiki/queued.html', 'wiki/new.html', 'wiki/moved.html']) assert.equal(existsSync(lib(h, rel)), false, rel);
  assert.equal((await l.tree.state()).seq, seq);
  assert.deepEqual(l.tree.changes(seq, 500).changes, [], 'the index is unchanged');

  free();
  longAgo(h);
  assert.equal((await l.sync.runOnce()).state, 'ok');
  const moved = await l.tree.move('wiki/shared.html', 'wiki/moved.html', l.tree.version('wiki/shared.html')!);
  await l.tree.remove('wiki/moved.html', moved.version);
  const put = await client.put('wiki/new.html', 'new', { 'If-None-Match': '*' });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  assert.equal(readFileSync(lib(h, 'wiki/new.html'), 'utf8'), 'new');
});

test('a pull blocked by changed tracked files tells each in its own bucket: an ignored library file is told to untrack, a library file the history held back is told to fix and commit or revert, and an outside file that nothing pulled meets is not told; none is touched', async (t) => {
  const h = syncHoard(t);
  pushFrom(h.other, { 'library/wiki/old.bak': 'v1' });
  const l = await openWithHistory(t, h, SYNC);
  assert.equal((await l.sync.runOnce()).state, 'ok');
  writeFileSync(lib(h, 'wiki/old.bak'), 'v2');
  writeFileSync(lib(h, 'wiki/shared.html'), 'a librarian edit the gate refused');
  writeFileSync(path.join(h.repo, 'README.md'), 'edited by hand');
  // As the gate does with a refused librarian edit: the sync's commit leaves the file out.
  l.history.commit = async () => null;
  const status = git(h.repo, 'status', '--porcelain');
  for (const rel of ['library/wiki/old.bak', 'library/wiki/shared.html', 'README.md']) assert.match(status, new RegExp(` ${rel.replace(/\./g, '\\.')}$`, 'm'), `the baseline: ${rel} is changed`);

  const blocked = await l.sync.runOnce();
  assert.equal(blocked.state, 'error');
  const parts = blocked.message.split('; ');
  assert.equal(parts.length, 2, blocked.message);
  const bucket = (pattern: RegExp) => {
    const found = parts.filter((part) => pattern.test(part));
    assert.equal(found.length, 1, `${pattern} in ${blocked.message}`);
    return found[0];
  };
  const untrack = bucket(/git rm --cached/);
  const held = bucket(/held back from history/);
  assert.match(held, /librarian edit the gate refused/);
  assert.match(held, /fixed and committed or reverted/);
  assert.match(held, /cannot be read, or has a pipe, a folder or a link in its place/);
  const named = { 'library/wiki/old.bak': untrack, 'library/wiki/shared.html': held };
  for (const [file, home] of Object.entries(named)) {
    for (const part of parts) assert.equal(part.includes(file), part === home, `${file} is named only in its own bucket: ${part}`);
  }

  assert.equal(readFileSync(lib(h, 'wiki/old.bak'), 'utf8'), 'v2');
  assert.equal(readFileSync(lib(h, 'wiki/shared.html'), 'utf8'), 'a librarian edit the gate refused');
  assert.equal(readFileSync(path.join(h.repo, 'README.md'), 'utf8'), 'edited by hand');
  assert.equal(git(h.repo, 'status', '--porcelain'), status, 'nothing was staged, committed or reverted');
});

test('while a person\'s stopped rebase holds the library, a rebase check that fails keeps the hold and is logged, and only a check that finds no rebase lifts it', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  mkdirSync(path.join(h.repo, '.git', 'rebase-merge'));
  assert.equal((await l.sync.runOnce()).state, 'rebase_in_progress', 'the baseline: a person\'s rebase is stopped');
  const run = l.history.git.run.bind(l.history.git);

  l.history.git.run = (cwd, args, options) => (args[0] === 'rev-parse' && args[1] === '--git-path' ? Promise.reject(new Error('rev-parse timed out')) : run(cwd, args, options));
  assert.equal((await l.sync.runOnce()).state, 'rebase_in_progress', 'a failed check keeps the hold');
  assert.ok(l.lines.some((x) => x.level === 'error' && /rev-parse timed out/.test(JSON.stringify(x))), 'the failed check is logged');
  await refused(l.tree.put('wiki/new.html', Buffer.from('new'), NEW), 'rebase_in_progress', 503);
  assert.equal(existsSync(lib(h, 'wiki/new.html')), false);

  l.history.git.run = run;
  rmSync(path.join(h.repo, '.git', 'rebase-merge'), { recursive: true });
  assert.equal((await l.sync.runOnce()).state, 'ok', 'a clean check lifts the hold');
  await l.tree.put('wiki/new.html', Buffer.from('new'), NEW);
  assert.equal(readFileSync(lib(h, 'wiki/new.html'), 'utf8'), 'new');
});

test('every git the server starts may write paths longer than Windows takes by default, since the folder the clone is in can be deep already', async (t) => {
  const h = syncHoard(t);
  const started: string[][] = [];
  for (const way of ['execFile', 'spawn'] as const) {
    const real = childProcess[way] as (...args: unknown[]) => unknown;
    t.mock.method(childProcess, way, (command: string, args: string[], ...rest: unknown[]) => { if (command === 'git') started.push([way, ...args]); return real(command, args, ...rest); });
  }
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const l = await openWithHistory(t, h, SYNC);
  await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });
  pushFrom(h.other, { 'library/wiki/theirs.html': 'theirs' });
  assert.equal((await l.sync.runOnce()).state, 'ok');
  for (const word of ['hash-object', 'add', 'commit', 'fetch', 'merge', 'push']) assert.ok(started.some((args) => args.includes(word)), `the baseline: ${word} was run`);
  assert.deepEqual(new Set(started.map(([way]) => way)), new Set(['execFile', 'spawn']), 'the baseline: by both ways the server starts git');
  assert.deepEqual(started.filter((args) => args[args.indexOf('core.longpaths=true') - 1] !== '-c'), []);
});

/** Has the server's git give this as its version, and be this machine's git for the rest. Not by a script on the PATH: Windows starts only a real git.exe. The returned function counts how often it was asked. */
function gitSays(t: TestContext, version: string): () => number {
  const real = childProcess.execFile;
  let asked = 0;
  t.mock.method(childProcess, 'execFile', (command: string, args: string[], options: ExecFileOptions, done: (err: Error | null, stdout: string, stderr: string) => void) => {
    if (command !== 'git' || args.at(-1) !== 'version') return real(command, args, options, done as never);
    asked += 1;
    setImmediate(done, null, `git version ${version}\n`, '');
    return undefined;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return () => asked;
}

for (const [version, enough] of [['2.42.9', false], ['1.99.0', false], ['of my own', false], ['2.43.0.windows.1', true], ['3.0.1', true]] as const) {
  test(`git ${version} is ${enough ? 'new enough: the sync runs' : 'too old for the sync: the state is error, naming it and the one needed, and the library still serves and commits'}`, async (t) => {
    const h = syncHoard(t);
    const asked = gitSays(t, version);
    const l = await openWithHistory(t, h, SYNC);
    assert.equal(asked(), 1, 'the baseline: the server asked, and was told this version');
    pushFrom(h.other, { 'library/wiki/theirs.html': 'theirs' });
    const status = await l.sync.runOnce();
    assert.equal(existsSync(lib(h, 'wiki/theirs.html')), enough);
    assert.equal(status.state, enough ? 'ok' : 'error');
    if (enough) return;
    assert.ok(status.message.includes(version) && status.message.includes('2.43'), status.message);
    assert.equal(l.lines.filter((x) => x.msg === 'sync.git_too_old').length, 1);
    await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });
    await l.time.advance(300_000);
    await l.history.drained();
    assert.equal((await l.tree.read('wiki/mine.html')).bytes.toString(), 'mine');
    assert.deepEqual(commits(h.repo)[0].files, ['library/wiki/mine.html']);
    assert.equal(git(h.remote, 'log', '-1', '--format=%s', 'main').trim(), 'from another clone', 'nothing is pushed');
  });
}

test('a remote with no such branch yet has nothing to bring in, and the push creates it', async (t) => {
  const h = syncHoard(t);
  git(h.repo, 'checkout', '-q', '-b', 'tablet');
  const l = await openWithHistory(t, h, SYNC);
  await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });
  assert.throws(() => git(h.remote, 'rev-parse', '--verify', '-q', 'tablet'), 'the baseline: no such branch');
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);
  assert.equal(git(h.remote, 'rev-parse', 'tablet'), git(h.repo, 'rev-parse', 'HEAD'));
  assert.equal((await l.sync.runOnce()).state, 'ok');
});

// A force-push that takes back a commit the server already has. The server cannot tell it from
// one it is ahead of, so what it holds goes out again: no words are lost, and none are withdrawn.
for (const [how, state] of [['withdrawn', 'ok'], ['withdrawn and written on', 'ok'], ['begun afresh', 'conflict']] as const) {
  test(`a remote whose last commit was ${how} by a force-push gives the state ${state}, and the server keeps every page it had`, async (t) => {
    const h = syncHoard(t);
    const l = await openWithHistory(t, h, SYNC);
    pushFrom(h.other, { 'library/wiki/withdrawn.html': 'withdrawn' });
    assert.equal((await l.sync.runOnce()).state, 'ok');
    await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });
    if (how === 'begun afresh') git(h.other, 'checkout', '-q', '--orphan', 'afresh');
    else git(h.other, 'reset', '-q', '--hard', 'HEAD~1');
    if (how !== 'withdrawn') {
      writeFileSync(path.join(h.other, 'library/wiki/theirs.html'), 'theirs');
      git(h.other, 'add', '-A');
      git(h.other, 'commit', '-q', '-m', 'instead');
    }
    git(h.other, 'push', '-q', '--force', 'origin', 'HEAD:main');
    const theirs = git(h.remote, 'rev-parse', 'main');

    const status = await l.sync.runOnce();
    assert.equal(status.state, state, status.message);
    for (const [page, text] of [['withdrawn', 'withdrawn'], ['mine', 'mine']]) assert.equal((await l.tree.read(`wiki/${page}.html`)).bytes.toString(), text);
    assert.equal(existsSync(lib(h, 'wiki/theirs.html')), how === 'withdrawn and written on');
    assert.equal(git(h.remote, 'rev-parse', 'main'), state === 'ok' ? git(h.repo, 'rev-parse', 'HEAD') : theirs);
    assert.equal(git(h.repo, 'status', '--porcelain'), '');
  });
}

// Rule: after any cycle, whatever becomes of its pull, what the clients are told is what was on
// the disk when the cycle looked, whether git ever saw the change or not.
const raised = (l: { tree: { changes(since: number, limit: number): { changes: { path: string; version: string | null }[] } } }, seq: number) => l.tree.changes(seq, 500).changes.map((c) => c.path);

test('an outside edit is raised at the next cycle, whether that cycle\'s own commit, an idle commit or a commit made by hand took it up, and a cycle that finds none raises nothing', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const takenUp = {
    sync: async () => {},
    idle: async () => {
      await l.tree.put('wiki/other.html', Buffer.from('a save'), { ...NEW, device: 'tablet' });
      await l.time.advance(60_000);
      await l.history.drained();
    },
    hand: async () => { git(h.repo, 'commit', '-qam', 'by hand'); },
  };
  for (const [who, commit] of Object.entries(takenUp)) {
    writeFileSync(lib(h, 'wiki/shared.html'), `edited, ${who}`);
    await commit();
    assert.equal(git(h.repo, 'status', '--porcelain').trim() === '', who !== 'sync', `the baseline: ${who} has committed the edit, or nothing has`);
    const seq = l.tree.currentSeq();
    assert.equal((await l.sync.runOnce()).state, 'ok');
    assert.deepEqual(raised(l, seq), ['wiki/shared.html'], who);
    assert.equal((await l.tree.read('wiki/shared.html')).bytes.toString(), `edited, ${who}`);
    const after = l.tree.currentSeq();
    assert.equal((await l.sync.runOnce()).state, 'ok');
    assert.equal(l.tree.currentSeq(), after, 'the twin: a quiet cycle raises nothing');
  }
});

test('an outside edit is raised by the cycle whose pull conflicts, and by one whose pull fails', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  writeFileSync(lib(h, 'wiki/shared.html'), 'edited by hand');
  pushFrom(h.other, FOLDER_IN_THE_WAY);
  const seq = l.tree.currentSeq();
  assert.equal((await l.sync.runOnce()).state, 'conflict');
  assert.deepEqual(raised(l, seq), ['wiki/shared.html']);
  git(h.repo, 'remote', 'set-url', 'origin', path.join(h.root, 'nowhere.git'));
  writeFileSync(lib(h, 'wiki/more.html'), 'made by hand');
  const before = l.tree.currentSeq();
  assert.equal((await l.sync.runOnce()).state, 'error');
  assert.deepEqual(raised(l, before), ['wiki/more.html']);
});

test('an outside edit put back by hand before the next cycle is raised when a client had been told of it, though the two commits cancel out', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  assert.equal((await l.sync.runOnce()).state, 'ok');
  writeFileSync(lib(h, 'wiki/shared.html'), 'edited by hand');
  await l.tree.read('wiki/shared.html');
  git(h.repo, 'commit', '-qam', 'by hand');
  writeFileSync(lib(h, 'wiki/shared.html'), 'shared v1');
  git(h.repo, 'commit', '-qam', 'put back');
  const seq = l.tree.currentSeq();
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.deepEqual(raised(l, seq), ['wiki/shared.html']);
});

test('commits undone by hand are compared too: a file that a reset took out of the history and off the disk is raised as gone', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, { ...SYNC });
  await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });
  git(h.repo, 'remote', 'set-url', '--push', 'origin', path.join(h.root, 'nowhere.git'));
  assert.equal((await l.sync.runOnce()).state, 'error', 'the baseline: the commit is made and not pushed');
  git(h.repo, 'reset', '-q', '--hard', 'HEAD~1');
  assert.equal(existsSync(lib(h, 'wiki/mine.html')), false);
  const seq = l.tree.currentSeq();
  await l.sync.runOnce();
  assert.deepEqual(l.tree.changes(seq, 500).changes, [{ path: 'wiki/mine.html', version: null }]);
});

test('a compare that fails fails the cycle, and the next cycle does it again', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  writeFileSync(lib(h, 'wiki/shared.html'), 'edited by hand');
  const seq = l.tree.currentSeq();
  const { exclusive } = l.tree;
  t.mock.method(l.tree, 'exclusive', (job: Parameters<typeof exclusive>[0]) => exclusive((held) => job({ ...held, rescan: async () => { throw new Error('the disk did not answer'); } })), { times: 1 });
  const failed = await l.sync.runOnce();
  assert.deepEqual([failed.state, failed.message], ['error', 'the disk did not answer']);
  assert.deepEqual(raised(l, seq), []);
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.deepEqual(raised(l, seq), ['wiki/shared.html']);
});

test('files a reset by hand took off the disk and the same cycle\'s pull brought back are live for every client, even with the commit the server last knew pruned', async (t) => {
  for (const prune of [false, true]) {
    const h = syncHoard(t);
    const l = await openWithHistory(t, h, SYNC);
    const { version } = await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });
    if (prune) git(h.repo, 'remote', 'set-url', '--push', 'origin', path.join(h.root, 'nowhere.git'));
    assert.equal((await l.sync.runOnce()).state, prune ? 'error' : 'ok');
    const known = l.history.lastCommit()!;
    git(h.repo, 'reset', '-q', '--hard', 'HEAD~1');
    assert.equal(existsSync(lib(h, 'wiki/mine.html')), false);
    if (prune) {
      git(h.repo, 'reflog', 'expire', '--expire=now', '--all');
      git(h.repo, 'gc', '-q', '--prune=now');
      assert.throws(() => git(h.repo, 'cat-file', '-e', known), 'the baseline: the commit is gone');
      git(h.repo, 'remote', 'set-url', '--push', 'origin', h.remote);
      pushFrom(h.other, { 'library/wiki/mine.html': 'mine' });
    }
    const after = await l.sync.runOnce();
    assert.equal(after.state, 'ok', after.message);
    assert.equal(existsSync(lib(h, 'wiki/mine.html')), true);
    assert.equal(l.tree.changes(0, 500).changes.find((c) => c.path === 'wiki/mine.html')?.version, version);
    assert.equal(l.history.lastCommit(), git(h.repo, 'rev-parse', 'HEAD').trim());
  }
});

test('a change no commit ever holds is raised too: a page deleted, read and put back; a client\'s new page deleted before a commit; a file the history ignores', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const live = () => l.tree.changes(0, 500).changes.filter((c) => c.version !== null).map((c) => c.path).sort();
  rmSync(lib(h, 'wiki/shared.html'));
  await refused(l.tree.read('wiki/shared.html'), 'not_found', 404);
  await l.tree.put('Exports/x.html', Buffer.from('v1'), { ...NEW, device: 'tablet' });
  await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });
  assert.deepEqual(live(), ['Exports/x.html', 'wiki/mine.html'], 'the baseline: every client has the page as deleted');
  writeFileSync(lib(h, 'wiki/shared.html'), 'shared v1');
  rmSync(lib(h, 'wiki/mine.html'));
  writeFileSync(lib(h, 'Exports/x.html'), 'by hand');
  const seq = l.tree.currentSeq();
  assert.equal(git(h.repo, 'status', '--porcelain', '--untracked-files=no').trim(), '', 'the baseline: no commit will hold any of it');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.deepEqual(live(), ['Exports/x.html', 'wiki/shared.html']);
  assert.deepEqual(raised(l, seq).sort(), ['Exports/x.html', 'wiki/mine.html', 'wiki/shared.html']);
  assert.equal((await l.tree.read('Exports/x.html')).bytes.toString(), 'by hand');
});

test('an edit that lands after the cycle has looked and before its commit is raised by the next cycle', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const { exclusive } = l.tree;
  t.mock.method(l.tree, 'exclusive', (job: Parameters<typeof exclusive>[0]) => {
    writeFileSync(lib(h, 'wiki/shared.html'), 'by hand, late');
    return exclusive(job);
  }, { times: 1 });
  const seq = l.tree.currentSeq();
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(git(h.repo, 'show', 'HEAD:library/wiki/shared.html'), 'by hand, late', 'the baseline: this cycle committed the edit');
  assert.deepEqual(raised(l, seq), []);
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.deepEqual(raised(l, seq), ['wiki/shared.html']);
});

test('conflict markers a hand-run merge left are never raised by a cycle, and what the merge ended with is raised by the first cycle after it', async (t) => {
  const h = syncHoard(t);
  git(h.repo, 'checkout', '-q', '-b', 'side');
  writeFileSync(lib(h, 'wiki/shared.html'), 'side');
  git(h.repo, 'commit', '-qam', 'side');
  git(h.repo, 'checkout', '-q', 'main');
  writeFileSync(lib(h, 'wiki/shared.html'), 'main');
  git(h.repo, 'commit', '-qam', 'main');
  const l = await openWithHistory(t, h, SYNC);
  assert.throws(() => git(h.repo, 'merge', '-q', 'side'));
  assert.match(readFileSync(lib(h, 'wiki/shared.html'), 'utf8'), /<<<<<<</);
  const seq = l.tree.currentSeq();
  assert.equal((await l.sync.runOnce()).state, 'error');
  assert.deepEqual(raised(l, seq), []);
  writeFileSync(lib(h, 'wiki/shared.html'), 'both');
  git(h.repo, 'commit', '-qam', 'merged');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.deepEqual(raised(l, seq), ['wiki/shared.html']);
  assert.equal(git(h.remote, 'log', '-1', '--format=%s', 'main').trim(), 'merged', 'the hand-made merge goes out as it is');
});

test('a library folder that is not there fails the cycle and raises nothing: a folder moved away for a minute is not every page deleted', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const seq = l.tree.currentSeq();
  renameSync(lib(h, ''), path.join(h.root, 'away'));
  assert.equal((await l.sync.runOnce()).state, 'error');
  assert.deepEqual(raised(l, seq), []);
  renameSync(path.join(h.root, 'away'), lib(h, ''));
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.deepEqual(raised(l, seq), []);
});

test('a library folder moved away while the cycle fetches is not made again by the pull, and no page is raised as deleted', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  pushFrom(h.other, { 'library/wiki/theirs.html': 'theirs' });
  const seq = l.tree.currentSeq();
  const away = path.join(h.root, 'away');
  whenFetching(l, () => renameSync(lib(h, ''), away));
  assert.equal((await l.sync.runOnce()).state, 'error');
  assert.equal(existsSync(lib(h, '')), false);
  assert.deepEqual(raised(l, seq), []);
  renameSync(away, lib(h, ''));
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.deepEqual(raised(l, seq), ['wiki/theirs.html']);
});

for (const [when, during] of [['after the scan and before the hold', (l: Lib, edit: () => void) => {
  const { differing } = l.tree;
  l.tree.differing = async () => { const found = await differing(); l.tree.differing = differing; edit(); return found; };
}], ['after the commit and before the pull', whenFetching]] as const) {
  test(`a page edited by hand ${when} keeps its words, reaches the clients and the remote, and loses the laptop none, whether or not the pull changes it`, async (t) => {
    const h = syncHoard(t, { 'library/wiki/quiet.html': 'quiet' });
    const l = await openWithHistory(t, h, SYNC);
    pushFrom(h.other, { 'library/wiki/shared.html': 'shared, laptop' });
    const seq = l.tree.currentSeq();
    let edits = 0;
    during(l, () => {
      edits += 1;
      writeFileSync(lib(h, 'wiki/shared.html'), 'shared, by hand');
      writeFileSync(lib(h, 'wiki/quiet.html'), 'quiet, by hand');
      writeFileSync(lib(h, 'wiki/new.html'), 'new, by hand');
    });
    await l.sync.runOnce();
    assert.equal(edits, 1);
    const byHand = { shared: 'shared, by hand', quiet: 'quiet, by hand', new: 'new, by hand' };
    for (const [name, text] of Object.entries(byHand)) assert.equal(readFileSync(lib(h, `wiki/${name}.html`), 'utf8'), text, 'the first cycle leaves the words');
    assert.equal((await l.sync.runOnce()).state, 'ok');
    const told = l.tree.changes(seq, 500).changes;
    for (const [name, text] of Object.entries(byHand)) {
      assert.equal(git(h.remote, 'show', `main:library/wiki/${name}.html`), text);
      assert.equal(told.find((c) => c.path === `wiki/${name}.html`)?.version, await l.tree.hash(Buffer.from(text)), name);
    }
    const copies = git(h.remote, 'ls-tree', '-r', '--name-only', 'main', 'library/Conflicts').trim().split('\n');
    assert.equal(copies.length, 1);
    assert.equal(git(h.remote, 'show', `main:${copies[0]}`), 'shared, laptop');
    assert.equal(git(h.repo, 'status', '--porcelain'), '');
  });
}

test('an outside edit made while the server opens, after the tree read the disk and before the first commit, is raised at the first cycle, in a clone with no commit yet too', async (t) => {
  for (const born of [true, false]) {
    const h = syncHoard(t);
    if (!born) git(h.repo, 'checkout', '-q', '--orphan', 'fresh');
    if (!born) git(h.repo, 'update-ref', '-d', 'refs/remotes/origin/fresh');
    let edits = 0;
    const lines: string[] = [];
    const l = await openWithHistory(t, h, {
      ...SYNC,
      log: (level, msg) => {
        lines.push(`${level} ${msg}`);
        if (msg !== 'reconcile.done') return;
        edits += 1;
        writeFileSync(lib(h, 'wiki/shared.html'), 'edited by hand');
      },
    });
    assert.equal(edits, 1);
    assert.equal(git(h.repo, 'status', '--porcelain').includes('library/'), false, 'the baseline: the first commit took the edit up');
    const seq = l.tree.currentSeq();
    await l.sync.runOnce();
    assert.deepEqual(raised(l, seq), ['wiki/shared.html'], `born: ${born}`);
  }
});
