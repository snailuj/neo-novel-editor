import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { anchorPoint } from '../../src/hoard/marks/anchor.ts';
import { newMark } from '../../src/hoard/marks/model.ts';
import { mergeHtml } from '../../server/merge/html.ts';
import { addSuggestions } from '../../server/merge/marks.ts';
import { launchProfile, seedBook } from '../support/electron-profile.mjs';

// The suggestions a clash leaves in a chapter, made by the server's own merge (server/merge)
// and written under the open book as they reach a device, by something other than the
// window. Rules: such a suggestion appears without the book being opened again; its card
// holds all its words; Accept puts the other device's paragraphs, formatting and footnotes
// too, in the place of exactly those the card shows, as one step the writer's undo takes
// back, and refuses once those have changed; the undo leaves the card as it was answered
// and Open again brings it back; Reject changes nothing on the page; an answer is only for
// the words the card showed; and a merged or deleted chapter leaves no suggestion unseen.

const FIRST = 'chapter-synthetic';
const SECOND = 'chapter-second';
const ONE = ['The tide came in at dusk.', 'Mara counted the boats twice.'];
const TWO = ['The lamp was lit on the far side of the quay.', 'Nobody had asked for it.'];
const at = '2026-12-23T09:00:00.000Z';
const html = (paragraphs) => paragraphs.map((p) => `<p>${p}</p>`).join('');

async function open(first = html(ONE)) {
  const fixture = await launchProfile();
  const { page } = fixture;
  await page.waitForFunction(() => !!window.hoard);
  const bookId = await seedBook(page, first);
  await page.evaluate(async ({ bookId, id, content }) => {
    const meta = await neo.readBookMeta(bookId);
    meta.chapterOrder.push(id);
    await neo.writeBookMeta(bookId, meta);
    await neo.writeChapter(bookId, id, content);
    await openBook(bookId);
  }, { bookId, id: SECOND, content: html(TWO) });
  await caret(page, FIRST, 0);
  await page.evaluate(() => window.hoard.marks.show());
  const dir = path.join(fixture.profile, 'documents', 'NEO Library', '.neo', bookId, 'chapters');
  await mkdir(dir, { recursive: true });
  const file = (chId) => path.join(dir, `${chId}.json`);
  return {
    ...fixture,
    bookId,
    arrives: (chId, ...marks) => writeFile(file(chId), JSON.stringify({ version: 1, marks })),
    stateOf: (chId, id) => (existsSync(file(chId)) ? JSON.parse(readFileSync(file(chId), 'utf8')).marks.find((m) => m.id === id)?.state : undefined),
    card: (id) => page.locator(`.hoard-mark[data-mark="${id}"]`),
  };
}

// Puts the caret at the start of a paragraph.
async function caret(page, chId, pIdx) {
  await page.evaluate(({ chId, pIdx }) => {
    const p = document.querySelectorAll(`.chapter[data-id="${chId}"] .chapter-body p`)[pIdx];
    p.closest('.chapter-body').focus();
    getSelection().collapse(p.firstChild ?? p, 0);
  }, { chId, pIdx });
  await page.waitForFunction((chId) => window.hoard.marks.state().here?.chId === chId, chId);
}

const textOf = (page, chId) => page.evaluate((chId) => [...document.querySelectorAll(`.chapter[data-id="${chId}"] .chapter-body p`)].map((p) => p.textContent), chId);
const saved = (page, bookId, chId) => page.evaluate(({ bookId, chId }) => neo.readChapter(bookId, chId), { bookId, chId });
/** What two devices' edits of the same chapter leave: the page as merged and its marks. */
function clash(chId, base, server, offline, id = 'save-1') {
  const merged = mergeHtml(Buffer.from(base), Buffer.from(server), Buffer.from(offline));
  expect(merged).not.toBeNull();
  const made = addSuggestions(null, merged, { path: `book-b1/chapters/${chId}.html`, id, device: 'laptop', head: null, at });
  expect(made.ids.length).toBeGreaterThan(0);
  return { page: merged.bytes.toString(), marks: JSON.parse(made.bytes.toString()).marks };
}
/** One paragraph of a page rewritten on both devices: a card for the other device's, on the server's page. */
const rewrite = (id, paragraphs, pIdx, theirs) => {
  const with_ = (text) => html(paragraphs.map((p, i) => (i === pIdx ? text : p)));
  const { marks: [mark] } = clash(FIRST, with_('Before either of them wrote.'), with_(paragraphs[pIdx]), with_(theirs));
  return { ...mark, id };
};
const status = (page) => page.locator('.hoard-marks [role="status"]').first();
const press = (card, name) => card.getByRole('button', { name, exact: true }).click();
/** The writer's undo, on the page. */
async function undo(page, chId = FIRST) {
  await page.locator(`.chapter[data-id="${chId}"] .chapter-body`).focus();
  await page.keyboard.press('Control+z');
}

test('a clash of whole paragraphs is accepted with its formatting, undone, opened again and rejected', async () => {
  const rest = '<p>Mara slept.</p><h2>Later</h2><p>Nobody came.</p>';
  const theirs = '<p>Beta <i>line</i> was<br>the <b>last</b> one<span class="fn" data-note="Or so she said." contenteditable="false"></span>.</p><p class="poetry">And a line of verse.</p>';
  const { page: merged, marks } = clash(FIRST, `<p>Beta line was the second one.</p>${rest}`, `<p>Beta line was the <i>third</i> one, then.</p>${rest}`, theirs + rest);
  const f = await open(merged);
  const { page } = f;
  try {
    expect(marks).toHaveLength(1);
    const card = f.card(marks[0].id);
    await f.arrives(FIRST, ...marks);
    await expect(card).toBeVisible({ timeout: 12_000 });
    await expect(card).toContainText('Beta line was the third one, then.');
    await expect(card).toContainText('And a line of verse.');
    await expect(card.locator('.s-actions')).toHaveCSS('opacity', '1'); // no hovering
    for (const b of await card.locator('.hoard-extra button').all()) {
      const box = await b.boundingBox();
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    // typing of the writer's own before it, which the undo must leave
    await caret(page, FIRST, 1);
    await page.keyboard.press('End');
    await page.keyboard.type(' Well.');

    await press(card, 'Accept');
    const after = theirs + rest.replace('slept.', 'slept. Well.');
    await expect.poll(() => saved(page, f.bookId, FIRST)).toBe(after);
    await expect.poll(() => f.stateOf(FIRST, marks[0].id)).toBe('accepted');
    await expect(status(page)).toContainText('Change applied');
    await expect(card.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0);

    await undo(page);
    await expect.poll(() => saved(page, f.bookId, FIRST)).toBe(merged.replace('slept.', 'slept. Well.'));
    await page.waitForTimeout(500);
    expect(f.stateOf(FIRST, marks[0].id)).toBe('accepted'); // nothing watches the undo
    await card.hover();
    await press(card, 'Open again');
    await expect.poll(() => f.stateOf(FIRST, marks[0].id)).toBe('open');
    expect(await saved(page, f.bookId, FIRST)).toBe(merged.replace('slept.', 'slept. Well.'));
    await press(card, 'Accept');
    await expect.poll(() => saved(page, f.bookId, FIRST)).toBe(after);

    await expect.poll(() => f.stateOf(FIRST, marks[0].id)).toBe('accepted');
    await card.hover();
    await press(card, 'Open again');
    await expect(card).toContainText('The page reads like this already.');
    await press(card, 'Close card');
    await expect.poll(() => f.stateOf(FIRST, marks[0].id)).toBe('accepted');
    expect(await saved(page, f.bookId, FIRST)).toBe(after);
  } finally {
    await f.close();
  }
});

test('a paragraph written on after its card came is not replaced; its card offers to add the words instead', async () => {
  const f = await open();
  const { page, card } = f;
  try {
    await f.arrives(FIRST, rewrite('m-sub1', ONE, 1, 'Mara slept.'));
    await expect(card('m-sub1').getByRole('button', { name: 'Accept', exact: true })).toBeVisible({ timeout: 12_000 });
    await caret(page, FIRST, 1);
    await page.keyboard.press('End');
    // pressed before the card is drawn anew, it still replaces nothing
    await page.keyboard.type(' Then once more.');
    await page.evaluate(() => [...document.querySelectorAll('.hoard-mark[data-mark="m-sub1"] button')].find((b) => b.textContent === 'Accept')?.click());
    const typed = [ONE[0], `${ONE[1]} Then once more.`];
    await expect(card('m-sub1')).toContainText('has changed or is no longer there');
    expect(await textOf(page, FIRST)).toEqual(typed);
    expect(f.stateOf(FIRST, 'm-sub1')).toBe('open');
    await press(card('m-sub1'), 'Add as new paragraph');
    await expect.poll(() => textOf(page, FIRST)).toEqual([...typed, 'Mara slept.']);
    await expect.poll(() => f.stateOf(FIRST, 'm-sub1')).toBe('accepted');
    await undo(page);
    await expect.poll(() => textOf(page, FIRST)).toEqual(typed);

    // taking the typing back makes the card fit again
    await card('m-sub1').hover();
    await press(card('m-sub1'), 'Open again');
    await undo(page);
    await expect.poll(() => textOf(page, FIRST)).toEqual(ONE);
    await expect(card('m-sub1').getByRole('button', { name: 'Accept', exact: true })).toBeVisible();
    await press(card('m-sub1'), 'Reject');
    await expect.poll(() => f.stateOf(FIRST, 'm-sub1')).toBe('rejected');
    expect(await textOf(page, FIRST)).toEqual(ONE);
    await card('m-sub1').hover();
    await expect(card('m-sub1').getByRole('button', { name: 'Open again', exact: true })).toBeVisible();
  } finally {
    await f.close();
  }
});

test('Close card leaves a card open while the page in the file is not the one shown, and closes it once it is', async () => {
  const mine = 'Mara counted the boats a third time.';
  const f = await open(html([ONE[0], mine]));
  const file = path.join(f.profile, 'documents', 'NEO Library', f.bookId, 'chapters', `${FIRST}.html`);
  try {
    // The server's page is in the file and the window has not shown it yet.
    await writeFile(file, html(ONE));
    const mark = rewrite('m-early01', ONE, 1, mine);
    const card = f.card(mark.id);
    await f.arrives(FIRST, mark);
    await expect(card).toContainText('The page reads like this already.', { timeout: 12_000 });
    await press(card, 'Close card');
    await expect(f.page.locator('.hoard-marks')).toContainText('so the card stays open');
    expect(f.stateOf(FIRST, mark.id)).toBe('open');
    await writeFile(file, html([ONE[0], mine]));
    await press(card, 'Close card');
    await expect.poll(() => f.stateOf(FIRST, mark.id)).toBe('accepted');
  } finally {
    await f.close();
  }
});

test('a footnote Accept would take out is on the card, and one added since keeps Accept away', async () => {
  const noted = `${ONE[1]}<span class="fn" data-note="Twice, or so she said." contenteditable="false"></span>`;
  const f = await open(html([ONE[0], noted]));
  const { page } = f;
  try {
    const shown = rewrite('m-noted01', [ONE[0], noted], 1, 'Mara slept.');
    const bare = rewrite('m-noted02', ONE, 1, 'Mara wept.');
    await f.arrives(FIRST, shown, bare);
    await expect(f.card(shown.id)).toContainText('[note: Twice, or so she said.]', { timeout: 12_000 });
    await expect(f.card(bare.id).getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0);
    await expect(f.card(bare.id).getByRole('button', { name: 'Add as new paragraph', exact: true })).toBeVisible();
    await press(f.card(shown.id), 'Accept');
    await expect.poll(() => textOf(page, FIRST)).toEqual([ONE[0], 'Mara slept.']);
  } finally {
    await f.close();
  }
});

test('a change whose card could not be closed, and that an undo took off the page, is offered again', async () => {
  const f = await open();
  const { page } = f;
  const inTheWay = path.join(f.profile, 'documents', 'NEO Library', '.neo', f.bookId, 'chapters', `${FIRST}.json.tmp`);
  try {
    const mark = rewrite('m-again01', ONE, 1, 'Mara slept.');
    const card = f.card(mark.id);
    await f.arrives(FIRST, mark);
    await expect(card).toBeVisible({ timeout: 12_000 });
    await mkdir(inTheWay); // the marks file cannot be written
    await press(card, 'Accept');
    await expect(page.locator('.hoard-marks')).toContainText('its card could not be closed');
    expect(await textOf(page, FIRST)).toEqual([ONE[0], 'Mara slept.']);
    await expect(card.getByRole('button', { name: 'Close card', exact: true })).toBeVisible();
    await undo(page);
    await expect(card.getByRole('button', { name: 'Accept', exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Close card', exact: true })).toHaveCount(0);
    await rm(inTheWay, { recursive: true });
    await press(card, 'Accept');
    await expect.poll(() => f.stateOf(FIRST, mark.id)).toBe('accepted');
    expect(await textOf(page, FIRST)).toEqual([ONE[0], 'Mara slept.']);
  } finally {
    await f.close();
  }
});

test('two presses of Accept make the change once, and a suggestion of words in a paragraph is accepted too', async () => {
  const f = await open();
  const { page, card } = f;
  try {
    const added = newMark({ id: 'm-add1', kind: 'insertion', anchor: anchorPoint(ONE, { pIdx: 0, off: ONE[0].length }), proposed: ' Nobody saw it.', who: 'author', at });
    await f.arrives(FIRST, rewrite('m-sub1', ONE, 1, ONE[1].replace('twice', 'again')), added);
    await expect(card('m-sub1')).toBeVisible({ timeout: 12_000 });
    await page.evaluate(() => { const b = [...document.querySelectorAll('.hoard-mark[data-mark="m-sub1"] button')].find((x) => x.textContent === 'Accept'); b.click(); b.click(); });
    await expect.poll(() => f.stateOf(FIRST, 'm-sub1')).toBe('accepted');
    await press(card('m-add1'), 'Accept');
    await expect.poll(() => f.stateOf(FIRST, 'm-add1')).toBe('accepted');
    expect(await textOf(page, FIRST)).toEqual([`${ONE[0]} Nobody saw it.`, ONE[1].replace('twice', 'again')]);
  } finally {
    await f.close();
  }
});

test('words that reach a suggestion after its card was drawn are not accepted with it', async () => {
  const f = await open();
  const { page, card } = f;
  try {
    await f.arrives(FIRST, rewrite('m-sub1', ONE, 1, 'Mara slept.'));
    await expect(card('m-sub1')).toBeVisible({ timeout: 12_000 });
    await f.arrives(FIRST, rewrite('m-sub1', ONE, 1, 'Mara slept. Nobody woke her.'));
    await card('m-sub1').getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(page.locator('.hoard-marks [role="alert"]').first()).toContainText('other words');
    await expect(card('m-sub1')).toContainText('Nobody woke her.');
    expect(await textOf(page, FIRST)).toEqual(ONE);
    expect(f.stateOf(FIRST, 'm-sub1')).toBe('open');
    await card('m-sub1').getByRole('button', { name: 'Accept', exact: true }).click();
    await expect.poll(() => textOf(page, FIRST)).toEqual([ONE[0], 'Mara slept. Nobody woke her.']);
  } finally {
    await f.close();
  }
});

test('a reply being typed is kept when more suggestions arrive', async () => {
  const f = await open();
  try {
    await f.arrives(FIRST, rewrite('m-sub1', ONE, 1, 'Mara slept.'));
    await expect(f.card('m-sub1')).toBeVisible({ timeout: 12_000 });
    await f.card('m-sub1').locator('.hoard-reply').fill('Half a tho');
    await f.arrives(FIRST, rewrite('m-sub1', ONE, 1, 'Mara slept.'), rewrite('m-sub2', ONE, 0, 'The tide went out.'));
    await expect(f.card('m-sub2')).toBeVisible({ timeout: 12_000 });
    await expect(f.card('m-sub1').locator('.hoard-reply')).toHaveValue('Half a tho');
    await expect(f.card('m-sub1').locator('.hoard-reply')).toBeFocused();
  } finally {
    await f.close();
  }
});

test('merging a chapter into the one above keeps its suggestions, which can still be accepted', async () => {
  const f = await open();
  const { page, card } = f;
  try {
    await f.arrives(SECOND, rewrite('m-two1', TWO, 0, TWO[0].replace('lamp', 'lantern')));
    await caret(page, SECOND, 0);
    await expect(card('m-two1')).toBeVisible({ timeout: 12_000 });
    await page.keyboard.press('Backspace');
    await expect.poll(() => textOf(page, FIRST)).toEqual([...ONE, ...TWO]);
    await expect(card('m-two1')).toBeVisible();
    await expect(card('m-two1')).not.toContainText('no longer');

    await card('m-two1').getByRole('button', { name: 'Accept', exact: true }).click();
    await expect.poll(() => textOf(page, FIRST)).toEqual([...ONE, TWO[0].replace('lamp', 'lantern'), TWO[1]]);
    await expect.poll(() => f.stateOf(SECOND, 'm-two1')).toBe('accepted');

    // answered, it stays listed, so an undo does not leave its words out of reach
    await undo(page);
    await expect.poll(() => textOf(page, FIRST)).toEqual([...ONE, ...TWO]);
    await card('m-two1').hover();
    await press(card('m-two1'), 'Open again');
    await expect.poll(() => f.stateOf(SECOND, 'm-two1')).toBe('open');
    await expect(card('m-two1').getByRole('button', { name: 'Accept', exact: true })).toBeVisible();
  } finally {
    await f.close();
  }
});

test('a deleted chapter\'s suggestion is listed with its words until it is rejected, and goes back with an undo', async () => {
  const f = await open();
  const { page, card } = f;
  try {
    await f.arrives(SECOND, rewrite('m-two1', TWO, 0, 'The lantern stood unlit.'));
    await caret(page, SECOND, 0);
    await expect(card('m-two1')).toBeVisible({ timeout: 12_000 });
    await page.evaluate((id) => { snapshotStructure('chapter removed'); return deleteChapterQuiet(id); }, SECOND);
    await caret(page, FIRST, 0);
    await expect(card('m-two1')).toContainText('From a chapter no longer in the book');
    await expect(card('m-two1')).toContainText('The lantern stood unlit.');
    await expect(card('m-two1').getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0);
    await expect(card('m-two1').getByRole('button', { name: 'Add as new paragraph', exact: true })).toBeVisible();

    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('Control+z');
    await expect.poll(() => textOf(page, SECOND)).toEqual(TWO);
    await caret(page, SECOND, 0);
    await expect(card('m-two1')).not.toContainText('no longer in the book');
    await page.evaluate((id) => { snapshotStructure('chapter removed'); return deleteChapterQuiet(id); }, SECOND);
    await caret(page, FIRST, 0);
    await card('m-two1').getByRole('button', { name: 'Reject', exact: true }).click();
    await expect.poll(() => f.stateOf(SECOND, 'm-two1')).toBe('rejected');
    await expect(card('m-two1')).toContainText('rejected');
  } finally {
    await f.close();
  }
});
