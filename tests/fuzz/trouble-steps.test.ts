// What goes wrong in one window: each kind of the step by itself reaches what it is there for,
// and its twin without the trouble ends clean.
import { test } from 'node:test';
import { clean, type Script } from './lib/play.ts';
import { stepTrouble, type TroubleStep } from './lib/steps-trouble.ts';

const limit = { timeout: 180_000 };
const trouble = (o: TroubleStep): Script => (run) => stepTrouble(run, { d: run.world.devices.A, book: 'book-a', undoes: false, typesOn: false, ...o });

test('a page both devices changed: the other version becomes the chapter after it', limit, async () => {
  for (const meets of [true, false]) await clean(trouble({ kind: 'bothChanged', meets }), 'pagesBothChanged');
});
test('a window closes over words the disk refuses, and they are kept in Unsaved', limit, async () => {
  for (const meets of [true, false]) await clean(trouble({ kind: 'closedOver', meets }), 'closedOverRefusals');
});
test('a chapter that cannot be read as the book opens is neither saved nor deleted, and loads at a later look', limit, async () => {
  for (const meets of [true, false]) await clean(trouble({ kind: 'heldAtOpen', meets, does: 'split' }), 'heldAtOpen');
});
test('a chapter that comes in while its file cannot be read is not saved over, and loads at a later look', limit, async () => {
  for (const meets of [true, false]) await clean(trouble({ kind: 'heldAtLook', meets }), 'heldAtLook');
});
test('an action meets a file the disk refuses, and the next flush finishes it', limit, async () => {
  for (const does of ['split', 'merge', 'delete', 'darlings'] as const) {
    for (const file of ['list', 'page'] as const) if (file === 'list' || does === 'merge') await clean(trouble({ kind: 'refusedSave', does, file }), 'refusedActions');
    await clean(trouble({ kind: 'refusedSave', does, file: 'list', meets: false }), 'refusedActions');
  }
});
test('an action is undone and done again', limit, async () => {
  for (const does of ['split', 'merge', 'delete', 'darlings'] as const) for (const meets of [true, false]) await clean(trouble({ kind: 'redone', does, meets }), 'redone');
});
