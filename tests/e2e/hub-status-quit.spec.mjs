import { expect, test } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { COLUMN, HUB, launchBook, openHub } from '../support/hub-book.mjs';
import { at, pick, said, text, today, typeAfter } from '../support/hub-status.mjs';
import { RINGS, clean, filledVault, statusIn } from '../support/hub-tables.mjs';
import { answers, holding, onDisk } from '../support/notes-vault.mjs';
import { pressOnCard } from '../support/save-card.mjs';

// NEO closed midway through a change of status in a hub's table. Rules:
// - the piece's note is as it was, or has the new status, and no other byte of it differs;
// - every word typed in the hub is in its file once it is open again;
// - the hub's row may be one step behind its note, never ahead of it, and the librarian finds nothing to ask;
// - the row is changed as any other from then on, and one that is behind is brought up first.

const RING = 'Twelve iron rings';
const WORDS = 'The bells come later. Much later.';

for (const [when, how, wait, lands] of [
  ['before the note is written', { 'pages.edit': 'hold' }, 0, 'revising'],
  ['with the note written and its answer on the way', { 'pages.edit': 'made late' }, 0, 'revised'],
  ['at once', {}, 0, null],
  ['a moment after', {}, 15, null],
  ['as the hub is about to be saved', {}, 120, 'revised'],
]) {
  test(`NEO closed ${when}: the note and the hub are both whole, and no word is lost`, async () => {
    const notes = filledVault();
    const first = await launchBook({ notes });
    const { library, profile } = first;
    const file = (id) => onDisk(library, id);
    try {
      await openHub(first.page);
      await answers(first.app, how);
      await typeAfter(first.page, 'The bells come later.', ' Much later.');
      await pick(first.page, RING, 'revised');
      if (how['pages.edit']) await expect.poll(() => holding(first.app)).toBeGreaterThan(0);
      if (how['pages.edit'] === 'made late') await expect.poll(() => statusIn(file(RINGS))).toBe('revised');
      if (wait) await first.page.waitForTimeout(wait);
      await first.fixture.close({ remove: false });

      const changed = notes[RINGS].replace('"revising"', '"revised"').replace('2026-11-30', today());
      expect([notes[RINGS], changed]).toContain(file(RINGS));
      if (lands) expect(statusIn(file(RINGS))).toBe(lands);
      expect(file(HUB)).toMatch(/<\/body>\n$/);

      const { page, fixture } = await launchBook({ profile });
      try {
        await openHub(page);
        expect(await text(page)).toContain(WORDS);
        const keep = page.getByRole('button', { name: 'Keep what I typed' });
        // a save of the hub that was sent and did not land is asked about (note-edit.ts), with the words in sight
        if (how['pages.edit'] === 'hold') await pressOnCard(keep);
        await expect.poll(() => file(HUB)).toContain(WORDS);
        await expect(keep).toBeHidden();
        expect(await text(page)).toBe(file(HUB));
        const inNote = statusIn(file(RINGS));
        const inRow = new RegExp(`${RING}</a></td><td>([^<]*)</td>`).exec(file(HUB))[1];
        expect(inNote === 'revised' ? ['revising', 'revised'] : ['revising']).toContain(inRow);
        clean(library, notes);
        await pick(page, RING, 'published');
        if (inRow !== inNote) {
          await expect(said(page)).toContainText(`it was changed to ${inNote} somewhere else`);
          await at({ page, file }, RING, RINGS, inNote);
          await pick(page, RING, 'published');
        }
        await at({ page, file }, RING, RINGS, 'published');
        await expect(page.locator(COLUMN)).toContainText(WORDS);
      } finally {
        await fixture.close({ remove: false });
      }
    } finally {
      await rm(profile, { recursive: true, force: true });
    }
  });
}
