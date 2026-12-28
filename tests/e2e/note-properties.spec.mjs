import { test, expect } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GO, openGo } from '../support/go-to.mjs';
import { contrast } from '../support/looks.mjs';
import { EDITOR, PAGE, answers, editAt, holding, launchVault, onDisk, openNote, release, row, vaultOnDisk } from '../support/notes-vault.mjs';
import { run } from '../support/palette.mjs';
import { pressOnCard } from '../support/save-card.mjs';

// The properties of a note, over its words (wiki/note-properties.ts), with a real pointer and real
// keys. Rules:
// - a change is made to its own tags and `modified` alone, in the note it was asked for in;
// - it goes through the note's editor: saved, kept, merged and undone as typed words are;
// - what is half typed is not lost: leaving the box writes it, and only Esc lets it go;
// - without the library's lists, or with the disk away, everything still works and it is said.

const meta = (name, content) => `<meta name="${name}" content="${content}">`;
const note = (title, tags, body) => `<!doctype html>\n<meta charset="utf-8">\n<title>${title}</title>\n${tags.map((tag) => `${tag}\n`).join('')}<body>\n<h1>${title}</h1>\n${body}\n</body>\n`;
const TIDES = 'lore/Coast/Tide tables.html';
const WALL = 'lore/The old wall.html';
const PLAIN = 'lore/Bare rock.html';
const HARBOUR = 'lore/Coast/Harbour.html';
const VAULT = {
  [TIDES]: note('Tide tables', [
    meta('type', 'lore'), meta('setting', 'Salt road'), meta('project', 'Low Water'), meta('draft_status', 'updraft'),
    meta('tags', 'tide'), meta('tags', 'harbour'), '<link rel="topic" href="Harbour.html">', meta('topics', '[[Bell signals|the bells]]'),
    meta('created', '2026-11-03'), meta('modified', '2026-11-14'), meta('provenance.author', 'Wren'),
  ], `<p>The harbour floods twice a day.</p>\n<p>The keepers write the hours down.</p>\n${Array.from({ length: 40 }, (_, i) => `<p>Line ${i + 1} about the shingle.</p>`).join('\n')}`),
  [HARBOUR]: note('Harbour', [meta('type', 'lore'), meta('tags', 'boats')], '<p>Two boats share one rope.</p>'),
  [WALL]: note('The old wall', [meta('type', 'lore'), meta('draft_status', 'pantsing')], '<p>Nobody knows who built it.</p>'),
  [PLAIN]: note('Bare rock', [], '<p>Nothing grows on it.</p>'),
  'projects/Low Water.html': note('Low Water', [meta('type', 'project')], '<p>A book about the harbour.</p>'),
  'wiki/Ada Vell.html': '<p data-block="b1">Ada keeps the harbour lamp.</p>',
};
const today = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};
/** The note with some of its text changed and its day brought up to date. */
const changed = (html, ...swaps) => swaps.reduce((out, [from, to]) => {
  expect(out).toContain(from);
  return out.replace(from, to);
}, html.replace(meta('modified', '2026-11-14'), meta('modified', today())));

const block = (page) => page.getByRole('region', { name: 'Properties' });
const field = (page, name) => block(page).getByRole('button', { name: new RegExp(`^Change ${name}, now `, 'i') });
const box = (page) => block(page).getByRole('combobox');
const offers = (page) => block(page).getByRole('listbox').getByRole('option');
const offer = (page, name) => block(page).getByRole('option', { name, exact: true });
const title = (page) => page.locator(`${PAGE} .hoard-wiki-title`);
const says = (page, words) => expect(page.locator(PAGE)).toContainText(words);

async function onNote(use, open = ['Tide tables', 'Lore', 'Coast'], first = async () => {}, notes = VAULT) {
  const vault = await launchVault({ notes });
  try {
    await vault.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1440, 900); });
    await first(vault);
    await openNote(vault.page, ...open);
    await expect(block(vault.page)).toBeVisible();
    await use(vault);
  } finally {
    await vault.app.close().catch(() => {});
    await rm(vault.profile, { recursive: true, force: true });
  }
}
const file = ({ library }, id = TIDES) => onDisk(library, id);
const elsewhere = ({ library }, html, id = TIDES) => writeFile(path.join(library, ...id.split('/')), html);

test('a value picked from the list changes its own tag and the day, and nothing else in the file', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    await field(page, 'draft status').click();
    await expect(box(page)).toBeFocused();
    await expect(offers(page)).toHaveText(['pantsing', 'downdraft', 'updraft', 'revising', 'revised', 'submitted', 'published', 'evergreen']);
    await expect(offer(page, 'updraft')).toHaveAttribute('aria-selected', 'true');
    await offer(page, 'revising').click();
    expect(await field(page, 'draft status').getAttribute('aria-label')).toBe('Change Draft status, now revising');
    await expect(box(page)).toHaveCount(0);
    await expect(field(page, 'draft status')).toBeFocused();
    await expect.poll(() => file(vault)).toBe(changed(VAULT[TIDES], ['content="updraft"', 'content="revising"']));
    // the same value again writes nothing
    await page.keyboard.press('Enter');
    await offer(page, 'revising').click();
    await expect(box(page)).toHaveCount(0);
    expect(file(vault)).toBe(changed(VAULT[TIDES], ['content="updraft"', 'content="revising"']));
  });
});

test('tags are typed one after another and taken off one at a time, by keys and by the pointer', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    await field(page, 'tags').click();
    await page.keyboard.type('bells');
    await page.keyboard.press('Enter');
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveValue('');
    await page.keyboard.type('boa');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    const [tide, harbour] = [meta('tags', 'tide'), meta('tags', 'harbour')];
    const with_ = (...tags) => changed(VAULT[TIDES], [`${tide}\n${harbour}`, tags.map((tag) => meta('tags', tag)).join('\n')]);
    await expect.poll(() => file(vault)).toBe(with_('tide', 'harbour', 'bells', 'boats'));
    // Backspace in an empty box takes the last one off, and one of its own letters where it has some
    await page.keyboard.type('x');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await expect.poll(() => file(vault)).toBe(with_('tide', 'harbour', 'bells'));
    await block(page).getByRole('button', { name: 'Take tide off' }).click();
    await expect(box(page)).toBeFocused();
    await expect.poll(() => file(vault)).toBe(with_('harbour', 'bells'));
    // and what was taken off comes back by one press
    await block(page).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => file(vault)).toBe(with_('tide', 'harbour', 'bells'));
  });
});

test('a property is added by a name of the library\'s or of the writer\'s own, and goes when it is cleared', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    await says(page, 'No properties yet.');
    await block(page).getByRole('button', { name: 'Add property' }).click();
    await expect(box(page)).toBeFocused();
    await page.keyboard.type('draft');
    await offer(page, 'Draft status').click();
    await expect(box(page)).toBeFocused();
    await page.keyboard.type('second pass');
    await expect(block(page).getByRole('status').filter({ hasText: 'second pass' })).toHaveText('“second pass” is not on the list. Enter keeps it as you typed it.');
    await page.keyboard.press('Enter');
    await expect(block(page).locator('.hoard-prop', { hasText: 'Draft status' })).toContainText('not on the list');
    const one = VAULT[PLAIN].replace('</title>\n', `</title>\n${meta('draft_status', 'second pass')}\n${meta('modified', today())}\n`);
    await expect.poll(() => file(vault, PLAIN)).toBe(one);

    await block(page).getByRole('button', { name: 'Add property' }).click();
    await page.keyboard.type('two words');
    await page.keyboard.press('Enter');
    await expect(block(page).getByRole('status').filter({ hasText: 'letters, digits' })).toBeVisible();
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveAttribute('aria-invalid', 'true');
    await box(page).fill('mood');
    await page.keyboard.press('Enter');
    await page.keyboard.type('grey');
    await page.keyboard.press('Tab');
    await expect.poll(() => file(vault, PLAIN)).toBe(one.replace(meta('modified', today()), `${meta('modified', today())}\n${meta('mood', 'grey')}`));

    // cleared by its button, and by an emptied box
    await field(page, 'mood').click();
    await block(page).getByRole('button', { name: 'Remove Mood' }).click();
    await expect.poll(() => file(vault, PLAIN)).toBe(one);
    await field(page, 'draft status').click();
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    await expect(field(page, 'draft status')).toHaveCount(0);
    await expect.poll(() => file(vault, PLAIN)).toBe(one.replace(`${meta('draft_status', 'second pass')}\n`, ''));
  }, ['Bare rock', 'Lore']);
});

test('Ctrl+Z takes back words and properties in the order they were changed, wherever the keyboard is, and Ctrl+Y puts them back', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    const steps = [VAULT[TIDES]];
    const made = async (html) => { steps.push(html); await expect.poll(() => file(vault)).toBe(html); };
    await editAt(page, 'floods twice a day');
    await page.keyboard.type(' Kelp.');
    await made(VAULT[TIDES].replace('a day.', 'a day. Kelp.'));
    await field(page, 'draft status').click();
    await offer(page, 'revised').click();
    await made(changed(VAULT[TIDES], ['a day.', 'a day. Kelp.'], ['content="updraft"', 'content="revised"']));
    await field(page, 'type').click();
    await offer(page, 'writing').click();
    await made(changed(steps.at(-1), [meta('type', 'lore'), meta('type', 'writing')]));
    await editAt(page, 'The keepers write');
    await page.keyboard.type(' Rope.');
    await made(steps.at(-1).replace('hours down.', 'hours down. Rope.'));

    // from the text, then from a field at rest, then from an open one with nothing typed in it
    const places = [async () => {}, () => field(page, 'tags').focus(), async () => { await field(page, 'setting').click(); }, async () => {}];
    for (const [i, go] of places.entries()) {
      await go();
      await page.keyboard.press('Control+z');
      await expect.poll(() => file(vault), `undone ${i + 1}`).toBe(steps[3 - i]);
    }
    for (let i = 1; i <= 4; i++) {
      await page.keyboard.press(i % 2 ? 'Control+y' : 'Control+Shift+z');
      await expect.poll(() => file(vault), `put back ${i}`).toBe(steps[i]);
    }
    // with letters typed in it, the box's own go first
    await box(page).fill('');
    await page.keyboard.type('Moor');
    await page.keyboard.press('Control+z');
    await expect(box(page)).not.toHaveValue('Moor');
    await page.waitForTimeout(1200);
    expect(file(vault)).toBe(steps[4]);
  });
});

test('two changes made one straight after the other are taken back one at a time', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    await field(page, 'tags').click();
    // in the one moment, for the editor makes one step of what is typed within half a second
    await page.clock.setFixedTime(new Date());
    await page.keyboard.type('bells');
    await page.keyboard.press('Enter');
    await page.keyboard.type('boats');
    await page.keyboard.press('Enter');
    const tags = block(page).locator('.hoard-prop-chip');
    await expect(tags).toHaveText(['tide×', 'harbour×', 'bells×', 'boats×']);
    await page.keyboard.press('Control+z');
    await expect(tags).toHaveText(['tide×', 'harbour×', 'bells×']);
    await page.keyboard.press('Control+z');
    await expect(tags).toHaveText(['tide×', 'harbour×']);
  });
});

const WAYS = {
  'presses another note': async ({ page }) => {
    await row(page, 'The old wall').click();
    await expect(title(page)).toHaveText('The old wall');
  },
  'goes back by its keys': async ({ page }) => {
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(title(page)).toHaveText('Harbour');
  },
  'follows a link in the note': async ({ page }) => {
    await block(page).getByRole('link', { name: 'Harbour' }).click();
    await expect(title(page)).toHaveText('Harbour');
  },
  'closes the window': ({ app }) => {
    const closed = app.waitForEvent('close');
    return app.evaluate(({ app, BrowserWindow }) => {
      app.once('window-all-closed', () => app.quit());
      setImmediate(() => BrowserWindow.getAllWindows()[0].close());
    }).then(() => closed);
  },
};
for (const [way, go] of Object.entries(WAYS)) {
  test(`a value typed as the writer ${way} is in the note it was typed in, and in no other`, async () => {
    await onNote(async (vault) => {
      const { page } = vault;
      await openNote(page, 'Tide tables');
      await field(page, 'draft status').click();
      await page.keyboard.type('third pass');
      expect(vaultOnDisk(vault.library, VAULT)).toEqual(VAULT);
      await go(vault);
      await expect.poll(() => vaultOnDisk(vault.library, VAULT)).toEqual({ ...VAULT, [TIDES]: changed(VAULT[TIDES], ['content="updraft"', 'content="third pass"']) });
    }, ['Harbour', 'Lore', 'Coast']);
  });
}

test('one press on another field writes what was typed in the first and opens the second', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    await field(page, 'type').click();
    await page.keyboard.type('meta');
    await field(page, 'tags').click();
    await expect(box(page)).toBeFocused();
    await expect(block(page).getByRole('combobox', { name: 'Tags' })).toHaveCount(1);
    await expect.poll(() => file(vault)).toBe(changed(VAULT[TIDES], [meta('type', 'lore'), meta('type', 'meta')]));
    // a press in the note's words puts the caret where it was pressed, and closes the field
    await editAt(page, 'The keepers write');
    await page.keyboard.type('!');
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => file(vault)).toContain('hours down.!</p>');
  });
});

test('a change on disk shows at once in an open field, and what is typed there is still a change to that property alone', async () => {
  await onNote(async (vault) => {
    const { app, page } = vault;
    // NEO sees the file as a save of the words beside it is made
    const seen = async (html, words, meanwhile) => {
      await answers(app, { 'pages.edit': 'hold' });
      await editAt(page, 'floods twice a day');
      await page.keyboard.type(words);
      await elsewhere(vault, html);
      await field(page, 'draft status').click();
      await expect.poll(() => holding(app)).toBeGreaterThan(0);
      await meanwhile?.();
      await answers(app, {});
      await release(app);
    };
    const once = VAULT[TIDES].replace('content="updraft"', 'content="submitted"');
    await seen(once, ' Kelp.');
    await expect(box(page)).toHaveValue('submitted');
    await expect(box(page)).toBeFocused();
    const twice = once.replace('a day.', 'a day. Kelp.');
    await expect.poll(() => file(vault)).toBe(twice);
    await page.keyboard.press('Escape');

    const thrice = twice.replace('content="submitted"', 'content="published"').replace(`${meta('tags', 'tide')}\n`, '');
    await seen(thrice, ' Rope.', () => page.keyboard.type('revi'));
    await expect(block(page).getByRole('status').filter({ hasText: 'published' })).toHaveText('The note now says “published”. Enter puts your word in its place.');
    await expect(box(page)).toHaveValue('revi');
    await expect(box(page)).toBeFocused();
    await page.keyboard.type('sed');
    await page.keyboard.press('Enter');
    await expect.poll(() => file(vault)).toBe(changed(thrice, ['Kelp.', 'Kelp. Rope.'], ['content="published"', 'content="revised"']));
  });
});

test('a change the disk refuses stays in the note, is said, and is saved with the next one', async () => {
  await onNote(async (vault) => {
    const { app, page } = vault;
    await answers(app, { 'pages.edit': 'fail' });
    await field(page, 'draft status').click();
    await offer(page, 'revised').click();
    await says(page, 'Your change was not saved');
    await expect(field(page, 'draft status')).toHaveAttribute('aria-label', /now revised$/);
    expect(file(vault)).toBe(VAULT[TIDES]);
    await answers(app, {});
    await field(page, 'type').click();
    await offer(page, 'writing').click();
    await expect.poll(() => file(vault)).toBe(changed(VAULT[TIDES], ['content="updraft"', 'content="revised"'], [meta('type', 'lore'), meta('type', 'writing')]));
  });
});

for (const how of ['fail', 'hang']) {
  test(`with the library's lists that ${how}, a note's properties still show and change, and it is said`, async () => {
    await onNote(async (vault) => {
      const { app, page } = vault;
      await expect(field(page, 'draft status')).toBeVisible();
      await field(page, 'type').click();
      await expect(block(page).getByRole('alert')).toContainText('Suggestions did not load.', { timeout: 10_000 });
      await box(page).fill('meta');
      await page.keyboard.press('Enter');
      await expect.poll(() => file(vault)).toBe(changed(VAULT[TIDES], [meta('type', 'lore'), meta('type', 'meta')]));
      await answers(app, {});
      await block(page).getByRole('button', { name: 'Try again' }).click();
      await expect(block(page).getByRole('alert')).toBeHidden();
      await field(page, 'type').click();
      await expect(offer(page, 'writing')).toBeVisible();
    }, undefined, ({ app }) => answers(app, { 'pages.properties': how }));
  });
}

test('the block and the raw HTML stay in step, both ways', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    await editAt(page, 'floods twice a day');
    await page.keyboard.press('Control+Shift+h');
    await expect(page.locator(EDITOR)).toContainText('content="updraft"');
    await field(page, 'draft status').click();
    await offer(page, 'revised').click();
    await expect(page.locator(EDITOR)).toContainText('content="revised"');
    await page.locator(`${EDITOR} .cm-line`, { hasText: 'content="harbour"' }).click();
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type('s');
    await expect(field(page, 'tags')).toHaveAttribute('aria-label', 'Change Tags, now tide, harbours');
    await expect.poll(() => file(vault)).toBe(changed(VAULT[TIDES], ['content="updraft"', 'content="revised"'], ['content="harbour"', 'content="harbours"']));
  });
});

test('Esc lets go of what is typed and stays in the block, and NEO hears nothing of it nor of Enter; at rest Esc is NEO\'s', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    await page.evaluate(() => { window.heard = []; window.addEventListener('keydown', (e) => { window.heard.push(e.key); }); });
    await field(page, 'draft status').click();
    await page.keyboard.type('third');
    await page.keyboard.press('Escape');
    await expect(field(page, 'draft status')).toBeFocused();
    await expect(field(page, 'draft status')).toHaveAttribute('aria-label', /now updraft$/);
    await field(page, 'draft status').click();
    // NEO's typography curls none of it
    await page.keyboard.type('"third" -- it\'s');
    await page.keyboard.press('Enter');
    expect(await field(page, 'draft status').getAttribute('aria-label')).toBe('Change Draft status, now "third" -- it\'s');
    await expect.poll(() => file(vault)).toBe(changed(VAULT[TIDES], ['content="updraft"', 'content="&quot;third&quot; -- it\'s"']));
    expect(await page.evaluate(() => window.heard.filter((key) => key.length > 1 && key !== 'Shift'))).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(row(page, 'Tide tables')).toBeFocused();
  });
});

test('by keys alone: Tab goes from field to field, arrows light a row in its column, and focus is always in sight', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    await field(page, 'draft status').focus();
    await page.keyboard.press('Enter');
    for (const [key, lit] of [['ArrowDown', 'pantsing'], ['ArrowDown', 'revised'], ['ArrowRight', 'submitted'], ['ArrowUp', 'downdraft'], ['ArrowLeft', 'pantsing'], ['ArrowUp', null], ['ArrowUp', 'evergreen']]) {
      await page.keyboard.press(key);
      const id = await box(page).getAttribute('aria-activedescendant');
      expect(id ? await page.locator(`[id="${id}"]`).textContent() : null, key).toBe(lit);
    }
    await page.keyboard.press('Tab');
    await expect(field(page, 'tags')).toBeFocused();
    expect(await field(page, 'tags').evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none');
    await expect.poll(() => file(vault)).toBe(changed(VAULT[TIDES], ['content="updraft"', 'content="evergreen"']));
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await field(page, 'draft status').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Shift+Tab');
    await expect(field(page, 'project')).toBeFocused();
  });
});

test('a topic and a project with a note lead to it, and one with none looks as a missing link does and begins the note', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    await expect(block(page).getByRole('link', { name: 'the bells' })).toHaveClass(/hoard-wiki-missing/);
    await expect(block(page).getByRole('link', { name: 'Harbour' })).not.toHaveClass(/hoard-wiki-missing/);
    // a note picked is written as a link to it, and those there keep their bytes
    await field(page, 'topics').click();
    await page.keyboard.type('old w');
    await offer(page, 'The old wall').click();
    const bells = meta('topics', '[[Bell signals|the bells]]');
    await expect.poll(() => file(vault)).toBe(changed(VAULT[TIDES], [bells, `${bells}\n<link rel="topic" href="../The%20old%20wall.html">`]));
    await page.keyboard.press('Escape');
    // one with none begins it, and leaves no file until something is typed
    await block(page).getByRole('link', { name: 'the bells' }).click();
    await expect(title(page)).toHaveText('Bell signals');
    await says(page, 'This note isn\'t made yet.');
    await page.locator('.hoard-wiki-back').click();
    await expect(title(page)).toHaveText('Tide tables');
    await block(page).getByRole('link', { name: 'Low Water' }).click();
    await expect(title(page)).toHaveText('Low Water');
  });
});

test('while a note waits for a choice of texts its properties are only read, and what was typed is not lost', async () => {
  await onNote(async (vault) => {
    const { app, page } = vault;
    await answers(app, { 'pages.edit': 'hold' });
    await editAt(page, 'floods twice a day');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('!');
    await elsewhere(vault, VAULT[TIDES].replace('twice a day.', 'twice a day? None.'));
    await field(page, 'setting').click();
    await page.keyboard.type('Moor');
    await expect.poll(() => holding(app)).toBeGreaterThan(0);
    await answers(app, {});
    await release(app);
    await expect(page.getByRole('button', { name: 'Keep what I typed' })).toBeVisible();
    await expect(field(page, 'type')).toHaveCount(0);
    await expect(block(page).getByRole('button', { name: 'Add property' })).toBeHidden();
    await expect(block(page)).toContainText('Choose which text to keep first.');
    await expect(box(page)).toHaveValue('Moor');
    await press(page, 'Keep what I typed');
    await expect(field(page, 'type')).toBeVisible();
    await expect.poll(() => file(vault)).toBe(changed(VAULT[TIDES], ['a day.', 'a day!'], [meta('setting', 'Salt road'), `${meta('setting', 'Salt road')}\n${meta('setting', 'Moor')}`]));
  });
});

const saveWord = (page) => page.locator(`${PAGE} .hoard-note-save`);
const press = (page, name) => pressOnCard(page.locator(PAGE).getByRole('button', { name, exact: true }));

test('a property whose save fails says so with Save again, is there after a restart, and Saved is said once the file has it', async () => {
  await onNote(async (vault) => {
    const { app, page } = vault;
    const mine = changed(VAULT[TIDES], ['content="updraft"', 'content="revised"']);
    await answers(app, { 'pages.edit': 'fail' });
    await field(page, 'draft status').click();
    await offer(page, 'revised').click();
    await expect(page.locator(`${PAGE} .hoard-note-card`).getByRole('alert')).toHaveText('Your change was not saved: the disk could not be reached. Your words are kept on this computer.');
    await expect(saveWord(page)).toHaveText('Not saved');
    await expect(field(page, 'draft status')).toHaveAttribute('aria-label', /now revised$/);
    // the note can still be changed, as nothing is to be chosen
    await expect(block(page).getByRole('button', { name: 'Add property' })).toBeVisible();
    await page.waitForTimeout(1000);
    expect(file(vault)).toBe(VAULT[TIDES]);

    await page.reload();
    await page.waitForFunction(() => !!window.hoard && !!library);
    await page.locator('#places').getByRole('button', { name: 'Notes', exact: true }).click();
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    // the last save went out as the window closed, and nobody heard what came of it
    await says(page, 'Choose which text to keep first.');
    await expect(block(page).locator('[data-key="draft_status"]')).toContainText('revised');
    await press(page, 'Keep what I typed');
    await expect(saveWord(page)).toHaveText('Not saved');
    await answers(app, {});
    await press(page, 'Save again');
    await expect(saveWord(page)).toHaveText(/^Saved \d/);
    expect(file(vault)).toBe(mine);
  });
});

test('of a property set here and elsewhere, the block shows the text that is chosen, and each choice can be turned round', async () => {
  await onNote(async (vault) => {
    const { app, page } = vault;
    const status = block(page).locator('[data-key="draft_status"]');
    const mine = changed(VAULT[TIDES], ['content="updraft"', 'content="revised"']);
    const theirs = VAULT[TIDES].replace('content="updraft"', 'content="published"').replace('The keepers write', 'The keepers sing');
    await answers(app, { 'pages.edit': 'hold' });
    await field(page, 'draft status').click();
    await offer(page, 'revised').click();
    await expect.poll(() => holding(app)).toBeGreaterThan(0);
    await elsewhere(vault, theirs);
    await answers(app, {});
    await release(app);
    await expect(saveWord(page)).toHaveText(/^Not saved: choose/);
    const texts = page.locator(`${PAGE} .hoard-note-card .hoard-note-text`);
    await expect(texts.first()).toHaveText('Draft status: revised\nThe keepers write the hours down.', { useInnerText: true });
    await expect(texts.last()).toHaveText('Draft status: published\nThe keepers sing the hours down.', { useInnerText: true });

    // nothing is set while the card is up, from the palette either
    await expect(status).toContainText('revised');
    await expect(field(page, 'draft status')).toHaveCount(0);
    await run(page, 'Add a property');
    await says(page, 'Choose which text to keep first. Then these can be changed.');
    await expect(box(page)).toHaveCount(0);
    await page.waitForTimeout(1000);
    expect(file(vault)).toBe(theirs);

    await press(page, 'Use the file\'s text');
    await expect(field(page, 'draft status')).toHaveAttribute('aria-label', /now published$/);
    await expect(saveWord(page)).toHaveText(/^Saved \d/);
    expect(file(vault)).toBe(theirs);

    await press(page, 'Put back what I typed');
    await expect(field(page, 'draft status')).toHaveAttribute('aria-label', /now revised$/);
    await expect.poll(() => file(vault)).toBe(mine);
    await press(page, 'Put back the file\'s text');
    await expect(field(page, 'draft status')).toHaveAttribute('aria-label', /now published$/);
    await expect.poll(() => file(vault)).toBe(theirs);

    // a property set on the text chosen is a change like any other
    await field(page, 'type').click();
    await offer(page, 'writing').click();
    await expect(saveWord(page)).toHaveText('Editing');
    await expect(saveWord(page)).toHaveText(/^Saved \d/);
    expect(file(vault)).toBe(changed(theirs, [meta('type', 'lore'), meta('type', 'writing')]));
  });
});

test('a value half typed as the file\'s own text is chosen is left out with the writer\'s words, and comes back with them', async () => {
  await onNote(async (vault) => {
    const { app, page } = vault;
    const theirs = VAULT[TIDES].replace('twice a day.', 'twice a day? None.');
    await answers(app, { 'pages.edit': 'hold' });
    await editAt(page, 'floods twice a day');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('!');
    await elsewhere(vault, theirs);
    await field(page, 'setting').click();
    await page.keyboard.type('Moor');
    await expect.poll(() => holding(app)).toBeGreaterThan(0);
    await answers(app, {});
    await release(app);
    await press(page, 'Use the file\'s text');
    await expect(page.locator(EDITOR)).toContainText('twice a day? None.');
    // none of the writer's text is in the file, and the keyboard is where it was
    await expect(field(page, 'type')).toBeVisible();
    await expect(box(page)).toBeFocused();
    await expect(page.locator(`${PAGE} .hoard-note-beside-words`)).toContainText('Setting: Moor');
    await page.waitForTimeout(1000);
    expect(file(vault)).toBe(theirs);
    await press(page, 'Put back what I typed');
    await expect.poll(() => file(vault)).toBe(changed(VAULT[TIDES], ['a day.', 'a day!'], [meta('setting', 'Salt road'), `${meta('setting', 'Salt road')}\n${meta('setting', 'Moor')}`]));
  });
});

/** Where each part of the block is, each value offered too, and whether a press in the middle of it, in sight, would hit it; its last line only shows days while a choice waits. */
const placed = (page) => block(page).evaluate((el) => {
  const { bottom: bar } = document.querySelector('#notes-page .hoard-col-bar').getBoundingClientRect();
  return [...el.querySelectorAll('.hoard-prop, .hoard-props-offer, .hoard-props-foot')].map((part) => {
    const { top, bottom, left, right, x, y } = part.getBoundingClientRect();
    const middle = (top + bottom) / 2;
    const isInSight = middle > bar && middle < innerHeight;
    const name = part.dataset.key ?? (part.matches('.on') ? 'open' : part.matches('.hoard-props-foot') ? 'foot' : part.textContent.replace('✓', ''));
    return { name, at: [x, y].map(Math.round), clear: !isInSight || name === 'foot' || part.contains(document.elementFromPoint((left + right) / 2, middle)) };
  });
});

test('a writer who typed only words is shown only words to choose from, though the day of the change differs too', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    await editAt(page, 'floods twice a day');
    await elsewhere(vault, VAULT[TIDES].replace(meta('modified', '2026-11-14'), meta('modified', today())).replace('floods twice a day.', 'never floods.'));
    await page.keyboard.type(' Twice.');
    const both = page.locator(`${PAGE} .hoard-note-card .hoard-note-text`);
    await expect(both).toHaveText(['The harbour floods twice a day. Twice.', 'The harbour never floods.']);
    const beside = page.locator(`${PAGE} .hoard-note-beside-words`);
    await press(page, 'Use the file\'s text');
    await expect(beside).toHaveText('The harbour floods twice a day. Twice.');
    await press(page, 'Put back what I typed');
    await expect(beside).toHaveText('The harbour never floods.');
  });
});

for (const width of [1440, 700]) {
  for (const [comes, theirs] of [['a save refused', null], ['a choice of texts', 'content="published"']]) {
    test(`${comes}, ${width} wide, moves no property and covers none, and a press on its way to a value makes no other change`, async () => {
      await onNote(async (vault) => {
        const { app, page } = vault;
        await app.evaluate(({ BrowserWindow }, w) => { BrowserWindow.getAllWindows()[0].setContentSize(w, 900); }, width);
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
        await answers(app, { 'pages.edit': theirs ? 'hold' : 'fail late' });
        if (theirs) {
          await field(page, 'draft status').click();
          await offer(page, 'submitted').click();
        } else {
          await editAt(page, 'floods twice a day.');
          await page.keyboard.type(' Bells.');
        }
        await expect.poll(() => holding(app)).toBeGreaterThan(0);
        if (theirs) await elsewhere(vault, VAULT[TIDES].replace('content="updraft"', theirs));
        await field(page, 'draft status').click();
        await expect(offers(page)).toHaveCount(8);
        const was = await placed(page);
        expect(was.filter(({ clear }) => !clear)).toEqual([]);
        const spot = await offer(page, 'revised').boundingBox();
        await answers(app, {});
        await page.mouse.move(spot.x + 30, spot.y + spot.height / 2);
        await release(app);
        const card = page.locator(`${PAGE} .hoard-note-card`);
        await expect(card).toBeVisible();
        await expect(card.getByRole('button', { name: theirs ? 'Use the file\'s text' : 'Save again' })).toBeInViewport({ ratio: 1 });
        expect(await placed(page)).toEqual(was);
        await expect(box(page)).toBeFocused();
        await page.mouse.down();
        await page.mouse.up();
        if (theirs) {
          await says(page, 'Choose which text to keep first. Then these can be changed.');
          await expect(card).toBeVisible();
          expect(await placed(page)).toEqual(was);
          await press(page, 'Use the file\'s text');
          await expect(box(page)).toHaveValue('published');
          await offer(page, 'revised').click();
        }
        await expect(field(page, 'draft status')).toHaveAttribute('aria-label', /now revised$/);
        await answers(app, {});
        await expect.poll(() => file(vault), { timeout: 10_000 }).toContain(meta('draft_status', 'revised'));
        await expect(card).toBeHidden();
      });
    });
  }
}

test('in a narrow window, a press that meets a choice of texts the moment it comes chooses nothing; one after that does, and a key does at once', async () => {
  await onNote(async (vault) => {
    const { app, page } = vault;
    await app.evaluate(({ BrowserWindow }) => { const [w] = BrowserWindow.getAllWindows(); w.setMinimumSize(300, 300); w.setContentSize(420, 800); });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(420);
    const card = page.locator(`${PAGE} .hoard-note-card`);
    const theirs = card.getByRole('button', { name: 'Use the file\'s text' });
    /** The choice comes while a property's list is open. */
    const comes = async (picked, other) => {
      await answers(app, { 'pages.edit': 'hold' });
      await field(page, 'draft status').click();
      await offer(page, picked).click();
      await expect.poll(() => holding(app)).toBeGreaterThan(0);
      await elsewhere(vault, file(vault).replace(/(draft_status" content=")\w+/, `$1${other}`));
      await field(page, 'draft status').click();
      await expect(offers(page)).toHaveCount(8);
      await answers(app, {});
      await release(app);
      await theirs.waitFor();
    };
    await comes('submitted', 'published');
    const { x, y, width, height } = await theirs.boundingBox();
    await page.mouse.click(x + width / 2, y + height / 2);
    await page.waitForTimeout(200);
    await expect(theirs).toBeVisible();
    await expect(card.locator('.hoard-note-text')).toHaveText([/submitted/, /published/]);
    await press(page, 'Use the file\'s text');
    await expect(theirs).toBeHidden();
    await expect(field(page, 'draft status').or(box(page))).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(field(page, 'draft status')).toHaveAttribute('aria-label', /now published$/);

    await comes('revised', 'downdraft');
    await theirs.focus();
    await page.keyboard.press('Enter');
    await expect(theirs).toBeHidden({ timeout: 400 });
    expect(file(vault)).toContain(meta('draft_status', 'downdraft'));
  });
});

test('a choice of texts that comes with the keyboard on a property at rest leaves both where they are, though the card goes over the column', async () => {
  await onNote(async (vault) => {
    const { app, page } = vault;
    await answers(app, { 'pages.edit': 'hold' });
    await field(page, 'draft status').click();
    await offer(page, 'submitted').click();
    await expect.poll(() => holding(app)).toBeGreaterThan(0);
    await elsewhere(vault, VAULT[TIDES].replace('content="updraft"', 'content="published"'));
    await expect(field(page, 'draft status')).toBeFocused();
    const was = await placed(page);
    await answers(app, {});
    await release(app);
    await expect(page.locator(`${PAGE} .hoard-note-card`)).toBeVisible();
    // where the keyboard goes is seen a moment later
    await page.waitForTimeout(200);
    expect(await placed(page)).toEqual(was);
    expect(await block(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.locator(EDITOR).getByText('Line 3 about').click();
    await press(page, 'Keep what I typed');
    await expect(page.locator(`${PAGE} .hoard-note-card`)).toBeHidden();
    await expect.poll(() => file(vault)).toContain(meta('draft_status', 'submitted'));
  });
});

test('a card that came while the text was typed in goes from over a property once that is pressed, and moves none', async () => {
  await onNote(async (vault) => {
    const { app, page } = vault;
    await answers(app, { 'pages.edit': 'fail' });
    await page.locator(EDITOR).getByText('Line 9 about').click();
    // the block is under the card's place, but for its last rows
    await block(page).evaluate((el) => { const column = el.closest('.hoard-col-scroll'); column.scrollTop += el.querySelector('[data-key="draft_status"]').getBoundingClientRect().top - 90; });
    await page.keyboard.type(' Bells.');
    const card = page.locator(`${PAGE} .hoard-note-card`);
    await expect(card).toBeVisible();
    const isCovered = () => placed(page).then((parts) => parts.filter(({ name, clear }) => name !== 'foot' && !clear).map(({ name }) => name));
    expect(await isCovered()).toContain('draft_status');
    const tops = async () => (await placed(page)).map(({ at }) => at[1]);
    const was = await tops();
    await field(page, 'tags').click({ position: { x: 200, y: 40 } });
    await expect(box(page)).toBeFocused();
    expect(await isCovered()).toEqual([]);
    expect((await tops()).slice(0, 4)).toEqual(was.slice(0, 4));
    await answers(app, {});
  });
});

test('the palette folds the block and adds a property, and the fold is kept', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    const fold = block(page).getByRole('button', { name: /^Properties/ });
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await run(page, 'Show or hide properties');
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(fold).toContainText('lore, Low Water, updraft');
    await expect(field(page, 'type')).toHaveCount(0);
    await row(page, 'The old wall').click();
    await expect(title(page)).toHaveText('The old wall');
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(fold).toContainText('lore, pantsing');
    await run(page, 'Add a property');
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await expect(box(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(block(page).getByRole('button', { name: 'Add property' })).toBeFocused();
    await fold.click();
    await page.reload();
    await page.waitForFunction(() => !!window.hoard && !!library);
    await openNote(page, 'The old wall', 'Lore');
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    // one of NEO's own pages has no properties to show
    await openNote(page, 'Ada Vell', 'Wiki');
    await expect(block(page)).toBeHidden();
  });
});

test('a change leaves the writer\'s caret and scroll in the note, and typing leaves the block alone', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    await page.evaluate((selector) => {
      window.drawn = 0;
      new MutationObserver((all) => { window.drawn += all.length; }).observe(document.querySelector(selector), { subtree: true, childList: true, attributes: true, characterData: true });
    }, `${PAGE} .hoard-props`);
    await editAt(page, 'floods twice a day');
    await page.keyboard.type(' Kelp and rope.');
    expect(await page.evaluate(() => window.drawn)).toBe(0);
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
    await field(page, 'draft status').click();
    const top = () => page.locator(`${PAGE} .hoard-col-scroll`).evaluate((el) => el.scrollTop);
    const was = await top();
    await offer(page, 'revised').click();
    expect(await top()).toBe(was);
    await page.evaluate(() => document.querySelector('#notes-page .hoard-note-editor .cm-content').focus());
    await page.keyboard.type('!');
    await expect.poll(() => file(vault)).toContain('Kelp and r!ope.');
  });
});

/** The day of the change made elsewhere, one after the writer's own. */
const LATER = '2099-01-02';
/** Draft status is set and saved, the file is changed elsewhere, and a word is typed that brings that change in. */
async function changedSince(vault, ...swaps) {
  const { page } = vault;
  await field(page, 'draft status').click();
  await offer(page, 'revised').click();
  const mine = changed(VAULT[TIDES], ['content="updraft"', 'content="revised"']);
  await expect.poll(() => file(vault)).toBe(mine);
  const theirs = swaps.reduce((out, [from, to]) => { expect(out).toContain(from); return out.replace(from, to); }, mine);
  await elsewhere(vault, theirs);
  await editAt(page, 'floods twice a day');
  await page.keyboard.type(' Kelp.');
  await expect.poll(() => file(vault)).toBe(theirs.replace('a day.', 'a day. Kelp.'));
  await expect(field(page, 'draft status')).toBeVisible();
  // the words of the change are in the editor too
  await expect(page.locator(EDITOR)).toContainText('Line 2 about the wet shingle');
  return theirs;
}
const DAY_AND_LINE = () => [[meta('modified', today()), meta('modified', LATER)], ['Line 2 about the shingle', 'Line 2 about the wet shingle']];

test('undone after the file was changed elsewhere, a property goes back by its own tag, and all that was changed there stays', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    const theirs = await changedSince(vault, ...DAY_AND_LINE());
    await page.keyboard.press('Control+z');
    await expect.poll(() => file(vault)).toBe(theirs);
    await page.keyboard.press('Control+z');
    await expect(field(page, 'draft status')).toHaveAttribute('aria-label', /now updraft$/);
    await expect.poll(() => file(vault)).toBe(theirs.replace('content="revised"', 'content="updraft"'));
    await page.keyboard.press('Control+y');
    await expect.poll(() => file(vault)).toBe(theirs);
  });
});

test('undone after that same property was changed elsewhere, it stays as it is, and the page says why', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    const theirs = await changedSince(vault, ...DAY_AND_LINE(), ['content="revised"', 'content="published"']);
    await page.keyboard.press('Control+z');
    await expect.poll(() => file(vault)).toBe(theirs);
    await field(page, 'type').focus();
    await page.keyboard.press('Control+z');
    await says(page, 'Draft status was changed somewhere else since, so it stays as it is.');
    await expect(field(page, 'draft status')).toHaveAttribute('aria-label', /now published$/);
    // and nothing of it reaches the file
    await page.waitForTimeout(1200);
    expect(file(vault)).toBe(theirs);
  });
});

test('after the file\'s own text is chosen, Ctrl+Z leaves the head whole and the file\'s changes in it as they are', async () => {
  const headOf = (html) => html.slice(0, html.indexOf('<body>'));
  for (const saved of [true, false]) {
    await onNote(async (vault) => {
      const { app, page } = vault;
      const pick = async () => {
        await field(page, 'draft status').click();
        await offer(page, 'revised').click();
      };
      if (saved) {
        await pick();
        await expect.poll(() => file(vault)).toBe(changed(VAULT[TIDES], ['content="updraft"', 'content="revised"']));
      }
      await answers(app, { 'pages.edit': 'hold' });
      await editAt(page, 'floods twice a day');
      await page.keyboard.type(' Kelp.');
      const theirs = file(vault).replace('twice a day.', 'twice a day. None.').replace(/(name="modified" content=")[^"]*/, `$1${LATER}`).replace(`${meta('tags', 'tide')}\n`, '');
      await elsewhere(vault, theirs);
      if (saved) await field(page, 'type').focus();
      else await pick();
      await expect.poll(() => holding(app)).toBeGreaterThan(0);
      await answers(app, {});
      await release(app);
      await pressOnCard(page.getByRole('button', { name: 'Use the file\'s text' }));
      await expect(page.locator(EDITOR)).toContainText('twice a day. None.');
      if (saved) {
        // what is left of the words typed comes before it
        await expect(async () => {
          await page.keyboard.press('Control+z');
          await expect(field(page, 'draft status')).toHaveAttribute('aria-label', /now updraft$/, { timeout: 300 });
        }).toPass({ timeout: 5000 });
        await expect.poll(() => headOf(file(vault))).toBe(headOf(theirs).replace('content="revised"', 'content="updraft"'));
      } else {
        await page.keyboard.press('Control+z');
        await says(page, 'Draft status was changed somewhere else since, so it stays as it is.');
        await page.waitForTimeout(1200);
        expect(file(vault)).toBe(theirs);
      }
    });
  }
});

test('Ctrl+Z on a property leaves the page where the writer has scrolled it, wherever their caret is', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    const column = page.locator(`${PAGE} .hoard-col-scroll`);
    await column.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await editAt(page, 'Line 39 about');
    await column.evaluate((el) => { el.scrollTop = 0; });
    await field(page, 'draft status').click();
    await offer(page, 'revised').click();
    const top = () => column.evaluate((el) => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve(el.scrollTop)))); }));
    expect(await top()).toBe(0);
    for (const [key, now] of [['Control+z', 'updraft'], ['Control+y', 'revised']]) {
      await page.keyboard.press(key);
      await expect(field(page, 'draft status')).toHaveAttribute('aria-label', new RegExp(`now ${now}$`));
      expect(await top(), key).toBe(0);
    }
    // from the text itself, whose own undo goes to its line
    await page.evaluate((selector) => document.querySelector(selector).focus({ preventScroll: true }), EDITOR);
    await column.evaluate((el) => { el.scrollTop = 0; });
    await page.keyboard.press('Control+z');
    await expect(field(page, 'draft status')).toHaveAttribute('aria-label', /now updraft$/);
    expect(await top()).toBe(0);
  });
});

test('Backspace held down empties the box and stops there, and the next press takes one value off', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    const tags = block(page).locator('.hoard-prop-chip');
    await field(page, 'tags').click();
    await page.keyboard.type('bel');
    // pressed again while it is down is how a held key comes
    for (let i = 0; i < 8; i++) await page.keyboard.down('Backspace');
    await page.keyboard.up('Backspace');
    await expect(box(page)).toHaveValue('');
    await expect(tags).toHaveText(['tide×', 'harbour×']);
    for (let i = 0; i < 4; i++) await page.keyboard.down('Backspace');
    await page.keyboard.up('Backspace');
    await expect(tags).toHaveText(['tide×']);
  });
});

test('Shift+Tab from the first field, open, goes to the button above it, and from the next one to the first', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    await field(page, 'type').click();
    await page.keyboard.press('Shift+Tab');
    await expect(block(page).getByRole('button', { name: /^Properties/ })).toBeFocused();
    await expect(box(page)).toHaveCount(0);
    await field(page, 'setting').click();
    // back over the buttons of the values it holds
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(field(page, 'type')).toBeFocused();
  });
});

test('a row that is lit is the one Enter writes, also when the lists come in anew under it', async () => {
  const moody = (name, mood) => [`lore/${name}.html`, note(name, [meta('mood', mood)], '<p>Rain.</p>')];
  await onNote(async (vault) => {
    const { app, page } = vault;
    await field(page, 'mood').click();
    await expect(offers(page)).toHaveText(['calm', 'low', 'wild']);
    // the lists are read again as another note is shown and as its field is opened, and held until a row of the old ones is lit
    await answers(app, { 'pages.properties': 'hold' });
    await box(page).fill('low');
    await page.keyboard.press('Enter');
    await expect.poll(() => file(vault, 'lore/Ten.html')).toContain('"low"');
    await row(page, 'Three').click();
    await expect(title(page)).toHaveText('Three');
    await field(page, 'mood').click();
    await expect(offers(page)).toHaveText(['calm', 'low', 'wild']);
    await page.keyboard.press('ArrowDown');
    const lit = block(page).locator('.hoard-props-offer.lit');
    await expect(lit).toHaveText('calm');
    await answers(app, {});
    await release(app);
    await expect(offers(page)).toHaveText(['low', 'calm']);
    await expect(lit).toHaveText('calm');
    await page.keyboard.press('ArrowUp');
    await expect(lit).toHaveText('low');
    await page.keyboard.press('Enter');
    await expect(field(page, 'mood')).toHaveAttribute('aria-label', 'Change Mood, now low');
  }, ['Ten', 'Lore'], undefined, Object.fromEntries([['One', 'calm'], ['Two', 'calm'], ['Three', 'calm'], ['Eight', 'low'], ['Nine', 'low'], ['Six', 'low'], ['Ten', 'wild']].map((one) => moody(...one))));
});

test('everything in the block can be read, at rest and open, in each of NEO\'s looks', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    await field(page, 'draft status').click();
    await page.keyboard.type('second pass');
    await page.keyboard.press('ArrowDown');
    // as app/menu.js sets them: a page of paper is neither
    for (const look of ['night', 'light', 'paper']) {
      await page.evaluate((look) => { for (const one of ['night', 'light']) document.body.classList.toggle(one, one === look); }, look);
      const { faint, seen } = await contrast(page, `${PAGE} .hoard-props`);
      expect(seen).toBeGreaterThan(20);
      expect(faint, look).toEqual([]);
    }
  });
});

/** A new note asked for by a name that a note has, whose read fails. */
const asked = async ({ app, page }) => {
  await answers(app, { 'pages.read': 'fail' });
  await openGo(page, 'Harbour');
  await expect(page.locator(`${GO} .go-tell p`)).not.toHaveText(/^Reading/);
  await page.keyboard.press('Shift+Enter');
};
test('a new note that does not open gives the keyboard back to the property whose box was open', async () => {
  await onNote(async (vault) => {
    const { app, page } = vault;
    for (const [name, typed] of [['draft status', ''], ['tags', 'rope']]) {
      await field(page, name).click();
      await expect(box(page)).toBeFocused();
      if (typed) await page.keyboard.type(typed);
      await asked(vault);
      await expect(page.locator('#hint:not([hidden])'), name).toContainText('The note did not open');
      await expect(field(page, name), name).toBeFocused();
      await answers(app, {});
      await page.keyboard.press('Space');
      await expect(box(page), name).toBeFocused();
      await page.keyboard.press('Escape');
    }
    // where another is added has no row of its own
    await block(page).getByRole('button', { name: '+ Add property' }).click();
    await expect(box(page)).toBeFocused();
    await asked(vault);
    await expect(block(page).getByRole('button', { name: '+ Add property' })).toBeFocused();
  });
});
