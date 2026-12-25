// Rule: a line of a note that was Markdown once belongs to whoever wrote it there, though
// the commit that turned it into HTML wrote every line; the record of that speaks for that
// commit alone.
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { blamePage, textconvCommand } from '../../../../server/history/blame.ts';
import { commitAll } from '../../../../server/history/commit.ts';
import { RECORD } from '../../../../server/history/converted.ts';
import { ATTRIBUTES } from '../../../../server/history/start.ts';
import { isolateGitConfig, tempDir, tempLibrary } from './git-support.ts';

const root = fileURLToPath(new URL('../../../..', import.meta.url));
const librarian = { name: 'Librarian', email: 'librarian@neo-hoard.invalid' };
const NOTE = 'lore/Tide T\u0101ne.html';
const page = (...words: string[]) => `<!doctype html>\n<title>Tide</title>\n<body>\n${words.map((w) => `<p>${w}</p>\n`).join('')}</body>\n`;
const record = (owners: [number, number, string][]) => `${JSON.stringify({ path: NOTE, from: NOTE.replace('.html', '.md'), owners })}\n`;

async function converted(t: { after(fn: () => void): void }) {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const lib = tempLibrary(t);
  const attributesFile = path.join(tempDir(t), 'attributes');
  writeFileSync(attributesFile, `${ATTRIBUTES}\n`);
  await lib.git.run(lib.library, ['init', '-q']);
  const commit = (who: 'author' | 'librarian') => commitAll(lib.git, lib.library, { who, reason: who === 'author' ? 'idle' : 'librarian-after', librarian });
  lib.write(NOTE.replace('.html', '.md'), 'Hers.\n\nThe librarian\'s.\n');
  await commit('author');
  rmSync(path.join(lib.library, NOTE.replace('.html', '.md')));
  lib.write(NOTE, page('Hers.', 'The librarian\'s.'));
  lib.write(RECORD, record([[4, 4, 'Ada'], [5, 5, 'librarian']]));
  await commit('librarian');
  const textconv = textconvCommand(process.execPath, path.join(root, 'tools', 'git', 'neo-textconv.js'));
  const who = async (file = NOTE) => (await blamePage(lib.git, lib.library, file, { librarian, attributesFile, textconv }))
    .filter((l) => l.html.startsWith('<p>')).map((l) => [l.html, l.who]);
  return { ...lib, commit, who };
}

test('the record says whose each line of a converted note is', async (t) => {
  const { who } = await converted(t);
  assert.deepEqual(await who(), [['<p>Hers.</p>', 'author'], ['<p>The librarian\'s.</p>', 'librarian']]);
});

test('it still says so once the note is written on, and moved', async (t) => {
  const { who, write, commit, git, library } = await converted(t);
  write(NOTE, page('A new one of the librarian\'s.', 'Hers.', 'The librarian\'s.'));
  await commit('librarian');
  await git.run(library, ['mv', NOTE, 'lore/Ebb.html']);
  await commit('librarian');
  assert.deepEqual(await who('lore/Ebb.html'), [
    ['<p>A new one of the librarian\'s.</p>', 'librarian'], ['<p>Hers.</p>', 'author'], ['<p>The librarian\'s.</p>', 'librarian'],
  ]);
});

test('a record changed later changes no one\'s lines', async (t) => {
  const { who, write, commit } = await converted(t);
  write(NOTE, page('Hers.', 'The librarian\'s, once more.'));
  write(RECORD, record([[4, 4, 'librarian'], [5, 5, 'Ada']]));
  await commit('librarian');
  assert.deepEqual(await who(), [['<p>Hers.</p>', 'author'], ['<p>The librarian\'s, once more.</p>', 'librarian']]);
});

// Two machines each convert a note; the record is one file, so joining them keeps one side's.
test('a record that a merge did not keep still speaks for its pages', async (t) => {
  const { who, write, commit, git, library } = await converted(t);
  const other = 'lore/Ebb.html';
  await git.run(library, ['checkout', '-q', '-b', 'away', 'HEAD^']);
  write(other.replace('.html', '.md'), 'Ebb.\n');
  await commit('author');
  rmSync(path.join(library, other.replace('.html', '.md')));
  write(other, page('Ebb.'));
  write(RECORD, `${JSON.stringify({ path: other, from: other.replace('.html', '.md'), owners: [[4, 4, 'Ada']] })}\n`);
  await commit('librarian');
  await git.run(library, ['checkout', '-q', '-']);
  await git.run(library, ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', 'merge', '-q', '--no-commit', '-s', 'ours', 'away']);
  await git.run(library, ['checkout', 'away', '--', other]);
  await commit('librarian');
  assert.deepEqual(await who(other), [['<p>Ebb.</p>', 'author']]);
});
