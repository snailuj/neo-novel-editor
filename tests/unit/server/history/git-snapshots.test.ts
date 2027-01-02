// Rule: every file of the writer's words that the server holds is in the git history,
// a book's snapshots among them, and what is not the writer's words is not.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../../server/folders.ts';
import { commitAll } from '../../../../server/history/commit.ts';
import { IGNORED, type LibraryRepo } from '../../../../server/history/pathspec.ts';
import { createGit } from '../../../../server/history/runner.ts';
import { write } from '../vault.ts';
import { isolateGitConfig, tempDir } from './git-support.ts';

const librarian = { name: 'Librarian', email: 'librarian@neo-hoard.invalid' };
type T = { after(fn: () => void): void };

/** The three ways a clone holds a library: all of it, a folder of it, or a list of names at its top. */
const SHAPES = ['whole', 'folder', 'list'] as const;
type Shape = (typeof SHAPES)[number];

const OLD = '20270101T080000Z-d-1-2-aaaa';
const NEXT = '20270102T080000Z-k-0-2-bbbb';
// a book at the top of the library, and one a folder further down
const BOOKS = ['book-fox-1', 'books/book-owl-2'];

const WORDS = BOOKS.flatMap((book) => [
  `${book}/book.json`,
  `${book}/chapters/c1.html`,
  `${book}/snapshots/${OLD}/c1.html`,
  `${book}/snapshots/${OLD}/snapshot.json`,
  `${book}/snapshots/${NEXT}/snapshot.json`,
]).sort();

const NOT_WORDS = BOOKS.flatMap((book) => [
  `${book}/snapshots/${OLD}/c1.html.tmp`,
  `${book}/snapshots/${OLD}/snapshot.json.bak`,
  `${book}/snapshots/${OLD}/.DS_Store`,
]).concat(['Backups/neo-backup-2027-01-01.zip', 'Exports/harbour.pdf', 'neo-errors.log', '_catalog.txt']);

function clone(t: T, shape: Shape, { ignore = '' } = {}) {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const top = realpathSync(tempDir(t, 'neo-snap-'));
  const git = createGit({ hooksPath: tempDir(t, 'hooks-') });
  const run = (...args: string[]) => execFileSync('git', args, { cwd: top, encoding: 'utf8' });
  run('init', '-q');
  const prefix = shape === 'folder' ? 'library/' : '';
  const library = path.join(top, prefix);
  const repo: LibraryRepo = { top, prefix, library, ...(shape === 'list' ? { folders: listFolders(['books', 'Backups', 'Exports']) } : {}) };
  write(top, 'README', 'seed');
  if (ignore) write(library, '.gitignore', ignore);
  run('add', '-A');
  run('commit', '-q', '-m', 'seed');
  const save = () => commitAll(git, repo, { who: 'author', reason: 'idle', librarian });
  /** The library's files as HEAD holds them. */
  const held = () => run('ls-tree', '-r', '--name-only', '-z', 'HEAD').split('\0')
    .filter((name) => name.startsWith(prefix) && name !== 'README' && name !== `${prefix}.gitignore` && name)
    .map((name) => name.slice(prefix.length)).sort();
  const put = (names: readonly string[]) => { for (const name of names) write(library, name, `words of ${name}\n`); };
  const blob = (rel: string) => run('show', `HEAD:${prefix}${rel}`);
  return { top, library, repo, save, held, put, blob, run };
}

for (const shape of SHAPES) {
  // a list serves the names it is given and the books, never the app's own litter
  const out = NOT_WORDS.filter((name) => !(shape === 'list' && (name === 'neo-errors.log' || name === '_catalog.txt')));

  test(`a commit of a ${shape} library holds every book's snapshots, and no temp file, backup, export or log`, async (t) => {
    // a whole library is left to its own ignore file, the one NEO writes
    const { save, held, put } = clone(t, shape, { ignore: shape === 'whole' ? `${IGNORED.join('\n')}\n` : '' });
    put([...WORDS, ...out]);
    await save();
    assert.deepEqual(held(), WORDS);
  });

  test(`a thinned snapshot is a deletion like any other in a ${shape} library, and the chapter it handed on is kept`, async (t) => {
    const { library, save, held, put, blob, run } = clone(t, shape);
    put(WORDS);
    await save();
    const book = BOOKS[0]!;
    write(library, `${book}/snapshots/${NEXT}/c1.html`, blob(`${book}/snapshots/${OLD}/c1.html`));
    rmSync(path.join(library, book, 'snapshots', OLD), { recursive: true });
    await save();
    const gone = [`${book}/snapshots/${OLD}/c1.html`, `${book}/snapshots/${OLD}/snapshot.json`];
    assert.deepEqual(held(), [...WORDS.filter((name) => !gone.includes(name)), `${book}/snapshots/${NEXT}/c1.html`].sort());
    assert.equal(blob(`${book}/snapshots/${NEXT}/c1.html`), `words of ${book}/snapshots/${OLD}/c1.html\n`);
    assert.equal(run('status', '--porcelain', '--untracked-files=no'), '');
    assert.equal(await save(), null, 'nothing is left over');
  });
}

// the ignore file NEO itself wrote before snapshots went into the history
const OLD_IGNORE = '*.tmp\n*.bak\n.DS_Store\nbook-*/snapshots/\nBackups/\nExports/\nneo-errors.log\n_catalog.txt\n';

for (const shape of ['whole', 'folder'] as const) {
  test(`a ${shape} library whose ignore file still names the snapshots picks them up on the next commit`, async (t) => {
    const { save, held, put, library } = clone(t, shape, { ignore: OLD_IGNORE });
    put(['book-fox-1/book.json', 'book-fox-1/chapters/c1.html']);
    await save();
    const snaps = WORDS.filter((name) => name.startsWith('book-fox-1/snapshots/'));
    put([...snaps, ...NOT_WORDS.filter((name) => name.startsWith('book-fox-1/'))]);
    assert.equal((await save())?.files, snaps.length);
    assert.deepEqual(held().filter((name) => name.includes('/snapshots/')), snaps);
    assert.equal(execFileSync('cat', [path.join(library, '.gitignore')], { encoding: 'utf8' }), OLD_IGNORE, 'the writer\'s file is not rewritten');
    assert.equal(await save(), null);
  });
}

test('a clone\'s own ignore line, not one NEO wrote, still keeps a new snapshot out, as it does a new chapter', async (t) => {
  const { save, held, put } = clone(t, 'whole', { ignore: 'snapshots/\ndrafts/\n' });
  put(['book-fox-1/book.json', `book-fox-1/snapshots/${OLD}/snapshot.json`, 'book-fox-1/drafts/c2.html']);
  await save();
  assert.deepEqual(held(), ['book-fox-1/book.json']);
});
