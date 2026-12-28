import { test, expect } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { seedBook } from '../support/electron-profile.mjs';
import { ADA, EDITOR, PAGE, answers, editAt, holding, launchVault, note, openNote, placeButton, release, row, showing } from '../support/notes-vault.mjs';
import { FIELD, PALETTE, openPalette, rows as commands, run } from '../support/palette.mjs';

// The panel beside a note (src/hoard/wiki/note-panel.ts). Rules:
// - its outline is the note's headings as the writer has them now, and marks the one being read;
//   one picked is in sight under the toolbar, with the caret in it;
// - its backlinks are what the main half answered for the note shown: none is said only once it is
//   known, and trouble is said in words, with a way to ask again;
// - the text keeps its measure: the panel stands beside it where there is room, and else lies over
//   it, asked for each time, until Esc, a press outside or something picked in it;
// - the keyboard is never left with nothing;
// - a heading picked straight after a change to the note is gone to where it stands after the change;
// - the palette's own coming and going, and the page column's, leave no panel that nobody asked for.

const BELLS = 'lore/Coast/Harbour bells.html';
const lines = (about, n) => Array.from({ length: n }, (_, i) => `<p>${about}, line ${i + 1}. The keeper writes the hour in the book and hangs the lamp again, whatever the weather does.</p>`).join('\n');
const SECTIONS = 60;
const NOTES = {
  [BELLS]: note('Harbour bells', `${lines('Opening', 3)}\n<h2>This week</h2>\n${lines('Week', 14)}\n<h2>Reading them</h2>\n<h3>Spring <em>tides</em></h3>\n${lines('Spring', 14)}\n<h3>Neap tides</h3>\n${lines('Neap', 14)}\n<h2>When the chain is up</h2>\n<p>The last words.</p>`),
  'lore/The chain.html': note('The chain', '<p>She heard the <a href="Coast/Harbour%20bells.html">harbour bells</a> twice. Nobody else did.</p>'),
  'projects/Low Water.html': note('Low Water', '<p>The [[Harbour bells|bells]] are the clock, and the [[Harbour bells]] are the plot.</p>'),
  'projects/Only a topic.html': '<!doctype html>\n<meta charset="utf-8">\n<title>Only a topic</title>\n<link rel="topic" href="../lore/Coast/Harbour%20bells.html">\n<body>\n<h1>Only a topic</h1>\n<p>Nothing is said here.</p>\n</body>\n',
  'lore/The old wall.html': note('The old wall', '<p>Nobody knows who built it.</p>'),
  // a block the editor draws whole, below the first screen
  'lore/Boxes.html': note('Boxes', `<h2>Loose</h2>\n${lines('Loose', 30)}\n<div class="aside">\n<h3>In a box</h3>\n<p>Kept dry.</p>\n<h3>At its foot</h3>\n<table><tbody><tr><td><h3>In a table</h3></td></tr></tbody></table>\n</div>\n${lines('After', 30)}\n<h2>Last</h2>\n${lines('Last', 20)}`),
  'lore/Long almanac.html': note('Long almanac', Array.from({ length: SECTIONS }, (_, i) => `<h2>Day ${i + 1}</h2>\n${lines(`Day ${i + 1}`, 10 + (i % 7) * 4)}`).join('\n')),
  'lore/Marked up.html': note('Marked up', `<h2>Ropes &lt;i&gt;&amp; knots</h2>\n<p>The splice.</p>`),
  'lore/A <b>.html': note('Ends &lt;b&gt;bold&lt;/b&gt;', '<p>Use &lt;u&gt;care&lt;/u&gt; with the <a href="Marked%20up.html">marked &lt;s&gt; page</a> here.</p>'),
  'lore/The pier.html': note('The pier', '<p>The pier ends at the [[Signal hut]] nobody has seen.</p>'),
  [ADA]: `<p data-block="b1">Ada keeps the harbour lamp.</p><p class="wiki-h2" data-block="b2">Her <b>lamp</b></p>${Array.from({ length: 40 }, (_, i) => `<p data-block="c${i}">Lamp line ${i + 1}, about the harbour.</p>`).join('')}<p class="wiki-h3" data-block="b3">Its oil</p>${Array.from({ length: 40 }, (_, i) => `<p data-block="d${i}">Oil line ${i + 1}, about the harbour.</p>`).join('')}`,
};
const PANEL = '.hoard-note-panel';
const OUTLINE = ['This week', 'Reading them', '.Spring tides', '.Neap tides', 'When the chain is up'];

async function onVault(run, options = {}) {
  const { width = 1440, ...rest } = options;
  const vault = await launchVault({ notes: NOTES, ...rest });
  try {
    await size(vault, width);
    await expect(row(vault.page, 'Lore')).toBeVisible();
    await run(vault);
  } finally {
    await vault.fixture.close();
  }
}
async function size({ app, page }, width, height = 900) {
  // Electron now and then drops Playwright's answer ("Resulting promise was garbage collected"), most
  // often just after it starts. Asked twice for a size, the window has that size, so it is asked again.
  await expect(async () => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => { const win = BrowserWindow.getAllWindows()[0]; win.setMinimumSize(300, 300); win.setContentSize(w, h); }, [width, height]);
  }).toPass({ timeout: 5000 });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
  // drawn at that width
  await page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
}
const panel = (page) => page.locator(PANEL);
const toggle = (page) => page.locator('.hoard-col-bar .hoard-panel-toggle');
const countButton = (page) => page.locator('.hoard-note-meta button');
const heading = (page, words) => panel(page).locator('.hoard-outline-row').filter({ hasText: new RegExp(`^${words}$`) });
const backlink = (page, title) => panel(page).locator('.hoard-backlink', { has: page.locator('strong', { hasText: new RegExp(`^${title}$`) }) });
/** The outline as it is drawn, a dot for each step in. */
const outline = (page) => panel(page).locator('.hoard-outline-row').evaluateAll((els) => {
  const at = els.map((el) => parseFloat(getComputedStyle(el).paddingInlineStart));
  return els.map((el, i) => '.'.repeat((at[i] - Math.min(...at)) / 16) + el.textContent);
});
/** The heading marked as the one being read; null for none. */
const current = (page) => panel(page).evaluate((el) => {
  const marked = [...el.querySelectorAll('[aria-current="location"]')].map((row) => row.textContent);
  return marked.length > 1 ? marked : marked[0] ?? null;
});
/** How far under the toolbar the line of these words stands, in pixels. */
const below = (page, words) => page.locator(PAGE).evaluate((frame, words) => {
  const line = [...frame.querySelectorAll('.cm-line, .hoard-wiki-page > p')].find((el) => el.textContent.trim() === words);
  if (!line) return null;
  const range = document.createRange();
  range.selectNodeContents(line);
  return Math.round(range.getBoundingClientRect().top - frame.querySelector('.hoard-col-bar').getBoundingClientRect().bottom);
}, words);
const inSight = async (page, words) => {
  await expect.poll(async () => { const at = await below(page, words); return at !== null && at >= 0 && at <= 40 ? 'under the toolbar' : at; }).toBe('under the toolbar');
};
const focusIn = (page, selector) => expect.poll(() => page.evaluate((s) => !!document.activeElement?.closest(s), selector), `the focus is in ${selector}`).toBe(true);
/** How many changes the panel has seen since, when asked. */
const watched = async (page) => {
  await page.evaluate((selector) => {
    globalThis.__changes = 0;
    new MutationObserver((all) => { globalThis.__changes += all.length; }).observe(document.querySelector(selector), { childList: true, subtree: true, characterData: true, attributes: true });
  }, PANEL);
  return () => page.evaluate(() => globalThis.__changes);
};
const measure = (page) => page.locator('.hoard-page-column .hoard-col-inner').evaluate((el) => el.clientWidth);
const beside = (page) => page.locator(PAGE).evaluate((frame) => {
  const [text, panel] = [frame.querySelector('.hoard-col-inner'), frame.querySelector('.hoard-note-panel')].map((el) => el.getBoundingClientRect());
  return text.right <= panel.left;
});

test('the outline is the headings as they are typed, on the page and in its raw HTML', () => onVault(async ({ page }) => {
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await expect(panel(page)).toBeVisible();
  await expect.poll(() => outline(page)).toEqual(OUTLINE);
  // the panel lies beside the text, which keeps its width
  expect(await beside(page)).toBe(true);
  expect(await measure(page)).toBe(578);

  await editAt(page, 'The last words.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Ebb');
  await expect.poll(() => outline(page)).toEqual(OUTLINE);
  await page.keyboard.press('Control+Alt+2');
  await expect.poll(() => outline(page)).toEqual([...OUTLINE, 'Ebb']);
  await page.keyboard.type(' & flow');
  await expect.poll(() => outline(page)).toEqual([...OUTLINE, 'Ebb & flow']);
  await expect(page.locator(EDITOR)).toBeFocused();

  await page.keyboard.press('Control+Shift+H');
  await expect(page.locator(EDITOR)).toContainText('<h2>When the chain is up</h2>');
  await expect.poll(() => outline(page)).toEqual([...OUTLINE, 'Ebb & flow']);
  await heading(page, 'Neap tides').click();
  await inSight(page, '<h3>Neap tides</h3>');
  await page.keyboard.type('Two ');
  await expect.poll(() => outline(page)).toContain('.Two Neap tides');
}));

test('the heading being read is marked as the page scrolls, and one picked is gone to with the caret in it', () => onVault(async ({ page }) => {
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await expect.poll(() => outline(page)).toEqual(OUTLINE);
  expect(await current(page), 'none before the first heading').toBe(null);
  await page.locator(EDITOR).hover();
  const seen = new Set();
  for (let i = 0; i < 24; i++) {
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(60);
    // the last heading that is gone from under the toolbar, or is at it, as the page itself has them
    const passed = await page.locator(PAGE).evaluate((frame, names) => {
      const under = frame.querySelector('.hoard-col-bar').getBoundingClientRect().bottom;
      const tops = [...frame.querySelectorAll('.cm-line')].filter((el) => names.includes(el.textContent)).map((el) => [el.textContent, el.getBoundingClientRect().top - under]);
      return tops.some(([, top]) => Math.abs(top - 8) < 12) ? null : { last: tops.findLast(([, top]) => top < 8)?.[0], next: tops.find(([, top]) => top > 8)?.[0] };
    }, OUTLINE.map((name) => name.replace('.', '')));
    const names = OUTLINE.map((name) => name.replace('.', ''));
    if (passed?.last) await expect.poll(() => current(page)).toBe(passed.last);
    else if (passed?.next) expect(names.indexOf(await current(page))).toBe(names.indexOf(passed.next) - 1);
    seen.add(await current(page));
  }
  expect(seen.size, 'several of them were come to').toBeGreaterThan(3);

  await heading(page, 'Reading them').click();
  await inSight(page, 'Reading them');
  await expect(page.locator(EDITOR)).toBeFocused();
  await expect.poll(() => current(page)).toBe('Reading them');
  await page.keyboard.type('On ');
  await expect.poll(() => outline(page)).toContain('On Reading them');
  // by the keyboard, to one with too little under it to come to the top: it is the one gone to all the same
  await heading(page, 'When the chain is up').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator(`${EDITOR} .cm-line`, { hasText: /^When the chain is up$/ })).toBeInViewport();
  await expect(page.locator(EDITOR)).toBeFocused();
  await expect.poll(() => current(page)).toBe('When the chain is up');
}));

test('a heading far off in a long note is gone to as well', () => onVault(async ({ page }) => {
  await openNote(page, 'Long almanac', 'Lore');
  await expect.poll(async () => (await outline(page)).length).toBe(SECTIONS);
  for (const day of [48, 3, 57, 30]) {
    await heading(page, `Day ${day}`).click();
    await inSight(page, `Day ${day}`);
    await expect.poll(() => current(page)).toBe(`Day ${day}`);
  }
  // what the caret is in, and not only what is in sight
  await page.keyboard.type('Late on ');
  await expect.poll(async () => (await outline(page))[29]).toBe('Late on Day 30');
}));

test('a heading in a box that is drawn whole is gone to as well, and one in a table is not in the outline', () => onVault(async ({ page }) => {
  await openNote(page, 'Boxes', 'Lore');
  await expect.poll(() => outline(page)).toEqual(['Loose', '.In a box', '.At its foot', 'Last']);
  const under = (words) => page.locator(PAGE).evaluate((frame, words) => {
    const line = [...frame.querySelectorAll('.hne-block h3')].find((el) => el.textContent === words);
    return line ? Math.round(line.getBoundingClientRect().top - frame.querySelector('.hoard-col-bar').getBoundingClientRect().bottom) : null;
  }, words);
  for (const words of ['At its foot', 'Last', 'In a box', 'Loose', 'At its foot']) {
    await heading(page, words).click();
    if (words.includes(' ')) await expect.poll(async () => { const at = await under(words); return at !== null && at >= 0 && at <= 40 ? 'under the toolbar' : at; }).toBe('under the toolbar');
    else await inSight(page, words);
    await expect.poll(() => current(page)).toBe(words);
  }
  // read past, and not only picked
  await page.locator(EDITOR).hover();
  await page.mouse.wheel(0, 400);
  await expect.poll(() => current(page)).toBe('At its foot');
  await page.mouse.wheel(0, -700);
  await expect.poll(() => current(page)).toBe('Loose');
}));

test('a page of NEO\'s own has its outline, as it is typed', () => onVault(async ({ page }) => {
  await openNote(page, 'Ada Vell', 'Wiki');
  await expect.poll(() => outline(page)).toEqual(['Her lamp', '.Its oil']);
  await heading(page, 'Its oil').click();
  await inSight(page, 'Its oil');
  await expect.poll(() => current(page)).toBe('Its oil');
  await page.keyboard.type('All ');
  await expect.poll(() => outline(page)).toEqual(['Her lamp', '.All Its oil']);
}));

test('the notes that link here are listed by their sentences, and one picked is opened', () => onVault(async ({ page }) => {
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await expect(countButton(page)).toHaveText('3 backlinks');
  await expect(panel(page).locator('.hoard-backlink strong')).toHaveText(['Low Water', 'Only a topic', 'The chain']);
  await expect(panel(page).getByRole('heading', { name: 'Backlinks 3' })).toBeVisible();
  await expect(backlink(page, 'The chain')).toHaveText('The chainShe heard the harbour bells twice.');
  await expect(backlink(page, 'The chain').locator('u')).toHaveText(['harbour bells']);
  // two links in one sentence are one sentence
  await expect(backlink(page, 'Low Water')).toHaveText('Low WaterThe bells are the clock, and the Harbour bells are the plot.');
  await expect(backlink(page, 'Low Water').locator('u')).toHaveText(['bells', 'Harbour bells']);
  await expect(backlink(page, 'Only a topic')).toHaveText('Only a topicLists this note as one of its topics.');

  await backlink(page, 'The chain').click();
  await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('The chain');
  await focusIn(page, '#notes-page');
  await expect(countButton(page)).toHaveText('0 backlinks');
  await expect(panel(page)).toContainText('No notes link here yet. Type [[The chain]] in another note to link to it.');
  await page.locator('.hoard-wiki-back').click();
  await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Harbour bells');
  await expect(countButton(page)).toHaveText('3 backlinks');
}));

test('a note with nothing to list says so, and names the key that makes a heading', () => onVault(async ({ page }) => {
  await openNote(page, 'The old wall', 'Lore');
  await expect(panel(page)).toContainText('No headings yet. Press Ctrl+Alt+2 on a line to make it one.');
  await expect(panel(page)).toContainText('No notes link here yet.');
  await editAt(page, 'Nobody knows');
  await page.keyboard.press('Control+Alt+2');
  await expect.poll(() => outline(page)).toEqual(['Nobody knows who built it.']);
  await expect(panel(page)).not.toContainText('No headings yet');
}));

test('backlinks that could not be read are not said to be none, and are asked for again', () => onVault(async ({ app, page }) => {
  await answers(app, { 'pages.backlinks': 'fail' });
  await openNote(page, 'The old wall', 'Lore');
  const alert = panel(page).getByRole('alert');
  await expect(alert).toHaveText('The notes that link here could not be read: the disk could not be reached.');
  await expect(panel(page)).not.toContainText('No notes link here');
  await expect(countButton(page)).toBeHidden();
  await answers(app, {});
  await panel(page).getByRole('button', { name: 'Try again' }).click();
  await expect(panel(page)).toContainText('No notes link here yet.');
  await expect(alert).toBeHidden();
  await expect(countButton(page)).toHaveText('0 backlinks');
  await focusIn(page, PANEL);

  // slow is said too, and what was asked for the note before is let go
  await answers(app, { 'pages.backlinks': 'hang' });
  await openNote(page, 'Harbour bells', 'Coast');
  await expect(panel(page)).toContainText('Looking for notes that link here…');
  await expect(countButton(page)).toBeHidden();
  await expect(panel(page)).toContainText('Finding the notes that link here is taking a while.');
  await expect(panel(page)).not.toContainText('No notes link here');
  await answers(app, {});
  await panel(page).getByRole('button', { name: 'Try again' }).click();
  await expect(panel(page).locator('.hoard-backlink')).toHaveCount(3);
}));

test('an answer that comes late is not another note\'s', () => onVault(async ({ app, page }) => {
  await answers(app, { 'pages.backlinks': 'made late' });
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await expect.poll(() => holding(app)).toBe(1);
  await answers(app, {});
  await openNote(page, 'The old wall');
  await expect(countButton(page)).toHaveText('0 backlinks');
  // the second look is over, so that nothing would put a wrong list right again
  await page.waitForTimeout(1500);
  const changes = await watched(page);
  await release(app);
  await page.waitForTimeout(500);
  expect(await changes()).toBe(0);
  expect(await countButton(page).textContent()).toBe('0 backlinks');
  expect(await panel(page).locator('.hoard-backlink').count()).toBe(0);
}));

test('a note renamed is listed by its new name, and the one shown keeps its panel under its own', () => onVault(async ({ page }) => {
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await expect(panel(page).locator('.hoard-backlink')).toHaveCount(3);
  const rename = async (from, to) => {
    await row(page, from).click({ button: 'right' });
    await page.locator('.pop-menu').getByText('Rename page…').click();
    await expect(page.locator('#notes-list input:focus')).toBeVisible();
    await page.keyboard.press('Control+a');
    await page.keyboard.type(to);
    await page.keyboard.press('Enter');
    await expect(row(page, to)).toBeVisible();
  };
  await rename('The chain', 'The boom');
  await expect(panel(page).locator('.hoard-backlink strong')).toHaveText(['Low Water', 'Only a topic', 'The boom']);
  await rename('Harbour bells', 'Harbour gongs');
  await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Harbour gongs');
  await expect(panel(page)).toBeVisible();
  await expect(countButton(page)).toHaveText('3 backlinks');
  await backlink(page, 'The boom').click();
  await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('The boom');
}));

test('a list on screen stays as it is while it is asked for again', () => onVault(async ({ app, page, library }) => {
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await expect(panel(page).locator('.hoard-backlink')).toHaveCount(3);
  await page.waitForTimeout(1500);
  await backlink(page, 'Only a topic').focus();
  const changes = await watched(page);
  const back = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await back();
  await page.waitForTimeout(1500);
  expect(await changes(), 'the same answer changes nothing').toBe(0);
  // one that differs comes in round the row the writer is on
  await rm(`${library}/lore/The chain.html`);
  await back();
  await expect(panel(page).locator('.hoard-backlink strong')).toHaveText(['Low Water', 'Only a topic']);
  await expect(backlink(page, 'Only a topic')).toBeFocused();
  await answers(app, { 'pages.backlinks': 'fail' });
  await back();
  await expect(panel(page).getByRole('alert')).toHaveText('This list may be out of date. It could not be read again: the disk could not be reached.');
  await expect(panel(page).locator('.hoard-backlink')).toHaveCount(2);
  await expect(backlink(page, 'Only a topic')).toBeFocused();
}));

test('with no room beside the text the panel lies over it, until it is done with', () => onVault(async ({ page }) => {
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await expect(countButton(page)).toHaveText('3 backlinks');
  await expect(panel(page), 'it never opens by itself').toBeHidden();
  const wide = await measure(page);
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle(page)).toHaveAccessibleName('Show outline and backlinks');

  await toggle(page).click();
  await expect(panel(page)).toBeVisible();
  expect(await measure(page), 'the text is as wide as it was').toBe(wide);
  expect(await beside(page)).toBe(false);
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
  await focusIn(page, PANEL);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await expect(toggle(page)).toBeFocused();

  // a press on the page, which the writer goes on in
  await page.keyboard.press('Enter');
  await focusIn(page, PANEL);
  await page.locator(`${EDITOR} .cm-line`, { hasText: 'Opening, line 1.' }).click({ position: { x: 20, y: 5 } });
  await expect(panel(page)).toBeHidden();
  await expect(page.locator(EDITOR)).toBeFocused();

  // its own button
  await toggle(page).click();
  await panel(page).getByRole('button', { name: 'Close outline and backlinks' }).click();
  await expect(panel(page)).toBeHidden();
  await expect(toggle(page)).toBeFocused();

  // the keyboard gone back out of it: what it would lie over is not to have the focus unseen
  await page.keyboard.press('Enter');
  await heading(page, 'This week').focus();
  for (let i = 0; i < 4 && await panel(page).isVisible(); i++) await page.keyboard.press('Shift+Tab');
  await expect(panel(page)).toBeHidden();
  await focusIn(page, '.hoard-col-scroll');

  // the count opens it at the backlinks, and Esc goes back to it
  await countButton(page).click();
  await expect(panel(page).getByRole('heading', { name: 'Backlinks 3' })).toBeFocused();
  await expect(backlink(page, 'Low Water')).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(countButton(page)).toBeFocused();

  // a heading and a note, each gone to
  await toggle(page).click();
  await heading(page, 'Neap tides').click();
  await expect(panel(page)).toBeHidden();
  await inSight(page, 'Neap tides');
  await expect(page.locator(EDITOR)).toBeFocused();
  await toggle(page).click();
  await backlink(page, 'The chain').click();
  await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('The chain');
  await expect(panel(page)).toBeHidden();
  await focusIn(page, '#notes-page');
}, { width: 1024 }));

test('Esc in a panel beside the text means what it means on the page', () => onVault(async ({ page }) => {
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await expect(panel(page)).toBeVisible();
  await toggle(page).focus();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeHidden();
  await expect(toggle(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeVisible();
  await expect(toggle(page), 'it takes no focus where it is in nobody\'s way').toBeFocused();
  await heading(page, 'This week').focus();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeVisible();
  await expect(row(page, 'Harbour bells')).toBeFocused();
}));

test('shown or hidden beside the text is remembered, and the window\'s width does not change it', async () => {
  let vault = await launchVault({ notes: NOTES });
  try {
    let { page } = vault;
    await size(vault, 1440);
    await openNote(page, 'Harbour bells', 'Lore', 'Coast');
    await expect(panel(page)).toBeVisible();
    // no room, and room again
    await heading(page, 'This week').focus();
    await size(vault, 1100);
    await expect(panel(page)).toBeHidden();
    await expect(toggle(page), 'what had the keyboard went').toBeFocused();
    await size(vault, 1440);
    await expect(panel(page)).toBeVisible();
    await panel(page).getByRole('button', { name: 'Close outline and backlinks' }).click();
    await expect(panel(page)).toBeHidden();
    await expect(toggle(page)).toBeFocused();
    // over the page is for now, and says nothing of beside it
    await size(vault, 1100);
    await toggle(page).click();
    await expect(panel(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await vault.fixture.close({ remove: false });

    vault = await launchVault({ profile: vault.profile });
    ({ page } = vault);
    await size(vault, 1440);
    await openNote(page, 'Harbour bells', 'Lore', 'Coast');
    await expect(countButton(page)).toHaveText('3 backlinks');
    await expect(panel(page)).toBeHidden();
    await toggle(page).click();
    await expect(panel(page)).toBeVisible();
  } finally {
    await vault.fixture.close();
  }
});

test('the one panel goes with the page between the Notes screen and a book', () => onVault(async ({ page }) => {
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await expect(panel(page)).toBeVisible();
  await seedBook(page, '<p>A line of the book.</p>');
  await page.evaluate((id) => window.hoard.wiki.pane.open(id), BELLS);
  await expect(page.locator('#split-column .hoard-wiki-title')).toHaveText('Harbour bells');
  await expect(page.locator(PANEL)).toHaveCount(1);
  await expect(panel(page), 'hidden beside a book until it is asked for').toBeHidden();
  await expect(countButton(page)).toHaveText('3 backlinks');
  const wide = await measure(page);
  await toggle(page).click();
  await expect(page.locator(`#split-column ${PANEL}`)).toBeVisible();
  expect(await measure(page)).toBe(wide);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await expect(toggle(page)).toBeFocused();
  await expect(page.locator('#split-column .hoard-wiki-title'), 'Esc closed the panel alone').toBeVisible();

  await toggle(page).click();
  await expect(page.locator(PANEL)).toBeVisible();
  await page.locator('#back-to-shelf').click();
  await placeButton(page, 'notes').click();
  await expect.poll(() => showing(page)).toBe('notes');
  await expect(page.locator(`#notes-page ${PANEL}`)).toBeVisible();
  await expect(page.locator(PANEL)).toHaveCount(1);
  await expect.poll(() => outline(page)).toEqual(OUTLINE);
}));

test('the palette shows and hides it, and says why where it cannot', () => onVault(async ({ page }) => {
  const WORDS = 'Show or hide outline and backlinks';
  await expect(toggle(page)).toBeHidden();
  await openPalette(page);
  await page.locator(FIELD).fill(WORDS);
  expect(await commands(page)).toEqual([expect.objectContaining({ words: WORDS, key: '', works: false })]);
  await page.keyboard.press('Enter');
  await expect(page.locator('#command-palette')).toContainText('Open a note first.');
  await page.keyboard.press('Escape');

  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await editAt(page, 'Opening, line 1.');
  await run(page, WORDS);
  await expect(panel(page)).toBeHidden();
  await expect(page.locator(EDITOR)).toBeFocused();
  await run(page, WORDS);
  await expect(panel(page)).toBeVisible();
  await expect(page.locator(EDITOR)).toBeFocused();
}));

test('every control has a name and room for a finger, and the text no less room at any size of the window or of NEO', () => onVault(async (vault) => {
  const { page } = vault;
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await expect(panel(page).locator('.hoard-backlink')).toHaveCount(3);
  const small = await page.locator(`${PANEL} button, .hoard-panel-toggle, .hoard-note-meta button`).evaluateAll((els) => els.filter((el) => el.checkVisibility()).flatMap((el) => {
    const { width, height } = el.getBoundingClientRect();
    const name = el.getAttribute('aria-label') ?? el.textContent.trim();
    return name && width >= 43.5 && height >= 43.5 ? [] : [`${name}: ${width} by ${height}`];
  }));
  expect(small).toEqual([]);
  for (const zoom of ['1', '1.25', '1.5']) {
    await page.evaluate((zoom) => { document.documentElement.style.setProperty('--ui-zoom', zoom); }, zoom);
    let shown = 0;
    for (let width = 1000; width <= 1900; width += 60) {
      await size(vault, width);
      const open = await panel(page).isVisible();
      if (!open) continue;
      shown++;
      expect(await measure(page), `the text at ${width} px, zoom ${zoom}`).toBe(578);
      expect(await beside(page)).toBe(true);
    }
    expect(shown, `shown at some width at zoom ${zoom}`).toBeGreaterThan(0);
    expect(shown, `hidden at some width at zoom ${zoom}`).toBeLessThan(16);
  }
}));

/** What stands on the line of the caret, before it and after. */
const atCaret = (page) => page.evaluate(() => {
  const { anchorNode, anchorOffset } = getSelection();
  const line = (anchorNode.nodeType === 1 ? anchorNode : anchorNode.parentElement).closest('.cm-line, .hoard-wiki-page > p');
  const before = document.createRange();
  before.selectNodeContents(line);
  before.setEnd(anchorNode, anchorOffset);
  return [before.toString(), line.textContent.slice(before.toString().length)];
});
/** The note changed and a heading picked in one task, before any frame and any timer. Answers with the outline it was picked from. */
const changeThenPick = (page, selector, [command, value], words) => page.evaluate(([selector, panel, command, value, words]) => {
  document.querySelector(selector).focus();
  document.execCommand(command, false, value);
  // once the editor has heard of it
  return new Promise((resolve) => {
    queueMicrotask(() => {
      const rows = [...document.querySelectorAll(`${panel} .hoard-outline-row`)];
      const all = rows.map((el) => el.textContent);
      const row = rows[all.indexOf(words)];
      row.focus();
      row.click();
      resolve(all);
    });
  });
}, [selector, PANEL, command, value, words]);
async function inRaw(page, words) {
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await expect.poll(() => outline(page)).toEqual(OUTLINE);
  await editAt(page, words);
  await page.keyboard.press('Control+Shift+H');
  await expect(page.locator(EDITOR)).toContainText('<h2>This week</h2>');
  // with its tags the line may wrap: the press is on its last row, so that End is the line's end
  const line = page.locator(`${EDITOR} .cm-line`, { hasText: words });
  await line.click({ position: { x: 20, y: (await line.boundingBox()).height - 5 } });
  await page.keyboard.press('End');
}
const SPRING = ['<h3>', 'Spring <em>tides</em></h3>'];

for (const [after, act] of Object.entries({
  Enter: (page) => page.keyboard.press('Enter'),
  'more pasted lines': (page) => page.evaluate((selector) => {
    const data = new DataTransfer();
    data.setData('text/plain', '\n<p>One.</p>\n<p>Two.</p>\n<p>Three.</p>');
    document.querySelector(selector).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, EDITOR),
  'a turn of the wheel': async (page) => { await page.locator(EDITOR).hover(); await page.mouse.wheel(0, 90); },
})) {
  test(`raw HTML: a heading typed is listed though ${after} came straight after it, and a later one is gone to`, () => onVault(async ({ page }) => {
    await inRaw(page, 'Opening, line 1.');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('<h2>Q</h2>');
    await act(page);
    await expect.poll(() => outline(page)).toEqual(['Q', ...OUTLINE]);
    await heading(page, 'Spring tides').click();
    await expect.poll(() => atCaret(page)).toEqual(SPRING);
  }));
}

test('raw HTML: a heading picked before the list is read again is gone to where it now stands', () => onVault(async ({ page }) => {
  const names = OUTLINE.map((name) => name.replace('.', ''));
  await inRaw(page, 'Opening, line 1.');
  await page.keyboard.press('Enter');
  const picked = await changeThenPick(page, EDITOR, ['insertText', '<h2>Longer than any</h2><p>words before it</p>'], 'Spring tides');
  expect(picked, 'not read again yet').toEqual(names);
  expect(await atCaret(page)).toEqual(SPRING);
  expect(await outline(page)).toEqual(['Longer than any', ...OUTLINE]);
  await expect.poll(() => current(page)).toBe('Spring tides');

  // and one that has gone is not gone to
  await page.keyboard.press('Control+Home');
  await editAt(page, 'Longer than any');
  await page.keyboard.press('Control+Shift+End');
  const said = [];
  page.on('console', (message) => { if (/note panel/.test(message.text())) said.push(message.text()); });
  expect(await changeThenPick(page, EDITOR, ['delete'], 'Spring tides')).toEqual(['Longer than any', ...names]);
  await focusIn(page, PANEL);
  expect(await outline(page)).toEqual(['Longer than any']);
  expect(await atCaret(page)).toEqual([expect.stringMatching(/words before it<\/p>$/), '']);
  expect(said).toEqual([]);
}));

test('a heading under a press stays under it, though the list was to be read again meanwhile', () => onVault(async ({ page }) => {
  await inRaw(page, 'Opening, line 1.');
  const { x, y, width, height } = await heading(page, 'Spring tides').boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('<h2>Q</h2>');
  await page.mouse.down();
  await page.waitForTimeout(600);
  await page.mouse.up();
  await expect.poll(() => atCaret(page)).toEqual(SPRING);
  expect(await outline(page)).toEqual(['Q', ...OUTLINE]);
}));

test('on the page and on a page of NEO\'s own, a heading picked before the next frame is gone to where it now stands', () => onVault(async ({ page }) => {
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await expect.poll(() => outline(page)).toEqual(OUTLINE);
  await editAt(page, 'Opening, line 1.');
  await changeThenPick(page, EDITOR, ['insertText', ' And a good deal more is said here than was.'], 'Reading them');
  await expect(page.locator(EDITOR)).toContainText('a good deal more');
  expect(await atCaret(page)).toEqual(['', 'Reading them']);
  await inSight(page, 'Reading them');

  await openNote(page, 'Ada Vell', 'Wiki');
  await expect.poll(() => outline(page)).toEqual(['Her lamp', '.Its oil']);
  await heading(page, 'Her lamp').click();
  expect(await changeThenPick(page, `${PAGE} .hoard-wiki-page`, ['insertText', 'By '], 'Its oil')).toEqual(['Her lamp', 'Its oil']);
  expect(await atCaret(page)).toEqual(['', 'Its oil']);
  expect(await outline(page)).toEqual(['By Her lamp', '.Its oil']);
}));

test('the palette hides the panel that lies over the page, and leaves it as it was when nothing is run', () => onVault(async ({ page }) => {
  const WORDS = 'Show or hide outline and backlinks';
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await editAt(page, 'Opening, line 1.');
  await expect(panel(page)).toBeHidden();
  await openPalette(page);
  await page.keyboard.press('Escape');
  await expect(panel(page), 'nor does it show by itself').toBeHidden();
  await expect(page.locator(EDITOR)).toBeFocused();

  for (let i = 0; i < 2; i++) {
    await run(page, WORDS);
    await expect(panel(page)).toBeVisible();
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
    await focusIn(page, `${PANEL} .hoard-outline-row`);
    // left alone, by its key and by a press outside it
    await openPalette(page);
    await page.keyboard.press('Escape');
    await expect(page.locator(PALETTE)).toHaveCount(0);
    await expect(panel(page)).toBeVisible();
    await focusIn(page, `${PANEL} .hoard-outline-row`);
    // and where nothing had the focus, though the caret is still in the note
    await page.evaluate(() => document.activeElement.blur());
    await openPalette(page);
    await page.mouse.click(5, 5);
    await expect(page.locator(PALETTE)).toHaveCount(0);
    await expect(panel(page)).toBeVisible();
    await focusIn(page, PANEL);

    if (i === 0) await run(page, WORDS);
    else {
      await openPalette(page);
      await page.locator(FIELD).fill(WORDS);
      await page.locator(`${PALETTE} .palette-row`).first().click();
    }
    await expect(panel(page)).toBeHidden();
    await expect(page.locator(EDITOR), 'back to where it was asked for').toBeFocused();
  }
  // the page's own taking of the focus still puts it away
  await run(page, WORDS);
  await page.locator(EDITOR).focus();
  await expect(panel(page)).toBeHidden();
}, { width: 1024 }));

test('the page column closed puts away the panel over its page, and has no Esc of the book\'s', () => onVault(async ({ page }) => {
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await seedBook(page, '<p>A line of the book.</p>');
  await page.evaluate((id) => window.hoard.wiki.pane.open(id), BELLS);
  await expect(countButton(page)).toHaveText('3 backlinks');
  await toggle(page).click();
  await expect(panel(page)).toBeVisible();
  const column = () => page.evaluate(() => NeoSplit.isOpen());
  /** Whether an Esc pressed with nothing in focus was kept from the rest of NEO. */
  const swallowed = () => page.evaluate(() => {
    document.activeElement?.blur();
    let heard = false;
    const hear = (e) => { heard = true; e.stopPropagation(); }; // the book's own would go to the shelf
    document.body.addEventListener('keydown', hear);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    document.body.removeEventListener('keydown', hear);
    return !heard;
  });
  await page.keyboard.press('Control+\\');
  await expect.poll(column).toBe(false);
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  expect(await swallowed()).toBe(false);
  await page.keyboard.press('Control+\\');
  await expect.poll(column).toBe(true);
  await expect(toggle(page)).toBeVisible();
  await expect(panel(page)).toBeHidden();
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  // it is there to be asked for, and then has its own Esc
  await toggle(page).click();
  await expect(panel(page)).toBeVisible();
  expect(await swallowed()).toBe(true);
  await expect(panel(page)).toBeHidden();
}));

test('the key named for a heading is the writer\'s own, and none is where there is none', () => onVault(async ({ page }) => {
  const give = (key) => page.evaluate((key) => { library.ownKeys = { 'note/heading2': key }; window.NeoPalette.readKeys(); }, key);
  await openNote(page, 'The old wall', 'Lore');
  await expect(panel(page)).toContainText('Press Ctrl+Alt+2 on a line');
  await give('CmdOrCtrl+Alt+K');
  await expect(panel(page)).toContainText('No headings yet. Press Ctrl+Alt+K on a line to make it one.');
  await give(null);
  await expect(panel(page)).toContainText('No headings yet.');
  await expect(panel(page)).not.toContainText('Press');
  // read anew with the note, too
  await give('CmdOrCtrl+Alt+J');
  await openNote(page, 'The chain');
  await expect(panel(page)).toContainText('Press Ctrl+Alt+J on a line');
}));

test('Try again, gone once the list is read, leaves the focus at the name of the list', () => onVault(async ({ app, page }) => {
  await answers(app, { 'pages.backlinks': 'fail' });
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  const again = panel(page).getByRole('button', { name: 'Try again' });
  await again.focus();
  await page.waitForTimeout(1500);
  await expect(again, 'a list that fails again leaves it').toBeFocused();
  await answers(app, {});
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(panel(page).locator('.hoard-backlink')).toHaveCount(3);
  await expect(again).toBeHidden();
  await expect(panel(page).getByRole('heading', { name: 'Backlinks 3' })).toBeFocused();
}));

test('words with the signs of HTML in them are shown as they are written', () => onVault(async ({ page }) => {
  await openNote(page, 'Marked up', 'Lore');
  await expect.poll(() => outline(page)).toEqual(['Ropes <i>& knots']);
  const link = panel(page).locator('.hoard-backlink');
  await expect(link.locator('strong')).toHaveText('A <b>');
  await expect(link.locator('.hoard-backlink-words')).toHaveText('Use <u>care</u> with the marked <s> page here.');
  await expect(link.locator('u')).toHaveText(['marked <s> page']);
  await expect(panel(page).locator('b:not(h3 > b), i, s')).toHaveCount(0);
}));

test('trouble that comes late is not another note\'s', () => onVault(async ({ app, page }) => {
  await answers(app, { 'pages.backlinks': 'fail late' });
  await openNote(page, 'Harbour bells', 'Lore', 'Coast');
  await expect.poll(() => holding(app)).toBe(1);
  await answers(app, {});
  await openNote(page, 'The old wall');
  await expect(countButton(page)).toHaveText('0 backlinks');
  await page.waitForTimeout(1500);
  const changes = await watched(page);
  await release(app);
  await page.waitForTimeout(500);
  expect(await changes()).toBe(0);
  await expect(panel(page).getByRole('alert')).toBeHidden();
  await expect(panel(page)).toContainText('No notes link here yet.');
}));

test('a note begun from a link says why nothing is listed, and lists the note the link is in once its file is made', async () => {
  await onVault(async ({ page }) => {
    await openNote(page, 'The pier', 'Lore');
    await page.locator(`${EDITOR} .hne-link-missing`).click();
    await expect(panel(page)).toContainText('This note is made once you write in it.');
    await expect(panel(page).getByRole('button', { name: 'Try again' })).toBeHidden();
    await expect(countButton(page)).toBeHidden();
    // past the panel's second look, which would find the file on its own
    await page.waitForTimeout(3000);
    await page.keyboard.type('Tarred black.');
    await expect(backlink(page, 'The pier')).toContainText('The pier ends at the Signal hut nobody has seen.');
    await expect(panel(page)).not.toContainText('This note is made once');
    // the keyboard is still in the note
    await page.keyboard.type(' Locked.');
    await expect(page.locator(EDITOR)).toContainText('Tarred black. Locked.');
  });
});
