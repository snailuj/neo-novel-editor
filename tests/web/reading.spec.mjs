// Rule: on a phone a note opens to read, with no keyboard and no caret, and is typed in only once
// Edit is pressed. A wide window, and a narrow one worked with a pointer, are ready to type in.
import { expect, test } from '@playwright/test';
import { devices } from 'playwright';
import path from 'node:path';
import { note, vault } from './support.mjs';

/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.PHONE_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

const HARBOUR = 'lore/Lamp Harbour.html';
const WREN = 'lore/Wren.html';
const WALL = 'lore/Sea wall.html';
const LONG = 'lore/Long wall.html';
/** One of NEO's own pages, which is typed in as it stands. */
const OWN = 'inbox/Own.html';
const BY = 'author="Quill" date="2026-11-02T08:15:00Z"';
const VAULT = {
  [OWN]: '<p data-block="b1">An own line.</p>',
  [HARBOUR]: note('Lamp Harbour', `<p>A harbour of nine lamps, seen from <a href="Wren.html">the ferry</a>.</p>
<h2>Lamps</h2>
<ul>
<li><input type="checkbox"> Trim the wicks</li>
</ul>
<div>The box holds oil.</div>
<table><tr><th>Lamp</th><th>Oil</th></tr><tr><td>Ninth</td><td>whale</td></tr></table>
<p>The last line.</p>`),
  [WREN]: note('Wren', '<p>Wren keeps the ferry book.</p>'),
  // long, so that the cards are out of sight below the words they are about
  [WALL]: note('Sea wall', `<p>The wall is older than the {${BY}~~chapel~>lamp house~~}.</p>\n<p>The keepers walk it at dusk.</p>\n${Array.from({ length: 40 }, (_, i) => `<p>Line ${i + 1} about the shingle.</p>`).join('\n')}`),
  [LONG]: note('Long wall', Array.from({ length: 60 }, (_, i) => `<p>Line ${i + 1} about the shingle.</p>`).join('\n')),
};

let v;
test.beforeEach(async () => { v = await vault(VAULT); });
test.afterEach(async () => { await v?.close(); });

const row = (page, key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
const text = (page) => page.locator('.hoard-note-editor .cm-content').first();
const title = (page) => page.locator('#notes-page .hoard-wiki-title');
const edit = (page) => page.locator('#notes-page').getByRole('button', { name: 'Edit', exact: true });
const done = (page) => page.locator('#notes-page').getByRole('button', { name: 'Done', exact: true });
const inText = (page) => page.evaluate(() => !!document.activeElement?.closest('.hoard-note-editor .cm-content'));

/** The note opened from the list, by its row, as a finger or a pointer does. */
async function open(page, id, press = 'tap') {
  const folder = id.split('/')[0];
  await expect(row(page, folder)).toBeVisible();
  if (!await row(page, id).isVisible()) await row(page, folder)[press]();
  await row(page, id)[press]();
  await expect(text(page)).toBeVisible();
  await expect(title(page)).toHaveText(path.basename(id, '.html'));
}
const back = (page) => page.getByRole('button', { name: 'All notes' }).tap();

/** To read: nothing to type in, nothing to type with, no caret, and the button that changes that. */
async function reads(page, what) {
  await expect(text(page), what).toHaveAttribute('contenteditable', 'false');
  await expect(edit(page), what).toBeVisible();
  await expect(done(page), what).toHaveCount(0);
  await expect(page.locator('.hoard-note-editor .cm-cursor:visible'), what).toHaveCount(0);
  expect(await inText(page), what).toBe(false);
}
async function typedIn(page, what) {
  await expect(text(page), what).toHaveAttribute('contenteditable', 'true');
  await expect(done(page), what).toBeVisible();
  await expect(edit(page), what).toHaveCount(0);
}
const tapLine = (page, words) => text(page).getByText(words).tap();

test('a note opens to read, a tap follows its link, and each note after it opens to read too', async () => {
  const { page, errors } = await v.phone();
  const before = v.read(HARBOUR);
  await open(page, HARBOUR);
  await reads(page, 'as it opens');
  await tapLine(page, 'The last line.');
  await page.keyboard.press('End');
  await page.keyboard.type(' Not typed.');
  await reads(page, 'after a tap on its words');
  // nothing to edit a piece of it with, and a box is not ticked
  await expect(page.getByRole('button', { name: 'Edit HTML' })).toHaveCount(0);
  await expect(page.locator('.hoard-note-editor .hne-table-strip')).toBeHidden();
  await page.locator('.hoard-note-editor .hne-task').tap();
  await shot(page, 'read-phone');
  await page.locator('.hoard-note-editor .hne-link', { hasText: 'the ferry' }).tap();
  await expect(title(page)).toHaveText('Wren');
  await reads(page, 'the note a link led to');
  expect(v.read(HARBOUR)).toBe(before);

  await edit(page).tap();
  await typedIn(page, 'once Edit is pressed');
  await back(page);
  await open(page, HARBOUR);
  await reads(page, 'another note, after one was typed in');
  await back(page);
  await open(page, WREN);
  await reads(page, 'the note that was typed in, opened again after another');
  expect(v.git('status', '--porcelain', '--', 'lore'), 'a note nobody typed in is not saved').toBe('');
  expect(errors).toEqual([]);
});

test('Edit makes a note ready to type in, with the keyboard in its text, and Done saves and goes back to reading', async () => {
  const { page, errors } = await v.phone();
  const before = v.read(HARBOUR);
  await open(page, HARBOUR);
  const box = await edit(page).boundingBox();
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  // pressed twice, as a hurried finger does, it is still typed in
  await edit(page).dblclick();
  await typedIn(page, 'Edit');
  expect(await inText(page), 'the keyboard is in the text').toBe(true);
  await expect(page.getByRole('button', { name: 'Edit HTML' })).toHaveCount(1);
  await tapLine(page, 'The last line.');
  await page.keyboard.press('End');
  await page.keyboard.type(' And a tenth.');
  await shot(page, 'edit-phone');
  // at once: the save that waits for a pause has not had one
  expect(v.read(HARBOUR)).toBe(before);
  const from = Date.now();
  await done(page).tap();
  await reads(page, 'Done');
  await expect.poll(() => v.read(HARBOUR), { intervals: [50], timeout: 700 - (Date.now() - from) }).toBe(before.replace('The last line.', 'The last line. And a tenth.'));
  await expect(text(page)).toContainText('The last line. And a tenth.');

  // the second press of a double one does nothing, so the button is pressed again only after a moment
  await page.waitForTimeout(700);
  // a box ticked leaves the caret where the writer had it
  await edit(page).tap();
  await typedIn(page, 'Edit again');
  await tapLine(page, 'A harbour of nine');
  await page.keyboard.press('End');
  await page.locator('.hoard-note-editor .hne-task').tap();
  await page.keyboard.type(' Still here.');
  await page.waitForTimeout(700);
  await done(page).tap();
  await reads(page, 'Done again');
  await expect.poll(() => v.read(HARBOUR)).toMatch(/the ferry<\/a>\. Still here\.<\/p>[\s\S]*<input type="checkbox" checked>/);

  // by keyboard: the button is a stop of its own, and Enter on it does what a tap does
  await page.locator('#notes-page .hoard-panel-toggle').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(edit(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await typedIn(page, 'Enter on Edit');
  expect(await inText(page)).toBe(true);
  await page.keyboard.type('Z');
  await expect.poll(() => v.read(HARBOUR)).toContain('Z');
  expect(errors).toEqual([]);
});

test('Edit puts the caret in the words in sight, and the page does not move', async () => {
  const { page } = await v.phone();
  await open(page, LONG);
  const scroller = page.locator('#notes-page .hoard-col-scroll');
  await text(page).getByText('Line 40 about').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  const top = await scroller.evaluate((el) => el.scrollTop);
  // a finger's tap where the button is: the driver's own tap scrolls to where a stuck toolbar began
  const button = await edit(page).boundingBox();
  await page.touchscreen.tap(button.x + button.width / 2, button.y + button.height / 2);
  await typedIn(page, 'Edit, far down a note');
  await page.keyboard.type('Here');
  await expect.poll(() => v.read(LONG)).toContain('Here');
  const line = Number(v.read(LONG).split('\n').find((l) => l.includes('Here')).match(/Line (\d+)|(\d+) about/).slice(1).find(Boolean));
  expect(line).toBeGreaterThanOrEqual(40);
  expect(line).toBeLessThanOrEqual(43);
  expect(Math.abs(await scroller.evaluate((el) => el.scrollTop) - top)).toBeLessThan(60);
});

test('turning the phone as someone types keeps the note typed in, with every letter and the caret', async () => {
  const { page, errors } = await v.phone();
  const portrait = page.viewportSize();
  const landscape = { width: portrait.height, height: portrait.width };
  const before = v.read(HARBOUR);
  const turn = async (to) => {
    await page.setViewportSize(to);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(to.width);
  };
  await open(page, HARBOUR);
  await reads(page, 'upright');
  await turn(landscape);
  // wide: ready to type, with no keyboard brought up and no button
  await expect(text(page)).toHaveAttribute('contenteditable', 'true');
  await expect(edit(page)).toHaveCount(0);
  await expect(done(page)).toHaveCount(0);
  expect(await inText(page)).toBe(false);
  await turn(portrait);
  await reads(page, 'upright again, with nothing typed');

  // begun in the wide window, with no button pressed
  await turn(landscape);
  await tapLine(page, 'The last line.');
  await page.keyboard.press('End');
  await page.keyboard.type(' One');
  await turn(portrait);
  await typedIn(page, 'turned upright while typing');
  expect(await inText(page)).toBe(true);
  await page.keyboard.type(' two');
  await turn(landscape);
  await page.keyboard.type(' three');
  await turn(portrait);
  await page.keyboard.type(' four.');
  await typedIn(page, 'turned twice more');
  await expect.poll(() => v.read(HARBOUR)).toBe(before.replace('The last line.', 'The last line. One two three four.'));
  expect(errors).toEqual([]);
});

/** Letters of a word a phone's keyboard is still making. */
async function halfComposed(page, word) {
  const cdp = await page.context().newCDPSession(page);
  for (let i = 1; i <= word.length; i++) await cdp.send('Input.imeSetComposition', { text: word.slice(0, i), selectionStart: i, selectionEnd: i });
  return (text) => cdp.send('Input.insertText', { text });
}

// Rule: turning the phone changes nothing of what is half typed: gone on with, the file is as if it had not turned.
const HALF_TYPED = [
  ['a note\'s name after [[', 'The last line. see <a href="Wren.html">Wren</a> tail', async (page, turn) => {
    await page.keyboard.type(' see [[Wr');
    await expect(page.getByRole('option', { name: 'Wren' })).toBeVisible();
    await turn();
    await page.keyboard.type('en');
    // the list takes no key just after it has changed
    await page.waitForTimeout(300);
    await page.keyboard.press('Enter');
    await page.keyboard.type(' tail');
  }],
  ['the address of a link', 'The last li<a href="https://example.org/long/address">ne.</a>', async (page, turn) => {
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Control+k');
    await page.keyboard.type('https://example.org/long');
    await turn();
    await page.keyboard.type('/address');
    await page.keyboard.press('Enter');
    // an Android phone has links to notes only (note-editor/phone.ts), so there the address is typed over the words
  }, 'The last lihttps://example.org/long/address</p>\n<p>'],
  ['a word the keyboard is still making', 'The last line. lamplight glows', async (page, turn) => {
    await page.keyboard.type(' ');
    const finish = await halfComposed(page, 'lampl');
    await turn();
    await finish('lamplight');
    await page.keyboard.type(' glows');
  }],
];
for (const device of ['Pixel 7', 'iPhone 13']) {
  for (const [what, made, type, onAndroid = made] of HALF_TYPED) {
    test(`turning a phone (${device}) in the middle of ${what} changes nothing of it`, async () => {
      const { page, errors } = await v.phone({ device });
      const upright = page.viewportSize();
      const before = v.read(HARBOUR);
      const expected = before.replace('The last line.', device === 'Pixel 7' ? onAndroid : made);
      const turned = async () => {
        for (const to of [{ width: 844, height: 390 }, upright]) {
          await page.setViewportSize(to);
          await expect(done(page)).toHaveCount(to === upright ? 1 : 0);
        }
      };
      for (const [how, turn] of [['not turned', async () => {}], ['turned and back', turned]]) {
        v.write(HARBOUR, before);
        await page.reload();
        await open(page, HARBOUR);
        await edit(page).tap();
        await tapLine(page, 'The last line.');
        await page.keyboard.press('End');
        await type(page, turn);
        await expect.poll(() => v.read(HARBOUR), how).toBe(expected);
      }
      expect(errors).toEqual([]);
    });
  }
}

test('Done pressed in the middle of a composed word keeps the word and goes back to reading, with no fault', async () => {
  for (const device of ['Pixel 7', 'iPhone 13']) {
    for (const [where, words, cell] of [['a paragraph', 'The last line.', false], ['a table cell', 'whale', true]]) {
      // the driver's own press moves the focus first; a press from a screen reader or a switch may not
      for (const [how, press] of [['a tap', (button) => button.tap()], ['a press that moves no focus', (button) => button.evaluate((el) => { el.click(); })]]) {
        const what = `${device}, ${where}, ${how}`;
        const { page, context, errors } = await v.phone({ device });
        await open(page, HARBOUR);
        const before = v.read(HARBOUR);
        await edit(page).tap();
        await tapLine(page, words);
        await page.keyboard.press('End');
        await page.keyboard.type(' ');
        await halfComposed(page, 'lampl');
        expect(await inText(page), what).toBe(true);
        await press(done(page));
        await reads(page, what);
        await expect.poll(() => v.read(HARBOUR), what).toBe(before.replace(words, `${words} lampl`));
        await expect(cell ? text(page).locator('td', { hasText: 'whale' }) : text(page), what).toContainText(`${words} lampl`);
        expect(errors, what).toEqual([]);
        v.write(HARBOUR, before);
        await context.close();
      }
    }
  }
});

test('a save with no connection says what will be done about it, which is true while the note is read, and is done with nothing pressed', async () => {
  const { context, page, errors } = await v.phone();
  await open(page, HARBOUR);
  const word = page.locator('#notes-page .hoard-note-save');
  const top = page.locator('#web-net');
  const said = 'Offline. Your words are kept on this phone and saved when it is back online with the note open.';
  let line = 'The last line.';
  for (const [words, first] of [[' Said before Done.', 'the warning'], [' Said after Done.', 'Done']]) {
    const before = v.read(HARBOUR);
    await edit(page).tap();
    await tapLine(page, 'The last line.');
    await page.keyboard.press('End');
    await context.setOffline(true);
    await page.keyboard.type(words);
    if (first === 'the warning') await expect(top, words).toHaveText(said, { timeout: 15_000 });
    await done(page).tap();
    await reads(page, words);
    await expect(top, words).toHaveText(said, { timeout: 15_000 });
    await expect(word, words).toHaveText('Offline');
    expect(v.read(HARBOUR)).toBe(before);
    await context.setOffline(false);
    await expect.poll(() => v.read(HARBOUR), { timeout: 20_000 }).toBe(before.replace(line, line += words));
    await expect(word, words).toHaveText(/^Saved/);
    await expect(top, words).toBeHidden();
    await reads(page, `${words} and saved`);
    // or Edit would be taken for the second press of a double one
    await page.waitForTimeout(700);
  }
  expect(errors).toEqual([]);
});

test('a page of NEO\'s own is typed in as before, with no button left over from the note before it', async () => {
  const { page } = await v.phone();
  await open(page, HARBOUR);
  await expect(edit(page)).toBeVisible();
  await back(page);
  await row(page, 'inbox').tap();
  await row(page, OWN).tap();
  await expect(page.locator('#notes-page .hoard-wiki-page')).toContainText('An own line.');
  await expect(page.locator('#notes-page .hoard-wiki-page')).toHaveAttribute('contenteditable', 'true');
  await expect(edit(page)).toHaveCount(0);
  await expect(done(page)).toHaveCount(0);
});

test('a wide screen, and a narrow window worked with a pointer, open a note ready to type in', async () => {
  for (const [name, device, size] of [['a narrow window on a desktop', 'Desktop Chrome', { width: 500, height: 800 }], ['a tablet', 'iPad (gen 7)', null]]) {
    expect(devices[device], device).toBeDefined();
    const { page, context } = await v.phone({ device });
    if (size) await page.setViewportSize(size);
    await open(page, HARBOUR, devices[device].hasTouch ? 'tap' : 'click');
    await expect(text(page), name).toHaveAttribute('contenteditable', 'true');
    await expect(edit(page), name).toHaveCount(0);
    await expect(done(page), name).toHaveCount(0);
    await context.close();
  }
});

test('the raw HTML of a note is typed in as before, and the note stays typed in after it', async () => {
  const { page } = await v.phone();
  await open(page, HARBOUR);
  await page.getByRole('button', { name: 'Page actions' }).tap();
  await page.getByText('Show raw HTML').tap();
  await expect(text(page)).toHaveAttribute('contenteditable', 'true');
  await expect(text(page)).toContainText('<p>The last line.</p>');
  await expect(edit(page)).toHaveCount(0);
  await expect(done(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Show live preview' }).tap();
  await typedIn(page, 'back from the raw HTML');
});

test('while a note is read its suggestions are accepted and words of it commented on, and nothing else is saved', async () => {
  const { page, errors } = await v.phone();
  const before = v.read(WALL);
  await open(page, WALL);
  await reads(page, 'a note with a suggestion');
  // words selected by a double tap are commented on
  await text(page).getByText('The keepers').dblclick({ position: { x: 45, y: 8 } });
  await page.getByRole('button', { name: 'Comment on selection' }).tap();
  await page.locator('.hoard-pane-marks textarea:visible').first().fill('Which keepers?');
  await page.getByRole('button', { name: 'Add comment' }).tap();
  await expect(page.locator('#notes-page .hoard-mark:not(.hoard-typed-card)')).toContainText('Which keepers?');
  expect(v.read(WALL)).toBe(before);
  await reads(page, 'a comment made');

  // a tap on the suggested words brings their card up over the text
  await text(page).locator('ins', { hasText: 'lamp house' }).tap();
  await expect(page.locator('#notes-page .hoard-typed-card.hoard-pinned')).toBeVisible();
  await reads(page, 'a card brought up');
  await page.locator('#notes-page .hoard-typed-card.hoard-pinned').getByRole('button', { name: 'Accept' }).tap();
  await expect.poll(() => v.read(WALL)).toBe(before.replace(`{${BY}~~chapel~>lamp house~~}`, 'lamp house'));
  await expect(text(page)).toContainText('older than the lamp house.');
  await reads(page, 'a suggestion accepted');
  await page.waitForTimeout(1500);
  expect(v.read(WALL)).toBe(before.replace(`{${BY}~~chapel~>lamp house~~}`, 'lamp house'));
  expect(errors).toEqual([]);
});
