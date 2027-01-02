import { test, expect } from '@playwright/test';
import { readFileSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { EDITOR, LONG, launchVault, note, onDisk, row, unfold } from '../support/notes-vault.mjs';
import { NOTE, NOTE_LINES, clickOn, dragOver, marked, pageAuthors, pageBeside, pageFile, readMarks, wordsAt } from '../support/pane-page.mjs';

// An ordinary HTML note opens in live preview, ready to type in, in the page column beside a
// book and on the Notes screen (wiki/note-edit.ts, marks/note-words.ts, marks/note-signs.ts).
// One test for each rule, with a real pointer and real keys.

const BY = 'author="Quill" date="2026-11-02T08:15:00Z"';
const WALL = 'lore/Coast/Sea wall.html';
const FILLER = Array.from({ length: 60 }, (_, i) => `<p>Filler line ${i + 1}, about the shingle.</p>`).join('\n');
// of 40 words, so that nothing above it counts them
const VAULT = {
  [WALL]: note('Sea wall', `<p>The wall is <strong>timber</strong> and older than the {${BY}~~chapel~>lamp house~~}.</p>
<p>It was mended with <a href="Granite.html">grey stone</a>, and [[Granite]] is hard; <a href="../../wiki/Nowhere.html">nobody</a> says why.</p>
<ul>
<li>North end</li>
<li>The south end</li>
</ul>
<table>
<tr><th>Stone</th><th>From</th></tr>
<tr><td><a href="Granite.html">quarry stone</a></td><td>inland</td></tr>
</table>
<p>The keepers walk it at dusk.</p>`),
  'lore/Coast/Boxed.html': note('Boxed', `<div>The box holds nine lamps.</div>\n${FILLER}`),
  'lore/Coast/Granite.html': note('Granite', '<p>Grey stone.</p>'),
  'lore/Coast/Long note.html': LONG,
  'lore/Coast/Long wall.html': note('Long wall', `<p>The first words stand at the {${BY}~~top~>head~~} of it.</p>\n${FILLER}\n<p>And the last.</p>`),
};
const OWN = '<p data-block="b1">A page of NEO\'s own.</p>';
const extra = VAULT;

/** The two places a note is shown in: how it is opened there, and by what the keyboard is held then. */
const IN_BOTH = {
  'on Notes': async (run) => {
    const vault = await launchVault({ notes: VAULT });
    try {
      await unfold(vault.page, 'Lore', 'Coast');
      await run({ ...vault, open: async (title) => { await row(vault.page, title).click(); return row(vault.page, title); }, scroller: '#notes-page .hoard-col-scroll' });
    } finally {
      await vault.fixture.close();
    }
  },
  'beside a book': async (run) => {
    const beside = await pageBeside(OWN, { extra });
    const { page } = beside;
    try {
      await run({ ...beside, open: async (title) => {
        await page.locator('#chapters p').first().click();
        const holder = await page.evaluateHandle(() => document.activeElement);
        expect(await holder.evaluate((el) => !!el.closest('#chapters')), 'the writer is in the book').toBe(true);
        await page.evaluate((id) => window.hoard.wiki.pane.open(id), `lore/Coast/${title}.html`);
        return holder;
      }, scroller: '#split-column .hoard-col-scroll' });
    } finally {
      await beside.fixture.close();
    }
  },
};
/** Whether words of the note are on the screen, with nothing over them. */
const inSight = async (page, words) => {
  const { from } = await wordsAt(page, words);
  return page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.hoard-note-editor'), from);
};
const lineWith = (page, words) => page.locator(NOTE_LINES, { hasText: words }).filter({ visible: true }).first();
const fileOf = (library, id) => path.join(library, ...id.split('/'));

for (const [where, using] of Object.entries(IN_BOTH)) {
  test(`${where} a note opens in its editor, with the keyboard left where it was, nothing scrolled and the file untouched`, async () => {
    await using(async ({ page, library, open, scroller }) => {
      for (const [title, words] of [['Sea wall', 'The wall is timber'], ['Long note', 'Line 1 of the long note']]) {
        const id = `lore/Coast/${title}.html`;
        const before = statSync(fileOf(library, id));
        const holder = await open(title);
        await expect(lineWith(page, words)).toBeVisible();
        await expect(page.locator('.hoard-page-column:visible .hoard-wiki-title')).toHaveText(title);
        await expect(page.locator('.hoard-page-column:visible')).not.toContainText(/Edit this note|Done|You are editing/);
        expect(await holder.evaluate((el) => el.contains(document.activeElement)), 'the keyboard stays').toBe(true);
        expect(await page.locator(scroller).evaluate((el) => el.scrollTop)).toBe(0);
        // longer than a save waits
        await page.waitForTimeout(1200);
        expect(onDisk(library, id)).toBe(VAULT[id]);
        expect(statSync(fileOf(library, id)).mtimeMs).toBe(before.mtimeMs);
      }
      // a caret put in it and moved about is still no change
      await lineWith(page, 'Line 1 of').click();
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(1200);
      expect(onDisk(library, 'lore/Coast/Long note.html')).toBe(LONG);
      // nor is reading it one for the history
      if (where === 'beside a book') expect(pageAuthors(library, 'lore/Coast/Long note.html')).toHaveLength(1);
    });
  });

  test(`${where} a click and typing change the note as it reads, and only the bytes typed at`, async () => {
    await using(async ({ page, library, open }) => {
      await open('Sea wall');
      await expect(lineWith(page, 'keepers')).toBeVisible();
      await clickOn(page, 'keepers');
      await page.keyboard.press('End');
      await page.keyboard.type(' Slowly.');
      await expect(lineWith(page, 'at dusk. Slowly.')).toBeVisible();
      await clickOn(page, 'timber');
      await page.keyboard.type('X');
      await expect(page.locator(`${NOTE} .hne-strong`)).toHaveText(/^tim?b?X/);
      const typed = await page.locator(`${NOTE} .hne-strong`).textContent();
      await expect.poll(() => onDisk(library, WALL)).toBe(VAULT[WALL].replace('at dusk.', 'at dusk. Slowly.').replace('timber', typed));
    });
  });
}

test('the note\'s title shows once', async () => {
  await IN_BOTH['on Notes'](async ({ page, open }) => {
    await open('Sea wall');
    await expect(lineWith(page, 'The wall is')).toBeVisible();
    const shown = await page.locator('#notes-page').evaluate((el) => el.innerText.split('\n').filter((line) => line.trim() === 'Sea wall'));
    expect(shown).toEqual(['Sea wall']);
  });
});

const TYPED = '.hoard-typed-card';
const MARKS = '.hoard-pane-marks .hoard-mark[data-mark]';
const besideNote = (run, title = 'Sea wall') => IN_BOTH['beside a book'](async (using) => {
  await using.open(title);
  await expect(using.page.locator(NOTE)).toBeVisible();
  // whose the note is has been read, so its cards are whole
  await expect(using.page.locator('.hoard-pane-marks .stickies-empty')).toBeVisible();
  await run(using);
});
const comment = async (page, words, body) => {
  await dragOver(page, words);
  await page.getByRole('button', { name: 'Comment on selection' }).click();
  await page.keyboard.type(body);
  await page.keyboard.press('Control+Enter');
};

test('a click on commented words in a box shows their card, brought from out of sight', async () => {
  await besideNote(async ({ page }) => {
    const card = page.locator(`${MARKS}.active`);
    await comment(page, 'nine lamps', 'Which?');
    await expect.poll(() => marked(page, 'hoard-pane-comment')).toEqual(['nine lamps']);
    // the cards are at the foot of the page
    await page.locator('.hoard-note-editor .hne-block').scrollIntoViewIfNeeded();
    await clickOn(page, 'Filler line 2,');
    await expect(card).toHaveCount(0);
    await clickOn(page, 'nine lamps');
    // it stays, whatever the scroll that makes room for it sets off
    await page.waitForTimeout(400);
    await expect(card).toHaveCount(1);
    await expect(card).toBeInViewport();
    await clickOn(page, 'Filler line 2,');
    await expect(card).toHaveCount(0);
  }, 'Boxed');
});

test('a comment and a suggestion show on their words as those move, and are the same in the file', async () => {
  await besideNote(async ({ page, library }) => {
    const [del, ins] = [page.locator(`${NOTE} del`), page.locator(`${NOTE} ins`)];
    await expect(del).toHaveText('chapel');
    await expect(ins).toHaveText('lamp house');
    expect(await lineWith(page, 'The wall is').evaluate((line) => line.innerText)).toBe('The wall is timber and older than the chapellamp house.');
    await comment(page, 'mended', 'By whom?');
    await expect.poll(() => marked(page, 'hoard-pane-comment')).toEqual(['mended']);
    expect(readMarks(library, WALL).map((m) => m.anchor.exact)).toEqual(['mended']);
    // typed before both: they go along, in the same breath
    await lineWith(page, 'The wall is').scrollIntoViewIfNeeded(); // the box for a comment took the page down to it
    await clickOn(page, 'The wall is');
    await page.keyboard.press('Home');
    await page.keyboard.type('Look: ');
    await clickOn(page, 'It was');
    await page.keyboard.press('Home');
    await page.keyboard.type('Once ');
    expect(await marked(page, 'hoard-pane-comment')).toEqual(['mended']);
    await expect(del).toHaveText('chapel');
    const typed = VAULT[WALL].replace('The wall is <', 'Look: The wall is <').replace('It was', 'Once It was');
    await expect.poll(() => pageFile(library, WALL)).toBe(typed);
    await expect.poll(() => marked(page, 'hoard-pane-comment')).toEqual(['mended']);
    // the words themselves changed: the comment says they are gone, and finds them once they are back
    await clickOn(page, 'mended');
    await page.keyboard.type('!');
    await expect(page.locator(`${MARKS} .hoard-quote`)).toHaveText('Not found: “mended”');
    expect(await marked(page, 'hoard-pane-comment')).toEqual([]);
    await page.keyboard.press('Backspace');
    await expect(page.locator(`${MARKS} .hoard-quote`)).toHaveText('“mended”');
    await expect.poll(() => marked(page, 'hoard-pane-comment')).toEqual(['mended']);
  });
});

// Each style written for a mark is worked out for every element it could be on, so one for the whole
// window makes a long note a second slower to open.
test('every kind of mark shows in the note\'s text, and is styled in the page column alone', async () => {
  await besideNote(async ({ page }) => {
    const unstyled = (selector) => page.locator(selector).first().evaluate((el) => ['comment', 'highlight', 'suggestion', 'insertion', 'flagged', 'active'].map((kind) => `hoard-pane-${kind}`)
      .concat('hoard-wiki-found').filter((name) => {
        const { backgroundColor, textDecorationLine } = getComputedStyle(el, `::highlight(${name})`);
        return backgroundColor === 'rgba(0, 0, 0, 0)' && textDecorationLine === 'none';
      }));
    for (const text of [NOTE_LINES, `${NOTE} .hne-strong`]) expect(await unstyled(text), text).toEqual([]);
    expect(await unstyled('#chapters p')).toHaveLength(7);
  });
});

test('choosing marked words shows their card, and choosing a card shows its words', async () => {
  await besideNote(async ({ page, scroller }) => {
    await comment(page, 'walk it at dusk', 'Every day?');
    const [said, asked] = [page.locator(MARKS), page.locator(TYPED)];
    await expect(said).toHaveCount(1);
    // the words, with a click and with the keys
    await lineWith(page, 'lamp house').scrollIntoViewIfNeeded(); // the box for a comment took the page down to it
    await clickOn(page, 'lamp house');
    await expect(asked).toHaveAttribute('aria-current', 'true');
    await expect.poll(() => marked(page, 'hoard-pane-active')).not.toEqual([]);
    await expect(said).not.toHaveAttribute('aria-current');
    await clickOn(page, 'walk it');
    await expect(said).toHaveAttribute('aria-current', 'true');
    await expect(asked).not.toHaveAttribute('aria-current');
    await page.keyboard.press('Control+Enter');
    await expect(said).toBeFocused();
    // the cards, the note scrolled away from
    for (const [button, words] of [[asked.getByRole('button', { name: /^Show/ }), 'chapel'], [said.getByRole('button', { name: /walk it at dusk/ }), 'walk it at dusk']]) {
      await button.scrollIntoViewIfNeeded();
      await button.focus();
      await page.locator(scroller).evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await marked(page, 'hoard-pane-active')).join('')).toContain(words);
      await expect.poll(() => inSight(page, words), { message: 'the words are in sight' }).toBe(true);
      await expect(button).toBeFocused();
    }
  });
});

test('far up a long note, the card of the words chosen stands over the foot of the column, the text goes on under it, and a choice there leaves its Undo', async () => {
  await besideNote(async ({ page, library, scroller }) => {
    const id = 'lore/Coast/Long wall.html';
    const card = page.locator(TYPED);
    const over = (at) => at.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.left + box.width / 2, box.bottom - 6));
    });
    await clickOn(page, 'head');
    await expect.poll(() => over(card)).toBe(true);
    expect(await page.locator(scroller).evaluate((el) => el.scrollTop), 'the text stays').toBe(0);
    // a line typed at stays above the card
    await clickOn(page, 'Filler line 3,');
    await expect.poll(() => over(card)).toBe(false);
    // from the keyboard: to the card, its choice made, and back in the text where the words are
    await clickOn(page, 'head');
    await page.keyboard.press('Control+Enter');
    await expect(card).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    const accepted = VAULT[id].replace(`{${BY}~~top~>head~~}`, 'head');
    await expect.poll(() => pageFile(library, id)).toBe(accepted);
    await expect(page.locator(NOTE)).toBeFocused();
    const undo = page.locator('.hoard-typed-done');
    expect(await over(undo)).toBe(true);
    expect(await page.locator(scroller).evaluate((el) => el.scrollTop)).toBe(0);
    await page.keyboard.press('Control+Enter');
    await expect(undo.getByRole('button', { name: 'Undo' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => pageFile(library, id)).toBe(VAULT[id]);
    await expect(page.locator(`${NOTE} del`)).toHaveText('top');
  }, 'Long wall');
});

const CHOICES = {
  Accept: { press: (page) => page.locator(TYPED).getByRole('button', { name: /^Accept/ }).click(), then: `lamp house` },
  Decline: { press: (page) => page.locator(TYPED).getByRole('button', { name: /^Decline/ }).click(), then: 'chapel' },
};
for (const [name, { press, then }] of Object.entries(CHOICES)) {
  test(`${name} a moment after typing keeps what was typed, and so does its Undo after more of it`, async () => {
    await besideNote(async ({ page, library }) => {
      const signs = `{${BY}~~chapel~>lamp house~~}`;
      await clickOn(page, 'keepers');
      await page.keyboard.press('End');
      await page.keyboard.type(' One.');
      await press(page);
      const one = VAULT[WALL].replace('at dusk.', 'at dusk. One.');
      await expect.poll(() => pageFile(library, WALL)).toBe(one.replace(signs, then));
      await expect(page.locator(TYPED)).toHaveCount(0);
      await expect(lineWith(page, 'The wall is')).toHaveText(`The wall is timber and older than the ${then}.`);
      // the note goes on being typed in, and the choice taken back at once
      await clickOn(page, 'keepers');
      await page.keyboard.press('End');
      await page.keyboard.type(' Two.');
      await page.getByRole('button', { name: 'Undo' }).click();
      await expect.poll(() => pageFile(library, WALL)).toBe(one.replace('One.', 'One. Two.'));
      await expect(page.locator(TYPED)).toHaveCount(1);
      await expect(lineWith(page, 'at dusk')).toContainText('One. Two.');
      // and the keys take back the typing, not the choice
      await clickOn(page, 'keepers');
      await page.keyboard.press('Control+z');
      await expect(lineWith(page, 'at dusk')).not.toContainText('Two.');
    });
  });
}

test('Comment, Reply and Resolve a moment after typing keep what was typed', async () => {
  await besideNote(async ({ page, library }) => {
    const states = () => readMarks(library, WALL).map((m) => [m.anchor.exact, m.state, m.thread.map((e) => e.body)]);
    await clickOn(page, 'keepers');
    await page.keyboard.press('End');
    await page.keyboard.type(' One.');
    // on words that are not saved yet
    await comment(page, 'dusk. One', 'Which one?');
    await expect.poll(states).toEqual([['dusk. One', 'open', ['Which one?']]]);
    await clickOn(page, 'keepers');
    await page.keyboard.press('End');
    await page.keyboard.type(' Two.');
    await page.locator(`${MARKS} textarea`).fill('The first.');
    await page.locator(MARKS).getByRole('button', { name: 'Reply' }).click();
    await expect.poll(states).toEqual([['dusk. One', 'open', ['Which one?', 'The first.']]]);
    await clickOn(page, 'keepers');
    await page.keyboard.press('End');
    await page.keyboard.type(' Three.');
    await page.locator(MARKS).getByRole('button', { name: 'Resolve' }).click();
    await expect.poll(states).toEqual([['dusk. One', 'resolved', ['Which one?', 'The first.']]]);
    await expect.poll(() => marked(page, 'hoard-pane-comment')).toEqual([]);
    await expect.poll(() => pageFile(library, WALL)).toBe(VAULT[WALL].replace('at dusk.', 'at dusk. One. Two. Three.'));
  });
});

// ---- links ---------------------------------------------------------------------------------
const LINKS = {
  'a link': { words: 'grey stone' },
  'words typed as [[a link]]': { words: 'Granite' },
  'a link in a table': { words: 'quarry stone', inCell: true },
};
const shownNote = (page) => page.evaluate(() => window.hoard.wiki.pane.currentPage());
for (const [what, { words, inCell }] of Object.entries(LINKS)) {
  test(`${what} is followed by a click, and from the keyboard, and dragging over it only selects its words`, async () => {
    await besideNote(async ({ page, library, open }) => {
      await dragOver(page, words);
      expect(await page.evaluate(() => getSelection().toString())).toBe(words);
      expect(await shownNote(page)).toBe(WALL);
      await clickOn(page, words);
      await expect.poll(() => shownNote(page)).toBe('lore/Coast/Granite.html');
      await open('Sea wall');
      await expect(lineWith(page, 'The wall is')).toBeVisible();
      if (!inCell) {
        await clickOn(page, words === 'Granite' ? ' is hard' : ', and');
        await page.keyboard.press('Home');
        for (let i = 0; i < 'It was mended with gr'.length + (words === 'Granite' ? ' stone, and Gra'.length + 2 : 0); i++) await page.keyboard.press('ArrowRight');
        await page.keyboard.press('Control+Enter');
      } else {
        await clickOn(page, 'inland');
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Control+Enter');
      }
      await expect.poll(() => shownNote(page)).toBe('lore/Coast/Granite.html');
      expect(pageFile(library, WALL)).toBe(VAULT[WALL]);
    });
  });
}

test('a link to one of NEO\'s own pages that is not there says so where the writer is, and changes nothing', async () => {
  await besideNote(async ({ page, library }) => {
    await expect(page.locator(`${NOTE} .hne-link-missing`)).toHaveText('nobody');
    await clickOn(page, 'nobody');
    await expect(page.locator('.hoard-pane-marks .hoard-status')).toHaveText('There is no note at that link yet.');
    await expect(page.locator('.hoard-pane-marks .hoard-status')).toBeInViewport();
    expect(await shownNote(page)).toBe(WALL);
    expect(pageFile(library, WALL)).toBe(VAULT[WALL]);
  });
});

// ---- raw HTML, and the way out --------------------------------------------------------------
test('raw HTML is one command from the menu and from the keys, both ways, with the caret, the words and their undo kept', async () => {
  await besideNote(async ({ page, library }) => {
    const text = page.locator(NOTE);
    const menu = async (item) => {
      await page.locator('.hoard-page-column').locator('.hoard-col-actions').click();
      await page.getByRole('menuitem', { name: item }).click();
    };
    await clickOn(page, 'keepers');
    await page.keyboard.press('End');
    await page.keyboard.type(' One');
    await page.keyboard.press('Control+Shift+H');
    await expect(text).toContainText('<p>The keepers walk it at dusk. One</p>');
    await expect(text).toContainText('<h1>Sea wall</h1>');
    await expect(text).toBeFocused();
    await page.keyboard.type(' Two');
    await menu(/^Show live preview/);
    await expect(text).not.toContainText('<p>');
    await expect(text).toBeFocused();
    await page.keyboard.type(' Three');
    await expect(lineWith(page, 'at dusk')).toHaveText('The keepers walk it at dusk. One Two Three');
    const typed = VAULT[WALL].replace('at dusk.', 'at dusk. One Two Three');
    await expect.poll(() => pageFile(library, WALL)).toBe(typed);
    await menu(/^Show raw HTML/);
    await expect(text).toContainText('<p>The keepers');
    await page.getByRole('button', { name: 'Show live preview' }).click();
    await expect(lineWith(page, 'at dusk')).toHaveText('The keepers walk it at dusk. One Two Three');
    // looking at it is no change, and undo reaches back past it
    await page.waitForTimeout(1200);
    expect(pageFile(library, WALL)).toBe(typed);
    for (let i = 0; i < 6; i++) await page.keyboard.press('Control+z');
    await expect.poll(() => pageFile(library, WALL)).toBe(VAULT[WALL]);
  });
});

test('HTML is put in as typed, its quotes and dashes too, in the raw HTML and in a table\'s own', async () => {
  await besideNote(async ({ page, library }) => {
    const typed = '<!-- "It\'s" --><br id="one">';
    await clickOn(page, 'keepers');
    await page.keyboard.press('Control+Shift+H');
    await page.keyboard.press('End');
    await page.keyboard.type(typed);
    const one = VAULT[WALL].replace('at dusk.</p>', `at dusk.</p>${typed}`);
    await expect.poll(() => pageFile(library, WALL)).toBe(one);
    await page.keyboard.press('Control+Shift+H');
    await clickOn(page, 'inland');
    await page.getByRole('button', { name: 'More for this table' }).click();
    await page.getByRole('button', { name: 'Edit HTML' }).click();
    // the caret stays in its cell's line of the HTML
    await page.locator('.hne-source-block', { hasText: '<table>' }).click();
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type(' title="It\'s -- so"');
    await expect.poll(() => pageFile(library, WALL)).toBe(one.replace('<table>', '<table title="It\'s -- so">'));
  });
});

test('Esc goes from the text to the note\'s row and closes nothing, and Tab leaves the text', async () => {
  await IN_BOTH['on Notes'](async ({ page, open, library }) => {
    await open('Sea wall');
    await expect(lineWith(page, 'keepers')).toBeVisible();
    await clickOn(page, 'keepers');
    await expect(page.locator(EDITOR)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(row(page, 'Sea wall')).toBeFocused();
    await expect(page.locator(EDITOR)).toBeVisible();
    // and from its raw HTML, which stays as it is
    await clickOn(page, 'keepers');
    await page.keyboard.press('Control+Shift+H');
    await expect(page.locator(EDITOR)).toContainText('<h1>Sea wall</h1>');
    await page.keyboard.press('Escape');
    await expect(row(page, 'Sea wall')).toBeFocused();
    await expect(page.locator(EDITOR)).toContainText('<h1>Sea wall</h1>');
    await page.getByRole('button', { name: 'Show live preview' }).click();
    await clickOn(page, 'keepers');
    // past the table's own controls, and out
    const inText = () => page.evaluate(() => !!document.activeElement.closest('.cm-content'));
    for (const key of ['Tab', 'Shift+Tab']) {
      const seen = [];
      for (let i = 0; i < 4 && await inText(); i++) {
        await page.keyboard.press(key);
        seen.push(await page.evaluate(() => document.activeElement.textContent.slice(0, 40)));
      }
      expect(await inText(), `${key} went to ${seen}`).toBe(false);
      expect(await page.evaluate(() => !!document.activeElement.closest('#notes-page'))).toBe(true);
      await clickOn(page, 'keepers');
    }
    expect(onDisk(library, WALL)).toBe(VAULT[WALL]);
  });
});

for (const [where, using] of Object.entries(IN_BOTH)) {
  test(`${where} Esc in a table's cell goes to the note's text, and the next one out of it`, async () => {
    await using(async ({ page, open }) => {
      await open('Sea wall');
      await expect(lineWith(page, 'keepers')).toBeVisible();
      const text = page.locator('.hoard-note-editor .cm-content').filter({ visible: true }).first();
      await clickOn(page, 'inland');
      await expect(text.locator('.hne-cell-on')).toHaveText('inland');
      // a list of notes shuts first
      await page.keyboard.press('End');
      await page.keyboard.type(' [Long');
      await expect(page.getByRole('listbox', { name: 'Notes to link to' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('listbox', { name: 'Notes to link to' })).toHaveCount(0);
      await expect(text.locator('.hne-cell-on')).toHaveText('inland Long');
      await page.keyboard.press('Escape');
      await expect(text).toBeFocused();
      await expect(text.locator('.hne-cell-on')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(text).not.toBeFocused();
      await expect(text).toBeVisible();
    });
  });
}

// ---- notes that are not the writer's, or do not show ------------------------------------------
test('the librarian\'s note says whose it is, is typed in as the writer\'s, and takes a suggestion on words just typed', async () => {
  const lore = VAULT[WALL].replace('<body>', '<meta name="type" content="lore">\n<body>');
  const beside = await pageBeside(OWN, { extra: { ...VAULT, [WALL]: lore } });
  const { page, library } = beside;
  try {
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), WALL);
    await expect(page.locator('.hoard-note-mode')).toHaveText(/^The librarian's note\. A change you make here is yours/);
    await clickOn(page, 'keepers');
    await page.keyboard.press('End');
    await page.keyboard.type(' Slowly.');
    await dragOver(page, 'dusk. Slowly');
    await page.getByRole('button', { name: 'Suggest change' }).click();
    await page.locator('#hoard-pane-suggest-text').fill('dawn. Quickly');
    await page.keyboard.press('Enter');
    // reviewed and taken in, on top of what was typed
    await expect.poll(() => pageFile(library, WALL)).toBe(lore.replace('at dusk.', 'at dawn. Quickly.'));
    await expect(lineWith(page, 'keepers')).toHaveText('The keepers walk it at dawn. Quickly.');
    await expect.poll(() => pageAuthors(library, WALL)).toContain('Ada Author');
    // the writer's own notes, once written, say nothing above their text
    await page.evaluate(() => window.hoard.wiki.pane.open('lore/Coast/Long note.html'));
    await expect(lineWith(page, 'Line 1 of the long note')).toBeVisible();
    await expect(page.locator('.hoard-note-mode')).toBeHidden();
  } finally {
    await beside.fixture.close();
  }
});

test('a note the editor cannot show as it reads opens as its HTML, says why, and is typed in there', async () => {
  await IN_BOTH['on Notes'](async ({ page, library, open }) => {
    await page.evaluate(() => {
      const { setAttribute } = Element.prototype;
      Element.prototype.setAttribute = function (name, value) {
        if (name === 'class' && String(value).includes('hne-live')) throw new Error('the editor broke');
        return setAttribute.call(this, name, value);
      };
    });
    await open('Sea wall');
    await expect(page.locator(EDITOR)).toContainText('<p>The keepers walk it at dusk.</p>');
    const why = page.locator('#notes-page .hoard-alert');
    await expect(why).toHaveText('This note could not be shown as it reads: the editor broke. Its HTML is shown instead, and you can change it here.');
    await expect(why).toBeInViewport();
    await lineWith(page, 'The keepers walk').click();
    await page.keyboard.press('Home');
    await page.keyboard.type('<!-- seen -->');
    await expect.poll(() => onDisk(library, WALL)).toBe(VAULT[WALL].replace('<p>The keepers', '<!-- seen --><p>The keepers'));
  });
});

test('a note whose file is not UTF-8 is never written over, and what was typed in it is kept', async () => {
  const bytes = Buffer.concat([Buffer.from('<!doctype html>\n<title>Old</title>\n<body>\n<p>The caf'), Buffer.from([0xe9]), Buffer.from(' opens late.</p>\n</body>\n')]);
  await IN_BOTH['on Notes'](async ({ page, library, open }) => {
    const id = 'lore/Coast/Granite.html';
    await writeFile(fileOf(library, id), bytes);
    await open('Granite');
    await expect(lineWith(page, 'opens late')).toBeVisible();
    await clickOn(page, 'opens late');
    await page.keyboard.press('End');
    await page.keyboard.type(' Kept.');
    await expect(page.locator('#notes-page .hoard-note-card').getByRole('alert')).toContainText('Your change was not saved');
    await open('Sea wall');
    await expect(lineWith(page, 'The wall is')).toBeVisible();
    await open('Granite');
    await expect(lineWith(page, 'opens late')).toContainText('Kept.');
    expect(readFileSync(fileOf(library, id)).equals(bytes)).toBe(true);
  });
});

test('a search opens a note at the words found, marked and in sight, in a table too, and the marks go when they are done with', async () => {
  await besideNote(async ({ page, open }) => {
    const found = () => marked(page, 'hoard-wiki-found');
    const at = (id, spot) => page.evaluate(([id, spot]) => window.hoard.wiki.pane.open(id, spot), [id, spot]);
    await at('lore/Coast/Long note.html', { pIdx: 71, off: 0, len: 'Line 71'.length });
    await expect.poll(found).toEqual(['Line 71']);
    await expect.poll(() => inSight(page, 'Line 71')).toBe(true);
    await open('Sea wall');
    await expect(lineWith(page, 'The wall is')).toBeVisible();
    expect(await found()).toEqual([]);
    await at(WALL, { pIdx: 8, off: 0, len: 'inland'.length });
    await expect.poll(found).toEqual(['inland']);
  });
});

test('a note long enough to hold the window as it opens says so first, on the screen, and a short one does not', async () => {
  const ledger = Array.from({ length: 2500 }, (_, i) => `<p>Line ${i + 1} of the ledger, with words enough to make it as long as a line of a ledger is.</p>`).join('\n');
  const vault = await launchVault({ notes: { ...VAULT, 'lore/Coast/Ledger.html': note('Ledger', ledger) } });
  const { page } = vault;
  try {
    await unfold(page, 'Lore', 'Coast');
    await row(page, 'Granite').click();
    await expect(page.locator('#notes-page .hoard-wiki-title')).toHaveText('Granite');
    const opened = (title) => page.evaluate((title) => new Promise((resolve) => {
      const [status, heading] = ['.hoard-wiki-status', '.hoard-wiki-title'].map((s) => document.querySelector(`#notes-page ${s}`));
      let [said, painted] = ['', false];
      new MutationObserver((_changes, watch) => {
        if (heading.textContent === title) { watch.disconnect(); resolve({ said, painted }); return; }
        if (!status.textContent) return;
        said = status.textContent;
        // asked for after NEO's own, so a note drawn in that frame or before it comes first
        requestAnimationFrame(() => { painted = true; });
      }).observe(document.getElementById('notes-page'), { subtree: true, childList: true, characterData: true });
      [...document.querySelectorAll('#notes-list .hoard-tree-name')].find((row) => row.querySelector('.hoard-tree-label').textContent === title).click();
    }), title);
    expect(await opened('Ledger')).toEqual({ said: '“Ledger” is long, so it takes a moment to open.', painted: true });
    await expect(lineWith(page, 'Line 1 of the ledger')).toBeVisible();
    await expect(page.locator('#notes-page .hoard-wiki-status')).toHaveText('');
    expect(await opened('Granite')).toEqual({ said: '', painted: false });
  } finally {
    await vault.fixture.close();
  }
});

test('a note read again keeps the place it was scrolled to', async () => {
  await IN_BOTH['on Notes'](async ({ page, open, library, scroller }) => {
    await open('Long note');
    await expect(lineWith(page, 'Line 1 of')).toBeVisible();
    await page.locator(scroller).evaluate((el) => { el.scrollTop = 900; });
    await expect(lineWith(page, 'Line 25 of')).toBeVisible();
    await writeFile(fileOf(library, 'lore/Coast/Long note.html'), LONG.replace('Line 79 of', 'Line 79, now, of'));
    await page.evaluate(() => window.hoard.wiki.pane.reload());
    await page.waitForTimeout(500);
    expect(await page.locator(scroller).evaluate((el) => el.scrollTop)).toBe(900);
  });
});
