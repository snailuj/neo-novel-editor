import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { GO, goClosed, launchGo, NOTES, openGo } from '../support/go-to.mjs';
import { ADA, answers, editAt, EDITOR, holding, LAMPS, LONG, note, onDisk, openNote, PAGE, release, row, unfold } from '../support/notes-vault.mjs';

// Rules for the field that has the keyboard while a new note is awaited (src/palette/kept-words.ts,
// src/hoard/wiki/typed-ahead.ts), with real keys and the files read after:
// - Undo-Stays-Out: undo and redo there, by key or menu, change nothing in the text the writer was in, until they go back to it;
// - Same-As-In-The-Note: what is typed or pasted there is what the same keys make in an open note, the
//   caret with it, and at once;
// - No-Word-Lost: a writer who goes elsewhere has the words in a file, or is shown them;
// - Name-Stays-A-Name: letters typed after Shift+Enter are the note's though the names are still read.

const FIRST = '#chapters .chapter-body p';
const BESIDE = '#split-column .hoard-page-column';
const HINT = '#hint:not([hidden])';
const inbox = (library) => readdirSync(path.join(library, 'inbox')).sort();
const read = (library, id) => { try { return onDisk(library, id); } catch { return ''; } };
/** What a note's file holds under its title. */
const body = (library, name) => /<\/h1>\n([\s\S]*?)\n?<\/body>/.exec(read(library, `inbox/${name}.html`))?.[1] ?? '';
const chapters = (library, book) => {
  const dir = path.join(library, book, 'chapters');
  return readdirSync(dir).map((name) => readFileSync(path.join(dir, name), 'utf8')).join('');
};
const bothRead = (page) => expect(page.locator(`${GO} .go-tell p`)).not.toHaveText(/^Reading/);

/** A note asked for by Ctrl+O and not shown till `during` is done. */
async function awaited({ page, app }, name, during) {
  await openGo(page, name);
  await bothRead(page);
  await answers(app, { 'pages.list': 'hold' });
  await page.keyboard.press('Shift+Enter');
  await goClosed(page);
  await expect(page.locator('.typed-ahead')).toBeFocused();
  await during();
  expect(await holding(app), 'the note has not shown yet').toBeGreaterThan(0);
  await answers(app, {});
  await release(app);
}

const menu = ({ app }, does) => app.evaluate(({ BrowserWindow }, does) => { BrowserWindow.getAllWindows()[0].webContents[does](); }, does);
const UNDO = { 'Ctrl+Z': ({ page }) => page.keyboard.press('Control+z'), 'the menu\'s Undo': (vault) => menu(vault, 'undo') };
const REDO = { 'Ctrl+Y': ({ page }) => page.keyboard.press('Control+y'), 'Ctrl+Shift+Z': ({ page }) => page.keyboard.press('Control+Shift+z'), 'the menu\'s Redo': (vault) => menu(vault, 'redo') };

for (const side of ['book', 'notes']) {
  test(`undo and redo while a note is awaited change nothing in the ${side === 'book' ? 'chapter' : 'note'} it was asked for from`, async () => {
    test.setTimeout(100_000);
    const vault = await launchGo(side);
    const { page, library, first, fixture } = vault;
    try {
      const old = () => (side === 'book' ? chapters(library, first) : onDisk(library, LAMPS));
      const back = async () => {
        if (side === 'book') await page.locator(FIRST).first().click();
        else {
          if (await page.locator(`${PAGE} .hoard-wiki-title`).textContent() !== 'Lamp keepers') await openNote(page, 'Lamp keepers', 'Lore', 'Coast');
          await editAt(page, 'Two keepers');
        }
        await page.keyboard.press('End');
      };
      let n = 0;
      for (const [how, press] of Object.entries({ ...UNDO, ...REDO })) {
        const sentence = ` Bell ${++n} rang.`;
        await back();
        await page.keyboard.type(sentence, { delay: 10 });
        await expect.poll(old).toContain(sentence);
        const redo = how in REDO;
        if (redo) {
          await page.keyboard.press('Control+z');
          await expect.poll(old).not.toContain(sentence);
        }
        const before = old();
        const name = `Ebb ${n}`;
        await awaited(vault, name, async () => {
          await page.keyboard.type('She', { delay: 20 });
          await press(vault);
          await page.waitForTimeout(100);
          await page.keyboard.type(' ran', { delay: 20 });
        });
        await expect.poll(() => body(library, name), how).toBe('<p>She ran</p>');
        await page.waitForTimeout(600);
        expect(old(), how).toBe(before);
        // the twin: back in that text there was something to undo
        if (how === 'Ctrl+Z' && side === 'book') {
          await back();
          await page.keyboard.press('Control+z');
          await expect.poll(old).not.toBe(before);
        }
      }
    } finally {
      await fixture.close();
    }
  });
}

test('undo works in the chapter once the writer is back in it, though the note is still awaited', async () => {
  const vault = await launchGo('book');
  const { page, library, first, fixture } = vault;
  try {
    let n = 0;
    for (const [how, press] of Object.entries(UNDO)) {
      const sentence = ` Bell ${++n} rang.`;
      const old = () => chapters(library, first);
      await page.locator(FIRST).first().click();
      await page.keyboard.press('End');
      await page.keyboard.type(sentence, { delay: 10 });
      await expect.poll(old).toContain(sentence);
      await awaited(vault, `Ebb ${n}`, async () => {
        await page.keyboard.type('She', { delay: 20 });
        await page.locator(FIRST).first().click();
        await expect(page.locator('.typed-ahead')).not.toBeFocused();
        await press(vault);
        await expect.poll(old, how).not.toContain(sentence);
      });
      await expect.poll(() => body(library, `Ebb ${n}`), how).toBe('<p>She</p>');
    }
  } finally {
    await fixture.close();
  }
});

test('a change of the book\'s chapters that was undone is not put back by a key pressed while a note is awaited', async () => {
  const vault = await launchGo('book');
  const { page, fixture } = vault;
  try {
    await page.evaluate(async () => {
      snapshotStructure('test');
      await structuralUndo();
    });
    const redos = () => page.evaluate(() => redoStack.length);
    expect(await redos()).toBe(1);
    await page.locator(FIRST).first().click();
    await awaited(vault, 'Ebb', async () => {
      await page.keyboard.type('She', { delay: 20 });
      for (const press of Object.values(REDO)) await press(vault);
      await page.waitForTimeout(300);
      expect(await redos()).toBe(1);
    });
    // the twin: in the book the same key puts it back
    await expect(page.locator(`${BESIDE} .cm-content`)).toBeFocused();
    await page.locator(FIRST).first().click();
    await page.keyboard.press('Control+y');
    await expect.poll(redos).toBe(0);
  } finally {
    await fixture.close();
  }
});

const PASTED = Array.from({ length: 120 }, (_, i) => `Line ${i + 1} of what was pasted, some seventy letters long as real words are`).join('\r\n');
const copy = ({ app }, what) => app.evaluate(({ clipboard }, what) => { clipboard.clear(); clipboard.write(what); }, what);
/** How long the words took to go into the note shown last, in milliseconds. */
const took = (page) => page.evaluate(() => performance.getEntriesByName('new-note.typed-on').at(-1).duration);

test('a paste while a note is awaited reads as the same paste in an open note, is one change and is there at once', async () => {
  test.setTimeout(100_000);
  const vault = await launchGo('notes');
  const { page, library, fixture } = vault;
  try {
    let n = 0;
    const mend = async () => { for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowLeft'); await page.keyboard.press('Backspace'); await page.keyboard.type('X'); };
    for (const [how, what, then] of [['120 lines', { text: PASTED }], ['120 lines, mended after', { text: PASTED }, mend], ['a web page\'s', { text: 'Bold one\ntwo', html: '<p><b>Bold</b> one</p><ul><li>two</li></ul>' }]]) {
      await copy(vault, what);
      const keys = async () => {
        await page.keyboard.type('Before ', { delay: 10 });
        await page.keyboard.press('Control+v');
        await page.keyboard.type(' after', { delay: 10 });
        await then?.();
      };
      const [open, ahead] = [`Open ${++n}`, `Ahead ${n}`];
      await awaited(vault, open, async () => {});
      await expect(page.locator(EDITOR)).toBeFocused();
      await keys();
      await expect.poll(() => body(library, open)).toContain(then ? 'X' : ' after');
      await awaited(vault, ahead, keys);
      await expect.poll(() => body(library, ahead)).toContain(then ? 'X' : ' after');
      expect(body(library, ahead), how).toBe(body(library, open));
      const ms = await took(page);
      console.log(JSON.stringify({ event: 'paste.ahead', how, ms }));
      expect(ms, how).toBeLessThan(200);
    }
  } finally {
    await fixture.close();
  }
});

test('what is typed while a note is awaited reads as the same keys in an open note do, and 200 letters are there at once', async () => {
  test.setTimeout(100_000);
  const vault = await launchGo('notes', { notes: { ...NOTES, 'lore/Long note.html': LONG } });
  const { page, library, fixture } = vault;
  try {
    const TEXTS = [
      'See [[Lamp keepers]] for *it*, a < b & c > d. \nTwo  spaces, then\n\n- a dash; 1) a number\nEnd ',
      'The keeper climbed the stairs, slowly, and lit the lamp.\nNobody saw her. It was cold; the tide was out, and the harbour lay quiet under the stars. She counted the boats: nine. One was missing, as it had been.',
    ];
    const type = async (text) => { for (const [i, line] of text.split('\n').entries()) { if (i) await page.keyboard.press('Enter'); await page.keyboard.type(line, { delay: 8 }); } };
    for (const [i, text] of TEXTS.entries()) {
      await awaited(vault, `Open ${i}`, async () => {});
      await expect(page.locator(EDITOR)).toBeFocused();
      await page.waitForTimeout(400); // an Enter at once is the one that made the note
      await type(text);
      await awaited(vault, `Ahead ${i}`, async () => { await page.waitForTimeout(400); await type(text); });
      const last = text.split('\n').at(-1).trim().slice(-20);
      for (const name of ['Open', 'Ahead']) await expect.poll(() => body(library, `${name} ${i}`)).toContain(last);
      expect(body(library, `Ahead ${i}`)).toBe(body(library, `Open ${i}`));
      const ms = await took(page);
      console.log(JSON.stringify({ event: 'typed.ahead', letters: text.length, ms }));
      expect(ms).toBeLessThan(100);
    }
    // a name that a long note has opens that one, where each change costs more
    await awaited(vault, 'Long note', () => type(TEXTS[1]));
    await expect.poll(() => onDisk(library, 'lore/Long note.html')).toContain('as it had been.');
    const ms = await took(page);
    console.log(JSON.stringify({ event: 'typed.ahead', note: 'long', letters: TEXTS[1].length, ms }));
    expect(ms).toBeLessThan(100);
  } finally {
    await fixture.close();
  }
});

test('Home, End, the arrows and Shift with them work while a note is awaited, and the caret and what is chosen are the same in the note', async () => {
  const vault = await launchGo('notes');
  const { page, library, fixture } = vault;
  try {
    const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); };
    const CASES = {
      'in the field': [async () => { await page.keyboard.type('Se ran'); await press('Home', 'ArrowRight'); await page.keyboard.type('h'); await press('End'); }, '!', '<p>She ran!</p>'],
      'in the note': [async () => { await page.keyboard.type('Se ran'); await press('Home', 'ArrowRight'); }, 'h', '<p>She ran</p>'],
      'at the start': [async () => { await page.keyboard.type('he ran'); await press('Home'); }, 'S', '<p>She ran</p>'],
      'on the line above': [async () => { await page.waitForTimeout(400); await page.keyboard.type('One'); await press('Enter'); await page.keyboard.type('Two'); await press('ArrowUp', 'End'); }, '!', '<p>One!</p>\n<p>Two</p>'],
      'chosen': [async () => { await page.keyboard.type('She ran'); await press('Shift+Home'); }, 'X', '<p>X</p>'],
      'a word chosen': [async () => { await page.keyboard.type('She ran on'); await press('ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft'); }, 'fell', '<p>She fell on</p>'],
    };
    let n = 0;
    for (const [how, [keys, then, whole]] of Object.entries(CASES)) {
      const name = `Caret ${++n}`;
      await awaited(vault, name, keys);
      await expect(page.locator(EDITOR)).toBeFocused();
      await page.keyboard.type(then);
      await expect.poll(() => body(library, name), how).toBe(whole);
    }
  } finally {
    await fixture.close();
  }
});

test('words typed for a note that does not show are in a file: another note clicked, a second one made, one that is only read', async () => {
  const vault = await launchGo('notes');
  const { page, app, library, fixture } = vault;
  try {
    await openNote(page, 'Lamp keepers', 'Lore', 'Coast');
    await unfold(page, 'Inbox');
    await awaited(vault, 'Ebb', async () => {
      await page.keyboard.type('First words', { delay: 20 });
      await row(page, 'Tide tables').click();
    });
    await expect.poll(() => body(library, 'Ebb')).toBe('<p>First words</p>');
    await expect(page.locator(HINT)).toHaveText('What you typed is in a new note, “Ebb”, in inbox.');
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Tide tables');
    // and the list has it, with nothing else asked of it
    await expect(row(page, 'Ebb')).toBeVisible();
    await awaited(vault, 'Flow', async () => {
      await page.keyboard.type('One tide', { delay: 20 });
      await openGo(page, 'Neap');
      await bothRead(page);
      await page.waitForTimeout(350);
      await page.keyboard.press('Shift+Enter');
      await goClosed(page);
      await page.keyboard.type('Another', { delay: 20 });
    });
    await expect.poll(() => body(library, 'Flow')).toBe('<p>One tide</p>');
    await expect.poll(() => body(library, 'Neap')).toBe('<p>Another</p>');
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Neap');
    const before = inbox(library);
    const was = onDisk(library, ADA);
    await awaited(vault, 'Ada Vell', () => page.keyboard.type('Own page', { delay: 20 }));
    await expect(page.locator(HINT)).toContainText('What you typed is in a new note, “Own page”');
    expect(inbox(library).filter((name) => !before.includes(name))).toEqual(['Own page.html']);
    expect(onDisk(library, ADA)).toBe(was);
    expect(await holding(app)).toBe(0);
  } finally {
    await fixture.close();
  }
});

const MANY = { ...NOTES, ...Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`sources/Plans ${i % 30}/Plan ${i}.html`, note(`Plan ${i}`, '<p>A plan.</p>')])) };

test('the first Ctrl+O of a window, with 3,000 notes: letters typed right after Shift+Enter are in the note and not in its name', async () => {
  test.setTimeout(100_000);
  const { page, library, fixture } = await launchGo('book', { notes: MANY });
  try {
    await page.locator(FIRST).first().click();
    await page.keyboard.press('Control+o');
    await page.keyboard.type('Quick one', { delay: 10 });
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('She raan', { delay: 40 });
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('n on.', { delay: 40 });
    await goClosed(page);
    await expect.poll(() => body(library, 'Quick one')).toBe('<p>She ran on.</p>');
    await expect(page.locator(`${BESIDE} .hoard-wiki-title`)).toHaveText('Quick one');
    expect(inbox(library).filter((name) => name.startsWith('Quick'))).toEqual(['Quick one.html']);
  } finally {
    await fixture.close();
  }
});

test('letters typed for a note that waits for the names are in it, a line and a paste too; where it is not made they are shown', async () => {
  const vault = await launchGo('notes');
  const { page, app, library, fixture } = vault;
  try {
    const why = page.locator('#go-why');
    const ask = async (name) => {
      await answers(app, { 'pages.names': 'hold' });
      await openGo(page, name);
      await page.keyboard.press('Shift+Enter');
      await expect(why).toHaveText('The note is made as soon as the notes and books are read. What you type goes in it.');
    };
    const answer = async () => { await answers(app, {}); await release(app); };
    await openGo(page);
    await bothRead(page);
    await page.keyboard.press('Escape');
    await copy(vault, { text: 'from elsewhere' });
    await ask('Ebb');
    await page.keyboard.type('One', { delay: 20 });
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+v');
    await expect(page.locator('#go-field')).toHaveValue('Ebb');
    await answer();
    await expect.poll(() => body(library, 'Ebb')).toBe('<p>One</p>\n<p>from elsewhere</p>');
    // a name that is another's already: they wait for one that is free
    await ask('Low water times');
    await page.keyboard.type('Two', { delay: 20 });
    await answer();
    await expect(why).toHaveText('“Low water times” is an old name of Tide tables. Enter opens it. Kept for the note: “Two”.');
    await page.keyboard.type(' again');
    await page.keyboard.press('Shift+Enter');
    await expect.poll(() => body(library, 'Low water times again')).toBe('<p>Two</p>');
    // Esc makes none
    const before = inbox(library);
    await ask('Neap');
    await page.keyboard.type('Three', { delay: 20 });
    await page.keyboard.press('Escape');
    await expect(page.locator(HINT)).toHaveText('No note was made. What you typed for it: “Three”.');
    await answer();
    expect(inbox(library)).toEqual(before);
  } finally {
    await fixture.close();
  }
});
