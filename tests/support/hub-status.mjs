// The hub of hub-tables.mjs open beside its book, and what the specs of the statuses in its table press and read.
import { expect } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { COLUMN, HUB, launchBook, openHub } from './hub-book.mjs';
import { filledVault, statusIn } from './hub-tables.mjs';
import { onDisk } from './notes-vault.mjs';

export const table = (page) => page.locator(`${COLUMN} .hne-table`).first();
export const status = (page, title) => table(page).getByRole('button', { name: new RegExp(`^Draft status of ${title}, `) });
export const row = (page, title) => table(page).locator('tbody tr', { has: page.locator('td:first-child', { hasText: title }) }).first();
export const box = (page) => table(page).getByRole('combobox');
export const offers = (page) => table(page).getByRole('listbox').getByRole('option');
export const offer = (page, name) => table(page).getByRole('option', { name, exact: true });
/** What a screen reader is told at once, which is nothing but a failure that still stands. */
export const alarm = (page) => page.locator('#split-column').getByRole('alert');
export const said = (page) => table(page).locator('.hoard-status-said');
export const act = (page, name) => said(page).getByRole('button', { name });
export const text = (page) => page.evaluate(() => window.hoard.paneMarks.state().note.text);
export const today = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

export async function onHub(use, { notes = filledVault(), ...more } = {}) {
  const vault = await launchBook({ notes, ...more });
  try {
    await openHub(vault.page);
    await use({ ...vault, notes, file: (id) => onDisk(vault.library, id), elsewhere: (id, html) => writeFile(path.join(vault.library, ...id.split('/')), html) });
  } finally {
    await vault.app.close().catch(() => {});
    await rm(vault.profile, { recursive: true, force: true });
  }
}
/** The row, its note and the hub's file all at one status. */
export async function at({ page, file }, title, id, word) {
  await expect(status(page, title)).toHaveAttribute('aria-label', `Draft status of ${title}, ${word || 'none'}`);
  await expect.poll(() => statusIn(file(id))).toBe(word);
  await expect.poll(() => file(HUB)).toMatch(new RegExp(`${title}</a></td><td>${word}</td>`));
}
/** A status picked in a row with the pointer. */
export async function pick(page, title, word) {
  await status(page, title).click();
  await offer(page, word).click();
}
/** Words typed at the end of a line of the note, by the keyboard. */
export async function typeAfter(page, line, words) {
  await page.locator(`${COLUMN} .cm-line`, { hasText: line }).first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(words);
}
/** A press at the end of some words, wherever they are drawn once what is said over them has come. */
export async function pressAfter(page, root, words) {
  const endOf = () => page.evaluate(([root, words]) => {
    const texts = document.createTreeWalker(document.querySelector(root), NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const { data } = texts.currentNode;
      if (!data.includes(words)) continue;
      texts.currentNode.parentElement.scrollIntoView({ block: 'center' });
      const range = document.createRange();
      const end = data.lastIndexOf(words) + words.length;
      range.setStart(texts.currentNode, end - 1);
      range.setEnd(texts.currentNode, end);
      const { right, top, height } = range.getBoundingClientRect();
      return { x: right, y: top + height / 2 };
    }
    return null;
  }, [root, words]);
  let at = null;
  await expect.poll(async () => {
    const was = at;
    at = await endOf();
    return !!was && JSON.stringify(was) === JSON.stringify(at);
  }, words).toBe(true);
  await page.mouse.click(at.x, at.y);
}
