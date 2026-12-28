import { test, expect } from '@playwright/test';
import { note, vault } from './support.mjs';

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
