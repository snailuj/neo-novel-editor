// Rule: while a rebase, merge, cherry-pick or revert is stopped in the clone, no write is
// accepted and no library file is read, whether or not the sync has noticed. Ending the
// operation puts files back to what a commit holds, so a save answered 200 meanwhile would
// be lost. The server's own pull is no such stop: requests wait for it.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { commits, git, NEW, openWithHistory, pushFrom, syncHoard } from './history-support.ts';
import { refused, type Hoard } from './hoard.ts';

type Open = Awaited<ReturnType<typeof openWithHistory>>;
const SHARED = 'library/wiki/shared.html';
/** Each operation, and what git keeps while it is stopped; a rebase has two ways to run. */
const OPERATIONS = { rebase: ['rebase-merge', 'rebase-apply'], merge: ['MERGE_HEAD'], 'cherry-pick': ['CHERRY_PICK_HEAD'], revert: ['REVERT_HEAD'] };
type Operation = keyof typeof OPERATIONS;
const operations = Object.keys(OPERATIONS) as Operation[];
const SYNCS = [['on, no cycle run', 300], ['off', 0]] as const;

const inLibrary = (h: Hoard, rel: string) => path.join(h.repo, 'library', rel);
const gitPath = (h: Hoard, name: string) => path.resolve(h.repo, git(h.repo, 'rev-parse', '--git-path', name).trim());
const stopped = (h: Hoard, operation: Operation) => OPERATIONS[operation].some((name) => existsSync(gitPath(h, name)));
/** Every file of the library with its text. */
const onDisk = (h: Hoard) => Object.fromEntries(readdirSync(path.join(h.repo, 'library'), { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name)).sort().map((f) => [path.relative(h.repo, f), readFileSync(f, 'utf8')]));

/** Commits that make `operation` conflict in `file`, which main leaves as 'main'; the pages it does not touch are committed before. */
function diverge(h: Hoard, operation: Operation, file: string): void {
  const commit = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(h.repo, rel)), { recursive: true });
    writeFileSync(path.join(h.repo, rel), text);
    git(h.repo, 'add', '-A');
    git(h.repo, 'commit', '-q', '-m', `${rel}: ${text}`);
  };
  const main = git(h.repo, 'symbolic-ref', '--short', 'HEAD').trim();
  for (const name of ['page', 'gone', 'from']) commit(`library/wiki/${name}.html`, `${name} v1`);
  commit(file, 'base');
  git(h.repo, 'checkout', '-q', '-b', 'side');
  commit(file, 'side');
  git(h.repo, 'checkout', '-q', main);
  if (operation === 'revert') commit(file, 'between');
  commit(file, 'main');
}

function stop(h: Hoard, operation: Operation, file: string): void {
  assert.throws(() => execFileSync('git', [operation, operation === 'revert' ? 'HEAD~1' : 'side'], { cwd: h.repo, stdio: 'pipe' }), `the ${operation} must stop on a conflict`);
  assert.ok(stopped(h, operation), 'the baseline is stopped');
  assert.match(readFileSync(path.join(h.repo, file), 'utf8'), /^<<<<<<< /m, 'the baseline holds conflict markers');
}

const versionOf = (l: Open, p: string) => l.tree.changes(0, 500).changes.find((c) => c.path === p)!.version!;
/** One of each request, based on what the clients last saw. */
function requests(l: Open): (() => Promise<unknown>)[] {
  const [shared, page, gone, from] = ['shared', 'page', 'gone', 'from'].map((n) => versionOf(l, `wiki/${n}.html`));
  return [
    () => l.tree.put('wiki/shared.html', Buffer.from('shared, saved'), { ifMatch: shared, device: 'tablet' }),
    () => l.tree.put('wiki/page.html', Buffer.from('page, saved'), { ifMatch: page, device: 'tablet' }),
    () => l.tree.put('wiki/new.html', Buffer.from('new'), { ...NEW, device: 'tablet' }),
    () => l.tree.remove('wiki/gone.html', gone, 'tablet'),
    () => l.tree.move('wiki/from.html', 'wiki/to.html', from, 'tablet'),
    () => l.tree.read('wiki/page.html'),
    () => l.tree.read('wiki/shared.html'),
  ];
}

async function allRefused(h: Hoard, l: Open, operation: Operation): Promise<void> {
  const [disk, seq] = [onDisk(h), l.tree.currentSeq()];
  for (const send of requests(l)) {
    const err = await refused(send(), 'rebase_in_progress', 503);
    assert.match(err.message, new RegExp(`a ${operation} is in progress.*finished or aborted`));
  }
  await l.time.advance(60_000);
  await l.history.drained();
  assert.deepEqual(onDisk(h), disk, 'the disk is unchanged');
  assert.equal(l.tree.currentSeq(), seq, 'the index is unchanged');
}

/**
 * Sends the same requests again; each is accepted and one commit holds them all. The save of
 * shared.html is left out where the operation changed it, since its base is then out of date.
 */
async function allAccepted(h: Hoard, l: Open, shared = 'shared, saved'): Promise<void> {
  for (const send of requests(l).slice(shared === 'shared, saved' ? 0 : 1)) await send();
  await l.time.advance(60_000);
  await l.history.drained();
  const [made] = commits(h.repo);
  assert.equal(made.checkpoint, 'idle');
  assert.deepEqual(made.devices, ['tablet']);
  assert.equal(git(h.repo, 'status', '--porcelain'), '');
  const wanted = { gone: undefined, from: undefined, new: 'new', page: 'page, saved', shared, to: 'from v1' };
  const disk = onDisk(h);
  for (const [name, text] of Object.entries(wanted)) assert.equal(disk[path.join('library', 'wiki', `${name}.html`)], text, name);
}

for (const operation of operations) {
  for (const [sync, syncSeconds] of SYNCS) {
    test(`a ${operation} stopped by hand in a library page, sync ${sync}: every request is refused, and accepted once it is aborted`, async (t) => {
      const h = syncHoard(t);
      diverge(h, operation, SHARED);
      const l = await openWithHistory(t, h, { syncSeconds });
      const before = onDisk(h);
      stop(h, operation, SHARED);
      await allRefused(h, l, operation);
      assert.equal(l.sync.status().state, syncSeconds ? 'ok' : 'off', 'the sync has not noticed');
      git(h.repo, operation, '--abort');
      assert.deepEqual(onDisk(h), before, 'each page has its text');
      await allAccepted(h, l);
    });
  }

  test(`a ${operation} stopped on a file outside the library refuses every request too, until it ends`, async (t) => {
    const h = syncHoard(t);
    diverge(h, operation, 'notes.txt');
    const l = await openWithHistory(t, h);
    stop(h, operation, 'notes.txt');
    await allRefused(h, l, operation);
    writeFileSync(path.join(h.repo, 'notes.txt'), 'settled');
    git(h.repo, 'add', 'notes.txt');
    git(h.repo, '-c', 'core.editor=true', operation, '--continue');
    assert.equal(stopped(h, operation), false);
    await allAccepted(h, l);
  });
}

for (const [sync, syncSeconds] of SYNCS) {
  test(`a stopped rebase ended with --skip, sync ${sync}: nothing was accepted before it, and writes are after`, async (t) => {
    const h = syncHoard(t);
    diverge(h, 'rebase', SHARED);
    const l = await openWithHistory(t, h, { syncSeconds });
    stop(h, 'rebase', SHARED);
    await allRefused(h, l, 'rebase');
    git(h.repo, 'rebase', '--skip');
    assert.equal(stopped(h, 'rebase'), false);
    assert.equal(readFileSync(path.join(h.repo, SHARED), 'utf8'), 'side');
    await allAccepted(h, l, 'side');
  });
}

for (const operation of ['merge', 'cherry-pick'] as const) {
  test(`writes accepted before a ${operation} and not yet committed survive its stop and its abort, and are committed afterwards`, async (t) => {
    const h = syncHoard(t);
    diverge(h, operation, SHARED);
    const l = await openWithHistory(t, h);
    await l.tree.put('wiki/page.html', Buffer.from('accepted'), { ifMatch: versionOf(l, 'wiki/page.html'), device: 'tablet' });
    await l.tree.put('wiki/new.html', Buffer.from('new'), { ...NEW, device: 'tablet' });
    const count = commits(h.repo).length;
    stop(h, operation, SHARED);
    await refused(l.tree.put('wiki/later.html', Buffer.from('later'), NEW), 'rebase_in_progress', 503);
    await l.time.advance(60_000);
    await l.history.drained();
    assert.equal(commits(h.repo).length, count, 'no commit while it is stopped');
    assert.equal(git(h.repo, 'diff', '--cached', '--name-only', '--diff-filter=AM').trim(), '', 'nothing of the library is staged');
    assert.ok(l.lines.some((x) => x.msg === 'history.commit.failed' && String(x.message).includes(`A ${operation} is in progress`)), 'the log names what holds the commit');

    git(h.repo, operation, '--abort');
    assert.equal(readFileSync(inLibrary(h, 'wiki/page.html'), 'utf8'), 'accepted');
    assert.equal(readFileSync(inLibrary(h, 'wiki/new.html'), 'utf8'), 'new');
    await l.time.advance(60_000);
    await l.history.drained();
    const [made] = commits(h.repo);
    assert.deepEqual([made.checkpoint, made.devices, made.files], ['idle', ['tablet'], ['library/wiki/new.html', 'library/wiki/page.html']]);
  });
}

test('a rebase with the apply backend, stopped in a clone that is a linked work tree, refuses every request', async (t) => {
  const main = syncHoard(t);
  const h = { ...main, repo: path.join(main.root, 'linked') };
  git(main.repo, 'worktree', 'add', '-q', '-b', 'linked', h.repo);
  git(h.repo, 'config', 'rebase.backend', 'apply');
  diverge(h, 'rebase', SHARED);
  const l = await openWithHistory(t, h);
  stop(h, 'rebase', SHARED);
  assert.ok(existsSync(gitPath(h, 'rebase-apply')), 'the baseline: the backend is apply');
  assert.equal(existsSync(path.join(main.repo, '.git', 'rebase-apply')), false, 'the baseline: the rebase is the linked tree\'s own');
  await allRefused(h, l, 'rebase');
  git(h.repo, 'rebase', '--abort');
  await allAccepted(h, l);
});

test('requests sent while the server\'s own pull has a rebase open wait for it, and none is refused', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h, { syncSeconds: 300 });
  const shared = versionOf(l, 'wiki/shared.html');
  await l.tree.put('wiki/shared.html', Buffer.from('server edit'), { ifMatch: shared, device: 'tablet' });
  pushFrom(h.other, { [SHARED]: 'other edit' });
  const sent: Promise<unknown>[] = [];
  const open: boolean[] = [];
  // Sent from outside the cycle's hold, as a client's requests are: one sent inside it is the
  // holder's own work and would run at once.
  const fromOutside = AsyncLocalStorage.snapshot();
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = (cwd, args, options) => {
    if (args[0] === 'pull' || (args[0] === 'rebase' && args[1] === '--abort')) {
      open.push(stopped(h, 'rebase'));
      sent.push(...fromOutside(() => [l.tree.read('wiki/shared.html').then((r) => r.bytes.toString()), l.tree.put(`wiki/${args[0]}.html`, Buffer.from('new'), NEW)]));
    }
    return run(cwd, args, options);
  };
  assert.equal((await l.sync.runOnce()).state, 'conflict');
  assert.deepEqual(open, [false, true], 'the baseline: requests before the rebase and while it was open');
  const answers = await Promise.all(sent);
  assert.deepEqual([answers[0], answers[2]], ['server edit', 'server edit']);
  assert.equal(readFileSync(inLibrary(h, 'wiki/pull.html'), 'utf8') + readFileSync(inLibrary(h, 'wiki/rebase.html'), 'utf8'), 'newnew');
});

test('a rebase the sync has seen holds the library after it ends, until a cycle has read what it changed', async (t) => {
  const h = syncHoard(t);
  diverge(h, 'rebase', SHARED);
  const l = await openWithHistory(t, h, { syncSeconds: 300 });
  stop(h, 'rebase', SHARED);
  assert.equal((await l.sync.runOnce()).state, 'rebase_in_progress');
  git(h.repo, 'rebase', '--skip');
  assert.equal(stopped(h, 'rebase'), false);
  await refused(l.tree.read('wiki/shared.html'), 'rebase_in_progress', 503);
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal((await l.tree.read('wiki/shared.html')).bytes.toString(), 'side');
});

test('a clone whose state cannot be read accepts no write', async (t) => {
  const h = syncHoard(t);
  const l = await openWithHistory(t, h);
  symlinkSync('MERGE_HEAD', path.join(h.repo, '.git', 'MERGE_HEAD'));
  await assert.rejects(l.tree.put('wiki/new.html', Buffer.from('new'), NEW), { code: 'ELOOP' });
  assert.equal(existsSync(inLibrary(h, 'wiki/new.html')), false);
});
