import { test, expect } from '@playwright/test';
import { launchProfile } from '../support/electron-profile.mjs';
import { placeButton } from '../support/notes-vault.mjs';
import { CHOSEN, FIELD, openPalette } from '../support/palette.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openTree } from '../../server/tree.ts';
import { createServer } from '../../server/http.ts';

// Two real windows, each on its own copy of the library, with a real server between them. The
// unit tests of the sync write files; only a window writes its own idea of the book, which can be
// older than the file, and leaves the files its undo does not need.
//
// Rule: what the writer last did to the book's chapters is what both windows and the server have,
// however long ago the other window looked and however late the clock says it is, and every word is
// in the book once.

const CHAPTERS = { 'ch-one': '<p>Alpha line.</p><p>Bravo line.</p>', 'ch-two': '<p>Charlie line.</p>', 'ch-three': '<p>Delta line.</p>' };
const MAIN = 'tests/support/electron-sync-main.cjs';
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

async function startServer(dir) {
  const repo = path.join(dir, 'hoard');
  execFileSync('git', ['init', '-q', repo]);
  const log = () => {};
  const tree = await openTree({ repo, library: 'library', state: path.join(dir, 'state'), log });
  const server = createServer(tree, { log, signIn: 'open-for-tests' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, library: path.join(repo, 'library'), async close() { server.closeAllConnections(); server.close(); await tree.close(); } };
}

/** A book's chapters as a library folder has them: each listed chapter's text, in order. */
async function onDisk(library, bookId) {
  const meta = JSON.parse(await readFile(path.join(library, bookId, 'book.json'), 'utf8'));
  return Promise.all(meta.chapterOrder.map(async (c) => text(await readFile(path.join(library, bookId, 'chapters', `${c}.html`), 'utf8').catch(() => `${c}: NO FILE`))));
}
const onPage = (d) => d.page.evaluate(() => book.chapterOrder.map((c) => chapterHTML[c] ?? '')).then((all) => all.map(text));
const look = (d) => d.page.evaluate(() => refreshFromDisk());
const clock = (d, change) => d.app.evaluate((_electron, c) => { if (c.by) globalThis.__clock.by += c.by; if (c.online !== undefined) globalThis.__clock.online = c.online; if (c.lose !== undefined) globalThis.__clock.lose = c.lose; if (c.cut !== undefined) globalThis.__clock.cut = c.cut; }, change);

let dir, server, a, b;
test.setTimeout(120_000);
test.beforeAll(async () => {
  test.setTimeout(120_000);
  dir = await mkdtemp(path.join(tmpdir(), 'neo-two-windows-'));
  server = await startServer(dir);
  a = await launchProfile(undefined, { server: server.url, main: MAIN });
  await expect.poll(() => a.page.evaluate(async () => (await neo.syncStatus()).lastSync !== null)).toBe(true);
  // b begins with an empty copy, so a's library is the one there is
  const profile = path.join(dir, 'b');
  await mkdir(path.join(profile, 'documents', 'NEO Library'), { recursive: true });
  b = await launchProfile(profile, { server: server.url, main: MAIN });
  for (const d of [a, b]) d.library = path.join(d.profile, 'documents', 'NEO Library');
});
test.afterAll(async () => {
  for (const d of [b, a]) await d?.close().catch((err) => console.warn(err.message));
  await server?.close();
  await rm(dir, { recursive: true, force: true });
});

/** A new book open in both windows. */
async function openInBoth() {
  const id = await a.page.evaluate(async (chapters) => {
    const meta = await neo.createBook({ title: 'Synthetic book', author: 'Test author' });
    for (const [c, html] of Object.entries(chapters)) await neo.writeChapter(meta.id, c, html);
    await neo.writeBookMeta(meta.id, { ...meta, chapterOrder: Object.keys(chapters) });
    await openBook(meta.id);
    return meta.id;
  }, CHAPTERS);
  await expect.poll(() => onDisk(b.library, id).catch(() => null), { timeout: 20_000 }).toEqual(Object.values(CHAPTERS).map(text));
  await b.page.evaluate((bookId) => openBook(bookId), id);
  await settled(id, Object.values(CHAPTERS).map(text));
  return id;
}

/** Both windows, both copies and the server come to `expected`, and nothing waits. */
async function settled(id, expected) {
  await expect.poll(async () => {
    for (const d of [a, b]) await look(d);
    const pending = await Promise.all([a, b].map((d) => d.page.evaluate(async () => (await neo.syncStatus()).pending)));
    return { a: await onPage(a), b: await onPage(b), aDisk: await onDisk(a.library, id), bDisk: await onDisk(b.library, id), server: await onDisk(server.library, id), pending };
  }, { timeout: 20_000, intervals: [300] }).toEqual({ a: expected, b: expected, aDisk: expected, bDisk: expected, server: expected, pending: [0, 0] });
}
/** The same, and still so once every wait in the sync is long over. */
async function stays(id, expected) {
  await settled(id, expected);
  for (let i = 0; i < 2; i += 1) {
    for (const d of [a, b]) await clock(d, { by: 11 * 60_000 });
    await new Promise((resolve) => setTimeout(resolve, 1500)); // two ticks each
    await settled(id, expected);
  }
}

const darlingsOf = (d) => d.page.evaluate(() => darlings.map((x) => x.text));
const paragraph = (d, words) => d.page.locator('.chapter-body p', { hasText: words });
/** Three Enters running begin a new chapter there. */
async function threeEntersAfter(d, words) {
  await paragraph(d, words).click();
  await d.page.keyboard.press('End');
  for (let i = 0; i < 3; i += 1) { await d.page.keyboard.press('Enter'); await d.page.waitForTimeout(80); }
}
const ACTIONS = {
  split: { by: (d) => threeEntersAfter(d, 'Alpha line'), gives: ['Alpha line.', 'Bravo line.', 'Charlie line.', 'Delta line.'], undone: ['Alpha line. *** Bravo line.', 'Charlie line.', 'Delta line.'] }, // the third Enter is undone, the scene break of the second stays
  'new chapter': { by: (d) => threeEntersAfter(d, 'Bravo line'), gives: ['Alpha line. Bravo line.', '', 'Charlie line.', 'Delta line.'], undone: ['Alpha line. Bravo line. ***', 'Charlie line.', 'Delta line.'] },
  merge: { by: async (d) => { await paragraph(d, 'Charlie line').click(); await d.page.keyboard.press('Home'); await d.page.keyboard.press('Backspace'); await d.page.waitForTimeout(80); }, gives: ['Alpha line. Bravo line. Charlie line.', 'Delta line.'] },
  delete: { by: (d) => d.page.evaluate(async () => { snapshotStructure('chapter delete'); await deleteChapterQuiet('ch-two'); }), gives: ['Alpha line. Bravo line.', 'Delta line.'] },
  reorder: { by: (d) => d.page.evaluate(() => moveChapterCard('ch-three', 0)), gives: ['Delta line.', 'Alpha line. Bravo line.', 'Charlie line.'] },
};
const BEFORE = Object.values(CHAPTERS).map(text);

for (const [name, { by, gives, undone = BEFORE }] of Object.entries(ACTIONS)) {
  test(`${name}: both windows follow, and it stays so`, async () => {
    const id = await openInBoth();
    await by(a);
    expect(await onPage(a)).toEqual(gives);
    await stays(id, gives);
  });

  test(`${name} and undo at once: the chapters are back as they were, and stay so`, async () => {
    const id = await openInBoth();
    await by(a);
    expect(await onPage(a)).toEqual(gives);
    await a.page.waitForTimeout(1200); // the window's own saves
    await a.page.evaluate(() => structuralUndo());
    await expect.poll(() => onPage(a)).toEqual(undone);
    await stays(id, undone);
  });

  test(`${name} in one window while the other, back from offline, writes before it looks`, async () => {
    const id = await openInBoth();
    await clock(b, { online: false });
    await by(a);
    await expect.poll(() => onDisk(server.library, id)).toEqual(gives);
    await clock(b, { online: true });
    // b's sync takes the change in while its window, which has not looked, goes on writing and saving
    for (let i = 0; i < 8; i += 1) {
      await paragraph(b, 'Delta line').click(); await b.page.keyboard.press('End'); await b.page.keyboard.insertText(' x');
      await b.page.evaluate(() => { book.lastPosition = { ...book.lastPosition, at: Date.now() }; return saveMeta(); });
      await b.page.waitForTimeout(250);
    }
    await b.page.evaluate(() => flushAllSaves());
    await stays(id, gives.map((c) => (c.includes('Delta') ? `${c}${' x'.repeat(8)}` : c)));
  });
}

// A save is held back while the file lists a chapter this window has never seen: it looks, and
// saves again. What the writer did in between counts as much as what came in.
test('delete in one window just after the other added a chapter: the one goes, the other comes', async () => {
  const id = await openInBoth();
  await b.page.evaluate(() => { refreshing = true; }); // as if a look were under way: b's window takes nothing in
  await a.page.evaluate(() => { const c = createChapterAt(3); chapterHTML[c] = '<p>Echo line.</p>'; return persistChapter(c).then(() => saveMeta()); });
  await expect.poll(() => onDisk(b.library, id)).toEqual([...BEFORE, 'Echo line.']);
  expect(await onPage(b)).toEqual(BEFORE); // b's window has not looked
  await b.page.evaluate(() => { refreshing = false; });
  await ACTIONS.delete.by(b);
  await stays(id, [...ACTIONS.delete.gives, 'Echo line.']);
});

// Rule: a chapter whose file is still on its way is shown as not here yet. Nobody can write in it, throw
// it away or run it into another as if it were blank, so its words are in the book when they come.
const TRIES = {
  'typing in it': async (d, sec) => { await sec.locator('.chapter-body').click({ force: true }); await d.page.keyboard.type('Mango'); },
  'deleting it': (d, sec) => sec.getAttribute('data-id').then((c) => d.page.evaluate((id) => deleteChapterToDarlings(id), c)),
  'running it into the one above': async (d, sec) => { const c = await sec.getAttribute('data-id'); await d.page.evaluate((id) => { const i = book.chapterOrder.indexOf(id); return joinChapter(id, book.chapterOrder[i - 1]); }, c); },
  'running the next one into it': async (d) => { await paragraph(d, 'Charlie line').click(); await d.page.keyboard.press('Home'); await d.page.keyboard.press('Backspace'); },
};
for (const [name, attempt] of Object.entries(TRIES)) {
  test(`${name} while a chapter from the other device has not arrived changes nothing, and its words are in the book when it does`, async () => {
    const id = await openInBoth();
    await clock(b, { lose: '/chapters/ch-m' }); // ids made now begin so, those of the book do not
    await threeEntersAfter(a, 'Bravo line');
    await a.page.keyboard.insertText('Zebra words.');
    await a.page.evaluate(() => flushAllSaves());
    const gives = ['Alpha line. Bravo line.', 'Zebra words.', 'Charlie line.', 'Delta line.'];
    await expect.poll(() => onDisk(server.library, id)).toEqual(gives);
    await expect.poll(async () => { await look(b); return (await onPage(b)).length; }).toBe(4);
    const sec = b.page.locator('.chapter').nth(1);
    await expect(sec.locator('.chapter-body')).toHaveAttribute('data-ph', 'Not here yet');
    await attempt(b, sec);
    await b.page.evaluate(() => flushAllSaves());
    await b.page.waitForTimeout(600);
    expect(await onPage(b)).toEqual(['Alpha line. Bravo line.', '', 'Charlie line.', 'Delta line.']);
    await clock(b, { lose: null });
    await stays(id, gives);
    for (const d of [a, b]) expect(await darlingsOf(d)).toEqual([]);
  });
}

// The words are on this device's disk and its window has not looked yet. The delete stands, but it
// may not take away words nobody here has seen.
for (const name of ['delete', 'merge']) {
  test(`${name} of a chapter the other window has just written in: the words it never saw are kept aside`, async () => {
    const id = await openInBoth();
    await b.page.evaluate(() => { refreshing = true; }); // b's window takes nothing in for now
    await paragraph(a, 'Charlie line').click(); await a.page.keyboard.press('End'); await a.page.keyboard.insertText(' Unseen words.');
    await a.page.evaluate(() => flushAllSaves());
    await expect.poll(() => onDisk(b.library, id)).toContain('Charlie line. Unseen words.');
    await ACTIONS[name].by(b);
    await b.page.evaluate(() => { refreshing = false; });
    await stays(id, ACTIONS[name].gives);
    const clashes = (await readFile(path.join(b.library, '.neo-sync', 'clashes.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    const kept = await Promise.all(clashes.filter((c) => c.path === `${id}/chapters/ch-two.html`).map((c) => readFile(path.join(b.library, ...c.kept.split('/')), 'utf8').then(text)));
    expect(kept).toEqual(['Charlie line. Unseen words.']);
  });
}

const typeAfter = async (d, words, more) => {
  await paragraph(d, words).click(); await d.page.keyboard.press('End'); await d.page.keyboard.insertText(more);
  await d.page.evaluate(() => flushAllSaves());
};
const lookAgain = (d) => d.page.evaluate(() => { refreshing = false; });
const chapterFiles = (library, id) => readdir(path.join(library, id, 'chapters')).then((all) => all.filter((f) => f.endsWith('.html')).length);

// Rule: what the writer put in a footnote is words like any other. A save here never goes over ones
// this window has not shown, whether the save meets them or a look at the disk does.
const notesOn = (d) => d.page.evaluate(() => book.chapterOrder.flatMap((c) => [...String(chapterHTML[c] ?? '').matchAll(/data-note="([^"]*)"/g)].map((m) => m[1].replace('&lt;', '<'))));
const addFootnote = async (d, words, note) => {
  await paragraph(d, words).click(); await d.page.keyboard.press('End');
  await d.page.evaluate(() => insertFootnote());
  await d.page.keyboard.insertText(note); await d.page.keyboard.press('Enter');
  await d.page.evaluate(() => flushAllSaves());
};
for (const [what, write, note] of [
  ['a new footnote', (d) => addFootnote(d, 'Charlie line', 'See the tide tables < 1900, page 4.'), 'See the tide tables < 1900, page 4.'],
  ['more words in a footnote', (d) => d.page.evaluate(() => { const m = document.querySelector('.chapter[data-id="ch-two"] .fn'); m.dataset.note = 'Old note, and more.'; syncChapter(m.closest('.chapter-body'), 'ch-two'); flushAllSaves(); }), 'Old note, and more.'],
]) {
  for (const meets of ['its save', 'a look at the disk']) {
    test(`${what} on one device, the other typing in that chapter before it shows, met by ${meets}: the footnote stays`, async () => {
      const id = await openInBoth();
      if (what !== 'a new footnote') { await addFootnote(a, 'Charlie line', 'Old note'); await expect.poll(async () => { await look(b); return notesOn(b); }).toEqual(['Old note']); }
      await b.page.evaluate(() => { refreshing = true; }); // b's window takes nothing in for now
      await write(a);
      expect(await notesOn(a)).toEqual([note]);
      await expect.poll(() => readFile(path.join(b.library, id, 'chapters', 'ch-two.html'), 'utf8')).toMatch(/tide tables|and more/);
      await paragraph(b, 'Charlie line').click(); await b.page.keyboard.press('Home'); await b.page.keyboard.insertText('Typed there. ');
      await lookAgain(b);
      if (meets === 'its save') await b.page.evaluate(() => flushAllSaves()); else await look(b);
      const both = async (d) => ({ note: (await notesOn(d)).includes(note), typed: (await onPage(d)).filter((c) => c.includes('Typed there.')).length });
      const done = async () => { for (const d of [a, b]) await look(d); return [await both(a), await both(b)]; };
      await expect.poll(done, { timeout: 20_000 }).toEqual(Array(2).fill({ note: true, typed: 1 }));
      await stays(id, await onPage(b));
      expect(await done()).toEqual(Array(2).fill({ note: true, typed: 1 }));
    });
  }
}

// Rule: once the other device's words come in, undo and redo start afresh. The words show, and
// nothing done here before them is taken back or put back, whoever looked first.
const COMES_IN = {
  'words in another chapter': [(d) => typeAfter(d, 'Delta line', ' The ferry came in.'), (was) => was.map((c) => c.replace('Delta line.', 'Delta line. The ferry came in.'))],
  'words in the chapter it changed': [(d) => typeAfter(d, 'Bravo line', ' The ferry came in.'), (was) => was.map((c) => c.replace('Bravo line.', 'Bravo line. The ferry came in.'))],
  'a new chapter': [(d) => d.page.evaluate(() => { const c = createChapterAt(book.chapterOrder.length); chapterHTML[c] = '<p>Echo line.</p>'; return persistChapter(c).then(() => saveMeta()); }), (was) => [...was, 'Echo line.']],
};
for (const [what, [write, gives]] of Object.entries(COMES_IN)) {
  for (const [name, seen, press] of [
    ['undo', true, () => structuralUndo()],
    ['undo', false, () => structuralUndo()],
    ['redo', false, () => structuralRedo()],
  ]) {
    test(`${name} after ${what} came from the other device, ${seen ? 'shown already' : 'not shown yet'}: it stays, and nothing else changes`, async () => {
      const id = await openInBoth();
      await ACTIONS.split.by(a);
      await settled(id, ACTIONS.split.gives);
      if (name === 'redo') { await a.page.evaluate(() => structuralUndo()); await settled(id, ACTIONS.split.undone); }
      const was = await onPage(a);
      await a.page.evaluate(() => { refreshing = true; }); // a's window takes nothing in for now
      await write(b);
      await expect.poll(async () => (await onDisk(a.library, id)).join(' ')).toMatch(/ferry|Echo/);
      await a.page.evaluate(() => { refreshing = false; });
      if (seen) await look(a);
      expect(await a.page.evaluate((redo) => (redo ? redoStack : undoStack).length, name === 'redo')).toBeGreaterThan(seen ? -1 : 0);
      await a.page.evaluate(press);
      expect(await onPage(a)).toEqual(gives(was));
      await stays(id, gives(was));
      // and from there undo works as ever
      await ACTIONS.reorder.by(a);
      expect(await onPage(a)).not.toEqual(gives(was));
      await a.page.evaluate(() => structuralUndo());
      await stays(id, gives(was));
    });
  }
}

// A comment or a Darlings entry from there is no reason to end undo here: the entry stays, whoever
// looked first, and what was done here is taken back and put back as ever.
const linesOf = (d) => d.page.evaluate(() => stickies.map((x) => x.text));
for (const seen of [true, false]) {
  test(`undo and redo after a comment and a Darlings entry came in from the other device, ${seen ? 'shown already' : 'not shown yet'}: both stay`, async () => {
    const id = await openInBoth();
    await a.page.evaluate(() => deleteChapterToDarlings('ch-two'));
    await settled(id, ACTIONS.delete.gives);
    const fromThere = async () => { for (const d of [a, b]) { expect(await linesOf(d)).toEqual(['Their comment.']); expect(await darlingsOf(d)).toContain('Set aside there.'); } };
    await a.page.evaluate(() => { refreshing = true; }); // a's window takes nothing in for now
    await b.page.evaluate(() => {
      stickies.push({ id: 's-theirs', text: 'Their comment.', chapterId: 'ch-one', anchorId: null, createdAt: new Date().toISOString() });
      darlings.unshift({ id: 'd-theirs', text: 'Set aside there.', html: '<p>Set aside there.</p>', date: new Date().toISOString() });
      return Promise.all([writeSidecar(book.id, 'stickies', stickies), writeSidecar(book.id, 'darlings', darlings)]);
    });
    await expect.poll(() => a.page.evaluate(async (bookId) => JSON.stringify([await neo.readJSON(bookId, 'stickies', []), await neo.readJSON(bookId, 'darlings', [])]), id)).toMatch(/Their comment.*Set aside there/);
    await lookAgain(a);
    if (seen) await look(a);
    await a.page.evaluate(() => structuralUndo());
    await stays(id, BEFORE);
    await fromThere();
    expect(await darlingsOf(a)).not.toContain('Charlie line.');
    await a.page.evaluate(() => structuralRedo());
    await stays(id, ACTIONS.delete.gives);
    await fromThere();
    expect(await darlingsOf(a)).toContain('Charlie line.');
  });
}

// Rule: Darlings either device changed while they were apart are all on both, and what one took out is gone.
test('Darlings set aside and thrown away on both devices while apart: both have every one that was kept', async () => {
  const id = await openInBoth();
  const setAside = (d, text) => d.page.evaluate((words) => { darlings.unshift({ id: 'd-' + words.replace(/\W/g, ''), text: words, html: `<p>${words}</p>`, date: new Date().toISOString() }); return writeSidecar(book.id, 'darlings', darlings); }, text);
  const throwAway = (d, text) => d.page.evaluate((words) => { darlings = darlings.filter((x) => x.text !== words); return writeSidecar(book.id, 'darlings', darlings); }, text);
  const both = (expected) => expect.poll(async () => { for (const d of [a, b]) await look(d); return Promise.all([a, b].map(async (d) => [...(await darlingsOf(d))].sort())); }, { timeout: 20_000 }).toEqual([expected, expected]);
  for (const words of ['Old one.', 'Old two.', 'Old three.']) await setAside(a, words);
  await both(['Old one.', 'Old three.', 'Old two.']);
  for (const d of [a, b]) await clock(d, { online: false });
  await a.page.evaluate(() => deleteChapterToDarlings('ch-two'));
  await throwAway(a, 'Old one.');
  await setAside(b, 'Set aside there.');
  await throwAway(b, 'Old two.');
  for (const d of [a, b]) await clock(d, { online: true });
  await stays(id, ACTIONS.delete.gives);
  await both(['Charlie line.', 'Old three.', 'Set aside there.']);
});

// Rule: the same holds for comments, written and closed in the page as the writer does it.
test('comments written and closed on both devices while apart: both have every one that was kept, with its words', async () => {
  await openInBoth();
  const write = async (d, chapter, text) => {
    await d.page.evaluate((c) => {
      const p = document.querySelector(`.chapter[data-id="${c}"] .chapter-body p`);
      const range = document.createRange();
      range.selectNodeContents(p);
      range.collapse(false);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      currentChapterId = c;
      insertPlaceholder();
    }, chapter);
    await d.page.evaluate((words) => { stickies.at(-1).text = words; scheduleStickiesSave(); flushStickiesSave(); return flushAllSaves(); }, text);
  };
  const close = (d, text) => d.page.evaluate((words) => { resolveSticky(stickies.find((s) => s.text === words).id); return flushAllSaves(); }, text);
  const both = (expected) => expect.poll(async () => { for (const d of [a, b]) await look(d); return Promise.all([a, b].map(async (d) => [...(await linesOf(d))].sort())); }, { timeout: 20_000 }).toEqual([expected, expected]);
  await write(a, 'ch-one', 'Old one.');
  await write(a, 'ch-two', 'Old two.');
  await both(['Old one.', 'Old two.']);
  for (const d of [a, b]) await clock(d, { online: false });
  await close(a, 'Old one.');
  await write(a, 'ch-one', 'Written here.');
  await write(b, 'ch-two', 'Written there.');
  for (const d of [a, b]) await clock(d, { online: true });
  await both(['Old two.', 'Written here.', 'Written there.']);
});

// An action of several steps meets the other device's words in one of its own saves.
test('several section cards deleted, over words from the other device not shown yet, and undone: every word is in the book or in Darlings', async () => {
  const id = await openInBoth();
  const two = (n) => `<p>First${n}.</p><p class="scene-break">***</p><p>Second${n}.</p>`;
  await a.page.evaluate(async (all) => { for (const [c, html] of Object.entries(all)) { chapterHTML[c] = html; await persistChapter(c); } renderChapters(); }, { 'ch-one': two(1), 'ch-two': two(2), 'ch-three': two(3) });
  await settled(id, [1, 2, 3].map((n) => `First${n}. *** Second${n}.`));
  await a.page.evaluate(() => { refreshing = true; }); // a's window takes nothing in for now
  await typeAfter(b, 'Second1', ' Unseen words.');
  await expect.poll(() => onDisk(a.library, id)).toContain('First1. *** Second1. Unseen words.');
  await b.page.evaluate(() => backToShelf());
  await a.page.evaluate(async () => { snapshotStructure('cards delete'); for (const c of ['ch-one', 'ch-two', 'ch-three']) await deleteSectionToDarlings(c, 1, true); });
  await lookAgain(a);
  await a.page.waitForTimeout(800);
  await a.page.evaluate(() => structuralUndo());
  await a.page.waitForTimeout(800);
  await a.page.evaluate(() => backToShelf());
  for (const d of [a, b]) await d.page.evaluate((bookId) => openBook(bookId), id);
  await expect.poll(async () => { await look(b); return JSON.stringify(await onPage(b)) === JSON.stringify(await onPage(a)); }).toBe(true);
  for (const d of [a, b]) {
    const all = [...await onDisk(d.library, id), ...await darlingsOf(d)].join(' ');
    for (const word of ['First1', 'First2', 'First3', 'Second1', 'Second2', 'Second3', 'Unseen words']) expect(all).toContain(word);
  }
});

// Rule: a file the disk refuses never leaves an undo half done. The page shows the undone book, what
// is typed then is saved, and no word goes while the place it moves to is not safe.
/** The next calls of one of the store's functions are refused, as by a locked file. */
const refuse = (d, channel, match = '') => d.app.evaluate(({ ipcMain }, [name, part]) => {
  const all = ipcMain._invokeHandlers; const real = all.get(name);
  globalThis.__refused = 0;
  all.set(name, (e, ...args) => { if (JSON.stringify(args).includes(part)) { globalThis.__refused += 1; throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' }); } return real(e, ...args); });
  globalThis.__allow = () => { all.set(name, real); return globalThis.__refused; };
}, [channel, match]);
const allow = (d) => d.app.evaluate(() => globalThis.__allow());
for (const [what, channel, match] of [['chapter save', 'chapter:write', ''], ['chapter delete', 'chapter:delete', ''], ['book.json save', 'book:writeMeta', ''], ['comments save', 'json:write', '"stickies"']]) {
  for (const name of ['split', 'merge']) {
    test(`undo of a ${name} with the ${what} refused: the undone book shows, and what is typed next is kept`, async () => {
      const id = await openInBoth();
      await ACTIONS[name].by(a);
      await settled(id, ACTIONS[name].gives);
      const undone = ACTIONS[name].undone ?? BEFORE;
      await refuse(a, channel, match);
      await a.page.evaluate(() => structuralUndo());
      expect(await onPage(a)).toEqual(undone);
      expect(await a.page.evaluate(() => [...document.querySelectorAll('.chapter-body')].map((el) => el.textContent.trim()))).toEqual(undone.map((c) => c.replaceAll('*** ', '***').replace(/\. (?=[A-Z*])/g, '.')));
      expect(await a.page.evaluate(() => redoStack.length)).toBe(1);
      const refused = await allow(a);
      if (what !== 'chapter delete' || name === 'split') expect(refused).toBeGreaterThan(0); // a merge undone deletes nothing
      await typeAfter(a, 'Charlie line', ' Typed after.');
      const typed = undone.map((c) => c.replace('Charlie line.', 'Charlie line. Typed after.'));
      await stays(id, typed);
    });
  }
}

test('undo of a delete with the Darlings save refused: the chapter is back, and Darlings let go of it once they can be saved', async () => {
  const id = await openInBoth();
  await a.page.evaluate(() => deleteChapterToDarlings('ch-two'));
  await settled(id, ACTIONS.delete.gives);
  expect(await darlingsOf(a)).toEqual(['Charlie line.']);
  await refuse(a, 'json:write', '"darlings"');
  await a.page.evaluate(() => structuralUndo());
  expect(await onPage(a)).toEqual(BEFORE);
  expect(await allow(a)).toBeGreaterThan(0);
  await a.page.evaluate(() => flushAllSaves());
  await stays(id, BEFORE);
  for (const d of [a, b]) expect(await darlingsOf(d)).toEqual([]);
});

test('undo of a split typed in since, with Darlings refused: nothing is undone and nothing is lost, and the next undo works', async () => {
  const id = await openInBoth();
  await ACTIONS.split.by(a);
  await typeAfter(a, 'Bravo line', ' More words.');
  const typed = ACTIONS.split.gives.map((c) => c.replace('Bravo line.', 'Bravo line. More words.'));
  await settled(id, typed);
  await refuse(a, 'json:write', '"darlings"');
  await a.page.evaluate(() => structuralUndo());
  expect(await allow(a)).toBeGreaterThan(0);
  expect(await onPage(a)).toEqual(typed);
  expect(await darlingsOf(a)).not.toContain('Bravo line. More words.');
  await stays(id, typed);
  await a.page.evaluate(() => structuralUndo());
  await stays(id, ACTIONS.split.undone);
  expect(await darlingsOf(a)).toContain('Bravo line. More words.');
});

test('undo of a merge while the merge is still saving: the chapter keeps its file', async () => {
  const id = await openInBoth();
  await paragraph(a, 'Charlie line').click(); await a.page.keyboard.press('Home');
  // the answer is late, not the save: the store does a book's saves in the order they were asked for
  await a.app.evaluate(({ ipcMain }) => { const all = ipcMain._invokeHandlers; const real = all.get('book:writeMeta'); all.set('book:writeMeta', async (...args) => { all.set('book:writeMeta', real); const answer = await real(...args); await new Promise((resolve) => setTimeout(resolve, 600)); return answer; }); });
  await a.page.keyboard.press('Backspace');
  await a.page.waitForTimeout(150);
  await a.page.evaluate(() => structuralUndo());
  await a.page.waitForTimeout(700); // the merge has its answer, and would take the file away now
  expect(await onDisk(a.library, id)).toEqual(BEFORE); // before a look, which would put the file back
  await stays(id, BEFORE);
});

// Rule: a chapter an undo puts back has its words from the step, so a file the look before the undo
// could not read does not make it one that is not loaded here, whose words are never saved.
test('undo of a merge with the merged chapter locked and a new title from the other device: words not saved yet are kept', async () => {
  const id = await openInBoth();
  await a.app.evaluate(({ ipcMain }) => {
    const all = ipcMain._invokeHandlers; globalThis.__refusals = {};
    const undo = [['chapter:read', 'ch-two'], ['chapter:write', 'ch-two'], ['book:writeMeta', '']].map(([name, part]) => {
      const real = all.get(name); globalThis.__refusals[name] = 0;
      all.set(name, (e, ...args) => { if (!JSON.stringify(args).includes(part)) return real(e, ...args); globalThis.__refusals[name] += 1; throw new Error('EPERM: locked'); });
      return () => all.set(name, real);
    });
    globalThis.__allow = () => { for (const f of undo) f(); return globalThis.__refusals; };
  });
  await typeAfter(a, 'Charlie line', ' Typed while locked.');
  await ACTIONS.merge.by(a);
  expect(await onPage(a)).toEqual(['Alpha line. Bravo line. Charlie line. Typed while locked.', 'Delta line.']);
  await b.page.evaluate(() => { book.title = 'Renamed there'; return saveMeta(); });
  await expect.poll(async () => JSON.parse(await readFile(path.join(a.library, id, 'book.json'), 'utf8')).title, { timeout: 20_000 }).toBe('Renamed there');
  await a.page.evaluate(() => structuralUndo());
  const undone = BEFORE.map((c) => c.replace('Charlie line.', 'Charlie line. Typed while locked.'));
  expect(await onPage(a)).toEqual(undone);
  const refused = await allow(a);
  for (const name of ['chapter:read', 'chapter:write', 'book:writeMeta']) expect(refused[name], name).toBeGreaterThan(0);
  await stays(id, undone);
});

// Rule: an undo writes only the chapters it changes, so an old page never goes back over a newer file.
test('undo of a delete in a window that has not seen the other device split another chapter: no words are doubled', async () => {
  const id = await openInBoth();
  await ACTIONS.delete.by(a);
  await settled(id, ACTIONS.delete.gives);
  await a.page.evaluate(() => { refreshing = true; }); // a's window takes nothing in for now
  await ACTIONS.split.by(b);
  await b.page.evaluate(() => flushAllSaves());
  await expect.poll(() => onDisk(a.library, id)).toEqual(['Alpha line.', 'Bravo line.', 'Delta line.']);
  expect(await onPage(a)).toEqual(ACTIONS.delete.gives); // a's window has not looked
  await a.page.evaluate(() => structuralUndo());
  await a.page.evaluate(() => { refreshing = false; });
  await stays(id, ACTIONS.split.gives);
});

// Rule: undo and redo never delete a chapter file whose words this window has not read or written. Such words go to Darlings.
// (`refreshing` stands for words that arrive after the undo has looked and before it deletes.)
for (const [name, act, comeTo, words] of [
  // the words are in the new chapter's file, and the window still shows the chapter as it made it
  ['undo of a split', async (id) => {
    await lookAgain(a);
    await ACTIONS.split.by(a);
    await settled(id, ACTIONS.split.gives);
    await a.page.evaluate(() => { refreshing = true; });
    await typeAfter(b, 'Bravo line', ' Unseen words.');
    await expect.poll(() => onDisk(a.library, id)).toContain('Bravo line. Unseen words.');
    await b.page.evaluate(() => backToShelf());
    expect(await onPage(a)).toEqual(ACTIONS.split.gives);
    await a.page.evaluate(() => structuralUndo());
  }, ACTIONS.split.undone, 'Bravo line. Unseen words.'],
  ['redo of a delete', async (id) => {
    await lookAgain(a);
    await ACTIONS.delete.by(a);
    await settled(id, ACTIONS.delete.gives);
    await a.page.evaluate(() => structuralUndo());
    await settled(id, BEFORE);
    await a.page.evaluate(() => { refreshing = true; });
    await typeAfter(b, 'Charlie line', ' Unseen words.');
    await expect.poll(() => onDisk(a.library, id)).toContain('Charlie line. Unseen words.');
    await b.page.evaluate(() => backToShelf());
    await a.page.evaluate(() => structuralRedo());
  }, ACTIONS.delete.gives, 'Charlie line. Unseen words.'],
]) {
  test(`${name}, over words from the other device this window has not shown, the book closed there: they go to Darlings`, async () => {
    const id = await openInBoth();
    await a.page.evaluate(() => { refreshing = true; }); // a's window takes nothing in for now
    await act(id);
    const kept = async (d) => (await darlingsOf(d)).filter((t) => t.replace(/\s+/g, ' ').endsWith(words)).length;
    expect(await kept(a)).toBe(1); // before b's window can set them aside
    await lookAgain(a);
    await expect.poll(() => onDisk(b.library, id)).toEqual(comeTo);
    await b.page.evaluate((bookId) => openBook(bookId), id);
    await stays(id, comeTo);
    for (const d of [a, b]) expect(await kept(d)).toBe(1);
    for (const library of [a.library, b.library, server.library]) expect(await chapterFiles(library, id)).toBe(comeTo.length);
  });
}

test('a merge whose own save meets words from the other device: they become a chapter, and undo takes nothing back', async () => {
  const id = await openInBoth();
  await a.page.evaluate(() => { refreshing = true; }); // a's window takes nothing in for now
  await typeAfter(b, 'Bravo line', ' Unseen words.');
  await expect.poll(() => onDisk(a.library, id)).toContain('Alpha line. Bravo line. Unseen words.');
  await b.page.evaluate(() => backToShelf());
  await ACTIONS.merge.by(a);
  const gives = ['Alpha line. Bravo line. Charlie line.', 'Alpha line. Bravo line. Unseen words.', 'Delta line.'];
  await expect.poll(() => onPage(a)).toEqual(gives);
  await lookAgain(a);
  await a.page.evaluate(() => structuralUndo());
  await expect.poll(() => onDisk(b.library, id)).toEqual(gives);
  await b.page.evaluate((bookId) => openBook(bookId), id);
  await stays(id, gives);
});

test('undo of a split typed in since, while the other device has a change of its own to send: the split stays undone', async () => {
  const id = await openInBoth();
  await ACTIONS.split.by(a);
  await settled(id, ACTIONS.split.gives);
  await clock(b, { online: false });
  await b.page.evaluate(() => { book.author = 'Another name'; return saveMeta(); });
  await typeAfter(a, 'Bravo line', ' More words.');
  await expect.poll(() => onDisk(server.library, id)).toContain('Bravo line. More words.');
  await a.page.evaluate(() => structuralUndo());
  await expect.poll(() => onDisk(server.library, id)).toEqual(ACTIONS.split.undone);
  await clock(b, { online: true });
  await stays(id, ACTIONS.split.undone);
  // b sets its longer first chapter aside too, so both write their Darlings at once
  for (const d of [a, b]) await expect.poll(async () => { await look(d); return darlingsOf(d); }).toContain('Bravo line. More words.');
});

for (const name of ['split', 'merge', 'delete']) {
  test(`${name}, undone and done again: both windows have it, and no file is left over`, async () => {
    const id = await openInBoth();
    const { by, gives } = ACTIONS[name];
    await by(a);
    await settled(id, gives);
    await a.page.evaluate(() => structuralUndo());
    await settled(id, ACTIONS[name].undone ?? BEFORE);
    await a.page.evaluate(() => structuralRedo());
    await stays(id, gives);
    for (const library of [a.library, b.library, server.library]) expect(await chapterFiles(library, id)).toBe(gives.length);
  });
}

// Rule: words typed in a chapter while the line is down are in the book again, whatever the other window did with the
// chapter meanwhile. Its first save reached the server here, and the line went before the answer.
test('a new book whose last chapter the other window sent to Darlings before this one heard it was there', async () => {
  await clock(a, { online: false });
  // the first save tried offline goes again as it was, and the rest wait behind it: not the book's list, whose chapters are not in it yet
  await a.page.evaluate(() => { library.penNames = ['Synthetic pen']; return neo.writeLibrary(library); });
  await expect.poll(() => readFile(path.join(a.library, '.neo-sync/sync.log'), 'utf8')).toContain('GET /v1/state: no network');
  const id = await a.page.evaluate(async (chapters) => {
    const meta = await neo.createBook({ title: 'Synthetic book', author: 'Test author' });
    for (const [c, html] of Object.entries(chapters)) await neo.writeChapter(meta.id, c, html);
    await neo.writeBookMeta(meta.id, { ...meta, chapterOrder: Object.keys(chapters) });
    await openBook(meta.id);
    return meta.id;
  }, CHAPTERS);
  const type = async (words) => { await paragraph(a, 'Delta line').click(); await a.page.keyboard.press('End'); await a.page.keyboard.insertText(words); await a.page.evaluate(() => flushAllSaves()); };
  await type(' Ki');
  await expect.poll(async () => [JSON.parse(await readFile(path.join(a.library, id, 'book.json'), 'utf8')).lastPosition?.chapterId, (await onDisk(a.library, id))[2]]).toEqual(['ch-three', 'Delta line. Ki']);
  // saved alone, after the book's list, so it goes up last
  await a.page.keyboard.insertText('wi.');
  await a.page.evaluate(() => { Object.values(saveTimers).forEach(clearTimeout); return persistChapter('ch-three'); });
  await clock(a, { online: true, cut: `${id}/chapters/ch-three` });
  await expect.poll(() => onDisk(b.library, id).catch(() => null), { timeout: 20_000 }).toEqual([...BEFORE.slice(0, 2), 'Delta line. Kiwi.']);
  await b.page.evaluate((bookId) => openBook(bookId), id);
  await b.page.evaluate(() => deleteChapterToDarlings('ch-three'));
  await expect.poll(() => onDisk(server.library, id)).toEqual(BEFORE.slice(0, 2));
  await type(' Mango.');
  await clock(a, { online: true });
  await stays(id, [...BEFORE.slice(0, 2), 'Delta line. Kiwi. Mango.']);
});

// Rule: a chapter back in the book is not taken out again by a window that took it out before and has yet to get its file.
test('a chapter deleted in one window and written in by the other is in the book, though its file comes late', async () => {
  const id = await openInBoth();
  await clock(b, { online: false });
  await ACTIONS.delete.by(a);
  await expect.poll(() => onDisk(server.library, id)).toEqual(ACTIONS.delete.gives);
  await paragraph(b, 'Charlie line').click(); await b.page.keyboard.press('End'); await b.page.keyboard.insertText(' Mango.');
  await b.page.evaluate(() => flushAllSaves());
  await clock(a, { lose: '/chapters/ch-two' });
  await clock(b, { online: true });
  const back = ['Alpha line. Bravo line.', 'Charlie line. Mango.', 'Delta line.'];
  await expect.poll(async () => [...await onDisk(server.library, id)].sort(), { timeout: 20_000 }).toEqual(back);
  await expect.poll(async () => JSON.parse(await readFile(path.join(a.library, id, 'book.json'), 'utf8')).chapterOrder.length).toBe(3);
  await look(a);
  await a.page.evaluate(() => { book.lastPosition = { ...book.lastPosition, at: Date.now() }; return saveMeta(); });
  await a.page.waitForTimeout(1500); // two ticks
  await clock(a, { lose: null });
  await expect.poll(async () => { for (const d of [a, b]) await look(d); return [(await onPage(a)).sort(), (await onPage(b)).sort(), (await onDisk(server.library, id)).sort()]; }, { timeout: 15_000 }).toEqual([back, back, back]);
});

/** A command given a key as a writer gives it one, in the palette over the shelf. */
async function setKey(d, words, key) {
  await openPalette(d.page);
  await d.page.locator(FIELD).fill(words);
  await expect(d.page.locator(`${CHOSEN} .palette-words`)).toHaveText(words);
  await d.page.keyboard.press('Control+Enter');
  await d.page.keyboard.press(key);
  await expect(d.page.locator('.palette-told')).toBeVisible();
  await d.page.keyboard.press('Escape');
}

test('the writer\'s own keys: one set in either window works in the other without a restart, and two set at once are both kept', async () => {
  // the library is read again where the shelf shows, its keys with the rest of it
  for (const d of [a, b]) { await d.page.evaluate(async () => { if (book) await backToShelf(); }); await placeButton(d.page, 'books').click(); }
  const kept = (d) => d.page.evaluate(() => library.ownKeys ?? {});
  const menu = (d, id) => d.app.evaluate(({ Menu }, id) => Menu.getApplicationMenu().getMenuItemById(id).accelerator, id);
  const both = (expected) => expect.poll(async () => { for (const d of [a, b]) await look(d); return [await kept(a), await kept(b)]; }, { timeout: 20_000, intervals: [300] }).toEqual([expected, expected]);
  const id = Object.fromEntries((await a.page.evaluate(() => neo.menuCommands())).map((c) => [c.words, c.id]));
  const [light, night, paper] = ['Page: Light', 'Page: Night', 'Page: Paper'];
  await both({});
  await setKey(a, light, 'Alt+l');
  await both({ [id[light]]: 'Alt+L' });
  expect(await menu(b, id[light])).toBe('Alt+L');
  const isLight = () => b.page.evaluate(() => document.body.classList.contains('light'));
  expect(await isLight()).toBe(false);
  await b.page.keyboard.press('Alt+l');
  await expect.poll(isLight).toBe(true);
  // each sets another before it has heard of the other's, and one changes the first
  for (const d of [a, b]) await clock(d, { online: false });
  await setKey(a, night, 'Alt+n');
  await setKey(b, paper, 'Alt+p');
  await setKey(b, light, 'Alt+k');
  for (const d of [a, b]) await clock(d, { online: true });
  await both({ [id[light]]: 'Alt+K', [id[night]]: 'Alt+N', [id[paper]]: 'Alt+P' });
  await a.page.keyboard.press('Alt+l');
  await a.page.keyboard.press('Alt+k');
  await expect.poll(() => a.page.evaluate(() => document.body.classList.contains('light'))).toBe(true);
});
