// Rule: every commit names who applied it. The author's commits carry the identity
// from git config, the librarian's the one in the plugin settings; with no identity
// there is no commit, never a guessed one; an unchanged library makes no commit.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { commitAll, SUBJECTS, whoFor, type Reason } from '../../../../server/history/commit.ts';
import { GitError } from '../../../../server/history/runner.ts';
import { isolateGitConfig, log, tempDir, tempLibrary } from './git-support.ts';

const librarian = { name: 'Librarian', email: 'librarian@neo-hoard.invalid' };

test('an author commit carries the identity from git config and names its reason', async (t) => {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const { library, git } = tempLibrary(t);
  await git.run(library, ['init', '-q']);
  const made = await commitAll(git, library, { who: 'author', reason: 'idle', librarian });
  assert.ok(made);
  assert.equal(made.files, 3);
  assert.deepEqual(await log(git, library, '%an <%ae>|%cn'), ['Ada Author <ada@example.com>|Ada Author']);
  assert.deepEqual(await log(git, library, '%(trailers:key=Neo-Checkpoint,valueonly)'), ['idle']);
});

test('a librarian commit carries the librarian identity, not the author\'s', async (t) => {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const { library, git, write } = tempLibrary(t);
  await git.run(library, ['init', '-q']);
  await commitAll(git, library, { who: 'author', reason: 'idle', librarian });
  write('book-fox-1/chapters/c1.html', '<p>One.</p><p>Two, amended.</p>');
  await commitAll(git, library, { who: 'librarian', reason: 'librarian-after', librarian });
  assert.deepEqual(await log(git, library, '%an <%ae>|%cn <%ce>'), [
    'Librarian <librarian@neo-hoard.invalid>|Librarian <librarian@neo-hoard.invalid>',
    'Ada Author <ada@example.com>|Ada Author <ada@example.com>',
  ]);
});

test('an author identity in the settings wins over git config', async (t) => {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const { library, git } = tempLibrary(t);
  await git.run(library, ['init', '-q']);
  await commitAll(git, library, {
    who: 'author', reason: 'idle', librarian, author: { name: 'Pen Name', email: 'pen@example.com' },
  });
  assert.deepEqual(await log(git, library, '%an <%ae>'), ['Pen Name <pen@example.com>']);
});

test('with no identity anywhere the commit fails and nothing is guessed', async (t) => {
  isolateGitConfig(t, null);
  // Without user.useConfigOnly, git would take EMAIL and the login name as an identity.
  const savedEmail = process.env.EMAIL;
  process.env.EMAIL = 'guess@machine';
  t.after(() => {
    if (savedEmail === undefined) delete process.env.EMAIL;
    else process.env.EMAIL = savedEmail;
  });
  const { library, git } = tempLibrary(t);
  await git.run(library, ['init', '-q']);
  const err = await commitAll(git, library, { who: 'author', reason: 'idle', librarian }).then(
    () => assert.fail('resolved'),
    (e: unknown) => e,
  );
  assert.ok(err instanceof GitError);
  assert.equal(err.kind, 'exit');
  const head = await git.run(library, ['rev-parse', '--verify', '-q', 'HEAD']).catch((e: GitError) => e);
  assert.ok(head instanceof GitError, 'no commit was made');
});

test('an unchanged library makes no commit', async (t) => {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const { library, git } = tempLibrary(t);
  await git.run(library, ['init', '-q']);
  assert.ok(await commitAll(git, library, { who: 'author', reason: 'idle', librarian }));
  assert.equal(await commitAll(git, library, { who: 'author', reason: 'idle', librarian }), null);
  assert.equal((await log(git, library, '%H')).length, 1);
});

test('a book that holds a repository of its own is left out and reported', async (t) => {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const { library, git, write } = tempLibrary(t);
  await git.run(library, ['init', '-q']);
  write('book-owl-2/book.json', '{"id":"book-owl-2","chapterOrder":[]}');
  mkdirSync(path.join(library, 'book-owl-2', 'chapters'));
  await git.run(path.join(library, 'book-owl-2'), ['init', '-q']);
  const made = await commitAll(git, library, { who: 'author', reason: 'idle', librarian });
  assert.ok(made);
  assert.deepEqual(made.leftOut, ['book-owl-2']);
  const { stdout } = await git.run(library, ['ls-files']);
  assert.ok(!stdout.includes('book-owl-2'), stdout);
  assert.ok(stdout.includes('book-fox-1/chapters/c1.html'));
});

// Rule: a commit that names paths holds only those paths. The librarian's commit names
// the chapter it edited, so what the writer saved elsewhere meanwhile stays the author's.
test('a commit naming paths leaves every other change for the next commit', async (t) => {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const { library, git, write } = tempLibrary(t);
  await git.run(library, ['init', '-q']);
  await commitAll(git, library, { who: 'author', reason: 'idle', librarian });
  write('book-fox-1/chapters/c1.html', '<p>One.</p><p>Two, amended.</p>');
  write('book-fox-1/chapters/c2.html', '<p>Typed elsewhere.</p>');
  write('book-fox-1/book.json', '{"id":"book-fox-1","chapterOrder":["c1","c2"]}');
  await git.run(library, ['add', 'book-fox-1/chapters/c2.html']); // staged already, as by a commit that failed
  const made = await commitAll(git, library, {
    who: 'librarian', reason: 'librarian-after', librarian, paths: ['book-fox-1/chapters/c1.html'],
  });
  assert.ok(made);
  assert.equal(made.files, 1);
  const { stdout: shown } = await git.run(library, ['show', '--name-only', '--format=%an', 'HEAD']);
  assert.deepEqual(shown.split('\n').filter(Boolean), ['Librarian', 'book-fox-1/chapters/c1.html']);
  const { stdout: left } = await git.run(library, ['status', '--porcelain']);
  assert.deepEqual(left.split('\n').filter(Boolean).sort(), [' M book-fox-1/book.json', 'A  book-fox-1/chapters/c2.html']);
});

test('a commit naming paths that did not change makes no commit, even with other changes', async (t) => {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const { library, git, write } = tempLibrary(t);
  await git.run(library, ['init', '-q']);
  await commitAll(git, library, { who: 'author', reason: 'idle', librarian });
  write('book-fox-1/chapters/c2.html', '<p>Typed elsewhere.</p>');
  const made = await commitAll(git, library, {
    who: 'librarian', reason: 'librarian-after', librarian, paths: ['book-fox-1/chapters/c1.html'],
  });
  assert.equal(made, null);
  assert.equal((await log(git, library, '%H')).length, 1);
});

// Rule: a merge the writer made in a library that is its own repository is committed whole,
// with both parents, and every file it brings is judged; outside a merge the same library
// keeps a held file out.
test('a settled merge is judged and committed whole, a held file included', async (t) => {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const { library, git, write } = tempLibrary(t);
  await git.run(library, ['init', '-q']);
  const judged: string[][] = [];
  const gate = { held: () => ['wiki/held.html'], judge: (names: readonly string[]) => { judged.push([...names].sort()); }, refuse: () => assert.fail('refused') };
  const save = () => commitAll(git, library, { who: 'author', reason: 'idle', librarian, gate });
  await save();
  await git.run(library, ['checkout', '-q', '-b', 'away']);
  write('wiki/held.html', '<p>Held.</p>');
  write('wiki/away.html', '<p>Away.</p>');
  await git.run(library, ['add', '-A']);
  await git.run(library, ['commit', '-q', '-m', 'away']);
  await git.run(library, ['checkout', '-q', '-']);
  write('wiki/held.html', '<p>Held.</p>');
  write('wiki/here.html', '<p>Here.</p>');
  assert.equal((await save())?.files, 1, 'outside a merge the held file stays out');
  assert.deepEqual(judged.pop(), ['wiki/here.html']);
  assert.equal((await git.run(library, ['status', '--porcelain'])).stdout, '?? wiki/held.html\n');
  rmSync(path.join(library, 'wiki/held.html'));

  await git.run(library, ['merge', '-q', '--no-commit', '--no-ff', 'away']);
  const made = await save();
  assert.ok(made);
  assert.deepEqual(judged.pop(), ['wiki/away.html', 'wiki/held.html']);
  assert.equal((await git.run(library, ['show', '-s', '--format=%P', 'HEAD'])).stdout.trim().split(' ').length, 2);
  assert.equal((await git.run(library, ['status', '--porcelain'])).stdout, '');
});

test('a settled merge in a linked work tree is committed whole too', async (t) => {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const { library, git, write } = tempLibrary(t);
  await git.run(library, ['init', '-q']);
  await commitAll(git, library, { who: 'author', reason: 'idle', librarian });
  const linked = path.join(tempDir(t), 'linked');
  await git.run(library, ['worktree', 'add', '-q', '-b', 'linked', linked]);
  write('wiki/away.html', '<p>Away.</p>');
  await commitAll(git, library, { who: 'author', reason: 'idle', librarian });
  const { stdout: away } = await git.run(library, ['rev-parse', 'HEAD']);
  await git.run(linked, ['merge', '-q', '--no-commit', '--no-ff', away.trim()]);
  const made = await commitAll(git, linked, { who: 'author', reason: 'idle', librarian });
  assert.equal(made?.files, 1);
  assert.equal((await git.run(linked, ['show', '-s', '--format=%P', 'HEAD'])).stdout.trim().split(' ').length, 2);
});

test('a cherry-pick stopped on a conflict and settled is committed whole; a commit of named paths meanwhile stages nothing', async (t) => {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const { library, git, write } = tempLibrary(t);
  await git.run(library, ['init', '-q']);
  const save = (paths?: string[]) => commitAll(git, library, { who: 'author', reason: 'idle', librarian, paths });
  write('wiki/a.html', '<p>Base.</p>');
  await save();
  await git.run(library, ['checkout', '-q', '-b', 'away']);
  write('wiki/a.html', '<p>Away.</p>');
  write('wiki/away.html', '<p>Away.</p>');
  await save();
  await git.run(library, ['checkout', '-q', '-']);
  write('wiki/a.html', '<p>Here.</p>');
  await save();
  await assert.rejects(git.run(library, ['cherry-pick', 'away']), 'the cherry-pick must stop on a conflict');
  const stopped = path.join(library, '.git', 'CHERRY_PICK_HEAD');
  assert.ok(existsSync(stopped), 'the baseline is stopped');

  write('wiki/a.html', '<p>Settled.</p>');
  write('wiki/new.html', '<p>New.</p>');
  const index = async () => (await git.run(library, ['ls-files', '--stage'])).stdout;
  const before = await index();
  await assert.rejects(save(['wiki/new.html']), /A cherry-pick is in progress/);
  assert.equal(await index(), before);

  assert.equal((await save())?.files, 3);
  assert.equal(existsSync(stopped), false);
  assert.equal((await git.run(library, ['status', '--porcelain'])).stdout, '');
  assert.equal((await git.run(library, ['show', 'HEAD:wiki/a.html'])).stdout, '<p>Settled.</p>');
});

test('a revert stopped in a library that is its own repository is still committed', async (t) => {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const { library, git, write } = tempLibrary(t);
  await git.run(library, ['init', '-q']);
  const save = () => commitAll(git, library, { who: 'author', reason: 'idle', librarian });
  for (const text of ['Base.', 'One.', 'Two.']) {
    write('wiki/a.html', `<p>${text}</p>`);
    await save();
  }
  await assert.rejects(git.run(library, ['revert', 'HEAD~1']), 'the revert must stop on a conflict');
  assert.ok(existsSync(path.join(library, '.git', 'REVERT_HEAD')), 'the baseline is stopped');
  write('wiki/a.html', '<p>Settled.</p>');
  assert.equal((await save())?.files, 1);
  assert.equal((await git.run(library, ['status', '--porcelain'])).stdout, '');
});

test('a subject starts `librarian:` exactly when the commit is the librarian\'s', () => {
  const reasons = Object.keys(SUBJECTS) as Reason[];
  assert.ok(reasons.some((r) => whoFor(r) === 'librarian') && reasons.some((r) => whoFor(r) === 'author'));
  for (const r of reasons) assert.equal(/^librarian: \S/.test(SUBJECTS[r]), whoFor(r) === 'librarian', r);
});
