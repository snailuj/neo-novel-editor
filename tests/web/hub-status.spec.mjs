// Rule: on a phone a piece's draft status is changed from its hub's table by a finger alone, without
// the hub itself opening for typing, and what is said of it and its way back are in sight.
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { small } from '../support/looks.mjs';
import { BAR, RINGS, filledVault, statusIn, tables } from '../support/hub-tables.mjs';
import { HUB } from '../support/hub-book.mjs';
import { vault } from './support.mjs';

/** Set to a folder to keep a picture of the open row. */
const SHOTS = process.env.PHONE_SHOTS;

const table = (page) => page.locator('.hoard-note-editor .hne-table').first();
const status = (page, title) => table(page).getByRole('button', { name: new RegExp(`^Draft status of ${title}, `) });
const box = (page) => table(page).getByRole('combobox');
const said = (page) => table(page).locator('.hoard-status-said');
/** Shown whole on the screen, below the note's toolbar. */
const inSight = (at) => at.evaluate((el) => {
  const { top, bottom, left, right } = el.getBoundingClientRect();
  return top >= 52 && bottom <= innerHeight && left >= 0 && right <= innerWidth;
});

let v;
let notes;
test.beforeEach(async () => { notes = filledVault(); v = await vault(notes); });
test.afterEach(async () => { await v?.close(); });

async function openHub(page) {
  const row = (key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
  await expect(row('projects')).toBeVisible();
  await row('projects').tap();
  await row(HUB).tap();
  await expect(status(page, 'Twelve iron rings')).toBeVisible();
}

test('a status is chosen by a finger, is right in both files, and goes back by one press', async () => {
  const { page, errors } = await v.phone();
  await openHub(page);
  expect(await small(page, '.hne-table')).toEqual([]);
  // a day is not broken over two lines, narrow as the page is
  expect(await table(page).locator('tbody td:nth-child(3)').evaluateAll((all) => all.map((td) => { const range = document.createRange(); range.selectNodeContents(td); return range.getClientRects().length; }))).toEqual([1, 1, 1, 1, 1]);
  await status(page, 'Twelve iron rings').tap();
  // the list comes first, and the keys on the screen, which would cover it, at a press on the box
  await expect(box(page)).toHaveJSProperty('inputMode', 'none');
  await expect(table(page).getByRole('option')).toHaveCount(8);
  expect(await small(page, '.hne-table')).toEqual([]);
  await expect.poll(() => inSight(table(page).getByRole('option').last())).toBe(true);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'hub-phone.png') });
  await table(page).getByRole('option', { name: 'revised', exact: true }).tap();
  await expect(said(page)).toContainText('Twelve iron rings is revised now.');
  await expect.poll(() => inSight(said(page))).toBe(true);
  expect(await small(page, '.hne-table')).toEqual([]);
  await expect.poll(() => [statusIn(v.read(RINGS)), /Twelve iron rings<\/a><\/td><td>(\w+)/.exec(v.read(HUB))[1]]).toEqual(['revised', 'revised']);
  await expect(page.locator('.hoard-note-editor .cm-content').first()).toHaveAttribute('contenteditable', 'false');
  await expect(page.locator('#notes-page').getByRole('button', { name: 'Edit', exact: true })).toBeVisible();

  await said(page).getByRole('button', { name: 'Undo' }).tap();
  await expect(said(page)).toContainText('Twelve iron rings is revising again.');
  await expect(status(page, 'Twelve iron rings')).toBeFocused();
  await expect.poll(() => [statusIn(v.read(RINGS)), /Twelve iron rings<\/a><\/td><td>(\w+)/.exec(v.read(HUB))[1]]).toEqual(['revising', 'revising']);
  const now = Object.fromEntries(Object.keys(notes).map((id) => [id, v.read(id)]));
  expect(tables(now, notes).said).toEqual({ lines: [], dirty: false });
  expect(errors).toEqual([]);
});

test('with the server out of reach the row keeps its status, the page says so, and Try again does it once it is back', async () => {
  const { page, context, errors } = await v.phone();
  await openHub(page);
  await context.setOffline(true);
  await status(page, 'What the bar keeps').tap();
  await table(page).getByRole('option', { name: 'downdraft', exact: true }).tap();
  await expect(said(page)).toContainText('What the bar keeps');
  await expect(said(page)).toContainText('Saving the draft status of What the bar keeps…');
  await expect(said(page)).toContainText('The draft status of What the bar keeps was not changed to downdraft: the server does not answer.', { timeout: 15_000 });
  await expect.poll(() => inSight(said(page))).toBe(true);
  await expect(status(page, 'What the bar keeps')).toHaveAttribute('aria-label', 'Draft status of What the bar keeps, pantsing');
  expect(statusIn(v.read(BAR))).toBe('pantsing');
  await context.setOffline(false);
  await said(page).getByRole('button', { name: 'Try again' }).tap();
  await expect(said(page)).toContainText('What the bar keeps is downdraft now.');
  await expect.poll(() => [statusIn(v.read(BAR)), /What the bar keeps<\/a><\/td><td>(\w+)/.exec(v.read(HUB))[1]]).toEqual(['downdraft', 'downdraft']);
  expect(errors).toEqual([]);
});

// Rule: a status picked with no connection is still said once the hub is left, over the list, and is made from there.
const wish = (page) => page.locator('.hoard-wishes .hoard-unmade-note:visible');
const NOT = 'The draft status of What the bar keeps was not changed to downdraft: the server does not answer.';
const allNotes = (page) => page.getByRole('button', { name: 'All notes', exact: true }).tap();
const both = () => [statusIn(v.read(BAR)), /What the bar keeps<\/a><\/td><td>(\w+)/.exec(v.read(HUB))[1]];

test('with no connection a status picked, and the hub left, is said over the list, there past a reload, and Try again writes both files once it is back', async () => {
  test.setTimeout(90_000);
  const { page, context, errors } = await v.phone();
  await openHub(page);
  await context.setOffline(true);
  await status(page, 'What the bar keeps').tap();
  await table(page).getByRole('option', { name: 'downdraft', exact: true }).tap();
  await allNotes(page);
  await expect(wish(page)).toContainText('Saving the draft status of What the bar keeps…');
  await expect(wish(page).locator('p')).toHaveText(NOT, { timeout: 15_000 });
  await expect(page.locator('.hoard-wishes [role=status]')).toHaveText(NOT);
  await expect.poll(() => inSight(wish(page))).toBe(true);
  expect(await small(page, '.hoard-wishes')).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'status-not-saved-phone.png') });
  expect(both()).toEqual(['pantsing', 'pantsing']);
  await context.setOffline(false);
  await page.reload();
  await expect(wish(page).locator('p')).toHaveText(NOT);
  await wish(page).getByRole('button', { name: 'Try again' }).tap();
  await expect.poll(both).toEqual(['downdraft', 'downdraft']);
  await expect(wish(page)).toHaveText('What the bar keeps is downdraft now.');
  await openHub(page);
  await expect(status(page, 'What the bar keeps')).toHaveAttribute('aria-label', 'Draft status of What the bar keeps, downdraft');
  await expect(wish(page)).toHaveCount(0, { timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('said by the hub\'s table and then the hub left, a status not written is over the list, and by the table again; let go, it is neither', async () => {
  test.setTimeout(90_000);
  const { page, context } = await v.phone();
  await openHub(page);
  await context.setOffline(true);
  await status(page, 'What the bar keeps').tap();
  await table(page).getByRole('option', { name: 'downdraft', exact: true }).tap();
  await expect(said(page)).toContainText(NOT, { timeout: 15_000 });
  await expect(wish(page)).toHaveCount(0);
  await context.setOffline(false);
  await allNotes(page);
  await expect(wish(page).locator('p')).toHaveText(NOT);
  await page.locator(`#notes-list .hoard-tree-name[data-key="${HUB}"]`).tap();
  await expect(said(page)).toContainText(NOT);
  await expect(wish(page)).toHaveCount(0);
  await allNotes(page);
  await wish(page).getByRole('button', { name: 'Leave it as it is' }).tap();
  await expect(wish(page)).toHaveCount(0);
  await page.locator(`#notes-list .hoard-tree-name[data-key="${HUB}"]`).tap();
  await expect(status(page, 'What the bar keeps')).toBeVisible();
  await expect(said(page)).toHaveCount(0);
  expect(both()).toEqual(['pantsing', 'pantsing']);
});

test('a status let go in one tab leaves what another tab has asked for since', async () => {
  test.setTimeout(120_000);
  const { page, context } = await v.phone();
  await openHub(page);
  await context.setOffline(true);
  const ask = async (word) => {
    await status(page, 'What the bar keeps').tap();
    await table(page).getByRole('option', { name: word, exact: true }).tap();
    await expect(said(page)).toContainText(NOT.replace('downdraft', word), { timeout: 15_000 });
  };
  await ask('downdraft');
  await context.setOffline(false);
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(wish(other).locator('p')).toHaveText(NOT);
  await context.setOffline(true);
  await ask('published');
  await context.setOffline(false);
  await wish(other).getByRole('button', { name: 'Leave it as it is' }).tap();
  await expect(wish(other)).toHaveCount(0);
  await page.reload();
  await expect(wish(page).locator('p')).toHaveText(NOT.replace('downdraft', 'published'));
  // and one let go where it was asked for last is gone from both
  await wish(page).getByRole('button', { name: 'Leave it as it is' }).tap();
  await expect(wish(page)).toHaveCount(0);
  await other.reload();
  await expect(other.locator('#notes-list .hoard-tree-name').first()).toBeVisible();
  await expect(wish(other)).toHaveCount(0);
});
