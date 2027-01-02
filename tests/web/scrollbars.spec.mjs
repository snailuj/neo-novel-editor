// Rule: in a desktop browser the pointer reaches every pixel of every scrollbar the served page
// shows. (The desktop app: tests/e2e/scrollbars.) The first tests are of the check itself, on boxes
// of their own, for it must report what lies over a scrollbar and pass what does not.
import { expect, test } from '@playwright/test';
import { chromium } from 'playwright';
import { NOTES_SCREENS, mouseOnEdge, rightly, scrollbarFaults, showNotesScreen } from '../support/scrollbars.mjs';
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

// ---- the served page ----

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
