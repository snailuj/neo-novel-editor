// Rule: Store-Writes-Keep-Device-Writes: a device write that lands between a store's read of a
// file and its write is never overwritten. The marks store reads again and keeps both marks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
