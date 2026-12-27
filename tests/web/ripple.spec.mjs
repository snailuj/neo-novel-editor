// Rule: on a phone, with no book open, the writer can see which notes have the librarian's
// suggestions and what Ripple proposes, rule on each, and run Ripple; a ruling is in the note's file
// whatever the connection did, and the way back leads to where the note was opened from.
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { note, vault } from './support.mjs';

/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.PHONE_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `ripple-${name}.png`) }); };

const HARBOUR = 'lore/Lamp Harbour.html';
const FERRY = 'lore/Ferry.html';
const RULINGS = '.neo/ripple/rulings.jsonl';
const ECHO = 'When you are unsure, say nothing about the page: the writer would rather miss a ripple than undo a wrong one.';
let v;
test.beforeEach(async () => {
  v = await vault({
    [HARBOUR]: note('Lamp Harbour', '<p>The harbour wall is made of timber.</p>'),
    [FERRY]: note('Ferry', '<p>The ferry is {author="Crispus" date="2026-12-01"~~red~&gt;blue~~}.</p>\n<p>It is {author="Crispus" date="2026-12-01"++very ++}slow.</p>'),
  });
});
test.afterEach(async () => { await v?.close(); });

const foot = (page, name) => page.locator('#notes-foot').getByRole('button', { name, exact: true });
const section = (page) => page.locator('#notes-section');
const said = (page) => section(page).locator('.hoard-status').first();
const card = (page) => section(page).locator('.hoard-ripple-card');
const body = (page) => page.locator('#notes-page .hoard-col-inner');
const run = (page) => section(page).getByRole('button', { name: 'Run Ripple' }).tap();
const rulings = () => v.read(RULINGS).trim().split('\n').map((line) => JSON.parse(line));

async function ripple(page) {
  await expect(page.locator('#notes-list .hoard-tree-name').first()).toBeVisible();
  await foot(page, 'Ripple').tap();
  await expect(section(page)).toBeVisible();
}

/** Ripple watches, a note comes in, and the judge proposes one change for it. */
async function proposal(page) {
  await run(page);
  await expect(said(page)).toContainText('watching the library');
  v.write('lore/Long Storm.html', note('Long Storm', '<p>The long storm broke the <a href="Lamp Harbour.html">Lamp Harbour</a> wall. After the storm the harbour wall was rebuilt in stone.</p>'));
  v.git('add', 'lore');
  v.git('commit', '-qm', 'A storm');
  await run(page);
  await expect(section(page).locator('.hoard-ripple-jobs li')).toHaveText(['Long Storm']);
  const { id } = rulings().findLast((line) => line.type === 'job');
  v.write(`.neo/ripple/inbox/${id}.jsonl`, [
    { kind: 'preflight', model: 'a-model-1', brief_sha256: createHash('sha256').update(v.read('.neo/ripple/brief.md')).digest('hex'), echo: ECHO },
    { kind: 'claim', target: 'Lamp Harbour', anchor: 'made of timber', text: 'rebuilt in stone', reason: 'The storm brought the wall down.', quote: 'the harbour wall was rebuilt in stone' },
  ].map((line) => JSON.stringify(line)).join('\n'));
  await run(page);
  await expect(card(page)).toHaveCount(1);
}

test('a note with suggestions is found, opened at them and ruled on, and the way back leads to the list of them', async () => {
  const { page, errors } = await v.phone();
  await ripple(page);
  const row = section(page).getByRole('button', { name: /^Ferry, 2 suggestions/ });
  await expect(row).toBeVisible();
  await shot(page, 'suggestions');
  await row.tap();
  await expect(body(page)).toContainText('The ferry is');
  await expect(section(page)).toBeHidden();
  await shot(page, 'note');
  await page.getByRole('button', { name: /^Accept/ }).first().tap();
  await expect.poll(() => v.read(FERRY)).toContain('<p>The ferry is blue.</p>');
  await page.locator('#notes-all').tap();
  await expect(section(page)).toBeVisible();
  await expect(section(page).getByRole('button', { name: /^Ferry, 1 suggestion,/ })).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('#notes-section').contains(document.activeElement))).toBe(true);
  // Back goes to the notes before it leaves the page
  await page.goBack();
  await expect(section(page)).toBeHidden();
  await expect(page.locator('#notes-list')).toBeVisible();
  await expect(foot(page, 'Notes')).toHaveAttribute('aria-current', 'page');
  expect(errors).toEqual([]);
});

test('Ripple runs on the server, and its proposal for a note of the writer\'s waits there as a suggestion to accept', async () => {
  const { page, errors } = await v.phone();
  await ripple(page);
  await proposal(page);
  await shot(page, 'proposal');
  // no hover on a phone: what a card can do is in sight, and big enough to press
  for (const name of ['Apply', 'Reject', 'Later']) {
    const button = card(page).getByRole('button', { name });
    const box = await button.boundingBox();
    expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(44);
    expect(await button.evaluate((el) => getComputedStyle(el.parentElement).opacity), name).toBe('1');
  }
  await card(page).getByRole('button', { name: 'Apply' }).tap();
  await expect(said(page)).toContainText('waits on Lamp Harbour as a suggestion');
  await expect(card(page)).toHaveCount(0);
  await foot(page, 'Notes').tap();
  await page.locator('#notes-list .hoard-tree-name[data-key=lore]').tap();
  await page.locator(`#notes-list .hoard-tree-name[data-key="${HARBOUR}"]`).tap();
  await page.getByRole('button', { name: /^Accept/ }).first().tap();
  await expect.poll(() => v.read(HARBOUR)).toContain('<p>The harbour wall is rebuilt in stone.</p>');
  expect(errors).toEqual([]);
});

test('a ruling whose answer is lost is made once, and a run is heard of though the connection went during it', async () => {
  const { page } = await v.phone();
  await ripple(page);
  await proposal(page);
  let dropped = 0;
  await page.route('**/v1/ops/ripple.decide', async (route) => {
    await route.fetch();
    if (!dropped++) return route.abort('connectionreset');
    return route.continue();
  });
  await card(page).getByRole('button', { name: 'Reject' }).tap();
  await expect(card(page).getByRole('button', { name: 'Apply' })).toHaveAttribute('aria-disabled', 'true');
  await expect(card(page)).toHaveCount(0, { timeout: 15_000 });
  await expect(section(page).locator('.hoard-alert').first()).toHaveText('');
  expect(rulings().filter((line) => line.type === 'proposal' && line.status === 'rejected')).toHaveLength(1);
  expect(v.read(HARBOUR)).toContain('made of timber');

  let looks = 0;
  await page.route('**/v1/ops/jobs/*', (route) => (++looks < 3 ? route.abort('internetdisconnected') : route.continue()));
  await run(page);
  await expect(said(page)).toContainText('Ripple is running');
  await expect(said(page)).toContainText('Nothing new for ripple.', { timeout: 15_000 });
  expect(looks).toBeGreaterThanOrEqual(3);
});

test('the section goes back beside the book, and Show in the list shows the list', async () => {
  const { page, errors } = await v.phone();
  await ripple(page);
  await section(page).getByRole('button', { name: /^Ferry/ }).tap();
  await expect(body(page)).toBeVisible();
  await page.evaluate(() => window.NeoNotes.showList());
  await expect(page.locator('#notes-list')).toBeVisible();
  await expect(section(page)).toBeHidden();
  const order = () => page.locator('#side-pane .plugin-side').evaluateAll((all) => all.map((el) => el.dataset.pane));
  const before = await order();
  expect(before).toContain('ripple');
  await foot(page, 'Ripple').tap();
  expect(await order()).not.toContain('ripple');
  await page.locator('#places [data-place=books]').tap();
  expect(await order()).toEqual(before);
  await page.locator('#fr-name').fill('Wren Ashby');
  await page.locator('.fr-choice[data-style=pantser]').tap();
  await page.locator('#fr-done').tap();
  await page.locator('#places [data-place=notes]').tap();
  await expect(page.locator('#notes-list')).toBeVisible();
  expect(errors).toEqual([]);
});
