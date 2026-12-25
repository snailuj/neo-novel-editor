// Rule: a sync cycle never leaves the library in a state a client could misread. What it
// pulls is raised through the tree like any change, its own commits reach the remote, a
// conflict is aborted before it can put markers on disk, and every outcome is reported
// once and on /v1/state.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../../../server/http.ts';
import { commits, git, NEW, openWithHistory, pushFrom, syncHoard } from './history-support.ts';
import { refused } from './hoard.ts';
import { clientFor } from './support.ts';

const lib = (h: { repo: string }, rel: string) => path.join(h.repo, 'library', rel);
const remoteFiles = (h: { remote: string }) => git(h.remote, 'log', 'main', '--format=', '--name-only').split('\n').filter(Boolean).sort();
const SYNC = { syncSeconds: 300 };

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

test('a conflict aborts the rebase, leaves no markers on disk, keeps the server\'s own commit, and is logged once however many cycles it repeats', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const shared = await l.tree.read('wiki/shared.html');
  await l.tree.put('wiki/shared.html', Buffer.from('shared, server edit'), { ifMatch: shared.version, device: 'tablet' });
  pushFrom(h.other, { 'library/wiki/shared.html': 'shared, other edit' });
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

  const server = createServer(l.tree, { log: () => {} });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const state = (await clientFor(server).call('GET', '/v1/state')).json;
  assert.equal(state.history.sync.state, 'conflict');
  assert.match(state.history.sync.message, /shared\.html/);
  assert.match(state.history.sync.at, /^\d{4}-\d\d-\d\dT/);
});

test('after a conflict, the next cycle goes through once the remote has moved on', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const shared = await l.tree.read('wiki/shared.html');
  await l.tree.put('wiki/shared.html', Buffer.from('shared, server edit'), { ifMatch: shared.version, device: 'tablet' });
  pushFrom(h.other, { 'library/wiki/shared.html': 'shared, other edit' });
  assert.equal((await l.sync.runOnce()).state, 'conflict');
  // The other writer takes the server's version, as a person resolving the clash would.
  git(h.other, 'fetch', '-q', 'origin');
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

  const { rmSync } = await import('node:fs');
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

  const { rmSync } = await import('node:fs');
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
    for (let i = 0; i < 400 && !existsSync(entered); i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(existsSync(entered), 'the push reached the remote');
    const within = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('held while the push ran')), 3_000))]);
    assert.equal((await within(l.tree.read('wiki/mine.html'))).bytes.toString(), 'mine');
    await within(l.tree.put('wiki/during.html', Buffer.from('during'), { ...NEW, device: 'tablet' }));
  } finally {
    // Released whatever the outcome, or the held cycle would keep the test from ending.
    writeFileSync(release, '');
  }
  assert.equal((await cycle).state, 'ok');
  assert.ok(remoteFiles(h).includes('library/wiki/mine.html'));
});

test('a tracked file with changes outside the library stops the pull with an error that counts it and a log line that names it, leaves it untouched, and the library is still committed', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  writeFileSync(path.join(h.repo, 'README.md'), 'edited by hand');
  await l.tree.put('wiki/mine.html', Buffer.from('mine'), { ...NEW, device: 'tablet' });
  pushFrom(h.other, { 'library/wiki/theirs.html': 'theirs' });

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
  for (let i = 0; i < 12; i += 1) writeFileSync(path.join(h.repo, `note-${String(i).padStart(2, '0')}.md`), 'v1');
  git(h.repo, 'add', 'note-*.md');
  git(h.repo, 'commit', '-q', '-m', 'notes');
  for (let i = 0; i < 12; i += 1) writeFileSync(path.join(h.repo, `note-${String(i).padStart(2, '0')}.md`), 'v2');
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

test('the pull marker is in the state folder exactly while the server\'s own pull runs, whether the pull succeeds or its rebase is aborted', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const marker = l.history.pullMarker;
  assert.equal(path.dirname(marker), path.resolve(h.state));
  const seen: boolean[] = [];
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = (cwd, args, options) => {
    if (args[0] === 'pull') seen.push(existsSync(marker));
    return run(cwd, args, options);
  };
  pushFrom(h.other, { 'library/wiki/theirs.html': 'theirs' });
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(existsSync(marker), false, 'removed after a clean pull');

  const shared = await l.tree.read('wiki/shared.html');
  await l.tree.put('wiki/shared.html', Buffer.from('shared, server edit'), { ifMatch: shared.version, device: 'tablet' });
  pushFrom(h.other, { 'library/wiki/shared.html': 'shared, other edit' });
  assert.equal((await l.sync.runOnce()).state, 'conflict');
  assert.equal(existsSync(marker), false, 'removed after an aborted rebase');
  assert.deepEqual(seen, [true, true], 'present while each pull ran');
});

test('a rebase whose abort fails holds every library read with 503 rebase_in_progress, keeps the marker, and lets go once a cycle finds it gone', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const shared = await l.tree.read('wiki/shared.html');
  await l.tree.put('wiki/shared.html', Buffer.from('shared, server edit'), { ifMatch: shared.version, device: 'tablet' });
  pushFrom(h.other, { 'library/wiki/shared.html': 'shared, other edit' });
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = (cwd, args, options) => (args[0] === 'rebase' && args[1] === '--abort' ? Promise.reject(new Error('index.lock exists')) : run(cwd, args, options));

  const stuck = await l.sync.runOnce();
  assert.equal(stuck.state, 'rebase_in_progress');
  assert.match(readFileSync(lib(h, 'wiki/shared.html'), 'utf8'), /^<<<<<<< /m, 'the baseline: markers are on disk');
  assert.ok(l.lines.some((x) => x.level === 'error' && /rebase/.test(x.msg) && /abort/.test(x.msg)), 'an error names the stuck rebase');
  assert.ok(existsSync(l.history.pullMarker), 'the marker stays, so a restart aborts the rebase');
  await refused(l.tree.read('wiki/shared.html'), 'rebase_in_progress', 503);
  await refused(l.tree.read('wiki/other.html'), 'rebase_in_progress', 503);
  assert.equal((await l.sync.runOnce()).state, 'rebase_in_progress', 'a cycle that still finds it keeps the hold');
  await refused(l.tree.read('wiki/shared.html'), 'rebase_in_progress', 503);

  l.history.git.run = run;
  git(h.repo, 'rebase', '--abort');
  assert.equal((await l.sync.runOnce()).state, 'conflict', 'the next cycle pulls again and this time aborts');
  assert.equal(existsSync(l.history.pullMarker), false);
  assert.equal((await l.tree.read('wiki/shared.html')).bytes.toString(), 'shared, server edit');
});

test('a tracked library file the history ignores stops the pull with its own error that says to untrack it, and the sync goes on once it is', async (t) => {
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
  assert.match(blocked.message, /committed or reverted by hand: 1 file/, 'a file outside the library keeps the commit-or-revert advice, unnamed');
  assert.doesNotMatch(blocked.message, /README/);

  git(h.repo, 'checkout', '--', 'README.md');
  git(h.repo, 'rm', '-q', '--cached', 'library/wiki/old.bak');
  git(h.repo, 'commit', '-q', '-m', 'untrack the backup');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(readFileSync(lib(h, 'wiki/old.bak'), 'utf8'), 'v2', 'the file itself is left alone');
});

test('while a stuck rebase holds the library, put, delete and move answer 503 rebase_in_progress, even one queued behind the cycle, and change neither disk nor index; once it is gone they are accepted', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const shared = await l.tree.read('wiki/shared.html');
  const { version } = await l.tree.put('wiki/shared.html', Buffer.from('shared, server edit'), { ifMatch: shared.version, device: 'tablet' });
  pushFrom(h.other, { 'library/wiki/shared.html': 'shared, other edit' });
  const run = l.history.git.run.bind(l.history.git);
  // A write that arrives while the cycle holds the tree waits in the queue, then meets the stuck rebase.
  // It is started in the test's own context, as a device's request would be: one started from inside
  // the hold is the holder's own write and runs at once.
  const outside = AsyncLocalStorage.snapshot();
  let queued: Promise<unknown> | null = null;
  l.history.git.run = (cwd, args, options) => {
    if (args[0] === 'pull') queued = outside(() => l.tree.put('wiki/queued.html', Buffer.from('queued'), NEW));
    if (args[0] === 'rebase' && args[1] === '--abort') return Promise.reject(new Error('index.lock exists'));
    return run(cwd, args, options);
  };
  const seq = (await l.tree.state()).seq;

  const stuck = await l.sync.runOnce();
  assert.equal(stuck.state, 'rebase_in_progress');
  assert.match(stuck.message, /library reads and writes are refused/, 'the message names both holds');
  const onDisk = readFileSync(lib(h, 'wiki/shared.html'), 'utf8');
  assert.match(onDisk, /^<<<<<<< /m, 'the baseline: markers are on disk');
  assert.ok(queued, 'the baseline: a put was queued while the cycle held the tree');
  await refused(queued!, 'rebase_in_progress', 503);
  await refused(l.tree.put('wiki/new.html', Buffer.from('new'), NEW), 'rebase_in_progress', 503);
  await refused(l.tree.put('wiki/shared.html', Buffer.from('over'), { ifMatch: version }), 'rebase_in_progress', 503);
  await refused(l.tree.remove('wiki/shared.html', version), 'rebase_in_progress', 503);
  await refused(l.tree.move('wiki/shared.html', 'wiki/moved.html', version), 'rebase_in_progress', 503);

  const server = createServer(l.tree, { log: () => {} });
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

  l.history.git.run = run;
  git(h.repo, 'rebase', '--abort');
  assert.equal((await l.sync.runOnce()).state, 'conflict');
  const moved = await l.tree.move('wiki/shared.html', 'wiki/moved.html', version);
  await l.tree.remove('wiki/moved.html', moved.version);
  const put = await client.put('wiki/new.html', 'new', { 'If-None-Match': '*' });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  assert.equal(readFileSync(lib(h, 'wiki/new.html'), 'utf8'), 'new');
});

test('a pull blocked by changed tracked files tells each in its own bucket, the outside file by count: an ignored library file is told to untrack, a library file the history held back is told to fix and commit or revert, an outside file to commit or revert; none is touched', async (t) => {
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
  assert.equal(parts.length, 3, blocked.message);
  const bucket = (pattern: RegExp) => {
    const found = parts.filter((part) => pattern.test(part));
    assert.equal(found.length, 1, `${pattern} in ${blocked.message}`);
    return found[0];
  };
  const untrack = bucket(/git rm --cached/);
  const held = bucket(/held back from history/);
  const outside = bucket(/files the server does not commit/);
  assert.match(held, /librarian edit the gate refused/);
  assert.match(held, /fixed and committed or reverted/);
  assert.match(held, /cannot be read, or has a pipe, a folder or a link in its place/);
  const named = { 'library/wiki/old.bak': untrack, 'library/wiki/shared.html': held, '1 file the server does not serve': outside };
  for (const [file, home] of Object.entries(named)) {
    for (const part of parts) assert.equal(part.includes(file), part === home, `${file} is named only in its own bucket: ${part}`);
  }

  assert.equal(readFileSync(lib(h, 'wiki/old.bak'), 'utf8'), 'v2');
  assert.equal(readFileSync(lib(h, 'wiki/shared.html'), 'utf8'), 'a librarian edit the gate refused');
  assert.equal(readFileSync(path.join(h.repo, 'README.md'), 'utf8'), 'edited by hand');
  assert.equal(git(h.repo, 'status', '--porcelain'), status, 'nothing was staged, committed or reverted');
});

test('while a stuck rebase holds the library, a rebase check that fails keeps the hold and is logged, and only a check that finds no rebase lifts it', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, SYNC);
  const shared = await l.tree.read('wiki/shared.html');
  await l.tree.put('wiki/shared.html', Buffer.from('shared, server edit'), { ifMatch: shared.version, device: 'tablet' });
  pushFrom(h.other, { 'library/wiki/shared.html': 'shared, other edit' });
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = (cwd, args, options) => (args[0] === 'rebase' && args[1] === '--abort' ? Promise.reject(new Error('index.lock exists')) : run(cwd, args, options));
  assert.equal((await l.sync.runOnce()).state, 'rebase_in_progress', 'the baseline: the rebase is stuck');

  l.history.git.run = (cwd, args, options) => (args[0] === 'rev-parse' && args[1] === '--git-path' ? Promise.reject(new Error('rev-parse timed out')) : run(cwd, args, options));
  assert.equal((await l.sync.runOnce()).state, 'rebase_in_progress', 'a failed check keeps the hold');
  assert.ok(l.lines.some((x) => x.level === 'error' && /rev-parse timed out/.test(JSON.stringify(x))), 'the failed check is logged');
  await refused(l.tree.put('wiki/new.html', Buffer.from('new'), NEW), 'rebase_in_progress', 503);
  assert.equal(existsSync(lib(h, 'wiki/new.html')), false);

  l.history.git.run = run;
  git(h.repo, 'rebase', '--abort');
  assert.equal((await l.sync.runOnce()).state, 'conflict', 'a clean check lifts the hold');
  await l.tree.put('wiki/new.html', Buffer.from('new'), NEW);
  assert.equal(readFileSync(lib(h, 'wiki/new.html'), 'utf8'), 'new');
});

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
  pushFrom(h.other, { 'library/wiki/shared.html': 'edited elsewhere' });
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
  // The pull's rebase takes the merge apart and meets the same conflict, which is no matter here.
  assert.equal((await l.sync.runOnce()).state, 'conflict');
  assert.deepEqual(raised(l, seq), ['wiki/shared.html']);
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
