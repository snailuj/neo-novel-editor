import { test, expect } from '@playwright/test';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { answers, EDITOR, editAt, holding, launchVault, note, onDisk, openNote, PAGE, release } from '../support/notes-vault.mjs';
import { CHOSEN, FIELD, openPalette, PALETTE, rows as paletteRows } from '../support/palette.mjs';

// "Insert a template" and "Start from a template" (src/hoard/wiki/templates.ts), with real keys and
// a real pointer, the file read off the disk. Where each part of a template goes is held byte for
// byte by tests/unit/note-editor/insert-template.test.ts.

const PICKER = '#template-choose';
const PICK = '#templates-field';
const CHOICE = `${PICKER} .palette-row[aria-selected="true"]`;
const TELL = `${PICKER} .go-tell p`;
const START = '.hoard-template-start';
const COLUMN = '.hoard-page-column';

const PACKING = [
  '<!doctype html>', '<meta charset="utf-8">', '<title>Packing list</title>', '<meta name="created" content="2026-01-02">',
  '<meta name="tags" content="travel">', '<body>', '<h1>Packing list</h1>', '<h2>Bags for {{title}}</h2>', '<!-- the heavy one first -->',
  '<ul>', '<li><input type="checkbox"> Oilskin</li>', '<li><input type="checkbox"> Boots</li>', '</ul>',
  '<p>Packed on {{date}}. See <a href="../lore/Harbour.html">the harbour</a>.</p>', '</body>', '',
].join('\n');
const NOTES = {
  'templates/Packing list.html': PACKING,
  'templates/Watch log.html': note('Watch log', '<p>Watch from {{time}}.</p>'),
  'templates/Trips/Ferry crossing.html': note('Ferry crossing', '<h2>Crossing</h2>\n<p>Deck or cabin.</p>'),
  'templates/Sign off.html': note('Sign off', '<p>Yours, the <em>keeper</em></p>'),
  'lore/Harbour.html': note('Harbour', '<p>Two boats.</p>'),
  'inbox/Trip.html': note('Trip', '<p>We sail soon.</p>\n<p></p>'),
};
const TRIP = NOTES['inbox/Trip.html'];

const today = () => { const at = new Date(); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`; };
const bags = (title) => `<h2>Bags for ${title}</h2>\n<!-- the heavy one first -->\n<ul>\n<li><input type="checkbox"> Oilskin</li>\n<li><input type="checkbox"> Boots</li>\n</ul>\n<p>Packed on DAY. See <a href="../lore/Harbour.html">the harbour</a>.</p>`;
/** A file with today's date read as DAY. */
const read = (library, id) => (existsSync(path.join(library, ...id.split('/'))) ? onDisk(library, id).replaceAll(today(), 'DAY') : '');
const file = (library, id) => expect.poll(() => read(library, id), { timeout: 10_000 });

async function launch(options = {}) {
  const vault = await launchVault({ notes: NOTES, ...options });
  await vault.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1440, 900); });
  return vault;
}
/** The note open with the caret in its last empty line. */
async function openTrip(page) {
  await openNote(page, 'Trip', 'Inbox');
  await page.waitForTimeout(1500); // it is drawn once more when the notes it can link to have been read
  await page.locator(`${EDITOR} .cm-line`, { hasText: 'We sail soon.' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowDown');
}
async function insert(page) {
  await openPalette(page);
  await page.locator(FIELD).fill('Insert a template');
  await expect(page.locator(`${CHOSEN} .palette-words`)).toHaveText('Insert a template');
  await page.keyboard.press('Enter');
  await expect(page.locator(PICK)).toBeFocused();
  await page.waitForTimeout(350); // an Enter sooner than this is the one that ran the command, pressed twice
}
const listed = (page) => page.locator(`${PICKER} .palette-row`).evaluateAll((all) => all.map((el) => el.querySelector('.palette-words').textContent));
/** A note with no file, begun from Ctrl+O: by a name, or with none. */
async function begin(page, name = '') {
  await page.keyboard.press('Control+o');
  await expect(page.locator('#go-field')).toBeFocused();
  await page.keyboard.type(name);
  await expect(page.locator('#go-to .go-tell p')).not.toHaveText(/Reading/);
  await page.keyboard.press('Shift+Enter');
  await expect(page.locator(`${COLUMN} .cm-content`)).toBeFocused();
}

test('Insert a template: the letters choose it, it goes in at the caret with its properties and words filled, and one undo takes it all out', async () => {
  const { page, library, fixture } = await launch();
  try {
    await openTrip(page);
    await insert(page);
    expect(await listed(page)).toEqual(['Ferry crossing', 'Packing list', 'Sign off', 'Watch log', 'Make a new template']);
    await expect(page.locator(`${PICKER} .palette-row`).first().locator('.palette-place')).toHaveText('Trips');
    await page.keyboard.type('pack');
    await expect(page.locator(`${CHOICE} .palette-words`)).toHaveText('Packing list');
    await page.keyboard.press('Enter');
    await expect(page.locator(PICKER)).toHaveCount(0);
    await expect(page.locator(EDITOR)).toBeFocused();
    const filled = TRIP.replace('<title>Trip</title>', '<title>Trip</title>\n<meta name="tags" content="travel">').replace('<p></p>', bags('Trip'));
    await file(library, 'inbox/Trip.html').toBe(filled);
    await page.keyboard.press('Control+z');
    await file(library, 'inbox/Trip.html').toBe(TRIP);
  } finally {
    await fixture.close();
  }
});

test('a click picks, a template of one paragraph goes in as words, and Esc leaves the note and the caret as they were', async () => {
  const { page, library, fixture } = await launch();
  try {
    await openNote(page, 'Trip', 'Inbox');
    await page.waitForTimeout(1500);
    await editAt(page, 'We sail soon.');
    await insert(page);
    await page.keyboard.press('Escape');
    await expect(page.locator(PICKER)).toHaveCount(0);
    await page.keyboard.type(' ');
    await insert(page);
    await page.locator(`${PICKER} .palette-row`, { hasText: 'Sign off' }).click();
    await expect(page.locator(PICKER)).toHaveCount(0);
    await page.keyboard.type('.');
    await file(library, 'inbox/Trip.html').toBe(TRIP.replace('We sail soon.', 'We sail soon. Yours, the <em>keeper</em>.'));
  } finally {
    await fixture.close();
  }
});

test('no match says why and takes nothing; the last row makes a new template, with what is typed meanwhile in it', async () => {
  const { page, library, fixture } = await launch();
  try {
    await openTrip(page);
    await insert(page);
    await page.keyboard.type('zzz');
    await expect(page.locator(TELL)).toHaveText('No template has those letters. Try fewer.');
    expect(await listed(page)).toEqual(['Make a new template']);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    await expect(page.locator(PICKER)).toHaveCount(1);
    await page.locator(`${PICKER} .palette-row`, { hasText: 'Make a new template' }).click();
    await expect(page.locator(PICKER)).toHaveCount(0);
    await expect(page.locator(COLUMN)).toContainText('then it goes in templates');
    await expect(page.locator(START)).toHaveCount(0); // a template is not started from one
    await page.keyboard.type('Tide card', { delay: 30 });
    await page.keyboard.press('Enter'); // out of the heading, which names it
    await page.keyboard.type('High and low.', { delay: 30 });
    await file(library, 'templates/Tide card.html').toContain('<h1>Tide card</h1>\n<p>High and low.</p>');
    expect(read(library, 'inbox/Trip.html')).toBe(TRIP);
  } finally {
    await fixture.close();
  }
});

test('the list is waited for, a failed read is said with a way to try again, and a template that cannot be read changes nothing', async () => {
  const { page, app, library, fixture } = await launch();
  try {
    await openTrip(page);
    await answers(app, { 'pages.names': 'fail' });
    await insert(page);
    await expect(page.locator(TELL)).toHaveText('The templates did not load: the disk could not be reached.');
    expect(await listed(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect(page.locator(PICKER)).toHaveCount(1);
    await answers(app, { 'pages.names': 'hold' });
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator(TELL)).toHaveText('Reading the templates…');
    await page.keyboard.type('sign');
    await page.keyboard.press('Enter');
    await expect(page.locator(`${PICKER} .palette-why`)).toHaveText('The best match goes in as soon as the list is here.');
    expect(await holding(app)).toBeGreaterThan(0);
    await answers(app, {});
    await release(app);
    await expect(page.locator(PICKER)).toHaveCount(0);
    await file(library, 'inbox/Trip.html').toBe(TRIP.replace('<p></p>', '<p>Yours, the <em>keeper</em></p>'));

    await page.keyboard.press('Control+z');
    await file(library, 'inbox/Trip.html').toBe(TRIP);
    await insert(page);
    await answers(app, { 'pages.read': 'fail' });
    await page.keyboard.press('Enter');
    await expect(page.locator(PICKER)).toHaveCount(0);
    await expect(page.locator('#hint').filter({ hasText: 'Ferry crossing' })).toBeVisible();
    await page.waitForTimeout(1500);
    expect(read(library, 'inbox/Trip.html')).toBe(TRIP);
  } finally {
    await fixture.close();
  }
});

test('it goes in no suggestion, which stays whole', async () => {
  const typed = TRIP.replace('We sail soon.', 'We {++may ++}sail soon.');
  const { page, library, fixture } = await launch({ notes: { ...NOTES, 'inbox/Trip.html': typed } });
  try {
    await openNote(page, 'Trip', 'Inbox');
    await page.waitForTimeout(1500);
    await page.locator(`${EDITOR} .cm-line`, { hasText: 'sail soon.' }).click();
    await page.keyboard.press('Home');
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    await insert(page);
    await page.keyboard.type('pack');
    await page.keyboard.press('Enter');
    await expect(page.locator('#hint').filter({ hasText: 'outside the suggestion' })).toBeVisible();
    await page.waitForTimeout(1500);
    expect(read(library, 'inbox/Trip.html')).toBe(typed);
  } finally {
    await fixture.close();
  }
});

test('the command says why it cannot run: no caret in a note, or raw HTML', async () => {
  const { page, fixture } = await launch();
  try {
    const refused = async (why) => {
      await openPalette(page);
      await page.locator(FIELD).fill('Insert a template');
      const entry = (await paletteRows(page)).find((r) => r.words === 'Insert a template');
      expect(entry.works).toBe(false);
      await page.keyboard.press('Enter');
      await expect(page.locator(`${PALETTE} .palette-why`)).toHaveText(why);
      await page.keyboard.press('Escape');
    };
    await refused('Put the caret in a note first.');
    await openTrip(page);
    await openPalette(page);
    await page.locator(FIELD).fill('Show raw HTML');
    await page.keyboard.press('Enter');
    await page.locator(`${COLUMN} .cm-content`).click();
    await refused('Show the note\'s live preview first.');
  } finally {
    await fixture.close();
  }
});

test('an empty new note offers a template above it, never takes the keyboard for it, and drops it at the first word', async () => {
  const { page, library, fixture } = await launch();
  try {
    await openTrip(page);
    await expect(page.locator(START)).toHaveCount(0); // a note with words and a file
    await begin(page, 'Night boat');
    await expect(page.locator(START)).toHaveText('Start from a template');
    await expect(page.locator(`${COLUMN} .cm-content`)).toBeFocused();
    expect(await page.locator(START).evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    const top = () => page.locator(`${COLUMN} .cm-line`).first().evaluate((el) => el.getBoundingClientRect().top);
    const before = await top();
    await page.keyboard.type('Oars');
    await expect(page.locator(START)).toBeHidden();
    expect(await top()).toBe(before);
    await file(library, 'inbox/Night boat.html').toContain('<p>Oars</p>');
    await openNote(page, 'Trip', 'Inbox');
    await expect(page.locator(START)).toHaveCount(0);
    // asked for again after its file has gone, with nothing typed over it
    rmSync(path.join(library, 'inbox/Trip.html'));
    await openNote(page, 'Trip', 'Inbox');
    await expect(page.locator(COLUMN)).toContainText('This note was deleted or moved somewhere else.');
    await expect(page.locator(START)).toHaveCount(0); // nothing typed there is saved
  } finally {
    await fixture.close();
  }
});

test('over raw HTML the line says why it cannot pick, as the command does', async () => {
  const { page, fixture } = await launch();
  try {
    await begin(page, 'Night boat');
    await openPalette(page);
    await page.locator(FIELD).fill('Show raw HTML');
    await page.keyboard.press('Enter');
    await expect(page.locator(PALETTE)).toBeHidden();
    await page.locator(START).click();
    await expect(page.locator('#hint')).toHaveText('Show the note\'s live preview first.');
    await expect(page.locator(PICKER)).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test('picked from that line, a note asked for by name keeps its name', async () => {
  const { page, library, fixture } = await launch();
  try {
    await begin(page, 'Night boat');
    await page.locator(START).click();
    await expect(page.locator(PICK)).toBeFocused();
    await page.keyboard.type('pack');
    await page.keyboard.press('Enter');
    await expect(page.locator(START)).toHaveCount(0);
    await file(library, 'inbox/Night boat.html').toContain(`<h1>Night boat</h1>\n${bags('Night boat')}\n</body>`);
    expect(read(library, 'inbox/Night boat.html')).toContain('<meta name="tags" content="travel">');
    await page.keyboard.type(' too');
    await file(library, 'inbox/Night boat.html').toContain('the harbour</a>. too</p>');
  } finally {
    await fixture.close();
  }
});

test('one begun with no name is begun again under the template\'s name and the day, and a second one gets a number', async () => {
  const { page, library, fixture } = await launch();
  try {
    for (const name of ['Packing list DAY', 'Packing list DAY 2']) {
      const title = name.replace('DAY', today());
      await begin(page);
      await page.locator(START).click();
      await page.locator(`${PICKER} .palette-row`, { hasText: 'Packing list' }).click();
      await page.keyboard.type(' now', { delay: 30 });
      await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText(title);
      await file(library, `inbox/${title}.html`).toContain(`<h1>${name}</h1>\n${bags(name)} now\n</body>`.replace('</p> now', ' now</p>'));
    }
    expect(readdirSync(path.join(library, 'inbox')).filter((f) => f.startsWith('New note'))).toEqual([]);
  } finally {
    await fixture.close();
  }
});

test('with no template yet the last row is chosen, and Enter starts one', async () => {
  const { page, fixture } = await launch({ notes: { 'inbox/Trip.html': TRIP } });
  try {
    await openTrip(page);
    await insert(page);
    await expect(page.locator(`${CHOICE} .palette-words`)).toHaveText('Make a new template');
    await expect(page.locator(TELL)).toHaveText('There are no templates yet.');
    await page.keyboard.press('Enter');
    await expect(page.locator(PICKER)).toHaveCount(0);
    await expect(page.locator(`${COLUMN} .cm-content`)).toBeFocused();
  } finally {
    await fixture.close();
  }
});

test('a template is opened and edited like any other note', async () => {
  const { page, library, fixture } = await launch();
  try {
    await openNote(page, 'Watch log', 'Templates');
    await page.waitForTimeout(1500);
    await editAt(page, 'Watch from');
    await page.keyboard.type(' Note the wind.');
    await file(library, 'templates/Watch log.html').toBe(NOTES['templates/Watch log.html'].replace('{{time}}.', '{{time}}. Note the wind.'));
    await expect(page.locator(START)).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test('a template with only properties makes the file of a note that had none, as typing does', async () => {
  const tagged = '<!doctype html>\n<meta charset="utf-8">\n<title>Sea note</title>\n<meta name="tags" content="sea">\n<body>\n<h1>Sea note</h1>\n</body>\n';
  const { page, library, fixture } = await launch({ notes: { ...NOTES, 'templates/Sea note.html': tagged } });
  try {
    await begin(page, 'Night boat');
    await page.locator(START).click();
    await page.keyboard.type('sea');
    await page.keyboard.press('Enter');
    await file(library, 'inbox/Night boat.html').toContain('<meta name="tags" content="sea">');
    await expect(page.locator(START)).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test('a note gone from while its template is read gets nothing, and the writer is told', async () => {
  const { page, app, library, fixture } = await launch();
  try {
    await openTrip(page);
    await insert(page);
    await page.keyboard.type('pack');
    await answers(app, { 'pages.read': 'hold' });
    await page.keyboard.press('Enter');
    await expect(page.locator(PICKER)).toHaveCount(0);
    await expect.poll(() => holding(app)).toBeGreaterThan(0);
    await answers(app, {});
    await openNote(page, 'Harbour', 'Lore');
    await release(app);
    await expect(page.locator('#hint')).toHaveText('The note changed, so “Packing list” did not go in.');
    await page.waitForTimeout(1500);
    expect(read(library, 'inbox/Trip.html')).toBe(TRIP);
    expect(read(library, 'lore/Harbour.html')).toBe(NOTES['lore/Harbour.html']);
  } finally {
    await fixture.close();
  }
});

/** A template picked by its letters, with its file held back. */
async function pickHeld(page, app, letters) {
  await insert(page);
  await page.keyboard.type(letters);
  await answers(app, { 'pages.read': 'hold' });
  await page.keyboard.press('Enter');
  await expect(page.locator(PICKER)).toHaveCount(0);
  await expect.poll(() => holding(app)).toBeGreaterThan(0);
  await expect(page.locator(`${COLUMN} .cm-content`)).toBeFocused();
}
const letGo = async (app) => { await answers(app, {}); await release(app); };

test('a template slow to read goes where it was picked: the words typed and chosen meanwhile stay, and so does the choice', async () => {
  const { page, app, library, fixture } = await launch();
  try {
    await openNote(page, 'Trip', 'Inbox');
    await page.waitForTimeout(1500);
    await page.locator(`${EDITOR} .cm-line`, { hasText: 'We sail soon.' }).click();
    await page.keyboard.press('End');
    await pickHeld(page, app, 'pack');
    await page.keyboard.type(' more words', { delay: 30 });
    await expect(page.locator('#hint')).toHaveText('Reading “Packing list”… It goes in where you picked it. You can keep typing.');
    await page.keyboard.press('Shift+Home');
    await letGo(app);
    await expect(page.locator('#hint')).toHaveText('“Packing list” is in the note.');
    const filled = TRIP.replace('<title>Trip</title>', '<title>Trip</title>\n<meta name="tags" content="travel">');
    await file(library, 'inbox/Trip.html').toBe(filled.replace('We sail soon.</p>', `We sail soon.</p>\n${bags('Trip').slice(0, -'</p>'.length)} more words</p>`));
    // one undo takes out the template alone, and typing goes over what the writer chose
    await page.keyboard.press('Control+z');
    await file(library, 'inbox/Trip.html').toBe(TRIP.replace('soon.', 'soon. more words'));
    await page.keyboard.type('Aye.');
    await file(library, 'inbox/Trip.html').toContain('<p>Aye.</p>');
  } finally {
    await fixture.close();
  }
});

test('a second template picked while the first is read goes nowhere, and the first is after the words undone and redone meanwhile', async () => {
  const { page, app, library, fixture } = await launch();
  try {
    await openNote(page, 'Trip', 'Inbox');
    await page.waitForTimeout(1500);
    await page.locator(`${EDITOR} .cm-line`, { hasText: 'We sail soon.' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Aye');
    await pickHeld(page, app, 'ferry');
    await page.keyboard.press('Control+z');
    await expect(page.locator(EDITOR)).not.toContainText('Aye');
    await page.keyboard.press('Control+Shift+z');
    await expect(page.locator(EDITOR)).toContainText('soon. Aye');
    await insert(page);
    await page.keyboard.type('sign');
    await page.keyboard.press('Enter');
    await expect(page.locator('#hint')).toHaveText('“Ferry crossing” is still on its way in. Pick again once it is in.');
    await letGo(app);
    await expect(page.locator('#hint')).toHaveText('“Ferry crossing” is in the note.');
    const filled = TRIP.replace('soon.</p>', 'soon. Aye</p>\n<h2>Crossing</h2>\n<p>Deck or cabin.</p>');
    await file(library, 'inbox/Trip.html').toBe(filled);
  } finally {
    await fixture.close();
  }
});

test('a writer who goes back into the empty note, or to another, while a slow template is read is told that it did not go in', async () => {
  const { page, app, library, fixture } = await launch();
  try {
    const changed = 'The note changed, so “Sign off” did not go in.';
    for (const goOn of [
      async () => { await page.locator(`${COLUMN} .cm-content`).click(); await page.keyboard.type('Oars', { delay: 30 }); },
      async () => { await answers(app, {}); await openNote(page, 'Harbour', 'Lore'); },
    ]) {
      await begin(page);
      await insert(page);
      await page.keyboard.type('sign');
      await answers(app, { 'pages.read': 'hold' });
      await page.keyboard.press('Enter');
      await expect.poll(() => holding(app)).toBeGreaterThan(0);
      await expect(page.locator('#hint')).toHaveText('Reading “Sign off”… What you type goes after it.');
      await goOn();
      await letGo(app);
      await expect(page.locator('#hint')).toHaveText(changed);
      await page.waitForTimeout(1500);
      expect(readdirSync(path.join(library, 'inbox')).filter((f) => f.startsWith('Sign off'))).toEqual([]);
    }
    await expect.poll(() => read(library, 'inbox/Oars.html')).toContain('<h1>Oars</h1>');
    expect(read(library, 'lore/Harbour.html')).toBe(NOTES['lore/Harbour.html']);
  } finally {
    await fixture.close();
  }
});

test('in a note begun for a slow template the words typed meanwhile are after it, as they are in a note shown', async () => {
  const { page, app, library, fixture } = await launch();
  try {
    await begin(page);
    await insert(page);
    await page.keyboard.type('sign');
    await answers(app, { 'pages.read': 'hold' });
    await page.keyboard.press('Enter');
    await expect.poll(() => holding(app)).toBeGreaterThan(0);
    await page.keyboard.type(' Oars', { delay: 30 });
    await expect(page.locator('#hint')).toHaveText('Reading “Sign off”… What you type goes after it.');
    await letGo(app);
    await file(library, `inbox/Sign off ${today()}.html`).toContain('<p>Yours, the <em>keeper</em> Oars</p>');
  } finally {
    await fixture.close();
  }
});

test('{{title}} is the heading typed, every sign of it, in a note that has no name yet', async () => {
  const { page, library, fixture } = await launch();
  try {
    await begin(page);
    await page.keyboard.type('Night & "boat": out/back');
    await page.keyboard.press('Enter');
    await insert(page);
    await page.keyboard.type('pack');
    await page.keyboard.press('Enter');
    await expect(page.locator(PICKER)).toHaveCount(0);
    await expect.poll(() => readdirSync(path.join(library, 'inbox')).filter((f) => f.startsWith('Night')).map((f) => read(library, `inbox/${f}`)).join(''), { timeout: 10_000 })
      .toContain(`<h1>Night &amp; “boat”: out/back</h1>\n${bags('Night &amp; “boat”: out/back')}`); // NEO curls quotes as they are typed
  } finally {
    await fixture.close();
  }
});

test('with the caret in a heading a template goes after it, whole', async () => {
  const { page, library, fixture } = await launch({ notes: { ...NOTES, 'inbox/Days.html': note('Days', '<h2>Morning tide</h2>\n<p>Out.</p>') } });
  try {
    await openNote(page, 'Days', 'Inbox');
    await page.waitForTimeout(1500);
    await editAt(page, 'Morning tide');
    await page.keyboard.press('ArrowLeft');
    await insert(page);
    await page.keyboard.type('ferry');
    await page.keyboard.press('Enter');
    await file(library, 'inbox/Days.html').toBe(note('Days', '<h2>Morning tide</h2>\n<h2>Crossing</h2>\n<p>Deck or cabin.</p>\n<p>Out.</p>'));
  } finally {
    await fixture.close();
  }
});

test('from a cell of a table the librarian fills a template goes after the closing marker', async () => {
  const table = '<!-- hoard-table\ncolumns: [page, state]\n-->\n<table>\n<tr><th>Page</th><th>State</th></tr>\n<tr><td><a href="../lore/Harbour.html">Harbour</a></td><td>draft</td></tr>\n</table>\n<!-- /hoard-table 0123abcd -->';
  const held = note('Board', `<p>Now</p>\n${table}\n<p>Later</p>`);
  const { page, library, fixture } = await launch({ notes: { ...NOTES, 'inbox/Board.html': held } });
  try {
    await openNote(page, 'Board', 'Inbox');
    await page.waitForTimeout(1500);
    await page.locator(`${EDITOR} td`, { hasText: 'draft' }).click();
    await insert(page);
    await page.keyboard.type('ferry');
    await page.keyboard.press('Enter');
    await file(library, 'inbox/Board.html').toBe(held.replace(table, `${table}\n<h2>Crossing</h2>\n<p>Deck or cabin.</p>`));
    await page.keyboard.press('Control+z');
    await file(library, 'inbox/Board.html').toBe(held);
  } finally {
    await fixture.close();
  }
});
