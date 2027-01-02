// Rule: with a page beside the book, neither the page column nor the divider that sizes it lies
// over the book's scrollbar, with the book showing its outline as a list or as cards.
// (The served page: tests/web/scrollbars.)
import { expect, test } from '@playwright/test';
import { launchProfile } from '../support/electron-profile.mjs';
import { caretInBook, columnSettled, followLink, libraryProfile } from '../support/library-pages.mjs';
import { interfaceSize } from '../support/notes-vault.mjs';
import { scrollbarFaults } from '../support/scrollbars.mjs';

const PAGES = { 'wiki/Quay.html': '<p data-block="q1">The quay is stone.</p>' };

// The window's drag strip is the top 28px of it, and lies over the head of the book's scrollbar and
// of a pinned left pane's, column or no column: not this case's.
const DRAG_STRIP = ['#paper-scroll', '#nav-pane'].map((scroller) => ({ scroller, by: '#dragstrip', first: 28 }));

/** A book of chapters enough for its outline to scroll, open with a note beside it. */
async function beside() {
  const { profile } = await libraryProfile(PAGES);
  const fixture = await launchProfile(profile);
  const { app, page } = fixture;
  await page.waitForFunction(() => !!window.hoard && !!library);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await size(app, page, 1440, 900);
  await page.evaluate(async () => {
    Object.assign(library, { features: { cards: true }, coverArtNudged: true });
    const meta = await neo.createBook({ title: 'Synthetic book', author: 'Test author' });
    meta.chapterOrder = Array.from({ length: 60 }, (_, i) => `chapter-${i + 1}`);
    await neo.writeBookMeta(meta.id, meta);
    for (const [i, id] of meta.chapterOrder.entries()) {
      await neo.writeChapter(meta.id, id, i ? '<p>The tide turns at the wall.</p>' : '<p>Meet at the [[Quay]] before the tide turns.</p>');
    }
    library.shelves[0].bookIds.push(meta.id);
    await neo.writeLibrary(library);
    await openBook(meta.id);
  });
  await caretInBook(page, '[[Quay]]');
  await followLink(page);
  await columnSettled(page);
  return fixture;
}

async function size(app, page, width, height) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => { BrowserWindow.getAllWindows()[0].setContentSize(w, h); }, [width, height]);
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
}

const edges = (page) => page.evaluate(() => {
  const box = (id) => document.getElementById(id).getBoundingClientRect();
  return { left: box('paper-scroll').left, right: box('paper-scroll').right, column: box('split-column').left, nav: box('nav-pane').right };
});

const pinNav = (page, on) => page.evaluate((on) => {
  pinPane('nav', on);
  document.getElementById('nav-pane').classList.toggle('open', on);
}, on);

test('with the outline beside a page, as a list and as cards, the book keeps its scrollbar', async () => {
  const { app, page, close } = await beside();
  const view = page.locator('#editor-view');
  try {
    await page.evaluate(() => switchTab('outline'));
    for (const as of ['list', 'cards']) {
      await page.locator(`#outline-views button[data-view=${as}]`).click();
      for (const [width, height, zoom, nav] of [[1440, 900, 1], [960, 700, 1], [1440, 900, 0.9], [1440, 900, 1.5], [1440, 900, 1, true]]) {
        const at = `${as} at ${width}x${height} at ${zoom}${nav ? ', the left pane pinned' : ''}`;
        await size(app, page, width, height);
        await interfaceSize(page, zoom);
        await pinNav(page, !!nav);
        await expect(view, at).toHaveClass(/split-open/);
        await expect(view, at).not.toHaveClass(/split-overlay/);
        await (as === 'cards' ? expect(view, at).toHaveClass(/board-on/) : expect(view, at).not.toHaveClass(/board-on/));
        await expect.poll(() => scrollbarFaults(page, ['#paper-scroll'], DRAG_STRIP), at).toEqual([]);
        if (as !== 'cards') continue;
        // the cards run up to where the divider's reach begins, 12px at that size before the column,
        // and start where they did: at the window's edge, or at the pane docked there
        await expect.poll(async () => { const e = await edges(page); return Math.round(e.column - e.right); }, at).toBe(Math.round(12 * zoom));
        const e = await edges(page);
        expect(e.left, at).toBeCloseTo(nav ? e.nav : 0, 0);
        if (nav) expect(e.nav, at).toBeGreaterThan(200);
      }
    }

    // over the book, and with no column, the cards have the whole width
    await pinNav(page, false);
    await interfaceSize(page, 1);
    await size(app, page, 900, 800);
    await expect(view).toHaveClass(/split-overlay/);
    await expect.poll(async () => (await edges(page)).right).toBe(900);
    await size(app, page, 1440, 900);
    await expect(view).not.toHaveClass(/split-overlay/);
    await page.evaluate(() => NeoSplit.close());
    await expect(view).not.toHaveClass(/split-open/);
    await expect.poll(async () => (await edges(page)).right).toBe(1440);
  } finally {
    await close();
  }
});
