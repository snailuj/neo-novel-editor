// Rules: a librarian edit on the server lands between two commits, the pending writing as the
// author's and the edit's paths alone as the librarian's, each naming the device that asked;
// blame reads those commits as the librarian's lines for a library below the clone's top; and
// head is the last commit the server knows.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { asDevice, treeWriter } from '../../../server/writer.ts';
import { commits, git, NEW, openWithHistory } from './history-support.ts';
import { tempHoard } from './hoard.ts';

async function seeded(t: Parameters<typeof tempHoard>[0]) {
  const h = tempHoard(t);
  writeFileSync(path.join(h.repo, 'README.md'), 'a hoard');
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  const lib = await openWithHistory(t, h);
  const writer = treeWriter(path.join(h.repo, 'library'), lib.tree);
  return { h, lib, writer, at: (rel: string) => path.join(h.repo, 'library', ...rel.split('/')) };
}

test('a librarian edit commits the pending writing as the author, then only its own paths as the librarian', async (t) => {
  const { h, lib, writer, at } = await seeded(t);
  await lib.tree.put('book-1/chapters/c1.html', Buffer.from('<p>pending words</p>'), { ...NEW, device: 'laptop' });
  const paired = await asDevice('tablet', () => lib.history.around(['wiki/Page.html'], async () => {
    await writer.write(at('wiki/Page.html'), '<p data-block="a">the edit</p>');
    return 'done';
  }));
  assert.equal(paired.result, 'done');
  const [edit, before] = commits(h.repo);
  assert.equal(before.sha, paired.before);
  assert.equal(edit.sha, paired.after);
  assert.deepEqual(before.files, ['library/book-1/chapters/c1.html']);
  assert.deepEqual(before.devices, ['laptop']);
  assert.equal(before.checkpoint, 'librarian-before');
  assert.deepEqual(edit.files, ['library/wiki/Page.html']);
  assert.deepEqual(edit.devices, ['tablet']);
  assert.equal(edit.checkpoint, 'librarian-after');
  assert.equal(git(h.repo, 'log', '-1', '--format=%an <%ae>', edit.sha).trim(), 'Librarian <librarian@neo-hoard.invalid>');
  assert.equal(git(h.repo, 'log', '-1', '--format=%an', before.sha).trim(), 'Test');
  assert.equal(await lib.history.head(), edit.sha);
  assert.equal(git(h.repo, 'status', '--porcelain', '--', 'library/').trim(), '');
});

test('an edit that wrote nothing makes no second commit', async (t) => {
  const { h, lib } = await seeded(t);
  const count = commits(h.repo).length;
  const paired = await lib.history.around(['wiki/Page.html'], async () => 'nothing', 'librarian', () => false);
  assert.equal(paired.after, null);
  assert.equal(commits(h.repo).length, count);
});

test('an author pair commits both sides as the author', async (t) => {
  const { h, lib, writer, at } = await seeded(t);
  await writer.write(at('wiki/A.html'), '<p>a</p>');
  await lib.history.around(['wiki/B.html'], async () => { await writer.write(at('wiki/B.html'), '<p>b</p>'); }, 'author');
  const [rename, before] = commits(h.repo);
  assert.deepEqual([before.checkpoint, rename.checkpoint], ['page-before', 'page-rename']);
  assert.equal(git(h.repo, 'log', '-1', '--format=%an', rename.sha).trim(), 'Test');
});

test('blame of a page below the clone\'s top names the librarian\'s line and the author\'s', async (t) => {
  const { lib, writer, at } = await seeded(t);
  await writer.write(at('wiki/Page.html'), '<p>author line</p>\n');
  await lib.history.around(['wiki/Page.html'], async () => {
    await writer.write(at('wiki/Page.html'), '<p>author line</p>\n<p>librarian line</p>\n');
  });
  const lines = await lib.history.blame({ page: 'wiki/Page.html' });
  assert.deepEqual(lines.map((l) => l.who), ['author', 'librarian']);
});
