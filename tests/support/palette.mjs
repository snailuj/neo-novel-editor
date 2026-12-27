// The command palette (src/palette) as the specs open it, read it and run from it.
import { expect } from '@playwright/test';

export const PALETTE = '#command-palette';
export const FIELD = '#palette-field';
export const CHOSEN = `${PALETTE} [role="option"][aria-selected="true"]`;

export async function openPalette(page) {
  await page.keyboard.press('Control+p');
  await expect(page.locator(FIELD)).toBeFocused();
}

/** The rows shown: their words, where each works, its key, and whether it can run here. */
export const rows = (page) => page.locator(`${PALETTE} [role="option"]`).evaluateAll((els) => els.map((el) => ({
  words: el.querySelector('.palette-words').textContent, place: el.querySelector('.palette-place')?.textContent ?? '',
  key: el.querySelector('kbd')?.textContent ?? '', works: el.getAttribute('aria-disabled') !== 'true',
})));

/** A command run as a writer runs one: by the palette, its words and Enter. */
export async function run(page, words) {
  await openPalette(page);
  await page.locator(FIELD).fill(words);
  await expect(page.locator(`${CHOSEN} .palette-words`)).toHaveText(words);
  await page.keyboard.press('Enter');
  await expect(page.locator(PALETTE)).toHaveCount(0);
}
