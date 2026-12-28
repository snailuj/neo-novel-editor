// Rules for the reader of when each note last changed, against a real git repository:
// - a note's times are the newest commit of the writer's that changed it and the newest of the
//   librarian's, by the author's email;
// - Renamed-Notes-Keep-Their-Place: a move alone changes no time, and neither do the links NEO
//   rewrites in other notes for one; a deleted note has no times;
// - an uncommitted file is told of, in the folders asked for only;
// - Bounded-History: it reads the newest commits, and further back only while it knows of too few
//   notes of the writer's; a later read reads only what was committed since;
// - a folder the list does not serve is never read.
// Every name here is made up.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../../server/folders.ts';
import { SUBJECTS } from '../../../../server/history/commit.ts';
import { noteTimes } from '../../../../server/history/note-times.ts';
import { toRepo, type LibraryRepo } from '../../../../server/history/pathspec.ts';
import { createGit, GitError, type Git } from '../../../../server/history/runner.ts';
import { isolateGitConfig, tempDir } from './git-support.ts';

const WRITER = 'wren@example.invalid';
const SHELF = 'shelf@example.invalid';
const DAY = Date.UTC(2026, 0, 1);
const at = (minutes: number) => DAY + minutes * 60_000;

function repo(t: { after(fn: () => void): void }, extra: Partial<LibraryRepo> = {}, limits = {}) {
  isolateGitConfig(t, null);
  const top = tempDir(t);
  const library = path.join(top, extra.prefix ?? '');
  mkdirSync(library, { recursive: true });
  const run = (args: string[], env = {}) => execFileSync('git', args, { cwd: top, encoding: 'utf8', env: { ...process.env, ...env } });
  run(['init', '-q', '-b', 'main']);
  const asked: string[][] = [];
  const real = createGit({ hooksPath: tempDir(t) });
  const git: Git = { run: (cwd, args, o) => { asked.push([...args]); return real.run(cwd, args, o); } };
  const write = (rel: string, text: string) => {
    const file = path.join(library, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const commit = (minutes: number, email = WRITER, subject = 'A pause') => {
    const date = new Date(at(minutes)).toISOString();
    run(['add', '-A']);
    run(['-c', 'user.name=x', '-c', `user.email=${email}`, 'commit', '-q', '--allow-empty', '-m', subject], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  };
  const read = noteTimes({ git, repo: { ...toRepo(top), ...extra, top, library }, librarian: SHELF, ...limits });
  const move = (from: string, to: string) => renameSync(path.join(library, from), path.join(library, to));
  const gone = (rel: string) => rmSync(path.join(library, rel));
  return { read, write, commit, move, gone, asked, run, logs: () => asked.filter((a) => a.includes('log')) };
}
const LONG = '<p>The ferry leaves the quay at noon, and the tide turns an hour later.</p>\n'.repeat(8);

test('a note has the newest change of the writer\'s and the newest of the librarian\'s', async (t) => {
  const { read, write, commit } = repo(t);
  write('lore/Tide.html', 'one'); write('lore/Coast.html', 'one'); write('book-fox/book.json', '{}'); write('lore/plan.txt', 'x');
  commit(1);
  write('lore/Tide.html', 'two');
  commit(2, SHELF.toUpperCase());
  write('lore/Tide.html', 'three');
  commit(3, SHELF);
  const { times, open } = await read();
  assert.deepEqual(Object.fromEntries(times), {
    'lore/Tide.html': { writer: at(1), librarian: at(3) },
    'lore/Coast.html': { writer: at(1) },
  });
  assert.deepEqual([...open], []);
});

test('a renamed note keeps its times under the new name, and the notes whose links were rewritten keep theirs', async (t) => {
  const { read, write, commit, move } = repo(t);
  write('lore/Tide.html', LONG); write('lore/Coast.html', `${LONG}<p>[[Tide]]</p>`); write('lore/Moss.html', `${LONG}moss`);
  commit(1);
  move('lore/Tide.html', 'lore/Ebb.html');
  write('lore/Coast.html', `${LONG}<p>[[Ebb]]</p>`);
  commit(2, WRITER, SUBJECTS['page-rename']);
  move('lore/Moss.html', 'inbox-moss.html');
  commit(3);
  const { times } = await read();
  assert.deepEqual(Object.fromEntries(times), { 'lore/Ebb.html': { writer: at(1) }, 'lore/Coast.html': { writer: at(1) } });
});

test('a rename by hand keeps the times, and one with words changed is a change', async (t) => {
  const { read, write, commit, move } = repo(t);
  write('lore/Tide.html', LONG); write('lore/Moss.html', `${LONG}moss`);
  commit(1);
  move('lore/Tide.html', 'lore/Ebb.html');
  move('lore/Moss.html', 'lore/Fern.html');
  write('lore/Fern.html', `${LONG}fern`);
  commit(2);
  assert.deepEqual(Object.fromEntries((await read()).times), { 'lore/Ebb.html': { writer: at(1) }, 'lore/Fern.html': { writer: at(2) } });
});

test('a deleted note has no times, and one made again starts afresh', async (t) => {
  const { read, write, commit, gone } = repo(t);
  write('lore/Tide.html', 'one'); write('lore/Coast.html', 'one');
  commit(1);
  gone('lore/Tide.html'); gone('lore/Coast.html');
  commit(2);
  write('lore/Coast.html', 'one');
  commit(3, SHELF);
  assert.deepEqual(Object.fromEntries((await read()).times), { 'lore/Coast.html': { librarian: at(3) } });
});

test('what is not committed is told of, with a new note in a new folder, and there may be no commit at all', async (t) => {
  const { read, write, commit } = repo(t);
  write('inbox/New one.html', 'one');
  let now = await read();
  assert.deepEqual([[...now.times], [...now.open]], [[], ['inbox/New one.html']]);
  commit(1);
  write('inbox/New one.html', 'two');
  write('lore/deep/Kélp 2.html', 'x');
  write('book-fox/chapters/c1.html', 'x');
  now = await read();
  assert.deepEqual([...now.open].sort(), ['inbox/New one.html', 'lore/deep/Kélp 2.html']);
});

test('names are the library\'s own where it is a folder of the clone', async (t) => {
  const { read, write, commit, run } = repo(t, { prefix: 'library/' });
  write('lore/Tide.html', 'one'); write('../lore/Outside.html', 'one');
  commit(1);
  write('lore/Open.html', 'x'); write('../lore/Open outside.html', 'x');
  const { times, open } = await read();
  assert.ok(run(['ls-files']).includes('lore/Outside.html'));
  assert.deepEqual([[...times.keys()], [...open]], [['lore/Tide.html'], ['lore/Open.html']]);
});

test('a folder that the list does not serve is not read', async (t) => {
  const { read, write, commit, run } = repo(t, { folders: listFolders(['lore']) });
  write('lore/Tide.html', 'one'); write('writing/Secret.html', 'one');
  commit(1);
  write('lore/Open.html', 'x'); write('writing/Open.html', 'x');
  const { times, open } = await read();
  assert.ok(run(['ls-files']).includes('writing/Secret.html'));
  assert.deepEqual([[...times.keys()], [...open]], [['lore/Tide.html'], ['lore/Open.html']]);
});

test('where the list serves no folder of notes, nothing is read', async (t) => {
  const { read, write, commit, asked } = repo(t, { folders: listFolders(['images']) });
  write('lore/Tide.html', 'one');
  commit(1);
  write('lore/Open.html', 'x');
  const { times, open } = await read();
  assert.deepEqual([[...times], [...open], asked], [[], [], []]);
});

test('it reads the newest commits, and further back only while the writer\'s notes are too few', async (t) => {
  const { read, write, commit, logs } = repo(t, {}, { enough: 2, near: 3, far: 5 });
  for (const n of [1, 2, 3, 4]) { write(`lore/N${n}.html`, 'x'); commit(n); }
  assert.deepEqual([...(await read()).times.keys()], ['lore/N2.html', 'lore/N3.html', 'lore/N4.html']);
  assert.equal(logs().length, 1);
});

test('where the librarian made the newest commits it reads further back, and no further than its bound', async (t) => {
  const { read, write, commit, logs } = repo(t, {}, { enough: 2, near: 3, far: 5 });
  for (const n of [1, 2, 3]) { write(`lore/N${n}.html`, 'x'); commit(n); }
  for (const n of [4, 5, 6]) { write(`lore/N${n - 3}.html`, `${n}`); commit(n, SHELF); }
  const { times } = await read();
  assert.deepEqual(Object.fromEntries(times), { 'lore/N1.html': { librarian: at(4) }, 'lore/N2.html': { writer: at(2), librarian: at(5) }, 'lore/N3.html': { writer: at(3), librarian: at(6) } });
  assert.equal(logs().length, 2);
});

test('a look further back that fails leaves what the first one found', async (t) => {
  const seen: string[] = [];
  const top = tempDir(t);
  const git: Git = {
    async run(_cwd, args) {
      if (args.includes('rev-parse')) return { stdout: 'abc\n', stderr: '' };
      if (args.includes('status')) return { stdout: '', stderr: '' };
      if (args.includes('5')) throw new GitError('timeout', args, {});
      return { stdout: ['c', 'b', 'a'].map((n) => `\x01${SHELF}\x02${DAY / 1000}\x02x\0\nM\0lore/${n}.html\0`).join(''), stderr: '' };
    },
  };
  const read = noteTimes({ git, repo: toRepo(top), librarian: SHELF, enough: 2, near: 3, far: 5, log: (level, message) => seen.push(`${level} ${message}`) });
  assert.deepEqual([...(await read()).times.keys()], ['lore/c.html', 'lore/b.html', 'lore/a.html']);
  assert.equal(seen.filter((s) => s.startsWith('warn')).length, 1);
});

test('a later read reads only what was committed since, and nothing where nothing was', async (t) => {
  const { read, write, commit, run, logs, asked } = repo(t);
  write('lore/Tide.html', 'one'); write('lore/Coast.html', 'one');
  commit(1);
  await read();
  asked.length = 0;
  await read();
  assert.equal(logs().length, 0);
  const old = run(['rev-parse', 'HEAD']).trim();
  write('lore/Coast.html', 'two');
  commit(2, SHELF);
  assert.deepEqual((await read()).times.get('lore/Coast.html'), { writer: at(1), librarian: at(2) });
  assert.ok(logs()[0]!.some((a) => a.startsWith(`${old}..`)));
});

test('a history put in another\'s place is read from the start', async (t) => {
  const { read, write, commit, run } = repo(t);
  write('lore/Tide.html', 'one');
  commit(1);
  await read();
  run(['checkout', '-q', '--orphan', 'other']);
  run(['branch', '-D', 'main']);
  write('lore/Tide.html', 'two');
  commit(2);
  run(['reflog', 'expire', '--expire=now', '--all']);
  run(['gc', '-q', '--prune=now']);
  assert.deepEqual(Object.fromEntries((await read()).times), { 'lore/Tide.html': { writer: at(2) } });
});

test('a history that cannot be read is an error, not an empty one', async (t) => {
  // the one call fails and the others answer, so that it is this one's failure that is told
  const failing = (call: string, err: (args: string[]) => GitError) => noteTimes({
    git: { async run(_cwd, args) { if (args.includes(call)) throw err([...args]); return { stdout: call === 'log' && args.includes('rev-parse') ? 'abc\n' : '', stderr: '' }; } },
    repo: toRepo(tempDir(t)), librarian: SHELF,
  })();
  await assert.rejects(failing('log', (args) => new GitError('exit', args, { exitCode: 128, stderr: 'fatal: bad object' })), /bad object/);
  await assert.rejects(failing('rev-parse', (args) => new GitError('timeout', args, {})), GitError);
});
