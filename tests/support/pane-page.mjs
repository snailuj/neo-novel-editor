// A library with one stored page, wiki/Vell.html, shown in the page column beside an open
// book, for the specs that edit and mark a page there (pane-edit, pane-editor).
import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchProfile, seedBook } from './electron-profile.mjs';
import { columnSettled } from './library-pages.mjs';

export { columnSettled };

export const VELL = 'wiki/Vell.html';
export const BOOK_HTML = '<p>See [[Vell]] today.</p>';

const git = (library, ...args) => execFileSync('git', args, {
  cwd: library, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' }, stdio: ['ignore', 'pipe', 'ignore'],
});

/** The page's file as it is on disk. */
export const pageFile = (library, id = VELL) => readFileSync(path.join(library, ...id.split('/')), 'utf8');
/** The authors of the commits that touched the page, newest first. */
export const pageAuthors = (library, id = VELL) => {
  try { return git(library, 'log', '--format=%an', '--', id).split('\n').filter(Boolean); } catch { return []; }
};
/** The page's marks, from its sidecar .neo/marks/<tree>/<path>.json. */
export const readMarks = (library, id = VELL) => {
  const file = path.join(library, '.neo', 'marks', ...id.split('/')) + '.json';
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).marks : [];
};

/**
 * A tracked library holding wiki/Vell.html (html), the librarian's when librarian is set,
 * launched with a book open beside the page column showing the page once its first commit is in.
 * With `tracked` false the library has no history, and nothing waits on git.
 */
export async function pageBeside(html, { librarian = false, extra = {}, userAgent, tracked = true } = {}) {
  const profile = await mkdtemp(path.join(tmpdir(), 'neo-test-'));
  const library = path.join(profile, 'documents', 'NEO Library');
  await mkdir(path.join(library, 'wiki'), { recursive: true });
  await mkdir(path.join(profile, 'userData'), { recursive: true });
  await writeFile(path.join(library, 'library.json'), JSON.stringify({
    firstRunDone: true, authorName: 'Test author', penNames: [], pageTheme: 'night', outlineView: 'list',
    hintShown: true, shelves: [{ id: 'shelf-1', name: 'Synthetic shelf', bookIds: [] }],
  }));
  await writeFile(path.join(profile, 'userData', 'settings.json'), JSON.stringify({ plugins: { hoard: { git: { idleSeconds: 1 } } } }));
  await writeFile(path.join(profile, '.gitconfig'), '[user]\n\tname = Ada Author\n\temail = ada@example.com\n');
  await writeFile(path.join(library, ...VELL.split('/')), html);
  for (const [id, text] of Object.entries(extra)) {
    await mkdir(path.dirname(path.join(library, ...id.split('/'))), { recursive: true });
    await writeFile(path.join(library, ...id.split('/')), text);
  }
  if (librarian) {
    await mkdir(path.join(library, '.neo', 'pages', 'wiki'), { recursive: true });
    await writeFile(path.join(library, '.neo', 'pages', 'wiki', 'Vell.html.json'), JSON.stringify({
      version: 1, source: { path: '/synthetic/vell.md', name: 'Vell', sha256: 'a'.repeat(64) }, frontmatter: { type: 'lore' }, imported: '2026-10-16T09:00:00.000Z',
    }));
  }
  if (tracked) execFileSync('git', ['init', '-q'], { cwd: library });
  const fixture = await launchProfile(profile, { userAgent });
  try {
    const { page } = fixture;
    await page.waitForFunction(() => !!window.hoard);
    await expect.poll(() => page.evaluate(() => window.hoard.gitStatus().then((s) => s.state))).toBe(tracked ? 'tracked' : 'untracked');
    await seedBook(page, BOOK_HTML);
    // the setup's own writes are in history before the pane changes anything
    if (tracked) await expect.poll(() => pageAuthors(library).length, { timeout: 10_000 }).toBeGreaterThan(0);
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), VELL);
    await expect(page.locator('#split-column .hoard-wiki-page > p').first()).toBeVisible();
    await columnSettled(page);
    // whose the page is has been read, so typing is an edit or a suggestion as it should be
    await expect(page.locator('.hoard-wiki-page')).toHaveAttribute('contenteditable', 'true');
    return { fixture, page, library, profile };
  } catch (err) {
    await fixture.close();
    throw err;
  }
}

/**
 * The Chapters list drawn again after typing in the book, which NEO does 1.2 s later. The browser
 * ends its undo step whenever a node leaves the document, wherever it stood: a word typed as the
 * list is drawn takes two undos, so a test that counts on one waits for the list first.
 */
export const chaptersDrawn = (page) => page.waitForFunction(() => {
  const words = document.querySelector('#chapters .chapter-body').textContent.split(/\s+/).filter(Boolean).length;
  return document.querySelector('#nav-list .n-words').textContent === String(words);
});

/** The caret put in the column's page at `at` (after, start or end) of `words`, as a click there would. */
export const caretAt = (page, words, at = 'after') => page.evaluate(({ words, at }) => {
  const body = document.querySelector('.hoard-wiki-page');
  const p = [...body.querySelectorAll(':scope > p')].find((el) => el.textContent.includes(words));
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  body.focus();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const i = node.textContent.indexOf(words);
    if (i === -1) continue;
    getSelection().collapse(node, at === 'start' ? 0 : at === 'end' ? node.textContent.length : i + words.length);
    return;
  }
  throw new Error(`no words ${words} in the page column`);
}, { words, at });

/** `words` selected in the column's page, as a writer's drag would. */
export const selectIn = (page, words) => page.evaluate((words) => {
  const body = document.querySelector('.hoard-wiki-page');
  const p = [...body.querySelectorAll(':scope > p')].find((el) => el.textContent.includes(words));
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const i = node.textContent.indexOf(words);
    if (i === -1) continue;
    body.focus();
    getSelection().setBaseAndExtent(node, i, node, i + words.length);
    return;
  }
  throw new Error(`no words ${words} in the page column`);
}, words);

/** The column's blocks as [class, id, text, alias]. */
export const shownBlocks = (page) => page.evaluate(() => [...document.querySelectorAll('.hoard-wiki-page > p')].map((p) => [
  [...p.classList].filter((c) => c !== 'hoard-wiki-line').join(' '), p.dataset.block ?? '', p.textContent, p.dataset.alias ?? '']));

/** A page's blocks as [class, id, text, alias] from its saved bytes. */
export const blocksOf = (html) => [...html.matchAll(/<p([^>]*)>([\s\S]*?)<\/p>/g)].map((m) => [
  (m[1].match(/class="([^"]*)"/) ?? [])[1] ?? '', (m[1].match(/data-block="([^"]*)"/) ?? [])[1] ?? '',
  m[2].replace(/<[^>]*>/g, '').replace(/&amp;/g, '&'), (m[1].match(/data-alias="([^"]*)"/) ?? [])[1] ?? '',
]);

export const paneAlert = '.hoard-pane-marks .hoard-alert';
/** Words a page's file does not have, kept with it until they are removed. */
export const keptWords = '.hoard-note-beside [role=textbox]';
export const PAGE = '.hoard-wiki-page';
export const LINES = '.hoard-wiki-page > p';

/** An ordinary HTML note's text, in the editor it opens in. */
export const NOTE = '.hoard-note-editor .cm-content';
/** Its lines, and each cell of a table in it. The first heading is not one where it only says the title. */
export const NOTE_LINES = '.hoard-note-editor :is(.cm-line, :is(.hne-block, .hne-table) :is(td, th))';

/** Where the words of a note are on the screen, from their first letter to their last. */
export const wordsAt = (page, words) => page.evaluate(({ words, NOTE }) => {
  const shown = [...document.querySelectorAll(NOTE)].find((el) => el.getBoundingClientRect().height);
  for (const line of shown.querySelectorAll('.cm-line, .hne-block, .hne-table :is(td, th)')) {
    const nodes = [];
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.parentElement.getClientRects().length) nodes.push(node);
    const from = nodes.map((n) => n.data).join('').indexOf(words);
    if (from === -1) continue;
    const range = document.createRange();
    let at = 0;
    for (const node of nodes) {
      if (from >= at && from < at + node.length) range.setStart(node, from - at);
      if (from + words.length > at && from + words.length <= at + node.length) range.setEnd(node, from + words.length - at);
      at += node.length;
    }
    const rects = [...range.getClientRects()].filter((r) => r.width);
    const [first, last] = [rects[0], rects.at(-1)];
    return { middle: { x: first.left + first.width / 2, y: first.top + first.height / 2 }, from: { x: first.left + 0.5, y: first.top + first.height / 2 }, to: { x: last.right - 0.5, y: last.top + last.height / 2 } };
  }
  throw new Error(`no words ${words} in the note`);
}, { words, NOTE });

/** `words` of a note selected with a drag. */
export async function dragOver(page, words) {
  const { from, to } = await wordsAt(page, words);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 3 });
  await page.mouse.up();
}

/** A click in the middle of `words` of a note, or of what stands on their first line. */
export async function clickOn(page, words) {
  const { middle } = await wordsAt(page, words);
  await page.mouse.click(middle.x, middle.y);
}

/** The words of the note marked under a name, as the screen has them. */
export const marked = (page, name) => page.evaluate((name) => [...CSS.highlights.get(name) ?? []].map(String), name);
