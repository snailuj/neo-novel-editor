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
        await expect(page.locator(KEPT)).toContainText('NEO cannot find it in the page\'s file');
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

test('words above a page stay as the writer comes and goes, and are let go once they are in the page after all', async () => {
  await beside(async (at) => {
    const { page, library } = at;
    await REASONS['the same paragraph changed elsewhere'].stop(at);
    await caretAt(page, 'dawn.');
    await page.keyboard.type(' Twice.');
    for (let i = 0; i < 2; i++) {
      await expect(page.locator(keptWords)).toHaveText(MINE);
      await open(page, OTHER);
      await expect(page.locator(KEPT)).toBeHidden();
      await open(page, VELL);
    }
    await expect(page.locator(PAGE)).toHaveAttribute('contenteditable', 'true');
    await caretAt(page, 'dusk.');
    await page.keyboard.press('Enter');
    await page.keyboard.type(MINE);
    await expect.poll(() => pageFile(library)).toContain(MINE);
    await expect(page.locator(KEPT)).toBeHidden();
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

// Rule: every line the writer added or changed that the file did not get is kept, however many like it
// the page has, and none is kept that the file did get.
const TWINS = '<p data-block="b1">The harbour.</p><p data-block="b2">* * *</p><p data-block="b3">Its keeper rows.</p>';
const LINES_KEPT = ['Its keeper rows. Kelp.', '* * *', 'The harbour.', '* * *'];
const typeTwins = async (page) => {
  await caretAt(page, 'rows.');
  await page.keyboard.type(' Kelp.');
  for (const line of LINES_KEPT.slice(1)) {
    await page.keyboard.press('Enter');
    await page.keyboard.type(line);
  }
};
const words = (page) => page.locator(keptWords).evaluate((el) => el.textContent.split('\n').filter(Boolean));
const quitNow = async (fixture) => {
  const gone = fixture.app.waitForEvent('close');
  await fixture.app.evaluate(({ app }) => { setImmediate(() => app.quit()); });
  await gone;
};
const TOLD = {
  'on the page': async ({ page }) => { await expect(page.locator(paneAlert)).toContainText('was not saved'); return page; },
  'after Back': async ({ page }) => { await page.locator('.hoard-wiki-back').click(); await expect(title(page)).toHaveText('Other'); await expect(page.locator(paneAlert)).toContainText(LINES_KEPT.map((w) => `“${w}”`).join(' ')); return page; },
  'after a quit': async (at) => {
    await quitNow(at.fixture);
    at.fixture = await launchProfile(at.profile);
    await at.fixture.page.waitForFunction(() => !!window.hoard);
    await at.fixture.page.evaluate(async () => { await openBook((await neo.readLibrary()).shelves[0].bookIds[0]); });
    return at.fixture.page;
  },
};
const TWIN_STOPS = {
  'the changed line changed elsewhere': { stop: ({ library }) => writeFile(path.join(library, ...VELL.split('/')), TWINS.replace('keeper', 'old keeper')), file: TWINS.replace('keeper', 'old keeper') },
  'the disk full': { stop: ({ fixture }) => fullDisk(fixture, true), file: TWINS },
};
for (const [reason, { stop, file }] of Object.entries(TWIN_STOPS)) {
  for (const [when, told] of Object.entries(TOLD)) {
    test(`with ${reason}, lines that read as others on the page are all kept, ${when}`, async () => {
      await beside(async (at) => {
        await writeFile(path.join(at.library, ...VELL.split('/')), TWINS);
        await open(at.page, OTHER);
        await open(at.page, VELL);
        await expect(at.page.locator(LINES)).toHaveCount(3);
        await expect(at.page.locator(PAGE)).toHaveAttribute('contenteditable', 'true');
        await stop(at);
        await typeTwins(at.page);
        const page = await told(at);
        expect(pageFile(at.library)).toBe(file);
        await open(page, OTHER);
        await open(page, VELL);
        await expect(page.locator(KEPT)).toBeVisible();
        expect(await words(page)).toEqual(LINES_KEPT);
        // and again, no more of them
        await open(page, OTHER);
        await open(page, VELL);
        expect(await words(page)).toEqual(LINES_KEPT);
      });
    });
  }
}

test('of lines typed one after another, those the file got are not kept, though one refused reads the same', async () => {
  await beside(async ({ fixture, page, library }) => {
    await caretAt(page, 'dawn.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('* * *');
    await expect.poll(() => pageFile(library)).toContain('* * *');
    const got = pageFile(library);
    await fullDisk(fixture, true);
    await page.keyboard.press('Enter');
    await page.keyboard.type('Rope.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('* * *');
    await open(page, OTHER);
    await open(page, VELL);
    expect(await words(page)).toEqual(['Rope.', '* * *']);
    expect(pageFile(library)).toBe(got);
  });
});

for (const [since, taken] of Object.entries({ 'has them': false, 'had them, though another device took them out again': true })) {
  test(`words the next page was slow to take over from are not kept once the file ${since}`, async () => {
    await beside(async ({ fixture, page, library }) => {
      await fullDisk(fixture, true);
      await caretAt(page, 'dawn.');
      await page.keyboard.type(' Twice.');
      // refused as the next page is asked for, which is slow to come
      await fixture.app.evaluate(({ ipcMain }) => {
        const handlers = ipcMain._invokeHandlers;
        const real = handlers.get('plugin:invoke');
        handlers.set('plugin:invoke', async (e, id, channel, payload) => {
          if (channel === 'pages.read') await new Promise((resolve) => { setTimeout(resolve, 1500); });
          return real(e, id, channel, payload);
        });
      });
      const opened = open(page, OTHER);
      await page.waitForTimeout(400);
      await fullDisk(fixture, false);
      await page.keyboard.type(' Thrice.');
      await opened;
      await expect(title(page)).toHaveText('Other');
      expect(pageFile(library)).toBe(TEXT.replace('dawn.', 'dawn. Twice. Thrice.'));
      if (taken) await writeFile(path.join(library, ...VELL.split('/')), TEXT);
      await open(page, VELL);
      await expect(page.locator(LINES).nth(1)).toHaveText(`Its keeper rows at dawn.${taken ? '' : ' Twice. Thrice.'}`);
      await expect(page.locator(KEPT)).toBeHidden();
    });
  });
}
