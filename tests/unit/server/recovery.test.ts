// Rule: whatever stops the one step that writes the library's files part way (an error from git, a killed process, a
// locked file), the library ends either wholly as it was before or wholly merged, before any
// client reads it and before anything is committed.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { PULL_MARKER } from '../../../server/history.ts';
import { GitError } from '../../../server/history/runner.ts';
import { git, longAgo, openWithHistory, pushFrom, syncHoard } from './history-support.ts';
import { refused } from './hoard.ts';

type SyncHoard = ReturnType<typeof syncHoard>;
type Lib = Awaited<ReturnType<typeof openWithHistory>>;
const SYNC = { syncSeconds: 300 };
const LINES = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n';
const LAPTOP = LINES.replace('five', 'five laptop');
const file = (h: SyncHoard, rel: string) => path.join(h.repo, 'library', rel);
const marker = (h: SyncHoard) => path.join(h.state, PULL_MARKER);
const NAMES = ['a', 'cut', 'empty', 'gone', 'later', 'sub/deep', 'missing'].map((n) => `${n}.html`);

/** A clone behind its remote: the laptop changed a file in every way, and with `clash` one the server changed too. */
async function behind(t: TestContext, clash: boolean, config: string[] = []): Promise<{ h: SyncHoard; l: Lib; from: string }> {
  const h = syncHoard(t, Object.fromEntries([...NAMES, 'clash.html'].map((n) => [`library/${n}`, LINES])), config);
  const l = await openWithHistory(t, h, SYNC);
  if (clash) {
    await l.tree.put('clash.html', Buffer.from(LINES.replace('two', 'two server')), { ifMatch: l.tree.version('clash.html')!, device: 'tablet' });
    await l.tree.exclusive(() => l.history.commit('idle'));
  }
  pushFrom(h.other, {
    ...Object.fromEntries(NAMES.map((n) => [`library/${n}`, n === 'gone.html' ? null : LAPTOP])),
    'library/new/one.html': 'new laptop', 'library/new/cut.html': 'new laptop, cut', 'README.md': 'readme laptop',
    ...(clash ? { 'library/clash.html': LINES.replace('two', 'two laptop') } : {}),
  });
  return { h, l, from: git(h.repo, 'rev-parse', 'HEAD').trim() };
}

/** What git leaves when it is stopped while it writes the work tree: some files whole, one cut off, one empty, one gone, some untouched. */
function halfWritten(h: SyncHoard, eol = '\n'): void {
  const bytes = LAPTOP.replaceAll('\n', eol);
  writeFileSync(file(h, 'a.html'), bytes);
  writeFileSync(file(h, 'cut.html'), bytes.slice(0, 34));
  writeFileSync(file(h, 'empty.html'), '');
  rmSync(file(h, 'missing.html'));
  rmSync(file(h, 'gone.html'));
  mkdirSync(file(h, 'new'), { recursive: true });
  writeFileSync(file(h, 'new/one.html'), 'new laptop');
  writeFileSync(file(h, 'new/cut.html'), 'new');
  writeFileSync(path.join(h.repo, 'README.md'), 'readme laptop');
}

const isMove = (args: readonly string[]) => args[0] === 'merge';
/** Has the move to the new commit write half of the tree and fail until the returned function is called. */
function stopPartWay(h: SyncHoard, l: Lib): () => void {
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = (cwd, args, options) => {
    if (!isMove(args)) return run(cwd, args, options);
    halfWritten(h);
    return Promise.reject(new GitError('exit', args, { exitCode: 1, stderr: 'error: unable to create file' }));
  };
  return () => { l.history.git.run = run; };
}

/** Every file, the index and HEAD are the commit's, and nothing the step made is left. */
function assertAsBefore(h: SyncHoard, from: string): void {
  assert.equal(git(h.repo, 'rev-parse', 'HEAD').trim(), from);
  assert.equal(git(h.repo, 'symbolic-ref', '--short', 'HEAD').trim(), 'main');
  assert.equal(git(h.repo, 'status', '--porcelain').trim(), '');
  assert.equal(existsSync(file(h, 'new')), false);
  assert.equal(existsSync(marker(h)), false);
}

/** The laptop's work arrived whole, the server's is still there, and no commit holds a half-written file. */
function assertMerged(h: SyncHoard, clash: boolean): void {
  assert.equal(git(h.remote, 'rev-parse', 'main'), git(h.repo, 'rev-parse', 'HEAD'));
  assert.equal(git(h.repo, 'status', '--porcelain').trim(), '');
  for (const n of NAMES) {
    if (n === 'gone.html') assert.equal(existsSync(file(h, n)), false);
    else assert.equal(readFileSync(file(h, n), 'utf8').replaceAll('\r', ''), LAPTOP, n);
  }
  if (clash) assert.match(readFileSync(file(h, 'clash.html'), 'utf8'), /two server/);
  const lengths = git(h.repo, 'log', '--format=', '--raw', '--no-abbrev', '-z', '--all').match(/e69de29bb2d1d6434b8b29ae775ad8c2e48c5391/g);
  assert.equal(lengths, null, 'no commit holds an empty file');
}

for (const [to, clash] of [["the remote's commit", false], ['a merge of both sides', true]] as const) {
  test(`a move to ${to} that fails with half the files written leaves the library as it was, at the end of the same cycle, and the next cycle brings it all`, async (t) => {
    const { h, l, from } = await behind(t, clash);
    const repair = stopPartWay(h, l);
    const { seq } = await l.tree.state();
    const status = await l.sync.runOnce();
    assert.equal(status.state, 'error', status.message);
    assert.match(status.message, /^git merge failed; the server's log has its words$/);
    assert.ok(l.lines.some((x) => x.msg === 'sync.failed' && /unable to create file/.test(String(x.message))), 'and the log has them');
    assert.ok(l.lines.some((x) => x.msg.startsWith('recovery.put_back')), 'the baseline: files had to be put back');
    assertAsBefore(h, from);
    assert.equal((await l.tree.read('a.html')).bytes.toString(), LINES);
    assert.equal((await l.tree.state()).seq, seq);
    repair();
    assert.equal((await l.sync.runOnce()).state, 'ok');
    assertMerged(h, clash);
  });

  test(`a server killed while its move to ${to} writes the files puts them back at the next start, before the tree reads them`, async (t) => {
    const { h, l, from } = await behind(t, clash);
    // The kill: the marker stays as the step wrote it, and nothing after the step runs.
    const run = l.history.git.run.bind(l.history.git);
    let left = '';
    l.history.git.run = (cwd, args, options) => {
      if (isMove(args)) left = readFileSync(marker(h), 'utf8');
      return isMove(args) ? Promise.reject(new Error('killed')) : run(cwd, args, options);
    };
    await l.sync.runOnce();
    await l.close();
    halfWritten(h);
    writeFileSync(marker(h), left);
    // Git had got as far as the index, but not as far as HEAD.
    git(h.repo, 'add', '-A');
    const locks = ['index', 'HEAD', 'ORIG_HEAD', 'refs/heads/main'].map((name) => path.join(h.repo, '.git', `${name}.lock`));
    for (const lock of locks) writeFileSync(lock, '');
    longAgo(h, ...locks);
    const again = await openWithHistory(t, h, SYNC);
    assert.deepEqual(locks.filter((lock) => existsSync(lock)), [], 'every lock the dead git could hold is gone');
    assertAsBefore(h, from);
    assert.equal((await again.tree.read('a.html')).bytes.toString(), LINES);
    assert.equal(again.lines.some((x) => x.msg === 'history.commit' && x.commit), false, 'nothing was committed at the start');
    assert.equal((await again.sync.runOnce()).state, 'ok');
    assertMerged(h, clash);
    pushFrom(h.other, { 'library/after.html': 'after the crash' });
    assert.equal((await again.sync.runOnce()).state, 'ok');
    assert.equal(readFileSync(file(h, 'after.html'), 'utf8'), 'after the crash', 'and the pull after it works');
  });
}

/** The state a kill leaves: half the files, and the marker for a move from HEAD to the remote's commit. */
async function killed(t: TestContext, config: string[] = [], eol = '\n'): Promise<{ h: SyncHoard; from: string; to: string }> {
  const { h, l, from } = await behind(t, false, config);
  await l.close();
  git(h.repo, 'fetch', '-q', 'origin', 'main');
  const to = git(h.repo, 'rev-parse', 'FETCH_HEAD').trim();
  halfWritten(h, eol);
  writeFileSync(marker(h), JSON.stringify({ from, to }));
  longAgo(h);
  return { h, from, to };
}

test('a file edited by hand between the crash and the start is left as it is and logged, and only it is committed', async (t) => {
  const { h, from } = await killed(t);
  writeFileSync(file(h, 'later.html'), `${LINES}typed by hand\n`);
  writeFileSync(file(h, 'new/one.html'), 'new laptop, typed on');
  longAgo(h);
  const l = await openWithHistory(t, h, SYNC);
  assert.equal(readFileSync(file(h, 'later.html'), 'utf8'), `${LINES}typed by hand\n`);
  assert.deepEqual([...l.lines.find((x) => x.msg.startsWith('recovery.left'))?.paths as string[]].sort(), ['library/later.html', 'library/new/one.html']);
  assert.deepEqual(git(h.repo, 'diff', '--name-only', from, 'HEAD').trim().split('\n'), ['library/later.html', 'library/new/one.html']);
});

test('half-written files are put back too when a person moved HEAD by hand after the crash, and none is raised or committed as theirs', async (t) => {
  const { h } = await killed(t);
  writeFileSync(file(h, 'by-hand.html'), 'by hand');
  git(h.repo, 'add', 'library/by-hand.html');
  git(h.repo, 'rm', '-q', 'library/missing.html'); // and what they deleted there stays deleted
  git(h.repo, 'commit', '-q', '-m', 'by hand');
  const head = git(h.repo, 'rev-parse', 'HEAD').trim();
  longAgo(h);
  const l = await openWithHistory(t, h, SYNC);
  assertAsBefore(h, head);
  const pages = l.tree.changes(0, 500).changes;
  assert.deepEqual(NAMES.filter((n) => !pages.some((c) => c.path === n && c.version !== null)), ['missing.html']);
  assert.equal((await l.tree.read('empty.html')).bytes.toString(), LINES);
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assertMerged(h, false);
  assert.equal(git(h.remote, 'show', 'main:library/by-hand.html'), 'by hand');
});

test('a merge a person began in a half-written clone stops the start, and what it left is neither raised nor committed; once they end it the rest is put back', async (t) => {
  const { h, from } = await killed(t);
  // On another file than the ones half written, or git would not begin it.
  const own = path.join(h.root, 'own');
  git(h.root, 'clone', '-q', h.repo, own);
  for (const [cwd, text] of [[own, 'side'], [h.repo, 'main']] as const) {
    writeFileSync(path.join(cwd, 'library/clash.html'), LINES.replace('two', `two ${text}`));
    git(cwd, 'add', 'library/clash.html');
    git(cwd, 'commit', '-q', '-m', text);
  }
  git(h.repo, 'fetch', '-q', own, 'main');
  assert.throws(() => git(h.repo, 'merge', '-q', 'FETCH_HEAD'));
  assert.match(readFileSync(file(h, 'clash.html'), 'utf8'), /<<<<<<</, 'the baseline: the merge stopped with markers on disk');
  longAgo(h);
  const head = git(h.repo, 'rev-parse', 'HEAD').trim();
  assert.notEqual(head, from);
  await assert.rejects(openWithHistory(t, h, SYNC), /a merge is in progress/);
  assert.equal(git(h.repo, 'rev-parse', 'HEAD').trim(), head);
  assert.ok(existsSync(marker(h)) && existsSync(path.join(h.repo, '.git', 'MERGE_HEAD')), 'both are as they were');
  writeFileSync(file(h, 'clash.html'), LINES.replace('two', 'two both'));
  git(h.repo, 'add', 'library/clash.html');
  git(h.repo, 'commit', '-q', '-m', 'merged');
  longAgo(h);
  await openWithHistory(t, h, SYNC);
  assertAsBefore(h, git(h.repo, 'rev-parse', 'HEAD').trim());
  assert.equal(readFileSync(file(h, 'clash.html'), 'utf8'), LINES.replace('two', 'two both'));
  assert.equal(readFileSync(file(h, 'empty.html'), 'utf8'), LINES);
});

test('with a merge, a cherry-pick or a revert stopped in the clone nothing is undone, before a cycle and at the start: what is staged stays staged, and the clone is held', async (t) => {
  const { h, l, from } = await behind(t, false);
  const repair = stopPartWay(h, l);
  const half = l.history.git.run;
  // The undoing that follows the failed move cannot finish, so the marker stays for the next cycle.
  l.history.git.run = (cwd, args, options) => (args[0] === 'checkout-index' ? Promise.reject(new GitError('exit', args, { exitCode: 1, stderr: 'the file is locked' })) : half(cwd, args, options));
  assert.equal((await l.sync.runOnce()).state, 'rebase_in_progress');
  repair();
  writeFileSync(file(h, 'later.html'), 'staged by hand');
  git(h.repo, 'add', 'library/later.html');
  longAgo(h);
  const before = git(h.repo, 'status', '--porcelain');
  assert.match(before, /^M {2}library\/later\.html$/m, 'the baseline: it is staged');
  const stopped = [['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']] as const;
  const held = async (check: (kind: string) => Promise<void>) => {
    for (const [name, kind] of stopped) {
      const head = path.join(h.repo, '.git', name);
      writeFileSync(head, `${from}\n`);
      await check(kind);
      assert.deepEqual([git(h.repo, 'status', '--porcelain'), existsSync(head), existsSync(marker(h))], [before, true, true], kind);
      rmSync(head);
    }
  };
  await held(async (kind) => {
    const status = await l.sync.runOnce();
    assert.deepEqual([status.state, status.message.includes(`a ${kind} is in progress`)], ['rebase_in_progress', true], status.message);
    await refused(l.tree.read('a.html'), 'rebase_in_progress', 503);
  });
  await l.close();
  await held((kind) => assert.rejects(openWithHistory(t, h, SYNC), new RegExp(`a ${kind} is in progress`)));
});

test('a marker whose commits the clone does not have is dropped with a line in the log: the clone was made afresh beside the old state folder', async (t) => {
  const { h, l } = await behind(t, true);
  const run = l.history.git.run.bind(l.history.git);
  let left = '';
  l.history.git.run = (cwd, args, options) => {
    if (!isMove(args)) return run(cwd, args, options);
    left = readFileSync(marker(h), 'utf8');
    return Promise.reject(new Error('killed'));
  };
  await l.sync.runOnce();
  await l.close();
  assert.ok(left, 'the baseline: a step was begun, from a commit that was never pushed');
  rmSync(h.repo, { recursive: true });
  git(h.root, 'clone', '-q', h.remote, h.repo);
  writeFileSync(marker(h), left);
  const again = await openWithHistory(t, h, SYNC);
  assert.equal(existsSync(marker(h)), false);
  assert.equal(again.lines.filter((x) => x.msg.startsWith('recovery.marker_dropped')).length, 1);
  assert.equal(git(h.repo, 'status', '--porcelain'), '');
  assert.equal((await again.sync.runOnce()).state, 'ok');
});

test('a marker that does not read, or names a commit that is gone from the clone it was written in, stops the start with its full path and when it may be deleted, wherever HEAD is', async (t) => {
  const { h, from } = await killed(t);
  const gone = JSON.stringify({ from, to: 'deadbeef'.repeat(5) });
  for (const text of ['x{', '{}', '[]', 'null', '\0\0\0', gone, `${gone}\n`]) {
    if (text.endsWith('\n')) git(h.repo, 'commit', '-q', '--allow-empty', '-m', 'HEAD moved by hand');
    writeFileSync(marker(h), text);
    await assert.rejects(openWithHistory(t, h, SYNC), (err: Error) => err.message.includes(path.resolve(marker(h))) && /delete that file/.test(err.message), JSON.stringify(text));
    assert.equal(readFileSync(file(h, 'empty.html'), 'utf8'), '', 'nothing is touched');
    assert.equal(readFileSync(marker(h), 'utf8'), text);
  }
});

test('a library folder that is not there stops the undoing: no part of it is made again, which would read as every other page deleted', async (t) => {
  const { h, from } = await killed(t);
  const away = path.join(h.root, 'away');
  renameSync(file(h, ''), away);
  await assert.rejects(openWithHistory(t, h, SYNC), /could not be undone .*library folder/);
  assert.equal(existsSync(file(h, '')), false);
  assert.ok(existsSync(marker(h)));
  renameSync(away, file(h, ''));
  longAgo(h);
  await openWithHistory(t, h, SYNC);
  assertAsBefore(h, from);
});

/** Has the disk refuse to remove these library files, as Windows does while a program holds one open. Git then only warns, and leaves the file. The returned function lets go of one, or of all. */
function heldOpen(t: TestContext, h: SyncHoard, l: Lib, rels: string[]): (rel?: string) => void {
  let held = rels;
  const bytes = new Map(rels.map((rel) => [rel, readFileSync(file(h, rel))]));
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = async (cwd, args, options) => {
    const result = await run(cwd, args, options);
    if (isMove(args)) for (const rel of held) { mkdirSync(path.dirname(file(h, rel)), { recursive: true }); writeFileSync(file(h, rel), bytes.get(rel)!); }
    return result;
  };
  const { unlink } = fsPromises;
  t.mock.method(fsPromises, 'unlink', async (target: string) => {
    // the server asks by the clone's real path
    if (held.some((rel) => path.join(realpathSync(h.repo), 'library', rel) === target)) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    return unlink(target);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return (rel) => { held = rel ? held.filter((r) => r !== rel) : []; };
}

test('a page the laptop deleted or renamed does not come back while a program holds the old file open: the cycle says which, everything else has arrived, and a later start or cycle removes it', async (t) => {
  const h = syncHoard(t, { 'library/old/open.html': LINES, 'library/gone.html': `${LINES}gone`, 'library/typed.html': `${LINES}typed` });
  let l = await openWithHistory(t, h, SYNC);
  pushFrom(h.other, { 'library/old/open.html': null, 'library/renamed.html': LINES, 'library/gone.html': null, 'library/typed.html': null, 'library/new.html': 'new' });
  const close = heldOpen(t, h, l, ['old/open.html', 'gone.html', 'typed.html']);
  const before = l.tree.currentSeq();
  const run = l.history.git.run.bind(l.history.git);
  // The program saves one of them just after the move: those words are the person's.
  l.history.git.run = async (cwd, args, options) => { const r = await run(cwd, args, options); if (isMove(args)) writeFileSync(file(h, 'typed.html'), 'typed in the program'); return r; };
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'error');
  assert.match(status.message, /library\/gone\.html, library\/old\/open\.html/);
  assert.doesNotMatch(status.message, /typed/);
  assert.deepEqual(l.tree.changes(before, 500).changes.map((c) => c.path).sort(), ['new.html', 'renamed.html', 'typed.html'], 'what arrived is raised');
  assert.equal((await l.tree.read('new.html')).bytes.toString(), 'new', 'the library is not held');
  assert.ok(existsSync(marker(h)));
  await assert.rejects(l.tree.exclusive(() => l.history.commit('idle')), /not committed/);
  let ran = false;
  await refused(l.history.around(['new.html'], async () => { ran = true; }, 'author'), 'rebase_in_progress', 503);
  assert.equal(ran, false, 'a rename or a librarian edit is told to try again, and changes nothing');
  longAgo(h);
  assert.equal((await l.sync.runOnce()).state, 'error', 'and again while it is open');
  await l.close();

  const moved = git(h.repo, 'rev-parse', 'HEAD');
  l = await openWithHistory(t, h, SYNC);
  assert.ok(existsSync(file(h, 'gone.html')) && existsSync(file(h, 'old/open.html')) && existsSync(marker(h)), 'a start with both still open goes ahead');
  await l.close();
  close('gone.html');
  longAgo(h);
  l = await openWithHistory(t, h, SYNC);
  assert.deepEqual([existsSync(file(h, 'gone.html')), existsSync(file(h, 'old/open.html')), existsSync(marker(h))], [false, true, true], 'the next start removes the one let go');
  assert.equal(git(h.repo, 'rev-parse', 'HEAD'), moved, 'and neither start commits');
  close();
  assert.equal((await l.sync.runOnce()).state, 'ok', 'as the next cycle does the other');
  assert.deepEqual([existsSync(file(h, 'old')), existsSync(marker(h))], [false, false]);
  assert.deepEqual(git(h.remote, 'ls-tree', '-r', '--name-only', 'main', 'library').trim().split('\n').map((p) => p.slice('library/'.length)), ['new.html', 'renamed.html', 'typed.html', 'wiki/shared.html']);
  assert.equal(git(h.remote, 'show', 'main:library/typed.html'), 'typed in the program');
  assert.ok(['old/open.html', 'gone.html'].every((p) => l.tree.version(p) === null));
  assert.equal(git(h.repo, 'log', '--format=', '--diff-filter=A', '--name-only', '--', 'library/gone.html').trim(), 'library/gone.html', 'it was only ever added once');
});

test('a lock a person\'s git takes while a deleted page is held open is left to them, and the cycles do not wait for it', async (t) => {
  const { h, l } = await behind(t, false);
  const close = heldOpen(t, h, l, ['gone.html']);
  assert.match((await l.sync.runOnce()).message, /held open by a program.*gone\.html/, 'the baseline');
  const lock = path.join(h.repo, '.git', 'index.lock');
  writeFileSync(lock, 'a commit with its editor open');
  const start = Date.now();
  assert.match((await l.sync.runOnce()).message, /held open by a program.*gone\.html/);
  assert.ok(Date.now() - start < 8000, 'the step ended long ago, so there is no git to outlast');
  assert.equal(readFileSync(lock, 'utf8'), 'a commit with its editor open');
  rmSync(lock);
  close();
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assertMerged(h, false);
});

test('a deleted page saved just before it would be removed keeps its words', async (t) => {
  const { h, l } = await behind(t, false);
  const close = heldOpen(t, h, l, ['gone.html']);
  const run = l.history.git.run.bind(l.history.git);
  let saved = 0;
  l.history.git.run = async (cwd, args, options) => {
    const r = await run(cwd, args, options);
    // The last thing git is asked before the removal: the page was compared by then, and held the old text.
    if (args[0] === 'ls-tree' && args.at(-1) === 'HEAD' && existsSync(marker(h))) { saved += 1; close(); writeFileSync(file(h, 'gone.html'), 'typed just now'); }
    return r;
  };
  await l.sync.runOnce();
  assert.equal(saved, 1, 'the baseline: it was saved in that moment');
  assert.equal(readFileSync(file(h, 'gone.html'), 'utf8'), 'typed just now');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(git(h.remote, 'show', 'main:library/gone.html'), 'typed just now');
});

test('a deleted page a program lets go of within moments is gone in the same cycle, and the clients hear of it', async (t) => {
  const { h, l } = await behind(t, false);
  const close = heldOpen(t, h, l, ['gone.html']);
  const before = l.tree.currentSeq();
  const run = l.history.git.run.bind(l.history.git);
  let there = false;
  l.history.git.run = async (cwd, args, options) => { const r = await run(cwd, args, options); if (isMove(args)) { there = existsSync(file(h, 'gone.html')); setTimeout(() => close(), 100); } return r; };
  const status = await l.sync.runOnce();
  assert.ok(there, 'the baseline: git left the file');
  assert.equal(status.state, 'ok', status.message);
  assertMerged(h, false);
  assert.ok(l.tree.changes(before, 500).changes.some((c) => c.path === 'gone.html' && c.version === null));
});

test('a page renamed only by case is never taken for a deleted one that stayed: a disk that folds case finds it under its old name too', async (t) => {
  const { h, l } = await behind(t, false);
  // By `git mv`: on a disk that folds case, removing one spelling and writing the other looks to git like no change.
  git(h.other, 'mv', 'library/later.html', 'library/Later.html');
  git(h.other, 'commit', '-q', '-m', 'renamed');
  git(h.other, 'push', '-q', 'origin', 'main');
  const run = l.history.git.run.bind(l.history.git);
  // What such a disk shows: the old name is there, with the page's text as it was.
  l.history.git.run = async (cwd, args, options) => { const r = await run(cwd, args, options); if (isMove(args)) writeFileSync(file(h, 'later.html'), LINES); return r; };
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(readFileSync(file(h, 'later.html'), 'utf8'), LINES);
  assert.equal(existsSync(marker(h)), false);
});

test('a server that is only behind moves to the remote\'s commit and makes none of its own', async (t) => {
  const { h, l } = await behind(t, false);
  const theirs = git(h.remote, 'rev-parse', 'main');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.deepEqual([git(h.repo, 'rev-parse', 'HEAD'), git(h.remote, 'rev-parse', 'main')], [theirs, theirs]);
  assertMerged(h, false);
});

for (const [when, held] of [['', false], [', nor when a page held open after the move before it had spared the cycles that wait', true]] as const) {
  test(`after a move that ran out of time nothing is put back while its git may still be writing${when}`, async (t) => {
    const { h, l, from } = await behind(t, false);
    if (held) {
      const close = heldOpen(t, h, l, ['gone.html']);
      assert.match((await l.sync.runOnce()).message, /held open by a program/);
      close();
      git(h.repo, 'reset', '-q', '--hard', from);
    }
    const run = l.history.git.run.bind(l.history.git);
    let writing: NodeJS.Timeout | undefined;
    let turns = 0;
    l.history.git.run = (cwd, args, options) => {
      if (!isMove(args)) return run(cwd, args, options);
      halfWritten(h);
      // The git that is left writes for a second more, and its files then lie still for another before they look old.
      writing = setInterval(() => {
        assert.equal(existsSync(file(h, 'missing.html')), false, 'put back beside a live git');
        turns += 1;
        if (turns <= 10) writeFileSync(file(h, 'a.html'), LAPTOP);
        if (turns < 20) return;
        clearInterval(writing);
        longAgo(h);
      }, 100);
      return Promise.reject(new GitError('timeout', args, {}));
    };
    t.after(() => clearInterval(writing));
    const status = await l.sync.runOnce();
    assert.equal(status.state, 'error', status.message);
    assert.equal(turns, 20, 'it waited until the clone had been quiet');
    assertAsBefore(h, from);
  });
}

test('where git writes other line endings than it stores, half-written files are still known for git\'s own', async (t) => {
  const { h, from } = await killed(t, ['core.autocrlf=true'], '\r\n');
  assert.match(readFileSync(file(h, 'a.html'), 'utf8'), /\r\n/, 'the baseline: the disk holds other bytes than the blob');
  const l = await openWithHistory(t, h, SYNC);
  assertAsBefore(h, from);
  assert.equal(readFileSync(file(h, 'cut.html'), 'utf8'), LINES.replaceAll('\n', '\r\n'));
  assert.equal(l.lines.some((x) => x.msg.startsWith('recovery.left')), false);
});

test('a step that was whole when the server died is kept, whether HEAD is at its commit or a later one: only the marker goes, and a page deleted or cut short by hand since stays so', async (t) => {
  for (const later of [false, true]) {
    const { h, to } = await killed(t);
    git(h.repo, 'reset', '-q', '--hard', to);
    if (later) git(h.repo, 'commit', '-q', '--allow-empty', '-m', 'by hand');
    const head = git(h.repo, 'rev-parse', 'HEAD').trim();
    rmSync(file(h, 'a.html'));
    writeFileSync(file(h, 'cut.html'), LAPTOP.slice(0, 34));
    longAgo(h);
    const l = await openWithHistory(t, h, SYNC);
    assert.equal(git(h.repo, 'rev-parse', 'HEAD~1').trim(), head, 'the start commits what was done by hand');
    assert.deepEqual([existsSync(marker(h)), existsSync(file(h, 'a.html'))], [false, false]);
    assert.equal((await l.tree.read('cut.html')).bytes.toString(), LAPTOP.slice(0, 34));
    assert.equal(git(h.repo, 'status', '--porcelain').trim(), '');
    assert.equal(l.lines.some((x) => x.msg.startsWith('recovery.')), false);
  }
});

test('a move that git says failed after HEAD had moved counts as made: its changes reach the clients in the same cycle', async (t) => {
  const { h, l } = await behind(t, true);
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = async (cwd, args, options) => {
    const out = await run(cwd, args, options);
    if (isMove(args)) throw new GitError('exit', args, { exitCode: 1, stderr: 'too late to matter' });
    return out;
  };
  const { seq } = await l.tree.state();
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);
  assert.match(status.message, /1 file clashed/);
  assert.ok(l.tree.changes(seq, 500).changes.some((c) => c.path === 'a.html'));
  assert.equal(existsSync(marker(h)), false);
  assertMerged(h, true);
});

test('a clone with no commit yet takes the remote\'s, and goes back to nothing when that stops part way', async (t) => {
  const h = syncHoard(t);
  const repo = path.join(h.root, 'fresh');
  git(h.root, 'init', '-q', '-b', 'main', repo);
  git(repo, 'remote', 'add', 'origin', h.remote);
  mkdirSync(path.join(repo, 'library'));
  h.repo = repo;
  const l = await openWithHistory(t, h, SYNC);
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = (cwd, args, options) => {
    if (!isMove(args)) return run(cwd, args, options);
    git(repo, 'read-tree', '-u', '-m', 'FETCH_HEAD');
    writeFileSync(file(h, 'wiki/shared.html'), 'sha');
    return Promise.reject(new GitError('exit', args, { exitCode: 1, stderr: 'error: unable to create file' }));
  };
  assert.equal((await l.sync.runOnce()).state, 'error');
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.equal(existsSync(file(h, 'wiki/shared.html')), false);
  l.history.git.run = run;
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);
  assert.equal((await l.tree.read('wiki/shared.html')).bytes.toString(), 'shared v1');
});

test('an untracked file in the way of the move is named and left as it is, and nothing is written', async (t) => {
  const { h, l, from } = await behind(t, false);
  git(h.repo, 'config', 'status.showUntrackedFiles', 'no');
  writeFileSync(path.join(h.repo, 'in-the-way.md'), 'mine');
  pushFrom(h.other, { 'in-the-way.md': 'theirs' });
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'error', status.message);
  assert.equal(readFileSync(path.join(h.repo, 'in-the-way.md'), 'utf8'), 'mine');
  assertAsBefore(h, from);
});

test('a lock is left alone while the clone still changes, and one older than the step is never the server\'s to remove', async (t) => {
  const { h } = await killed(t);
  const lock = path.join(h.repo, '.git', 'index.lock');
  writeFileSync(lock, '');
  const early = Date.now() / 1000 - 7200;
  longAgo(h);
  utimesSync(lock, early, early);
  // The files are put back without the index, which never moved; the recovered commit then fails on the lock, or finds nothing.
  await openWithHistory(t, h, SYNC).catch(() => {});
  assert.ok(existsSync(lock), 'an older lock stays');
  rmSync(lock);

  const second = await killed(t);
  const held = path.join(second.h.repo, '.git', 'index.lock');
  writeFileSync(held, '');
  let opened = false;
  const opening = openWithHistory(t, second.h, SYNC).then((l) => { opened = true; return l; });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.deepEqual([opened, existsSync(held)], [false, true], 'a lock written a moment ago may have a live git behind it');
  assert.equal(readFileSync(file(second.h, 'empty.html'), 'utf8'), '', 'and nothing is put back under it');
  renameSync(held, `${held}.done`); // that git ends
  longAgo(second.h);
  await opening;
  assert.equal(readFileSync(file(second.h, 'empty.html'), 'utf8'), LINES);
});

test('files that cannot be put back hold every read, write and commit until a cycle puts them back', async (t) => {
  const { h, l, from } = await behind(t, false);
  const repair = stopPartWay(h, l);
  const half = l.history.git.run;
  l.history.git.run = (cwd, args, options) => (args[0] === 'checkout-index' ? Promise.reject(new GitError('exit', args, { exitCode: 1, stderr: 'the file is locked' })) : half(cwd, args, options));
  const [seq, last] = [l.tree.currentSeq(), l.history.lastCommit()];
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'rebase_in_progress');
  assert.match(status.message, /git checkout-index failed; the server's log has its words/);
  assert.match(status.message, /library reads and writes are refused/);
  assert.ok(l.lines.some((x) => x.level === 'error' && x.msg.startsWith('sync.stuck') && /the file is locked/.test(String(x.message))), 'an error says so, with git\'s words');
  assert.ok(existsSync(marker(h)), 'the marker stays, so a restart undoes it too');
  assert.equal(readFileSync(file(h, 'empty.html'), 'utf8'), '', 'the baseline: the library is half written');
  await refused(l.tree.read('a.html'), 'rebase_in_progress', 503);
  await refused(l.tree.put('a.html', Buffer.from('x'), { ifMatch: l.tree.version('a.html')! }), 'rebase_in_progress', 503);
  await assert.rejects(l.tree.exclusive(() => l.history.commit('idle')), /not committed until it is undone/);
  longAgo(h); // or each cycle would first wait to see that no git is left
  assert.equal((await l.sync.runOnce()).state, 'rebase_in_progress', 'and still does at the next cycle');
  await refused(l.tree.read('a.html'), 'rebase_in_progress', 503);
  assert.deepEqual([l.tree.currentSeq(), l.history.lastCommit()], [seq, last], 'nothing half written is raised or committed');
  assert.equal(git(h.repo, 'rev-parse', 'HEAD').trim(), from);
  repair();
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal((await l.tree.read('a.html')).bytes.toString(), LAPTOP, 'and reads are answered again');
  assertMerged(h, false);
});

test('a library that cannot be put back stops the start with an error that says so, and the marker stays for the next one', async (t) => {
  const { h, from, to } = await killed(t);
  // A lock from before the step is not the server's to remove, and it keeps the index from being put back.
  git(h.repo, 'add', '-A');
  const lock = path.join(h.repo, '.git', 'index.lock');
  writeFileSync(lock, '');
  longAgo(h);
  utimesSync(lock, 1, 1);
  await assert.rejects(openWithHistory(t, h, SYNC), /stopped part way in .* and could not be undone .*git reset/);
  assert.deepEqual(JSON.parse(readFileSync(marker(h), 'utf8')), { from, to });
  rmSync(lock);
  longAgo(h);
  await openWithHistory(t, h, SYNC);
  assertAsBefore(h, from);
});
