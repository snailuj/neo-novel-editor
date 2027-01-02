import { test, expect } from '@playwright/test';
import { note, vault } from './support.mjs';
import { pressOnCard } from '../support/save-card.mjs';

// "Start from a template" in the phone's page (src/hoard/wiki/templates.ts): the line over a new
// note is a finger's target, the picker fills the screen, and what is picked is in the file.

const FILES = {
  'templates/Packing list.html': note('Packing list', '<ul>\n<li><input type="checkbox"> Oilskin</li>\n<li><input type="checkbox"> Boots</li>\n</ul>\n<p>For {{title}}.</p>'),
  'templates/Watch log.html': note('Watch log', '<p>Watch from {{time}}.</p>'),
  'lore/Harbour.html': note('Harbour', '<p>Two boats.</p>'),
};
let v;
test.beforeEach(async () => { v = await vault(FILES, 'inbox,lore,templates'); });
test.afterEach(async () => { await v.close(); });

const shot = async (page, name) => { if (process.env.TEMPLATE_SHOTS) await page.screenshot({ path: `${process.env.TEMPLATE_SHOTS}/${name}.png` }); };
const read = (name) => { try { return v.read(name); } catch { return ''; } };

for (const device of ['Pixel 7', 'iPhone SE']) {
  test(`a new note offers a template above it, and a tap picks one into it, on a ${device}`, async () => {
    const { page, errors } = await v.phone({ device });
    const places = page.locator('#places');
    await expect(places).toBeVisible();
    await places.getByRole('button', { name: 'Notes' }).tap();
    await page.locator('#notes-tabs').getByRole('button', { name: 'Go to' }).tap();
    await page.keyboard.type('Ferry days');
    await page.getByRole('option', { name: 'Make a new note called “Ferry days”' }).tap();
    await expect(page.locator('#notes-page .cm-content')).toBeFocused();
    const start = page.getByRole('button', { name: 'Start from a template' });
    const box = await start.boundingBox();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    await shot(page, `phone-empty-${device === 'Pixel 7' ? 'wide' : 'small'}`);
    await start.tap();
    const dialog = page.getByRole('dialog', { name: 'Insert a template' });
    await expect(dialog.getByRole('option')).toHaveText(['Packing list', 'Watch log', 'Make a new template']);
    expect(await dialog.evaluate((el) => [...el.querySelectorAll('button, input, [role=option]')]
      .filter((at) => at.checkVisibility() && (at.getBoundingClientRect().height < 44 || at.getBoundingClientRect().width < 44)).map((at) => at.outerHTML))).toEqual([]);
    await shot(page, `phone-picker-${device === 'Pixel 7' ? 'wide' : 'small'}`);
    await dialog.getByRole('option', { name: 'Packing list' }).tap();
    await expect(dialog).toHaveCount(0);
    await expect(start).toHaveCount(0);
    await expect.poll(() => read('inbox/Ferry days.html')).toContain('<li><input type="checkbox"> Boots</li>\n</ul>\n<p>For Ferry days.</p>');
    await shot(page, `phone-filled-${device === 'Pixel 7' ? 'wide' : 'small'}`);
    expect(errors).toEqual([]);
  });
}

for (const device of ['Pixel 7', 'iPhone SE']) {
  test(`what stands over an empty new note covers nothing, and the text stays where it is as the first words are typed and saved, on a ${device}`, async () => {
    const { page } = await v.phone({ device });
    await page.locator('#places').getByRole('button', { name: 'Notes' }).tap();
    await page.locator('#notes-tabs').getByRole('button', { name: 'Go to' }).tap();
    await page.keyboard.type('Ferry days');
    await page.getByRole('option', { name: 'Make a new note called “Ferry days”' }).tap();
    await expect(page.locator('#notes-page .cm-content')).toBeFocused();
    await expect(page.getByRole('button', { name: 'Start from a template' })).toBeVisible();
    const boxOf = (what) => page.locator(`#notes-page ${what}`).first().evaluate((el) => { const { top, bottom } = el.getBoundingClientRect(); return { top, bottom }; });
    const [state, line, text] = [await boxOf('.hoard-note-state'), await boxOf('.hoard-template-start'), await boxOf('.cm-line')];
    // the words on the note are right under it, and the text is somewhere under them, below the properties
    expect(state.top - line.bottom).toBeGreaterThanOrEqual(0);
    expect(state.top - line.bottom).toBeLessThan(24);
    expect(text.top).toBeGreaterThanOrEqual(state.bottom);
    // where the text stands in every frame drawn from now on
    await page.evaluate(() => {
      const seen = window.textTops = new Set();
      const look = () => { seen.add(document.querySelector('#notes-page .cm-line')?.getBoundingClientRect().top); requestAnimationFrame(look); };
      look();
    });
    await page.keyboard.type('Oars');
    await expect(page.getByRole('button', { name: 'Start from a template' })).toBeHidden();
    await expect.poll(() => read('inbox/Ferry days.html')).toContain('<p>Oars</p>');
    await expect(page.locator('#notes-page .hoard-note-count')).toHaveText('0 backlinks');
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => [...window.textTops])).toEqual([text.top]);
  });
}

for (const zoom of [1, 1.25]) {
  test(`what is said of a template on its way stands clear of the card for a save refused meanwhile, at a zoom of ${zoom}`, async () => {
    v.write('lore/Harbour.html', note('Harbour', Array.from({ length: 40 }, (_, n) => `<p>Boat ${n} is in.</p>`).join('\n')));
    const { page } = await v.phone({ device: 'Pixel 7' });
    await page.locator('#places').getByRole('button', { name: 'Notes' }).tap();
    const row = (key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
    await row('lore').tap();
    await row('lore/Harbour.html').tap();
    const text = page.locator('#notes-page .hoard-note-editor');
    await expect(text).toContainText('Boat 39');
    await page.locator('#notes-page').getByRole('button', { name: 'Edit', exact: true }).tap();
    await page.evaluate((now) => { document.documentElement.style.setProperty('--ui-zoom', now); }, zoom);
    await page.route('**/v1/ops/pages.edit', (route) => route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ code: 'refused', message: 'the disk is full' }) }));
    const said = page.locator('#hint');
    const say = () => page.evaluate(() => { window.toast('Reading “Packing list”… It goes in where you picked it. You can keep typing.', 20_000); });
    const edges = (at) => at.evaluate((el) => { const { top, bottom } = el.getBoundingClientRect(); return { top, bottom }; });
    await say();
    const usual = await edges(said);

    // the line typed in is right under the toolbar, where the card would cover it
    const line = text.getByText('Boat 20 is in.');
    await line.tap();
    await expect(page.locator('#notes-page .cm-content')).toBeFocused();
    await page.keyboard.type('Oars. ');
    await line.evaluate((el, by) => { el.closest('.hoard-col-scroll').scrollTop += el.getBoundingClientRect().top / by - 64; }, zoom);
    const card = page.locator('#notes-page .hoard-note-card');
    await expect(card).toHaveClass(/\bover\b.*\bfoot\b/);
    await shot(page, `phone-said-over-card-${zoom}`);
    const [words, box] = [await edges(said), await edges(card)];
    expect(usual.bottom, 'where it is said else, it would cover the card').toBeGreaterThan(box.top);
    expect(words.bottom).toBeLessThanOrEqual(box.top);
    expect(words.bottom).toBeGreaterThan(box.top - 24);

    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await pressOnCard(card.getByRole('button', { name: 'Save again' }), 'tap');
    await expect(card).toBeHidden();
    expect(await edges(said)).toEqual(usual);
    expect(read('lore/Harbour.html')).toContain('Oars. ');
  });
}
