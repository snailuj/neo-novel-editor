import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { contrast, small } from '../support/looks.mjs';
import { pageBeside, pageFile } from '../support/pane-page.mjs';
import { pressOnCard } from '../support/save-card.mjs';

// Linking to another note as it is typed (src/note-editor/draft.ts, chooser.ts), with real keys,
// a real pointer and a real input method. What each key does by itself is held by the unit
// tests (tests/unit/note-editor/link-*.test.ts), named state by event as here. This holds what
// the browser and the app decide: where the caret lands, what is saved while a link is half
// typed, and that what hangs under a link is in sight, can be read and covers no line it is about.
// LINK_SHOTS=<folder> takes the pictures.

const NOTE = 'lore/Quay.html';
const note = (title, body, head = '') => `<!doctype html>\n<meta charset="utf-8">\n<title>${title}</title>\n${head}<body>\n${body}\n</body>\n`;
const quay = (body) => note('Quay', body);
const OTHERS = {
  'lore/Harbour Master.html': note('Harbour Master', '<p>He.</p>', '<meta name="aliases" content="Old Tollen">\n'),
  'lore/The Salt Road.html': note('The Salt Road', '<p>It.</p>'),
  // the one with something in it, so it is offered before the rest
  'lore/Salt Tax.html': note('Salt Tax', `<p>${'A coin for each sack, paid at the gate. '.repeat(6)}</p>`),
  'projects/Saltmarsh Chapel.html': note('Saltmarsh Chapel', '<p>It.</p>'),
};
const TAX = '<a href="Salt%20Tax.html">Salt Tax</a>';
const MASTER = '<a href="Harbour%20Master.html">the master</a>';

const EDITOR = '.hoard-note-editor .cm-content';
const list = (page) => page.getByRole('listbox', { name: 'Notes to link to' });
const chosen = (page) => list(page).getByRole('option', { selected: true });
const strip = (page) => page.getByRole('group', { name: 'This link' });
const words = (page) => page.locator('.hne-words-strip');
const line = (page, text) => page.locator('.hoard-note-editor .cm-line', { hasText: text }).first();

/** The quay note open to type in, with a book beside it. `holds` waits for its file to have a body. */
async function withQuay(body, run) {
  const { fixture, page, library } = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra: { ...OTHERS, [NOTE]: quay(body) }, tracked: false });
  try {
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), NOTE);
    await expect(page.locator(EDITOR).first()).toBeVisible();
    await page.evaluate(() => document.querySelector('.hoard-note-editor .cm-content').focus());
    const saved = () => pageFile(library, NOTE);
    await run({ page, library, saved, holds: (now) => expect.poll(saved).toBe(quay(now)) });
  } finally {
    await fixture.close();
  }
}

/** The caret by keys to just after the `n`th character of the note's first line. */
async function caretAt(page, n) {
  await page.keyboard.press('Control+Home');
  for (let i = 0; i < n; i++) await page.keyboard.press('ArrowRight');
}

/** Longer than the wait before a save (note-edit.ts). */
const PAST_A_SAVE = 1500;

test('the caret goes where the arrows and the pointer say, and a link being typed is left behind sound', async () => {
  const body = (first) => `<p>${first}</p>\n<p>Second line.</p>`;
  await withQuay(body('One  end'), async ({ page, holds }) => {
    // Up and Down x choosing: the highlight; x typing words: a line up or down, which leaves
    await caretAt(page, 'One '.length);
    await page.keyboard.type('[salt');
    await expect(chosen(page)).toContainText('Salt Tax');
    await page.keyboard.press('ArrowDown');
    await expect(chosen(page)).toContainText('The Salt Road');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(chosen(page)).toContainText('Link to "salt"');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.type('|dues');
    await expect(words(page)).toHaveText('Leads to Salt TaxEnter to finish');
    await page.keyboard.press('ArrowDown');
    await expect(words(page)).toHaveCount(0);
    await page.keyboard.press('Home');
    await page.keyboard.type('A ');
    await holds('<p>One <a href="Salt%20Tax.html">dues</a> end</p>\n<p>A Second line.</p>');

    // Up x a finished link: by a line
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Home');
    for (let i = 0; i < 'One d'.length; i++) await page.keyboard.press('ArrowRight');
    await expect(strip(page)).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(strip(page)).toHaveCount(0);

    // Home and End x choosing: out of the name, which is left as it was typed
    await page.keyboard.press('End');
    await page.keyboard.type(' [salt');
    await expect(list(page)).toBeVisible();
    await page.keyboard.press('Home');
    await expect(list(page)).toHaveCount(0);
    await holds('<p>One <a href="Salt%20Tax.html">dues</a> end</p>\n<p>A Second line. [salt</p>');
  });
});

test('a click elsewhere leaves a link being typed, and a click on a row finishes it', async () => {
  // enough lines for one to be clear of the list, which hangs over those below the link
  const between = Array.from({ length: 9 }, (_, i) => `<p>Watch ${i + 1}.</p>\n`).join('');
  await withQuay(`<p>One  end</p>\n${between}<p>Second line.</p>`, async ({ page, holds }) => {
    await caretAt(page, 'One '.length);
    await page.keyboard.type('[salt');
    await list(page).getByRole('option', { name: 'The Salt Road' }).click();
    await expect(page.locator(EDITOR)).toBeFocused();
    await page.keyboard.type(', and [salt');
    await expect(list(page)).toBeVisible();
    await line(page, 'Second').click();
    await expect(list(page)).toHaveCount(0);
    await holds(`<p>One <a href="The%20Salt%20Road.html">The Salt Road</a>, and [salt end</p>\n${between}<p>Second line.</p>`);
    // a press outside the editor leaves too: a note chosen for some words is a link by then
    await page.keyboard.press('End');
    await page.keyboard.type(' [tax|dues');
    await page.locator('.hoard-wiki-title').click();
    await holds(`<p>One <a href="The%20Salt%20Road.html">The Salt Road</a>, and [salt end</p>\n${between}<p>Second line. <a href="Salt%20Tax.html">dues</a></p>`);
  });
});

test('a click on a link opens it with the caret in it, on half of its first or last letter too', async () => {
  // the name is a file's, so that opening it says so and leaves the note as it is
  const link = '[[Drowned Fair.png|the fair]]';
  await withQuay(`<p>See ${link} now</p>\n<table>\n<tr><td>When</td><td>${link}</td></tr>\n</table>`, async ({ page, saved }) => {
    for (const drawn of await page.locator('.hoard-note-editor [data-name]').all()) {
      for (const side of ['left', 'right']) {
        await page.keyboard.press('Control+Home');
        await expect(strip(page)).toHaveCount(0);
        const { width, height } = await drawn.boundingBox();
        await drawn.click({ position: { x: side === 'left' ? 1 : width - 2, y: height / 2 } });
        await expect(strip(page), side).toContainText('Leads to Drowned Fair.png, no note yet');
      }
      // it was opened: there is nothing there to show
      await expect(page.getByText('That link names a file, not a note.')).toBeVisible();
    }
    expect(saved()).toContain(`<p>See ${link} now</p>`);
  });
});

test('[ straight before or after a link makes one of its own beside it, and after a word in italics one in italics', async () => {
  await withQuay(`<p>${TAX} <em>and</em></p>`, async ({ page, holds }) => {
    const link = async (at) => {
      await page.keyboard.press(at === 0 ? 'Home' : 'End');
      if (at > 0) await caretAt(page, at);
      await page.keyboard.type('[toll');
      await expect(chosen(page), `at ${at}`).toContainText('Harbour Master');
      await page.keyboard.press('Enter');
    };
    const TOLLEN = '<a href="Harbour%20Master.html">Old Tollen</a>';
    await caretAt(page, 0);
    await link(-1);
    await link('Salt Tax'.length);
    await link(0);
    await holds(`<p>${TOLLEN}${TAX}${TOLLEN} <em>and${TOLLEN}</em></p>`);
  });
});

test('[ over words selected by three clicks or by Ctrl+A links them, and only one paragraph\'s', async () => {
  await withQuay('<p>The <em>old</em> tax</p>\n<p>Second line.</p>', async ({ page, holds }) => {
    await line(page, 'The').click({ clickCount: 3 });
    await page.keyboard.type('[');
    await expect(list(page)).toBeVisible();
    await page.keyboard.type('salt tax');
    await page.keyboard.press('Enter');
    await holds('<p><a href="Salt%20Tax.html">The <em>old</em> tax</a></p>\n<p>Second line.</p>');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Escape');
    await holds('<p>The <em>old</em> tax</p>\n<p>Second line.</p>');
    // over two paragraphs it is a character like any other
    await page.keyboard.press('Control+a');
    await page.keyboard.type('[');
    await expect(list(page)).toHaveCount(0);
  });
});

test('Tab goes to a finished link\'s buttons, and Esc back to its words', async () => {
  for (const body of [`<p>See ${MASTER} now</p>`, `<table>\n<tr><td>${MASTER}</td><td>now</td></tr>\n</table>`]) {
    await withQuay(body, async ({ page, holds }) => {
      // from above a table the first arrow goes into it
      await caretAt(page, 'See th'.length - (body.startsWith('<p>') ? 0 : 'See'.length));
      await expect(strip(page)).toContainText('Leads to Harbour Master, lore');
      await page.keyboard.press('Tab');
      await expect(strip(page).getByRole('button', { name: 'Open' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(page.locator(EDITOR).last()).toBeFocused();
      await page.keyboard.type('!');
      const shouted = body.replace('the master', 'th!e master');
      await holds(shouted);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await expect(chosen(page)).toContainText('Harbour Master');
      await page.keyboard.press('Escape');
      await holds(shouted);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await holds(shouted.replace(/<\/?a[^>]*>/g, ''));
      await expect(page.locator(EDITOR).last()).toBeFocused();
    });
  }
});

// ---- what the file gets ------------------------------------------------------------------

test('a link half typed is never saved as a finished one, and a save leaves the typing alone', async () => {
  await withQuay(`<p>See ${MASTER} now</p>\n<p>Then </p>`, async ({ page, saved, holds }) => {
    const first = (at) => `<p>See ${at} now</p>`;
    // choosing: the characters typed, and the list stays
    await line(page, 'Then').click();
    await page.keyboard.press('End');
    await page.keyboard.type('[salt');
    await holds(`${first(MASTER)}\n<p>Then [salt</p>`);
    await expect(chosen(page)).toContainText('Salt Tax');
    // a note taken: the link it would be, and the words can still be typed
    await page.keyboard.type('|');
    await holds(`${first(MASTER)}\n<p>Then ${TAX}</p>`);
    await expect(words(page)).toHaveText('Leads to Salt Tax, shown as "Salt Tax"Enter to finish');
    await page.keyboard.type('dues');
    await holds(`${first(MASTER)}\n<p>Then <a href="Salt%20Tax.html">dues</a></p>`);
    await page.keyboard.press('Enter');
    await page.keyboard.type('.');
    await holds(`${first(MASTER)}\n<p>Then <a href="Salt%20Tax.html">dues</a>.</p>`);
    // a finished link opened again and half changed: as it was
    await caretAt(page, 'See th'.length);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('salt');
    await page.waitForTimeout(PAST_A_SAVE);
    await expect(chosen(page)).toContainText('Salt Tax');
    expect(saved()).toBe(quay(`${first(MASTER)}\n<p>Then <a href="Salt%20Tax.html">dues</a>.</p>`));
    await page.keyboard.press('Escape');
    await expect(strip(page)).toContainText('Leads to Harbour Master, lore');
  });
});

test('a change made elsewhere comes in round a link being typed, and one in the same place waits', async () => {
  await withQuay('<p>One </p>\n<p>Second line.</p>', async ({ page, library, saved, holds }) => {
    const elsewhere = (body) => writeFile(path.join(library, ...NOTE.split('/')), quay(body));
    await caretAt(page, 'One '.length);
    await page.keyboard.type('[salt');
    await holds('<p>One [salt</p>\n<p>Second line.</p>');
    await elsewhere('<p>One [salt</p>\n<p>Second line, changed.</p>');
    await page.keyboard.type(' ');
    await expect(page.locator(EDITOR)).toContainText('changed');
    await expect(chosen(page)).toContainText('Salt Tax');
    await page.keyboard.type('tax');
    await page.keyboard.press('Enter');
    await holds(`<p>One ${TAX}</p>\n<p>Second line, changed.</p>`);

    await page.keyboard.type(' [road');
    await elsewhere('<p>One tax only.</p>\n<p>Second line, changed.</p>');
    await page.keyboard.type('s');
    await expect(page.getByRole('button', { name: 'Keep what I typed' })).toBeVisible();
    expect(saved()).toBe(quay('<p>One tax only.</p>\n<p>Second line, changed.</p>'));
    // the list can lie over the buttons above the note, and Esc puts it away
    await page.keyboard.press('Escape');
    await pressOnCard(page.getByRole('button', { name: 'Keep what I typed' }));
    await holds(`<p>One ${TAX} roads</p>\n<p>Second line, changed.</p>`);
  });
});

test('undo of a link leaves the words another program changed on both sides of it, and doubles none', async () => {
  await withQuay('<p>Ines met the guild and went.</p>\n<p>Second line.</p>', async ({ page, library, holds }) => {
    const first = (line) => `<p>${line}</p>\n<p>Second line`;
    await caretAt(page, 'Ines met '.length);
    for (let i = 0; i < 'the guild'.length; i++) await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.type('[salt tax');
    await page.keyboard.press('Enter');
    const link = '<a href="Salt%20Tax.html">the guild</a>';
    await holds(`${first(`Ines met ${link} and went.`)}.</p>`);
    await writeFile(path.join(library, ...NOTE.split('/')), quay(`${first(`Orla met ${link} and stayed.`)}.</p>`));
    // the next save finds it
    await line(page, 'Second').click();
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await holds(`${first(`Orla met ${link} and stayed.`)}.!</p>`);
    await expect(page.locator(EDITOR)).toContainText('stayed');
    for (let i = 0; i < 9; i++) await page.keyboard.press('Control+z');
    await holds(`${first('Orla met the guild and stayed.')}.</p>`);
  });
});

test('a note left, or the window started again, with a link half typed keeps what leaving it would', async () => {
  await withQuay('<p>One </p>', async ({ page, holds }) => {
    await caretAt(page, 'One '.length);
    await page.keyboard.type('[salt tax|the du');
    await page.evaluate(() => window.hoard.wiki.pane.open('wiki/Vell.html'));
    await holds('<p>One <a href="Salt%20Tax.html">the du</a></p>');
    expect(await page.evaluate(() => window.hoard.paneMarks.state().note)).toMatchObject({ kept: [] });

    await page.evaluate((id) => window.hoard.wiki.pane.open(id), NOTE);
    await page.locator(EDITOR).first().focus();
    await caretAt(page, 'One the du'.length);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.type(' [road');
    await page.reload();
    await page.waitForFunction(() => !!window.hoard?.wiki && typeof openBook === 'function');
    await page.evaluate(() => window.neo.readLibrary().then((l) => openBook(l.shelves[0].bookIds[0])));
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), NOTE);
    await holds('<p>One <a href="Salt%20Tax.html">the du</a> [road</p>');
  });
});

// ---- an input method ---------------------------------------------------------------------

test('a name composed letter by letter filters the list, which is there to choose from once it is done', async () => {
  await withQuay('<p>One </p>\n<table>\n<tr><td>a</td><td></td></tr>\n</table>', async ({ page, holds }) => {
    const compose = async (text, kept = text) => {
      const cdp = await page.context().newCDPSession(page);
      for (let i = 1; i <= text.length; i++) {
        await cdp.send('Input.imeSetComposition', { text: text.slice(0, i), selectionStart: i, selectionEnd: i });
        await page.waitForTimeout(30);
      }
      await expect(chosen(page)).toContainText('Salt Tax');
      await cdp.send('Input.insertText', { text: kept });
      await cdp.detach();
      await page.waitForTimeout(150);
    };
    await caretAt(page, 'One '.length);
    await page.keyboard.type('[');
    await expect(list(page)).toBeVisible();
    await compose('salt t');
    await expect(chosen(page)).toContainText('Salt Tax');
    await page.keyboard.press('Enter');
    await holds(`<p>One ${TAX}</p>\n<table>\n<tr><td>a</td><td></td></tr>\n</table>`);
    await page.locator('.hoard-note-editor td').nth(1).click();
    await page.keyboard.type('[');
    await compose('salt t');
    await page.keyboard.press('Enter');
    await holds(`<p>One ${TAX}</p>\n<table>\n<tr><td>a</td><td>${TAX}</td></tr>\n</table>`);
  });
});

// ---- how it looks ------------------------------------------------------------------------

const HANGING = '.hne-hanging';
const LOOKED = `<h1>Quay</h1>
<p>Ines leaves by the salt road on the last night of the fair, with the toll money sewn into her coat, and ${MASTER} knows which way she went.</p>
<p>She goes by </p>
<p>The guild will not light the quay until the tolls are paid. That gives her one dark hour.</p>
<table>
<tr><th>Day</th><th>High</th><th>Who</th></tr>
<tr><td>Monday</td><td>early</td><td>Keeper</td></tr>
<tr><td>Tuesday</td><td>noon</td><td></td></tr>
</table>
${Array.from({ length: 14 }, (_, i) => `<p>Watch ${i + 1} of the night.</p>`).join('\n')}`;

/** What hangs is all in sight, and off the line it is about. */
async function inPlace(page, what) {
  // it is placed in the next frame, and once more when its size is known
  await page.waitForTimeout(120);
  const { covered, box, pane, edge, about, sideways } = await page.evaluate((selector) => {
    const rect = (el) => { const { left, right, top, bottom } = el.getBoundingClientRect(); return { left, right, top, bottom }; };
    const pane = document.querySelector('.hoard-col-scroll');
    const cursor = [...document.querySelectorAll('.hoard-note-editor .cm-focused > .cm-scroller > .cm-cursorLayer .cm-cursor')].at(-1);
    const hung = document.querySelector(selector);
    const at = hung.getBoundingClientRect();
    const covered = [[at.left + 6, at.top + 6], [at.right - 6, at.top + 6], [at.left + 6, at.bottom - 6], [at.right - 6, at.bottom - 6]].filter(([x, y]) => !hung.contains(document.elementFromPoint(x, y))).length;
    return { covered, box: rect(hung), pane: rect(pane), edge: innerHeight, about: rect(cursor), sideways: pane.scrollWidth - pane.clientWidth };
  }, HANGING);
  expect(box.left, what).toBeGreaterThanOrEqual(pane.left);
  expect(box.right, what).toBeLessThanOrEqual(pane.right);
  expect(box.top, what).toBeGreaterThanOrEqual(Math.max(0, pane.top));
  expect(box.bottom, what).toBeLessThanOrEqual(Math.min(edge, pane.bottom));
  expect(box.bottom <= about.top + 1 || box.top >= about.bottom - 1, `${what}: ${JSON.stringify({ box, about })}`).toBe(true);
  expect(sideways, what).toBe(0);
  expect(covered, `${what}: corners under something else`).toBe(0);
}

/** Words that take more than one line, which what hangs has to keep clear of. */
const SEVERAL_LINES = 'what the guild still wants from her for the cart she took out by the north gate last winter';

/** The links there are to look at, by where they are typed. Each leaves the caret where `[` can be typed. */
const SPOTS = {
  'in a line': async (page) => { await line(page, 'She goes by').click(); await page.keyboard.press('End'); },
  'in a table': async (page) => { await page.locator('.hoard-note-editor td').nth(5).click(); },
  'at the end': async (page) => { await line(page, 'Watch 14').click(); await page.keyboard.press('End'); await page.keyboard.type(' '); },
};

test('why a link cannot be finished is said under it, in sight in a long note', async () => {
  await withQuay(LOOKED, async ({ page }) => {
    await SPOTS['at the end'](page);
    await page.keyboard.type('![Zork|her');
    await expect(words(page)).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'cannot come straight after a "!"' })).toBeVisible();
    if (process.env.LINK_SHOTS) await page.screenshot({ path: path.join(process.env.LINK_SHOTS, 'refused.png') });
    await inPlace(page, 'words, refused');
    expect((await contrast(page, HANGING)).faint).toEqual([]);
    // from the list it is said in the list's own box
    await page.keyboard.press('Control+k');
    await expect(list(page)).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('.hne-chooser').getByRole('status')).toHaveText(/cannot come straight after a "!"/);
    await inPlace(page, 'list, refused');
  });
});

for (const [name, ready] of Object.entries({
  dark: () => {},
  light: () => { document.body.classList.replace('night', 'light'); },
  'white paper in the dark': () => { document.body.classList.remove('night'); },
  'twice the size': () => { document.documentElement.style.setProperty('--ui-zoom', 2); },
  'right to left': () => { document.documentElement.dir = 'rtl'; },
})) {
  test(`the list, the words and the strip can be read and hit, stay in sight and cover no line they are about: ${name}`, async () => {
    const shots = process.env.LINK_SHOTS;
    if (shots) mkdirSync(shots, { recursive: true });
    await withQuay(LOOKED, async ({ page, saved }) => {
      await page.evaluate(ready);
      const look = async (spot, state) => {
        const what = `${name}, ${spot}, ${state}`;
        await inPlace(page, what);
        for (const [root, least] of [[HANGING, 3], ['.hoard-note-editor .cm-focused .hne-draft', state === 'finished' ? 0 : 2]]) {
          const { faint, seen, edges } = await contrast(page, root);
          expect(faint, what).toEqual([]);
          if (root === HANGING) expect(Math.min(...edges), `${what}: outline ${edges}`).toBeGreaterThanOrEqual(3);
          expect(seen, `${what}: ${root}`).toBeGreaterThanOrEqual(least);
        }
        expect(await small(page, HANGING), what).toEqual([]);
        if (shots) await page.screenshot({ path: path.join(shots, `${state}-${spot}-${name}.png`.replaceAll(' ', '-')) });
      };
      for (const [spot, go] of Object.entries(SPOTS)) {
        await go(page);
        await page.keyboard.type('[salt');
        await expect(chosen(page)).toContainText('Salt Tax');
        await look(spot, 'list');
        await page.keyboard.type(`|${SEVERAL_LINES}`);
        await expect(words(page)).toBeVisible();
        await look(spot, 'words');
        await page.keyboard.press('Enter');
        await page.keyboard.press('ArrowLeft');
        await expect(strip(page)).toBeVisible();
        await look(spot, 'finished');
        await page.keyboard.press('Control+k');
        await expect(chosen(page)).toContainText('Salt Tax');
        await look(spot, 'reopened');
        await page.keyboard.press('Escape');
      }
      await expect.poll(() => saved().split(`<a href="Salt%20Tax.html">${SEVERAL_LINES}</a>`)).toHaveLength(Object.keys(SPOTS).length + 1);
    });
  });
}
