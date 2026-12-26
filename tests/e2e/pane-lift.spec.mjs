import { test, expect } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { caretAt, columnSettled, LINES, pageBeside, pageFile, selectIn } from '../support/pane-page.mjs';

// Rule: an undo in the book that goes past the page column's changes (wiki/page-undo.ts takes
// what the column shows out of the document and puts it back) changes nothing the writer can
// see or was in the middle of there. And the column is one side: an undo asked for anywhere
// in it, on the column itself after a click on one of its buttons too, never reaches the book.

const BOOK = '#chapters .chapter-body';
const LONG = Array.from({ length: 60 }, (_, i) => `<p data-block="b${i}">Line ${i} of the harbour wall.</p>`).join('');

async function beside(run) {
  const at = await pageBeside(LONG, { tracked: false });
  try {
    await run(at);
  } finally {
    await at.fixture.close();
    await rm(at.profile, { recursive: true, force: true });
  }
}
const inBook = async (page) => { await page.locator(`${BOOK} p`).first().click(); await page.keyboard.press('End'); };

/** What the writer sees and has begun in the column. */
const looks = (page) => page.evaluate(() => {
  const box = (which) => { const e = document.querySelector(which); const r = e.getBoundingClientRect(); return { top: r.top, left: r.left, width: r.width, scroll: e.scrollTop }; };
  const typing = (e) => ({ value: e.value, caret: [e.selectionStart, e.selectionEnd], scroll: e.scrollTop, height: e.offsetHeight });
  return {
    column: box('#split-column'), scroller: box('.hoard-col-scroll'), title: box('.hoard-wiki-title'), bar: box('.hoard-col-bar'),
    boxes: [...document.querySelectorAll('#split-column textarea')].map(typing),
    divider: document.querySelector('#split-divider').getAttribute('aria-valuenow'),
    menu: !!document.querySelector('.pop-menu'),
    marks: CSS.highlights.get('hoard-pane-comment')?.size ?? 0,
  };
});

test('an undo after a click on one of the column\'s buttons leaves the book as it is and says why', async () => {
  await beside(async ({ page }) => {
    await inBook(page);
    await page.keyboard.type(' Later');
    // its menu closed again, the keyboard is the column's
    const button = async () => { await page.locator('.hoard-col-actions').click(); await page.keyboard.press('Escape'); };
    await button();
    await expect(page.locator('#split-body')).toBeFocused();
    await page.keyboard.press('Control+z');
    await expect(page.locator('.hoard-pane-marks > .hoard-status')).toContainText('Nothing was undone');
    await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today. Later');
    await expect(page.locator('#split-body')).toBeFocused();
    // the page's own change is still taken back from there
    await caretAt(page, 'Line 3 of the harbour wall.');
    await page.keyboard.type(' Twice.');
    await button();
    await page.keyboard.press('Control+z');
    await expect(page.locator(LINES).nth(3)).toHaveText('Line 3 of the harbour wall.');
  });
});
