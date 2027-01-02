// Rules for tests/support/launch.mjs in the browser, which the desktop's specs lean on: a second
// launch of a profile is the same device on the same library; each way of answering does to the page
// and to the disk what the same word does on the desktop; and no server outlives its app.
import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { answers, clearClipboard, closeWindow, editCommand, fileAnswers, holding, launchProfile, readClipboard, release, resize, secondWindow, seedBook, sendMenu, writeClipboard } from '../support/launch.mjs';

const GONE = 'the disk could not be reached';
const libraryOf = (profile) => path.join(profile, 'documents', 'NEO Library');
const noteOnDisk = (profile, name) => existsSync(path.join(libraryOf(profile), 'lore', `${name}.html`));
const chapterOnDisk = (profile, book) => readFileSync(path.join(libraryOf(profile), book, 'chapters', 'chapter-synthetic.html'), 'utf8');

/** A note made by the plugin's own call; `window.said[name]` is what came of it, once anything has. */
const create = (page, name) => page.evaluate((name) => {
  window.said ??= {};
  window.neo.pluginInvoke('hoard', 'pages.create', { tree: 'lore', path: `${name}.html`, html: `<!doctype html>\n<meta charset="utf-8">\n<title>${name}</title>\n<body>\n<h1>${name}</h1>\n</body>\n` })
    .then(() => { window.said[name] = 'made'; }, (err) => { window.said[name] = err.message; });
}, name);
const said = (page, name) => page.evaluate((name) => window.said[name] ?? null, name);
const comesTo = (page, name, what) => expect.poll(() => said(page, name), name).toBe(what);
const held = (app, n) => expect.poll(() => holding(app)).toBe(n);

test('a second launch of a profile has the same origin, storage and library, and closing an app stops its server', async () => {
  const first = await launchProfile();
  let again;
  try {
    const book = await seedBook(first.page, '<p>Kept words.</p>');
    await first.page.evaluate(() => localStorage.setItem('neo.test.kept', 'from the first'));
    const origin = await first.page.evaluate(() => location.origin);
    await closeWindow(first.app, first.page);
    await expect(fetch(origin)).rejects.toThrow();

    again = await launchProfile(first.profile);
    expect(await again.page.evaluate(() => location.origin)).toBe(origin);
    expect(await again.page.evaluate(() => localStorage.getItem('neo.test.kept'))).toBe('from the first');
    expect(chapterOnDisk(first.profile, book)).toContain('Kept words.');
    expect(again.errors).toEqual([]);
    await again.close({ remove: false });
    await expect(fetch(origin)).rejects.toThrow();
  } finally {
    await again?.close({ remove: false });
    await first.close({ remove: false });
    await rm(first.profile, { recursive: true, force: true });
  }
});

test('each way of answering a call does to the page and to the disk what its name says', async () => {
  const fixture = await launchProfile();
  const { app, page, profile } = fixture;
  try {
    await answers(app, { 'pages.create': 'fail' });
    await create(page, 'Anchor');
    // at once, where a lost answer is asked for again for four seconds
    await expect.poll(() => said(page, 'Anchor'), { timeout: 900 }).toBe(GONE);
    expect(noteOnDisk(profile, 'Anchor')).toBe(false);

    await answers(app, { 'pages.create': 'hold' });
    await create(page, 'Buoy');
    await held(app, 1);
    expect([noteOnDisk(profile, 'Buoy'), await said(page, 'Buoy')]).toEqual([false, null]);
    await release(app);
    await comesTo(page, 'Buoy', 'made');
    expect([noteOnDisk(profile, 'Buoy'), await holding(app)]).toEqual([true, 0]);

    await answers(app, { 'pages.create': 'fail late' });
    await create(page, 'Cleat');
    await held(app, 1);
    expect(await said(page, 'Cleat')).toBe(null);
    await release(app);
    await comesTo(page, 'Cleat', GONE);
    expect(noteOnDisk(profile, 'Cleat')).toBe(false);

    await answers(app, { 'pages.create': 'made late' });
    await create(page, 'Dory');
    await held(app, 1);
    expect([noteOnDisk(profile, 'Dory'), await said(page, 'Dory')]).toEqual([true, null]);
    await release(app);
    await comesTo(page, 'Dory', 'made');

    await answers(app, { 'pages.create': 'lost' });
    await create(page, 'Eddy');
    await expect.poll(() => noteOnDisk(profile, 'Eddy')).toBe(true);
    // the page asks twice more, and the change of mind comes too late for those
    await answers(app, {});
    await comesTo(page, 'Eddy', 'the server does not answer');

    await answers(app, { 'pages.create': 'hang' });
    await create(page, 'Fluke');
    await page.waitForTimeout(700);
    expect([noteOnDisk(profile, 'Fluke'), await said(page, 'Fluke'), await holding(app)]).toEqual([false, null, 0]);

    const read = (id) => page.evaluate((id) => window.neo.pluginInvoke('hoard', 'pages.read', { id }), id);
    await answers(app, { 'pages.read': 'fail', only: 'writing/' });
    expect((await read('lore/Buoy.html')).html).toContain('<h1>Buoy</h1>');
    await expect(read('writing/Buoy.html')).rejects.toThrow(GONE);
    await answers(app, { 'pages.read': { html: '<p>changed on the way</p>' } });
    expect(await read('lore/Buoy.html')).toMatchObject({ html: '<p>changed on the way</p>', id: 'lore/Buoy.html' });
    await answers(app, { 'pages.read': 'refuse' });
    expect(await read('lore/Buoy.html')).toMatchObject({ ok: false, reason: 'refused' });
  } finally {
    await fixture.close();
  }
});

test('a save of a book\'s file is failed or held by its path, in a second window too, and others go through', async () => {
  const fixture = await launchProfile();
  const { app, page, profile } = fixture;
  try {
    const book = await seedBook(page, '<p>First words.</p>');
    const write = (on, words) => on.evaluate(([id, words]) => { window.wrote = null; window.neo.writeChapter(id, 'chapter-synthetic', `<p>${words}</p>`).then((r) => { window.wrote = r; }); }, [book, words]);
    const title = () => JSON.parse(readFileSync(path.join(libraryOf(profile), book, 'book.json'), 'utf8')).title;
    await fileAnswers(app, { '*/chapters/*.html': 'fail' });
    const other = await secondWindow(app);
    await write(other, 'Refused words.');
    await page.evaluate(async (id) => { await window.neo.writeBookMeta(id, { ...await window.neo.readBookMeta(id), title: 'Renamed beside' }); }, book);
    await expect.poll(title).toBe('Renamed beside');
    expect(chapterOnDisk(profile, book)).toBe('<p>First words.</p>');
    await closeWindow(app, other);
    expect(app.windows()).toHaveLength(1);

    await fileAnswers(app, { [`${book}/chapters/**`]: 'hold' });
    await write(page, 'Held words.');
    await held(app, 1);
    expect(chapterOnDisk(profile, book)).not.toContain('Held words.');
    await release(app);
    await expect.poll(() => chapterOnDisk(profile, book)).toContain('Held words.');
  } finally {
    await fixture.close();
  }
});

test('the clipboard, the window\'s size and what a menu sends are the page\'s own', async () => {
  const fixture = await launchProfile();
  const { app, page } = fixture;
  try {
    const both = { text: 'two words', html: '<b onclick="x()">two</b> <br data-kept="&lt;i&gt;">words' };
    await writeClipboard(app, both);
    expect(await readClipboard(app)).toEqual(both);
    await page.evaluate(() => { const box = document.body.appendChild(document.createElement('textarea')); box.id = 'probe'; box.style.position = 'fixed'; box.focus(); });
    await page.keyboard.press('Control+v');
    await expect(page.locator('#probe')).toHaveValue('two words');
    await editCommand(app, 'undo');
    await expect(page.locator('#probe')).toHaveValue('');
    await clearClipboard(app);
    expect(await readClipboard(app)).toEqual({ text: '', html: '' });

    expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([1200, 800]);
    await resize(app, page, 830, 640);
    expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([830, 640]);
    await sendMenu(app, { type: 'help' });
    await expect(page.getByRole('dialog')).toHaveCount(1);
    expect(fixture.errors).toEqual([]);
  } finally {
    await fixture.close();
  }
});
