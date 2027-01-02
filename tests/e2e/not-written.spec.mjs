import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { contrast, small } from '../support/looks.mjs';
import { pagesTab } from '../support/library-pages.mjs';
import { answers, holding, interfaceSize, launchVault, note, onDisk, openNote, release, row } from '../support/notes-vault.mjs';
import { FIELD, openPalette, PALETTE, rows, run } from '../support/palette.mjs';
import { marked, pageBeside } from '../support/pane-page.mjs';
import { ACT, entries, ENTRIES, entry, leads, LINKED, LIST, many, QUAY, TITLE, TOLLS, way, WINTER } from '../support/unwritten.mjs';

// The Not written yet list (src/hoard/wiki/not-written.ts), with real keys and a real pointer. Rules:
// - it stands where a note would, so Back returns from it and to it, at the same place;
// - it tells every name that leads nowhere, with slips and files apart, and never says none when it does not know;
// - pointing changes where links lead and no word a reader sees, and is undone from its row;
// - words typed and not saved are not lost by it.
// LIST_SHOTS=<folder> takes the pictures.

const EDITOR = '.hoard-page-column .hoard-note-editor .cm-content';
const title = (page) => page.locator(TITLE);
const button = (page, name) => page.getByRole('button', { name, exact: true });
const said = (page) => page.locator(`${LIST} .hoard-status`);
/** The Pages list in sight: beside a book it closes once the pointer has left it. */
const pagesList = async (page) => { if (await page.locator('#nav-pane').isVisible()) await pagesTab(page); };
const openList = async (page) => {
  await pagesList(page);
  await way(page).click();
  await expect(title(page)).toHaveText(/^Not written yet/);
};
/** The writer comes back to NEO from another program. */
const comeBack = (page) => page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
const read = (page, id) => page.evaluate((id) => window.hoard.wiki.pane.open(id), id);

const onNotes = (notes = LINKED) => async (run) => {
  const vault = await launchVault({ notes });
  try { await run(vault); } finally { await vault.fixture.close(); }
};
const besideBook = (notes = LINKED) => async (run) => {
  const beside = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra: notes, tracked: false });
  try {
    await pagesTab(beside.page);
    await run(beside);
  } finally { await beside.fixture.close(); }
};
const IN_BOTH = { 'on the Notes screen': onNotes, 'beside a book': besideBook };

for (const [place, open] of Object.entries(IN_BOTH)) {
  test(`it is opened from the Pages list, tells each name in its group, and Back and Forward walk through it, ${place}`, async () => {
    await open()(async ({ page }) => {
      await expect(way(page)).toHaveAccessibleName('Not written yet, 5 names');
      await expect(way(page)).toHaveText('Not written yet5');
      await read(page, ACT);
      await expect(title(page)).toHaveText('Act Two');
      await openList(page);
      await expect(title(page)).toHaveText('Not written yet (5)');
      expect(await entries(page)).toEqual(ENTRIES);
      await expect(page.locator(`${LIST} h3`)).toHaveText(['Probably a slip', 'Missing files']);
      await expect(page.locator(LIST)).toContainText('Each of these almost matches a note you have.');
      await expect(page.locator(LIST)).toContainText('These name a picture or a PDF, not a note.');
      expect(await page.locator(`${LIST} li`).evaluateAll((all) => all.map((li) => li.querySelector('.hoard-unwritten-link').textContent))).toEqual(['The Drowned Fair', 'Kelp Treaty', 'Ferry Toll', 'Harbor Master', 'tide-tables.pdf']);
      await expect(way(page)).toHaveAttribute('aria-current', 'page');
      await expect(page.locator(EDITOR)).toHaveCount(0);

      await button(page, 'Back to Act Two').click();
      await expect(title(page)).toHaveText('Act Two');
      await expect(page.locator(LIST)).toBeHidden();
      await expect(way(page)).not.toHaveAttribute('aria-current', /./);
      await button(page, 'Forward to Not written yet').click();
      await expect(title(page)).toHaveText('Not written yet (5)');
      expect(await entries(page)).toEqual(ENTRIES);
      // pressed where it is already, it is no new stop
      await openList(page);
      await page.locator(TITLE).focus();
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(title(page)).toHaveText('Act Two');
    });
  });

  test(`a note is started from it, its name goes once the note is written, and the place on the list is kept, ${place}`, async () => {
    await open({ ...LINKED, ...many(60), 'wiki/Tide Log.html': '<p>Slack water at noon.</p>\n'.repeat(200) })(async ({ page, library }) => {
      await openList(page);
      const button40 = entry(page, 'Cousin 40').getByRole('button');
      await button40.scrollIntoViewIfNeeded();
      const top = () => button40.evaluate((el) => Math.round(el.getBoundingClientRect().top));
      const before = await top();
      // a page starts at its top, however far down the list was
      await read(page, 'wiki/Tide Log.html');
      await expect(title(page)).toHaveText('Tide Log');
      expect(await page.evaluate(() => document.querySelector('.hoard-col-scroll').scrollTop)).toBe(0);
      await title(page).focus();
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(title(page)).toHaveText('Not written yet (65)');
      expect(await top()).toBe(before);
      await expect(button40).toHaveAccessibleName('Start this note Cousin 40');
      await button40.focus();
      await page.keyboard.press('Enter');
      await expect(title(page)).toHaveText('Cousin 40');
      await expect(page.locator(EDITOR)).toBeFocused();
      expect(await page.evaluate(() => document.querySelector('.hoard-col-scroll').scrollTop)).toBe(0);
      // gone from as it is, it leaves nothing
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(title(page)).toHaveText('Not written yet (65)');
      await expect(button40).toBeFocused();
      expect(await top()).toBe(before);
      await page.keyboard.press('Enter');
      await expect(page.locator(EDITOR)).toBeFocused();
      await page.keyboard.type('Owes nothing.');
      await expect.poll(() => { try { return onDisk(library, 'inbox/Cousin 40.html'); } catch { return ''; } }).toContain('Owes nothing.');
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(title(page)).toHaveText('Not written yet (64)');
      await expect(entry(page, 'Cousin 40')).toHaveCount(0);
      await expect(entry(page, 'Cousin 41')).toBeInViewport();
      await expect(way(page)).toHaveAccessibleName('Not written yet, 64 names');
      // a note whose words are deleted is there still, so its name does not come back
      await page.keyboard.press('Alt+ArrowRight');
      await expect(title(page)).toHaveText('Cousin 40');
      await page.locator(EDITOR).click();
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Delete');
      await expect.poll(() => onDisk(library, 'inbox/Cousin 40.html')).not.toContain('nothing');
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(title(page)).toHaveText('Not written yet (64)');
      // an address says where its note goes
      await entry(page, 'Kelp Treaty').getByRole('button').click();
      await expect(page.locator(EDITOR)).toBeFocused();
      await page.keyboard.type('Signed twice.');
      await expect.poll(() => { try { return onDisk(library, 'lore/Kelp Treaty.html'); } catch { return ''; } }).toContain('Signed twice.');
    });
  });

  test(`a slip is pointed at its note in every note that has it, by keys, and undone from its row, ${place}`, async () => {
    await open()(async ({ page, library }) => {
      const files = () => [ACT, WINTER].map((id) => onDisk(library, id));
      const was = files();
      await openList(page);
      const slip = entry(page, 'Ferry Toll');
      const point = button(page, 'Point to Ferry Tolls in 2 notes Ferry Toll');
      await point.focus();
      await page.keyboard.press('Enter');
      await expect(slip).toContainText('Ferry Toll now points to Ferry Tolls in 2 notes.');
      await expect(page.locator(`${LIST} [role=status]`, { hasText: 'now points to' })).toHaveText('Ferry Toll now points to Ferry Tolls in 2 notes.');
      expect(files()).toEqual(was.map((html) => html.replace('[[Ferry Toll]]', leads('Ferry Toll'))));
      // it stays where it was, and counts no more
      expect((await entries(page)).map(([name]) => name)).toEqual(ENTRIES.map(([name]) => name));
      await expect(title(page)).toHaveText('Not written yet (4)');
      await expect(button(page, 'Undo Ferry Toll')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(point).toBeFocused();
      expect(files()).toEqual(was);
      await expect(title(page)).toHaveText('Not written yet (5)');
      expect(await entries(page)).toEqual(ENTRIES);
      // done again and left there, it is gone when the list is opened anew, and not when it is come back to
      await page.keyboard.press('Enter');
      await expect(button(page, 'Undo Ferry Toll')).toBeFocused();
      await read(page, TOLLS);
      await expect(title(page)).toHaveText('Ferry Tolls');
      await page.locator(TITLE).focus();
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(button(page, 'Undo Ferry Toll')).toBeVisible();
      await read(page, TOLLS);
      await expect(title(page)).toHaveText('Ferry Tolls');
      await openList(page);
      await expect(entry(page, 'Harbor Master')).toBeVisible();
      await expect(slip).toHaveCount(0);
    });
  });
}

test('words typed in a note and not saved are in it still, links and all, when the list has pointed them', async () => {
  await onNotes()(async ({ page, library, fixture }) => {
    await openNote(page, 'Winter Ferry', 'Writing');
    await answers(fixture.app, { 'pages.edit': 'fail', 'pages.write': 'fail' });
    await page.locator(`${EDITOR} .cm-line`, { hasText: 'Noon is slack' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Fog holds.');
    await expect(page.locator('.hoard-note-problem')).toContainText('Your change was not saved');
    await openList(page);
    await entry(page, 'Ferry Toll').getByRole('button').click();
    await expect(entry(page, 'Ferry Toll')).toContainText('now points to');
    expect(onDisk(library, WINTER)).not.toContain('Fog holds.');
    await answers(fixture.app, {});
    await read(page, WINTER);
    await expect(page.locator(EDITOR)).toContainText('Fog holds.');
    await expect.poll(() => onDisk(library, WINTER)).toContain('shows. Fog holds.');
    expect(onDisk(library, WINTER)).toContain(leads('Ferry Toll'));
  });
});

test('while it is read it says so, a slow or failed read says that with a way to ask again, and none is said only when there is none', async () => {
  await onNotes()(async ({ page, library, fixture }) => {
    await answers(fixture.app, { 'pages.dead-names': 'hang' });
    await page.reload();
    await page.waitForFunction(() => !!window.hoard && !!library);
    await expect(way(page)).toHaveAccessibleName('Not written yet');
    await openList(page);
    await expect(title(page)).toHaveText('Not written yet');
    await expect(said(page)).toHaveText('Looking through your notes…');
    await expect(said(page)).toHaveText('This is taking a while.', { timeout: 6000 });
    await answers(fixture.app, { 'pages.dead-names': 'fail' });
    await button(page, 'Try again').click();
    await expect(said(page)).toHaveText('This list could not be read: the disk could not be reached.');
    await expect(page.locator(LIST)).not.toContainText('Every link');
    await expect(way(page)).toHaveAccessibleName('Not written yet');
    await answers(fixture.app, {});
    await button(page, 'Try again').focus();
    await page.keyboard.press('Enter');
    await expect(title(page)).toHaveText('Not written yet (5)');
    await expect(title(page)).toBeFocused();
    await expect(said(page)).toBeHidden();
    await expect(button(page, 'Try again')).toBeHidden();
    expect(await entries(page)).toEqual(ENTRIES);

    // the list it has stays through a read that fails
    await answers(fixture.app, { 'pages.dead-names': 'fail' });
    await writeFile(path.join(library, QUAY), note('Low Quay', '<p>Out of sight.</p>'));
    await comeBack(page);
    await expect(said(page)).toHaveText('This list could not be read: the disk could not be reached.');
    expect(await entries(page)).toEqual(ENTRIES);
    // and is brought up to date by the next, which the writer coming back to NEO asks for
    await answers(fixture.app, {});
    await comeBack(page);
    await expect(entry(page, 'The Drowned Fair')).toContainText('Used in 2 notes');
    await expect(entry(page, 'Kelp Treaty')).toContainText('Used in 1 note');
    for (const id of [ACT, WINTER]) await writeFile(path.join(library, id), note('x', '<p>No links.</p>'));
    await comeBack(page);
    await expect(title(page)).toHaveText('Not written yet (0)');
    await expect(page.locator(`${LIST} .hoard-wiki-empty`)).toHaveText('Every link leads to a note. A link to a name with no note shows up here.');
    await expect(page.locator(`${LIST} li`)).toHaveCount(0);
    await expect(way(page)).toHaveAccessibleName('Not written yet, 0 names');
    await expect(page.locator(`${LIST} .hoard-note-said`)).toHaveText('Not written yet, 0 names');
  });
});

test('with the front page: the arrows walk every row over the folders both ways, and Back leads from a note to the list to the front page, the keyboard in each', async () => {
  await onNotes()(async ({ page, library }) => {
    const top = (name) => page.locator('#notes-list').getByRole('button', { name, exact: true });
    const heading = page.locator('.hoard-page-column').getByRole('heading', { name: 'Recently changed' });
    const rows = [top('New note'), top('Recently changed'), way(page), page.locator('#notes-list .hoard-tree-name[data-key]').first()];
    await expect(way(page)).toBeVisible();
    await rows[0].focus();
    for (const next of rows.slice(1)) {
      await page.keyboard.press('ArrowDown');
      await expect(next).toBeFocused();
    }
    for (const next of rows.slice(0, -1).reverse()) {
      await page.keyboard.press('ArrowUp');
      await expect(next).toBeFocused();
    }

    await rows[2].press('Enter');
    await expect(title(page)).toHaveText('Not written yet (5)');
    await expect(heading).toBeHidden();
    await expect(page.locator('#notes-list [aria-current=page]')).toHaveCount(1);
    await entry(page, 'Kelp Treaty').getByRole('button').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator(EDITOR)).toBeFocused();
    await page.keyboard.type('Signed twice.');
    // at once: what was typed is saved on the way
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(title(page)).toHaveText('Not written yet (4)');
    await expect(title(page)).toBeFocused();
    expect(onDisk(library, 'lore/Kelp Treaty.html')).toContain('Signed twice.');
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(heading).toBeFocused();
    await expect(page.locator(LIST)).toBeHidden();
    await expect(title(page)).toBeHidden();
    await expect(page.locator('.hoard-front-title').first()).toHaveText('Kelp Treaty');
    await expect(page.locator('.hoard-front-title')).toHaveCount(6);
    await page.keyboard.press('Alt+ArrowRight');
    await expect(title(page)).toBeFocused();
    await expect(title(page)).toHaveText('Not written yet (4)');
    await page.keyboard.press('Alt+ArrowRight');
    await expect(title(page)).toHaveText('Kelp Treaty');
    await expect(title(page)).toBeFocused();
    await button(page, 'Back to Not written yet').click();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(heading).toBeVisible();
    // neither page is a note to go to
    await page.keyboard.press('Control+o');
    await expect(page.locator('#go-to .go-note').first()).toBeVisible();
    expect((await page.locator('#go-to .go-note .palette-words').allTextContents()).filter((name) => /written|recent/i.test(name))).toEqual([]);
  });
});

test('its command takes the keyboard from the note at once, though what was typed there is slow to save', async () => {
  await onNotes()(async ({ app, page, library }) => {
    await read(page, QUAY);
    await page.locator(EDITOR).click();
    await page.keyboard.press('Control+End');
    await answers(app, { 'pages.edit': 'hold' });
    await page.keyboard.type(' Foghorn');
    await run(page, 'Show names not written yet');
    await page.keyboard.type('zzz');
    await expect.poll(() => holding(app)).toBeGreaterThan(0);
    await answers(app, {});
    await release(app);
    await expect(title(page)).toHaveText('Not written yet (5)');
    await expect(title(page)).toBeFocused();
    expect(onDisk(library, QUAY)).toContain('Foghorn');
    expect(onDisk(library, QUAY)).not.toContain('zzz');
  });
});

test('a library with no pages has no row for it', async () => {
  await onNotes({})(async ({ page }) => {
    await expect(page.locator('#notes-list')).toContainText('No notes yet.');
    await expect(way(page)).toHaveCount(0);
  });
});

test('pointing that is slow, fails, or leaves a note says so in its row, and is not asked for twice', async () => {
  await onNotes()(async ({ page, library, fixture }) => {
    const was = [ACT, WINTER].map((id) => onDisk(library, id));
    await openList(page);
    const slip = entry(page, 'Ferry Toll');
    const point = button(page, 'Point to Ferry Tolls in 2 notes Ferry Toll');
    await answers(fixture.app, { 'pages.point': 'fail' });
    await point.focus();
    await page.keyboard.press('Enter');
    await expect(slip).toContainText('Nothing was changed: the disk could not be reached.');
    await expect(point).toBeFocused();
    await answers(fixture.app, { 'pages.point': 'fail', 'pages.dead-names': 'fail' });
    await page.keyboard.press('Enter');
    await expect(slip).toContainText('Some links may have been changed, or none: the disk could not be reached.');
    expect([ACT, WINTER].map((id) => onDisk(library, id))).toEqual(was);

    await answers(fixture.app, { 'pages.point': 'hold' });
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(point).toHaveAttribute('aria-disabled', 'true');
    await expect(slip).toContainText('Still changing your notes.', { timeout: 6000 });
    expect(await holding(fixture.app)).toBe(1);
    // a note that is typed in at that moment is left, and so is a name with formatting in it
    await writeFile(path.join(library, WINTER), was[1].replace('[[Ferry Toll]]', '[[Ferry <b>Toll</b>]]'));
    await release(fixture.app);
    await expect(slip).toContainText('Ferry Toll now points to Ferry Tolls. 1 note could not be changed, so it still uses it.');
    await expect(slip).toContainText('Used in 1 note');
    await expect(button(page, 'Point to Ferry Tolls Ferry Toll')).toBeFocused();
    await answers(fixture.app, { 'pages.unpoint': 'fail' });
    await button(page, 'Undo Ferry Toll').focus();
    await page.keyboard.press('Enter');
    await expect(slip).toContainText('The links were not put back: the disk could not be reached.');
    await answers(fixture.app, {});
    // the link typed over since is the writer's
    await writeFile(path.join(library, ACT), was[0].replace('[[Ferry Toll]]', leads('fare')));
    await button(page, 'Undo Ferry Toll').focus();
    await page.keyboard.press('Enter');
    await expect(slip).toContainText('1 note was changed since, so its links still lead to Ferry Tolls.');
    // it can be asked for again, once the note can be changed
    await expect(button(page, 'Undo Ferry Toll')).toBeFocused();
    expect(onDisk(library, ACT)).toContain(leads('fare'));
  });
});

// Rule: the list tells what the notes hold, whatever became of a change or of its answer.
test('an undo that puts nothing back puts no name on the list, and one that puts some back counts those', async () => {
  await onNotes()(async ({ page, library }) => {
    await openList(page);
    await entry(page, 'Harbor Master').getByRole('button').click();
    await expect(title(page)).toHaveText('Not written yet (4)');
    await writeFile(path.join(library, ACT), onDisk(library, ACT).replace('>Harbor Master</a>', '>the master</a>'));
    // the list is read with that in it, so what is read after the undo is nothing new
    await comeBack(page);
    await button(page, 'Undo Harbor Master').click();
    await expect(entry(page, 'Harbor Master')).toContainText('1 note was changed since, so its links still lead to Harbour Master.');
    await expect(title(page)).toHaveText('Not written yet (4)');
    await comeBack(page);
    await expect(title(page)).toHaveText('Not written yet (4)');
    await expect(way(page)).toHaveAccessibleName('Not written yet, 4 names');
    await expect(entry(page, 'Harbor Master')).not.toContainText('Used in');

    await entry(page, 'Ferry Toll').getByRole('button').click();
    await expect(title(page)).toHaveText('Not written yet (3)');
    await writeFile(path.join(library, ACT), onDisk(library, ACT).replace(leads('Ferry Toll'), leads('the toll')));
    await button(page, 'Undo Ferry Toll').click();
    await expect(title(page)).toHaveText('Not written yet (4)');
    await expect(entry(page, 'Ferry Toll')).toContainText('Used in 1 note');
    await expect(entry(page, 'Ferry Toll')).toContainText('1 note was changed since');
  });
});

test('links that were changed are said to be in their row, with Undo, when the answer is lost or the history did not take them', async () => {
  await onNotes()(async ({ page, library, fixture }) => {
    const was = [ACT, WINTER].map((id) => onDisk(library, id));
    const slip = entry(page, 'Ferry Toll');
    const point = button(page, 'Point to Ferry Tolls in 2 notes Ferry Toll');
    const undo = button(page, 'Undo Ferry Toll');
    const pointed = () => was.map((html) => html.replace('[[Ferry Toll]]', leads('Ferry Toll')));
    const files = () => [ACT, WINTER].map((id) => onDisk(library, id));
    await openList(page);
    for (const [how, says] of [
      [{ 'pages.point': 'lost' }, 'Ferry Toll now points to Ferry Tolls in 2 notes.'],
      [{ 'pages.point': 'lost', 'pages.dead-names': 'fail' }, 'Some links may have been changed, or none: the disk could not be reached.'],
      [{ 'pages.point': { recorded: false } }, 'Ferry Toll now points to Ferry Tolls in 2 notes. The library\'s history could not take this change yet.'],
    ]) {
      await answers(fixture.app, how);
      await point.click();
      await expect(slip.locator('.hoard-unwritten-said')).toHaveText(says);
      expect(files()).toEqual(pointed());
      await answers(fixture.app, {});
      await undo.click();
      await expect(point).toBeVisible();
      await expect(undo).toHaveCount(0);
      await expect(slip.locator('.hoard-unwritten-said')).toHaveCount(0);
      expect(files()).toEqual(was);
      await expect(title(page)).toHaveText('Not written yet (5)');
    }
    // the answer to the undo is lost
    await point.click();
    await answers(fixture.app, { 'pages.unpoint': 'lost' });
    await undo.click();
    await expect(page.locator(`${LIST} .hoard-note-said`)).toHaveText('The links to Ferry Toll are as they were.');
    await expect(undo).toHaveCount(0);
    expect(files()).toEqual(was);
    // the change is one NEO no longer has
    await answers(fixture.app, { 'pages.unpoint': { notes: 0, left: 0, known: false } });
    await point.click();
    await undo.click();
    await expect(slip).toContainText('The links were not put back: NEO was closed since they were changed.');
    await writeFile(path.join(library, 'writing/Act Three.html'), note('Act Three', '<p>Paid the [[Lantren]].</p>'));
    // and the note was renamed since
    await answers(fixture.app, {});
    await entry(page, 'Harbor Master').getByRole('button').click();
    await expect(button(page, 'Undo Harbor Master')).toBeVisible();
    await rename(path.join(library, ACT), path.join(library, 'writing/Act Four.html'));
    await button(page, 'Undo Harbor Master').click();
    await expect(entry(page, 'Harbor Master')).toContainText('The links were not put back: “Act Two” was renamed, moved or deleted since.');
  });
});

test('some notes pointed to one of two equally near and the rest to the other are told apart, and one Undo puts all back', async () => {
  const tells = '<p>Nobody pays the [[Ferry Tills]].</p>';
  await onNotes({ ...LINKED, 'lore/Ferry Tells.html': note('Ferry Tells', '<p>x</p>'), [WINTER]: note('Winter Ferry', tells), [QUAY]: note('Low Quay', tells) })(async ({ page, library, fixture }) => {
    const was = [WINTER, QUAY].map((id) => onDisk(library, id));
    await openList(page);
    const slip = entry(page, 'Ferry Tills');
    await answers(fixture.app, { 'pages.point': 'hold' });
    await slip.getByRole('button', { name: 'Point to Ferry Tells' }).click();
    await expect.poll(() => holding(fixture.app)).toBe(1);
    await writeFile(path.join(library, QUAY), was[1].replace('Tills', '<b>Tills</b>'));
    await release(fixture.app);
    await expect(slip).toContainText('Ferry Tills now points to Ferry Tells. 1 note could not be changed');
    await answers(fixture.app, {});
    await writeFile(path.join(library, QUAY), was[1]);
    await slip.getByRole('button', { name: 'Point to Ferry Tolls' }).click();
    await expect(slip.locator('.hoard-unwritten-said')).toHaveText('Ferry Tills now points to Ferry Tells. Ferry Tills now points to Ferry Tolls.');
    expect(onDisk(library, QUAY)).toContain('<a href="Ferry%20Tolls.html">Ferry Tills</a>');
    await button(page, 'Undo Ferry Tills').click();
    await expect(slip).toContainText('Used in 2 notes');
    expect([WINTER, QUAY].map((id) => onDisk(library, id))).toEqual(was);
  });
});

// Rule: a mark on words the reader sees stays on them, and what it changes is the words.
test('a comment and a suggestion on a link\'s words stay on them once it is pointed, and the suggestion changes the words and not where the link leads', async () => {
  const text = 'Nobody has settled who at the quay pays the [[Ferry Toll]] at dusk.';
  const off = text.indexOf('Ferry Toll');
  const anchor = { exact: 'Ferry Toll', prefix: text.slice(off - 32, off), suffix: ']] at dusk.', pIdx: 1, off, commit: null };
  const at = '2026-12-20T09:00:00.000Z';
  const mark = (id, who, rest) => ({ id, anchor, state: 'open', created: { who, at }, thread: [], history: [], ...rest });
  const marks = [mark('m-word1', 'author', { kind: 'comment', thread: [{ id: 'n-word1', who: 'author', at, body: 'Which toll?' }] }), mark('m-word2', 'librarian', { kind: 'substitution', proposed: 'ferry fare' })];
  await onNotes({ ...LINKED, [ACT]: note('Act Two', `<p>${text}</p>`), [`.neo/marks/${ACT}.json`]: JSON.stringify({ version: 1, marks }) })(async ({ page, library }) => {
    const looks = async () => { for (const name of ['comment', 'suggestion']) await expect.poll(() => marked(page, `hoard-pane-${name}`)).toEqual(['Ferry Toll']); };
    await read(page, ACT);
    await looks();
    await openList(page);
    await entry(page, 'Ferry Toll').getByRole('button').click();
    await expect(button(page, 'Undo Ferry Toll')).toBeVisible();
    await read(page, ACT);
    await looks();
    await page.locator('.hoard-mark[data-mark="m-word2"]').getByRole('button', { name: 'Accept', exact: true }).click({ force: true });
    await expect.poll(() => onDisk(library, ACT)).toContain(`pays the ${leads('ferry fare')} at dusk.`);
  });
});

test('a name equally near two notes has a button for each, and NEO picks none', async () => {
  await onNotes({ ...LINKED, 'lore/Ferry Tells.html': note('Ferry Tells', '<p>x</p>'), [WINTER]: note('Winter Ferry', '<p>Nobody pays the [[Ferry Tills]].</p>') })(async ({ page, library }) => {
    await openList(page);
    const slip = entry(page, 'Ferry Tills');
    await expect(slip).toContainText('Equally close to 2 notes.');
    await expect(slip.getByRole('button')).toHaveText(['Point to Ferry Tells', 'Point to Ferry Tolls']);
    await slip.getByRole('button', { name: 'Point to Ferry Tells' }).click();
    await expect(slip).toContainText('Ferry Tills now points to Ferry Tells.');
    expect(onDisk(library, WINTER)).toContain('<a href="../lore/Ferry%20Tells.html">Ferry Tills</a>');
  });
});

test('an answer that was asked for before a slip was pointed, and comes after, does not put its name back', async () => {
  await onNotes()(async ({ page, library, fixture }) => {
    await openList(page);
    await expect(entry(page, 'Ferry Toll')).toBeVisible();
    // the names as they are now, on their way
    await answers(fixture.app, { 'pages.dead-names': 'made late' });
    await writeFile(path.join(library, QUAY), note('Low Quay', '<p>See [[Old Tollen]].</p>'));
    await comeBack(page);
    await expect.poll(() => holding(fixture.app)).toBeGreaterThan(0);
    // and the read after the change, which would put it right, fails
    await answers(fixture.app, { 'pages.dead-names': 'fail' });
    await entry(page, 'Ferry Toll').getByRole('button').click();
    await expect(said(page)).toContainText('This list could not be read');
    await release(fixture.app);
    await page.waitForTimeout(500);
    await expect(entry(page, 'Ferry Toll')).toContainText('now points to');
    await expect(entry(page, 'Ferry Toll')).not.toContainText('Used in');
    await answers(fixture.app, {});
    await comeBack(page);
    // Old Tollen and Kelp Treaty, the fair, Harbor Master and a file
    await expect(title(page)).toHaveText('Not written yet (5)');
  });
});

test('a long list is drawn a part at a time, and what is added takes the focus', async () => {
  await onNotes(many(130))(async ({ page }) => {
    await openList(page);
    await expect(title(page)).toHaveText('Not written yet (130)');
    await expect(page.locator(`${LIST} li`)).toHaveCount(50);
    await button(page, 'Show 50 more').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator(`${LIST} li`)).toHaveCount(100);
    await expect(page.locator(`${LIST} li`).nth(50).getByRole('button')).toBeFocused();
    await button(page, 'Show 30 more').click();
    await expect(page.locator(`${LIST} li`)).toHaveCount(130);
    await expect(page.getByRole('button', { name: /^Show \d+ more/ })).toHaveCount(0);
  });
});

test('names that go leave the rest where they are, wherever the keyboard was left, at any Interface size', async () => {
  for (const [open, first, reading, goes, size] of [[onNotes, 'Cousin 75', 'Cousin 78', false, 1], [besideBook, 'Cousin 7', 'Cousin 71', true, 1], [onNotes, 'Cousin 75', 'Cousin 78', false, 1.5]]) {
    await open(many(130))(async ({ page, library }) => {
      await interfaceSize(page, size);
      await openList(page);
      await button(page, 'Show 50 more').click();
      await button(page, 'Show 30 more').click();
      await expect(page.locator(`${LIST} li`)).toHaveCount(130);
      await entry(page, first).evaluate((li) => {
        const scroller = li.closest('.hoard-col-scroll');
        scroller.scrollTop += (li.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 10) / scroller.currentCSSZoom;
      });
      const top = () => entry(page, reading).evaluate((li) => Math.round(li.getBoundingClientRect().top));
      const before = await top();
      await writeFile(path.join(library, 'lore/Ledger 1.html'), note('Ledger 1', '<p>All paid.</p>'));
      await comeBack(page);
      await expect(title(page)).toHaveText('Not written yet (80)');
      await expect(entry(page, first)).toHaveCount(goes ? 0 : 1);
      expect(await top()).toBe(before);
    });
  }
});

test('it is found by name in the command palette, which says when it can\'t be shown', async () => {
  await onNotes()(async ({ page }) => {
    await openNote(page, 'Act Two', 'Writing');
    await page.locator(EDITOR).click();
    await run(page, 'Show names not written yet');
    await expect(title(page)).toHaveText('Not written yet (5)');
    await expect(title(page)).toBeFocused();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(title(page)).toHaveText('Act Two');
    await page.locator('#places').getByRole('button', { name: 'Books', exact: true }).click();
    await openPalette(page);
    await page.locator(FIELD).fill('Show names not written yet');
    expect((await rows(page))[0]).toMatchObject({ words: 'Show names not written yet', works: false });
    await expect(page.locator(PALETTE)).toContainText('Open a book or your notes first.');
  });
});

test('a note renamed in the Pages list while the list shows takes its name off it', async () => {
  await onNotes()(async ({ page }) => {
    await openList(page);
    await row(page, 'Lore').click();
    await row(page, 'Harbour Master').focus();
    await page.keyboard.press('F2');
    await page.locator('.hoard-tree-input').fill('Harbor Master');
    await page.keyboard.press('Enter');
    await expect(title(page)).toHaveText('Not written yet (4)');
    await expect(entry(page, 'Harbor Master')).toHaveCount(0);
  });
});

for (const [name, ready] of Object.entries({
  dark: () => {},
  light: () => { document.body.classList.replace('night', 'light'); },
  'white paper in the dark': () => { document.body.classList.remove('night'); },
  'twice the size': () => { document.documentElement.style.setProperty('--ui-zoom', 2); },
  'right to left': () => { document.documentElement.dir = 'rtl'; },
})) {
  test(`it can be read and its buttons hit, beside a book and on the Notes screen: ${name}`, async () => {
    const shots = process.env.LIST_SHOTS;
    if (shots) mkdirSync(shots, { recursive: true });
    for (const [place, open] of Object.entries(IN_BOTH)) {
      await open()(async ({ page, fixture }) => {
        await page.evaluate(ready);
        const cdp = await page.context().newCDPSession(page);
        const [width, height] = await page.evaluate(() => [innerWidth, innerHeight]);
        if (shots) await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
        const look = async (state) => {
          const what = `${name}, ${place}, ${state}`;
          for (const root of [LIST, '.hoard-tree-unwritten']) expect((await contrast(page, root)).faint, what).toEqual([]);
          expect(await small(page, LIST), what).toEqual([]);
          expect((await way(page).boundingBox()).height, what).toBeGreaterThanOrEqual(44);
          expect(await page.evaluate((list) => {
            const box = document.querySelector('.hoard-col-scroll');
            return [box.scrollWidth - box.clientWidth, ...[...document.querySelectorAll(`${list} *`)].filter((el) => !el.closest('.hoard-note-said')).map((el) => el.scrollWidth - el.clientWidth)].filter((over) => over > 1);
          }, LIST), `${what}: nothing is cut off at the side`).toEqual([]);
          // playwright's own picture is at one pixel each in Electron
          if (shots) await writeFile(path.join(shots, `list-${state}-${place}-${name}.png`.replaceAll(' ', '-')), (await cdp.send('Page.captureScreenshot')).data, 'base64');
        };
        await openList(page);
        await expect(title(page)).toHaveText('Not written yet (5)');
        await look('names');
        await entry(page, 'Ferry Toll').getByRole('button').click();
        await expect(entry(page, 'Ferry Toll')).toContainText('now points to');
        await look('pointed');
        await answers(fixture.app, { 'pages.dead-names': 'fail' });
        await comeBack(page);
        await expect(said(page)).toBeVisible();
        await look('failed');
      });
    }
  });
}
