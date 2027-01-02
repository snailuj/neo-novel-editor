import { test, expect } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { chaptersDrawn, caretAt, columnSettled, LINES, pageBeside, pageFile, selectIn } from '../support/pane-page.mjs';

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

test('an undo in the book past the column\'s changes leaves the column as it stood', async () => {
  await beside(async ({ page, library }) => {
    // a width of the writer's own
    const grip = await page.locator('#split-divider').boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, 400);
    await page.mouse.down();
    await page.mouse.move(grip.x - 60, 400, { steps: 4 });
    await page.mouse.up();
    await columnSettled(page);

    // a comment on the page, an answer to it and a second comment, both half typed
    await selectIn(page, 'Line 30');
    await page.locator('.hoard-pane-add').click();
    await page.keyboard.type('Which wall?');
    await page.keyboard.press('Control+Enter');
    const reply = page.locator('#split-column .hoard-reply');
    await reply.click();
    await page.keyboard.type('Half an ans');
    await selectIn(page, 'Line 31');
    await page.locator('.hoard-pane-add').click();
    const lines = Array.from({ length: 12 }, (_, i) => `half ${i}`).join('\n');
    await page.locator('#hoard-pane-compose-text').fill(lines);
    await page.keyboard.press('ArrowUp');

    await inBook(page);
    await page.keyboard.type(' Later');
    await caretAt(page, 'Line 29 of the harbour wall.');
    await page.keyboard.type(' Twice.');
    await expect.poll(() => pageFile(library)).toContain('Line 29 of the harbour wall. Twice.');
    await inBook(page);
    await page.evaluate(() => {
      document.querySelector('.hoard-col-scroll').scrollTop = 700;
      window.heard = [];
      for (const name of ['open', 'close', 'resize']) NeoSplit.on(name, () => window.heard.push(name));
      popMenu(300, 300, [{ label: 'One', value: 1 }]);
      document.querySelector('#chapters .chapter-body').focus();
      // each frame the writer could see from here on
      window.frames_ = [];
      const frame = () => {
        const e = document.querySelector('.hoard-wiki-title');
        window.frames_.push(e ? [e.getBoundingClientRect().top, document.querySelector('.hoard-col-scroll').scrollTop].join() : 'gone');
        if (window.frames_.length < 60) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    const was = await looks(page);
    expect(was.scroller.scroll, 'scrolled').toBe(700);
    expect(was.boxes.map((b) => b.value)).toEqual([lines, '', '', 'Half an ans']);
    expect(was.boxes[0].scroll, 'the comment is scrolled').toBeGreaterThan(0);
    expect(was).toMatchObject({ menu: true, marks: 1 });
    await page.evaluate(() => { window.lifted = 0; new MutationObserver((all) => { window.lifted += all.filter((m) => m.removedNodes.length).length; }).observe(document.querySelector('.hoard-col-scroll'), { childList: true }); });

    await page.keyboard.press('Control+z');
    await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today.');
    expect(await page.evaluate(() => window.lifted), 'the undo went past the column').toBe(1);
    await page.waitForFunction(() => window.frames_.length >= 60);
    expect(await looks(page)).toEqual(was);
    expect(await page.evaluate(() => [...new Set(window.frames_)])).toHaveLength(1);
    expect(await page.evaluate(() => window.heard)).toEqual([]);
    await expect(page.locator(BOOK)).toBeFocused();
    // the caret is still where the undo left it in the book
    await page.keyboard.type(' Now');
    await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today. Now');
    expect(pageFile(library)).toContain('Line 29 of the harbour wall. Twice.');
  });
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
    await chaptersDrawn(page);
    await caretAt(page, 'Line 3 of the harbour wall.');
    await page.keyboard.type(' Twice.');
    await button();
    await page.keyboard.press('Control+z');
    await expect(page.locator(LINES).nth(3)).toHaveText('Line 3 of the harbour wall.');
  });
});
