import { test, expect } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchProfile } from '../support/electron-profile.mjs';
import { caretAt, keptWords, LINES, PAGE, pageBeside, pageFile, paneAlert, VELL } from '../support/pane-page.mjs';

// Rule: words typed in a wiki page that a save could not write stay with the page until the
// writer removes them, however soon they go somewhere else, and wherever they are then says so.

const OTHER = 'wiki/Other.html';
const THIRD = 'wiki/Third.html';
const LONG = 'wiki/Long.html';
const TEXT = '<p data-block="b1">The harbour of Vell faces west.</p><p data-block="b2">Its keeper rows at dawn.</p>';
const THEIRS = TEXT.replace('rows at dawn.', 'rows at dusk.');
const MINE = 'Its keeper rows at dawn. Twice.';
const KEPT = '.hoard-note-beside';

const open = (page, id) => page.evaluate((at) => window.hoard.wiki.pane.open(at), id);
const title = (page) => page.locator('.hoard-wiki-title');

async function beside(run, more = {}) {
  const extra = { ...more, [OTHER]: '<p data-block="o1">Another page.</p>', [THIRD]: '<p data-block="t1">A third.</p>' };
  const at = await pageBeside(TEXT, { extra, tracked: false });
  try {
    // a page to go back to
    await open(at.page, OTHER);
    await open(at.page, VELL);
    await expect(at.page.locator(PAGE)).toHaveAttribute('contenteditable', 'true');
    await run(at);
  } finally {
    await at.fixture.close();
    await rm(at.profile, { recursive: true, force: true });
  }
}

/** The page's file cannot be put in place, as on a full disk, until it is let go. */
const fullDisk = (fixture, on) => fixture.app.evaluate((_electron, full) => {
  const fs = process.mainModule.require('node:fs');
  globalThis.realRename ??= fs.renameSync;
  const { realRename } = globalThis;
  fs.renameSync = !full ? realRename : (from, to) => {
    if (String(to).endsWith('Vell.html')) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    return realRename(from, to);
  };
}, on);

const REASONS = {
  'the same paragraph changed elsewhere': { stop: ({ library }) => writeFile(path.join(library, ...VELL.split('/')), THEIRS), file: THEIRS },
  'the disk full': { stop: ({ fixture }) => fullDisk(fixture, true), file: TEXT },
};
const WAYS = {
  Back: { go: (page) => page.locator('.hoard-wiki-back').click(), to: 'Other' },
  'another page picked': { go: (page) => open(page, THIRD), to: 'Third' },
};

for (const [reason, { stop, file }] of Object.entries(REASONS)) {
  for (const [way, { go, to }] of Object.entries(WAYS)) {
    test(`with ${reason}, words typed just before ${way} are kept with their page`, async () => {
      await beside(async (at) => {
        const { page, library } = at;
        await stop(at);
        await caretAt(page, 'dawn.');
        await page.keyboard.type(' Twice.');
        await go(page);
        await expect(title(page)).toHaveText(to);
        await expect(page.locator(paneAlert)).toContainText('Your change to “Vell” was not saved');
        await expect(page.locator(paneAlert)).toContainText(MINE);
        await expect(page.locator(KEPT)).toBeHidden();
        // and on past the page that says so
        await open(page, to === 'Other' ? THIRD : OTHER);
        await expect(page.locator(paneAlert)).toHaveText('');
        expect(pageFile(library)).toBe(file);

        await open(page, VELL);
        await expect(page.locator(keptWords)).toHaveText(MINE);
        await expect(page.locator(KEPT)).toContainText('could not be saved');
        await page.getByRole('button', { name: 'Remove these words' }).click();
        await page.getByRole('button', { name: 'Remove them for good' }).click();
        await expect(page.locator(KEPT)).toBeHidden();
        await expect(page.locator(PAGE)).toBeFocused();
        await open(page, OTHER);
        await open(page, VELL);
        await expect(page.locator(LINES)).toHaveCount(2);
        await expect(page.locator(KEPT)).toBeHidden();
      });
    });
  }
}

test('words a clash kept out stand with the page at once, and stay past the next thing said there', async () => {
  await beside(async (at) => {
    const { page } = at;
    await REASONS['the same paragraph changed elsewhere'].stop(at);
    await caretAt(page, 'dawn.');
    await page.keyboard.type(' Twice.');
    await expect(page.locator(keptWords)).toHaveText(MINE);
    await expect(page.locator(paneAlert)).toContainText('was not saved');
    await expect(page.locator(LINES).nth(1)).toHaveText('Its keeper rows at dusk.');
    await caretAt(page, 'dusk.');
    await page.keyboard.type(' Once.');
    await expect.poll(() => pageFile(at.library)).toBe(THEIRS.replace('dusk.', 'dusk. Once.'));
    await expect(page.locator(keptWords)).toHaveText(MINE);
  });
});

test('words a full disk kept out stay in the page to be saved again, and leave with nothing lost', async () => {
  await beside(async ({ fixture, page, library }) => {
    await fullDisk(fixture, true);
    await caretAt(page, 'dawn.');
    await page.keyboard.type(' Twice.');
    await expect(page.locator(paneAlert)).toContainText('was not saved');
    await expect(page.locator(LINES).nth(1)).toHaveText(MINE);
    await expect(page.locator(KEPT)).toBeHidden();
    // long after the save, with nothing typed since
    await open(page, OTHER);
    await expect(page.locator(paneAlert)).toContainText('Your change to “Vell” was not saved');
    await open(page, VELL);
    await expect(page.locator(keptWords)).toHaveText(MINE);

    // with room again, what is still in the page is saved on the way out
    await caretAt(page, 'west.');
    await page.keyboard.type(' Always.');
    await expect(page.locator(paneAlert)).toContainText('was not saved');
    await fullDisk(fixture, false);
    await open(page, OTHER);
    expect(pageFile(library)).toBe(TEXT.replace('west.', 'west. Always.'));
    await expect(page.locator(paneAlert)).toHaveText('');
  });
});

test('words still in the page when NEO quits are there when it is next opened', async () => {
  await beside(async (at) => {
    const { page } = at;
    await fullDisk(at.fixture, true);
    await caretAt(page, 'dawn.');
    await page.keyboard.type(' Twice.');
    await expect(page.locator(paneAlert)).toContainText('was not saved');
    await at.fixture.close({ remove: false });
    at.fixture = await launchProfile(at.profile);
    const again = at.fixture.page;
    await again.waitForFunction(() => !!window.hoard);
    await open(again, VELL);
    await expect(again.locator(keptWords)).toHaveText(MINE);
  });
});

test('words for a page that has gone are quoted in full', async () => {
  await beside(async ({ page, library }) => {
    await rm(path.join(library, ...VELL.split('/')));
    await caretAt(page, 'dawn.');
    await page.keyboard.type(' Twice.');
    await expect(page.locator(paneAlert)).toContainText('no longer there');
    await expect(page.locator(paneAlert)).toBeVisible();
    await expect(page.locator(paneAlert)).toContainText(MINE);
  });
});

test('the line being typed stays where it is when its words are kept above the page', async () => {
  const lines = (theirs) => Array.from({ length: 40 }, (_, i) => `<p data-block="l${i}">${i === 36 ? theirs : ''}Line ${i} of the long page, with words enough.</p>`).join('');
  await beside(async ({ page, library }) => {
    await open(page, LONG);
    const line = page.locator(LINES).nth(36);
    await line.scrollIntoViewIfNeeded();
    await line.click();
    await page.keyboard.press('End');
    const top = async () => Math.round((await line.boundingBox()).y);
    const was = await top();
    await writeFile(path.join(library, ...LONG.split('/')), lines('Theirs. '));
    await page.keyboard.type(' Mine.');
    await expect(page.locator(keptWords)).toHaveText('Line 36 of the long page, with words enough. Mine.');
    await expect(line).toHaveText('Theirs. Line 36 of the long page, with words enough.');
    await page.waitForTimeout(300);
    expect(Math.abs(await top() - was)).toBeLessThan(40);
    await expect(page.locator(PAGE)).toBeFocused();

    // come back to, the page shows the box
    await open(page, OTHER);
    await open(page, LONG);
    await expect(page.getByRole('button', { name: 'Remove these words' })).toBeInViewport();
  }, { [LONG]: lines('') });
});
