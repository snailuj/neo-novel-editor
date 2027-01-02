import { test, expect } from '@playwright/test';
import { launchProfile } from '../support/electron-profile.mjs';
import {
  IDS, words, bookDir, readChapterWords, pageIds, onDisk, seed, flush, listedIds, merge, holdReplies, held, release,
  errorLog, paragraph, split, lock, refused, unlock,
} from '../support/undo-words.mjs';
import path from 'node:path';
import { readFile, readdir, writeFile, mkdir, rm } from 'node:fs/promises';

// The writer's words get lost: each test here is one rule that holds whichever
// way the app is left, undone or refused while its saves are still going.

const withBook = (body) => async () => {
  const fixture = await launchProfile();
  try {
    const { page } = fixture;
    await body({ fixture, page, bookId: await seed(page) });
  } finally { await fixture.close(); }
};

// another book to go to
const otherBook = (page) => page.evaluate(async () => {
  const meta = await neo.createBook({ title: 'Other synthetic book', author: 'Test author' });
  meta.chapterOrder = ['ch-other'];
  await neo.writeBookMeta(meta.id, meta);
  await neo.writeChapter(meta.id, 'ch-other', '<p>Foxtrot line.</p>');
  return meta.id;
});

const toShelf = (page) => page.evaluate(() => backToShelf());
const stay = async () => {};

// Rule: a merged chapter's file is deleted only while its book is the open one
// and does not list it. A file left over is harmless; a missing one is not.
const WORDS_TWO = 'Charlie line. Delta line.';
for (const c of [
  { name: 'undone, then the writer goes back to the shelf', undo: true, leave: toShelf, file: WORDS_TWO },
  { name: 'undone, then another book opened', undo: true, leave: async (page, other) => { await toShelf(page); await page.evaluate((id) => openBook(id), other); }, file: WORDS_TWO },
  { name: 'undone with the book still open', undo: true, leave: stay, file: WORDS_TWO },
  { name: 'not undone, the writer back on the shelf', undo: false, leave: toShelf, file: WORDS_TWO },
  { name: 'not undone, its book opened again', undo: false, leave: async (page, other, bookId) => { await toShelf(page); await page.evaluate((id) => openBook(id), bookId); }, file: WORDS_TWO },
  { name: 'not undone, the book still open', undo: false, leave: stay, file: 'NO FILE' },
]) {
  test(`a merge ${c.name} before book.json answers`, withBook(async ({ fixture, page, bookId }) => {
    const other = await otherBook(page);
    await holdReplies(fixture, 'book:writeMeta', true, 'ch-two');
    await merge(page);
    await expect.poll(() => held(fixture), 'the merge waits on book.json').toBe(1);
    expect(await readChapterWords(fixture, bookId, 'ch-two'), 'not deleted yet').toBe(WORDS_TWO);
    if (c.undo) {
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(async () => (await onDisk(fixture, bookId)).order).toEqual(IDS);
    }
    await c.leave(page, other, bookId);
    await release(fixture);
    await page.waitForTimeout(500); // the merge goes on to its delete
    expect(await readChapterWords(fixture, bookId, 'ch-two')).toBe(c.file);
  }));
}

// Rule: a whole-book restore that is undone, or whose book is closed, while its
// saves are going does nothing more, and it never writes or deletes a chapter
// that has left the window since it began.

// a chapter added after a snapshot (restoring takes it out), that snapshot on
// the page, and what the writer is told from here on
const addedSinceSnapshot = (page) => page.evaluate(async () => {
  const { snap } = await takeSnapshot('k');
  book.chapterOrder.push('ch-added');
  chapterHTML['ch-added'] = '<p>Foxtrot line.</p>';
  await persistChapter('ch-added');
  await saveMeta();
  renderChapters();
  switchTab('darlings'); // where snapshots are shown
  await showSnapshot(snap.name);
  window.__told = [];
  const hint = document.querySelector('#hint');
  // each message set, though only the last of several in a row is left on screen
  new MutationObserver((changes) => window.__told.push(...changes.flatMap((c) => [...c.addedNodes].map((n) => n.textContent)))).observe(hint, { childList: true });
});
const beginRestore = (page) => page.evaluate(() => {
  window.__restore = restoreSnapshot(null).then(() => 'done', (err) => String(err));
});
const restored = (page) => page.evaluate(() => window.__restore);
const toldRestored = (page) => page.evaluate(() => window.__told.filter((m) => m.includes('restored')).length);
const chapterFiles = async (fixture, bookId) => (await readdir(path.join(bookDir(fixture, bookId), 'chapters'))).sort();

// the chapter saves that reach the main process from now on
const countSaves = (fixture) => fixture.app.evaluate(({ ipcMain }) => {
  const original = ipcMain._invokeHandlers.get('chapter:write');
  globalThis.__saves = [];
  ipcMain.removeHandler('chapter:write');
  ipcMain.handle('chapter:write', (e, bookId, chId, ...rest) => {
    globalThis.__saves.push(chId);
    return original(e, bookId, chId, ...rest);
  });
});
const savesSince = (fixture) => fixture.app.evaluate(() => [...globalThis.__saves].sort());

// Ctrl+Z, and what stands after it, whichever of the restore's saves it met. The restore is told
// at once; the undo itself waits for this window's own chapter files, as it looks at them first.
const undone = {
  meanwhile: async (fixture) => {
    await fixture.page.keyboard.press('ControlOrMeta+z');
    expect(await fixture.page.evaluate(() => undoCount), 'the undo is asked for').toBe(1);
  },
  after: async (fixture, bookId) => {
    const { page } = fixture;
    await expect.poll(() => listedIds(page)).toContain('ch-added');
    await flush(page);
    expect(await page.evaluate(() => chapterHTML['ch-added']), 'its words are in the window').toBe('<p>Foxtrot line.</p>');
    expect(words(await page.locator('.chapter[data-id="ch-added"] .chapter-body').innerHTML())).toBe('Foxtrot line.');
    expect(await readChapterWords(fixture, bookId, 'ch-added')).toBe('Foxtrot line.');
    expect(await toldRestored(page), 'nothing says it was restored').toBe(0);
    expect(await page.evaluate(() => currentTab), 'the page came up with the restore, not after its saves').toBe('manuscript');
  },
};

for (const c of [
  {
    name: 'undone while its first save is unanswered', ...undone,
    meanwhile: async (fixture) => {
      await countSaves(fixture);
      await undone.meanwhile(fixture);
    },
    after: async (fixture, bookId) => {
      await undone.after(fixture, bookId);
      expect(await savesSince(fixture), "only the undo's own save follows it, of the chapter it brings back").toEqual(['ch-added']);
    },
  },
  {
    name: "undone while book.json's save is unanswered", hold: 'book:writeMeta', ...undone,
    meanwhile: async (fixture) => {
      await undone.meanwhile(fixture);
      await expect.poll(() => listedIds(fixture.page), 'which it does not wait for').toContain('ch-added');
    },
  },
  { name: "undone while a chapter file's delete is unanswered", hold: 'chapter:delete', ...undone },
  {
    name: 'left for another book while its first save is unanswered', meanwhile: async (fixture, other) => {
      await toShelf(fixture.page);
      await fixture.page.evaluate((id) => openBook(id), other);
    },
    after: async (fixture, bookId, other) => {
      await flush(fixture.page);
      expect(await chapterFiles(fixture, other)).toEqual(['ch-other.html']);
      expect((await onDisk(fixture, other)).files).toEqual({ 'ch-other': 'Foxtrot line.' });
      expect(await readChapterWords(fixture, bookId, 'ch-added'), 'no file deleted').toBe('Foxtrot line.');
      expect(await toldRestored(fixture.page)).toBe(0);
    },
  },
  {
    name: 'left for the shelf while its first save is unanswered', meanwhile: (fixture) => toShelf(fixture.page),
    after: async (fixture, bookId) => {
      expect(await readChapterWords(fixture, bookId, 'ch-added'), 'no file deleted').toBe('Foxtrot line.');
      expect(await toldRestored(fixture.page)).toBe(0);
    },
  },
  {
    name: 'with a chapter deleted while its first save is unanswered', meanwhile: async (fixture) => {
      await fixture.page.evaluate(() => deleteChapterToDarlings('ch-two'));
    },
    after: async (fixture, bookId) => {
      await flush(fixture.page);
      expect(await chapterFiles(fixture, bookId), 'no empty file comes back for it').toEqual(['ch-one.html', 'ch-three.html']);
      expect(await toldRestored(fixture.page)).toBe(1);
    },
  },
  {
    name: 'left to finish while its first save is unanswered', meanwhile: async () => {},
    after: async (fixture, bookId) => {
      await flush(fixture.page);
      expect((await onDisk(fixture, bookId)).order).toEqual(IDS);
      expect(await readChapterWords(fixture, bookId, 'ch-added')).toBe('NO FILE');
      expect(await toldRestored(fixture.page)).toBe(1);
      expect(await fixture.page.evaluate(() => currentTab)).toBe('manuscript');
    },
  },
]) {
  test(`a whole-book restore ${c.name}`, withBook(async ({ fixture, page, bookId }) => {
    const other = await otherBook(page);
    await addedSinceSnapshot(page);
    await holdReplies(fixture, c.hold || 'chapter:write', true);
    await beginRestore(page);
    await expect.poll(() => held(fixture), 'the restore waits on that save').toBe(1);
    await c.meanwhile(fixture, other);
    await release(fixture);
    expect(await restored(page), 'the restore ends without an error').toBe('done');
    await c.after(fixture, bookId, other);
  }));
}

// Rule: Ctrl+Z, or leaving the book, while a delete waits on the disk ends the
// delete: nothing more leaves the book, Darlings keeps no copy of what an undo
// put back, and nothing says it was removed.

const listen = (page) => page.evaluate(() => {
  window.__told = [];
  const hint = document.querySelector('#hint');
  // each message set, though only the last of several in a row is left on screen
  new MutationObserver((changes) => window.__told.push(...changes.flatMap((c) => [...c.addedNodes].map((n) => n.textContent)))).observe(hint, { childList: true });
});
const toldRemoved = (page) => page.evaluate(() => window.__told.filter((m) => m.includes('removed')).length);
const darlingsOnDisk = async (fixture, bookId) =>
  JSON.parse(await readFile(path.join(bookDir(fixture, bookId), 'darlings.json'), 'utf8').catch(() => '[]')).map((d) => words(d.html));
const setChapter = (page, chId, html) => page.evaluate(async ({ chId, html }) => {
  chapterHTML[chId] = html;
  await persistChapter(chId);
  renderChapters();
}, { chId, html });

// the delete from the chapter menu and the outline's list
const menuDelete = (page) => page.evaluate(() => {
  window.__delete = deleteChapterToDarlings('ch-two').then(() => 'done', (err) => String(err));
});
// the Delete key on picked cards, on the outline shown as cards
const showCards = (page) => page.evaluate(() => {
  library.features = { ...library.features, cards: true };
  library.outlineView = 'cards';
  switchTab('outline');
});
const cardsDelete = (keys) => (page) => page.evaluate((keys) => {
  cardSel = new Set(keys);
  window.__delete = deleteSelectedCards().then(() => 'done', (err) => String(err));
}, keys);
const finished = (page) => page.evaluate(() => window.__delete);

const untouched = async (fixture, bookId) => {
  await fixture.page.waitForTimeout(300); // the rest of the undo's saves
  await flush(fixture.page);
  expect(await onDisk(fixture, bookId)).toEqual({
    order: IDS,
    files: { 'ch-one': 'Alpha line. Bravo line.', 'ch-two': WORDS_TWO, 'ch-three': 'Echo line.' },
    titles: [],
  });
  expect(await darlingsOnDisk(fixture, bookId)).toEqual([]);
  expect(await fixture.page.evaluate(() => darlings.length), 'and none in the window').toBe(0);
  expect(await toldRemoved(fixture.page), 'nothing says it was removed').toBe(0);
};
const undo = async (fixture) => {
  await fixture.page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => listedIds(fixture.page)).toEqual(IDS);
};

const notes = (page, bookId) => page.evaluate((id) => neo.writeAux(id, 'notes-ch-two', '<p>Note line.</p>'), bookId);
for (const c of [
  { name: 'undone while darlings.json is unanswered', hold: 'json:write' },
  { name: 'undone while its notes page is read', hold: 'aux:read', before: notes },
  {
    // no words of its own, so the first darlings.json is the notes page's
    name: 'undone while its notes page goes to Darlings', hold: 'json:write',
    before: async (page, bookId) => { await setChapter(page, 'ch-two', '<p><br></p>'); await notes(page, bookId); },
    after: async (fixture, bookId) => {
      await flush(fixture.page);
      expect((await onDisk(fixture, bookId)).order).toEqual(IDS);
      expect(await darlingsOnDisk(fixture, bookId)).toEqual([]);
      expect(await toldRemoved(fixture.page)).toBe(0);
    },
  },
  { name: "undone while book.json's save is unanswered", hold: 'book:writeMeta' },
]) {
  test(`a chapter delete ${c.name}`, withBook(async ({ fixture, page, bookId }) => {
    await c.before?.(page, bookId);
    await listen(page);
    await holdReplies(fixture, c.hold, true);
    await menuDelete(page);
    await expect.poll(() => held(fixture), 'the delete waits').toBe(1);
    await undo(fixture);
    await release(fixture);
    expect(await finished(page)).toBe('done');
    await (c.after || untouched)(fixture, bookId);
  }));
}

for (const c of [
  { name: 'left for the shelf', leave: toShelf },
  { name: 'left for another book', leave: async (page, other) => { await toShelf(page); await page.evaluate((id) => openBook(id), other); } },
]) {
  test(`a chapter delete ${c.name} while darlings.json is unanswered`, withBook(async ({ fixture, page, bookId }) => {
    const other = await otherBook(page);
    await listen(page);
    await holdReplies(fixture, 'json:write', true);
    await menuDelete(page);
    await expect.poll(() => held(fixture), 'the delete waits').toBe(1);
    await c.leave(page, other);
    await release(fixture);
    expect(await finished(page)).toBe('done');
    await page.waitForTimeout(300);
    expect((await onDisk(fixture, bookId)).order).toEqual(IDS);
    expect(await readChapterWords(fixture, bookId, 'ch-two')).toBe(WORDS_TWO);
    expect((await onDisk(fixture, other)).files).toEqual({ 'ch-other': 'Foxtrot line.' });
    expect(await toldRemoved(page)).toBe(0);
  }));
}

test('a chapter delete left alone while darlings.json is unanswered goes through', withBook(async ({ fixture, page, bookId }) => {
  await listen(page);
  await holdReplies(fixture, 'json:write', true);
  await menuDelete(page);
  await expect.poll(() => held(fixture)).toBe(1);
  await release(fixture);
  expect(await finished(page)).toBe('done');
  await flush(page);
  expect((await onDisk(fixture, bookId)).order).toEqual(['ch-one', 'ch-three']);
  expect(await readChapterWords(fixture, bookId, 'ch-two')).toBe('NO FILE');
  expect(await darlingsOnDisk(fixture, bookId)).toEqual([WORDS_TWO]);
  expect(await toldRemoved(page)).toBe(1);
}));

// Each card kind has its own delete, and each writes Darlings before the page
// lets go: two of a kind, so the delete has a next step to stop
const SPLIT_ONE = '<p>Alpha line.</p><p class="scene-break">***</p><p>Bravo line.</p><p class="scene-break">***</p><p>Golf line.</p>';
const LOOSE = [{ id: 'lc-one', html: '<p>Hotel line.</p>', text: '' }, { id: 'lc-two', html: '<p>India line.</p>', text: '' }];
for (const c of [
  { name: 'chapter cards', keys: ['c|ch-two', 'c|ch-three'] },
  { name: 'section cards', keys: ['s|ch-one|1|', 's|ch-one|2|'], one: SPLIT_ONE },
  { name: 'loose cards', keys: ['l|lc-one', 'l|lc-two'], loose: LOOSE },
  { name: 'a section and a loose card', keys: ['s|ch-one|1|', 'l|lc-one'], one: SPLIT_ONE, loose: LOOSE },
]) {
  test(`a delete of ${c.name} undone while darlings.json is unanswered`, withBook(async ({ fixture, page, bookId }) => {
    if (c.one) await setChapter(page, 'ch-one', c.one);
    if (c.loose) await page.evaluate(async (loose) => { book.looseCards = loose; await saveMeta(); }, c.loose);
    await showCards(page);
    await listen(page);
    await holdReplies(fixture, 'json:write', true);
    await cardsDelete(c.keys)(page);
    await expect.poll(() => held(fixture), 'the delete waits').toBe(1);
    await undo(fixture);
    await release(fixture);
    expect(await finished(page)).toBe('done');
    await page.waitForTimeout(300);
    await flush(page);
    const disk = await onDisk(fixture, bookId);
    expect(disk.order).toEqual(IDS);
    expect(disk.files).toEqual({
      'ch-one': c.one ? 'Alpha line. *** Bravo line. *** Golf line.' : 'Alpha line. Bravo line.',
      'ch-two': WORDS_TWO,
      'ch-three': 'Echo line.',
    });
    expect(await darlingsOnDisk(fixture, bookId)).toEqual([]);
    expect(await page.evaluate(() => (book.looseCards || []).map((x) => x.id))).toEqual(c.loose ? ['lc-one', 'lc-two'] : []);
    expect(await toldRemoved(page)).toBe(0);
  }));
}

const SCRIPT = '<p class="sp-heading">INT. ROOM - DAY</p><p>Juliet line.</p><p class="sp-heading">EXT. YARD - DAY</p><p>Kilo line.</p>';
test('a delete of scene cards undone while darlings.json is unanswered', withBook(async ({ fixture, page }) => {
  const scriptId = await page.evaluate(async (html) => {
    const meta = await neo.createBook({ title: 'Synthetic script', author: 'Test author' });
    Object.assign(meta, { format: 'screenplay', chapterOrder: ['ch-script'] });
    await neo.writeBookMeta(meta.id, meta);
    await neo.writeChapter(meta.id, 'ch-script', html);
    await openBook(meta.id);
    switchTab('outline');
    return meta.id;
  }, SCRIPT);
  const whole = 'INT. ROOM - DAY Juliet line. EXT. YARD - DAY Kilo line.';
  const keys = await page.evaluate(() => selectableCells().filter((x) => x.dataset.kind === 'scene').map(cardKey));
  expect(keys, 'two scene cards').toHaveLength(2);
  await listen(page);
  await holdReplies(fixture, 'json:write', true);
  await cardsDelete(keys)(page);
  await expect.poll(() => held(fixture), 'the delete waits').toBe(1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => page.evaluate(() => darlings.length)).toBe(0);
  await release(fixture);
  expect(await finished(page)).toBe('done');
  await page.waitForTimeout(300);
  await flush(page);
  expect(await readChapterWords(fixture, scriptId, 'ch-script')).toBe(whole);
  expect(words(await page.locator('.chapter-body').innerHTML())).toBe(whole);
  expect(await darlingsOnDisk(fixture, scriptId)).toEqual([]);
  expect(await toldRemoved(page)).toBe(0);
}));

// A refused write that answers only after the undo: the delete takes back its
// own entry and no other. In the main process, the next darlings.json write is
// refused once release() is called.
const holdRefusal = (fixture) => fixture.app.evaluate(({ ipcMain }) => {
  const original = ipcMain._invokeHandlers.get('json:write');
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  globalThis.__release = release;
  globalThis.__held = 0;
  ipcMain.removeHandler('json:write');
  ipcMain.handle('json:write', async (...args) => {
    if (globalThis.__held++) return original(...args);
    await gate;
    throw new Error('EPERM: locked');
  });
});
const withOldDarling = (page) => page.evaluate(async () => {
  darlings.push({ id: 'd-old', html: '<p>Old line.</p>', text: 'Old line.' });
  await writeSidecar(book.id, 'darlings', darlings);
});
const toScript = (page) => page.evaluate(async (html) => {
  const meta = await neo.createBook({ title: 'Synthetic script', author: 'Test author' });
  Object.assign(meta, { format: 'screenplay', chapterOrder: ['ch-script'] });
  await neo.writeBookMeta(meta.id, meta);
  await neo.writeChapter(meta.id, 'ch-script', html);
  await openBook(meta.id);
  return meta.id;
}, SCRIPT);
const keyOf = (page, kind) => page.evaluate((kind) => cardKey(selectableCells().find((x) => x.dataset.kind === kind)), kind);

for (const c of [
  { name: 'section', keys: async () => ['s|ch-one|1|'], before: (page) => setChapter(page, 'ch-one', SPLIT_ONE) },
  { name: 'loose', keys: async () => ['l|lc-one'], before: (page) => page.evaluate(async (loose) => { book.looseCards = loose; await saveMeta(); }, LOOSE) },
  { name: 'scene', keys: async (page) => [await keyOf(page, 'scene')], before: toScript },
]) {
  test(`a delete of a ${c.name} card undone before darlings.json refuses it leaves the other darlings`, withBook(async ({ fixture, page, bookId }) => {
    const shown = (await c.before(page)) || bookId;
    await showCards(page);
    await withOldDarling(page);
    await holdRefusal(fixture);
    await listen(page);
    await cardsDelete(await c.keys(page))(page);
    await expect.poll(() => held(fixture), 'the delete waits').toBe(1);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => page.evaluate(() => darlings.map((d) => d.id))).toEqual(['d-old']);
    await release(fixture);
    expect(await finished(page)).toBe('done');
    await page.waitForTimeout(300);
    await flush(page);
    expect(await page.evaluate(() => darlings.map((d) => d.id))).toEqual(['d-old']);
    expect(await darlingsOnDisk(fixture, shown)).toEqual(['Old line.']);
    expect(await page.evaluate(() => window.__told.filter((m) => m.includes('Darlings')).length), 'no notice about a delete that is over').toBe(0);
  }));
}

// Rule: a chapter's refused words are in a file in Unsaved at once, not only
// when the writer leaves, so a crash takes nothing. One file a chapter, holding
// its newest refused words; none once the chapter is saved or deleted.

const unsavedDir = (fixture) => path.join(fixture.profile, 'documents', 'NEO Library', 'Unsaved');
const unsaved = async (fixture) => {
  // a file still being written has a .tmp name, and is renamed once it is whole
  const names = (await readdir(unsavedDir(fixture)).catch(() => [])).filter((name) => !name.endsWith('.tmp'));
  return Promise.all(names.sort().map(async (name) => ({ name, words: words(await readFile(path.join(unsavedDir(fixture), name), 'utf8')) })));
};
const unsavedWords = async (fixture) => (await unsaved(fixture)).map((f) => f.words);
const typeAfter = async (page, line, text) => {
  await paragraph(page, line).click();
  await page.keyboard.press('End');
  await page.keyboard.type(text);
};
// what the 20 s tick and a blur do, without waiting for them
const retry = (page) => page.evaluate(async () => {
  flushAllSaves();
  await Promise.allSettled(Object.values(chapterChain));
});
const remove = async (fixture, bookId) => {
  await fixture.page.evaluate(() => deleteChapterToDarlings('ch-two'));
  await expect.poll(() => readChapterWords(fixture, bookId, 'ch-two')).toBe('NO FILE');
};
const join = async (fixture, bookId) => {
  await merge(fixture.page);
  await expect.poll(() => readChapterWords(fixture, bookId, 'ch-two')).toBe('NO FILE');
};

for (const c of [{ name: 'a delete', act: remove }, { name: 'a merge', act: join }]) {
  test(`${c.name} undone with the put-back chapter's file locked keeps its words in Unsaved at once`, withBook(async ({ fixture, page, bookId }) => {
    await c.act(fixture, bookId);
    await flush(page);
    await lock(fixture, 'chapters/ch-two.html');
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => refused(fixture), 'the save really was refused').toBeGreaterThan(0);
    await expect.poll(() => unsavedWords(fixture)).toEqual([WORDS_TWO]);
    expect(await readChapterWords(fixture, bookId, 'ch-two'), 'and the chapter has no file').toBe('NO FILE');

    const [first] = await unsaved(fixture);
    await retry(page);
    expect(await unsaved(fixture), 'the same words refused again make no second file').toEqual([first]);

    const before = await refused(fixture);
    await typeAfter(page, 'Delta line.', ' Typed after.');
    await expect.poll(() => refused(fixture)).toBeGreaterThan(before);
    await expect.poll(() => unsavedWords(fixture), 'the newer words replace the older copy').toEqual([WORDS_TWO + ' Typed after.']);

    await unlock(fixture);
    // saved words have moved on from the copy by now
    await typeAfter(page, 'Delta line.', ' And on.');
    await flush(page);
    await expect.poll(() => readChapterWords(fixture, bookId, 'ch-two')).toBe(WORDS_TWO + ' Typed after. And on.');
    await expect.poll(() => unsavedWords(fixture), 'saved: no copy is left').toEqual([]);
  }));
}

const lockedTyping = async (fixture, text = ' Typed after.') => {
  await lock(fixture, 'chapters/ch-two.html');
  await typeAfter(fixture.page, 'Delta line.', text);
  await expect.poll(() => refused(fixture), 'the save really was refused').toBeGreaterThan(0);
  await expect.poll(() => unsavedWords(fixture)).toEqual([WORDS_TWO + text]);
};

test('a chapter deleted after its words were refused leaves no copy in Unsaved', withBook(async ({ fixture, bookId }) => {
  await lockedTyping(fixture);
  await remove(fixture, bookId);
  expect(await darlingsOnDisk(fixture, bookId), 'its words are in Darlings').toEqual([WORDS_TWO + ' Typed after.']);
  await expect.poll(() => unsavedWords(fixture)).toEqual([]);
}));

test('leaving the book keeps the copy already made, and a later session never removes it', withBook(async ({ fixture, page, bookId }) => {
  await lockedTyping(fixture);
  const [first] = await unsaved(fixture);
  await listen(page);
  await toShelf(page);
  expect(await unsaved(fixture), 'no second file').toEqual([first]);
  expect(await page.evaluate((name) => window.__told.filter((m) => m.includes(name)).length, first.name), 'the notice names it').toBe(1);

  await page.evaluate((id) => openBook(id), bookId);
  await typeAfter(page, 'Delta line.', ' Another day.');
  await expect.poll(async () => (await unsaved(fixture)).length, 'a copy of the new words, beside the first').toBe(2);
  await unlock(fixture);
  await flush(page);
  await expect.poll(() => readChapterWords(fixture, bookId, 'ch-two')).toBe(WORDS_TWO + ' Another day.');
  await expect.poll(() => unsaved(fixture), 'only the words left behind stay').toEqual([first]);
}));

test('words no folder will take are logged once, not at every retry', withBook(async ({ fixture, page }) => {
  // a file stands where each Unsaved folder would go
  const userData = await fixture.app.evaluate(({ app }) => app.getPath('userData'));
  await mkdir(userData, { recursive: true });
  for (const dir of [unsavedDir(fixture), path.join(userData, 'Unsaved')]) await writeFile(dir, 'in the way');
  const lost = async () => (await errorLog(fixture)).split('\n').filter((l) => l.includes('NOT kept') && l.includes('[renderer]')).length;
  await lock(fixture, 'chapters/ch-two.html');
  await typeAfter(page, 'Delta line.', ' Typed after.');
  await expect.poll(lost).toBe(1);
  const before = await refused(fixture);
  for (let i = 0; i < 3; i++) await retry(page);
  expect(await refused(fixture), 'the retries were refused too').toBeGreaterThanOrEqual(before + 3);
  await page.waitForTimeout(300);
  expect(await lost()).toBe(1);
}));

// Rule: an undo (or redo) that brings a chapter back saves it before it
// shortens any other, so until its save has answered, the words that moved are
// still in the file they moved from.

// the writes of one chapter are carried out at once and their answers wait for release()
const holdChapter = (fixture, chId) => fixture.app.evaluate(({ ipcMain }, chId) => {
  const original = ipcMain._invokeHandlers.get('chapter:write');
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  globalThis.__release = release;
  globalThis.__held = 0;
  ipcMain.removeHandler('chapter:write');
  ipcMain.handle('chapter:write', async (...args) => {
    const out = await original(...args);
    if (args[2] === chId) { globalThis.__held++; await gate; }
    return out;
  });
}, chId);
const flushNow = (page) => page.evaluate(() => { flushAllSaves(); });
const MERGED = 'Alpha line. Bravo line. Charlie line. Delta line.';

test('a merge undone leaves both texts in the upper file until the lower chapter is saved', withBook(async ({ fixture, page, bookId }) => {
  await join(fixture, bookId);
  await flush(page);
  expect(await readChapterWords(fixture, bookId, 'ch-one')).toBe(MERGED);
  await holdChapter(fixture, 'ch-two');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => held(fixture), 'the lower chapter is unanswered').toBe(1);
  await typeAfter(page, 'Bravo line.', ' Typed after.');
  await flushNow(page); // a blur, or the 20 s tick
  await page.waitForTimeout(1200); // past the typing's own save
  expect(await readChapterWords(fixture, bookId, 'ch-one')).toBe(MERGED);
  await release(fixture);
  await flush(page);
  expect(await onDisk(fixture, bookId)).toEqual({
    order: IDS,
    files: { 'ch-one': 'Alpha line. Bravo line. Typed after.', 'ch-two': WORDS_TWO, 'ch-three': 'Echo line.' },
    titles: [],
  });
}));

test('a split redone leaves both texts in the upper file until the new chapter is saved', withBook(async ({ fixture, page, bookId }) => {
  await split(page);
  await flush(page);
  const added = (await listedIds(page))[1];
  await page.evaluate(() => structuralUndo());
  await flush(page);
  const whole = await readChapterWords(fixture, bookId, 'ch-one');
  expect(whole, 'the undo put both texts in the upper chapter').toBe('Alpha line. *** Bravo line.');
  await holdChapter(fixture, added);
  await page.evaluate(() => { window.__redo = structuralRedo(); });
  await expect.poll(() => held(fixture), 'the new chapter is unanswered').toBe(1);
  await page.waitForTimeout(300);
  expect(await readChapterWords(fixture, bookId, 'ch-one')).toBe(whole);
  await release(fixture);
  await page.evaluate(() => window.__redo);
  await flush(page);
  expect(await readChapterWords(fixture, bookId, 'ch-one')).toBe('Alpha line.');
  expect(await readChapterWords(fixture, bookId, added)).toBe('Bravo line.');
}));

test('a merge undone with the lower chapter refused still shortens the upper one, its words being in Unsaved', withBook(async ({ fixture, page, bookId }) => {
  await join(fixture, bookId);
  await flush(page);
  await lock(fixture, 'chapters/ch-two.html');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => refused(fixture), 'the lower chapter really was refused').toBeGreaterThan(0);
  await expect.poll(() => readChapterWords(fixture, bookId, 'ch-one')).toBe('Alpha line. Bravo line.');
  expect(await unsavedWords(fixture)).toEqual([WORDS_TWO]);
}));

// Rule: the sticky notes and Darlings are kept as chapters are. A list's words
// the disk refuses are in Unsaved at once and when the writer leaves, one copy a
// list, and none once the list is saved.

const listOnDisk = async (fixture, bookId, name) =>
  JSON.parse(await readFile(path.join(bookDir(fixture, bookId), name + '.json'), 'utf8').catch(() => '[]')).map((e) => words(e.html || e.text));
const addNote = async (page, text) => {
  await paragraph(page, 'Delta line.').click();
  await page.keyboard.press('End');
  await page.keyboard.press('ControlOrMeta+Shift+X');
  await expect(page.locator('.sticky textarea:focus')).toHaveCount(1);
  await page.keyboard.type(text);
};
const moreNote = async (page, text) => {
  await page.locator('.sticky textarea').first().focus();
  await page.keyboard.press('End');
  await page.keyboard.type(text);
};
const told = (page, part) => page.evaluate((part) => window.__told.filter((m) => m.includes(part)).length, part);
const lockedNote = async (fixture) => {
  await lock(fixture, 'stickies.json');
  await addNote(fixture.page, 'Check the harbour.');
  await expect.poll(() => refused(fixture), 'the save really was refused').toBeGreaterThan(0);
  await expect.poll(() => unsavedWords(fixture), 'at once, with nothing closed').toEqual(['Check the harbour.']);
};

test('a sticky note refused is in Unsaved at once, and stays until it is saved', withBook(async ({ fixture, page, bookId }) => {
  await lockedNote(fixture);
  await moreNote(page, ' Then the bridge.');
  await expect.poll(() => unsavedWords(fixture), 'the newer words replace the older copy').toEqual(['Check the harbour. Then the bridge.']);
  const [first] = await unsaved(fixture);
  expect(first.name).toContain('-stickies-');
  await retry(page);
  await page.waitForTimeout(300);
  expect(await unsaved(fixture), 'the same words refused again make no second file').toEqual([first]);

  await listen(page);
  await toShelf(page);
  expect(await unsaved(fixture), 'leaving makes no second file').toEqual([first]);
  expect(await told(page, first.name), 'the notice names the file').toBe(1);
  expect(await told(page, 'Notes & Comments'), 'and the list').toBe(1);
  expect(await listOnDisk(fixture, bookId, 'stickies'), 'the list really lacks them').toEqual([]);

  await page.evaluate((id) => openBook(id), bookId);
  expect(await page.evaluate(() => stickies.map((s) => s.text)), 'the words still on their way are the ones shown').toEqual(['Check the harbour. Then the bridge.']);
  await unlock(fixture);
  await flush(page);
  await expect.poll(() => listOnDisk(fixture, bookId, 'stickies')).toEqual(['Check the harbour. Then the bridge.']);
  await expect.poll(() => unsavedWords(fixture), 'saved: no copy is left').toEqual([]);
}));

test('a sticky note saved after it moved on from its copy leaves none', withBook(async ({ fixture, page, bookId }) => {
  await lockedNote(fixture);
  await unlock(fixture);
  await moreNote(page, ' Then the bridge.');
  await expect.poll(() => listOnDisk(fixture, bookId, 'stickies')).toEqual(['Check the harbour. Then the bridge.']);
  await expect.poll(() => unsavedWords(fixture)).toEqual([]);
}));

test('a footnote sent to Darlings and refused is in Unsaved, without what Darlings already holds', withBook(async ({ fixture, page, bookId }) => {
  await withOldDarling(page);
  const other = await otherBook(page);
  await lock(fixture, 'darlings.json');
  await page.evaluate(() => footnoteToDarlings({ dataset: { note: 'Kite words.' } }, 'ch-one'));
  await expect.poll(() => refused(fixture), 'the save really was refused').toBeGreaterThan(0);
  await expect.poll(() => unsavedWords(fixture)).toEqual(['Footnote Kite words.']);
  const [first] = await unsaved(fixture);
  expect(first.name).toContain('-darlings-');

  await listen(page);
  await toShelf(page);
  expect(await unsaved(fixture)).toEqual([first]);
  expect(await told(page, first.name)).toBe(1);
  expect(await told(page, 'Darlings')).toBe(1);

  await unlock(fixture);
  await page.evaluate((id) => openBook(id), other);
  await flush(page);
  await expect.poll(() => listOnDisk(fixture, bookId, 'darlings')).toEqual(['Kite words.', 'Old line.']);
  await expect.poll(() => unsavedWords(fixture)).toEqual([]);
}));

for (const c of [
  { name: 'a sticky note', act: (page) => addNote(page, 'Check the harbour.'), list: 'stickies', title: 'Notes & Comments', words: ['Check the harbour.'] },
  { name: 'a footnote sent to Darlings', act: (page) => page.evaluate(() => footnoteToDarlings({ dataset: { note: 'Kite words.' } }, 'ch-one')), list: 'darlings', title: 'Darlings', words: ['Kite words.'] },
]) {
  test(`leaving straight after ${c.name}, with the disk willing, keeps and says nothing`, withBook(async ({ fixture, page, bookId }) => {
    await listen(page);
    await c.act(page);
    await toShelf(page);
    // (the chapter a note's flag sits in has its own save, still on its way)
    expect((await unsaved(fixture)).filter((f) => f.name.includes('-' + c.list + '-'))).toEqual([]);
    expect(await page.evaluate((title) => window.__told.filter((m) => m.includes(title) && m.includes('not saved')).length, c.title)).toBe(0);
    await expect.poll(() => listOnDisk(fixture, bookId, c.list)).toEqual(c.words);
  }));
}

// Rule: the file a notice names is there and holds the words, and nothing is told
// of words that are saved: the store is asked each time, as only it knows the disk.

const NOT_SAVED = 'was not saved';
const removeCopies = async (fixture) => {
  for (const { name } of await unsaved(fixture)) await rm(path.join(unsavedDir(fixture), name));
};
const footnote = (page) => page.evaluate(() => footnoteToDarlings({ dataset: { note: 'Kite words.' } }, 'ch-one'));

test('a copy the writer removed is made again as the book is left', withBook(async ({ fixture, page }) => {
  await lockedTyping(fixture);
  await removeCopies(fixture);
  await listen(page);
  await toShelf(page);
  const [copy, ...more] = await unsaved(fixture);
  expect([copy?.words, more.length]).toEqual([WORDS_TWO + ' Typed after.', 0]);
  expect(await told(page, copy.name), 'the notice names it').toBe(1);
}));

test('words left behind, their copy removed, then typed again and refused are copied again', withBook(async ({ fixture, page, bookId }) => {
  await lockedTyping(fixture);
  await toShelf(page);
  await removeCopies(fixture);
  await page.evaluate((id) => openBook(id), bookId);
  await typeAfter(page, 'Delta line.', ' Typed after.');
  await expect.poll(() => unsavedWords(fixture)).toEqual([WORDS_TWO + ' Typed after.']);
}));

for (const c of [
  { name: 'a sticky note', file: 'stickies.json', act: (page) => addNote(page, 'Check the harbour.'), list: 'stickies', words: ['Check the harbour.'] },
  { name: 'a footnote sent to Darlings', file: 'darlings.json', act: footnote, list: 'darlings', words: ['Kite words.'] },
  { name: 'a chapter', file: 'chapters/ch-two.html', act: (page) => typeAfter(page, 'Delta line.', ' Typed after.'), chapter: WORDS_TWO + ' Typed after.' },
]) {
  test(`${c.name} refused, then saved as the book is left, is not told as unsaved`, withBook(async ({ fixture, page, bookId }) => {
    await lock(fixture, c.file);
    await listen(page);
    await c.act(page);
    await expect.poll(async () => (await unsaved(fixture)).length, 'the refusal kept its words').toBe(1);
    await page.waitForTimeout(1000); // the chapter a note's flag sits in has its own save
    await unlock(fixture);
    await toShelf(page);
    if (c.list) await expect.poll(() => listOnDisk(fixture, bookId, c.list)).toEqual(c.words);
    else await expect.poll(() => readChapterWords(fixture, bookId, 'ch-two')).toBe(c.chapter);
    await expect.poll(() => unsavedWords(fixture)).toEqual([]);
    expect(await told(page, NOT_SAVED)).toBe(0);
  }));
}

// Rule: once the writer has left the book, Unsaved holds only words that no file of
// the book has, and never a file with no words in it.

for (const c of [
  {
    name: 'words refused, then typed back out', file: 'chapters/ch-two.html',
    act: (page) => typeAfter(page, 'Delta line.', ' Oops'),
    then: async (page) => { for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace'); },
    order: IDS, one: 'Alpha line. Bravo line.',
  },
  {
    name: 'a split refused, then undone', file: 'chapters/', act: split,
    then: (page) => page.keyboard.press('ControlOrMeta+z'),
    order: IDS, one: 'Alpha line. *** Bravo line.',
  },
  {
    name: 'a merge undone and refused, then redone', file: 'chapters/ch-two.html', before: join,
    act: (page) => page.evaluate(() => { structuralUndo(); }),
    then: (page) => page.evaluate(() => structuralRedo()),
    order: ['ch-one', 'ch-three'], one: MERGED,
  },
  {
    name: 'a section delete Darlings refused', file: 'darlings.json',
    before: ({ page }) => setChapter(page, 'ch-one', SPLIT_ONE),
    act: (page) => page.evaluate(() => deleteSectionToDarlings('ch-one', 1)),
    then: async () => {}, stillLocked: true,
    order: IDS, one: 'Alpha line. *** Bravo line. *** Golf line.',
  },
]) {
  test(`${c.name}: no copy is left once the book is`, withBook(async ({ fixture, page, bookId }) => {
    await c.before?.(fixture, bookId);
    await flush(page);
    await lock(fixture, c.file);
    await c.act(page);
    await expect.poll(async () => (await unsaved(fixture)).length, 'the refusal kept words').toBeGreaterThan(0);
    await page.waitForTimeout(1000);
    if (!c.stillLocked) await unlock(fixture);
    await c.then(page);
    if (!c.stillLocked) await flush(page);
    await toShelf(page);
    await expect.poll(() => unsavedWords(fixture)).toEqual([]);
    const disk = await onDisk(fixture, bookId);
    expect(disk.order).toEqual(c.order);
    expect(disk.files['ch-one']).toBe(c.one);
  }));
}

test('a chapter with no words in it, refused, makes no file in Unsaved', withBook(async ({ fixture, page }) => {
  await paragraph(page, 'Bravo line.').click();
  await page.keyboard.press('End');
  await lock(fixture, 'chapters/');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
  await expect.poll(() => listedIds(page)).toHaveLength(4);
  await expect.poll(() => refused(fixture), 'the new chapter really was refused').toBeGreaterThan(0);
  await page.waitForTimeout(1000);
  expect(await unsavedWords(fixture)).toEqual([]);
  await listen(page);
  await toShelf(page);
  expect(await unsavedWords(fixture)).toEqual([]);
  expect(await told(page, NOT_SAVED), 'and nothing says it was').toBe(0);
}));

// Rule: a list still waiting for its save when its book is opened again takes in
// what another device put in the file meanwhile, and no later save undoes that.
const STICKY = (id, text) => ({ id: 's-' + id, chapterId: 'ch-one', text, resolved: false });
const DARLING = (id, text) => ({ id: 'd-' + id, chapterId: 'ch-one', chapterLabel: 'One', html: `<p>${text}</p>`, text });
for (const c of [
  { list: 'stickies', entry: STICKY, act: (page) => addNote(page, 'Check the harbour.'), typed: 'Check the harbour.', order: (typed, remote, both) => [both, typed, remote] },
  { list: 'darlings', entry: DARLING, act: footnote, typed: 'Kite words.', order: (typed, remote, both) => [remote, typed, both] },
]) {
  for (const willing of [true, false]) {
    test(`${c.list} refused, then changed by another device, are both there once the book is opened again${willing ? '' : ' with the file still locked'}`, withBook(async ({ fixture, page, bookId }) => {
      const both = c.entry('both', 'On both devices.');
      const gone = c.entry('gone', 'Taken out over there.');
      await page.evaluate(async ({ id, list, entries }) => {
        await neo.writeJSON(id, list, entries);
        await openBook(id);
      }, { id: bookId, list: c.list, entries: [both, gone] });
      await lock(fixture, c.list + '.json');
      await c.act(page);
      await expect.poll(() => refused(fixture), 'the save really was refused').toBeGreaterThan(0);
      await page.waitForTimeout(1000);
      await toShelf(page);
      // the other device: one entry added, one taken out
      await writeFile(path.join(bookDir(fixture, bookId), c.list + '.json'), JSON.stringify([both, c.entry('remote', 'Over there.')]));
      if (willing) await unlock(fixture);
      await page.evaluate((id) => openBook(id), bookId);
      const all = c.order(c.typed, 'Over there.', 'On both devices.');
      expect(await page.evaluate((list) => (list === 'stickies' ? stickies : darlings).map((e) => e.text), c.list), 'shown').toEqual(all);
      await page.waitForTimeout(500);
      await unlock(fixture);
      await flush(page);
      await expect.poll(() => listOnDisk(fixture, bookId, c.list)).toEqual(all);
      expect(await page.evaluate(() => Object.keys(sidecarPending)), 'nothing left to write').toEqual([]);
    }));
  }
}

// Rule: Darlings is on disk, with every word an undo or a redo sends there and every
// word it takes out, before any chapter is shortened and until each chapter that
// comes back is saved. Then it is exactly the list on the page.

const ZULU = 'Alpha line. Zulu words. Bravo line. Charlie line. Delta line.';
// words typed after a merge, which its undo sends to Darlings
const typedSinceMerge = async (fixture, bookId) => {
  await join(fixture, bookId);
  await typeAfter(fixture.page, 'Alpha line.', ' Zulu words.');
  await flush(fixture.page);
  expect(await readChapterWords(fixture, bookId, 'ch-one')).toBe(ZULU);
};

// an undo Darlings refused: the book as it was, the words in their chapter and in no other file
const stillMerged = async (fixture, bookId) => {
  expect(await listedIds(fixture.page)).toEqual(['ch-one', 'ch-three']);
  expect(await readChapterWords(fixture, bookId, 'ch-one')).toBe(ZULU);
  expect(await darlingsOnDisk(fixture, bookId)).toEqual([]);
  await expect.poll(() => unsavedWords(fixture)).toEqual([]);
};

test('words an undo sends to Darlings are there before the chapter they leave is shortened', withBook(async ({ fixture, page, bookId }) => {
  await typedSinceMerge(fixture, bookId);
  await holdReplies(fixture, 'json:write', true); // carried out, and unanswered
  await page.evaluate(() => { structuralUndo(); });
  await expect.poll(() => held(fixture)).toBe(1);
  await page.waitForTimeout(500);
  expect(await darlingsOnDisk(fixture, bookId)).toEqual([ZULU]);
  expect(await readChapterWords(fixture, bookId, 'ch-one'), 'nothing is shortened yet').toBe(ZULU);
  expect(await listedIds(page), 'nor undone: a refusal would leave the book as it is').toEqual(['ch-one', 'ch-three']);
  await release(fixture);
  await flush(page);
  await expect.poll(() => readChapterWords(fixture, bookId, 'ch-one')).toBe('Alpha line. Bravo line.');
  expect(await darlingsOnDisk(fixture, bookId)).toEqual([ZULU]);
}));

test('words an undo sends to Darlings do not wait for a chapter that is slow to save', withBook(async ({ fixture, page, bookId }) => {
  await typedSinceMerge(fixture, bookId);
  await holdChapter(fixture, 'ch-three');
  // a save of ch-three is owed, or the undo, which leaves it as it was, would not write it
  await page.evaluate(() => { chapterHTML['ch-three'] = '<p>Echo line. Yankee.</p>'; structuralUndo(); });
  await expect.poll(() => held(fixture)).toBe(1);
  await expect.poll(() => readChapterWords(fixture, bookId, 'ch-one')).toBe('Alpha line. Bravo line.');
  expect(await darlingsOnDisk(fixture, bookId)).toEqual([ZULU]);
  await release(fixture);
}));

test('words an undo sends to Darlings and Darlings refuses stay in their chapter: nothing is undone, and no copy is left', withBook(async ({ fixture, page, bookId }) => {
  await typedSinceMerge(fixture, bookId);
  await holdRefusal(fixture);
  await page.evaluate(() => { structuralUndo(); });
  await expect.poll(() => held(fixture)).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  expect(await readChapterWords(fixture, bookId, 'ch-one')).toBe(ZULU);
  await release(fixture);
  await flush(page);
  await stillMerged(fixture, bookId);
  expect(await page.evaluate(() => [darlings.length, Object.keys(sidecarPending)]), 'and nothing waits to be written').toEqual([0, []]);
}));

// The list may have waited for its save already: those words need their copy in Unsaved still
test('words Darlings refused before an undo it refuses too keep their one copy, until they are saved', withBook(async ({ fixture, page, bookId }) => {
  await typedSinceMerge(fixture, bookId);
  await lock(fixture, 'darlings.json');
  await footnote(page);
  await expect.poll(() => unsavedWords(fixture)).toEqual(['Footnote Kite words.']);
  const before = await refused(fixture);
  await page.evaluate(() => structuralUndo());
  expect(await refused(fixture), 'the undo really was refused').toBeGreaterThan(before);
  expect(await listedIds(page)).toEqual(['ch-one', 'ch-three']);
  await expect.poll(() => unsavedWords(fixture)).toEqual(['Footnote Kite words.']);
  await unlock(fixture);
  await flush(page);
  await expect.poll(() => darlingsOnDisk(fixture, bookId)).toEqual(['Kite words.']);
  await expect.poll(() => unsavedWords(fixture)).toEqual([]);
}));

test("a delete redone has the chapter's words in Darlings while its saves are unanswered", withBook(async ({ fixture, page, bookId }) => {
  await remove(fixture, bookId);
  await page.evaluate(() => structuralUndo());
  await flush(page);
  expect(await darlingsOnDisk(fixture, bookId), 'the undo took them out').toEqual([]);
  await holdReplies(fixture, 'chapter:write', false);
  await page.evaluate(() => { structuralRedo(); });
  await expect.poll(() => darlingsOnDisk(fixture, bookId)).toEqual([WORDS_TWO]);
  await release(fixture);
}));

test('two deletes undone at once: Darlings keeps each chapter until it is saved, then neither', withBook(async ({ fixture, page, bookId }) => {
  await remove(fixture, bookId);
  await page.evaluate(() => deleteChapterToDarlings('ch-three'));
  await flush(page);
  await holdChapter(fixture, 'ch-two');
  await page.evaluate(() => { structuralUndo(); structuralUndo(); });
  await expect.poll(() => held(fixture)).toBe(1);
  await expect.poll(() => readChapterWords(fixture, bookId, 'ch-three')).toBe('Echo line.');
  await page.waitForTimeout(500);
  expect(await darlingsOnDisk(fixture, bookId)).toContain(WORDS_TWO);
  await release(fixture);
  await expect.poll(() => darlingsOnDisk(fixture, bookId)).toEqual([]);
}));

// Rule: what is done while an undo is still saving is a step of its own, in its own book.
test("an action while an undo waits for its chapter, then undone too, puts nothing back in Darlings", withBook(async ({ fixture, page, bookId }) => {
  await remove(fixture, bookId);
  await flush(page);
  await holdChapter(fixture, 'ch-two');
  await page.evaluate(() => { structuralUndo(); });
  await expect.poll(() => held(fixture)).toBe(1);
  expect(await darlingsOnDisk(fixture, bookId), 'baseline: the words are there until the chapter is saved').toEqual([WORDS_TWO]);
  await page.evaluate(() => { snapshotStructure('new chapter'); newChapter(); });
  await release(fixture);
  await flush(page);
  expect(await darlingsOnDisk(fixture, bookId)).toEqual([]);
  expect(await listedIds(page), 'baseline: the new chapter is there to undo').toHaveLength(4);
  expect(await page.evaluate(() => structuralUndo())).toBe(true);
  await flush(page);
  expect(await listedIds(page)).toHaveLength(3);
  expect(await darlingsOnDisk(fixture, bookId)).toEqual([]);
  expect((await onDisk(fixture, bookId)).files['ch-two']).toBe(WORDS_TWO);
}));

test('an undo whose save never answers holds back no undo in the next book', withBook(async ({ fixture, page, bookId }) => {
  const other = await otherBook(page);
  await join(fixture, bookId);
  await flush(page);
  await holdChapter(fixture, 'ch-two');
  await page.evaluate(() => { structuralUndo(); });
  await expect.poll(() => held(fixture)).toBe(1);
  await toShelf(page);
  await page.evaluate((id) => openBook(id), other);
  await page.evaluate(() => { snapshotStructure('reorder'); newChapter(); });
  await expect.poll(() => listedIds(page)).toHaveLength(2);
  await page.evaluate(() => { structuralUndo(); });
  await expect.poll(() => listedIds(page)).toEqual(['ch-other']);
  await release(fixture);
  await expect.poll(() => readChapterWords(fixture, bookId, 'ch-one')).toBe('Alpha line. Bravo line.');
}));

test('a darling whose chapter was merged away belongs to it again once the merge is undone', withBook(async ({ fixture, page, bookId }) => {
  const from = async () => JSON.parse(await readFile(path.join(bookDir(fixture, bookId), 'darlings.json'), 'utf8')).map((d) => d.chapterId);
  await page.evaluate(async () => {
    darlings.push({ id: 'd-old', html: '<p>Old line.</p>', text: 'Old line.', chapterId: 'ch-two' });
    await writeSidecar(book.id, 'darlings', darlings);
  });
  await join(fixture, bookId);
  await flush(page);
  await expect.poll(from).toEqual(['ch-one']);
  await page.evaluate(() => structuralUndo());
  await flush(page);
  await expect.poll(from).toEqual(['ch-two']);
}));

// the notes wait for no chapter, so a book opened again straight after shows them
test('a sticky note an undo brings back is on disk while its saves are unanswered', withBook(async ({ fixture, page, bookId }) => {
  await addNote(page, 'Check the harbour.');
  await expect.poll(() => listOnDisk(fixture, bookId, 'stickies')).toEqual(['Check the harbour.']);
  await page.evaluate(() => document.activeElement.blur());
  await remove(fixture, bookId);
  await flush(page);
  expect(await listOnDisk(fixture, bookId, 'stickies')).toEqual([]);
  await holdReplies(fixture, 'chapter:write', false);
  await page.evaluate(() => { structuralUndo(); });
  await expect.poll(() => listOnDisk(fixture, bookId, 'stickies')).toEqual(['Check the harbour.']);
  await release(fixture);
}));

// Rule: a delete that waits on the disk takes nothing the writer has not seen go. A
// book opened again since is not the one it began in, and words typed in the chapter
// meanwhile are in Darlings before it goes, and come back with it.

const reopen = async (page, bookId) => { await toShelf(page); await page.evaluate((id) => openBook(id), bookId); };

test('a chapter delete waiting while its book is opened again leaves the chapter, and what is typed in it', withBook(async ({ fixture, page, bookId }) => {
  await listen(page);
  await holdReplies(fixture, 'json:write', true);
  await menuDelete(page);
  await expect.poll(() => held(fixture)).toBe(1);
  await reopen(page, bookId);
  await typeAfter(page, 'Delta line.', ' Zulu words.');
  await flush(page);
  await release(fixture);
  expect(await finished(page)).toBe('done');
  await flush(page);
  const disk = await onDisk(fixture, bookId);
  expect(disk.order).toEqual(IDS);
  expect(disk.files['ch-two']).toBe(WORDS_TWO + ' Zulu words.');
  expect(await toldRemoved(page)).toBe(0);
}));

test('an action begun while its book is loading again stops once it has', withBook(async ({ page, bookId }) => {
  expect(await page.evaluate(async (id) => {
    const loading = openBook(id);
    const overtaken = undoWatch();
    const before = overtaken();
    await loading;
    return [before, overtaken(), undoWatch()()];
  }, bookId)).toEqual([false, true, false]);
}));

for (const c of [
  { name: 'its words go to Darlings', hold: 'json:write' },
  { name: 'its notes page is read', hold: 'aux:read', before: notes, noted: true },
]) {
  test(`words typed in a chapter while ${c.name} are in Darlings once it is deleted, and back in it once that is undone`, withBook(async ({ fixture, page, bookId }) => {
    await c.before?.(page, bookId);
    await holdReplies(fixture, c.hold, true);
    await menuDelete(page);
    await expect.poll(() => held(fixture)).toBe(1);
    await typeAfter(page, 'Delta line.', ' Zulu words.');
    await flush(page);
    await release(fixture);
    expect(await finished(page)).toBe('done');
    await flush(page);
    expect(await listedIds(page)).toEqual(['ch-one', 'ch-three']);
    expect(await readChapterWords(fixture, bookId, 'ch-two')).toBe('NO FILE');
    const sent = [WORDS_TWO + ' Zulu words.', ...(c.noted ? ['Note line.'] : [])];
    expect((await darlingsOnDisk(fixture, bookId)).sort(), 'one entry for the chapter, its newest words').toEqual(sent.sort());
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => listedIds(page)).toEqual(IDS);
    await flush(page);
    await expect.poll(() => readChapterWords(fixture, bookId, 'ch-two')).toBe(WORDS_TWO + ' Zulu words.');
    // (a notes page that went after the typing counts as added since, and stays)
    await expect.poll(() => darlingsOnDisk(fixture, bookId)).toEqual(c.noted ? ['Note line.'] : []);
  }));
}

test('words typed in a chapter after another action, while its delete waits, come back with that action undone', withBook(async ({ fixture, page, bookId }) => {
  await holdReplies(fixture, 'json:write', true);
  await menuDelete(page);
  await expect.poll(() => held(fixture)).toBe(1);
  await page.evaluate(() => newChapter());
  await typeAfter(page, 'Delta line.', ' Zulu words.');
  await release(fixture);
  expect(await finished(page)).toBe('done');
  await flush(page);
  await page.evaluate(() => document.activeElement.blur());
  await page.evaluate(() => structuralUndo());
  await flush(page);
  expect((await onDisk(fixture, bookId)).files['ch-two']).toBe(WORDS_TWO + ' Zulu words.');
}));

// Rule: a section or a scene waiting on Darlings leaves the page as it then stands: only
// if it is there with exactly the words that were sent, and with no other word lost.
const cardDelete = {
  section: (page) => page.evaluate(() => {
    window.__delete = deleteSectionToDarlings('ch-one', 1).then(() => 'done', (err) => String(err));
  }),
  scene: (page) => page.evaluate(() => {
    const cell = selectableCells().filter((x) => x.dataset.kind === 'scene')[1];
    switchTab('manuscript');
    window.__delete = deleteSceneToDarlings(cell).then(() => 'done', (err) => String(err));
  }),
};
const redraw = (page) => page.evaluate(() => renderChapters());
for (const c of [
  { name: 'the page is drawn again and words are typed above it', redraw: true, type: 'above', gone: true },
  { name: 'words are typed above it', type: 'above', gone: true },
  { name: 'the page is drawn again and words are typed in it', redraw: true, type: 'in' },
  { name: 'words are typed in it', type: 'in' },
  { name: 'another one is put above it', redraw: true, above: true, gone: true },
]) {
  for (const kind of ['section', 'scene']) {
    test(`a ${kind} delete waits while ${c.name}`, withBook(async ({ fixture, page, bookId }) => {
      const of = kind === 'section'
        ? { id: bookId, ch: 'ch-one', html: SPLIT_ONE, above: 'Alpha line.', in: 'Bravo line.', words: ['Alpha line.', '*** Bravo line.', ' *** Golf line.'], extra: '<p>New one.</p><p class="scene-break">***</p>' }
        : { ch: 'ch-script', above: 'Juliet line.', in: 'Kilo line.', words: ['INT. ROOM - DAY Juliet line.', 'EXT. YARD - DAY Kilo line.', ''], extra: '<p class="sp-heading">INT. HALL - DAY</p><p>New one.</p>' };
      if (kind === 'section') await setChapter(page, of.ch, of.html);
      else { of.id = await toScript(page); await showCards(page); }
      await listen(page);
      await holdReplies(fixture, 'json:write', true);
      await cardDelete[kind](page);
      await expect.poll(() => held(fixture), 'the delete waits').toBe(1);
      if (c.above) await page.evaluate(({ ch, extra }) => { chapterHTML[ch] = extra + chapterHTML[ch]; }, of);
      if (c.redraw) await redraw(page);
      if (c.type) await typeAfter(page, of[c.type], ' Zulu words.');
      await release(fixture);
      expect(await finished(page)).toBe('done');
      await page.waitForTimeout(300);
      await flush(page);
      const typed = (at) => (c.type === at ? ' Zulu words.' : '');
      const [above, it, below] = of.words;
      const left = (c.above ? words(of.extra) + ' ' : '') + above + typed('above') + (c.gone ? '' : ' ' + it + typed('in')) + below;
      expect(await readChapterWords(fixture, of.id, of.ch)).toBe(left);
      expect(words(await page.locator(`.chapter[data-id="${of.ch}"] .chapter-body`).innerHTML()), 'and the page').toBe(left);
      expect(await darlingsOnDisk(fixture, of.id)).toEqual([it.replace('*** ', '')]);
      expect(await toldRemoved(page)).toBe(c.gone ? 1 : 0);
      // and no undo of it loses a word, whatever was typed before the lines went
      await page.evaluate(() => structuralUndo());
      await flush(page);
      const everywhere = [await readChapterWords(fixture, of.id, of.ch), ...(await darlingsOnDisk(fixture, of.id))].join(' ');
      for (const line of [of.above, of.in, ...(c.type ? ['Zulu words.'] : [])]) expect(everywhere).toContain(line);
    }));
  }
}

// Rule: a restore shows the book it lists at once, so while its saves are slow or refused
// nothing can be typed into a chapter that is on no list. It is told once it is saved.
for (const c of [
  { name: 'the whole book', chId: null, order: IDS },
  { name: 'one chapter', chId: 'ch-one', order: [...IDS, 'ch-added'] },
]) {
  for (const trouble of ['slow', 'refused']) {
    test(`a restore of ${c.name} is on the page at once with its first save ${trouble}`, withBook(async ({ fixture, page, bookId }) => {
      await addedSinceSnapshot(page);
      await setChapter(page, 'ch-one', '<p>Alpha line.</p><p>Changed line.</p>');
      if (trouble === 'slow') await holdReplies(fixture, 'chapter:write', false);
      else await lock(fixture, 'chapters/ch-one.html');
      await page.evaluate((chId) => { window.__restore = restoreSnapshot(chId).then(() => 'done', (err) => String(err)); }, c.chId);
      if (trouble === 'slow') await expect.poll(() => held(fixture)).toBeGreaterThan(0);
      else await expect.poll(() => refused(fixture)).toBeGreaterThan(0);
      await page.waitForTimeout(300);
      expect(await page.evaluate(() => [currentTab, $('#snap-view').hidden])).toEqual(['manuscript', true]);
      expect(await listedIds(page)).toEqual(c.order);
      expect(await pageIds(page)).toEqual(c.order);
      expect(await toldRestored(page), 'not told before it is saved').toBe(0);
      await typeAfter(page, 'Bravo line.', ' Zulu words.');
      if (trouble === 'slow') await release(fixture);
      else await unlock(fixture);
      expect(await restored(page)).toMatch(trouble === 'slow' ? /^done$/ : /EPERM/);
      expect(await toldRestored(page)).toBe(trouble === 'slow' ? 1 : 0);
      await flush(page);
      const disk = await onDisk(fixture, bookId);
      expect(disk.order).toEqual(c.order);
      expect(disk.files['ch-one']).toBe('Alpha line. Bravo line. Zulu words.');
    }));
  }
}

// Rule: a book opened again while this window is still saving its chapters shows what is
// being saved, not the files from before. A save that never answers holds it 3 s at most.
const shown = (page) => page.evaluate(() => (book ? book.chapterOrder.map((c) => [c, chapterHTML[c]]) : null))
  .then((all) => all && Object.fromEntries(all.map(([id, html]) => [id, words(html)])));

test('a book opened again before an undo has saved its chapters shows the undone text', withBook(async ({ fixture, page, bookId }) => {
  await typedSinceMerge(fixture, bookId);
  await holdReplies(fixture, 'chapter:write', false);
  await page.evaluate(() => { structuralUndo(); });
  await expect.poll(() => held(fixture)).toBeGreaterThan(0);
  await toShelf(page);
  await page.evaluate((id) => { window.__open = openBook(id); }, bookId);
  await page.waitForTimeout(1000);
  expect(await shown(page), 'it waits for them').toBe(null);
  await release(fixture);
  await page.evaluate(() => window.__open);
  const undone = { 'ch-one': 'Alpha line. Bravo line.', 'ch-two': WORDS_TWO, 'ch-three': 'Echo line.' };
  expect(await shown(page)).toEqual(undone);
  await flush(page);
  expect((await onDisk(fixture, bookId)).files).toEqual(undone);
}));

test('a book opens though a chapter save of it never answers, and another book without waiting', withBook(async ({ fixture, page, bookId }) => {
  const other = await otherBook(page);
  await holdReplies(fixture, 'chapter:write', false);
  await typeAfter(page, 'Delta line.', ' Zulu words.');
  await toShelf(page);
  const took = (id) => page.evaluate(async (id) => { const t0 = performance.now(); await openBook(id); return performance.now() - t0; }, id);
  expect(await took(other)).toBeLessThan(1500);
  await toShelf(page);
  const ms = await took(bookId);
  expect(ms).toBeGreaterThan(2500);
  expect(ms).toBeLessThan(4500);
  expect((await shown(page))['ch-two']).toBe(WORDS_TWO + ' Zulu words.');
  await release(fixture);
}));

// Rule: words written in a footnote after an action are somewhere once the action is
// undone. The chapter's text alone doesn't show them: a note is on its number.
const noteDarlings = async (fixture, bookId) =>
  JSON.parse(await readFile(path.join(bookDir(fixture, bookId), 'darlings.json'), 'utf8')).map((d) => words(d.html));
const openNote = async (page) => {
  await page.evaluate(() => openFootnote(document.querySelector('.chapter-body .fn')));
  await page.keyboard.press('End');
};
for (const c of [
  // (the chapter as it stood goes there too, as it does for words typed in it)
  { name: 'added to a footnote', typed: ' and yankee', kept: ['Zulu note and yankee', 'Alpha line. \u200b Bravo line. Charlie line. Delta line.'] },
  { name: 'left alone in a footnote', typed: '', kept: [] },
]) {
  test(`words ${c.name} between a merge and its undo: Darlings gets what no chapter has`, withBook(async ({ fixture, page, bookId }) => {
    await paragraph(page, 'Alpha line.').click();
    await page.keyboard.press('End');
    await page.evaluate(() => insertFootnote());
    await page.keyboard.type('Zulu note');
    await page.keyboard.press('Enter');
    await flush(page);
    await merge(page);
    // an action takes edits for its own in the moment it runs; the writer's come after
    await page.waitForFunction(() => undoStack.at(-1).armed);
    await openNote(page);
    await page.keyboard.type(c.typed);
    await page.keyboard.press('Enter');
    const note = () => page.evaluate(() => document.querySelector('.chapter-body .fn').dataset.note);
    expect(await note(), 'baseline: the note as written').toBe('Zulu note' + c.typed);
    await page.keyboard.press('Control+z');
    await expect.poll(() => listedIds(page), 'the merge is undone').toEqual(IDS);
    expect(await note(), 'the note as it was before the merge').toBe('Zulu note');
    await page.keyboard.type('Xray ');
    await flush(page);
    expect((await noteDarlings(fixture, bookId)).sort()).toEqual(c.kept.sort());
  }));
}

test('words added to a sticky note between a merge and its undo stay in the note', withBook(async ({ fixture, page, bookId }) => {
  await page.evaluate(async () => {
    stickies.push({ id: 's-one', chapterId: 'ch-one', text: 'Check the harbour.', resolved: false });
    chapterHTML['ch-one'] = chapterHTML['ch-one'].replace('Bravo', '<span class="ph" data-sid="s-one">Bravo</span>');
    await writeSidecar(book.id, 'stickies', stickies);
    renderChapters();
    renderStickies();
  });
  await merge(page);
  // an action takes edits for its own in the moment it runs; the writer's come after
  await page.waitForFunction(() => undoStack.at(-1).armed);
  await page.evaluate(() => switchTab('manuscript'));
  await page.evaluate(() => {
    const ta = document.querySelector('#stickies textarea, .sticky textarea');
    ta.value += ' At dawn.';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const note = () => page.evaluate(() => stickies.map((s) => s.text));
  expect(await note(), 'baseline: the note as written').toEqual(['Check the harbour. At dawn.']);
  await page.evaluate(() => structuralUndo());
  expect(await listedIds(page), 'the merge is undone').toEqual(IDS);
  await flush(page);
  await expect.poll(async () => JSON.parse(await readFile(path.join(bookDir(fixture, bookId), 'stickies.json'), 'utf8')).map((s) => s.text))
    .toEqual(['Check the harbour. At dawn.']);
}));

// Rule: a sticky note that went with its chapter comes back with it, in the words it had as
// it went, whatever was written while the delete waited. One the writer resolved stays gone.
for (const c of [
  { name: 'words are added to the note', act: (page) => moreNote(page, ' At dawn.'), kept: ['Check the harbour. At dawn.'] },
  { name: 'words are typed in another chapter', act: (page) => typeAfter(page, 'Alpha line.', ' Zulu words.'), kept: ['Check the harbour.'] },
  { name: 'nothing is written', act: stay, kept: ['Check the harbour.'] },
  {
    name: 'words are typed and the note is resolved', kept: [],
    act: async (page) => { await typeAfter(page, 'Alpha line.', ' Zulu words.'); await page.locator('.sticky .s-done').click(); },
  },
]) {
  test(`a chapter delete waits while ${c.name}, then is undone: its sticky note`, withBook(async ({ fixture, page, bookId }) => {
    await addNote(page, 'Check the harbour.');
    await expect.poll(() => listOnDisk(fixture, bookId, 'stickies')).toEqual(['Check the harbour.']);
    await holdReplies(fixture, 'json:write', true);
    await menuDelete(page);
    await expect.poll(() => held(fixture), 'the delete waits').toBe(1);
    await page.waitForFunction(() => undoStack.at(-1).armed); // from here on, writing is the writer's
    await c.act(page);
    await release(fixture);
    expect(await finished(page)).toBe('done');
    expect(await listedIds(page)).toEqual(['ch-one', 'ch-three']);
    expect(await page.evaluate(() => stickies.length), 'it went with its chapter').toBe(0);
    await page.evaluate(() => structuralUndo());
    expect(await listedIds(page)).toEqual(IDS);
    await flush(page);
    expect(await page.evaluate(() => stickies.map((s) => s.text))).toEqual(c.kept);
    await expect.poll(() => listOnDisk(fixture, bookId, 'stickies')).toEqual(c.kept);
  }));
}

// Rule: a save the book was opened again without waiting for tells the page on show nothing:
// its words are on disk and the page's are typed over the text from before them, so the next
// save finds two texts and keeps both. The late saves of one chapter are one another's own.

// in the main process: the next write of this chapter (after `skip` others) waits for release()
// before it is carried out
const holdWrite = (fixture, chId, skip = 0) => fixture.app.evaluate(({ ipcMain }, { chId, skip }) => {
  const original = ipcMain._invokeHandlers.get('chapter:write');
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  globalThis.__release = release;
  globalThis.__held = 0;
  ipcMain.removeHandler('chapter:write');
  ipcMain.handle('chapter:write', async (...args) => {
    if (args[2] === chId && --skip < 0 && !globalThis.__held++) await gate;
    return original(...args);
  });
}, { chId, skip });

for (const c of [
  { name: 'typed in before it lands, and saved after', saveFirst: false },
  { name: 'typed in, its own save queued before it lands', saveFirst: true },
]) {
  test(`a chapter save later than its book's next opening, the page ${c.name}: both texts are kept`, withBook(async ({ fixture, page, bookId }) => {
    await holdWrite(fixture, 'ch-one');
    await typeAfter(page, 'Alpha line.', ' Zulu words.');
    await reopen(page, bookId);
    expect((await shown(page))['ch-one'], 'opened without waiting for it').toBe('Alpha line. Bravo line.');
    await typeAfter(page, 'Bravo line.', ' Yankee.');
    if (c.saveFirst) await flushNow(page);
    await release(fixture);
    if (!c.saveFirst) await expect.poll(() => page.evaluate(() => Object.keys(chapterChain).length), 'it landed').toBe(0);
    await flush(page);
    const disk = await onDisk(fixture, bookId);
    expect(disk.order).toHaveLength(4);
    expect(disk.files['ch-one']).toBe('Alpha line. Bravo line. Yankee.');
    expect(disk.files[disk.order[1]]).toBe('Alpha line. Zulu words. Bravo line.');
    expect(await listedIds(page), 'the page lists both').toEqual(disk.order);
  }));
}

test("two chapter saves later than the book's next opening: the newest is on disk, and neither is taken for another device's", withBook(async ({ fixture, page, bookId }) => {
  await holdWrite(fixture, 'ch-one');
  await typeAfter(page, 'Alpha line.', ' Zulu words.');
  await flushNow(page);
  for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
  await reopen(page, bookId);
  await release(fixture);
  await flush(page);
  const disk = await onDisk(fixture, bookId);
  expect(disk.order).toEqual(IDS);
  expect(disk.files['ch-one']).toBe('Alpha line. Zulu Bravo line.');
  // and a look at the disk brings it to the page
  await page.evaluate(() => refreshFromDisk());
  expect((await shown(page))['ch-one']).toBe('Alpha line. Zulu Bravo line.');
}));

// Rule: a passage put back from Darlings leaves Darlings only while the restore stands: one
// undone, or whose book is left, while a save of it is unanswered takes nothing more out.
const toDarlings = async (fixture, bookId, spotGone) => {
  const { page } = fixture;
  await paragraph(page, 'Bravo line.').click({ clickCount: 3 });
  await page.evaluate(() => moveSelectionToDarlings('Bravo line.', 'Bravo line.'));
  // with its spot gone, it goes to the end of its chapter
  if (spotGone) await page.evaluate(() => { darlings[0].anchorPrefix = darlings[0].anchorSuffix = 'No such words.'; });
  await expect.poll(() => readChapterWords(fixture, bookId, 'ch-one')).toBe('Alpha line.');
};
const beginDarlingRestore = (page) => page.evaluate(() => {
  window.__restore = restoreDarling(darlings[0].id).then(() => 'done', (err) => String(err));
});
for (const spot of ['its spot', 'the end of its chapter']) {
  const back = spot === 'its spot' ? 'Alpha line.Bravo line.' : 'Alpha line. Bravo line.';
  for (const hold of ['chapter:write', 'json:write']) {
    for (const c of [
      { name: 'undone', act: (page) => page.evaluate(() => { structuralUndo(); }), one: 'Alpha line.', darlings: ['Bravo line.'], told: 0 },
      // (left once the chapter is saved, it is in both)
      { name: 'left for the shelf', act: toShelf, one: back, darlings: hold === 'chapter:write' ? ['Bravo line.'] : [], told: 0 },
      { name: 'left alone', act: stay, one: back, darlings: [], told: 1 },
    ]) {
      test(`a darling restored to ${spot}, ${c.name} while ${hold} is unanswered`, withBook(async ({ fixture, page, bookId }) => {
        await toDarlings(fixture, bookId, spot !== 'its spot');
        await listen(page);
        await holdReplies(fixture, hold, true);
        await beginDarlingRestore(page);
        await expect.poll(() => held(fixture), 'the restore waits').toBe(1);
        await c.act(page);
        await release(fixture);
        expect(await restored(page)).toBe('done');
        await page.waitForTimeout(500); // the undo's own saves
        if (c.act !== toShelf) await flush(page);
        expect(await readChapterWords(fixture, bookId, 'ch-one')).toBe(c.one);
        expect(await darlingsOnDisk(fixture, bookId)).toEqual(c.darlings);
        expect(await page.evaluate(() => window.__told.filter((m) => /restored/.test(m)).length)).toBe(c.told);
      }));
    }
  }
}

test('a darling restored while the writer types in another chapter is back in Darlings once that is undone', withBook(async ({ fixture, page, bookId }) => {
  await toDarlings(fixture, bookId);
  await holdReplies(fixture, 'chapter:write', true);
  await beginDarlingRestore(page);
  await expect.poll(() => held(fixture), 'the restore waits').toBe(1);
  await page.waitForFunction(() => undoStack.at(-1).armed);
  await typeAfter(page, 'Echo line.', ' Zulu words.');
  expect(await page.evaluate(() => !!undoStack.at(-1).after), 'the typing sealed the undo').toBe(true);
  await release(fixture);
  expect(await restored(page)).toBe('done');
  expect(await darlingsOnDisk(fixture, bookId), 'the restore went through').toEqual([]);
  await page.evaluate(() => structuralUndo());
  await flush(page);
  expect(await readChapterWords(fixture, bookId, 'ch-one')).toBe('Alpha line.');
  expect(await darlingsOnDisk(fixture, bookId)).toEqual(['Bravo line.']);
  expect(await readChapterWords(fixture, bookId, 'ch-three')).toBe('Echo line. Zulu words.');
}));

// Rule: however many actions are undone after a restore, a passage is in the book or in
// Darlings, never in both.
for (const c of [
  {
    name: 'a passage cut',
    cut: (page) => page.evaluate(() => moveSelectionToDarlings('Bravo line.', 'Bravo line.')),
    whole: ['Alpha line. Bravo line.', 'Charlie line. Delta line.'], gone: ['Alpha line.', 'Charlie line. Delta line.'], passage: 'Bravo line.',
  },
  {
    name: 'a chapter deleted',
    cut: (page) => page.evaluate(() => deleteChapterToDarlings('ch-two')),
    whole: ['Alpha line. Bravo line.', 'Charlie line. Delta line.'], gone: ['Alpha line. Bravo line.', 'NO FILE'], passage: 'Charlie line. Delta line.',
  },
]) {
  test(`${c.name} to Darlings, restored, then undone twice is in the book alone`, withBook(async ({ fixture, page, bookId }) => {
    const chapters = async () => [await readChapterWords(fixture, bookId, 'ch-one'), await readChapterWords(fixture, bookId, 'ch-two')];
    await paragraph(page, 'Bravo line.').click({ clickCount: 3 });
    await c.cut(page);
    await flush(page);
    expect(await chapters()).toEqual(c.gone);
    expect(await darlingsOnDisk(fixture, bookId)).toEqual([c.passage]);
    await beginDarlingRestore(page);
    expect(await restored(page)).toBe('done');
    expect(await darlingsOnDisk(fixture, bookId)).toEqual([]);
    await page.evaluate(() => structuralUndo());
    await flush(page);
    expect(await chapters()).toEqual(c.gone);
    expect(await darlingsOnDisk(fixture, bookId), 'the restore undone').toEqual([c.passage]);
    await page.evaluate(() => structuralUndo());
    await flush(page);
    expect(await chapters()).toEqual(c.whole);
    expect(await darlingsOnDisk(fixture, bookId), 'the cut undone').toEqual([]);
  }));
}

for (const typing of [false, true]) {
  test(`an action begun while a darling's restore waits is undone without the passage going to Darlings${typing ? ', words typed after it' : ''}`, withBook(async ({ fixture, page, bookId }) => {
    await toDarlings(fixture, bookId);
    await holdReplies(fixture, 'chapter:write', true);
    await beginDarlingRestore(page);
    await expect.poll(() => held(fixture), 'the restore waits').toBe(1);
    await page.evaluate(() => { snapshotStructure('chapter title'); book.chapterTitles = { ...book.chapterTitles, 'ch-three': 'Three' }; });
    await page.waitForFunction(() => undoStack.at(-1).armed);
    if (typing) await typeAfter(page, 'Echo line.', ' Zulu words.');
    await release(fixture);
    expect(await restored(page)).toBe('done');
    expect(await darlingsOnDisk(fixture, bookId)).toEqual([]);
    await page.evaluate(() => structuralUndo());
    await flush(page);
    expect(await readChapterWords(fixture, bookId, 'ch-one')).toContain('Bravo line.');
    expect(await darlingsOnDisk(fixture, bookId), 'the later action undone').toEqual([]);
    await page.evaluate(() => structuralUndo());
    await flush(page);
    expect(await readChapterWords(fixture, bookId, 'ch-one')).toBe('Alpha line.');
    expect(await darlingsOnDisk(fixture, bookId), 'the restore undone').toEqual(['Bravo line.']);
  }));
}

// Rule: words a redo takes out of Darlings are in a file until their chapter is saved, also
// when it is asked for before the undo's own write of Darlings, which put them there, has landed.
// An undo whose write of Darlings is refused is none: the book stays, and there is nothing to redo.
const zuluKept = async (fixture, bookId) =>
  [...await darlingsOnDisk(fixture, bookId), ...await unsavedWords(fixture)].some((w) => w.includes(ZULU));
const undoRefused = async (fixture, bookId) => {
  await lock(fixture, 'darlings.json');
  await fixture.page.evaluate(() => { structuralUndo(); });
  await expect.poll(() => refused(fixture), 'the save really was refused').toBeGreaterThan(0);
  await fixture.page.evaluate(() => structuralRedo());
  await stillMerged(fixture, bookId);
  await unlock(fixture);
};
for (const c of [
  { name: 'is still unanswered' },
  { name: 'is unanswered, one refused before it', refusals: 1 },
  { name: 'is unanswered, two refused before it', refusals: 2 },
]) {
  test(`an undo redone while its write of Darlings ${c.name} keeps the words in a file until their chapter has them`, withBook(async ({ fixture, page, bookId }) => {
    await typedSinceMerge(fixture, bookId);
    for (let i = 0; i < (c.refusals || 0); i++) await undoRefused(fixture, bookId);
    await holdWrite(fixture, 'ch-one', 1); // skipped: the undo's own write of it
    await page.evaluate(() => { structuralUndo(); structuralRedo(); });
    await expect.poll(() => held(fixture), 'the chapter is not saved yet').toBe(1);
    await page.waitForTimeout(500);
    expect(await readChapterWords(fixture, bookId, 'ch-one')).toBe('Alpha line. Bravo line.');
    expect(await zuluKept(fixture, bookId)).toBe(true);
    await release(fixture);
    await flush(page);
    await expect.poll(() => readChapterWords(fixture, bookId, 'ch-one')).toBe(ZULU);
    await expect.poll(() => zuluKept(fixture, bookId), 'and once it is, in no other').toBe(false);
  }));
}

// Rule: Darlings holds the words an undo takes out of it until their chapter is saved, whatever
// else the writer changes there. Saved only after the book was left, the list ends as the writer
// left it; once the book was opened again the undo writes nothing: another page has the list, and
// showed those words in it.
for (const c of [
  { name: 'left', go: async () => {}, darlings: ['Kite words.'] },
  { name: 'left for another', go: async (page, id, other) => page.evaluate((id) => openBook(id), other), darlings: ['Kite words.'] },
  { name: 'left and opened again', go: (page, id) => page.evaluate((id) => openBook(id), id), darlings: ['Kite words.', WORDS_TWO] },
  {
    name: 'left, opened again and left again', untouched: true, darlings: ['Old line.', WORDS_TWO],
    go: async (page, id) => { await page.evaluate((id) => openBook(id), id); await toShelf(page); },
  },
  {
    name: 'left, opened again, written in and left again', darlings: ['Lima words.', 'Kite words.', WORDS_TWO],
    go: async (page, id) => {
      await page.evaluate((id) => openBook(id), id);
      await page.evaluate(() => footnoteToDarlings({ dataset: { note: 'Lima words.' } }, 'ch-one'));
      await toShelf(page);
    },
  },
]) {
  test(`an undo waits for a chapter while Darlings ${c.untouched ? 'is left alone' : 'changes'} and the book is ${c.name}`, withBook(async ({ fixture, page, bookId }) => {
    const other = await otherBook(page);
    await withOldDarling(page);
    await remove(fixture, bookId);
    await flush(page);
    await holdWrite(fixture, 'ch-two');
    await page.evaluate(() => { structuralUndo(); });
    await expect.poll(() => held(fixture)).toBe(1);
    if (!c.untouched) {
      await footnote(page);
      await page.evaluate(() => switchTab('darlings'));
      await page.locator('.darling', { hasText: 'Old line.' }).locator('.d-del').click();
      await expect.poll(() => darlingsOnDisk(fixture, bookId), 'the list as the writer has it, and the words no chapter file has yet').toEqual(['Kite words.', WORDS_TWO]);
    }
    await toShelf(page);
    await c.go(page, bookId, other);
    await release(fixture);
    await expect.poll(() => page.evaluate(() => Object.keys(chapterChain).length)).toBe(0);
    await page.waitForTimeout(500);
    expect(await darlingsOnDisk(fixture, bookId)).toEqual(c.darlings);
    expect((await onDisk(fixture, bookId)).order).toEqual(IDS);
  }));
}

// Rule: the sticky notes on disk are the ones on the page, also when an undo changed the
// list in the moment between a word typed in a note and that note's save.
for (const c of [
  { name: 'undone', act: (page) => page.evaluate(() => structuralUndo()), kept: ['Check the bridge. At dawn.', 'Check the harbour.'] },
  { name: 'left alone', act: stay, kept: ['Check the bridge. At dawn.'] },
]) {
  test(`a sticky note typed in after a chapter delete, the delete ${c.name} before the note is saved`, withBook(async ({ fixture, page, bookId }) => {
    const notesOnDisk = async () => (await listOnDisk(fixture, bookId, 'stickies')).sort();
    await addNote(page, 'Check the harbour.');
    await paragraph(page, 'Echo line.').click();
    await page.keyboard.press('End');
    await page.keyboard.press('ControlOrMeta+Shift+X');
    await page.keyboard.type('Check the bridge.');
    await expect.poll(notesOnDisk).toEqual(['Check the bridge.', 'Check the harbour.']);
    await remove(fixture, bookId);
    await expect.poll(notesOnDisk).toEqual(['Check the bridge.']);
    await page.waitForFunction(() => undoStack.at(-1).armed); // from here on, writing is the writer's
    await moreNote(page, ' At dawn.');
    expect(await page.evaluate(() => !!saveTimers.stickies), 'its save is still to come').toBe(true);
    await c.act(page);
    await page.waitForFunction(() => !saveTimers.stickies);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => stickies.map((s) => s.text).sort())).toEqual(c.kept);
    expect(await notesOnDisk()).toEqual(c.kept);
  }));
}
