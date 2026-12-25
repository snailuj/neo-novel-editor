// While one file is refused every other one has to be the same everywhere, but for what the engine
// keeps back on purpose: a chapter deleted on the server stays on a device whose own list of that
// book is still to be sent, as the list may name it (src/store/sync/engine.ts pullNow). Beside that
// one stands each chapter just outside it, put there as a fault would, which must be told of.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LATEST } from './lib/actions.ts';
import { chapterPath, parseBook } from './lib/books.ts';
import type { Files } from './lib/oracle.ts';
import { clean, fails, type Script } from './lib/play.ts';
import { detail, fileOf, readText, viaStore, writeText, type Run } from './lib/run.ts';
import { copyOf, settle } from './lib/settle.ts';
import { deleteChapter, sharedBook, tick } from './lib/steps-list.ts';
import { othersSynced } from './lib/steps-walls.ts';
import { runHistory } from './sync-history.ts';

const limit = { timeout: 120_000 };
const LIST = 'book-a/book.json';
const COVER = 'book-a/cover.png';

interface Refused {
  path: string;
  /** What a fault does once the devices have met, to the disks or to the copy taken when the wall went up. */
  fault?(run: Run, at: { gone: string; text: string; before: Files }): void;
}
/** Sends of `path` from A are refused, and B deletes a chapter both have; A pulls that. */
const deletedBehindAWall = ({ path, fault }: Refused): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have two books');
  await sharedBook(run, B, 'book-b', 2);
  const gone = (await sharedBook(run, A, 'book-a', 3)).at(-1)!;
  const text = readText(fileOf(A, gone))!;
  const before = copyOf(A);
  A.link.wall = { path, answer: () => ({ status: 413, body: '<h1>413 Request Entity Too Large</h1>' }) };
  detail(run, `${path} from A is refused from now on`);
  if (path === LIST) await viaStore(run, A, path); else await A.sync.write([''], () => writeText(fileOf(A, path), 'cover'));
  await deleteChapter(run, B, gone);
  for (const d of [B, A, B, A]) await tick(run, d);
  assert.ok(run.world.tally.walled > 0, 'it was refused');
  assert.ok(!(await run.world.serverFiles()).has(gone), 'the server has let the chapter go');
  if (path === LIST) {
    assert.ok(parseBook(readText(fileOf(A, LIST)))!.chapterOrder.some((id) => chapterPath('book-a', id) === gone), 'A\'s own list names it');
    assert.equal(readText(fileOf(A, gone)), text, 'and A has kept its file');
  }
  fault?.(run, { gone, text, before });
  await othersSynced(run, path, A, before);
  if (fault) return;
  A.link.wall = null;
  await settle(run);
};

test('a chapter deleted on the other device waits on the one whose list of that book is refused, and goes once the list is through', limit, () =>
  clean(deletedBehindAWall({ path: LIST }), null));
test('twin: with another file refused the delete does not wait', limit, () => clean(deletedBehindAWall({ path: COVER }), null));

const faults: Record<string, Refused> = {
  'is on the device though another file is refused': { path: COVER, fault: (run, { gone, text }) => writeText(fileOf(run.world.devices.A, gone), text) },
  'is on the other device, whose list names it': { path: LIST, fault: (run, { gone, text }) => {
    const { A, B } = run.world.devices;
    writeText(fileOf(B, gone), text);
    writeText(fileOf(B, LIST), readText(fileOf(A, LIST)));
  } },
  'is in another book, under the id of one that is held': { path: LIST, fault: (run, { gone, text, before }) => {
    const p = gone.replace('book-a', 'book-b');
    writeText(fileOf(run.world.devices.A, p), text);
    before.set(p, Buffer.from(text));
  } },
  'is in no list': { path: LIST, fault: (run, { text, before }) => {
    const p = chapterPath('book-a', 'cPlanted');
    writeText(fileOf(run.world.devices.A, p), text);
    before.set(p, Buffer.from(text));
  } },
  'has changed since': { path: LIST, fault: (run, { gone, text }) => writeText(fileOf(run.world.devices.A, gone), `${text}<p>more</p>`) },
  'was not there when the refusals began': { path: LIST, fault: (_run, { gone, before }) => { before.delete(gone); } },
};
for (const [why, o] of Object.entries(faults)) {
  test(`Blocked-By-One-File: a chapter the server lacks that ${why}`, limit, () => fails(['Blocked-By-One-File'], deletedBehindAWall(o), null));
}
test('Blocked-By-One-File: a chapter the server has and the device lacks, though its list names it and is refused', limit, () =>
  fails(['Blocked-By-One-File'], deletedBehindAWall({ path: LIST, fault: (run) => {
    const { A } = run.world.devices;
    writeText(fileOf(A, chapterPath('book-a', parseBook(readText(fileOf(A, LIST)))!.chapterOrder[0])), null);
  } }), null));

// was Blocked-By-One-File; played as before the latest kinds of step came, by which it was found
test('seed 701014 ends clean', limit, async () => { const { violations } = await runHistory(701014, { without: LATEST }); assert.deepEqual(violations, []); });
