// Rule: a manuscript brought into the browser's page, by the button or by dropping it, becomes the
// book the desktop app would make of the same file, whole or not at all, and nothing in the file runs.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { desktopImport, docx, para } from '../support/manuscripts.mjs';
import { vault } from './support.mjs';

const VAULT = {
  'library.json': JSON.stringify({ firstRunDone: true, authorName: 'Wren Ashby', penNames: [], hintShown: true, features: { exports: true }, shelves: [{ id: 'shelf-1', name: 'Shelf', bookIds: ['book-tide-1'] }] }),
  'book-tide-1/book.json': JSON.stringify({ id: 'book-tide-1', title: 'The Tide', author: 'Wren Ashby', chapterOrder: ['ch-one'], chapterTitles: { 'ch-one': 'Landing' }, wordCount: 5, created: 1, modified: 1 }),
  'book-tide-1/chapters/ch-one.html': '<p>They came into the harbour.</p>',
};

const SALT = ['THE SALT ROAD', 'by Wren Ashby', '# Prologue', 'Before the *long* walk.', '# Low Water', 'A boat.', '* * *', 'Two boats.'].join('\n\n');

let v;
let files; // a folder of made-up manuscripts
test.beforeEach(async () => {
  v = await vault(VAULT);
  files = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-manuscripts-'));
});
test.afterEach(async () => {
  await v.close();
  fs.rmSync(files, { recursive: true, force: true });
});

const made = (name, data) => {
  const file = path.join(files, name);
  fs.writeFileSync(file, data);
  return file;
};

/** A computer's browser on the shelf. */
async function computer() {
  const opened = await v.phone({ device: 'Desktop Chrome' });
  await expect(opened.page.locator('.book[data-book-id="book-tide-1"]')).toBeVisible();
  return opened;
}

const library = () => JSON.parse(v.read('library.json'));
/** Every book folder that holds its list. */
const everyBook = () => fs.readdirSync(v.repo).filter((f) => f.startsWith('book-') && fs.existsSync(path.join(v.repo, f, 'book.json')))
  .map((f) => JSON.parse(v.read(`${f}/book.json`)));
const books = () => Object.fromEntries(everyBook().map((b) => [b.title, b]));
const words = (book) => book.chapterOrder.map((id) => v.read(`${book.id}/chapters/${id}.html`));

async function choose(page, paths, opener = () => page.locator('#import-btn').click()) {
  const asked = page.waitForEvent('filechooser');
  await opener();
  await (await asked).setFiles(paths);
}

/** Files let go over an element, as the desktop hands them to a browser. */
async function drop(page, target, paths) {
  const cdp = await page.context().newCDPSession(page);
  const box = await page.locator(target).boundingBox();
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, data: { items: [], files: paths, dragOperationsMask: 1 } };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, ...at });
}

const hint = (page) => page.locator('#hint');

test('the same files read in the browser and on the desktop give the same result', async () => {
  const all = [
    ['tide.docx', await docx(
      para('The Quay', 'Heading1') + para('Rain &amp; wind, *not* a mark_up.') +
      '<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Slow</w:t></w:r><w:r><w:t xml:space="preserve"> water.</w:t><w:br/><w:t>And mud.</w:t></w:r></w:p>' +
      para('The Bar', 'Heading1') + para('Calm.'))],
    ['the salt road.md', Buffer.from(SALT)],
    // Windows code page: curly quotes and a dash that are not UTF-8
    ['ferry.txt', Buffer.from([0x93, ...Buffer.from('Wait'), 0x94, 0x0a, ...Buffer.from('He left '), 0x97, ...Buffer.from(' early.\nCaf'), 0xe9, 0x0a, ...Buffer.from('Four.\nFive.\n')])],
    ['shed.fountain', Buffer.from('\uFEFFINT. SHED - DAY\n\nThe kettle ticks.\n')],
    ['shed.fdx', Buffer.from('<?xml version="1.0"?><FinalDraft><Content><Paragraph Type="Action"><Text>The kettle ticks.</Text></Paragraph></Content></FinalDraft>')],
  ];
  const { page } = await computer();
  const browser = await page.evaluate(async (list) => {
    const handles = list.map(([name, base64]) => window.neo.pathForFile(new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name)));
    return window.neo.importFiles(handles);
  }, all.map(([name, data]) => [name, data.toString('base64')]));
  const desktop = desktopImport(all.map(([name, data]) => made(name, data)));
  expect(desktop.map((r) => r.error)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  expect(browser).toEqual(desktop);
});

test('the Import button brings several files in as books, which another browser sees', async () => {
  const { page, errors } = await computer();
  await choose(page, [made('the salt road.md', SALT), made('ferry.txt', 'The ferry was late.')]);
  await expect(hint(page)).toContainText('2 books imported');
  await expect(page.locator('.book')).toHaveCount(3);
  const salt = books()['THE SALT ROAD'];
  expect(salt.author).toBe('Wren Ashby');
  expect(words(salt)).toEqual(['<p>Before the <i>long</i> walk.</p>', '<p>A boat.</p><p class="scene-break">***</p><p>Two boats.</p>']);
  expect(Object.values(salt.chapterTitles)).toEqual(['Low Water']);
  expect(Object.values(salt.chapterKinds)).toEqual(['prologue']);
  expect(salt.wordCount).toBe(8);
  await expect.poll(() => library().shelves[0].bookIds.length).toBe(3);
  const other = await computer();
  await expect(other.page.locator('.book')).toHaveCount(3);
  expect(errors).toEqual([]);
});

test('Import is offered on a computer and not on a phone', async () => {
  const { page } = await computer();
  await expect(page.locator('#import-btn')).toBeVisible();
  const phone = await v.phone();
  await expect(phone.page.locator('.book[data-book-id="book-tide-1"]')).toBeVisible();
  await expect(phone.page.locator('#import-btn')).toBeHidden();
});

test('a book that cannot be saved whole leaves nothing on the shelf, is named, and stops no other', async () => {
  const { page } = await computer();
  // the second chapter of the first file is refused, after its first is on the server
  await page.route(/\/v1\/files\/.*\/chapters\//, (route) =>
    (route.request().method() === 'PUT' && route.request().postData()?.includes('unlucky') ? route.abort() : route.continue()));
  await choose(page, [made('doomed.md', '# One\n\nFine words.\n\n# Two\n\nAn unlucky line.'), made('ferry.txt', 'The ferry was late.')]);
  await expect(hint(page)).toContainText('Couldn’t import doomed');
  await expect(hint(page)).toContainText('1 book imported');
  await expect(page.locator('.book')).toHaveCount(2);
  expect(Object.keys(books()).sort()).toEqual(['The Tide', 'ferry']);
  await expect.poll(() => library().shelves[0].bookIds.length).toBe(2);
  expect(v.read('book-tide-1/chapters/ch-one.html')).toBe(VAULT['book-tide-1/chapters/ch-one.html']);
});

test('a file that cannot be read is named and makes no book', async () => {
  const { page, errors } = await computer();
  await choose(page, [made('broken.docx', 'not a zip at all')]);
  await expect(hint(page)).toHaveText('Couldn’t import broken.docx: the file could not be read');
  await expect(page.locator('.book')).toHaveCount(1);
  expect(Object.keys(books())).toEqual(['The Tide']);
  expect(errors.join()).toContain('broken.docx');
});

test('files dropped on a shelf come in together, and folders and unknown kinds are named', async () => {
  const { page } = await computer();
  const folder = path.join(files, 'Old drafts');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'inside.md'), 'Never read.');
  await drop(page, '.shelf-books', [made('the salt road.md', SALT), made('ferry.txt', 'The ferry was late.'), made('map.gpx', '<gpx/>'), folder]);
  await expect(hint(page)).toContainText('2 books imported');
  await expect(hint(page)).toContainText('Couldn’t import map.gpx: only Word, text, Markdown, Fountain and Final Draft files can be brought in');
  await expect(hint(page)).toContainText('Couldn’t import Old drafts: that is a folder. Drop the files inside it instead');
  expect(Object.keys(books()).sort()).toEqual(['THE SALT ROAD', 'The Tide', 'ferry']);
});

test('files dropped on a book go to its shelf, all of them', async () => {
  const { page } = await computer();
  await drop(page, '.book[data-book-id="book-tide-1"]', [made('the salt road.md', SALT), made('ferry.txt', 'The ferry was late.')]);
  await expect(hint(page)).toContainText('2 books imported');
  await expect.poll(() => library().shelves[0].bookIds.length).toBe(3);
});

test('a file let go anywhere else leaves the page where it is', async () => {
  const { page } = await computer();
  await page.evaluate(() => { window.stillHere = true; });
  const left = [];
  page.on('framenavigated', (frame) => left.push(frame.url()));
  page.context().on('page', (tab) => left.push(tab.url()));
  await drop(page, '#shelf-header h1', [made('page.html', '<h1>Another page</h1>'), made('ferry.txt', 'The ferry was late.')]);
  await page.waitForTimeout(500);
  expect(left).toEqual([]);
  expect(await page.evaluate(() => window.stillHere)).toBe(true);
  await expect(page.locator('.book')).toHaveCount(1);
});

test('Import Chapters adds a file to the open book after the chapter you are in', async () => {
  const { page } = await computer();
  await page.locator('.book[data-book-id="book-tide-1"]').click();
  await expect(page.locator('#editor-view')).toBeVisible();
  await page.locator('#pocket-more').click();
  await choose(page, [made('night.md', '# Night Tide\n\nThe lamps went out.')], () => page.locator('[data-msg*="importChapters"]').click());
  await expect(hint(page)).toContainText('1 chapter added');
  await expect.poll(() => JSON.parse(v.read('book-tide-1/book.json')).chapterOrder.length).toBe(2);
  const book = JSON.parse(v.read('book-tide-1/book.json'));
  expect(book.chapterOrder[0]).toBe('ch-one');
  expect(book.chapterTitles[book.chapterOrder[1]]).toBe('Night Tide');
  expect(words(book)).toEqual([VAULT['book-tide-1/chapters/ch-one.html'], '<p>The lamps went out.</p>']);
});

const EVIL = '<img src=http://evil.invalid/a.png onerror=window.pwned=1><script>window.pwned=2</script>';
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

test('markup, handlers and addresses in a file are only ever words', async () => {
  const { page } = await computer();
  const asked = [];
  await page.context().route('**/*', (route) => {
    if (route.request().url().includes('evil.invalid')) asked.push(route.request().url());
    return route.continue();
  });
  await choose(page, [
    made('one.md', `# ${EVIL}\n\n${EVIL} [link](javascript:window.pwned=3) **${EVIL}**`),
    made('two.docx', await docx(para(xml(EVIL), 'Title') + para(xml(EVIL), 'Heading1') + para(xml(EVIL)))),
    made('three.fountain', `Title: ${EVIL}\n\nINT. ${EVIL} - DAY\n\n${EVIL}\n`),
    made('four.fdx', `<?xml version="1.0"?><FinalDraft><Content><Paragraph Type="Action"><Text>${xml(EVIL)}</Text></Paragraph></Content></FinalDraft>`),
  ]);
  await expect(page.locator('.book')).toHaveCount(5);
  const chapters = everyBook().filter((b) => b.title !== 'The Tide').flatMap(words);
  expect(chapters.length).toBeGreaterThanOrEqual(4);
  const tags = chapters.join('').match(/<[^>]*>/g);
  expect(tags.filter((tag) => !/^<\/?(p|b|i)>$|^<p class="[a-z -]+">$/.test(tag))).toEqual([]);
  expect(chapters.join('')).toContain('&lt;script&gt;');
  // each book opened, with its chapter list, runs nothing and asks for nothing
  for (const id of library().shelves[0].bookIds.filter((b) => b !== 'book-tide-1')) {
    await page.locator(`.book[data-book-id="${id}"]`).click();
    await expect(page.locator('#editor-view')).toBeVisible();
    await page.waitForTimeout(300);
    // in the page itself and in the chapter list, which shows the titles
    expect(await page.locator('#editor-view img, #nav-pane img, #editor-view script, #nav-pane script').count()).toBe(0);
    await page.locator('#back-to-shelf').click();
    await expect(page.locator('#bookshelf-view')).toBeVisible();
  }
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
  expect(asked).toEqual([]);
});

test('a Word file of 300,000 words comes in without holding the page up for a second at a time', async () => {
  test.setTimeout(180_000);
  const zip = new JSZip();
  let body = '';
  for (let c = 1; c <= 60; c++) {
    body += para(`Reach ${c}`, 'Heading1');
    for (let p = 0; p < 50; p++) body += para(`${'slow grey water moved under the old quay '.repeat(12)}and on.`);
  }
  zip.file('word/document.xml', `<w:document><w:body>${body}</w:body></w:document>`);
  const file = made('long river.docx', await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  const { page } = await computer();
  await page.evaluate(() => {
    window.longest = 0;
    new PerformanceObserver((list) => { for (const e of list.getEntries()) window.longest = Math.max(window.longest, e.duration); }).observe({ entryTypes: ['longtask'] });
  });
  await choose(page, [file]);
  await expect(hint(page)).toHaveText('Importing…');
  await expect(hint(page)).toContainText('1 book imported', { timeout: 120_000 });
  expect(books()['long river'].wordCount).toBeGreaterThan(290_000);
  const longest = await page.evaluate(() => window.longest);
  console.log(`longest task ${Math.round(longest)} ms`);
  expect(longest).toBeLessThan(1000);
});
