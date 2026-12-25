// The step about a chapter whose list comes and whose file does not: the other device sends the
// list, and then its line goes, or the file goes from its disk. This one pulls for more than ten
// minutes, after which the chapter is blank and open for writing. Then the file comes after all.
import fs from 'node:fs';
import { chapterPath } from './books.ts';
import { looksForLate, stuckNotHere } from './not-here.ts';
import { note, wordsIn } from './oracle.ts';
import { detail, fileOf, readText, say, type Run } from './run.ts';
import { settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { restWithBook, tick, twoDevices, type BookId } from './steps-list.ts';
import { opened, refuses, splits, types } from './steps-undo.ts';
import { addBlank, closeWindow, isLate, look, pathOf, reopen, type Win } from './window.ts';
import type { Device } from './world.ts';

const PAGE = '<html><body><h1>Not now</h1></body></html>';
const MINUTE_MS = 60_000;

export interface LateStep {
  /** The device that waits for the file. */
  d?: Device;
  book?: BookId;
  /** What becomes of the file: the other device is away and sends it later, or it is gone from that disk. */
  then?: 'comes' | 'lost';
  /** The writer types in the chapter once it is blank. */
  typed?: boolean;
}

/** The other device makes a chapter, and sends the list and all else but the chapter's file. */
async function sendsList(w: Win, lost: boolean): Promise<string> {
  const { run, d } = w;
  const made = lost ? await addBlank(w, w.meta.chapterOrder.length) : await splits(w, w.meta.chapterOrder.at(-1)!);
  await types(w, made);
  const p = pathOf(w, made);
  const status = run.rng.pick([403, 413, 503] as const);
  d.link.wall = { path: p, on: 'put', answer: () => ({ status, body: PAGE }) };
  try { await tick(run, d); } finally { d.link.wall = null; }
  detail(run, `${p} gets ${status}`);
  return made;
}

/** The file is gone from the disk, by nobody's hand, before any other device had it. Its words went with it. */
function losesFile(run: Run, d: Device, p: string): void {
  const file = fileOf(d, p);
  note(run.ledger, p, readText(file), null, d.name);
  fs.rmSync(file);
  run.events.filesLost += 1;
  detail(run, `${p} is lost from ${d.name}'s disk`);
}

/** Pulls that find no file, for more than ten minutes from the first of them, with a look now and then. */
async function waits(w: Win): Promise<void> {
  const { run, d } = w;
  for (let left = 11; left > 0;) {
    const minutes = Math.min(left, 1 + run.rng.int(6));
    run.world.passTime(minutes * MINUTE_MS);
    detail(run, `${minutes} minutes pass`);
    await tick(run, d);
    if (run.rng.chance(0.5)) await look(w);
    left -= minutes;
  }
}

/** The ten minutes go by, if the chapter is closed for want of its file, and it has to be open after them. True when it was closed. */
async function turnsBlank(w: Win, made: string): Promise<boolean> {
  const { run, d } = w;
  const waited = isLate(w, made);
  if (waited) await waits(w);
  await looksForLate(run, [d]);
  run.found.violations.push(...stuckNotHere(run, new Set(waited ? [`${d.name} ${pathOf(w, made)}`] : []), [d]));
  if (waited && w.meta.chapterOrder.includes(made) && !w.unloaded.has(made)) run.events.filesNeverCame += 1;
  return waited;
}

export async function stepLate(run: Run, o: LateStep = {}): Promise<void> {
  const [d, other] = twoDevices(run, o.d);
  const book = o.book ?? run.rng.pick(['book-a', 'book-b'] as const);
  const lost = (o.then ?? run.rng.weighted({ comes: 70, lost: 30 })) === 'lost';
  await endStuck(run);
  say(run, `${d.name} hears of a chapter of ${book} and not of its file, which ${lost ? 'is lost' : 'comes late'}`);
  if (!await restWithBook(run, d, book)) return;
  const theirs = await opened(run, other, book);
  const w = reopen(run, d, book)!;
  const made = await sendsList(theirs, lost);
  const p = chapterPath(book, made);
  if (lost) { closeWindow(run, other, book); losesFile(run, other, p); }
  other.link.online = false;
  detail(run, `${other.name} is away`);
  await tick(run, d);
  await look(w);
  const waited = await turnsBlank(w, made);
  // a chapter whose file is lost has one again only when somebody writes in it
  if ((lost || (o.typed ?? run.rng.chance(0.5))) && !await refuses(w, `type in ${made}`, [made])) await types(w, made);
  await tick(run, d);
  if (!lost) await comes(run, { d, other, p, waited });
  await settle(run);
}

/** The other device is back, and its file goes up; this one pulls it. */
async function comes(run: Run, { d, other, p, waited }: { d: Device; other: Device; p: string; waited: boolean }): Promise<void> {
  const theirs = wordsIn(readText(fileOf(other, p)) ?? '');
  await tick(run, other);
  await tick(run, d);
  const here = wordsIn(readText(fileOf(d, p)) ?? '');
  if (waited && theirs.some((x) => here.includes(x))) run.events.filesCameLate += 1;
}
