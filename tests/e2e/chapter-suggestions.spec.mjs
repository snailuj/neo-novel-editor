import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { anchorAt, anchorPoint } from '../../src/hoard/marks/anchor.ts';
import { newMark } from '../../src/hoard/marks/model.ts';
import { launchProfile, seedBook } from '../support/electron-profile.mjs';

// The suggestions a clash leaves in a chapter (server/merge), as they reach a device: a
// marks file written under the open book, by something other than the window. Rules: such a
// suggestion appears without the book being opened again; its card holds all its words;
// Accept changes the page as the writer's own typing, keeps the formatting of the words it
// leaves alone, and one Ctrl+Z takes all of it back and opens the card again; Reject
// changes nothing on the page; an answer is only for the words the card showed; and a
// merged or deleted chapter leaves no suggestion unseen.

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
const rewrite = (id, paragraphs, pIdx, proposed) => newMark({
  id, kind: 'substitution', anchor: anchorAt(paragraphs, { pIdx, off: 0, len: 0 }), proposed, who: 'author', at,
});

test('a suggestion that arrives while the book is open is shown, accepted, undone and rejected', async () => {
  const f = await open();
  const { page, card } = f;
  try {
    const long = `Mara counted the boats twice, ${'and the ropes, and the lamps, '.repeat(12)}and slept.`;
    const added = newMark({ id: 'm-add1', kind: 'insertion', anchor: anchorPoint(ONE, { pIdx: 0, off: ONE[0].length }), proposed: ' Nobody saw it.', who: 'author', at });
    const gone = newMark({ id: 'm-del1', kind: 'deletion', anchor: anchorAt(ONE, { pIdx: 0, off: 0, len: 4 }), who: 'author', at });
    await f.arrives(FIRST, rewrite('m-sub1', ONE, 1, long), added, gone);
    await expect(card('m-sub1')).toBeVisible({ timeout: 12_000 });
    await expect(card('m-sub1')).toContainText(long);
    await expect(card('m-sub1').locator('.hoard-quote')).toHaveCSS('text-transform', 'none');

    // no hovering: a waiting suggestion shows its buttons
    await expect(card('m-sub1').locator('.s-actions')).toHaveCSS('opacity', '1');
    await card('m-sub1').getByRole('button', { name: 'Accept' }).click();
    await expect.poll(() => textOf(page, FIRST)).toEqual([ONE[0], long]);
    await expect.poll(() => f.stateOf(FIRST, 'm-sub1')).toBe('accepted');
    await expect(page.locator('.hoard-marks [role="status"]').first()).toContainText('Change applied');
    await expect.poll(() => saved(page, f.bookId, FIRST)).toContain('and slept.');

    await card('m-add1').getByRole('button', { name: 'Accept' }).click();
    await expect.poll(() => textOf(page, FIRST)).toEqual([`${ONE[0]} Nobody saw it.`, long]);

    await card('m-del1').getByRole('button', { name: 'Reject' }).click();
    await expect.poll(() => f.stateOf(FIRST, 'm-del1')).toBe('rejected');
    expect(await textOf(page, FIRST)).toEqual([`${ONE[0]} Nobody saw it.`, long]);

    await caret(page, FIRST, 0);
    await page.keyboard.press('Control+z');
    await expect.poll(() => textOf(page, FIRST)).toEqual([ONE[0], long]);
    await expect.poll(() => f.stateOf(FIRST, 'm-add1')).toBe('open');
    expect(f.stateOf(FIRST, 'm-sub1')).toBe('accepted');
    await page.keyboard.press('Control+z');
    await expect.poll(() => textOf(page, FIRST)).toEqual(ONE);
    await expect.poll(() => f.stateOf(FIRST, 'm-sub1')).toBe('open');
    await expect(card('m-sub1').getByRole('button', { name: 'Accept' })).toBeVisible();
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => textOf(page, FIRST)).toEqual([ONE[0], long]);
    await expect.poll(() => f.stateOf(FIRST, 'm-sub1')).toBe('accepted');
  } finally {
    await f.close();
  }
});

test('accepting a change at both ends of a paragraph keeps the formatting between them, and one undo takes it all back', async () => {
  const before = 'Beta <i>line</i> was the <b>second</b> one, and <i>then</i> some.';
  const f = await open(`<p>${before}</p><p>Mara slept.</p>`);
  const { page, card } = f;
  try {
    const plain = [before.replace(/<[^>]*>/g, ''), 'Mara slept.'];
    const words = 'Gamma line was not the second one, and then some more.';
    await f.arrives(FIRST, rewrite('m-sub1', plain, 0, words));
    await expect(card('m-sub1')).toBeVisible({ timeout: 12_000 });
    // typing of the writer's own before it, which the undo must leave
    await caret(page, FIRST, 1);
    await page.keyboard.press('End');
    await page.keyboard.type(' Well.');
    await card('m-sub1').getByRole('button', { name: 'Accept' }).click();
    await expect.poll(() => textOf(page, FIRST)).toEqual([words, 'Mara slept. Well.']);
    await expect.poll(() => f.stateOf(FIRST, 'm-sub1')).toBe('accepted');
    const after = `<p>${before.replace('Beta', 'Gamma').replace('was the', 'was not the').replace('some.', 'some more.')}</p><p>Mara slept. Well.</p>`;
    await expect.poll(() => saved(page, f.bookId, FIRST)).toBe(after);

    await page.locator(`.chapter[data-id="${FIRST}"] .chapter-body`).focus();
    await page.keyboard.press('Control+z');
    await expect.poll(() => f.stateOf(FIRST, 'm-sub1')).toBe('open');
    expect(await textOf(page, FIRST)).toEqual([plain[0], 'Mara slept. Well.']);
    await expect.poll(() => saved(page, f.bookId, FIRST)).toBe(`<p>${before}</p><p>Mara slept. Well.</p>`);
    await expect(card('m-sub1').getByRole('button', { name: 'Accept' })).toBeVisible();

    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => f.stateOf(FIRST, 'm-sub1')).toBe('accepted');
    await expect.poll(() => saved(page, f.bookId, FIRST)).toBe(after);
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
    await card('m-sub1').getByRole('button', { name: 'Accept' }).click();
    await expect(page.locator('.hoard-marks [role="alert"]').first()).toContainText('other words');
    await expect(card('m-sub1')).toContainText('Nobody woke her.');
    expect(await textOf(page, FIRST)).toEqual(ONE);
    expect(f.stateOf(FIRST, 'm-sub1')).toBe('open');
    await card('m-sub1').getByRole('button', { name: 'Accept' }).click();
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

    await card('m-two1').getByRole('button', { name: 'Accept' }).click();
    await expect.poll(() => textOf(page, FIRST)).toEqual([...ONE, TWO[0].replace('lamp', 'lantern'), TWO[1]]);
    await expect.poll(() => f.stateOf(SECOND, 'm-two1')).toBe('accepted');
    await expect(card('m-two1')).toHaveCount(0);

    // the words of a chapter that is gone are listed again when an undo takes them out
    await caret(page, FIRST, 0);
    await page.keyboard.press('Control+z');
    await expect.poll(() => textOf(page, FIRST)).toEqual([...ONE, ...TWO]);
    await expect.poll(() => f.stateOf(SECOND, 'm-two1')).toBe('open');
    await expect(card('m-two1').getByRole('button', { name: 'Accept' })).toBeVisible();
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
    await card('m-two1').getByRole('button', { name: 'Accept' }).click();
    await expect(page.locator('.hoard-marks [role="alert"]').first()).toContainText('no longer on the page');
    expect(await textOf(page, FIRST)).toEqual(ONE);

    await page.keyboard.press('Control+z');
    await expect.poll(() => textOf(page, SECOND)).toEqual(TWO);
    await caret(page, SECOND, 0);
    await expect(card('m-two1')).not.toContainText('no longer in the book');
    await page.evaluate((id) => { snapshotStructure('chapter removed'); return deleteChapterQuiet(id); }, SECOND);
    await caret(page, FIRST, 0);
    await card('m-two1').getByRole('button', { name: 'Reject' }).click();
    await expect.poll(() => f.stateOf(SECOND, 'm-two1')).toBe('rejected');
    await expect(card('m-two1')).toHaveCount(0);
  } finally {
    await f.close();
  }
});
