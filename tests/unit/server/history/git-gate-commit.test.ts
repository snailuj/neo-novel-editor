// Rules for the gate inside a commit, with real git:
// Gate-Warns-The-Writer: a commit of the writer's work commits every change, findings or
//   not, and the gate keeps the findings for each file it judged.
// Librarian-Edit-Refused: a librarian edit with a failing finding commits nothing and
//   leaves the index as HEAD has it; the words stay on disk.
// Refused-Edit-Held-Back: a refused edit's files stay out of the writer's commits until
//   the writer saves them or a librarian commit of them passes.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { commitAll } from '../../../../server/history/commit.ts';
import { Gate, GateRefused } from '../../../../server/history/gate.ts';
import { isolateGitConfig, log, tempDir, tempLibrary } from './git-support.ts';

const librarian = { name: 'Librarian', email: 'librarian@neo-hoard.invalid' };
const CHAPTER = 'wiki/Harbour.html';
const BAD = '<p data-block="b1">One.</p>\n<p data-block="b 2">Two.</p>';
const GOOD = '<p data-block="b1">One.</p>\n<p data-block="b2">Two.</p>';

async function setup(t: Parameters<typeof tempLibrary>[0]) {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const lib = tempLibrary(t);
  const logged: string[] = [];
  const gate = new Gate({ library: () => lib.library, log: (level, message) => logged.push(`${level}|${message}`) });
  lib.write(CHAPTER, '<p data-block="b1">Old.</p>');
  await lib.git.run(lib.library, ['init', '-q']);
  await commitAll(lib.git, lib.library, { who: 'author', reason: 'start', librarian, gate });
  const changed = async () => (await lib.git.run(lib.library, ['status', '--porcelain'])).stdout.split('\n').filter(Boolean);
  const files = async (rev: string) => (await lib.git.run(lib.library, ['show', '--name-only', '--format=', rev])).stdout.split('\n').filter(Boolean);
  return { ...lib, gate, logged, changed, files };
}

test('Gate-Warns-The-Writer: a writer\'s commit with a finding still commits every change, and the finding is kept', async (t) => {
  const { library, git, write, gate, logged, changed } = await setup(t);
  write(CHAPTER, BAD);
  const made = await commitAll(git, library, { who: 'author', reason: 'idle', librarian, gate });
  assert.ok(made);
  assert.equal(made.files, 1);
  assert.deepEqual(await changed(), []);
  assert.deepEqual(gate.findings().map((f) => `${f.path}|${f.rule}`), [`${CHAPTER}|Block-Ids-Citable`]);
  assert.ok(logged.some((l) => l.startsWith('warn|') && l.includes(CHAPTER)), logged.join('\n'));
});

test('Gate-Warns-The-Writer: a finding is logged once, and dropped once its file is fixed', async (t) => {
  const { library, git, write, gate, logged } = await setup(t);
  write(CHAPTER, BAD);
  await commitAll(git, library, { who: 'author', reason: 'idle', librarian, gate });
  write(CHAPTER, `${BAD}\n<p>More.</p>`);
  await commitAll(git, library, { who: 'author', reason: 'idle', librarian, gate });
  assert.equal(logged.filter((l) => l.startsWith('warn|')).length, 1);
  assert.equal(gate.findings().length, 1);
  write(CHAPTER, GOOD);
  await commitAll(git, library, { who: 'author', reason: 'idle', librarian, gate });
  assert.deepEqual(gate.findings(), []);
});

test('Gate-Warns-The-Writer: import only warns, even when the librarian is credited with it', async (t) => {
  const { library, git, write, gate, changed } = await setup(t);
  write(CHAPTER, BAD);
  const made = await commitAll(git, library, { who: 'librarian', reason: 'import', librarian, gate });
  assert.ok(made);
  assert.deepEqual(await changed(), []);
});

test('Librarian-Edit-Refused: a failing librarian edit commits nothing, stages nothing, and keeps its words on disk', async (t) => {
  const { library, git, write, gate, changed } = await setup(t);
  const head = (await git.run(library, ['rev-parse', 'HEAD'])).stdout.trim();
  write(CHAPTER, BAD);
  await assert.rejects(
    commitAll(git, library, { who: 'librarian', reason: 'librarian-after', librarian, gate, paths: [CHAPTER] }),
    (err: unknown) => err instanceof GateRefused && err.findings.length === 1 && err.findings[0]!.path === CHAPTER,
  );
  assert.equal((await git.run(library, ['rev-parse', 'HEAD'])).stdout.trim(), head);
  assert.deepEqual(await changed(), [` M ${CHAPTER}`]); // modified on disk, nothing staged
  assert.equal(readFileSync(path.join(library, CHAPTER), 'utf8'), BAD);
});

test('Librarian-Edit-Refused: a clean librarian edit commits as the librarian', async (t) => {
  const { library, git, write, gate } = await setup(t);
  write(CHAPTER, GOOD);
  const made = await commitAll(git, library, { who: 'librarian', reason: 'librarian-after', librarian, gate, paths: [CHAPTER] });
  assert.ok(made);
  assert.deepEqual(await log(git, library, '%an'), ['Librarian', 'Ada Author']);
});

test('Refused-Edit-Held-Back: the writer\'s commits leave a refused file out until the writer saves it', async (t) => {
  const { library, git, write, gate, changed, files } = await setup(t);
  write(CHAPTER, BAD);
  await assert.rejects(commitAll(git, library, { who: 'librarian', reason: 'librarian-after', librarian, gate, paths: [CHAPTER] }), GateRefused);
  assert.deepEqual(gate.held(), [CHAPTER]);
  write('wiki/Ferry.html', '<p>Elsewhere.</p>');
  const made = await commitAll(git, library, { who: 'author', reason: 'idle', librarian, gate });
  assert.ok(made);
  assert.deepEqual(await files('HEAD'), ['wiki/Ferry.html']);
  assert.deepEqual(await changed(), [` M ${CHAPTER}`]);

  gate.saved(CHAPTER);
  assert.deepEqual(gate.held(), []);
  await commitAll(git, library, { who: 'author', reason: 'idle', librarian, gate });
  assert.deepEqual(await files('HEAD'), [CHAPTER]);
  assert.deepEqual(await changed(), []);
});

test('Refused-Edit-Held-Back: releasing paths frees exactly those, and the rest stay held', async (t) => {
  const { library, git, write, gate } = await setup(t);
  const other = 'wiki/Ferry.html';
  write(CHAPTER, BAD);
  await assert.rejects(commitAll(git, library, { who: 'librarian', reason: 'librarian-after', librarian, gate, paths: [CHAPTER] }), GateRefused);
  write(other, BAD);
  await assert.rejects(commitAll(git, library, { who: 'librarian', reason: 'librarian-after', librarian, gate, paths: [other] }), GateRefused);
  assert.deepEqual(gate.held(), [other, CHAPTER]);
  gate.release([CHAPTER, 'wiki/Never.html']);
  assert.deepEqual(gate.held(), [other]);
});

test('Refused-Edit-Held-Back: a later librarian commit of the file that passes lets it go', async (t) => {
  const { library, git, write, gate, changed } = await setup(t);
  write(CHAPTER, BAD);
  await assert.rejects(commitAll(git, library, { who: 'librarian', reason: 'librarian-after', librarian, gate, paths: [CHAPTER] }), GateRefused);
  await commitAll(git, library, { who: 'author', reason: 'librarian-before', librarian, gate });
  assert.deepEqual(await changed(), [` M ${CHAPTER}`]);
  write(CHAPTER, GOOD);
  await commitAll(git, library, { who: 'librarian', reason: 'librarian-after', librarian, gate, paths: [CHAPTER] });
  assert.deepEqual(gate.held(), []);
  assert.deepEqual(await changed(), []);
  assert.deepEqual(await log(git, library, '%an'), ['Librarian', 'Ada Author']);
});

test('Librarian-Edit-Refused: a librarian edit of a wiki page citing a block of a sources page the library lacks is refused, and one citing a real block commits', async (t) => {
  const { library, git, write, gate } = await setup(t);
  write('sources/Log.html', '<p data-block="l1">The docks open at dawn.</p>');
  await commitAll(git, library, { who: 'author', reason: 'idle', librarian, gate });
  write('wiki/Harbour.html', '<p data-block="h1">[[Log#^l9]]</p>');
  await assert.rejects(
    commitAll(git, library, { who: 'librarian', reason: 'librarian-after', librarian, gate, paths: ['wiki/Harbour.html'] }),
    (err: unknown) => err instanceof GateRefused && err.findings.map((f) => f.rule).join() === 'Citations-Resolve',
  );
  write('wiki/Harbour.html', '<p data-block="h1">[[Log#^l1]]</p>');
  assert.ok(await commitAll(git, library, { who: 'librarian', reason: 'librarian-after', librarian, gate, paths: ['wiki/Harbour.html'] }));
});

test('Gate-Judges-Regular-Files: a link and a file whose folder is a file now are committed unread, or left out, and stop no finding on another file', async (t) => {
  const { library, git, write, gate, logged } = await setup(t);
  write('wiki/flat/Old.html', GOOD);
  await commitAll(git, library, { who: 'author', reason: 'idle', librarian, gate });
  const outside = tempDir(t, 'neo-outside-');
  for (const name of ['Alias.html', 'c1.json']) writeFileSync(path.join(outside, name), `${BAD} Greenheart`);
  symlinkSync(outside, path.join(library, 'wiki/link'), 'junction');
  rmSync(path.join(library, 'wiki/flat'), { recursive: true });
  write('wiki/flat', 'a file now');
  write('wiki/Bad.html', BAD);
  const expected = ['A\twiki/Bad.html', 'A\twiki/flat', 'D\twiki/flat/Old.html'];
  // Windows: the link is a junction, which git cannot keep. It takes one for the folder it leads to, so it is left out, and so are the files there
  if (process.platform !== 'win32') expected.push('A\twiki/link');
  if (process.platform !== 'win32') {
    mkdirSync(path.join(library, '.neo/book-fox-1/chapters'), { recursive: true });
    for (const [at, to] of [['wiki/Alias.html', 'Alias.html'], ['.neo/book-fox-1/chapters/c1.json', 'c1.json'], ['.neo/scheme.json', 'c1.json']] as const) {
      symlinkSync(path.join(outside, to), path.join(library, at));
      expected.push(`A\t${at}`);
    }
  }
  assert.ok(await commitAll(git, library, { who: 'author', reason: 'idle', librarian, gate }));
  const shown = (await git.run(library, ['show', '--name-status', '--no-renames', '--format=', 'HEAD'])).stdout.split('\n').filter(Boolean);
  assert.deepEqual(shown.sort(), expected.sort());
  assert.deepEqual([...new Set(gate.findings().map((f) => f.path))], ['wiki/Bad.html']);
  assert.equal(JSON.stringify([gate.findings(), logged]).includes('Greenheart'), false);
});

test('Gate-Judges-Regular-Files: of the names it is given, the gate judges none that is a folder or lies beyond a link', async (t) => {
  const { library, write, gate } = await setup(t);
  const outside = tempDir(t, 'neo-outside-');
  writeFileSync(path.join(outside, 'Old.html'), BAD);
  symlinkSync(outside, path.join(library, 'wiki/link'), 'junction');
  mkdirSync(path.join(library, 'wiki/Folder.html'));
  write('wiki/Bad.html', BAD);
  gate.judge(['wiki/Folder.html', 'wiki/link/Old.html', 'wiki/Bad.html'], false);
  assert.deepEqual([...new Set(gate.findings().map((f) => f.path))], ['wiki/Bad.html']);
});

test('a committed folder that is a link now, or a file that is a folder now, is left out with a word said once, the rest is committed, and nothing is read through the link', async (t) => {
  const { library, git, write, gate, logged } = await setup(t);
  write('wiki/deep/Old.html', GOOD);
  write('wiki/deep/er/Old.html', GOOD);
  write('wiki/Page.html', GOOD);
  const save = () => commitAll(git, library, { who: 'author', reason: 'idle', librarian, gate, log: (level, message, data) => { if (level !== 'debug') logged.push(`${level}|${message}|${JSON.stringify(data)}`); } });
  await save();
  const outside = tempDir(t, 'neo-outside-');
  mkdirSync(path.join(outside, 'er'));
  for (const rel of ['Old.html', 'er/Old.html']) writeFileSync(path.join(outside, rel), 'Greenheart');
  rmSync(path.join(library, 'wiki/deep'), { recursive: true });
  symlinkSync(outside, path.join(library, 'wiki/deep'), 'junction');
  rmSync(path.join(library, 'wiki/Page.html'));
  write('wiki/Page.html/Inner.html', GOOD);
  const shown = async (...args: string[]) => (await git.run(library, ['show', ...args])).stdout;
  for (const text of ['<p data-block="b1">Two.</p>', '<p data-block="b1">Three.</p>']) {
    write(CHAPTER, text);
    assert.equal((await save())?.files, 1);
    assert.equal(await shown('--name-status', '--no-renames', '--format=', 'HEAD'), `M\t${CHAPTER}\n`);
  }
  assert.equal(await shown('HEAD:wiki/deep/Old.html'), GOOD);
  assert.deepEqual(logged.filter((l) => l.includes('left_out')).map((l) => JSON.parse(l.split('|')[2]!).names), [['wiki/Page.html', 'wiki/deep']]);
  assert.equal(logged.join().includes('Greenheart'), false);

  // the twin: once each is what it was, or stands somewhere else, the next commit takes it all
  rmSync(path.join(library, 'wiki/deep'));
  write('wiki/deep/Old.html', `${GOOD}<p>more</p>`);
  write('wiki/deep/er/Old.html', GOOD);
  rmSync(path.join(library, 'wiki/Page.html'), { recursive: true });
  assert.ok(await save());
  assert.equal((await git.run(library, ['status', '--porcelain'])).stdout, '');
  assert.equal(await shown('--name-status', '--no-renames', '--format=', 'HEAD'), 'D\twiki/Page.html\nM\twiki/deep/Old.html\n');
});
