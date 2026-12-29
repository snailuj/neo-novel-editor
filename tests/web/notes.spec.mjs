// Rule: on a phone the vault's notes can be listed, read and written in, one side of the Notes
// screen at a time; what is typed reaches the file, and what cannot be sent is kept and said.
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { note, vault } from './support.mjs';

/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.PHONE_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `notes-${name}.png`) }); };

const HARBOUR = 'lore/Lamp Harbour.html';
const OWN = 'inbox/Own.html';
const SEAL = 'lore/Seal.html';
const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`projects/Plan ${String(i).padStart(2, '0')}.html`, note(`Plan ${i}`, '<p>A plan.</p>', 'project')]));
const FULL = 'Words that go on to the far edge of the box and past it, so that each line of them is a full one, '.repeat(3);
const PIECES = 'lore/Pieces.html';
let v;
test.beforeEach(async () => {
  v = await vault({
    [HARBOUR]: note('Lamp Harbour', '<p>A harbour of nine lamps, seen from <a href="Wren.html">the ferry</a>.</p>\n<h2>Lamps</h2>\n<p>The last line.</p>'),
    'lore/Wren.html': note('Wren', '<p>Wren keeps the ferry book.</p>'),
    [OWN]: '<p data-block="b1">First own line.</p><p data-block="b2">Second own line.</p>',
    [SEAL]: note('Seal', '<h2>Winter</h2>\n<ul><li>Fish</li></ul>\n<h2>Lamps</h2>\n<p>The last line.</p>'),
    [PIECES]: note('Pieces', `<div>${FULL}</div>\n<p>${FULL}</p>\n<details open><summary>${FULL}</summary><p>${FULL}</p></details>\n<div>Short.</div>
<table><tr><th>${FULL}</th><th>Lamp</th></tr><tr><td><a href="Wren.html">${FULL}</a></td><td>Ninth</td></tr></table>\n<ul><li>${FULL}</li></ul>\n<pre>${FULL}</pre>\n<div><pre>${FULL}</pre></div>\n<p>The end.</p>`),
    'inbox/Buy string.html': note('Buy string', '<p>Blue.</p>', 'inbox'),
    ...many,
  });
});
test.afterEach(async () => { await v?.close(); });

const row = (page, key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
const list = (page) => page.locator('#notes-left');
const body = (page) => page.locator('#notes-page .hoard-col-inner');
const all = (page) => page.getByRole('button', { name: 'All notes' });
/** What a note's page says of its saving. */
const word = (page) => page.locator('#notes-page .hoard-note-save');

/** The note opened from the list, by its row. */
async function open(page, id) {
  const folder = id.split('/')[0];
  await expect(row(page, folder)).toBeVisible();
  if (!await row(page, id).isVisible()) await row(page, folder).tap();
  await row(page, id).tap();
  await expect(body(page)).toBeVisible();
}
/** A note opens to read on a phone, and is typed in once Edit is pressed. */
const edit = (page) => page.getByRole('button', { name: 'Edit', exact: true }).tap();
async function typeIn(page, words) {
  await edit(page);
  await page.locator('.hoard-note-editor').getByText('The last line.').tap();
  await page.keyboard.press('End');
  await page.keyboard.type(words);
}

test('the list and the note take the screen in turn, and Back and All notes return to the row left', async () => {
  const { page, errors } = await v.phone();
  await expect(list(page)).toBeVisible();
  await expect(body(page)).toBeHidden();
  await shot(page, 'list');
  await open(page, HARBOUR);
  await expect(body(page)).toContainText('A harbour of nine lamps');
  await expect(list(page)).toBeHidden();
  await shot(page, 'note');
  // a link goes on to its note, and stays on that side
  await page.locator('.hoard-note-editor .hne-link', { hasText: 'the ferry' }).tap();
  await expect(body(page)).toContainText('Wren keeps the ferry book.');
  await all(page).tap();
  await expect(list(page)).toBeVisible();
  await expect(body(page)).toBeHidden();
  await expect(row(page, 'lore/Wren.html')).toBeFocused();

  // a list scrolled down is found where it was left
  await open(page, 'projects/Plan 35.html');
  await page.goBack();
  await expect(row(page, 'projects/Plan 35.html')).toBeInViewport();
  await expect(body(page)).toBeHidden();
  expect(errors).toEqual([]);
});

test('nothing reaches past the sides of a small screen, and every control is big enough to press', async () => {
  const { page } = await v.phone({ device: 'iPhone SE' });
  const wrong = () => page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('#notes-view :is(button, input, a, h1, h2, p)')) {
      const box = el.getBoundingClientRect();
      if (!box.width || !el.checkVisibility({ visibilityProperty: true })) continue;
      const name = `${el.className || el.id}: ${el.textContent.trim().slice(0, 30)}`;
      if (box.left < -0.5 || box.right > innerWidth + 0.5) out.push(`${name} is ${Math.round(box.left)} to ${Math.round(box.right)} of ${innerWidth}`);
      if (el.matches('input') && parseFloat(getComputedStyle(el).fontSize) < 16) out.push(`${name} makes Safari zoom in`);
    }
    return out;
  });
  await expect(row(page, 'lore')).toBeVisible();
  expect(await wrong()).toEqual([]);
  await open(page, HARBOUR);
  await expect(body(page)).toContainText('nine lamps');
  expect(await wrong()).toEqual([]);
  // the toolbar's buttons: 44px, and none over another
  const boxes = await page.evaluate(() => [...document.querySelectorAll('#notes-all, #notes-page .hoard-col-bar button')].filter((b) => b.checkVisibility()).map((b) => { const { left, right, height } = b.getBoundingClientRect(); return { name: b.getAttribute('aria-label') || b.textContent, left, right, height }; }).sort((a, b) => a.left - b.left));
  expect(boxes.length).toBeGreaterThan(3);
  for (const [i, box] of boxes.entries()) {
    expect(box.height, box.name).toBeGreaterThanOrEqual(44);
    if (i) expect(box.left, `${box.name} beside ${boxes[i - 1].name}`).toBeGreaterThanOrEqual(boxes[i - 1].right - 0.5);
  }
});

test('no letter of a note lies under a control while the caret is nowhere in it', async () => {
  const { page } = await v.phone();
  await open(page, PIECES);
  await edit(page);
  await expect(page.locator('.hoard-note-editor .hne-block')).toHaveCount(4);
  for (const width of [390, 1200]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    const { covered, letters, wide, controls } = await page.evaluate(() => {
      const note = document.querySelector('.hoard-note-editor .cm-content');
      const CONTROL = 'button, input, select, [role=button], .hne-table-strip';
      const walker = document.createTreeWalker(note, NodeFilter.SHOW_TEXT);
      const covered = [];
      let letters = 0;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const own = node.parentElement;
        if (own.closest(CONTROL)) continue;
        for (let i = 0; i < node.length; i++) {
          if (!node.data[i].trim()) continue;
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          let box = range.getBoundingClientRect();
          if (!box.width) continue;
          if (box.top < 150 || box.bottom > innerHeight - 150) {
            own.closest('.hoard-col-scroll').scrollTop += box.top - innerHeight / 2;
            box = range.getBoundingClientRect();
          }
          const control = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest(CONTROL);
          letters += 1;
          if (control) covered.push(`${node.data[i]} of "${node.data.slice(0, 20)}" under ${control.textContent}`);
        }
      }
      const wide = [...note.children].filter((el) => el.getBoundingClientRect().right > document.querySelector('#notes-page .hoard-col-inner').getBoundingClientRect().right + 1).map((el) => el.className);
      return { covered, letters, wide, controls: [...note.querySelectorAll('.hne-block-edit')].filter((b) => b.getClientRects().length).length };
    });
    expect(wide, `wider than the column at ${width}`).toEqual([]);
    expect(covered, `at ${width}`).toEqual([]);
    expect(letters).toBeGreaterThan(1000);
    expect(controls).toBeGreaterThan(3);
    await shot(page, `pieces-${width}`);
  }
});

test('words typed in a note are in its file, as the writer\'s, and only those', async () => {
  const { page, errors } = await v.phone();
  const before = v.read(HARBOUR);
  await open(page, HARBOUR);
  await typeIn(page, ' And a tenth.');
  await shot(page, 'typing');
  await expect.poll(() => v.read(HARBOUR)).toBe(before.replace('The last line.', 'The last line. And a tenth.'));
  await page.goBack();
  await open(page, HARBOUR);
  await expect(body(page)).toContainText('The last line. And a tenth.');
  expect(errors).toEqual([]);
});

test('words typed with no connection are said to be unsaved, go when the connection returns, and outlast a reload', async () => {
  const { context, page } = await v.phone();
  await open(page, HARBOUR);
  await typeIn(page, ' Typed');
  await expect.poll(() => v.read(HARBOUR)).toContain('line. Typed');
  await context.setOffline(true);
  await page.keyboard.type(' in the tunnel.');
  await expect(word(page)).toHaveText('Offline', { timeout: 15_000 });
  await shot(page, 'offline');
  expect(v.read(HARBOUR)).not.toContain('tunnel');
  // still in front of the writer when the connection returns: nothing more to do
  await context.setOffline(false);
  await expect.poll(() => v.read(HARBOUR), { timeout: 20_000 }).toContain('line. Typed in the tunnel.');
  await expect(word(page)).toHaveText(/^Saved/);
  await context.setOffline(true);
  await page.keyboard.type(' And out.');
  await expect(word(page)).toHaveText('Offline', { timeout: 15_000 });
  await context.setOffline(false);
  await page.reload();
  await open(page, HARBOUR);
  await expect.poll(() => v.read(HARBOUR)).toContain('The last line. Typed in the tunnel. And out.');
});

for (const [kind, id, line, lines] of [['a note', HARBOUR, 'The last line.', '.hoard-note-editor .cm-line'], ['a page of NEO\'s own', OWN, 'Second own line.', 'p']]) {
  test(`in ${kind}, the warning that a save failed goes with the save that makes it good, and no other goes with it`, async () => {
    const { context, page } = await v.phone();
    await open(page, id);
    if (id === HARBOUR) await edit(page);
    await body(page).locator(lines, { hasText: line }).tap();
    await page.keyboard.press('End');
    for (const [words, other] of [[' One.', ''], [' Two.', 'Something else to know.']]) {
      await context.setOffline(true);
      await page.keyboard.type(words);
      if (id === HARBOUR) await expect(word(page)).toHaveText('Offline', { timeout: 15_000 });
      else await expect.poll(() => alerts(page), { timeout: 15_000 }).toEqual([expect.stringContaining('was not saved')]);
      if (other) await page.locator('#notes-page .hoard-pane-marks [role=alert]').first().evaluate((el, text) => { el.textContent = text; }, other);
      await context.setOffline(false);
      await expect.poll(() => v.read(id), { timeout: 20_000 }).toContain(words);
      await expect.poll(() => alerts(page)).toEqual(other ? [other] : []);
      if (id === HARBOUR) await expect(word(page)).toHaveText(/^Saved/);
    }
  });
}

/** The server does what `channel` asks `n` times, and the page never hears of it. */
async function loseAnswers(page, channel, n) {
  let left = n;
  await page.route(`**/v1/ops/${channel}`, async (route) => {
    if (left-- <= 0) return route.continue();
    await route.fetch();
    return route.abort('connectionreset');
  });
}
const alerts = (page) => page.locator('#notes-page .hoard-pane-marks [role=alert]').evaluateAll((all) => all.map((el) => el.textContent).filter(Boolean));
/** What a phone does with a page as another app comes in front of it. */
const hide = (page) => page.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
  delete document.visibilityState;
});
const show = (page) => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
/** The words kept in the browser for a note, whatever they are kept as. */
const keptFor = async (context, id) => (await context.storageState()).origins.flatMap((o) => o.localStorage)
  .filter(({ name }) => name.startsWith('hoard-')).map(({ value }) => JSON.stringify(JSON.parse(value)[id] ?? '')).join();

test('a phone put down over a note says nothing of the note, read or written in', async () => {
  const { page, errors } = await v.phone();
  await open(page, HARBOUR);
  const before = v.read(HARBOUR);
  for (const words of ['', ' Typed.']) {
    if (words) {
      await typeIn(page, words);
      await expect.poll(() => v.read(HARBOUR)).toContain(`line.${words}`);
    }
    await hide(page);
    await show(page);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(1000);
    expect(await alerts(page)).toEqual([]);
    await expect(page.locator('#notes-page .hoard-note-beside')).toBeHidden();
    expect(v.read(HARBOUR)).toBe(before.replace('The last line.', `The last line.${words}`));
  }
  expect(errors).toEqual([]);
});

for (const [name, answer] of [['a server that hangs', () => {}], ['no connection', (route) => route.abort('internetdisconnected')]]) {
  test(`all that was typed with ${name} is kept in the browser as the phone is put down`, async () => {
    const { context, page } = await v.phone();
    for (const [id, line] of [[HARBOUR, 'The last line.'], [OWN, 'Second own line.']]) {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await open(page, id);
      await page.route('**/v1/ops/pages.edit', answer);
      if (id === HARBOUR) await edit(page);
      await body(page).locator(id === HARBOUR ? '.hoard-note-editor .cm-line' : 'p', { hasText: line }).tap();
      await page.keyboard.press('End');
      await page.keyboard.type(' One');
      await page.waitForTimeout(1500); // its save is under way
      await page.keyboard.type(' two');
      await hide(page);
      await expect.poll(() => keptFor(context, id)).toContain(`${line} One two`);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.goto('about:blank');
      await page.goBack();
    }
  });
}

test('two tabs keep the unsent words of two notes, neither losing the other\'s', async () => {
  const one = await v.phone();
  const two = await v.phone({ context: one.context });
  await one.context.route('**/v1/ops/pages.edit', (route) => route.abort('internetdisconnected'));
  await open(one.page, HARBOUR);
  await open(two.page, SEAL);
  for (const [{ page }, words] of [[one, ' First.'], [two, ' Second.'], [one, ' Third.']]) {
    if (words !== ' Third.') await typeIn(page, words);
    else await page.keyboard.type(words);
    await hide(page);
  }
  await expect.poll(() => keptFor(one.context, HARBOUR)).toContain('First. Third.');
  expect(await keptFor(one.context, SEAL)).toContain('Second.');
});

test('a line added, or a comment made, whose answers are lost is there once when the page hears again', async () => {
  const { page } = await v.phone();
  await open(page, OWN);
  await loseAnswers(page, 'pages.edit', 3);
  await body(page).getByText('Second own line.').tap();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Third typed line.');
  await expect.poll(() => alerts(page), { timeout: 15_000 }).toEqual([expect.stringContaining('the server does not answer')]);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForTimeout(1500);
  await page.keyboard.type(' More.');
  await expect.poll(() => v.read(OWN)).toContain('Third typed line. More.');
  const ids = [...v.read(OWN).matchAll(/data-block="([^"]*)"/g)].map(([, id]) => id);
  expect(ids).toHaveLength(3);
  expect(new Set(ids).size).toBe(3);

  await all(page).tap();
  await open(page, HARBOUR);
  await loseAnswers(page, 'marks.add', 3);
  await edit(page);
  await page.locator('.hoard-note-editor').getByText('The last line.').tap();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.getByRole('button', { name: 'Comment on selection' }).tap();
  await page.locator('.hoard-pane-marks textarea:visible').first().fill('Which line?');
  await page.getByRole('button', { name: 'Add comment' }).tap();
  await expect.poll(() => alerts(page), { timeout: 15_000 }).toEqual([expect.stringContaining('the server does not answer')]);
  await page.getByRole('button', { name: 'Add comment' }).tap();
  await expect(page.locator('#notes-page .hoard-mark')).toHaveCount(1);
  expect(JSON.parse(v.read(`.neo/marks/${HARBOUR}.json`)).marks).toHaveLength(1);
});

test('a new note asks nothing, opens to be written in and is made in the inbox', async () => {
  const { page, errors } = await v.phone();
  await row(page, 'lore').tap();
  await page.getByRole('button', { name: 'New note' }).tap();
  await expect(list(page)).toBeHidden();
  await page.locator('.hoard-note-editor .cm-content').tap();
  await page.keyboard.type('Tide Bell');
  await page.keyboard.press('Enter');
  await page.keyboard.type('It rings by itself.');
  await shot(page, 'new');
  const files = () => v.git('status', '--porcelain') + v.git('log', '--name-only', '--format=');
  await expect.poll(files).toContain('inbox/Tide Bell.html');
  await expect(body(page)).toContainText('Tide Bell');
  expect(errors).toEqual([]);
});

test('in a book, a page picked under Pages stands over the writing and Back closes it before the book', async () => {
  const { page, errors } = await v.phone();
  await page.locator('#places [data-place=books]').tap();
  await page.locator('#fr-name').fill('Wren Ashby');
  await page.locator('.fr-choice[data-style=pantser]').tap();
  await page.locator('#fr-done').tap();
  await page.locator('.new-book').first().tap();
  await expect(page.locator('#tp-title')).toBeFocused();
  await page.keyboard.type('Crossing');
  await page.keyboard.press('Enter');
  await page.locator('#pocket-chapters').tap();
  await page.getByRole('tab', { name: 'Pages' }).tap();
  const pane = page.locator('#nav-pane');
  await pane.locator('.hoard-tree-name[data-key=lore]').tap();
  await expect(pane).toHaveClass(/open/);
  await pane.locator(`.hoard-tree-name[data-key="${HARBOUR}"]`).tap();
  await expect(page.locator('#split-body')).toContainText('nine lamps');
  await expect(pane).not.toHaveClass(/open/);
  await page.goBack();
  await expect(page.locator('#split-body')).toBeHidden();
  await expect(page.locator('#editor-view')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#bookshelf-view')).toBeVisible();
  expect(errors).toEqual([]);
});
