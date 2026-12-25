// Rule: no commit is made while a rebase is in progress in the clone, and the server aborts
// none: its own sync never begins one, so any it finds is hand work. One found at open stops
// the start untouched, whatever marker an older server or a crash left; one begun while the
// server runs holds every commit until it ends. Library reads are held while the sync
// reports the rebase (sync.test.ts), not by the history.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { PULL_MARKER } from '../../../server/history.ts';
import { tempHoard, type Hoard } from './hoard.ts';
import { commits, git, longAgo, NEW, openWithHistory } from './history-support.ts';

const file = (h: Hoard) => path.join(h.repo, 'library', 'wiki', 'shared.html');
const marker = (h: Hoard) => path.join(h.state, PULL_MARKER);
const blob = (text: string) => execFileSync('git', ['hash-object', '--no-filters', '--stdin'], { input: text }).toString().trim();
const rebasing = (h: Hoard) => ['rebase-merge', 'rebase-apply'].some((d) => existsSync(path.join(h.repo, '.git', d)));

/** Two branches that edit one line, ready for `rebase side` to conflict; the clone is left on `main`. */
function diverged(h: Hoard): void {
  mkdirSync(path.dirname(file(h)), { recursive: true });
  writeFileSync(file(h), 'base\n');
  git(h.repo, 'checkout', '-q', '-b', 'main');
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'base');
  git(h.repo, 'checkout', '-q', '-b', 'side');
  writeFileSync(file(h), 'side edit\n');
  git(h.repo, 'commit', '-q', '-am', 'side');
  git(h.repo, 'checkout', '-q', 'main');
  writeFileSync(file(h), 'main edit\n');
  git(h.repo, 'commit', '-q', '-am', 'main');
}

/** Starts the rebase and leaves it stopped on its conflict, markers on disk. */
function conflictedRebase(h: Hoard): void {
  assert.throws(() => execFileSync('git', ['rebase', 'side'], { cwd: h.repo, stdio: 'pipe' }), 'the rebase must stop on a conflict');
  assert.ok(rebasing(h));
  assert.match(readFileSync(file(h), 'utf8'), /^<<<<<<< /m, 'the baseline holds conflict markers');
}

for (const [left, text] of Object.entries({
  'no marker': null, 'an older server\'s empty marker': '', 'the marker of a sync that stopped part way': '{"from":"FROM","to":"TO"}',
})) {
  test(`a rebase in progress at the start, with ${left}, is somebody's hand work: the start is refused and the rebase left as it is`, async (t) => {
    const h = tempHoard(t);
    diverged(h);
    conflictedRebase(h);
    mkdirSync(h.state, { recursive: true });
    const marked = text?.replace('FROM', git(h.repo, 'rev-parse', 'main').trim()).replace('TO', git(h.repo, 'rev-parse', 'side').trim());
    if (marked !== undefined) writeFileSync(marker(h), marked);
    await assert.rejects(openWithHistory(t, h), (err: Error) => err.message.includes(h.repo) && /finish or abort the rebase/.test(err.message));
    assert.ok(rebasing(h), 'the rebase is still in progress');
    assert.match(readFileSync(file(h), 'utf8'), /^<<<<<<< /m, 'the hand work is untouched');

    git(h.repo, 'rebase', '--abort');
    longAgo(h);
    const lib = await openWithHistory(t, h);
    assert.equal((await lib.tree.read('wiki/shared.html')).bytes.toString(), 'main edit\n', 'once it is aborted by hand the server starts');
    assert.equal(existsSync(marker(h)), false);
    assert.equal(lib.tree.changes(0, 500).changes.find((c) => c.path === 'wiki/shared.html')?.version, blob('main edit\n'));
    assert.equal(commits(h.repo).some((c) => c.checkpoint === 'recovered'), false, 'nothing was left to recover');
  });
}

test('a rebase begun while the server runs holds every commit, logged, and the commit is retried once it ends', async (t) => {
  const h = tempHoard(t);
  diverged(h);
  const lib = await openWithHistory(t, h);
  await lib.tree.put('wiki/new.html', Buffer.from('new'), { ...NEW, device: 'tablet' });
  conflictedRebase(h);
  await lib.time.advance(60_000);
  await lib.history.drained();
  assert.equal(git(h.repo, 'log', '--all', '--format=%(trailers:key=Neo-Checkpoint,valueonly)').trim(), '', 'no commit while the rebase holds markers');
  assert.ok(lib.lines.some((l) => /rebase/.test(String(l.message ?? l.msg)) && (l.level === 'warn' || l.level === 'error')));

  git(h.repo, 'rebase', '--abort');
  await lib.time.advance(60_000);
  await lib.history.drained();
  const [made] = commits(h.repo);
  assert.equal(made?.checkpoint, 'idle');
  assert.deepEqual(made.files, ['library/wiki/new.html']);
  assert.deepEqual(made.devices, ['tablet']);
});
