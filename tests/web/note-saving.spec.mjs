// What the phone's page tells the writer of a note's saving, with taps and keys, and the on-screen
// keyboard over the lower part of the page. Rules, for each thing that can come of a save:
// - it is said beside the note, in sight above the keyboard, and the file is as it says;
// - the line being typed stays where it is on the screen, and nothing lies over it;
// - every button is big enough for a thumb, and leaves the keyboard up;
// - of two texts that cannot both be had, neither is lost;
// - a note gone from leaves nothing in the toolbar of what comes in its place, and is said not to be saved if it is not.
import { expect, test } from '@playwright/test';
import { note, vault } from './support.mjs';
import { pressOnCard } from '../support/save-card.mjs';

const HARBOUR = 'lore/Lamp Harbour.html';
const BELL = 'lore/Bell.html';
const TEXT = note('Lamp Harbour', '<p>A harbour of nine lamps.</p>\n<h2>Lamps</h2>\n<p>The last line.</p>');
const KEYBOARD = 300;
let v;
test.beforeEach(async () => { v = await vault({ [HARBOUR]: TEXT }); });
test.afterEach(async () => { await v?.close(); });

const row = (page, key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
const editor = (page) => page.locator('#notes-page .hoard-note-editor');
const word = (page) => page.locator('#notes-page .hoard-note-save');
const card = (page) => page.locator('#notes-page .hoard-note-card');
const top = (page) => page.locator('#web-net');
const button = (page, name) => page.locator('#notes-page').getByRole('button', { name, exact: true });
const change = (from, to) => {
  expect(v.read(HARBOUR)).toContain(from);
  v.write(HARBOUR, v.read(HARBOUR).replace(from, to));
};

async function open(page) {
  await expect(row(page, 'lore')).toBeVisible();
  if (!await row(page, HARBOUR).isVisible()) await row(page, 'lore').tap();
  await row(page, HARBOUR).tap();
  await expect(editor(page)).toContainText('harbour of');
}
/** The note open and typed in at the end of `line`, with the keyboard over the page. */
async function typing(line = 'The last line.', size = null) {
  const { page, context, errors } = await v.phone();
  if (size) await page.setViewportSize(size);
  await page.addInitScript(() => {
    const view = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { value: view });
  });
  await page.reload();
  await open(page);
  await button(page, 'Edit').tap();
  await editor(page).getByText(line).tap();
  await page.evaluate((covered) => { visualViewport.height = innerHeight - covered; visualViewport.dispatchEvent(new Event('resize')); }, KEYBOARD);
  await page.keyboard.press('End');
  await expect(word(page)).toBeAttached();
  return { page, context, errors, before: await typed(page) };
}
/** The line the caret is in: where it is, whether a press there hits it, and whether it is above the keyboard. */
const typed = (page) => page.evaluate((covered) => {
  const at = getSelection().focusNode;
  const line = (at instanceof Element ? at : at.parentElement).closest('.cm-line');
  const { top: from, bottom, left } = line.getBoundingClientRect();
  const hit = document.elementFromPoint(left + 4, (from + bottom) / 2);
  return { from, clear: line.contains(hit), above: bottom <= innerHeight - covered, typing: !!document.activeElement.closest('.hoard-note-editor') };
}, KEYBOARD);
/** That line is where it was, to the part of a pixel that a phone rounds a scroll by. */
async function stands(page, { from, ...was }) {
  const { from: now, ...is } = await typed(page);
  expect(is).toEqual(was);
  expect(Math.abs(now - from)).toBeLessThan(1);
}
/** `part` is all on the screen above the keyboard, and each of its buttons is big enough. */
async function inSight(page, part) {
  const seen = await part.evaluate((el, covered) => {
    const { top: from, bottom, left, right } = el.getBoundingClientRect();
    const small = [...el.querySelectorAll('button')].filter((b) => b.checkVisibility()).map((b) => ({ name: b.textContent, ...b.getBoundingClientRect().toJSON() })).filter(({ width, height }) => width < 44 || height < 44).map(({ name }) => name);
    return { inside: from >= 0 && left >= 0 && right <= innerWidth && bottom <= innerHeight - covered, small };
  }, KEYBOARD);
  expect(seen).toEqual({ inside: true, small: [] });
}

test('Saved, with its time, is in the toolbar while the note is typed in', async () => {
  const { page, errors, before } = await typing();
  await page.keyboard.type(' And a tenth.');
  await expect(word(page)).toHaveText('Editing');
  await expect(word(page)).toHaveText(/^Saved \d{1,2}[:.]\d\d/);
  expect(v.read(HARBOUR)).toBe(TEXT.replace('The last line.', 'The last line. And a tenth.'));
  await inSight(page, word(page));
  await stands(page, before);
  await expect(top(page)).toBeHidden();
  expect(errors).toEqual([]);
});

test('a save refused says why, with Save again, and the words are there after the page is opened again', async () => {
  const { page, before } = await typing();
  await page.route('**/v1/ops/pages.edit', (route) => route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ code: 'refused', message: 'the disk is full' }) }));
  await page.keyboard.type(' And a tenth.');
  await expect(card(page).getByRole('alert')).toHaveText('Your change was not saved: the disk is full. Your words are kept on this phone.');
  await expect(word(page)).toHaveText('Not saved');
  await inSight(page, card(page));
  await stands(page, before);
  await pressOnCard(button(page, 'Save again'), 'tap');
  await expect(word(page)).toHaveText('Not saved');
  await stands(page, before);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await pressOnCard(button(page, 'Save again'), 'tap');
  await expect(word(page)).toHaveText(/^Saved/);
  await expect(card(page)).toBeHidden();
  expect(v.read(HARBOUR)).toBe(TEXT.replace('The last line.', 'The last line. And a tenth.'));
  await stands(page, before);

  await page.route('**/v1/ops/pages.edit', (route) => route.abort('connectionrefused'));
  await page.keyboard.type(' An eleventh.');
  await expect(word(page)).toHaveText(/^(Not saved|Offline)$/, { timeout: 15_000 });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.goto('about:blank');
  await page.goBack();
  await open(page);
  await expect(editor(page)).toContainText('And a tenth. An eleventh.');
  await expect.poll(() => v.read(HARBOUR)).toContain('The last line. And a tenth. An eleventh.');
});

test('a change made on another device in another place is joined in, and said', async () => {
  const { page, before } = await typing();
  change('nine lamps.', 'ten lamps.</p>\n<p>One is out.');
  await page.keyboard.type(' And a tenth.');
  await expect(card(page).locator('.hoard-note-remark')).toHaveText('A change made elsewhere was added.');
  await expect(card(page).getByRole('button')).toHaveCount(0);
  await expect(word(page)).toHaveText(/^Saved/);
  expect(v.read(HARBOUR)).toMatch(/ten lamps\.<\/p>\n<p>One is out\.[^]*The last line\. And a tenth\./);
  await expect(editor(page)).toContainText('One is out.');
  await inSight(page, card(page));
  await stands(page, before);
});

for (const [what, spoil] of [
  ['a change was joined in', () => { change('nine lamps.', 'ten lamps.'); }],
  ['a choice is to be made', () => { change('The last line.', 'No line is the last.'); }],
]) {
  test(`Done, once ${what}: the title is in sight at the top of the note, with nothing over it`, async () => {
    const { page } = await typing();
    spoil();
    await page.keyboard.type(' And a tenth.');
    await expect(card(page)).toBeVisible();
    await button(page, 'Done').tap();
    await page.evaluate(() => { visualViewport.height = innerHeight; visualViewport.dispatchEvent(new Event('resize')); });
    await expect(button(page, 'Edit')).toBeVisible();
    await page.waitForTimeout(300);
    const { over, clear, moved } = await page.evaluate(() => {
      const title = document.querySelector('#notes-page .hoard-pane-title, #notes-page h1, #notes-page h2');
      const scroller = title.closest('.hoard-col-scroll');
      const moved = scroller.scrollTop;
      scroller.scrollTop = 0;
      const { left, top, bottom } = title.getBoundingClientRect();
      return { over: !!document.querySelector('.hoard-note-card.over:not([hidden])'), clear: title.contains(document.elementFromPoint(left + 4, (top + bottom) / 2)), moved };
    });
    expect({ over, clear }, `scrolled by ${moved}`).toEqual({ over: false, clear: true });
    if (what === 'a change was joined in') {
      const remark = page.locator('#notes-page .hoard-note-remark');
      await expect(remark).toHaveText('A change made elsewhere was added.');
      await expect(remark).toBeHidden({ timeout: 12_000 });
    } else await pressOnCard(button(page, 'Keep what I typed'), 'tap');
    await expect(card(page)).toBeHidden();
    await expect.poll(() => v.read(HARBOUR)).toContain('The last line. And a tenth.');
  });
}

test('a change made elsewhere waits for the word the on-screen keyboard is composing, and is joined in after it', async () => {
  const { page, context, before } = await typing();
  const ime = await context.newCDPSession(page);
  const compose = (text) => ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await page.keyboard.type(' And');
  await compose(' a');
  await compose(' a te');
  change('nine lamps.', 'ten lamps.</p>\n<p>One is out.');
  await expect.poll(() => v.read(HARBOUR)).toMatch(/One is out\.[^]*The last line\. And a te/);
  await page.waitForTimeout(1000);
  await expect(editor(page)).not.toContainText('One is out.');
  await expect(word(page)).not.toHaveText(/^Saved/);
  await compose(' a tent');
  await ime.send('Input.insertText', { text: ' a tenth' });
  await expect(editor(page)).toContainText('One is out.');
  await expect(editor(page)).toContainText('The last line. And a tenth');
  await stands(page, before);
  await page.keyboard.type('.');
  await expect.poll(() => v.read(HARBOUR)).toMatch(/One is out\.[^]*<p>The last line\. And a tenth\.<\/p>/);
  await expect(word(page)).toHaveText(/^Saved/);
});

for (const [chosen, back, inIt, out] of [
  ['Keep what I typed', 'Put back the file\'s text', 'The last line. And a tenth.', 'No line is the last.'],
  ['Use the file\'s text', 'Put back what I typed', 'No line is the last.', 'The last line. And a tenth.'],
]) {
  test(`a change in the same place shows both texts, and after ${chosen} the other can be put back`, async () => {
    const { page, before } = await typing();
    change('The last line.', 'No line is the last.');
    await page.keyboard.type(' And a tenth.');
    // no more than fits a phone's toolbar, for the card says the rest
    await expect(word(page)).toHaveText('Not saved');
    await expect(card(page).locator('.hoard-note-text')).toHaveText(['The last line. And a tenth.', 'No line is the last.']);
    await inSight(page, card(page));
    await stands(page, before);
    await pressOnCard(button(page, chosen), 'tap');
    await expect.poll(() => v.read(HARBOUR)).toContain(`<p>${inIt}</p>`);
    await expect(page.locator('#notes-page .hoard-note-beside-words')).toHaveText(out);
    await stands(page, before);
    await button(page, back).tap();
    await expect.poll(() => v.read(HARBOUR)).toContain(`<p>${out}</p>`);
    await expect(page.locator('#notes-page .hoard-note-beside-words')).toHaveText(inIt);
  });
}

test('on a small phone, where a card has no room beside the line being typed, the line is brought clear of it', async () => {
  const { page } = await typing('A harbour of nine lamps.', { width: 360, height: 640 });
  change('A harbour of nine lamps.', 'The lamps are out.');
  await page.keyboard.type(' And a tenth.');
  await expect(card(page).locator('.hoard-note-text')).toHaveCount(2);
  await inSight(page, card(page));
  const { from, ...is } = await typed(page);
  expect(is).toEqual({ clear: true, above: true, typing: true });
  expect(from).toBeGreaterThan(44);
});

test('a note removed elsewhere keeps its text on the page, and Save as a new note writes it', async () => {
  const { page, before } = await typing();
  v.remove(HARBOUR);
  await page.keyboard.type(' And a tenth.');
  await expect(word(page)).toHaveText('Not saved');
  await expect(card(page)).toContainText('This is the last text NEO read, with anything you typed since.');
  await inSight(page, card(page));
  await stands(page, before);
  await pressOnCard(button(page, 'Save as a new note'), 'tap');
  await expect(card(page)).toBeHidden();
  await expect.poll(() => { try { return v.read(HARBOUR); } catch { return ''; } }).toContain('The last line. And a tenth.');
  expect(v.read(HARBOUR)).toContain('A harbour of nine lamps.');
  await stands(page, before);
});

test('offline, the note says so and the page says what becomes of the words, which are saved when it is back', async () => {
  const { page, context, before } = await typing();
  await context.setOffline(true);
  await page.keyboard.type(' And a tenth.');
  await expect(word(page)).toHaveText('Offline');
  await expect(top(page)).toHaveText('Offline. Your words are kept on this phone and saved when it is back online with the note open.');
  await expect(card(page)).toBeHidden();
  await stands(page, before);
  await page.keyboard.type(' An eleventh.');
  await page.waitForTimeout(7000); // the save has given up by now, and it is told once
  await expect(word(page)).toHaveText('Offline');
  await expect(card(page)).toBeHidden();
  expect(v.read(HARBOUR)).toBe(TEXT);
  await context.setOffline(false);
  await expect(word(page)).toHaveText(/^Saved/, { timeout: 20_000 });
  await expect(top(page)).toBeHidden();
  await stands(page, before);
  expect(v.read(HARBOUR)).toBe(TEXT.replace('The last line.', 'The last line. And a tenth. An eleventh.'));
});

test('offline, each letter is kept as it is typed while the page says that words are, with no pause between them', async () => {
  const { page, context } = await typing();
  await context.setOffline(true);
  await expect(top(page)).toHaveText(/^Offline\. Your words are kept on this phone/);
  const behind = [];
  let typedSoFar = 'The last line.';
  for (const letter of ' And a tenth lamp, lit late.') {
    await page.keyboard.type(letter);
    typedSoFar += letter;
    const [says, kept] = await page.evaluate(() => [document.querySelector('#web-net').textContent, JSON.stringify(localStorage)]);
    if (/are kept/.test(says) && !kept.includes(typedSoFar)) behind.push(typedSoFar);
  }
  expect(behind).toEqual([]);
});

test('with the phone\'s storage full, offline words are not said to be kept, and are kept as soon as there is room', async () => {
  const { page, context, before } = await typing();
  await page.evaluate(() => {
    for (let size = 2 ** 20; size >= 1; size /= 2) {
      try { for (let n = 0; ; n++) localStorage.setItem(`filler ${size} ${n}`, 'x'.repeat(size)); } catch { /* full for this size */ }
    }
  });
  await context.setOffline(true);
  const cannot = 'Not connected. This browser cannot keep your words, so keep this page open until the server answers.';
  await expect(top(page)).toHaveText(cannot);
  await page.keyboard.type(' And a tenth.');
  await expect(word(page)).toHaveText('Offline');
  await page.waitForTimeout(7000); // the save has given up by now
  await expect(top(page)).toHaveText(cannot);
  expect(await page.locator('#notes-page').innerText()).not.toMatch(/\bkept\b/);
  await stands(page, before);
  await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('filler')) localStorage.removeItem(key); });
  await expect(top(page)).toHaveText('Offline. Your words are kept on this phone and saved when it is back online with the note open.');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).toContain('The last line. And a tenth.');
  await context.setOffline(false);
  await expect(word(page)).toHaveText(/^Saved/, { timeout: 20_000 });
  expect(v.read(HARBOUR)).toBe(TEXT.replace('The last line.', 'The last line. And a tenth.'));
});

test('with the phone\'s storage refused, offline words are never said to be kept, and are saved when it is back', async () => {
  const { page, context, before } = await typing();
  await page.evaluate(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Access is denied', 'SecurityError'); } });
  });
  await context.setOffline(true);
  const cannot = 'Not connected. This browser cannot keep your words, so keep this page open until the server answers.';
  await page.keyboard.type(' And a tenth.');
  await expect(word(page)).toHaveText('Offline');
  await page.waitForTimeout(7000); // the save has given up by now
  await expect(top(page)).toHaveText(cannot);
  expect(await page.locator('#notes-page').innerText()).not.toMatch(/\bkept\b/);
  await stands(page, before);
  await context.setOffline(false);
  await expect(word(page)).toHaveText(/^Saved/, { timeout: 20_000 });
  await expect(top(page)).toBeHidden();
  expect(v.read(HARBOUR)).toBe(TEXT.replace('The last line.', 'The last line. And a tenth.'));
});

test('words left offline as the page was closed are saved when the note is next opened', async () => {
  const { page, context } = await typing();
  await context.setOffline(true);
  await page.keyboard.type(' And a tenth.');
  await expect(word(page)).toHaveText('Offline');
  await page.waitForTimeout(1200); // its save is under way
  // the stand-in for a lost connection is lifted a moment before the page has gone, which no phone does
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { value: false });
    window.addEventListener('online', (e) => { e.stopImmediatePropagation(); }, true);
  });
  await page.goto('about:blank');
  await page.close();
  await context.setOffline(false);
  const { page: next } = await v.phone({ context });
  expect(v.read(HARBOUR)).toBe(TEXT);
  await open(next);
  await expect(editor(next)).toContainText('The last line. And a tenth.');
  await expect(word(next)).toHaveText(/^Saved/, { timeout: 20_000 });
  expect(v.read(HARBOUR)).toBe(TEXT.replace('The last line.', 'The last line. And a tenth.'));
});

test('gone to the names not written yet, Back is in the toolbar again, and a note that is not saved is said so over the list', async () => {
  v.write(HARBOUR, note('Lamp Harbour', '<p>A harbour of nine lamps, by [[Nobody yet]].</p>\n<p>The last line.</p>\n' + '<p>More of the harbour.</p>\n'.repeat(40)));
  const { page, errors } = await typing();
  const offer = page.locator('.hoard-unmade-note');
  const names = async () => {
    await page.getByRole('button', { name: 'All notes', exact: true }).tap();
    await page.locator('#notes-list .hoard-tree-unwritten').tap();
    await expect(page.locator('#notes-page .hoard-unwritten')).toBeVisible();
  };
  await page.keyboard.type(' Bells.');
  await expect(word(page)).toHaveText(/^Saved/);
  await names();
  await button(page, 'Back to Lamp Harbour').tap();
  await expect(editor(page)).toContainText('The last line. Bells.');
  await expect(offer).toHaveCount(0);
  // read, and far down it, where nothing is said of its saving
  await page.locator('#notes-page .hoard-col-scroll').evaluate((el) => { el.scrollTop = 600; });
  await expect(page.locator('#notes-page .hoard-note-meta')).not.toBeInViewport();
  await expect(page.locator('#notes-page .hoard-wiki-back')).toBeVisible();
  await page.locator('#notes-page .hoard-col-scroll').evaluate((el) => { el.scrollTop = 0; });

  v.write(HARBOUR, v.read(HARBOUR).replace('The last line. Bells.', 'The last line is gone.'));
  await button(page, 'Edit').tap();
  await editor(page).locator('.cm-line', { hasText: 'last line' }).tap();
  await page.keyboard.press('End');
  await page.keyboard.type(' Twice.');
  await names();
  await expect(card(page)).toBeHidden();
  await page.getByRole('button', { name: 'All notes', exact: true }).tap();
  await expect(offer).toHaveText(/^Lamp Harbour is not saved\. What you typed is kept\./);
  await offer.getByRole('button', { name: 'Open it' }).tap();
  await expect(card(page).locator('.hoard-note-text')).toHaveCount(2);
  expect(errors).toEqual([]);
});

const offer = (page) => page.locator('.hoard-unmade-note');
const allNotes = (page) => page.getByRole('button', { name: 'All notes', exact: true }).tap();
const refuse = (page) => page.route('**/v1/ops/pages.edit', (route) => route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ code: 'refused', message: 'the disk is full' }) }));

for (const [what, spoil, mend] of [
  ['a save refused', refuse, null],
  ['a choice to make', () => { change('The last line. Bells.', 'The last line is gone.'); }, 'Keep what I typed'],
]) {
  test(`with ${what}, the list says that the note is not saved, though it is the one last shown; and says it no more once it is`, async () => {
    const { page } = await typing();
    await page.keyboard.type(' Bells.');
    await expect(word(page)).toHaveText(/^Saved/);
    await allNotes(page);
    await expect(row(page, 'lore')).toBeVisible();
    await expect(offer(page)).toHaveCount(0);
    await row(page, HARBOUR).tap();
    await editor(page).getByText('The last line. Bells.').tap();
    await page.keyboard.press('End');
    await spoil(page);
    await page.keyboard.type(' Twice.');
    await expect(card(page)).toBeVisible();
    await allNotes(page);
    await expect(offer(page)).toBeVisible();
    await expect(offer(page)).toHaveText(/^Lamp Harbour is not saved\. What you typed is kept\./);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await offer(page).getByRole('button', { name: 'Open it' }).tap();
    // opened again, one that was refused is sent by itself
    if (mend) await pressOnCard(button(page, mend), 'tap');
    await expect.poll(() => v.read(HARBOUR)).toContain('The last line. Bells. Twice.');
    await allNotes(page);
    await expect(offer(page)).toHaveCount(0);
  });
}

/** Typed with the save refused, and the list gone back to from another note. */
async function leftUnsaved() {
  v.write(BELL, note('Bell', '<p>A bell in the harbour of one.</p>'));
  const { page, context } = await typing();
  await refuse(page);
  await page.keyboard.type(' Tenth.');
  await expect(card(page)).toBeVisible();
  await allNotes(page);
  await row(page, BELL).tap();
  await expect(editor(page)).toContainText('A bell in');
  await allNotes(page);
  await expect(offer(page)).toHaveText(/^Lamp Harbour is not saved\./);
  return { page, context };
}

test('a note left unsaved is said to be each time the page is begun again, also once no note is left in the library', async () => {
  test.setTimeout(90_000);
  const { page } = await leftUnsaved();
  const said = [];
  for (let n = 0; n < 6; n++) {
    await page.reload();
    await expect(row(page, 'lore')).toBeVisible();
    await page.waitForTimeout(1200);
    said.push(await offer(page).allInnerTexts());
  }
  expect(said.map((rows) => rows.map((words) => /^Lamp Harbour is not saved\. What you typed is kept\./.test(words)))).toEqual(Array(6).fill([true]));
  // nor does going where no note is shown take it away, before any is opened
  await page.locator('#notes-list').getByRole('button', { name: /^Not written yet/ }).tap();
  await expect(page.locator('#notes-page .hoard-unwritten')).toBeVisible();
  await allNotes(page);
  await expect(offer(page)).toHaveText(/^Lamp Harbour is not saved\./);
  for (const id of [HARBOUR, BELL]) v.remove(id);
  await page.reload();
  await expect(offer(page)).toHaveText(/^Lamp Harbour was deleted or moved somewhere else\. What you typed is kept\./);
  await page.waitForTimeout(1200);
  await expect(offer(page)).toHaveCount(1);
  await offer(page).getByRole('button', { name: 'Open it' }).tap();
  await expect(editor(page)).toContainText('The last line. Tenth.');
  await pressOnCard(button(page, 'Save as a new note'), 'tap');
  await expect.poll(() => { try { return v.read(HARBOUR); } catch { return ''; } }).toContain('The last line. Tenth.');
  await expect(offer(page)).toHaveCount(0);
});

test('words not saved in one tab and saved by another are let go in the first, which does not put them back once they are taken out', async () => {
  const { page: one, context } = await leftUnsaved();
  const { page: two } = await v.phone({ context });
  await open(two);
  await expect.poll(() => v.read(HARBOUR)).toContain('The last line. Tenth.');
  await expect(offer(one)).toHaveCount(0);
  await expect.poll(() => two.evaluate(() => localStorage.getItem('hoard-note-drafts server'))).toBe(null);
  await button(two, 'Edit').tap();
  await editor(two).getByText('The last line. Tenth.').tap();
  await two.keyboard.press('End');
  for (let n = 0; n < ' Tenth.'.length; n++) await two.keyboard.press('Backspace');
  await expect.poll(() => v.read(HARBOUR)).toBe(TEXT);
  await one.unrouteAll({ behavior: 'ignoreErrors' });
  await one.bringToFront();
  await row(one, HARBOUR).tap();
  await expect(editor(one)).toContainText('The last line.');
  await one.waitForTimeout(1500);
  await expect(editor(one)).not.toContainText('Tenth');
  expect(v.read(HARBOUR)).toBe(TEXT);
});
