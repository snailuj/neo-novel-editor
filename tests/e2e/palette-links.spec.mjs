import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { EDITOR, note, onDisk } from '../support/notes-vault.mjs';
import { CHOSEN, choose, FIELD, launch, openPalette, PALETTE, rows, run } from '../support/palette.mjs';

// Rules for the command palette (src/palette) and links to other notes (src/note-editor/links.ts):
// - opened over a link half typed, it is as another window: the file has the note as it would be were
//   the link left now, and with the palette closed, whichever way, the link is still being typed, in
//   the same place, with the same note chosen;
// - a command run then does what its key does there;
// - what the strip under a link offers can be run by name, and says why where it can't be;
// - a note begun from a link has no file until it is typed in, and no command makes one or works on one.

const noteText = (page) => page.evaluate(() => window.hoard.paneMarks.state().note.text);
/** The note, the caret, and what hangs under the link: the notes offered, the one chosen, or where it leads. */
const linking = (page) => page.evaluate(() => {
  const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection();
  return {
    text: window.hoard.paneMarks.state().note.text, focus: document.activeElement.className, caret: [anchorNode?.textContent, anchorOffset, focusNode?.textContent, focusOffset],
    hangs: [...document.querySelectorAll('.hne-hanging')].map((el) => el.innerText), chosen: document.querySelector('.hne-row[aria-selected="true"]')?.innerText ?? null,
  };
});
const inText = (page) => choose(page, `${EDITOR} .cm-line`, 24);
const inCell = async (page) => { await page.locator(`${EDITOR} td`, { hasText: 'stroke' }).click(); await page.keyboard.press('End'); };
/** The note as it was written, by undo. */
async function again(page, written) {
  for (let i = 0; i < 12 && await noteText(page) !== written; i++) await page.keyboard.press('Control+z');
  expect(await noteText(page)).toBe(written);
}

/** A link half typed: where, its keys, those that finish it, and what the file has meanwhile. */
const HALF = {
  'its name': [inText, [' ', '[', 'S', 't', 'r', 'o'], ['k', 'Enter'], 'dawn. [Stro</p>'],
  'its name, with another row chosen': [inText, [' ', '[', 'S', 't', 'r', 'o', 'ArrowDown'], ['Enter'], 'dawn. [Stro</p>'],
  'its words': [inText, [' ', '[', 'S', 't', 'r', 'o', '|', 'o', 'a', 'r'], ['s', 'Enter'], 'dawn. <a href="Strokes.html">oar</a></p>'],
  'its name, in a cell': [inCell, [' ', '[', 'S', 't', 'r', 'o'], ['k', 'Enter'], '<td>stroke [Stro</td>'],
  'its words, in a cell': [inCell, [' ', '[', 'S', 't', 'r', 'o', '|', 'o', 'a', 'r'], ['s', 'Enter'], '<td>stroke <a href="Strokes.html">oar</a></td>'],
};
const CLOSED_BY = {
  Esc: (page) => page.keyboard.press('Escape'), 'Ctrl+P': (page) => page.keyboard.press('Control+p'), 'a click beside it': (page) => page.mouse.click(8, 890),
  'a click in its field, then Esc': async (page) => { await page.locator(FIELD).click(); await page.locator('#palette-name').click(); await page.keyboard.press('Escape'); },
};
const press = async (page, keys) => { for (const key of keys) await page.keyboard.press(key); };

test('opened over a link half typed, it leaves the link as it is, and the link is finished as it would have been', async () => {
  test.setTimeout(120_000);
  const { page, library, fixture } = await launch('notes');
  try {
    const written = await noteText(page);
    const files = () => onDisk(library, 'lore/Bells.html');
    for (const [where, [go, half, rest, settled]] of Object.entries(HALF)) {
      const became = [];
      for (const palette of [false, true]) {
        await go(page);
        await press(page, half);
        await expect(page.locator('.hne-hanging'), where).toHaveCount(1);
        const before = await linking(page);
        for (const [how, close] of palette ? Object.entries(CLOSED_BY) : []) {
          await openPalette(page);
          await page.keyboard.type('bo');
          if (how === 'Esc') await expect.poll(files, where).toContain(settled);
          await expect(page.locator(FIELD)).toHaveValue('bo');
          await close(page);
          await expect(page.locator(PALETTE)).toHaveCount(0);
          expect(await linking(page), `${where}, closed by ${how}`).toEqual(before);
        }
        await press(page, rest);
        became.push(await linking(page));
        expect(became[0].text, where).toMatch(/<a href|\[\[/);
        await again(page, written);
      }
      expect(became[1], where).toEqual(became[0]);
    }
  } finally {
    await fixture.close();
  }
});

test('a command run over a link half typed does what its key does there, by Enter and by a click', async () => {
  test.setTimeout(90_000);
  const { page, fixture } = await launch('notes');
  try {
    const written = await noteText(page);
    const click = (words) => async () => {
      await openPalette(page);
      await page.locator(FIELD).fill(words);
      await page.locator(`${PALETTE} [role="option"]`, { has: page.locator('.palette-words', { hasText: new RegExp(`^${words}$`) }) }).first().click();
    };
    for (const where of ['its name', 'its words', 'its words, in a cell']) {
      for (const [words, key] of [['Bold', 'Control+b'], ['Undo', 'Control+z'], ...(where === 'its name' ? [] : [['Edit this link', 'Control+k']])]) {
        const became = [];
        for (const act of [() => page.keyboard.press(key), () => run(page, words), click(words)]) {
          await HALF[where][0](page);
          await press(page, HALF[where][1]);
          await act();
          await expect(page.locator(PALETTE)).toHaveCount(0);
          await page.waitForTimeout(100);
          became.push(await linking(page));
          await again(page, written);
        }
        expect(became[1], `${words}, over ${where}`).toEqual(became[0]);
        expect(became[2], `${words}, over ${where}, by a click`).toEqual(became[0]);
      }
    }
  } finally {
    await fixture.close();
  }
});

/** The commands about links: whether each can run, and why not. */
async function linkRows(page) {
  await openPalette(page);
  const all = (await rows(page)).filter((row) => row.place === 'In a note' && /link/i.test(row.words));
  const said = [];
  for (const { words, works } of all) {
    await page.locator(FIELD).fill(words);
    said.push([words, works || await page.locator('#palette-why').innerText()]);
  }
  await page.keyboard.press('Escape');
  return Object.fromEntries(said);
}

test('Open, Edit and Remove of a link can be run by name, in the text and in a cell, and say why where they can\'t', async () => {
  test.setTimeout(90_000);
  const { page, fixture } = await launch('notes');
  try {
    const none = 'Put the caret in a link first.';
    await inText(page);
    expect(await linkRows(page)).toEqual({ 'Add a link': true, 'Open this link': none, 'Remove this link': none });
    const written = await noteText(page);
    for (const go of [inText, inCell]) {
      await go(page);
      await press(page, HALF['its name'][1]);
      const busy = 'Finish the link you are typing first.';
      expect(await linkRows(page)).toEqual({ 'Add a link': busy, 'Open this link': busy, 'Remove this link': busy });
      await press(page, ['k', 'Enter', 'ArrowLeft', 'ArrowLeft']);
      const linked = await noteText(page);
      expect(linked).toContain('<a href="Strokes.html">Strokes</a>');
      expect(await linkRows(page)).toEqual({ 'Edit this link': true, 'Open this link': true, 'Remove this link': true });
      // Edit: as its key
      await page.keyboard.press('Control+k');
      const edited = await linking(page);
      await page.keyboard.press('Escape');
      await run(page, 'Edit this link');
      expect(await linking(page)).toEqual(edited);
      expect(edited.hangs.join()).toContain('Strokes');
      await page.keyboard.press('Escape');
      // Remove: as its button, with the words left and one undo to have it back
      await page.locator('.hne-link-strip button', { hasText: 'Remove link' }).click();
      const removed = await linking(page);
      expect(removed.text).toBe(linked.replace(/<a href[^>]*>Strokes<\/a>/, 'Strokes'));
      await page.keyboard.press('Control+z');
      expect(await noteText(page)).toBe(linked);
      await run(page, 'Remove this link');
      expect(await linking(page)).toEqual(removed);
      await page.keyboard.press('Control+z');
      expect(await noteText(page)).toBe(linked);
      await again(page, written);
    }
    // Open: the note it leads to is shown
    await inText(page);
    await press(page, [...HALF['its name'][1], 'k', 'Enter', 'ArrowLeft', 'ArrowLeft']);
    await run(page, 'Open this link');
    await expect(page.locator('#notes-page .hoard-wiki-title')).toHaveText('Strokes');
    await expect(page.locator(EDITOR).first()).toContainText('One, two.');
  } finally {
    await fixture.close();
  }
});

test('a link with no note opened by name begins the note, where what needs a file says why it can\'t run and none is made', async () => {
  test.setTimeout(60_000);
  const { page, library, fixture } = await launch('notes', { notes: { 'lore/Bells.html': note('Bells', '<p>Rung for the [[Night Ferry]] at dawn.</p>') } });
  const title = page.locator('.hoard-wiki-title:visible');
  const line = page.locator('.hoard-note-state');
  const works = async (words) => { await openPalette(page); await page.locator(FIELD).fill(words); const [first] = await rows(page); await page.keyboard.press('Escape'); return first; };
  try {
    expect(await works('Comment on selection')).toMatchObject({ words: 'Comment on selection', works: true });
    await choose(page, `${EDITOR} .hne-link-missing`, 4);
    await run(page, 'Open this link');
    await expect(title).toHaveText('Night Ferry');
    await expect(line).toContainText('This note isn\'t made yet.');
    expect(await works('Comment on selection')).toMatchObject({ words: 'Comment on selection', works: false });
    await openPalette(page);
    await page.locator(FIELD).fill('Comment on selection');
    await expect(page.locator(CHOSEN)).toContainText('Comment on selection');
    await expect(page.locator(PALETTE)).toContainText('A note takes comments once it is made.');
    await page.keyboard.press('Escape');
    await run(page, 'Turn Page into Book…');
    await expect(page.locator('#notes-status .plugin-status')).toHaveText('Open a page from your writing folder first.');
    await run(page, 'Ripple This Page');
    await expect(page.locator('#notes-status .plugin-status')).not.toHaveText('Open a page from your writing folder first.');
    await expect(page.locator('#notes-status .plugin-status')).not.toContainText('The packet for');
    await page.locator(EDITOR).focus();
    for (const words of ['Show raw HTML', 'Show live preview']) await run(page, words);
    await page.waitForTimeout(1200);
    expect(existsSync(path.join(library, 'inbox/Night Ferry.html'))).toBe(false);
    await expect(line).toContainText('This note isn\'t made yet.');
    // typed in, it is a note like any other, and what was refused works
    await page.keyboard.press('Control+End');
    await page.locator(`${EDITOR} .cm-line`).last().click();
    await page.keyboard.type('Fog');
    await expect(line).toHaveText('In inbox, only started: 1 of 40 words.');
    expect(await works('Comment on selection')).toMatchObject({ words: 'Comment on selection', works: true });
  } finally {
    await fixture.close();
  }
});
