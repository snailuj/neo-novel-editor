import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createSyncedStore } from '../../../src/store/synced-store.ts';
import { createSync } from '../../../src/store/sync/engine.ts';
import { harness } from './support.ts';

function synced() {
  const h = harness();
  const sync = createSync({ root: h.dir, log: () => {}, saveDelayMs: 0 });
  const store = createSyncedStore(h.store, sync);
  const journalLines = () => fs.readFileSync(path.join(h.dir, '.neo-sync', 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).length;
  return { h, sync, store, journalLines };
}

// Rule: every store write journals all it changed by the time it resolves; a full scan afterwards finds nothing new.
test('each write method journals everything it changed before it resolves', async () => {
  const { h, sync, store, journalLines } = synced();
  await store.open();
  const steps: [string, () => Promise<unknown>][] = [];
  let id = '';
  steps.push(['readLibrary', () => store.readLibrary()]);
  steps.push(['createBook', async () => { id = (await store.createBook({ title: 'A Book' })).id; }]);
  steps.push(['writeChapter', () => store.writeChapter(id, 'ch-a', '<p>a</p>')]);
  steps.push(['writeChapter again', () => store.writeChapter(id, 'ch-a', '<p>a2</p>', '<p>a</p>')]);
  steps.push(['writeChapter clash twin', () => store.writeChapter(id, 'ch-a', '<p>mine</p>', '<p>other</p>')]);
  steps.push(['writeBookMeta', async () => { const m = (await store.readBookMeta(id))!; m.chapterOrder = ['ch-a']; await store.writeBookMeta(id, m); }]);
  steps.push(['writeAux', () => store.writeAux(id, 'notes', '<p>n</p>')]);
  steps.push(['writeSnapshotFile', () => store.writeSnapshotFile(id, 'snap-1', 'ch-a.html', '<p>a</p>')]);
  steps.push(['removeSnapshot', () => store.removeSnapshot(id, 'snap-1')]);
  steps.push(['writeJSON', () => store.writeJSON(id, 'sidecar.json', { a: 1 })]);
  steps.push(['writePainting', () => store.writePainting(id, { buffer: new Uint8Array([1, 2, 3]), ext: 'png', art: {} })]);
  steps.push(['deleteChapter', () => store.deleteChapter(id, 'ch-a')]);
  steps.push(['duplicateBook', () => store.duplicateBook(id, 'Copy')]);
  steps.push(['writeLibrary', async () => store.writeLibrary({ ...(await store.readLibrary()), firstRunDone: true })]);
  steps.push(['trashBook', () => store.trashBook(id, { trash: async (folder) => { fs.rmSync(folder, { recursive: true }); }, reveal: () => {} })]);
  for (const [name, step] of steps) {
    const before = journalLines();
    await step();
    const after = journalLines();
    await sync.scan();
    assert.equal(journalLines(), after, `${name}: a full scan found changes the write did not journal: ${fs.readFileSync(path.join(h.dir, '.neo-sync', 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).slice(after).join(' ')}`);
    if (!name.startsWith('readLibrary')) assert.ok(after > before || name === 'writeChapter clash twin', `${name} journalled nothing`);
  }
  assert.equal(fs.existsSync(h.at(id)), false);
  const deleted = fs.readFileSync(path.join(h.dir, '.neo-sync', 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.op === 'delete');
  assert.ok(deleted.some((e) => e.path === `${id}/book.json`), 'trashing the book journalled the delete of its files');
});

test('reads pass through without journalling', async () => {
  const { h, store, journalLines } = synced();
  const book = await h.withBook();
  await store.open();
  const before = journalLines();
  await store.readChapter(book.id, 'ch-aaa');
  await store.chapterStamps(book.id);
  await store.readAux(book.id, 'notes');
  assert.equal(journalLines(), before);
});

test('the synced store says where its copy is', () => {
  const { h, store } = synced();
  assert.equal(store.root, h.dir);
});
