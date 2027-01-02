// Rule: in a desktop browser the pointer reaches every pixel of every scrollbar the served page
// shows. (The desktop app: tests/e2e/scrollbars.) The first tests are of the check itself, on boxes
// of their own, for it must report what lies over a scrollbar and pass what does not.
import { expect, test } from '@playwright/test';
import { chromium } from 'playwright';
import { NOTES_SCREENS, mouseOnEdge, rightly, scrollbarFaults, showNotesScreen, toStart } from '../support/scrollbars.mjs';
import { note, vault } from './support.mjs';

// a headless browser hides its scrollbars unless it is told not to
const SCROLLBARS = { ignoreDefaultArgs: ['--hide-scrollbars'] };

const BOXES = `<style>
  body { margin: 0 } ::-webkit-scrollbar { width: 12px; height: 12px } ::-webkit-scrollbar-thumb { background: grey }
  .box { position: absolute; overflow: auto; width: 100px; height: 100px; top: 20px; border: 3px solid black }
  .box > div { width: 40px; height: 400px }
  #right { left: 20px } #left { left: 160px; direction: rtl } #bottom { left: 300px } #bottom > div { width: 400px; height: 20px }
  #flat { left: 440px } #flat > div { height: 20px }
  #zoomed { zoom: 1.5; left: 400px; top: 200px }
  .over { position: absolute; z-index: 1 }
</style>
<div class="box" id="right"><div></div></div><div class="box" id="left"><div></div></div>
<div class="box" id="bottom"><div></div></div><div class="box" id="flat"><div></div></div>
<div class="box" id="zoomed"><div></div></div>`;
const ALL = ['#right', '#left', '#bottom', '#zoomed'];

async function onBoxes(run, launch = SCROLLBARS) {
  const browser = await chromium.launch(launch);
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(`<!doctype html>${BOXES}`);
    await run(page);
  } finally {
    await browser.close();
  }
}
/** Something 2px over the inner or outer end of a scrollbar's width, part of the way along it. */
const lay = (page, id, side) => page.evaluate(([id, side]) => {
  const box = document.getElementById(id);
  const r = box.getBoundingClientRect();
  const zoom = box.currentCSSZoom;
  const [border, bar] = [3 * zoom, 12 * zoom];
  const over = document.body.appendChild(document.createElement('div'));
  over.className = 'over';
  over.id = `over-${id}`;
  const at = {
    right: { left: r.right - border - 2, top: r.top + 40, width: 20, height: 9 },
    rightInner: { left: r.right - border - bar - 18, top: r.top + 40, width: 20, height: 9 },
    left: { left: r.left + border - 18, top: r.top + 40, width: 20, height: 9 },
    bottom: { left: r.left + 40, top: r.bottom - border - bar - 7, width: 9, height: 9 },
  }[side];
  for (const [key, value] of Object.entries(at)) over.style[key] = `${value}px`;
}, [id, side]);

test('a scrollbar left clear is passed, on the right, the left or below, and at any size it is drawn', async () => {
  await onBoxes(async (page) => {
    expect(await scrollbarFaults(page, ALL)).toEqual([]);
  });
});

test('what lies over any side of a scrollbar, by 2px of its width, is reported with its name', async () => {
  await onBoxes(async (page) => {
    for (const [id, side] of [['right', 'right'], ['left', 'left'], ['bottom', 'bottom'], ['zoomed', 'rightInner']]) await lay(page, id, side);
    expect(await scrollbarFaults(page, ALL)).toEqual([
      '#right: the right scrollbar is covered by #over-right',
      '#left: the left scrollbar is covered by #over-left',
      '#bottom: the bottom scrollbar is covered by #over-bottom',
      '#zoomed: the right scrollbar is covered by #over-zoomed',
    ]);
  });
});

test('a scroller with nothing to scroll, or with its scrollbar hidden, is said to have none', async () => {
  await onBoxes(async (page) => {
    expect(await scrollbarFaults(page, ['#flat'])).toEqual(['#flat: no scrollbar to look at']);
  });
  // as Chromium starts for a test unless told otherwise
  await onBoxes(async (page) => {
    await page.addStyleTag({ content: '::-webkit-scrollbar { display: none }' });
    expect(await scrollbarFaults(page, ['#right'])).toEqual(['#right: no scrollbar to look at']);
  }, {});
});

test('what is behind a modal dialog, or cut off by an outer box, is not counted', async () => {
  await onBoxes(async (page) => {
    await page.evaluate(() => {
      // the lower half of a scroller is out of its frame's sight, with something else there
      document.body.insertAdjacentHTML('beforeend', `<div style="position: absolute; top: 300px; left: 20px; width: 106px; height: 50px; overflow: hidden">
        <div class="box" id="cut" style="top: 0"><div></div></div></div><div class="over" style="top: 352px; left: 20px; width: 106px; height: 60px"></div>`);
    });
    expect(await scrollbarFaults(page, ['#cut'])).toEqual([]);
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div class="modal-backdrop" style="position: fixed; inset: 0; z-index: 9"></div>'));
    expect(await scrollbarFaults(page, ['#right'])).toEqual(['#right: no scrollbar to look at']);
    expect(await scrollbarFaults(page)).toEqual([]);
  });
});

test('a box flush against a scrollbar, at a part of a pixel, is not said to cover it', async () => {
  await onBoxes(async (page) => {
    // the bar runs from 112.2 to 124.2 across and down to 519.6, and each box beside it only touches it
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', `
      <div class="box" id="part" style="left: 24.2px; top: 420px; height: 99.6px; border: 0"><div></div></div>
      <div class="over" id="beside" style="left: 90px; top: 440px; width: 22.2px; height: 9px"></div>
      <div class="over" id="under" style="left: 30px; top: 519.6px; width: 100px; height: 9px"></div>`));
    expect(await scrollbarFaults(page, ['#part'])).toEqual([]);
  });
});

test('what a case excuses at the foot of a scrollbar is that thing, over that scroller, and no higher than said', async () => {
  await onBoxes(async (page) => {
    await page.evaluate(() => {
      // something with a part of its own, over the last 20px of the bar
      const { right, bottom } = document.getElementById('right').getBoundingClientRect();
      document.body.insertAdjacentHTML('beforeend', `<div class="over" id="foot" style="left: ${right - 20}px; top: ${bottom - 23}px; width: 30px; height: 20px"><div id="foot-tab" style="height: 100%"></div></div>`);
    });
    const excusing = (scroller, by, last) => scrollbarFaults(page, ['#right'], [{ scroller, by, last }]);
    const covered = ['#right: the right scrollbar is covered by #foot-tab'];
    expect(await excusing('#right', '#foot', 20)).toEqual([]);
    expect(await excusing('#right', '#foot', 12)).toEqual(covered);
    expect(await excusing('#right', '#elsewhere', 20)).toEqual(covered);
    expect(await excusing('#left', '#foot', 20)).toEqual(covered);
  });
});

test('what a case excuses at the head of a scrollbar is no lower than said', async () => {
  await onBoxes(async (page) => {
    await page.evaluate(() => {
      // over the first 20px of the bar
      const { right, top } = document.getElementById('right').getBoundingClientRect();
      document.body.insertAdjacentHTML('beforeend', `<div class="over" id="head" style="left: ${right - 20}px; top: ${top + 3}px; width: 30px; height: 20px"></div>`);
    });
    const excusing = (first) => scrollbarFaults(page, ['#right'], [{ scroller: '#right', by: '#head', first }]);
    expect(await excusing(20)).toEqual([]);
    expect(await excusing(12)).toEqual(['#right: the right scrollbar is covered by #head']);
  });
});

// ---- the served page ----

/** Options > Interface size, as it reaches the page, once the layout has taken it. */
const setSize = (page, size) => page.evaluate(async (size) => {
  document.documentElement.style.setProperty('--ui-zoom', size);
  dispatchEvent(new Event('resize'));
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}, size);

const NOTES = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`lore/Buoy ${i + 1}.html`,
  note(`Buoy ${i + 1}`, `<p>Buoy ${i + 1} marks the shoal, {author="Crispus" date="2026-12-01"++it is said++}.</p>`)]));

test.describe('the served page', () => {
  let v;
  test.beforeAll(async () => { v = await vault(NOTES, undefined, { launch: SCROLLBARS }); });
  test.afterAll(async () => { await v?.close(); });

  async function desk() {
    const { page, errors, context } = await v.phone({ device: 'Desktop Chrome' });
    await page.setViewportSize({ width: 1440, height: 900 });
    const lore = page.locator('#notes-list .hoard-tree-name[data-key="lore"]');
    await expect(lore).toBeVisible();
    if (await lore.getAttribute('aria-expanded') !== 'true') await lore.click();
    return { page, errors, context };
  }

  for (const dir of ['ltr', 'rtl']) {
    test(`${dir}: on Notes, Search and Ripple nothing lies over a scrollbar, and the thumb scrolls while the edge resizes`, async () => {
      const { page, errors, context } = await desk();
      await page.evaluate((dir) => { document.documentElement.dir = dir; }, dir);
      for (const screen of NOTES_SCREENS) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await showNotesScreen(page, screen);
        expect(await scrollbarFaults(page, [screen.scroller]), screen.name).toEqual([]);
        const done = await mouseOnEdge(page, screen.scroller, { rtl: dir === 'rtl' });
        expect(done, screen.name).toEqual(rightly(done));
        // a narrower window, which still has both sides
        await page.setViewportSize({ width: 700, height: 800 });
        expect(await scrollbarFaults(page, [screen.scroller]), `${screen.name}, narrow`).toEqual([]);
      }
      expect(errors).toEqual([]);
      await context.close();
    });
  }

  // sizes at which the list and its scrollbar fall at parts of pixels; 0.8 is below the smallest
  // offered (0.9), and is one at which the rows beside the scrollbar were taken to lie over it
  test('at other interface sizes too nothing lies over the list\'s scrollbar', async () => {
    const { page, context } = await desk();
    for (const [size, height] of [[0.8, 780], [1.1, 789], [1.1, 800]]) {
      await page.setViewportSize({ width: 1440, height });
      await setSize(page, size);
      expect(await scrollbarFaults(page, [NOTES_SCREENS[0].scroller]), `${size} at ${height}`).toEqual([]);
    }
    await context.close();
  });

  test('a strip of something laid over a scrollbar is reported, with what it is', async () => {
    const { page, context } = await desk();
    await page.evaluate(() => {
      const over = document.body.appendChild(document.createElement('div'));
      over.id = 'laid-over';
      const { right } = document.querySelector('#notes-list .hoard-tree-body').getBoundingClientRect();
      over.style.cssText = `position: fixed; z-index: 99; top: 400px; left: ${right - 2}px; width: 30px; height: 20px`;
    });
    expect(await scrollbarFaults(page)).toContain('div.hoard-tree-body: the right scrollbar is covered by #laid-over');
    await context.close();
  });
});

// ---- the served page: a page beside a book ----

// chapters enough for the outline to scroll, as a list and as cards
const CHAPTERS = Array.from({ length: 60 }, (_, i) => `c${i + 1}`);
const BESIDE = {
  // the two toasts that come up once have been seen, so that none lies over a scrollbar as it is looked at
  'library.json': JSON.stringify({ firstRunDone: true, authorName: 'Wren Ashby', penNames: [], pageTheme: 'night', outlineView: 'list', hintShown: true, coverArtNudged: true, features: { cards: true }, shelves: [{ id: 'shelf-1', name: 'Shelf', bookIds: ['book-tide-1'] }] }),
  'book-tide-1/book.json': JSON.stringify({ id: 'book-tide-1', title: 'The Tide', chapterOrder: CHAPTERS, chapterTitles: Object.fromEntries(CHAPTERS.map((id, i) => [id, `Landing ${i + 1}`])), wordCount: 600, created: 1, modified: 1 }),
  ...Object.fromEntries(CHAPTERS.slice(1).map((id) => [`book-tide-1/chapters/${id}.html`, '<p>The tide turns at the wall.</p>'])),
  'book-tide-1/chapters/c1.html': `<p>Meet at the [[Quay]] before the tide turns.</p>${'<p>The tide turns at the wall.</p>'.repeat(40)}`,
  'lore/Quay.html': note('Quay', '<p>The quay is stone.</p>'.repeat(60)),
};

// the two scrollers, and the edge that sizes the column
const FEET = ['#paper-scroll', '.hoard-col-scroll', '#split-divider'];
const AT_THE_BAR = Object.fromEntries(FEET.map((selector) => [selector, 0]));
const SCROLLERS = ['#paper-scroll', '.hoard-col-scroll'];

/** How far below the bar's top each of them ends: over 0 it is under the bar, under 0 there is a gap. */
const feet = (page) => page.evaluate((selectors) => {
  const { top } = document.getElementById('bottombar').getBoundingClientRect();
  // + 0, so that -0 is not told from 0
  return Object.fromEntries(selectors.map((s) => [s, Math.round(document.querySelector(s).getBoundingClientRect().bottom - top) + 0]));
}, FEET);

test.describe('the served page, a page beside a book', () => {
  let v;
  test.beforeAll(async () => { v = await vault(BESIDE, undefined, { launch: SCROLLBARS }); });
  test.afterAll(async () => { await v?.close(); });

  /** The book open at 1440x900 with a note beside it. */
  async function beside() {
    const { page, errors, context } = await v.phone({ device: 'Desktop Chrome' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('#places [data-place=books]').click();
    await page.locator('.book').click();
    const first = page.locator('#chapters .chapter-body p').first();
    await expect(first).toContainText('Quay');
    // the caret in the link, and the link followed
    await first.evaluate((p) => {
      const words = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      for (let text = words.nextNode(); text; text = words.nextNode()) {
        const at = text.textContent.indexOf('Quay');
        if (at >= 0) return getSelection().collapse(text, at + 2);
      }
      throw new Error('no link to follow');
    });
    await page.evaluate(() => NeoPlugins.runCommand('hoard', 'follow-link'));
    await expect(page.locator('#split-column .hoard-col-inner')).toContainText('The quay is stone.');
    return { page, errors, context };
  }

  test('the page column and the edge that sizes it leave the book its scrollbar', async () => {
    const { page, errors, context } = await beside();

    // the widest, two narrower ones which still hold both side by side, and other interface sizes
    for (const [width, height, size] of [[1440, 900, 1], [1100, 800, 1], [960, 700, 1], [1440, 900, 0.9], [1440, 900, 1.5]]) {
      const at = `${width}x${height} at ${size}`;
      await page.setViewportSize({ width, height });
      await setSize(page, size);
      await expect(page.locator('#editor-view'), at).toHaveClass(/split-open/);
      await expect(page.locator('#editor-view'), at).not.toHaveClass(/split-overlay/);
      expect(await scrollbarFaults(page, SCROLLERS), at).toEqual([]);
      expect(await feet(page), at).toEqual(AT_THE_BAR);
    }

    // with a real mouse, the thumb by its first pixel across and then its last
    await page.setViewportSize({ width: 1440, height: 900 });
    await setSize(page, 1);
    const book = page.locator('#paper-scroll');
    const column = page.locator('#split-column');
    const { width } = await column.boundingBox();
    const bar = await book.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { first: Math.ceil(r.right - (el.offsetWidth - el.clientWidth)), last: Math.floor(r.right) - 1, top: r.top };
    });
    for (const x of [bar.first, bar.last]) {
      await toStart(page, '#paper-scroll');
      await page.mouse.move(x, bar.top + 40);
      await page.mouse.down();
      await page.mouse.move(x, bar.top + 240, { steps: 6 });
      await page.mouse.up();
      await expect.poll(() => book.evaluate((el) => el.scrollTop), `thumb at ${x}`).toBeGreaterThan(0);
      expect((await column.boundingBox()).width).toBe(width);
    }
    expect(errors).toEqual([]);
    await context.close();
  });

  test('with the column over the book, at a phone\'s width, and with the keyboard up, all end where the bar begins', async () => {
    const { page, errors, context } = await beside();
    const view = page.locator('#editor-view');
    // under 960px the column lies over the book, and so over its scrollbar: only the column's is looked for
    for (const [width, height, over] of [[1440, 900, false], [800, 700, true], [390, 844, true]]) {
      await page.setViewportSize({ width, height });
      for (const size of [0.9, 1, 1.5]) {
        for (const kb of [0, 200]) {
          const at = `${width}x${height} at ${size}, keyboard ${kb}`;
          await page.evaluate((kb) => document.documentElement.style.setProperty('--kb', `${kb}px`), kb);
          await setSize(page, size); // which also waits for the layout to take both
          await (over ? expect(view, at).toHaveClass(/split-overlay/) : expect(view, at).not.toHaveClass(/split-overlay/));
          expect(await feet(page), at).toEqual(AT_THE_BAR);
          if (!over) expect(await scrollbarFaults(page, SCROLLERS), at).toEqual([]);
        }
      }
    }
    expect(errors).toEqual([]);
    await context.close();
  });

  test('with the outline beside the page, as a list and as cards, the book keeps its scrollbar', async () => {
    const { page, errors, context } = await beside();
    const view = page.locator('#editor-view');
    const edges = () => page.evaluate(() => ({
      book: document.getElementById('paper-scroll').getBoundingClientRect().right,
      column: document.getElementById('split-column').getBoundingClientRect().left,
      window: innerWidth,
    }));
    await page.locator('#tabs').getByText('Outline', { exact: true }).click();
    for (const as of ['list', 'cards']) {
      await page.locator(`#outline-views button[data-view=${as}]`).click();
      for (const [width, height, size] of [[1440, 900, 1], [960, 700, 1], [1440, 900, 0.9], [1440, 900, 1.5]]) {
        const at = `${as} at ${width}x${height} at ${size}`;
        await page.setViewportSize({ width, height });
        await setSize(page, size);
        await expect(view, at).toHaveClass(/split-open/);
        await expect(view, at).not.toHaveClass(/split-overlay/);
        await (as === 'cards' ? expect(view, at).toHaveClass(/board-on/) : expect(view, at).not.toHaveClass(/board-on/));
        expect(await scrollbarFaults(page, SCROLLERS), at).toEqual([]);
        expect(await feet(page), at).toEqual(AT_THE_BAR);
        // the cards run up to where the divider's reach begins, 12px at that size before the column
        if (as === 'cards') await expect.poll(async () => { const e = await edges(); return Math.round(e.column - e.book); }, at).toBe(Math.round(12 * size));
      }
    }

    // over the book, and with no column, the cards have the whole width as before
    await page.setViewportSize({ width: 900, height: 800 });
    await setSize(page, 1);
    await expect(view).toHaveClass(/split-overlay/);
    await expect.poll(async () => (await edges()).book).toBe(900);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(view).not.toHaveClass(/split-overlay/);
    await page.evaluate(() => NeoSplit.close());
    await expect(view).not.toHaveClass(/split-open/);
    await expect.poll(async () => (await edges()).book).toBe(1440);
    expect(errors).toEqual([]);
    await context.close();
  });
});
