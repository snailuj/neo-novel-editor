import { test, expect } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { launchProfile, seedBook } from '../support/electron-profile.mjs';

// The sync mark (app/sync-mark.js; port-plan/plans/sync-state-design.md). A test run's
// server is http://127.0.0.1:9 (scripts/isolate-test-app.js), where nothing answers, so
// the app is Offline. Rules: the mark is the last thing in the bottom bar; it opens a
// popover from the keyboard with the focus inside, Escape and a second press close it;
// Try now is one request however often it is pressed; a kept-aside row raises the badge,
// its kept copy opens read-only and marks it seen, and Mark as new brings the badge back.

const axeSource = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

const face = (page) => page.evaluate(() => document.querySelector('#sync-mark').dataset.face);
const active = (page) => page.evaluate(() => {
  const el = document.activeElement;
  return { id: el.id, inPop: !!el.closest('#sync-pop'), dialog: !!el.closest('.sync-kept') };
});
const popOpen = (page) => page.evaluate(() => !document.querySelector('#sync-pop').hidden);

async function axe(page) {
  await page.evaluate(axeSource);
  return page.evaluate(async () => {
    const res = await window.axe.run({ include: [['#sync-pop'], ['#sync-mark']] });
    return res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  });
}

test('the mark shows Offline last in the bar, opens and closes from the keyboard, and tries once', async () => {
  const fixture = await launchProfile();
  try {
    const { app, page } = fixture;
    await seedBook(page);
    await expect.poll(() => face(page), { timeout: 20_000 }).toBe('offline');
    const mark = page.locator('#sync-mark');
    expect(await page.evaluate(() => document.querySelector('#counters').lastElementChild.id)).toBe('sync-mark');
    await expect(mark).toHaveAttribute('aria-label', /^Sync: offline\./);
    await expect(mark).toHaveAttribute('aria-expanded', 'false');

    // Enter opens it, the focus goes into it, Escape closes it and gives the focus back
    await mark.focus();
    await page.keyboard.press('Enter');
    await expect(mark).toHaveAttribute('aria-expanded', 'true');
    expect(await active(page)).toMatchObject({ id: 'syp-title', inPop: true });
    await expect(page.locator('#sync-pop')).toHaveAccessibleName('Offline');
    expect(await axe(page)).toEqual([]);
    await page.keyboard.press('Escape');
    expect(await popOpen(page)).toBe(false);
    expect(await active(page)).toMatchObject({ id: 'sync-mark' });
    await expect(mark).toHaveAttribute('aria-expanded', 'false');

    // the second press of the mark closes it
    await mark.click();
    expect(await popOpen(page)).toBe(true);
    await mark.click();
    expect(await popOpen(page)).toBe(false);

    // Try now: one request however often it is pressed while one is on its way
    await app.evaluate(({ ipcMain }) => {
      globalThis.syncTries = 0;
      ipcMain.removeHandler('sync:try-now');
      ipcMain.handle('sync:try-now', async () => {
        globalThis.syncTries += 1;
        await new Promise((resolve) => setTimeout(resolve, 4000));
        return { ok: false, reason: 'network' };
      });
    });
    await mark.click();
    const tryNow = page.locator('#sync-pop button[data-act="try"]');
    await tryNow.dblclick();
    await expect(tryNow).toHaveAttribute('aria-disabled', 'true');
    await expect(tryNow).toHaveText('Trying…');
    await tryNow.press('Enter');
    expect(await app.evaluate(() => globalThis.syncTries)).toBe(1);
    await expect(page.locator('#sync-pop [role="alert"]')).toHaveText(/^Still can’t reach 127\.0\.0\.1:9\./, { timeout: 10_000 });
    expect(await app.evaluate(() => globalThis.syncTries)).toBe(1);
    await expect(tryNow).not.toHaveAttribute('aria-disabled', 'true');
    expect(await axe(page)).toEqual([]);
  } finally {
    await fixture.close();
  }
});

test('a kept-aside row raises the badge, opens read-only, is marked seen, and Mark as new brings it back', async () => {
  // a first run makes the library and the book; the clash is written while NEO is closed
  const first = await launchProfile();
  const bookId = await seedBook(first.page, '<p>The server’s words.</p>');
  await first.close({ remove: false });
  const library = path.join(first.profile, 'documents', 'NEO Library');
  const at = new Date(Date.now() - 20 * 60_000).toISOString();
  const chapter = `${bookId}/chapters/chapter-synthetic.html`;
  const kept = `.neo-sync/clashes/${at.replace(/[:.]/g, '-')}/${chapter}`;
  await mkdir(path.dirname(path.join(library, kept)), { recursive: true });
  // nothing in a kept copy runs or loads: the script and the image must not survive
  await writeFile(path.join(library, kept), '<p>Your words, kept aside.</p><script>window.keptRan = true</script><p><img src="x" onerror="window.keptRan = true">Second line.</p>');
  await writeFile(path.join(library, '.neo-sync', 'clashes.jsonl'), JSON.stringify({ at, path: chapter, kind: 'stale', code: 'both changed 1', version: 'v2', kept }) + '\n');

  const fixture = await launchProfile(first.profile);
  try {
    const { page } = fixture;
    await page.evaluate((id) => openBook(id), bookId);
    const mark = page.locator('#sync-mark');
    const badge = mark.locator('.sm-badge');
    await expect(badge).toBeVisible({ timeout: 20_000 });
    await expect(badge).toHaveAttribute('data-n', '1');
    await expect(mark).toHaveAttribute('aria-label', /1 needs a look\.$/);

    await mark.click();
    const show = page.locator('#sync-pop button[data-act="show"]');
    await expect(show).toHaveAccessibleName('Show your version of Chapter 1');
    expect(await axe(page)).toEqual([]);
    await show.focus();
    await page.keyboard.press('Enter');

    const dialog = page.locator('.sync-kept');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('h2')).toHaveText('Your version of Chapter 1');
    await expect(dialog.locator('.sk-text')).toContainText('Your words, kept aside.');
    expect(await dialog.locator('script, img, [contenteditable], [onerror]').count()).toBe(0);
    expect(await page.evaluate(() => window.keptRan === true)).toBe(false);
    expect(await active(page)).toMatchObject({ dialog: true });
    await expect(badge).toBeHidden();

    // a second press opens no second copy: the dialog is modal, so Enter stays inside it
    expect(await page.locator('.sync-kept').count()).toBe(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(await popOpen(page)).toBe(true);
    const back = await page.evaluate(() => document.activeElement.dataset.key);
    expect(back).toMatch(/^act:/);

    // the row is under Earlier now, with Mark as new
    const markNew = page.locator('#sync-pop button[data-act="new"]');
    await expect(markNew).toBeVisible();
    await markNew.click();
    await expect(badge).toBeVisible();
    await expect(badge).toHaveAttribute('data-n', '1');
    const seenFile = await readFile(path.join(library, '.neo-sync', 'seen.jsonl'), 'utf8');
    expect(seenFile.trim().split('\n').map((l) => Object.keys(JSON.parse(l))[0])).toEqual(['seen', 'unseen']);
    expect(await readFile(path.join(library, kept), 'utf8')).toContain('Your words, kept aside.');
  } finally {
    await fixture.close();
  }
});

test('what is only on this computer is a row that uploads once however often it is pressed', async () => {
  // the first connect is played by its result: the names of what stays, as the engine keeps them
  const first = await launchProfile();
  const bookId = await seedBook(first.page, '<p>Words only here.</p>');
  await first.close({ remove: false });
  const library = path.join(first.profile, 'documents', 'NEO Library');
  await mkdir(path.join(library, 'lore'), { recursive: true });
  const notes = ['Anvil', 'Bellows', 'Crucible', 'Dross', 'Ember', 'Flux'];
  for (const n of notes) await writeFile(path.join(library, 'lore', `${n}.html`), `<p>${n}</p>`);
  const stays = [`${bookId}/`, ...notes.map((n) => `lore/${n}.html`)];
  await writeFile(path.join(library, '.neo-sync', 'state.json'), JSON.stringify({ format: 1, epoch: null, seq: 0, files: {}, joined: true, stays }));

  const fixture = await launchProfile(first.profile);
  try {
    const { app, page } = fixture;
    await page.evaluate((id) => openBook(id), bookId);
    const mark = page.locator('#sync-mark');
    await expect(mark.locator('.sm-badge')).toHaveAttribute('data-n', '1', { timeout: 20_000 });
    await mark.focus();
    await page.keyboard.press('Enter');
    const row = page.locator('#sync-pop .syp-item');
    await expect(row.locator('.syp-item-title')).toHaveText('Only on this computer');
    await expect(row.locator('p')).toHaveText(/^Not on the server: 1 book and 6 notes\. /);
    await expect(row.locator('li')).toHaveCount(6);
    await expect(row.locator('li').last()).toHaveText('and 2 more');
    expect(await axe(page)).toEqual([]);

    // held up on its way, so the second press meets the first
    await app.evaluate(({ ipcMain }) => {
      const send = ipcMain._invokeHandlers.get('sync:upload');
      globalThis.uploads = 0;
      ipcMain.removeHandler('sync:upload');
      ipcMain.handle('sync:upload', async (...args) => {
        globalThis.uploads += 1;
        await new Promise((resolve) => setTimeout(resolve, 2000));
        return send(...args);
      });
    });
    const upload = row.locator('button[data-act="upload"]');
    await expect(upload).toHaveText('Upload them');
    await upload.focus();
    await page.keyboard.press('Enter');
    await expect(upload).toHaveAttribute('aria-disabled', 'true');
    await expect(upload).toHaveText('Uploading…');
    await expect(page.locator('#sync-pop [role="status"]')).toHaveText('Uploading…');
    await upload.dblclick({ force: true }); // aria-disabled: Playwright would wait for it
    await expect(row).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator('#sync-pop [role="status"]')).toHaveText('NEO sends them when it can reach the server.');
    expect(await app.evaluate(() => globalThis.uploads)).toBe(1);
    // the row took the focused button with it: the focus stays in the panel
    expect(await active(page)).toMatchObject({ inPop: true });
    await expect(mark.locator('.sm-badge')).toBeHidden();
    await expect(page.locator('#sync-pop .syp-sec').first()).toContainText('Chapter 1');
    expect(await axe(page)).toEqual([]);
  } finally {
    await fixture.close();
  }
});
