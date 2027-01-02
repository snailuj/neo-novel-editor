import { test, expect } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { seedBook } from '../support/electron-profile.mjs';
import { pagesTab } from '../support/library-pages.mjs';
import { endFaults, everyEnd, ringFaults } from '../support/panel-ends.mjs';
import { EDITOR, LINES, LONG, PAGE, VAULT, answers, editAt, launchVault, note, openNote, placeButton, row, showing, unfold } from '../support/notes-vault.mjs';

// The Notes screen's shape and its keyboard. Rules: the edge between the list and the note moves by
// pointer and by key, within its limits, and is where it was left when NEO is next opened; each side
// scrolls by itself, and the note comes back where the writer was in it; the keyboard is always
// somewhere the writer can see, and every control shows without the pointer on it.

const NOTES = { ...VAULT, 'lore/Coast/Long note.html': LONG };
for (let i = 1; i <= 40; i++) NOTES[`inbox/Thought ${String(i).padStart(2, '0')}.html`] = `<p>Thought ${i}.</p>`;

async function onVault(run, options = {}) {
  const vault = await launchVault({ notes: NOTES, ...options });
  try {
    await size(vault, 1440, 900);
    await expect(row(vault.page, 'Lore')).toBeVisible();
    await run(vault);
  } finally {
    await vault.fixture.close();
  }
}
async function size({ app, page }, width, height) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => { BrowserWindow.getAllWindows()[0].setContentSize(w, h); }, [width, height]);
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
}
const boxOf = (page, selector) => page.locator(selector).evaluate((el) => {
  const { left, right, width } = el.getBoundingClientRect();
  return { left, right, width };
});
const listWidth = async (page) => (await boxOf(page, '#notes-left')).width;
async function dragEdge(page, to) {
  const { x, y, width, height } = await page.locator('#notes-edge').boundingBox();
  const from = x + width / 2;
  await page.mouse.move(from, y + height / 2);
  await page.mouse.down();
  await page.mouse.move((from + to) / 2, y + height / 2, { steps: 4 });
  await page.mouse.move(to, y + height / 2, { steps: 4 });
  await page.mouse.up();
}

test('the edge drags between its limits, takes the keys, and is where it was left next time', async () => {
  let vault = await launchVault({ notes: NOTES });
  try {
    let { page } = vault;
    await size(vault, 1440, 900);
    const edge = page.locator('#notes-edge');
    const value = () => edge.getAttribute('aria-valuenow').then(Number);
    expect(await listWidth(page)).toBe(344);
    const middle = await edge.evaluate((el) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; });
    await dragEdge(page, middle + 60);
    expect(await listWidth(page)).toBe(404);
    expect(await value()).toBe(404);
    await dragEdge(page, 1300);
    expect(await listWidth(page), 'no wider than 480').toBe(480);
    await dragEdge(page, 20);
    expect(await listWidth(page), 'no narrower than 300').toBe(300);
    // the keys, from the edge the Tab key reaches
    await edge.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    expect(await listWidth(page)).toBe(380);
    await page.keyboard.press('Enter');
    expect(await listWidth(page), 'the usual width').toBe(344);
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    expect(await listWidth(page)).toBe(464);
    // a window too narrow for that keeps the note its 400, and gives the width back after
    await size(vault, 800, 700);
    await expect.poll(() => listWidth(page)).toBe(400);
    await size(vault, 1440, 900);
    await expect.poll(() => listWidth(page)).toBe(464);
    await vault.fixture.close({ remove: false });
    vault = await launchVault({ profile: vault.profile });
    ({ page } = vault);
    await size(vault, 1440, 900);
    await expect.poll(() => listWidth(page)).toBe(464);
    await page.locator('#notes-edge').dblclick();
    expect(await listWidth(page)).toBe(344);
  } finally {
    await vault.fixture.close().catch(() => {});
    await rm(vault.profile, { recursive: true, force: true });
  }
});

test('each side scrolls by itself, and the note comes back where the writer was in it', async () => {
  await onVault(async ({ page }) => {
    await openNote(page, 'Long note', 'Lore', 'Coast');
    await unfold(page, 'Inbox');
    const tops = () => page.evaluate(() => ({
      list: document.querySelector('#notes-list .hoard-tree-body').scrollTop,
      note: document.querySelector('#notes-page .hoard-col-scroll').scrollTop,
      window: document.scrollingElement.scrollTop + document.getElementById('notes-view').scrollTop,
    }));
    const [list, note] = [await page.locator('#notes-list .hoard-tree-body').boundingBox(), await page.locator('#notes-page .hoard-col-scroll').boundingBox()];
    const start = await tops();
    await page.mouse.move(list.x + 100, list.y + 200);
    await page.mouse.wheel(0, 300);
    await expect.poll(async () => (await tops()).list).toBeGreaterThan(start.list);
    expect((await tops()).note).toBe(start.note);
    const listAt = (await tops()).list;
    await page.mouse.move(note.x + 300, note.y + 300);
    await page.mouse.wheel(0, 900);
    await expect.poll(async () => (await tops()).note).toBeGreaterThan(500);
    await page.waitForTimeout(300);
    const at = await tops();
    expect(at).toMatchObject({ list: listAt, window: 0 });
    // to the shelf and back
    await placeButton(page, 'books').click();
    await placeButton(page, 'notes').click();
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Long note');
    await page.waitForTimeout(500);
    expect(await tops()).toEqual(at);
    // into a book, where the column shows nothing, and back
    await seedBook(page, '<p>A line of the book.</p>');
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await expect.poll(async () => (await tops()).note).toBe(at.note);
  });
});

test('F6 goes between the list and the note, and Esc in the note goes to its row, closing nothing', async () => {
  await onVault(async ({ page }) => {
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    await expect(row(page, 'Tide tables'), 'a note opened from a row leaves the keyboard there').toBeFocused();
    const side = () => page.evaluate(() => ['notes-left', 'notes-page'].find((id) => document.getElementById(id).contains(document.activeElement)));
    await page.keyboard.press('F6');
    expect(await side()).toBe('notes-page');
    await page.keyboard.press('F6');
    await expect(row(page, 'Tide tables')).toBeFocused();
    await page.keyboard.press('Shift+F6');
    expect(await side()).toBe('notes-page');
    await editAt(page, 'floods twice a day');
    await page.keyboard.press('F6');
    await expect(row(page, 'Tide tables')).toBeFocused();
    await page.keyboard.press('F6');
    await expect(page.locator(EDITOR), 'back at the caret').toBeFocused();
    await page.keyboard.press('Escape');
    await expect(row(page, 'Tide tables')).toBeFocused();
    await expect(page.locator(EDITOR)).toBeVisible();
    await page.keyboard.press('Escape');
    expect(await showing(page)).toBe('notes');
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Tide tables');
    await expect(page.locator(EDITOR)).toBeVisible();
  });
});

test('every control of the screen shows without the pointer on it, has a name, and is 32px to press with a mouse', async () => {
  await onVault(async ({ page }) => {
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    // with a comment, whose card has controls of its own
    await page.locator(LINES).first().dblclick({ position: { x: 30, y: 10 } });
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    await page.keyboard.type('Ask about the moon');
    await page.keyboard.press('Control+Enter');
    await expect(page.locator(`${PAGE} .hoard-mark`)).toHaveCount(1);
    await page.mouse.move(5, 5);
    await page.evaluate(() => document.activeElement.blur());
    const faults = await page.evaluate(() => {
      const shown = (el) => el.checkVisibility() && el.getBoundingClientRect().width > 0;
      const clear = (el) => { let o = 1; for (let at = el; at; at = at.parentElement) o *= Number(getComputedStyle(at).opacity); return o; };
      // a link in the words takes the height of its line, and Back is pale while there is nothing behind
      const controls = [...document.querySelectorAll('#notes-view :is(button, input, textarea, [role=separator])')]
        .filter((el) => shown(el) && !el.disabled && !el.closest('.hoard-wiki-page'));
      if (controls.length < 12) return [`only ${controls.length} controls found`];
      return controls.flatMap((el) => {
        const name = el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.textContent.trim() || el.title;
        const { width, height } = el.getBoundingClientRect();
        const after = getComputedStyle(el, '::after');
        const reach = after.content !== 'none' && after.position === 'absolute' ? Math.max(height, parseFloat(after.height) || 0) : height;
        return [!name && 'no name', clear(el) < 0.99 && `opacity ${clear(el)}`, (reach < 32 || width < 24) && `${Math.round(width)}x${Math.round(reach)}`]
          .filter(Boolean).map((fault) => `${name || el.className}: ${fault}`);
      });
    });
    expect(faults).toEqual([]);
  });
});

test('NEO, the filter, the button and the folders start on one line, the counts end on another, and nothing lies over anything', async () => {
  await onVault(async (vault) => {
    const { page } = vault;
    await unfold(page, 'Lore', 'Inbox'); // more rows than fit, so the list has a scroll bar
    for (const [width, zoom] of [[1440, 1], [1024, 1], [700, 1], [1440, 2], [700, 1.5], [1440, 3]]) {
      const at = `${width} at ${zoom}`;
      await size(vault, width, 800);
      await page.evaluate((zoom) => { document.documentElement.style.setProperty('--ui-zoom', String(zoom)); }, zoom);
      await page.waitForTimeout(100);
      const starts = await page.evaluate(() => {
        const left = (q) => document.querySelector(q).getBoundingClientRect().left;
        const filter = document.querySelector('#notes-list .hoard-tree-filter');
        return {
          neo: left('#notes-top h1'),
          filter: left('#notes-list .hoard-tree-filter') + parseFloat(getComputedStyle(filter).paddingInlineStart) * filter.currentCSSZoom,
          button: left('#notes-list .hoard-tree-new'),
          folder: left('#notes-list .hoard-tree-root .hoard-tree-label'),
        };
      });
      for (const [part, left] of Object.entries(starts)) expect(Math.abs(left - starts.neo), `${part}, ${at}`).toBeLessThanOrEqual(1.5);
      const ends = await page.evaluate(() => [...document.querySelectorAll('#notes-list :is(.hoard-tree-count, .hoard-tree-new)')]
        .filter((el) => el.checkVisibility()).map((el) => Math.round(el.getBoundingClientRect().right)));
      expect(ends.length, at).toBeGreaterThan(6);
      expect(Math.max(...ends) - Math.min(...ends), at).toBeLessThanOrEqual(1);
      // the switch stands over the list, so it is clear of the scrollbar that the whole list has where its rows have no room
      const [last, bar] = await page.evaluate(() => {
        const list = document.getElementById('notes-list');
        return [document.getElementById('places').getBoundingClientRect().right, (list.offsetWidth - list.clientWidth) * list.currentCSSZoom];
      });
      expect(Math.abs(last - bar - ends[0]), `the switch, ${at}`).toBeLessThanOrEqual(1);
      const over = await page.evaluate(() => {
        const parts = ['#notes-top h1', '#places', '#notes-list .hoard-tree-filter-input', '#notes-list .hoard-tree-new', '#notes-list .hoard-tree-body']
          .map((q) => [q, document.querySelector(q).getBoundingClientRect()]);
        return parts.flatMap(([a, p], i) => parts.slice(i + 1)
          .filter(([, q]) => p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1).map(([b]) => `${a} over ${b}`));
      });
      expect(over, at).toEqual([]);
    }
  });
});

test('the switch ends where the fields under it do at every width of the list, results change the width of none, and a ring is whole round each', async () => {
  // a tag in each, for the list of them
  const notes = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`lore/Lamp ${i + 1}.html`, note(`Lamp ${i + 1}`, '<p>A lamp at the quay.</p>').replace('<body>', '<meta name="tags" content="lamps">\n<body>')]));
  await onVault(async ({ page }) => {
    const got = await everyEnd(page, (at) => at.click());
    expect(endFaults(got)).toEqual([]);
    expect(got.results.map((at) => at.width)).toEqual(expect.arrayContaining([300, 316, 380, 444, 480]));
    expect(got.results[0].bar).toBe(11);
    expect(await ringFaults(page, '#notes-section')).toEqual([]);
  }, { notes });
});

test('nothing runs off the side at any width NEO opens at, at any Interface size', async () => {
  await onVault(async (vault) => {
    const { page } = vault;
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    for (const [width, zoom] of [[1440, 1], [1024, 1], [700, 1], [1440, 2], [1024, 2], [700, 1.5], [1440, 3]]) {
      await size(vault, width, 800);
      await page.evaluate((zoom) => { document.documentElement.style.setProperty('--ui-zoom', String(zoom)); }, zoom);
      await page.waitForTimeout(100);
      const over = await page.evaluate(() => ['#notes-view', '#notes-list .hoard-tree-body', '#notes-page .hoard-col-scroll', '#notes-top']
        .filter((q) => { const el = document.querySelector(q); return el.scrollWidth > el.clientWidth + 1; }));
      expect(over, `${width} at ${zoom}`).toEqual([]);
      const [left, right] = [await boxOf(page, '#notes-left'), await boxOf(page, '#notes-page')];
      expect(Math.round(left.left), `${width} at ${zoom}`).toBe(0);
      expect(Math.round(right.left)).toBe(Math.round(left.right));
      expect(Math.round(right.right)).toBe(width);
    }
  });
});

/** What of these runs out of the window, sideways. */
const outside = (page, selector, edge) => page.evaluate(([selector, edge]) => [...document.querySelectorAll(selector)]
  .filter((el) => el.checkVisibility())
  .filter((el) => { const r = el.getBoundingClientRect(); return r.left < -0.5 || r.right > edge + 0.5; })
  .map((el) => `${el.id || el.dataset.tab || el.tagName} ends at ${Math.round(el.getBoundingClientRect().right)}`), [selector, edge]);

test('at 700 wide and 150% Interface size the shelf\'s header and the book\'s bar stay inside the window', async () => {
  await onVault(async (vault) => {
    const { page } = vault;
    await size(vault, 700, 800);
    await expect(page.locator('html.ui-zoomed')).toHaveCount(1);
    await placeButton(page, 'books').click();
    await expect.poll(() => showing(page)).toBe('books');
    const HEADER = '#shelf-header :is(h1, #places button, #author-chip, #import-btn, #add-shelf-btn)';
    await expect(page.locator(HEADER)).toHaveCount(6);
    const top = (selector) => page.locator(selector).evaluate((el) => el.getBoundingClientRect().top);
    // one line, give or take the pixel that another font's rounding moves a button by
    expect(Math.abs(await top('#import-btn') - await top('#add-shelf-btn')), 'the buttons keep one line').toBeLessThan(2);
    for (const zoom of [3, 2, 1.5]) { // ending at the size the bar is looked at in
      await page.evaluate((zoom) => { document.documentElement.style.setProperty('--ui-zoom', String(zoom)); }, zoom);
      expect(await outside(page, HEADER, 700), `${zoom}`).toEqual([]);
      const over = await page.evaluate((selector) => {
        const parts = [...document.querySelectorAll(selector)].map((el) => [el.id || el.textContent, el.getBoundingClientRect()]);
        return parts.flatMap(([a, p], i) => parts.slice(i + 1)
          .filter(([, q]) => p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1).map(([b]) => `${a} over ${b}`));
      }, HEADER);
      expect(over, `${zoom}`).toEqual([]);
    }
    await seedBook(page);
    await expect.poll(() => showing(page)).toBe('book');
    // the bar's own margin, 14px at 150%, is kept after the word counter
    expect(await outside(page, '#bottombar > *, #tabs .tab, #counters > *', 700 - 14 * 1.5)).toEqual([]);
  }, { library: { uiZoom: 1.5 } });
});

/** The filter and New note of the list shown, with what is drawn `between` them: Tab goes through them in the order they are drawn, the filter first. */
async function filterThenNew(page, list, ...between) {
  const stops = ['.hoard-tree-filter-input', ...between, '.hoard-tree-new'].map((part) => page.locator(`${list} ${part}`));
  const tops = await Promise.all(stops.map(async (stop) => (await stop.boundingBox()).y));
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  expect(new Set(tops).size).toBe(stops.length);
  await stops[0].click();
  for (const stop of stops.slice(1)) {
    await page.keyboard.press('Tab');
    await expect(stop).toBeFocused();
  }
  for (const stop of stops.slice(0, -1).reverse()) {
    await page.keyboard.press('Shift+Tab');
    await expect(stop).toBeFocused();
  }
}

test('Tab reaches the filter and then New note, as they are drawn, on Notes and beside a book, where its hub is between them', async () => {
  await onVault(async (vault) => {
    const { page } = vault;
    await placeButton(page, 'notes').click();
    await page.keyboard.press('Tab');
    await expect(page.locator('#notes-list .hoard-tree-filter-input')).toBeFocused();
    await filterThenNew(page, '#notes-list');
    await placeButton(page, 'books').click();
    await seedBook(page);
    await pagesTab(page);
    await filterThenNew(page, '#nav-pane', '.hoard-hub-name');
  });
});

test('what the list says under New note starts where the names start', async () => {
  await onVault(async (vault) => {
    const { app, page } = vault;
    const startOf = (selector) => page.locator(selector).first().evaluate((el) => Math.round(el.getBoundingClientRect().left));
    for (const [width, zoom] of [[1440, 1], [700, 1.5]]) {
      await size(vault, width, 800);
      await page.evaluate((zoom) => { document.documentElement.style.setProperty('--ui-zoom', String(zoom)); }, zoom);
      const names = await startOf('#notes-list .hoard-tree-root .hoard-tree-label');
      await page.locator('#notes-list .hoard-tree-filter-input').click();
      await page.keyboard.type('zzz');
      const none = page.locator('#notes-list .hoard-tree-empty:visible');
      await expect(none).toContainText('No page title holds');
      expect(Math.abs(await startOf('#notes-list .hoard-tree-empty:visible') - names), `no match, ${width} at ${zoom}`).toBeLessThanOrEqual(1);
      await page.keyboard.press('Escape');
      await expect(none).toHaveCount(0);
    }
    // the list not read: the reason and Try again
    await answers(app, { 'pages.list': 'fail' });
    await placeButton(page, 'books').click();
    await placeButton(page, 'notes').click();
    const alert = page.locator('#notes-list .hoard-tree-alert');
    await expect(alert).toContainText('the disk could not be reached');
    const names = await startOf('#notes-list .hoard-tree-root .hoard-tree-label');
    for (const part of ['.hoard-tree-alert', '.hoard-again:visible']) {
      expect(Math.abs(await startOf(`#notes-list ${part}`) - names), part).toBeLessThanOrEqual(1);
    }
  });
});

test('right to left, the edge widens the list as it goes towards the note, by pointer and by key', async () => {
  await onVault(async (vault) => {
    const { page } = vault;
    await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
    const edge = page.locator('#notes-edge');
    const middle = await edge.evaluate((el) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; });
    expect(middle, 'the list is on the right, its edge towards the note').toBeLessThan(1440 - 300);
    await dragEdge(page, middle - 60);
    expect(await listWidth(page)).toBe(404);
    await dragEdge(page, middle - 30);
    expect(await listWidth(page)).toBe(374);
    await edge.focus();
    await page.keyboard.press('ArrowLeft');
    expect(await listWidth(page)).toBe(390);
    await page.keyboard.press('Shift+ArrowRight');
    expect(await listWidth(page)).toBe(326);
  });
});
