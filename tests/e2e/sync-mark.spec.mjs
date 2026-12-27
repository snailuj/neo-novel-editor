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
// its kept copy opens read-only and marks it seen, and Mark as new brings the badge back;
// and a snapshot that comes in while the writer types neither moves the focus nor splits
// the typing into more than the one step ⌘Z takes back.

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

test('sync changing while the writer types leaves the focus on the page and one undo step', async () => {
  const fixture = await launchProfile();
  try {
    const { app, page } = fixture;
    await seedBook(page, '<p>Mara counted the boats twice.</p>');
    await expect.poll(() => face(page), { timeout: 20_000 }).toBe('offline');
    // only this test's snapshots reach the window, so each face below is the one drawn
    await app.evaluate(({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      const send = wc.send.bind(wc);
      wc.send = (channel, ...args) => (channel === 'sync:changed' && !args[0].test ? undefined : send(channel, ...args));
    });
    const server = 'http://127.0.0.1:9';
    const row = { id: 'r1', kind: 'stale', path: 'other-book/chapters/c.html', at: new Date().toISOString(), seen: false };
    const snapshots = [
      { face: 'insync', state: { server, online: true, items: [] } },
      { face: 'waiting', state: { server, online: true, oldestPendingAt: new Date(Date.now() - 60_000).toISOString(), pendingPaths: ['a'], items: [row] } },
      { face: 'catchup', state: { server, online: true, resync: { running: true }, items: [row] } },
      { face: 'offline', state: { server, online: false, items: [] } }
    ];
    const body = page.locator('.chapter[data-id="chapter-synthetic"] .chapter-body');
    await page.evaluate(() => {
      const p = document.querySelector('.chapter[data-id="chapter-synthetic"] .chapter-body p');
      p.closest('.chapter-body').focus();
      getSelection().collapse(p.firstChild, p.firstChild.length);
    });
    await page.keyboard.type(' Then');
    for (const [i, { face: f, state }] of snapshots.entries()) {
      await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].webContents.send('sync:changed', s), { ...state, test: i + 1 });
      await expect.poll(() => face(page)).toBe(f);
      await page.keyboard.type(' x');
    }
    await expect(page.locator('#sync-mark .sm-badge')).toBeHidden();
    await expect(body).toBeFocused();
    await expect(body).toHaveText('Mara counted the boats twice. Then x x x x');
    await page.keyboard.press('Control+z');
    await expect(body).toHaveText('Mara counted the boats twice.');
  } finally {
    await fixture.close();
  }
});
