// Rule: Store-Writes-Keep-Device-Writes: a device write that lands between a store's read of a
// file and its write is never overwritten. The marks store reads again and keeps both marks.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openTree } from '../../../server/tree.ts';
import { treeWriter } from '../../../server/writer.ts';
import { newMark } from '../../../src/hoard/marks/model.ts';
import { MarkStore } from '../../../src/hoard/marks/store.ts';
import { PageStore } from '../../../src/hoard/pages/store.ts';
import type { LibraryWriter } from '../../../src/hoard/writer.ts';
import { captureLog, tempHoard } from './hoard.ts';

test('Store-Writes-Keep-Device-Writes: a mark a device adds while the server adds one is kept', async (t) => {
  const h = tempHoard(t);
  const tree = await openTree({ repo: h.repo, library: h.library, state: h.state, log: captureLog().log });
  const dir = path.join(h.repo, h.library);
  await tree.put('wiki/Harbour.html', Buffer.from('<p>The quay is old.</p>'), { ifNoneMatch: '*' });
  const real = treeWriter(dir, tree);
  const file = '.neo/marks/wiki/Harbour.html.json';
  const device = { version: 1, marks: [newMark({
    id: 'm-device', kind: 'comment', who: 'author', at: '2026-12-01T00:00:00.000Z',
    anchor: { exact: 'quay', prefix: 'The ', suffix: ' is old.', pIdx: 0, off: 4, commit: null }, body: 'From the tablet.',
  })] };
  let raced = false;
  // The device's save lands after the store read the (missing) marks file and before its write.
  const writer: LibraryWriter = {
    ...real,
    async write(f, bytes, base) {
      if (!raced) {
        raced = true;
        await tree.put(file, Buffer.from(`${JSON.stringify(device, null, 2)}\n`), { ifNoneMatch: '*', device: 'tablet' });
      }
      return real.write(f, bytes, base);
    },
  };
  const store = new MarkStore({ library: () => dir, writer, log: () => {} });
  const anchor = { exact: 'old', prefix: 'quay is ', suffix: '.', pIdx: 0, off: 12 };
  const added = await store.add({ page: 'wiki/Harbour.html', kind: 'comment', anchor, body: 'How old?' }, 'author');
  const onDisk = JSON.parse(readFileSync(path.join(dir, ...file.split('/')), 'utf8')) as { marks: { id: string }[] };
  assert.equal(raced, true);
  assert.deepEqual(onDisk.marks.map((m) => m.id), ['m-device', added.id]);
  assert.deepEqual(added.marks.map((m) => m.id), ['m-device', added.id]);
});

test('Store-Writes-Keep-Device-Writes: a page save that a device beat to the file is refused as stale', async (t) => {
  const h = tempHoard(t);
  const tree = await openTree({ repo: h.repo, library: h.library, state: h.state, log: captureLog().log });
  const dir = path.join(h.repo, h.library);
  await tree.put('wiki/Harbour.html', Buffer.from('<p>v1</p>'), { ifNoneMatch: '*' });
  const real = treeWriter(dir, tree);
  const writer: LibraryWriter = {
    ...real,
    async write(f, bytes, base) {
      await tree.put('wiki/Harbour.html', Buffer.from('<p>v2 from the tablet</p>'), { ifMatch: tree.version('wiki/Harbour.html')!, device: 'tablet' });
      return real.write(f, bytes, base);
    },
  };
  const pages = new PageStore({ library: () => dir, writer, log: () => {} });
  assert.deepEqual(await pages.write('wiki/Harbour.html', '<p>v1</p>', '<p>v1 edited</p>'), { ok: false, reason: 'stale' });
  assert.equal(readFileSync(path.join(dir, 'wiki', 'Harbour.html'), 'utf8'), '<p>v2 from the tablet</p>');
});

// The note goes to another folder as a new file and the old one is removed, so a save of the
// old one can land in between; one that stays in its folder is moved, then written.
for (const [what, newPath, at] of [
  ['before the old file is removed', 'Sea/Tide.html', 'remove'],
  ['before the renamed note is written', 'Low Tide.html', 'write'],
] as const) {
  test(`Store-Writes-Keep-Device-Writes: words a device saves in a note ${what} are in the note where it now is`, async (t) => {
    const h = tempHoard(t);
    const tree = await openTree({ repo: h.repo, library: h.library, state: h.state, log: captureLog().log });
    const dir = path.join(h.repo, h.library);
    const from = 'lore/Tide.html';
    const to = `lore/${newPath}`;
    const text = (body: string) => `<!doctype html>\n<title>Tide</title>\n<body>\n<p>${body}</p>\n<p><a href="Ebb.html">Ebb</a></p>\n</body>\n`;
    await tree.put(from, Buffer.from(text('It turns.')), { ifNoneMatch: '*' });
    const real = treeWriter(dir, tree);
    let raced = 0;
    const race = async (rel: string) => {
      if (raced++) return;
      await tree.put(rel, Buffer.from(text('It turns, says the tablet.')), { ifMatch: tree.version(rel)!, device: 'tablet' });
    };
    const writer: LibraryWriter = {
      ...real,
      async write(f, bytes, base) {
        if (at === 'write' && f === path.join(dir, ...to.split('/'))) await race(to);
        return real.write(f, bytes, base);
      },
      async remove(f, base) {
        if (at === 'remove' && f === path.join(dir, ...from.split('/'))) await race(from);
        return real.remove(f, base);
      },
    };
    const pages = new PageStore({ library: () => dir, writer, log: () => {} });
    await pages.rename(from, newPath, null);
    assert.ok(raced > 0, 'the baseline: the device saved while the note moved');
    const now = readFileSync(path.join(dir, ...to.split('/')), 'utf8');
    assert.match(now, /says the tablet/);
    assert.match(now, at === 'remove' ? /href="\.\.\/Ebb\.html"/ : /<title>Low Tide<\/title>/, 'and it is rewritten for its new place');
    assert.equal(tree.version(from), null, 'the old file is gone');
    assert.equal(existsSync(path.join(dir, '.neo', 'pages', '.rename.json')), false, 'the rename finished');
  });
}
