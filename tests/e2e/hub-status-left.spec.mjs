import { expect, test } from '@playwright/test';
import { rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { COLUMN, HUB, columnTitle, launchBook, openHub } from '../support/hub-book.mjs';
import { act, alarm, at, box, onHub, pick, pressAfter, said, status, table, text, today, typeAfter } from '../support/hub-status.mjs';
import { CHAIN, RINGS, clean, filledVault, statusIn } from '../support/hub-tables.mjs';
import { rowOf } from '../support/library-pages.mjs';
import { contrast, small } from '../support/looks.mjs';
import { answers, holding, onDisk, release } from '../support/notes-vault.mjs';

// A draft status that could not be written, from a hub's table that the writer has left (wiki/status-wishes.ts). Rules:
// - it is said in one place at a time, by its table while the hub is shown and else over the list, until it is settled;
// - Try again there writes the piece's note, and the hub's row after it, whatever the writer does meanwhile;
// - a status the note was given by other hands is never written over.

const SHOTS = process.env.HUB_SHOTS;
const RING = 'Twelve iron rings';
const CHAINS = 'The chain goes up';
const OVER = `${COLUMN} .hoard-wishes`;
const wish = (page, title) => page.locator(`${OVER} .hoard-unmade-note:visible`, { hasText: title });
const press = (page, title, name) => wish(page, title).getByRole('button', { name });
const heard = (page) => page.locator(`${OVER} [role=status]`);
const NOT = (title, word) => `The draft status of ${title} was not changed to ${word}: the disk could not be reached.`;
const failing = (app, how = 'fail') => answers(app, { 'pages.edit': how, only: 'writing/' });
const rowIn = (html, title) => new RegExp(`${title}</a></td><td>([^<]*)</td>`).exec(html)[1];
const set = (html, from, to) => html.replace(`"${from}"`, `"${to}"`);

/** The hub left for another note, by the list. */
async function leave(page, name = 'Harbour', folder = 'Lore') {
  const row = rowOf(page.locator('#nav-pane .hoard-tree'));
  if (!await row(name).isVisible()) await row(folder).click();
  await row(name).click();
  await expect(columnTitle(page)).toHaveText(name);
}
/** What a reader is told over the list from now on, as often as it is. */
const listen = (page) => page.evaluate((at) => {
  window.__heard = [];
  new MutationObserver((all) => { for (const { addedNodes } of all) for (const { textContent } of addedNodes) window.__heard.push(textContent); })
    .observe(document.querySelector(at), { childList: true });
}, `${OVER} [role=status]`);
const listened = (page) => page.evaluate(() => window.__heard);

/** Asked for with its save refused, and the hub left. */
async function refused(vault, title = RING, word = 'revised') {
  await failing(vault.app);
  await pick(vault.page, title, word);
  await expect(said(vault.page)).toContainText(NOT(title, word));
}

test('a status that failed is said by its table, over the list once the hub is left, by the table again, and Try again writes both files from another note', async () => {
  await onHub(async (vault) => {
    const { app, page, file, library, notes } = vault;
    await refused(vault);
    await expect(wish(page, RING)).toHaveCount(0);
    await leave(page);
    await expect(wish(page, RING)).toHaveCount(1);
    await expect(wish(page, RING).locator('p')).toHaveText(NOT(RING, 'revised'));
    // it was heard as it failed
    await expect(heard(page)).toHaveText('');
    await openHub(page);
    await expect(said(page)).toContainText(NOT(RING, 'revised'));
    await expect(alarm(page)).toHaveCount(1);
    await expect(alarm(page)).toHaveText('');
    await expect(wish(page, RING)).toHaveCount(0);
    await leave(page);
    // still refused, it goes on being said, and nothing is written
    await press(page, RING, 'Try again').click();
    await expect(wish(page, RING).locator('p')).toHaveText(NOT(RING, 'revised'));
    await expect(heard(page)).toHaveText(NOT(RING, 'revised'));
    expect(file(RINGS)).toBe(notes[RINGS]);
    await answers(app, {});
    await press(page, RING, 'Try again').click();
    await expect(page.locator(`${OVER} .hoard-unmade-note:visible`)).toHaveText(`${RING} is revised now.`);
    await expect(press(page, RING, /./)).toHaveCount(0);
    expect(file(RINGS)).toBe(set(notes[RINGS], 'revising', 'revised').replace('2026-11-30', today()));
    await expect.poll(() => rowIn(file(HUB), RING)).toBe('revised');
    clean(library, notes);
    await openHub(page);
    await at(vault, RING, RINGS, 'revised');
    await expect(said(page)).toHaveCount(0);
  });
});

test('a failure that comes once the hub is left is said over the list, and heard once; so is a save with no answer yet', async () => {
  await onHub(async (vault) => {
    const { app, page, file, notes } = vault;
    await failing(app, 'fail late');
    await pick(page, RING, 'revised');
    await expect.poll(() => holding(app)).toBe(1);
    await leave(page);
    await listen(page);
    await expect(wish(page, RING).locator('p')).toHaveText(`Saving the draft status of ${RING}…`);
    await expect(press(page, RING, /./)).toHaveCount(0);
    await release(app);
    await expect(wish(page, RING).locator('p')).toHaveText(NOT(RING, 'revised'));
    await expect(heard(page)).toHaveText(NOT(RING, 'revised'));
    expect(await listened(page)).toEqual([`Saving the draft status of ${RING}…`, NOT(RING, 'revised')]);
    await expect(page.locator(`${OVER} .hoard-unmade-note [role=status], ${OVER} .hoard-unmade-note [role=alert]`)).toHaveCount(0);
    expect(file(RINGS)).toBe(notes[RINGS]);
  });
});

test('a save quick to be made says nothing over the list', async () => {
  await onHub(async (vault) => {
    const { page, file } = vault;
    await pick(page, RING, 'revised');
    await leave(page);
    await expect.poll(() => rowIn(file(HUB), RING)).toBe('revised');
    await page.waitForTimeout(1200);
    await expect(page.locator(`${OVER} .hoard-unmade-note:visible`)).toHaveCount(0);
    await expect(heard(page)).toHaveText('');
  });
});

test('an undo that failed is said over the list as well, and Try again there makes it', async () => {
  await onHub(async (vault) => {
    const { app, page, file, library, notes } = vault;
    await pick(page, RING, 'revised');
    await at(vault, RING, RINGS, 'revised');
    await failing(app);
    await act(page, 'Undo').click();
    await expect(said(page)).toContainText(NOT(RING, 'revising'));
    await leave(page);
    await expect(wish(page, RING).locator('p')).toHaveText(NOT(RING, 'revising'));
    await answers(app, {});
    await press(page, RING, 'Try again').click();
    await expect.poll(() => file(RINGS)).toBe(notes[RINGS]);
    await expect.poll(() => file(HUB)).toBe(notes[HUB]);
    await expect(press(page, RING, 'Try again')).toHaveCount(0);
    clean(library, notes);
  });
});

test('a piece changed elsewhere meanwhile is not written over by Try again, which says what it has now', async () => {
  await onHub(async (vault) => {
    const { app, page, file, elsewhere, library, notes } = vault;
    await refused(vault);
    await leave(page);
    await answers(app, {});
    const theirs = set(notes[RINGS], 'revising', 'published');
    await elsewhere(RINGS, theirs);
    await press(page, RING, 'Try again').click();
    await expect(page.locator(`${OVER} .hoard-unmade-note:visible`)).toHaveText(`The draft status of ${RING} was not changed: it was changed to published somewhere else. The row shows that now, so pick again to change it.`);
    await expect(press(page, RING, /./)).toHaveCount(0);
    expect(file(RINGS)).toBe(theirs);
    await expect.poll(() => rowIn(file(HUB), RING)).toBe('published');
    clean(library, notes);
  });
});

for (const [what, to, tells] of [
  ['the status that was asked for', 'revised', ''],
  ['another', 'published', 'it was changed to published somewhere else'],
]) {
  test(`a piece given ${what} elsewhere is found as the window is come back to, and is said no more`, async () => {
    await onHub(async (vault) => {
      const { page, file, elsewhere, notes } = vault;
      await refused(vault);
      await leave(page);
      const theirs = set(notes[RINGS], 'revising', to);
      await elsewhere(RINGS, theirs);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(press(page, RING, 'Try again')).toHaveCount(0);
      if (tells) await expect(wish(page, RING)).toContainText(tells);
      else await expect(page.locator(`${OVER} .hoard-unmade-note:visible`)).toHaveCount(0);
      expect(file(RINGS)).toBe(theirs);
      await expect.poll(() => rowIn(file(HUB), RING)).toBe(to);
    });
  });
}

test('an undo that finds another status in the piece once the hub is left leaves it, and says so', async () => {
  await onHub(async (vault) => {
    const { app, page, file, elsewhere } = vault;
    await pick(page, RING, 'revised');
    await at(vault, RING, RINGS, 'revised');
    await answers(app, { 'pages.read': 'hold', only: 'writing/' });
    await act(page, 'Undo').click();
    await expect.poll(() => holding(app)).toBe(1);
    await leave(page);
    const theirs = set(file(RINGS), 'revised', 'published');
    await elsewhere(RINGS, theirs);
    await answers(app, {});
    await release(app);
    await expect(page.locator(`${OVER} .hoard-unmade-note:visible`)).toHaveText(`The draft status of ${RING} was changed somewhere else since, so it stays as it is.`);
    expect(file(RINGS)).toBe(theirs);
    await expect.poll(() => rowIn(file(HUB), RING)).toBe('published');
  });
});

test('two pieces have a row each, a later pick takes the place of the one before, and one let go is written nowhere and said no more', async () => {
  await onHub(async (vault) => {
    const { app, page, file, library, notes } = vault;
    await refused(vault);
    await refused(vault, CHAINS, 'submitted');
    // opened, and shut with nothing picked, it is said again
    await status(page, RING).click();
    await expect(said(page)).not.toContainText(RING);
    await page.keyboard.press('Escape');
    await expect(said(page)).toContainText(NOT(RING, 'revised'));
    await refused(vault, RING, 'published');
    await leave(page);
    await expect(page.locator(`${OVER} .hoard-unmade-note:visible`)).toHaveCount(2);
    await expect(wish(page, RING).locator('p')).toHaveText(NOT(RING, 'published'));
    await expect(wish(page, CHAINS).locator('p')).toHaveText(NOT(CHAINS, 'submitted'));
    // by keys, and the keyboard goes to the row that is left
    await press(page, RING, 'Leave it as it is').focus();
    await page.keyboard.press('Enter');
    await expect(wish(page, RING)).toHaveCount(0);
    await expect(press(page, CHAINS, 'Try again')).toBeFocused();
    await answers(app, {});
    await page.waitForTimeout(600); // Enter pressed again at once is still the press before
    await page.keyboard.press('Enter');
    await expect.poll(() => statusIn(file(CHAIN))).toBe('submitted');
    await expect(page.locator(OVER)).toBeFocused();
    expect(file(RINGS)).toBe(notes[RINGS]);
    await expect.poll(() => rowIn(file(HUB), CHAINS)).toBe('submitted');
    clean(library, notes);
    await openHub(page);
    await expect(said(page)).toHaveCount(0);
  });
});

for (const [how, again] of [
  ['pressed by a slow hand, a fifth of a second apart', async (page, { x, y }) => { await page.mouse.click(x, y); await page.waitForTimeout(200); await page.mouse.click(x, y); }],
  ['pressed twice by Enter', async (page) => { await press(page, CHAINS, 'Leave it as it is').focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(100); await page.keyboard.press('Enter'); }],
]) {
  test(`one of two let go, ${how}, leaves the other said and not tried`, async () => {
    await onHub(async (vault) => {
      const { app, page, file, notes } = vault;
      await refused(vault, CHAINS, 'submitted');
      await refused(vault);
      await leave(page);
      await expect(page.locator(`${OVER} .hoard-unmade-note:visible`)).toHaveCount(2);
      await answers(app, {});
      const { x, y, width, height } = await press(page, CHAINS, 'Leave it as it is').boundingBox();
      await again(page, { x: x + width / 2, y: y + height / 2 });
      await expect(wish(page, CHAINS)).toHaveCount(0);
      await page.waitForTimeout(700);
      await expect(wish(page, RING).locator('p')).toHaveText(NOT(RING, 'revised'));
      expect(file(RINGS)).toBe(notes[RINGS]);
      expect(await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('hoard-status-wishes')).map(([, kept]) => kept).join())).toContain('revised');
      // and it is pressed as ever after that
      await press(page, RING, 'Leave it as it is').click();
      await expect(wish(page, RING)).toHaveCount(0);
    });
  });
}

test('typed in another note while Try again saves, every word is in it, the keyboard stays, and Ctrl+Z is that note\'s', async () => {
  await onHub(async (vault) => {
    const { app, page, file, library, notes } = vault;
    await refused(vault);
    await leave(page);
    await pressAfter(page, `${COLUMN} .hoard-note-editor`, 'share one rope.');
    await page.keyboard.type(' Old');
    await failing(app, 'hold');
    await press(page, RING, 'Try again').click();
    await expect.poll(() => holding(app)).toBe(1);
    // out already, a second press asks for nothing
    for (const name of ['Try again', 'Leave it as it is']) await press(page, RING, name).click({ force: true, delay: 5 });
    await expect(wish(page, RING).locator('p')).toHaveText(`Saving the draft status of ${RING}…`);
    expect(await holding(app)).toBe(1);
    // with nothing typed since, an undo is still of this note's words, and waits for no status
    await pressAfter(page, `${COLUMN} .hoard-note-editor`, 'share one rope. Old');
    await page.keyboard.press('Control+z');
    expect(await text(page)).not.toContain(' Old');
    const top = () => page.locator(`${COLUMN} .cm-line`, { hasText: 'share one rope.' }).evaluate((el) => Math.round(el.getBoundingClientRect().top));
    await page.keyboard.type(' Ness');
    const was = await top();
    await page.keyboard.type(' let');
    await page.keyboard.press('Control+z');
    expect(await text(page)).not.toContain(' let');
    await page.keyboard.type(' holds');
    await answers(app, {});
    await release(app);
    await page.keyboard.type(' it.');
    await expect.poll(() => statusIn(file(RINGS))).toBe('revised');
    await expect(press(page, RING, 'Try again')).toHaveCount(0);
    await page.keyboard.type(' Twice.');
    expect(await text(page)).toMatch(/share one rope\.[^<]* holds it\. Twice\.<\/p>/);
    await expect(page.locator(`${COLUMN} .hoard-note-editor .cm-content`)).toBeFocused();
    expect(Math.abs(await top() - was)).toBeLessThanOrEqual(1);
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => file('lore/Harbour.html')).toContain('holds it. Twice.</p>');
    await expect.poll(() => rowIn(file(HUB), RING)).toBe('revised');
    clean(library, notes);
  });
});

test('words typed in the hub that its file does not have are not lost as its row follows a status tried again from elsewhere', async () => {
  await onHub(async (vault) => {
    const { app, page, file, library, notes } = vault;
    await answers(app, { 'pages.edit': 'fail' });
    await typeAfter(page, 'The bells come later.', ' Much later.');
    await pick(page, RING, 'revised');
    await expect(said(page)).toContainText(NOT(RING, 'revised'));
    await leave(page);
    expect(file(HUB)).not.toContain('Much later.');
    await answers(app, {});
    await press(page, RING, 'Try again').click();
    await expect.poll(() => rowIn(file(HUB), RING)).toBe('revised');
    expect(file(HUB)).toContain('The bells come later. Much later.');
    clean(library, notes);
  });
});

test('a hub that cannot be written stays behind its note, and its row catches up by a pick', async () => {
  await onHub(async (vault) => {
    const { app, page, file, library, notes } = vault;
    await refused(vault);
    await leave(page);
    await answers(app, { 'pages.edit': 'fail', only: 'projects/' });
    await press(page, RING, 'Try again').click();
    await expect.poll(() => statusIn(file(RINGS))).toBe('revised');
    await expect(page.locator(`${OVER} .hoard-unmade-note:visible`)).toHaveText(`${RING} is revised now.`);
    expect(rowIn(file(HUB), RING)).toBe('revising');
    clean(library, notes);
    await answers(app, {});
    await openHub(page);
    await pick(page, RING, 'published');
    await expect(said(page)).toContainText('it was changed to revised somewhere else');
    await at(vault, RING, RINGS, 'revised');
  });
});

/** What is kept past a restart; `to` in place of `from`, as another window puts its own there, which this one has not read. */
const kept = (page, from, to) => page.evaluate(([from, to]) => {
  const [key, had] = Object.entries(localStorage).find(([key]) => key.startsWith('hoard-status-wishes'));
  if (from) localStorage.setItem(key, had.replace(from, to));
  return localStorage.getItem(key);
}, [from, to]);

for (const isSought of [false, true]) {
  test(`a piece renamed takes with it what another window has asked for since${isSought ? ', also when it was looked for while it had no name' : ''}, and Try again makes that`, async () => {
    await onHub(async (vault) => {
      const { app, page, file, library } = vault;
      await refused(vault);
      await leave(page);
      expect(await kept(page, '"revised"', '"published"')).toContain('"published"');
      await expect(wish(page, RING).locator('p')).toHaveText(NOT(RING, 'revised'));
      const to = 'writing/Thirteen rings.html';
      await rename(path.join(library, ...RINGS.split('/')), path.join(library, ...to.split('/')));
      if (isSought) {
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(wish(page, RING).locator('p')).toContainText('was deleted or moved');
        expect(await kept(page)).toContain('"published"');
      }
      await writeFile(path.join(library, ...HUB.split('/')), file(HUB).replaceAll('Twelve iron rings', 'Thirteen rings').replaceAll('Twelve%20iron%20rings', 'Thirteen%20rings'));
      await page.evaluate(([from, to]) => window.hoard.wiki.pane.named(from, to), [RINGS, to]);
      await expect(wish(page, 'Thirteen rings').locator('p')).toHaveText(NOT('Thirteen rings', 'published'));
      expect(await kept(page)).toMatch(/Thirteen rings.*"published"/);
      expect(await kept(page)).not.toContain('Twelve iron rings');
      await answers(app, {});
      await press(page, 'Thirteen rings', 'Try again').click();
      await expect.poll(() => statusIn(file(to))).toBe('published');
      await expect.poll(() => rowIn(file(HUB), 'Thirteen rings')).toBe('published');
    });
  });
}

const NEWS = {
  'as it does': () => window.dispatchEvent(new StorageEvent('storage', { key: 'hoard-status-wishes' })),
  'as another note is renamed': () => window.hoard.wiki.pane.named('lore/None such.html', 'lore/Such.html'),
};
for (const [when, news] of Object.entries(NEWS)) {
  test(`the table says what another window has asked for since, ${when}, and Try again makes what it says`, async () => {
    await onHub(async (vault) => {
      const { app, page, file } = vault;
      await refused(vault);
      await kept(page, '"revised"', '"published"');
      await page.evaluate(news);
      await expect(said(page)).toContainText(NOT(RING, 'published'));
      await expect(said(page)).not.toContainText('changed to revised');
      await answers(app, {});
      await act(page, 'Try again').click();
      await expect.poll(() => statusIn(file(RINGS))).toBe('published');
      await expect.poll(() => rowIn(file(HUB), RING)).toBe('published');
    });
  });
}

test('the same status asked for again elsewhere, over a newer one of the note, is not taken for settled', async () => {
  await onHub(async (vault) => {
    const { app, page, file, notes, library } = vault;
    await refused(vault);
    await leave(page);
    await writeFile(path.join(library, ...RINGS.split('/')), set(notes[RINGS], 'revising', 'published'));
    expect(await kept(page, '"was":"revising"', '"was":"published"')).toContain('"was":"published"');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(600);
    await expect(wish(page, RING).locator('p')).toHaveText(NOT(RING, 'revised'));
    expect(await kept(page)).toContain('"revised"');
    await answers(app, {});
    await press(page, RING, 'Try again').click();
    await expect.poll(() => statusIn(file(RINGS))).toBe('revised');
  });
});

test('a piece renamed while its status is out keeps what another window has asked for since, which is said once the answer is no', async () => {
  await onHub(async (vault) => {
    const { app, page, file, library } = vault;
    await failing(app, 'fail late');
    await pick(page, RING, 'revised');
    await expect.poll(() => holding(app)).toBe(1);
    await leave(page);
    expect(await kept(page, '"revised"', '"published"')).toContain('"published"');
    const to = 'writing/Thirteen rings.html';
    await rename(path.join(library, ...RINGS.split('/')), path.join(library, ...to.split('/')));
    await page.evaluate(([from, to]) => window.hoard.wiki.pane.named(from, to), [RINGS, to]);
    expect(await kept(page)).toMatch(/Thirteen rings.*"published"/);
    await release(app);
    await expect(wish(page, 'Thirteen rings').locator('p')).toHaveText(NOT('Thirteen rings', 'published'));
    await answers(app, {});
    await press(page, 'Thirteen rings', 'Try again').click();
    await expect.poll(() => statusIn(file(to))).toBe('published');
  });
});

test('one let go before this window has read what another asked for since leaves that kept', async () => {
  await onHub(async (vault) => {
    const { page } = vault;
    await refused(vault);
    await leave(page);
    await kept(page, '"revised"', '"published"');
    await press(page, RING, 'Leave it as it is').click();
    await expect(press(page, RING, /./)).toHaveCount(0);
    expect(await kept(page)).toContain('"published"');
  });
});

test('a piece renamed is followed, and one deleted says so', async () => {
  await onHub(async (vault) => {
    const { app, page, file, library } = vault;
    await refused(vault);
    await refused(vault, CHAINS, 'submitted');
    await leave(page);
    const to = 'writing/Thirteen rings.html';
    await rename(path.join(library, ...RINGS.split('/')), path.join(library, ...to.split('/')));
    await writeFile(path.join(library, ...HUB.split('/')), file(HUB).replaceAll('Twelve iron rings', 'Thirteen rings').replaceAll('Twelve%20iron%20rings', 'Thirteen%20rings'));
    await page.evaluate(([from, to]) => window.hoard.wiki.pane.named(from, to), [RINGS, to]);
    await expect(wish(page, 'Thirteen rings').locator('p')).toHaveText(NOT('Thirteen rings', 'revised'));
    await rm(path.join(library, ...CHAIN.split('/')));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(wish(page, CHAINS).locator('p')).toHaveText(`${CHAINS} was deleted or moved somewhere else, so its draft status was not changed.`);
    await expect(press(page, CHAINS, 'Try again')).toHaveCount(0);
    await answers(app, {});
    await press(page, 'Thirteen rings', 'Try again').click();
    await expect.poll(() => statusIn(file(to))).toBe('revised');
    await expect.poll(() => rowIn(file(HUB), 'Thirteen rings')).toBe('revised');
    await page.waitForTimeout(600); // the row above it has just gone
    await press(page, CHAINS, 'Leave it as it is').click();
    await expect(press(page, CHAINS, /./)).toHaveCount(0);
  });
});

test('a status set by the writer in the piece\'s own properties settles it', async () => {
  await onHub(async (vault) => {
    const { app, page, file } = vault;
    await refused(vault);
    await table(page).getByText(RING, { exact: true }).click();
    await expect(columnTitle(page)).toHaveText(RING);
    await expect(wish(page, RING)).toHaveCount(1);
    await answers(app, {});
    const properties = page.getByRole('region', { name: 'Properties' });
    await properties.getByRole('button', { name: /^Change draft status, now /i }).click();
    await properties.getByRole('option', { name: 'submitted', exact: true }).click();
    await expect.poll(() => statusIn(file(RINGS))).toBe('submitted');
    await expect(page.locator(`${OVER} .hoard-unmade-note:visible`)).toHaveCount(0);
  });
});

for (const [how, before, after] of [['failed', 'fail', 'the disk could not be reached'], ['had no answer', 'hold', 'NEO closed before that was done']]) {
  test(`one that ${how} is still said once NEO is opened again, and Try again makes it`, async () => {
    const notes = filledVault();
    const first = await launchBook({ notes });
    const { library, profile } = first;
    const file = (id) => onDisk(library, id);
    try {
      await openHub(first.page);
      await failing(first.app, before);
      await pick(first.page, RING, 'revised');
      if (before === 'hold') await expect.poll(() => holding(first.app)).toBe(1);
      else await expect(said(first.page)).toContainText(NOT(RING, 'revised'));
      await first.fixture.close({ remove: false });
      expect(file(RINGS)).toBe(notes[RINGS]);
      const { page, fixture } = await launchBook({ profile });
      try {
        await leave(page);
        await expect(wish(page, RING).locator('p')).toHaveText(`The draft status of ${RING} was not changed to revised: ${after}.`);
        await press(page, RING, 'Try again').click();
        await expect.poll(() => statusIn(file(RINGS))).toBe('revised');
        await expect.poll(() => rowIn(file(HUB), RING)).toBe('revised');
        clean(library, notes);
      } finally {
        await fixture.close({ remove: false });
      }
    } finally {
      await rm(profile, { recursive: true, force: true });
    }
  });
}

for (const pageTheme of ['night', 'paper', 'light']) {
  test(`in the ${pageTheme} look the rows are read and pressed with ease, and their buttons say what they are about`, async () => {
    await onHub(async (vault) => {
      const { page } = vault;
      await refused(vault);
      await refused(vault, CHAINS, 'submitted');
      if (SHOTS) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
      }
      await leave(page);
      for (const name of ['Try again', 'Leave it as it is']) await expect(press(page, RING, name)).toHaveAccessibleDescription(NOT(RING, 'revised'));
      expect(await small(page, OVER)).toEqual([]);
      const { faint, seen } = await contrast(page, OVER);
      expect(faint).toEqual([]);
      expect(seen).toBeGreaterThanOrEqual(6);
      expect(await page.locator(OVER).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, pageTheme === 'night' ? 'status-not-saved.png' : `status-not-saved-${pageTheme}.png`) });
    }, { library: { pageTheme } });
  });
}
