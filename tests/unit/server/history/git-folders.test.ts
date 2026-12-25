// Rule: when the library is a list of names at the top of the clone, a commit takes what is
// below those names and nothing else, whatever else there is changed or staged, and it can
// be made whichever of the listed names exist.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../../server/folders.ts';
import { commitAll, type CommitOptions } from '../../../../server/history/commit.ts';
import { Gate } from '../../../../server/history/gate.ts';
import { libraryNames, type LibraryRepo } from '../../../../server/history/pathspec.ts';
import { createGit, type Git } from '../../../../server/history/runner.ts';
import { keepHistory } from '../../../../server/history/start.ts';
import { LIST, seedVault, UNSERVED, write } from '../vault.ts';
import { isolateGitConfig, tempDir } from './git-support.ts';

const librarian = { name: 'Librarian', email: 'librarian@neo-hoard.invalid' };
type T = { after(fn: () => void): void };

/** A clone served by list, with the unserved files committed and every served folder still to be made. */
function listed(t: T) {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const top = realpathSync(tempDir(t, 'neo-list-'));
  const git = createGit({ hooksPath: mkdtempSync(path.join(tempDir(t), 'hooks-')) });
  const run = (...args: string[]) => execFileSync('git', args, { cwd: top, encoding: 'utf8' });
  run('init', '-q');
  for (const [rel, text] of Object.entries(UNSERVED)) write(top, rel, text);
  run('add', '-A');
  run('commit', '-q', '-m', 'seed');
  const repo: LibraryRepo = { top, prefix: '', library: top, ignore: ['.neo-tmp-*'], folders: listFolders(LIST) };
  const save = (extra: Partial<CommitOptions> = {}) => commitAll(git, repo, { who: 'author', reason: 'idle', librarian, ...extra });
  const lines = (...args: string[]) => run(...args).split('\n').filter(Boolean).sort();
  /** The files of the last commit, with what it did to each. */
  const taken = () => lines('show', '--name-status', '--no-renames', '--format=', 'HEAD').map((l) => l.replace('\t', ' '));
  const status = () => lines('status', '--porcelain');
  return { top, repo, git, run, save, taken, status };
}

/** Changes what is not served in each way a work tree can: modified, untracked, staged. */
function disturb(top: string, run: (...args: string[]) => string): string[] {
  write(top, '_meta/tool.py', 'print(2)\n');
  write(top, '.claude/new', 'untracked');
  write(top, 'secret.txt', 'changed');
  write(top, '_deprecated/staged.html', 'staged');
  run('add', '_deprecated/staged.html');
  return [' M _meta/tool.py', ' M secret.txt', '?? .claude/new', 'A  _deprecated/staged.html'];
}

test('a commit of a list takes what is below the listed names, and leaves everything else as it was', async (t) => {
  const { top, run, save, taken, status } = listed(t);
  seedVault(top);
  const left = disturb(top, run);
  assert.equal((await save())?.files, 6);
  assert.deepEqual(taken(), ['A .neo/pages/lore/b.json', 'A INDEX.html', 'A book-1/book.json', 'A inbox/a.html', 'A library.json', 'A lore/b.html']);
  assert.deepEqual(status(), [...left].sort());
});

test('a list with nothing of it in the clone commits nothing, not even what is changed beside it', async (t) => {
  const { top, run, save, status } = listed(t);
  const left = disturb(top, run);
  const head = run('rev-parse', 'HEAD');
  assert.equal(await save(), null);
  assert.equal(run('rev-parse', 'HEAD'), head);
  assert.deepEqual(status(), [...left].sort());
});

test('a commit goes through when a listed folder is empty, holds only ignored files, or holds only held ones', async (t) => {
  const { top, run, save, taken } = listed(t);
  write(top, '.gitignore', '*.log\n');
  run('add', '.gitignore');
  run('commit', '-q', '-m', 'ignore');
  mkdirSync(path.join(top, 'lore'));
  write(top, 'sources/run.log', 'ignored by git');
  write(top, 'projects/scratch.tmp', 'ignored by the history');
  write(top, 'projects/.neo-tmp-x', 'the tree\'s own');
  write(top, 'writing/held.html', 'held');
  write(top, 'book-own/book.json', '{}');
  execFileSync('git', ['init', '-q', path.join(top, 'book-own')]);
  write(top, 'inbox/a.html', 'a');
  const gate = { held: () => ['writing/held.html'], judge: () => {}, refuse: () => assert.fail('refused') };
  const made = await save({ gate });
  assert.deepEqual(made?.leftOut, ['book-own']);
  assert.deepEqual(taken(), ['A inbox/a.html']);
});

test('the deletion of a whole listed folder is committed, whether or not it is staged already', async (t) => {
  const { top, run, save, taken, status } = listed(t);
  seedVault(top);
  write(top, 'writing/c.html', 'c');
  await save();
  rmSync(path.join(top, 'lore'), { recursive: true });
  rmSync(path.join(top, 'INDEX.html'));
  assert.equal((await save())?.files, 2);
  assert.deepEqual(taken(), ['D INDEX.html', 'D lore/b.html']);
  // as a commit that failed after its add leaves it: gone from the work tree and from the index
  run('rm', '-q', '-r', 'writing');
  run('rm', '-q', 'library.json');
  assert.equal((await save())?.files, 2);
  assert.deepEqual(taken(), ['D library.json', 'D writing/c.html']);
  assert.deepEqual(status(), []);
});

test('a tracked file is committed though the clone\'s ignore file names its folder or it', async (t) => {
  const { top, save, taken } = listed(t);
  write(top, 'inbox/a.html', 'a');
  write(top, 'INDEX.html', 'i');
  await save();
  write(top, '.gitignore', 'inbox/\nINDEX.html\n');
  write(top, 'inbox/a.html', 'a, changed');
  write(top, 'inbox/ignored.html', 'left out');
  write(top, 'INDEX.html', 'i, changed');
  assert.equal((await save())?.files, 2);
  assert.deepEqual(taken(), ['M INDEX.html', 'M inbox/a.html']);
});

test('a commit of named paths takes those of a list and no others', async (t) => {
  const { top, run, save, taken, status } = listed(t);
  seedVault(top);
  const left = disturb(top, run);
  assert.equal((await save({ paths: ['lore/b.html'] }))?.files, 1);
  assert.deepEqual(taken(), ['A lore/b.html']);
  assert.ok(status().includes('?? inbox/'));
  // something served is staged, so a commit that took the index as it is would show
  run('add', 'inbox/a.html');
  const head = run('rev-parse', 'HEAD');
  assert.equal(await save({ paths: [] }), null, 'no path named takes nothing, not everything');
  assert.equal(run('rev-parse', 'HEAD'), head);
  for (const line of [...left, 'A  inbox/a.html']) assert.ok(status().includes(line), line);
});

test('a commit of named paths takes a tracked one the clone\'s ignore file names, and leaves out what git or the history ignores, one named or many', async (t) => {
  const { top, run, save, taken } = listed(t);
  seedVault(top);
  await save();
  write(top, '.gitignore', 'lore/\n');
  run('add', '.gitignore');
  run('commit', '-q', '-m', 'ignore');
  const change = (text: string) => { for (const p of ['lore/b.html', 'lore/new.html', 'inbox/x.tmp', 'inbox/a.html']) write(top, p, text); };
  change('one');
  assert.equal(await save({ paths: ['lore/new.html'] }), null);
  assert.equal(await save({ paths: ['inbox/x.tmp'] }), null);
  assert.equal((await save({ paths: ['lore/b.html'] }))?.files, 1);
  assert.deepEqual(taken(), ['M lore/b.html']);
  change('two');
  assert.equal((await save({ paths: ['lore/b.html', 'lore/new.html'] }))?.files, 1);
  assert.deepEqual(taken(), ['M lore/b.html']);
  assert.equal((await save({ paths: ['inbox/x.tmp', 'inbox/a.html'] }))?.files, 1);
  assert.deepEqual(taken(), ['M inbox/a.html']);
});

test('during a merge of the clone a commit of a list is refused and nothing is staged', async (t) => {
  const { top, run, save, status } = listed(t);
  run('checkout', '-q', '-b', 'away');
  write(top, 'away.txt', 'away');
  run('add', 'away.txt');
  run('commit', '-q', '-m', 'away');
  run('checkout', '-q', '-');
  run('merge', '-q', '--no-commit', '--no-ff', 'away');
  seedVault(top);
  const before = status();
  await assert.rejects(save(), /A merge is in progress/);
  assert.deepEqual(status(), before);
});

test('keep history writes nothing into a clone served by list', async (t) => {
  const { repo, git, status } = listed(t);
  await assert.rejects(keepHistory(git, repo, { librarian }), /larger repository/);
  assert.deepEqual(status(), []);
});

test('a name git reports that the list does not serve is dropped and logged', (t) => {
  const { repo } = listed(t);
  const logged: unknown[] = [];
  const names = libraryNames(repo, ['inbox/a.html', '_meta/tool.py', 'secret.txt', 'INDEX.html', 'Lore/x.html'], (level, message, data) => logged.push([level, message, data]));
  assert.deepEqual(names, ['inbox/a.html', 'INDEX.html']);
  assert.deepEqual((logged[0] as [string, string, { names: string[] }])[2].names, ['_meta/tool.py', 'secret.txt', 'Lore/x.html']);
});

// Rule: one name that is not what the list or the commit takes it for (a link, a file where
// a folder was, a folder where a file was) stops no commit of the rest.

test('a listed name that is a link is left out of commits, the rest goes in, and each change of such names is logged once', async (t) => {
  const { top, run, save, taken } = listed(t);
  seedVault(top);
  await save();
  const logged: unknown[] = [];
  const log = (_level: string, message: string, data?: unknown) => { if (message.startsWith('git.linked_left_out')) logged.push((data as { names: string[] }).names); };
  const next = async (text: string) => { write(top, 'inbox/a.html', text); assert.equal((await save({ log }))?.files, 1); assert.deepEqual(taken(), ['M inbox/a.html']); };

  await next('no link yet');
  assert.deepEqual(logged, []);
  renameSync(path.join(top, 'lore'), path.join(top, '_meta/lore'));
  symlinkSync(path.join(top, '_meta/lore'), path.join(top, 'lore'), 'junction');
  await next('two');
  await next('three');
  assert.deepEqual(logged, [['lore/']]);
  symlinkSync(path.join(top, '_meta'), path.join(top, 'sources'), 'junction');
  await next('four');
  await next('five');
  assert.deepEqual(logged, [['lore/'], ['lore/', 'sources/']]);
  // not asked of `git status`: Git for Windows takes a junction for the folder it leads to, and sees no deletion
  assert.equal(run('ls-files', '--', 'lore', 'sources'), 'lore/b.html\n', 'what git held below the link is still its, and no more');
  assert.equal(run('show', 'HEAD:lore/b.html'), '<p>b</p>', 'as it was');

  rmSync(path.join(top, 'lore'));
  renameSync(path.join(top, '_meta/lore'), path.join(top, 'lore'));
  await next('six');
  assert.deepEqual(logged.at(-1), ['sources/']);
  run('checkout', '-q', '--', 'lore');
});

test('a new file is committed when its folder is all there is to add, whatever is left out elsewhere in the clone', async (t) => {
  const { top, save, taken } = listed(t);
  // a book kept out by name, and a held page: each no longer than the folder's own name
  write(top, 'book-1/book.json', '{}');
  execFileSync('git', ['init', '-q', path.join(top, 'book-1')]);
  write(top, 'lore/x', 'held');
  write(top, 'writing/new.html', 'n');
  write(top, 'writing/new.tmp', 'n');
  const gate = { held: () => ['lore/x'], judge: () => {}, refuse: () => assert.fail('refused') };
  assert.equal((await save({ gate }))?.files, 1);
  assert.deepEqual(taken(), ['A writing/new.html']);
});

// Rule: what the clone's ignore file names, or what goes from the disk meanwhile, stops no
// commit of a new file, in a list or in one library folder.
for (const [mode, at] of [['a list', ''], ['one library folder', 'library/']] as const) {
  /** A clone with a book of its own repository and a held page, each in a folder git ignores. */
  async function ignoring(t: T) {
    const { top, git, run, taken, repo } = listed(t);
    const { folders, ...one } = repo;
    const library = path.join(top, at);
    const where: LibraryRepo = at === '' ? repo : { ...one, prefix: at, library };
    const gate = { held: () => ['lore/b.html', 'inbox/n1.html'], judge: () => {}, refuse: () => assert.fail('refused') };
    const save = (through: Git = git) => commitAll(through, where, { who: 'author', reason: 'idle', librarian, gate });
    write(library, 'lore/b.html', 'b');
    write(top, '.gitignore', `${at}lore/\n${at}book-1/\n`);
    run('add', '-f', '.gitignore', `${at}lore/b.html`);
    run('commit', '-q', '-m', 'seed');
    write(library, 'lore/b.html', 'held');
    write(library, 'book-1/book.json', '{}');
    execFileSync('git', ['init', '-q', path.join(library, 'book-1')]);
    return { library, git, run, save, taken };
  }

  test(`in ${mode}, new files are committed while places left out lie in folders git ignores, each by its exact name`, async (t) => {
    const { library, run, save, taken } = await ignoring(t);
    // read as a pattern, the first name is the second's
    for (const rel of ['inbox/n[1].html', 'inbox/n1.html', 'inbox/x.tmp', 'lore/ignored.html']) write(library, rel, 'n');
    assert.equal((await save())?.files, 1);
    assert.deepEqual(taken(), [`A ${at}inbox/n[1].html`]);
    assert.equal(run('diff', '--cached', '--name-only'), '', 'and what was left out is not staged');
    assert.equal(await save(), null);
  });

  test(`in ${mode}, a new file that goes between the listing and the add stops no commit of the rest`, async (t) => {
    const { library, git, save, taken } = await ignoring(t);
    write(library, 'inbox/new.html', 'n');
    write(library, 'writing/brief.html', 'b');
    let went = 0;
    const racing: Git = { async run(cwd, args, options) {
      const done = await git.run(cwd, args, options);
      if (args.includes('--others') && done.stdout.includes('writing/brief.html')) { rmSync(path.join(library, 'writing'), { recursive: true }); went += 1; }
      return done;
    } };
    assert.equal((await save(racing))?.files, 1);
    assert.equal(went, 1, 'the file was listed, then gone');
    assert.deepEqual(taken(), [`A ${at}inbox/new.html`]);
  });

  test(`in ${mode}, no command line grows with the number of new files`, async (t) => {
    const { library, git, save } = await ignoring(t);
    for (let i = 0; i < 400; i += 1) write(library, `inbox/${i}-${'n'.repeat(100)}.html`, 'n');
    const lengths: number[] = [];
    const measured: Git = { run(cwd, args, options) { lengths.push(args.join(' ').length); return git.run(cwd, args, options); } };
    assert.equal((await save(measured))?.files, 400);
    assert.ok(Math.max(...lengths) < 4_000, `Windows cuts one at 32,767 characters: ${Math.max(...lengths)}`);
  });
}

test('a repository inside a listed folder, or that is one, is left out of commits, and the rest goes in', async (t) => {
  const { top, save, taken } = listed(t);
  write(top, 'inbox/a.html', 'a');
  write(top, 'inbox/own/x.html', 'x');
  write(top, 'lore/x.html', 'x');
  for (const rel of ['inbox/own', 'lore']) execFileSync('git', ['init', '-q', path.join(top, rel)]);
  const logged: unknown[] = [];
  const log = (_level: string, message: string, data?: unknown) => { if (message.includes('left_out')) logged.push((data as { names: string[] }).names); };
  assert.equal((await save({ log }))?.files, 1);
  assert.deepEqual(taken(), ['A inbox/a.html']);
  assert.equal(await save({ log }), null);
  assert.deepEqual(logged, [['inbox/own/', 'lore/']]);
});

for (const [mode, at] of [['a list', ''], ['one library folder', 'library/'], ['a whole repository', null]] as const) {
  test(`in ${mode}, no file beyond a link below a served folder is staged or committed, whatever git takes the link for`, async (t) => {
    const { top, git, run, taken, repo } = listed(t);
    const { folders, ...one } = repo;
    const library = path.join(top, at ?? '');
    const where = at === '' ? repo : { ...one, prefix: at ?? '', library };
    write(library, 'lore/b.html', 'b');
    write(library, 'lore/deep/Old.html', 'old');
    const said: unknown[] = [];
    const log: CommitOptions['log'] = (level, message, data) => { if (message.startsWith('git.replaced_left_out')) said.push([level, data]); };
    const save = () => commitAll(git, where, { who: 'author', reason: 'idle', librarian, log });
    await save();
    const outside = tempDir(t, 'neo-outside-');
    for (const rel of ['Old.html', 'New.html', 'own/x.html']) write(outside, rel, 'Greenheart');
    // a whole repository cannot be added while a folder in it has a repository with no commit, link or none
    if (at !== null) execFileSync('git', ['init', '-q', path.join(outside, 'own')]);
    rmSync(path.join(library, 'lore/deep'), { recursive: true });
    symlinkSync(outside, path.join(library, 'lore/deep'), 'junction');
    for (const text of ['two', 'three']) {
      write(library, 'lore/b.html', text);
      assert.equal((await save())?.files, 1);
      assert.deepEqual(taken(), [`M ${at ?? ''}lore/b.html`]);
      assert.equal(run('diff', '--cached', '--name-only'), '', 'nothing waits in the index');
    }
    assert.equal(run('show', `HEAD:${at ?? ''}lore/deep/Old.html`), 'old');
    assert.deepEqual(said, [['warn', { names: ['lore/deep'] }]]);
  });
}

test('a listed file that is a link is left out of commits too', { skip: process.platform === 'win32' }, async (t) => {
  const { top, save, taken } = listed(t);
  seedVault(top);
  await save();
  rmSync(path.join(top, 'INDEX.html'));
  symlinkSync('secret.txt', path.join(top, 'INDEX.html'));
  write(top, 'inbox/a.html', 'changed');
  assert.equal((await save())?.files, 1);
  assert.deepEqual(taken(), ['M inbox/a.html']);
});

test('a listed file that became a folder, and a folder that became a file, stop no commit, and nothing below the first is taken, staged or not', async (t) => {
  const { top, run, save, taken, status } = listed(t);
  seedVault(top);
  await save();
  const gate = new Gate({ library: () => top, log: () => {} });
  rmSync(path.join(top, 'INDEX.html'));
  write(top, 'INDEX.html/staged.html', 'S');
  run('add', 'INDEX.html/staged.html');
  write(top, 'INDEX.html/new.html', 'n');
  rmSync(path.join(top, 'lore'), { recursive: true });
  write(top, 'lore', 'a file now');
  write(top, 'inbox/a.html', 'changed');
  assert.equal((await save({ gate }))?.files, 2);
  assert.deepEqual(taken(), ['D lore/b.html', 'M inbox/a.html']);
  assert.deepEqual(status(), ['?? INDEX.html/new.html', '?? lore', 'A  INDEX.html/staged.html', 'D  INDEX.html']);
});

test('a file that takes the place of a folder is committed though git tracks a file in there which the history leaves out', async (t) => {
  const { top, run, save, taken } = listed(t);
  write(top, 'inbox/a/Exports/c', 'c');
  run('add', '-A');
  run('commit', '-q', '-m', 'seed');
  rmSync(path.join(top, 'inbox/a'), { recursive: true });
  write(top, 'inbox/a', 'a file now');
  write(top, 'lore/b.html', 'b');
  assert.equal((await save())?.files, 2);
  assert.deepEqual(taken(), ['A inbox/a', 'A lore/b.html', 'D inbox/a/Exports/c'], 'git holds no file and folder of one name');
  assert.equal(await save(), null);
});

test('a new file whose name is not text is left out of commits with one word in the log, and the rest goes in', { skip: process.platform !== 'linux' }, async (t) => {
  const { top, save, taken } = listed(t);
  // the second name is text, and holds the sign the first is read with
  const raw = Buffer.concat([Buffer.from(`${top}/inbox/caf`), Buffer.from([0xe9]), Buffer.from('.html')]);
  write(top, 'inbox/caf\ufffd s.html', 's');
  writeFileSync(raw, 'e');
  const said: unknown[] = [];
  const log: CommitOptions['log'] = (level, message, data) => { if (level === 'warn') said.push([message.split(':')[0], data]); };
  assert.equal((await save({ log }))?.files, 1);
  write(top, 'inbox/later.html', 'l');
  assert.equal((await save({ log }))?.files, 1);
  assert.deepEqual(taken(), ['A inbox/later.html']);
  assert.deepEqual(said, [['git.unnamed_left_out', { names: ['inbox/caf\ufffd.html'] }]]);
});

// root reads every file, so the second kind needs a run as anyone else
const STUCK = {
  'has a pipe in its place': { stick: (file: string) => { rmSync(file); execFileSync('mkfifo', [file]); }, untracked: [], skip: process.platform === 'win32' },
  'may not be read': { stick: (file: string) => { write(path.dirname(file), path.basename(file), 'locked'); chmodSync(file, 0); }, untracked: ['projects/only.html'], skip: process.platform === 'win32' || process.getuid?.() === 0 },
};
for (const [how, { stick, untracked, skip }] of Object.entries(STUCK)) {
  test(`a file that ${how} is left out of commits, with a word in the log, and the rest goes in, until it is a file again`, { skip }, async (t) => {
    const { top, save, taken } = listed(t);
    seedVault(top);
    write(top, 'sources/only.html', 'o');
    await save();
    const said: unknown[] = [];
    const log: CommitOptions['log'] = (level, message, data) => { if (message.startsWith('git.unreadable_left_out')) said.push([level, data]); };
    // git lists no pipe that it does not track
    write(top, 'projects/only.html', 'p');
    const all = ['lore/b.html', 'sources/only.html', 'projects/only.html'];
    for (const rel of all) stick(path.join(top, rel));
    write(top, 'lore/new.html', 'n');
    await save({ log });
    assert.deepEqual(taken(), ['A lore/new.html']);
    assert.equal(await save({ log }), null);
    assert.deepEqual(said, [['warn', { names: ['lore/b.html', 'sources/only.html', ...untracked].sort() }]]);
    for (const rel of all) { rmSync(path.join(top, rel)); write(top, rel, 'again'); }
    await save({ log });
    assert.deepEqual(taken(), ['A projects/only.html', 'M lore/b.html', 'M sources/only.html']);
  });
}
