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
  steps.push(['keepUnsaved', () => store.keepUnsaved(id, 'ch-a', '<p>refused words</p>')]);
  steps.push(['keepUnsavedList', () => store.keepUnsavedList(id, 'darlings', [{ id: 'd-1', text: 'refused darling' }])]);
  steps.push(['dropUnsaved', async () => { assert.equal(await store.dropUnsaved((await store.keepUnsaved(id, 'ch-b', '<p>not needed</p>'))!), true); }]);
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

// Rule: a whole-file JSON write from the window never drops a change another device made since the window last read the file.
test('a library.json write keeps the keys another device changed since the window read it', async () => {
  const { h, store } = synced();
  await store.open();
  const seen = await store.readLibrary();
  // a pull brings in the other device's library.json
  const disk = JSON.parse(h.read('library.json'));
  h.write(['library.json'], JSON.stringify({ ...disk, fromOther: 1, spellLanguage: 'de' }));
  await store.writeLibrary({ ...seen, firstRunDone: true });
  let now = JSON.parse(h.read('library.json'));
  assert.equal(now.fromOther, 1, 'a key the other device added stays');
  assert.equal(now.spellLanguage, 'de', 'a key only the other device changed keeps its value');
  assert.equal(now.firstRunDone, true, 'the change made here lands');
  // the window still has not seen them: its next write keeps them too
  await store.writeLibrary({ ...seen, firstRunDone: true, uiZoom: 2 });
  now = JSON.parse(h.read('library.json'));
  assert.deepEqual([now.fromOther, now.spellLanguage, now.uiZoom], [1, 'de', 2]);
  // a key removed here goes, unless the other device changed it meanwhile
  h.write(['library.json'], JSON.stringify({ ...now, extra: true }));
  const { uiZoom: _, ...withoutZoom } = { ...seen, firstRunDone: true, uiZoom: 2 };
  await store.writeLibrary({ ...withoutZoom, firstRunDone: false });
  now = JSON.parse(h.read('library.json'));
  assert.deepEqual([now.firstRunDone, 'uiZoom' in now, now.extra], [false, false, true]);
  h.write(['library.json'], JSON.stringify({ ...now, uiZoom: 3 }));
  await store.writeLibrary({ ...withoutZoom, firstRunDone: false, extra: true });
  assert.equal(JSON.parse(h.read('library.json')).uiZoom, 3);
});

test('a sidecar list write keeps the entries another device added since the window read it', async () => {
  const { h, store } = synced();
  const book = await h.withBook();
  await store.open();
  assert.deepEqual(await store.readJSON(book.id, 'stickies', []), []);
  await store.writeJSON(book.id, 'stickies', [{ id: 's1', text: 'mine' }]);
  h.write([book.id, 'stickies.json'], JSON.stringify([{ id: 's1', text: 'mine' }, { id: 's2', text: 'theirs' }]));
  await store.writeJSON(book.id, 'stickies', [{ id: 's1', text: 'mine, edited' }, { id: 's3', text: 'mine too' }]);
  const now = JSON.parse(h.read(book.id, 'stickies.json'));
  assert.deepEqual(now.map((e: { id: string }) => e.id).sort(), ['s1', 's2', 's3']);
  assert.equal(now.find((e: { id: string }) => e.id === 's1').text, 'mine, edited');
  // an entry this window removed goes, one the other device added stays
  await store.writeJSON(book.id, 'stickies', [{ id: 's3', text: 'mine too' }]);
  assert.deepEqual(JSON.parse(h.read(book.id, 'stickies.json')).map((e: { id: string }) => e.id).sort(), ['s2', 's3']);
});

// Rule: what the window is taken to have seen of a file moves only once its write is on disk.
test('a sidecar or library save that failed once keeps its new entries when the window saves again', async () => {
  const { h, sync } = synced();
  const book = await h.withBook();
  let fail = false;
  const refuse = () => { if (fail) { fail = false; throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); } };
  const store = createSyncedStore({
    ...h.store,
    writeJSON: async (...a) => { refuse(); return h.store.writeJSON(...a); },
    writeLibrary: async (...a) => { refuse(); return h.store.writeLibrary(...a); },
  }, sync);
  await store.open();
  await store.readJSON(book.id, 'darlings', []);
  const lib = await store.readLibrary();
  await store.writeJSON(book.id, 'darlings', [{ id: 'd1', text: 'old' }]);
  const saves: [string, () => Promise<unknown>][] = [
    ['darlings.json', () => store.writeJSON(book.id, 'darlings', [{ id: 'd2', text: 'new' }, { id: 'd1', text: 'old' }])],
    ['library.json', () => store.writeLibrary({ ...lib, words: ['new'] })],
  ];
  for (const [name, save] of saves) {
    fail = true;
    await assert.rejects(save(), /ENOSPC/);
    assert.equal(fail, false, `${name}: the write was reached`);
    await save();
  }
  assert.deepEqual(JSON.parse(h.read(book.id, 'darlings.json')).map((e: { id: string }) => e.id), ['d2', 'd1']);
  assert.deepEqual(JSON.parse(h.read('library.json')).words, ['new']);
  assert.deepEqual(sync.clashes(), []);
});

// Rule: a file this device cannot read (locked, busy) refuses its own save and is skipped by the scan; it never stops the other files or the sync.
test('a chapter that is there but cannot be read refuses its save, and the rest still journals and scans', async () => {
  const { h, sync, store } = synced();
  await store.open();
  const book = await store.createBook({ title: 'Locked' });
  await store.writeChapter(book.id, 'c1', '<p>first</p>', '');
  const file = h.at(book.id, 'chapters', 'c1.html');
  fs.writeFileSync(file, '<p>words another device wrote</p>');
  const real = fs.readFileSync;
  (fs as { readFileSync: unknown }).readFileSync = (p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (p === file) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    return (real as (...a: unknown[]) => unknown)(p, ...rest);
  };
  try {
    await assert.rejects(store.writeChapter(book.id, 'c1', '<p>typed here</p>', '<p>first</p>'), (err: { code?: string }) => err.code === 'unreadable');
    await store.writeChapter(book.id, 'c2', '<p>second</p>', '');
    assert.ok(sync.pending().includes(`${book.id}/chapters/c2.html`), 'the other chapter was journalled');
    await sync.scan();
  } finally {
    (fs as { readFileSync: unknown }).readFileSync = real;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), '<p>words another device wrote</p>', 'nothing was written over it');
  await sync.scan();
  const lines = fs.readFileSync(path.join(h.dir, '.neo-sync', 'journal.jsonl'), 'utf8');
  assert.equal(lines.split('\n').filter((l) => l.includes('chapters/c1.html')).length, 2, 'once readable again, the scan journals it');
});

test('where the window and another device changed one library value, the window wins and the other copy is kept aside', async () => {
  const { h, sync, store } = synced();
  await store.open();
  const seen = await store.readLibrary();
  h.write(['library.json'], JSON.stringify({ ...JSON.parse(h.read('library.json')), spellLanguage: 'de' }));
  await store.writeLibrary({ ...seen, spellLanguage: 'fr' });
  assert.equal(JSON.parse(h.read('library.json')).spellLanguage, 'fr');
  const [clash] = sync.clashes();
  assert.equal(clash.path, 'library.json');
  assert.match(clash.code ?? '', /spellLanguage/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.dir, ...clash.kept!.split('/')), 'utf8')).spellLanguage, 'de');
});

// Rule: words kept after a refused save travel to the server like any file, outside every book and page tree.
test('words kept in Unsaved/ are journalled to go up, and are no chapter of any book', async () => {
  const { sync, store } = synced();
  await store.open();
  const book = await store.createBook({ title: 'Kept' });
  const where = await store.keepUnsaved(book.id, 'c1', '<p>refused words</p>');
  assert.ok(where);
  assert.ok(sync.pending().includes(`Unsaved/${path.basename(where)}`));
  assert.deepEqual((await store.readBookMeta(book.id))!.chapterOrder ?? [], []);
});

// Rule: a copy kept at quit that the chapter's save confirms before the next send never reaches the server;
// one a send caught first is deleted there too, so no other device keeps it.
for (const sentFirst of [false, true]) {
  test(`an Unsaved/ copy removed when its chapter save lands ${sentFirst ? 'after a send is gone from the server too' : 'is never sent'}`, async (t) => {
  const { startServer, tempHoard } = await import('../server/support.ts');
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const { client } = await startServer(t, tempHoard(t));
  const { h, sync, store } = synced();
  sync.setRemote(createRemote({ url: client.url, device: 'a' }));
  await store.open();
  const book = await store.createBook({ title: 'Quit' });
  await store.writeChapter(book.id, 'c1', '<p>one</p>', '');
  await sync.tick();
  const where = await store.keepUnsaved(book.id, 'c1', '<p>one two</p>');
  assert.ok(where && fs.existsSync(where));
  if (sentFirst) {
    await sync.tick();
    assert.ok((await client.changes(0, 5000)).json.changes.some((c: { path: string; version: string | null }) => c.path.startsWith('Unsaved/') && c.version), 'the copy reached the server');
  }
  await store.writeChapter(book.id, 'c1', '<p>one two</p>', '<p>one</p>');
  assert.equal(fs.existsSync(where!), false, 'the save landed and the copy went');
  await sync.tick();
  const live = (await client.changes(0, 5000)).json.changes.filter((c: { version: string | null }) => c.version !== null).map((c: { path: string }) => c.path);
  assert.deepEqual(live.filter((p: string) => p.startsWith('Unsaved/')), []);
  assert.deepEqual(sync.pending(), []);
  if (!sentFirst) assert.ok(!fs.readFileSync(path.join(h.dir, '.neo-sync', 'sync.log'), 'utf8').includes('sent Unsaved/'), 'nothing about the copy was sent');
  });
}

// Rule: a copy the window lets go of, of a chapter or of a list, goes from the server only once the
// server has the file that took its words, and only the process that made a copy may drop it.
for (const what of ['chapter', 'list, dropped by the window', 'list, dropped by its save'] as const) {
  test(`the server's Unsaved/ copy of a ${what}: waits for the file its words went to`, async (t) => {
    const { startServer, tempHoard } = await import('../server/support.ts');
    const { createRemote } = await import('../../../src/store/sync/remote.ts');
    const { client } = await startServer(t, tempHoard(t));
    const { h, sync, store } = synced();
    const real = createRemote({ url: client.url, device: 'a' });
    sync.setRemote(real);
    await store.open();
    const book = await store.createBook({ title: 'Drop' });
    const old = [{ id: 'd-1', text: 'one' }];
    const list = [...old, { id: 'd-2', text: 'two' }];
    await store.writeChapter(book.id, 'c1', '<p>one</p>', '');
    await store.writeJSON(book.id, 'darlings', old);
    await sync.tick();
    const chapter = what === 'chapter';
    const where = (await (chapter ? store.keepUnsaved(book.id, 'c1', '<p>one two</p>') : store.keepUnsavedList(book.id, 'darlings', list)))!;
    const copy = `Unsaved/${path.basename(where)}`;
    await sync.tick();
    assert.ok(await real.get(copy), 'baseline: the copy reached the server');

    const target = chapter ? `${book.id}/chapters/c1.html` : `${book.id}/darlings.json`;
    sync.setRemote({ ...real, put: async (p: string, bytes: Uint8Array, base: string | null) => (p === target ? { ok: false as const, status: 429, code: 'unknown' } : real.put(p, bytes, base)) });
    // the words land here with more beside them, so the store cannot tell the copy by its text
    if (chapter) await store.writeChapter(book.id, 'c1', '<p>one two three</p>', '<p>one</p>');
    else await store.writeJSON(book.id, 'darlings', what === 'list, dropped by its save' ? list : [...list, { id: 'd-3', text: 'three' }]);
    assert.equal(fs.existsSync(where), what !== 'list, dropped by its save');
    assert.equal(await createSyncedStore(h.store, sync).dropUnsaved(path.join(h.dir, target)), false, 'no other file goes');
    if (what !== 'list, dropped by its save') assert.equal(await store.dropUnsaved(where), true);
    assert.equal(fs.existsSync(where), false);
    await sync.tick();
    assert.ok(await real.get(copy), 'the server keeps it while the file waits');
    sync.setRemote(real);
    await sync.tick();
    assert.equal(await real.get(copy), null, 'and lets it go once it has the file');
    assert.deepEqual(sync.pending(), []);
    await sync.stop();
  });
}

// Windows refuses to show a deleted file while another program still has it open, and may go on listing it, so the scan after the delete cannot tell.
for (const listed of [false, true]) {
test(`the server keeps an Unsaved/ copy until it has the chapter, also when the disk says only later that the copy is gone here${listed ? ', and lists it till then' : ''}`, async (t) => {
  const { startServer, tempHoard } = await import('../server/support.ts');
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const { client } = await startServer(t, tempHoard(t));
  const { sync, store } = synced();
  const real = createRemote({ url: client.url, device: 'a' });
  sync.setRemote(real);
  await store.open();
  const book = await store.createBook({ title: 'Drop' });
  await store.writeChapter(book.id, 'c1', '<p>one</p>', '');
  await sync.tick();
  const where = (await store.keepUnsaved(book.id, 'c1', '<p>one two</p>'))!;
  await sync.tick();
  const copy = `Unsaved/${path.basename(where)}`;
  assert.ok(await real.get(copy), 'baseline: the copy reached the server');

  const chapter = `${book.id}/chapters/c1.html`;
  sync.setRemote({ ...real, put: async (p: string, bytes: Uint8Array, base: string | null) => (p === chapter ? { ok: false as const, status: 429, code: 'unknown' } : real.put(p, bytes, base)) });
  const stat = fs.statSync;
  let refused = 0;
  const busy = t.mock.method(fs, 'statSync', ((file: never, ...rest: never[]) => {
    if (String(file) === where && !fs.existsSync(where)) { refused += 1; throw Object.assign(new Error('operation not permitted, stat'), { code: 'EPERM' }); }
    return stat(file, ...rest);
  }) as typeof fs.statSync);
  const read = fs.readdirSync;
  const entry = read(path.dirname(where), { withFileTypes: true }).find((e) => e.name === path.basename(where))!;
  const still = t.mock.method(fs, 'readdirSync', ((dir: never, ...rest: never[]) => {
    const found = read(dir, ...rest) as unknown as fs.Dirent[];
    return listed && String(dir) === path.dirname(where) && !fs.existsSync(where) ? [...found, entry] : found;
  }) as unknown as typeof fs.readdirSync);
  await store.writeChapter(book.id, 'c1', '<p>one two</p>', '<p>one</p>');
  assert.ok(refused > 0 && !fs.existsSync(where), 'the copy went, and the disk would not say so');
  busy.mock.restore();
  still.mock.restore();
  await sync.tick();
  assert.ok(await real.get(copy), 'the server keeps the copy while the chapter waits');
  sync.setRemote(real);
  await sync.tick();
  assert.equal(await real.get(copy), null, 'and lets it go once it has the chapter');
  assert.deepEqual(sync.pending(), []);
  await sync.stop();
});
}

// Rule: the server keeps an Unsaved/ copy until it has the chapter that holds the same words.
for (const ending of ['accepted', 'clash'] as const) {
  test(`the server's Unsaved/ copy waits for its chapter, across a restart, and ${ending === 'clash' ? 'stays when the chapter clashes' : 'goes once the chapter is accepted'}`, async (t) => {
    const { startServer, tempHoard } = await import('../server/support.ts');
    const { createRemote } = await import('../../../src/store/sync/remote.ts');
    const { client } = await startServer(t, tempHoard(t));
    const { h, sync, store } = synced();
    const real = createRemote({ url: client.url, device: 'a' });
    sync.setRemote(real);
    await store.open();
    const book = await store.createBook({ title: 'Quit' });
    await store.writeChapter(book.id, 'c1', '<p>one</p>', '');
    await sync.tick();
    const where = (await store.keepUnsaved(book.id, 'c1', '<p>one two</p>'))!;
    await sync.tick();
    const copy = `Unsaved/${path.basename(where)}`;
    const chapter = `${book.id}/chapters/c1.html`;
    assert.equal((await real.get(copy)) !== null, true, 'the copy reached the server');

    // the server puts the chapter's send off, so the landed words are only here
    const putsOff = { ...real, put: async (p: string, bytes: Uint8Array, base: string | null) => (p === chapter ? { ok: false as const, status: 429, code: 'unknown' } : real.put(p, bytes, base)) };
    sync.setRemote(putsOff);
    await store.writeChapter(book.id, 'c1', '<p>one two</p>', '<p>one</p>');
    assert.equal(fs.existsSync(where), false, 'the save landed and the copy went here');
    await sync.scan();
    await store.writeChapter(book.id, 'c1', '<p>one two three</p>', '<p>one two</p>'); // typing goes on: the chapter's entry is now the later one
    await sync.tick();
    assert.ok(await real.get(copy), 'the server keeps the copy while the chapter waits');
    await sync.stop();

    const again = createSync({ root: h.dir, log: () => {}, saveDelayMs: 0, remote: putsOff });
    await again.tick();
    assert.ok(await real.get(copy), 'and after a restart');
    let theirs: string | null = null;
    if (ending === 'clash') {
      const out = await real.put(chapter, Buffer.from('<p>from another device</p>'), (await real.get(chapter))!.version);
      assert.ok(out.ok);
      theirs = out.version;
    }
    // answered as stale here, since a server that merges (Clashes-Merge-By-Paragraph) could settle this one itself
    again.setRemote(theirs === null ? real : { ...real, put: async (p, bytes, base) => (p === chapter ? { ok: false, status: 412, code: 'stale', version: theirs } : real.put(p, bytes, base)) });
    await again.tick();
    assert.deepEqual(again.pending(), []);
    if (ending === 'clash') {
      assert.deepEqual(again.clashes().map((c) => c.path), [chapter]);
      assert.equal(Buffer.from((await real.get(copy))!.bytes).toString('utf8'), '<p>one two</p>');
      assert.equal(fs.readFileSync(where, 'utf8'), '<p>one two</p>', 'and it is back here, so no later scan deletes it there');
      await again.tick();
      assert.ok(await real.get(copy));
    } else {
      assert.equal(await real.get(copy), null);
      assert.equal(Buffer.from((await real.get(chapter))!.bytes).toString('utf8'), '<p>one two three</p>');
    }
    await again.stop();
  });
}

// Rule: a book.json write from an open window never undoes what another device changed since the window took the book in, looked at or not.
async function openBook(chapterOrder: string[]) {
  const { h, sync, store } = synced();
  await store.open();
  const { id } = await store.createBook({ title: 'A Book' });
  await store.writeBookMeta(id, { ...(await store.readBookMeta(id))!, chapterOrder });
  const book = (await store.readBookMeta(id))!;
  const disk = () => JSON.parse(h.read(id, 'book.json')) as Record<string, unknown> & { chapterOrder: string[] };
  const pulled = (change: (m: ReturnType<typeof disk>) => object) => h.write([id, 'book.json'], JSON.stringify({ ...disk(), ...change(disk()) }));
  return { h, id, sync, store, book, disk, pulled, taken: { key: 'open-1', text: JSON.stringify(book) } };
}

test('a window that still lists a chapter another device deleted does not put it back', async () => {
  const { id, store, book, disk, pulled, taken, sync } = await openBook(['c1', 'c2', 'c3']);
  await store.writeBookMeta(id, { ...book, lastPosition: { chapterId: 'c1' } }, ['c1', 'c2', 'c3'], taken);
  pulled(() => ({ chapterOrder: ['c1', 'c3'], removedChapters: ['c2'], title: 'Renamed there', lastPosition: { chapterId: 'c3' } }));
  await store.readBookMeta(id); // a look at the disk, whose answer the window has not taken in yet
  for (const pIdx of [1, 2]) {
    await store.writeBookMeta(id, { ...book, lastPosition: { chapterId: 'c1', pIdx } }, ['c1', 'c2', 'c3'], taken);
    const now = disk();
    assert.deepEqual([now.chapterOrder, now.removedChapters, now.title], [['c1', 'c3'], ['c2'], 'Renamed there']);
    assert.deepEqual(now.lastPosition, { chapterId: 'c1', pIdx }, 'its own place is saved');
  }
  assert.deepEqual(sync.clashes(), [], 'a place in the book is no clash');
});

test('a chapter the window itself added, moved or took out is as the window has it', async () => {
  const { id, store, book, disk, pulled, taken } = await openBook(['c1', 'c2', 'c3']);
  await store.writeChapter(id, 'c2', '<p>two</p>', '');
  pulled(() => ({ title: 'Renamed there' }));
  await store.writeBookMeta(id, { ...book, chapterOrder: ['c3', 'c1', 'new'], removedChapters: ['c2'] }, undefined, taken);
  assert.deepEqual([disk().chapterOrder, disk().removedChapters, disk().title], [['c3', 'c1', 'new'], ['c2'], 'Renamed there']);
  // and an undo of its own delete stands, against the file it wrote itself
  await store.writeBookMeta(id, { ...book, chapterOrder: ['c1', 'c2', 'c3'] }, undefined, taken);
  assert.deepEqual([disk().chapterOrder, disk().removedChapters], [['c1', 'c2', 'c3'], undefined]);
});

test('once the window has taken the other device\'s list in, a chapter it puts back is back', async () => {
  const { id, store, book, disk, pulled, taken } = await openBook(['c1', 'c2']);
  await store.writeBookMeta(id, book, undefined, taken);
  pulled(() => ({ chapterOrder: ['c1'], removedChapters: ['c2'] }));
  const now = (await store.readBookMeta(id))!;
  await store.writeBookMeta(id, { ...now, chapterOrder: ['c1', 'c2'], removedChapters: undefined }, undefined, { key: 'open-2', text: JSON.stringify(now) });
  assert.deepEqual([disk().chapterOrder, disk().removedChapters], [['c1', 'c2'], undefined]);
});

test('a chapter another device added is still handed to the window first', async () => {
  const { id, store, book, disk, pulled, taken, sync } = await openBook(['c1']);
  pulled(() => ({ chapterOrder: ['c1', 'theirs'], title: 'There' }));
  assert.deepEqual(await store.writeBookMeta(id, { ...book, title: 'Here' }, ['c1'], taken), { unseen: ['theirs'] });
  assert.equal(disk().title, 'There');
  assert.deepEqual(sync.clashes(), []);
});

test('two titles given to one book on two devices: the window\'s stands and the other is kept aside, once', async () => {
  const { id, store, book, disk, pulled, taken, sync } = await openBook(['c1']);
  pulled(() => ({ title: 'There' }));
  for (let i = 0; i < 3; i += 1) await store.writeBookMeta(id, { ...book, title: 'Here' }, ['c1'], taken);
  assert.equal(disk().title, 'Here');
  assert.equal(sync.clashes().length, 1);
});

// Rule: a delete takes away what the window saw of a chapter; words that reached the file since are kept aside first.
test('a chapter deleted with words in its file the window never saw leaves them in a clash copy', async () => {
  const { h, sync, store } = synced();
  await store.open();
  const { id } = await store.createBook({ title: 'A Book' });
  await store.writeChapter(id, 'c2', '<p>seen</p>');
  h.write([id, 'chapters', 'c2.html'], '<p>seen, and more of b</p>'); // a pull brings them in
  await store.deleteChapter(id, 'c2', ['<p>seen</p>']);
  assert.equal(fs.existsSync(h.at(id, 'chapters', 'c2.html')), false, 'the delete stands');
  const kept = sync.clashes().map((c) => [c.path, fs.readFileSync(h.at(...c.kept!.split('/')), 'utf8')]);
  assert.deepEqual(kept, [[`${id}/chapters/c2.html`, '<p>seen, and more of b</p>']]);
});

test('a chapter deleted as the window saw it, or with no words in it, leaves no copy', async () => {
  const { sync, store } = synced();
  await store.open();
  const { id } = await store.createBook({ title: 'A Book' });
  await store.writeChapter(id, 'c1', '<p>one</p>');
  await store.writeChapter(id, 'c2', '<p><br></p>');
  await store.deleteChapter(id, 'c1', ['<p>before</p>', '<p>one</p>']);
  await store.deleteChapter(id, 'c2', []);
  await store.deleteChapter(id, 'never-there', []);
  assert.deepEqual(sync.clashes(), []);
});
