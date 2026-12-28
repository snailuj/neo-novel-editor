import { test, expect } from '@playwright/test';
import { launchProfile, seedBook } from '../support/electron-profile.mjs';
import { caretInBook, columnSettled, fileOf, followLink, inManuscript, libraryProfile, pagesTab, rowOf } from '../support/library-pages.mjs';

// The stored page in the host's page column (split-view-design.md, "The page column"), and the
// Pages tab of the left pane that lists the pages to open there. Each spec names its rule.

const PAGES = {
  'wiki/Places/Coast/Harbour.html': '<p data-block="h1">The harbour faces east, below [[Gull]].</p>',
  'wiki/Places/Coast/Tide Tables.html': '<p data-block="t1">High water at noon.</p>',
  'wiki/People/Gull.html': '<p data-block="g1">Gull rows out at dawn.</p>',
  'sources/Kraken.html': '<p data-block="k1">Bones on the bar.</p>',
};

const middleOf = (page, words) => page.evaluate((words) => {
  const p = [...document.querySelectorAll('#chapters .chapter-body p')].find((el) => el.textContent.includes(words));
  const range = document.createRange();
  const at = p.textContent.indexOf(words);
  range.setStart(p.firstChild, at + 2);
  range.setEnd(p.firstChild, at + words.length - 2);
  const box = range.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}, words);

async function started() {
  const { profile, library } = await libraryProfile(PAGES);
  const fixture = await launchProfile(profile);
  await fixture.page.waitForFunction(() => !!window.hoard);
  const novel = await seedBook(fixture.page, '<p>Meet at the [[Harbour]] with [[Gull]] before the tide turns.</p>');
  return { ...fixture, library, novel };
}

// Rule: opening a page from any entry point shows it in the column and leaves the book's caret
// where it was: Follow Link and Ctrl+click keep the keyboard in the book, a Pages row keeps it
// on the row and the tree as it was, and nothing shows in the right-hand pane.
test('a page opened from Follow Link, Ctrl+click or a Pages row shows in the column, the book\'s caret where it was', async () => {
  const { page, close, novel } = await started();
  try {
    const column = page.locator('#split-column');
    await expect(page.locator('#editor-view')).not.toHaveClass(/\bsplit-open\b/);

    await caretInBook(page, '[[Harbour]]');
    const before = await page.evaluate(() => captureCaret());
    await followLink(page);
    await columnSettled(page);
    await expect(column.locator('.hoard-wiki-title')).toHaveText('Harbour');
    await expect(column.locator('.hoard-wiki-line')).toHaveText(['The harbour faces east, below [[Gull]].']);
    await expect(column.locator('.hoard-crumb')).toHaveText(['Wiki', 'Places', 'Coast']);
    await expect(column).toBeVisible();
    expect(await page.evaluate(() => [book.id, captureCaret()])).toEqual([novel, before]);
    expect(await inManuscript(page)).toBe(true);
    await expect(page.locator('#side-pane .hoard-wiki-title')).toHaveCount(0);

    const { x, y } = await middleOf(page, '[[Gull]]');
    await page.keyboard.down('Control');
    await page.mouse.click(x, y);
    await page.keyboard.up('Control');
    await expect(column.locator('.hoard-wiki-title')).toHaveText('Gull');
    expect(await inManuscript(page)).toBe(true);
    const clicked = await page.evaluate(() => captureCaret());

    // the tree unfolds to the page shown; a row opens its page, from the keyboard with the focus
    // left on the row, by the pointer with nothing focused (NEO's panes leave none after a click)
    const tree = await pagesTab(page);
    const row = rowOf(tree);
    await expect(row('Gull')).toHaveAttribute('aria-current', 'page');
    await row('Tide Tables').focus();
    await page.keyboard.press('Enter');
    await expect(column.locator('.hoard-wiki-title')).toHaveText('Tide Tables');
    await expect(row('Tide Tables')).toBeFocused();
    await expect(row('Tide Tables')).toHaveAttribute('aria-current', 'page');
    await expect(tree.locator('[aria-current]')).toHaveCount(1);
    await row('Harbour').click();
    await expect(column.locator('.hoard-wiki-title')).toHaveText('Harbour');
    expect(await page.evaluate(() => !!document.activeElement.closest('#split-column'))).toBe(false);
    expect(await page.evaluate(() => [book.id, captureCaret()])).toEqual([novel, clicked]);
    expect(await page.evaluate(() => window.hoard.wiki.pane.currentPage())).toBe('wiki/Places/Coast/Harbour.html');
  } finally {
    await close();
  }
});

// Rule: closing the column and reopening it with Ctrl+\ shows the last page: Close hands the
// keyboard back to the book, and the shortcut brings the same page and its trail back; with
// no page yet, it opens on what to do, and Show Pages opens the Pages tab.
test('closing the column and opening it again with Ctrl+\\ shows the last page', async () => {
  const { page, close } = await started();
  try {
    await caretInBook(page);
    await page.keyboard.press('Control+Backslash');
    const empty = await columnSettled(page);
    await expect(empty.locator('.hoard-wiki-empty')).toContainText('No page open. Pick one under Pages in the left pane');
    expect(await inManuscript(page)).toBe(true);
    await empty.getByRole('button', { name: 'Show Pages' }).click();
    await expect(page.locator('#nav-tabs [role="tab"]', { hasText: 'Pages' })).toHaveAttribute('aria-selected', 'true');
    await expect(rowOf(page.locator('#nav-pane .hoard-tree'))('Wiki')).toBeFocused();
    await caretInBook(page);
    await page.keyboard.press('Control+Backslash');
    await expect(page.locator('#editor-view')).not.toHaveClass(/\bsplit-open\b/);

    await page.evaluate(() => window.hoard.wiki.pane.open('wiki/People/Gull.html'));
    await page.evaluate(() => window.hoard.wiki.pane.open('wiki/Places/Coast/Harbour.html'));
    const column = await columnSettled(page);
    await expect(column.locator('.hoard-wiki-title')).toHaveText('Harbour');
    await column.getByRole('button', { name: 'Close page column' }).click();
    await expect(page.locator('#editor-view')).not.toHaveClass(/\bsplit-open\b/);
    await expect.poll(() => inManuscript(page)).toBe(true);

    await page.keyboard.press('Control+Backslash');
    await columnSettled(page);
    await expect(column.locator('.hoard-wiki-title')).toHaveText('Harbour');
    await expect(column.locator('.hoard-wiki-line')).toHaveText(['The harbour faces east, below [[Gull]].']);
    expect(await inManuscript(page)).toBe(true);
    await column.getByRole('button', { name: 'Back to Gull' }).click();
    await expect(column.locator('.hoard-wiki-title')).toHaveText('Gull');
  } finally {
    await close();
  }
});

// Rule: renaming the open page from F2 in the column, from the page menu or from a row's menu
// in Pages renames its file, and the column's title and its Back and Forward trail follow.
test('renaming the open page from F2, the page menu or the tree updates the column title and the trail', async () => {
  const { page, close, library } = await started();
  try {
    await page.evaluate(() => window.hoard.wiki.pane.open('wiki/People/Gull.html'));
    await page.evaluate(() => window.hoard.wiki.pane.open('wiki/Places/Coast/Harbour.html'));
    const column = await columnSettled(page);
    const title = column.locator('.hoard-wiki-title');
    await expect(title).toHaveText('Harbour');

    // F2 in the column: the field opens under the page's row in Pages, with the focus in it
    await title.focus();
    await page.keyboard.press('F2');
    const tree = page.locator('#nav-pane .hoard-tree');
    const field = tree.getByLabel('New title for “Harbour”');
    await expect(field).toBeFocused();
    await field.fill('Quay');
    await field.press('Enter');
    await expect(title).toHaveText('Quay');
    expect(fileOf(library, 'wiki/Places/Coast/Quay.html')).toBe(PAGES['wiki/Places/Coast/Harbour.html']);
    await column.getByRole('button', { name: 'Back to Gull' }).click();
    await expect(title).toHaveText('Gull');
    await expect(column.getByRole('button', { name: 'Forward to Quay' })).toBeEnabled();

    // the page menu
    await column.getByRole('button', { name: 'Page actions' }).click();
    await page.locator('.pop-menu').getByRole('menuitem', { name: 'Rename page…' }).click();
    const gull = tree.getByLabel('New title for “Gull”');
    await expect(gull).toBeFocused();
    await gull.fill('Tern');
    await gull.press('Enter');
    await expect(title).toHaveText('Tern');
    expect(await page.evaluate(() => window.hoard.wiki.pane.currentPage())).toBe('wiki/People/Tern.html');

    // a row's own menu in Pages, on a page of the trail that is not shown
    const pages = await pagesTab(page);
    await rowOf(pages)('Quay').click({ button: 'right' });
    await page.locator('.pop-menu').getByRole('menuitem', { name: 'Rename page…' }).click();
    const quay = pages.getByLabel('New title for “Quay”');
    await quay.fill('Pier');
    await quay.press('Enter');
    await expect(rowOf(pages)('Pier')).toBeVisible();
    await expect(title).toHaveText('Tern');
    await column.getByRole('button', { name: 'Forward to Pier' }).click();
    await expect(title).toHaveText('Pier');
    await expect(column.getByRole('button', { name: 'Back to Tern' })).toBeEnabled();
  } finally {
    await close();
  }
});

const sized = async (app, page, width) => {
  await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 800), width);
  await page.waitForFunction((width) => innerWidth === width, width);
};

// Waits until the column, the book and the panes have stopped sliding.
const still = (page) => page.waitForFunction(() => ['split-column', 'paper-scroll', 'nav-pane', 'side-pane']
  .every((id) => document.getElementById(id).getAnimations().length === 0));

// The boxes the Find bar and the column are judged by, and every control of either that the
// pointer cannot reach at its middle or near one of its corners.
const findAndColumn = (page) => page.evaluate(() => {
  const box = (sel) => {
    const { left, right, top, bottom } = document.querySelector(sel).getBoundingClientRect();
    return { left, right, top, bottom };
  };
  const unreachable = (sel) => [...document.querySelectorAll(sel)].filter((el) => el.getClientRects().length).filter((el) => {
    const r = el.getBoundingClientRect();
    const xs = [r.left + 3, r.left + r.width / 2, r.right - 3];
    const ys = [r.top + 3, r.top + r.height / 2, r.bottom - 3];
    return xs.some((x) => ys.some((y) => !el.contains(document.elementFromPoint(x, y))));
  }).map((el) => el.id || el.getAttribute('aria-label') || el.textContent);
  // the first folders of the trail, which go where the toolbar has no room for them all
  const gone = [...document.querySelectorAll('.hoard-crumb')].filter((el) => el.getBoundingClientRect().left < box('.hoard-crumbs').left).map((el) => el.textContent);
  return {
    find: box('#searchbar'), column: box('#split-column'), divider: box('#split-divider'), toolbar: box('.hoard-col-bar'),
    nav: box('#nav-pane'),
    overlay: document.querySelector('#editor-view').classList.contains('split-overlay'),
    findCovered: unreachable('#searchbar input, #searchbar button'),
    columnCovered: unreachable('.hoard-col-bar button').filter((name) => !gone.includes(name)),
    // one row: no control of the bar starts below another's end
    rows: [...document.querySelectorAll('#searchbar input, #searchbar button')].map((el) => el.getBoundingClientRect())
      .some((a, _, all) => all.some((b) => a.top >= b.bottom)) ? 'wrapped' : 'one',
    toolbarButtons: document.querySelectorAll('.hoard-col-bar button').length,
  };
});

const clickAt = async (page, locator) => {
  const r = await locator.boundingBox();
  await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
};

// Rule: the Find bar is the book's. Beside the column it lies over the book's side and covers
// nothing of the column; over an overlaid column it leaves the column's toolbar free.
test('the Find bar covers nothing in a docked column, nor the toolbar of one laid over the book', async () => {
  const { app, page, close } = await started();
  try {
    for (const id of ['wiki/People/Gull.html', 'wiki/Places/Coast/Harbour.html']) await page.evaluate((id) => window.hoard.wiki.pane.open(id), id);
    const title = page.locator('#split-column .hoard-wiki-title');
    await expect(title).toHaveText('Harbour');
    const cases = [
      { width: 1440, zoom: 1, nav: false, overlay: false },
      { width: 1440, zoom: 1, nav: true, overlay: false },
      { width: 1600, zoom: 1.5, nav: true, overlay: false },
      { width: 1024, zoom: 1, nav: false, overlay: false },
      // the narrowest the book's side gets beside the column
      { width: 960, zoom: 1, nav: false, overlay: false },
      { width: 1024, zoom: 1.5, nav: false, overlay: true },
      { width: 800, zoom: 1, nav: false, overlay: true },
    ];
    for (const c of cases) {
      const label = `${c.width} wide, interface ${c.zoom}, left pane ${c.nav ? 'pinned' : 'floating'}`;
      await sized(app, page, c.width);
      await page.evaluate(({ zoom, nav }) => {
        document.documentElement.style.setProperty('--ui-zoom', String(zoom));
        pinPane('nav', nav);
        document.querySelector('#nav-pane').classList.toggle('open', nav);
        openSearch();
      }, c);
      await columnSettled(page);
      await still(page);
      await page.waitForTimeout(100);
      const m = await findAndColumn(page);
      expect(m.overlay, label).toBe(c.overlay);
      expect(m.toolbarButtons, label).toBeGreaterThanOrEqual(4);
      expect(m.findCovered, `${label}: the Find bar's own controls`).toEqual([]);
      expect(m.columnCovered, `${label}: the column's toolbar`).toEqual([]);
      if (c.overlay) {
        expect(m.find.top, label).toBeGreaterThanOrEqual(m.toolbar.bottom);
      } else {
        // the pane asked for is docked, not floating out of sight
        if (c.nav) expect(m.nav.right, `${label}: the left pane is docked`).toBeGreaterThan(240);
        const bookLeft = c.nav ? m.nav.right : 0;
        expect(m.find.right, `${label}: clear of the column and its divider`).toBeLessThanOrEqual(m.divider.left);
        expect(m.find.left, `${label}: clear of the left pane`).toBeGreaterThanOrEqual(bookLeft);
        expect(Math.abs((m.find.left + m.find.right) / 2 - (bookLeft + m.column.left) / 2), `${label}: centred over the book's side`).toBeLessThanOrEqual(1);
        // at a larger interface the bar is too long for the narrowest sides, and wraps
        if (c.zoom === 1) expect(m.rows, `${label}: the fields give up width before the bar wraps`).toBe('one');
      }

      await clickAt(page, page.locator('.hoard-wiki-back'));
      await expect(title, label).toHaveText('Gull');
      await clickAt(page, page.locator('.hoard-wiki-forward'));
      await expect(title, label).toHaveText('Harbour');
      await clickAt(page, page.locator('.hoard-col-actions'));
      await expect(page.locator('.pop-menu'), label).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('.pop-menu'), label).toHaveCount(0);
      await page.evaluate(() => closeSearch());
    }

    // with no column beside the book the bar stays where it was: in the middle of the window
    await page.evaluate(() => { document.documentElement.style.setProperty('--ui-zoom', '1'); NeoSplit.close(); openSearch(); });
    await sized(app, page, 1440);
    await still(page);
    const bar = await page.locator('#searchbar').boundingBox();
    expect(Math.abs(bar.x + bar.width / 2 - 720)).toBeLessThanOrEqual(1);
    expect(Math.round(bar.y)).toBe(34);
  } finally { await close(); }
});

const activeClass = (page) => page.evaluate(() => document.activeElement.className);

async function tabTo(page, className) {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    if ((await activeClass(page)).includes(className)) return;
  }
  throw new Error(`Tab never reached ${className}`);
}

// Rule: a button of the column clicked with the pointer is not pressed again by the writer's
// next Space or Enter, and the column still has the keyboard; one reached by Tab answers both.
test('Space and Enter do not press a column button again after a click, and do when Tab reached it', async () => {
  const { app, page, close } = await started();
  try {
    await sized(app, page, 1440);
    await caretInBook(page);
    for (const id of ['sources/Kraken.html', 'wiki/Places/Coast/Tide Tables.html', 'wiki/People/Gull.html', 'wiki/Places/Coast/Harbour.html']) {
      await page.evaluate((id) => window.hoard.wiki.pane.open(id), id);
    }
    await columnSettled(page);
    const title = page.locator('#split-column .hoard-wiki-title');
    await expect(title).toHaveText('Harbour');
    const unchanged = async (name) => {
      for (const key of ['Space', 'Enter']) {
        await page.keyboard.press(key);
        await page.waitForTimeout(300);
        await expect(title, `${key} after a click`).toHaveText(name);
        await expect(page.locator('.pop-menu'), `${key} after a click`).toHaveCount(0);
      }
    };

    await clickAt(page, page.locator('.hoard-wiki-back'));
    await expect(title).toHaveText('Gull');
    // the column itself holds the keyboard, and draws no ring for a click
    await expect(page.locator('#split-body')).toBeFocused();
    expect(await page.locator('#split-body').evaluate((el) => el.matches(':focus-visible'))).toBe(false);
    await unchanged('Gull');
    // the keyboard is still the column's: Alt+Left walks on
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(title).toHaveText('Tide Tables');
    await clickAt(page, page.locator('.hoard-wiki-forward'));
    await expect(title).toHaveText('Gull');
    await unchanged('Gull');
    await clickAt(page, page.locator('.hoard-col-actions'));
    await page.keyboard.press('Escape');
    await expect(page.locator('.pop-menu')).toHaveCount(0);
    await unchanged('Gull');
    // and Escape goes back to the book, not out to the shelf
    await clickAt(page, page.locator('.hoard-wiki-forward'));
    await expect(title).toHaveText('Harbour');
    await page.keyboard.press('Escape');
    expect(await inManuscript(page)).toBe(true);
    await expect(page.locator('#editor-view')).toBeVisible();

    // a link clicked in the page: the new page's title takes the keyboard, with no ring
    await clickAt(page, page.locator('.hoard-wiki-page .hoard-wiki-link'));
    await expect(title).toHaveText('Gull');
    await expect(title).toBeFocused();
    expect(await title.evaluate((el) => el.matches(':focus-visible'))).toBe(false);

    await clickAt(page, page.locator('.hoard-col-close'));
    await expect(page.locator('#editor-view')).not.toHaveClass(/\bsplit-open\b/);
    expect(await inManuscript(page)).toBe(true);

    // reached by Tab, a button answers Space and Enter
    await page.evaluate(() => NeoSplit.open());
    await columnSettled(page);
    await page.keyboard.press('F6');
    await tabTo(page, 'hoard-wiki-back');
    await page.keyboard.press('Space');
    await expect(title).toHaveText('Harbour');
    await page.keyboard.press('Enter');
    await expect(title).toHaveText('Gull');
  } finally { await close(); }
});
