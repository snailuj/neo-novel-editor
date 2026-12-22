// The steps about a call sent a second time because its answer was lost, when what the first one
// did has been undone meanwhile, or when what the device wrote down about it is not enough.
import fs from 'node:fs';
import path from 'node:path';
import type { ListTallies } from './list-tallies.ts';
import { wordsIn } from './oracle.ts';
import { changeOn, crash, detail, fileOf, readText, say, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { deleteChapter, restoreChapter, restWithBook, sharedBook, tick, tickLosing, twoDevices, type BookId } from './steps-list.ts';
import { stepWords } from './steps-words.ts';
import { closeWindow } from './window.ts';
import type { Device } from './world.ts';

export interface RepeatStep {
  kind?: keyof typeof KINDS;
  /** The device whose answer is lost. */
  d?: Device;
  book?: BookId;
  /** For a chapter restored: both apps are closed by the end, so no window looks at what is left. */
  closes?: boolean;
  /** False leaves the fault out, and nothing else. */
  fails?: boolean;
}
interface Meeting { d: Device; other: Device; book: BookId; o: RepeatStep; fails: boolean }

const PAGE = 'wiki/Harbour.html';
const adds = (run: Run, d: Device, p: string) =>
  changeOn(run, d, p, (before, mint) => ({ name: 'new paragraph', after: `${before ?? ''}<p>${mint()}</p>` })).then((said) => detail(run, `${d.name}: ${said} in ${p}`));

/** A delete lands and its answer is lost; the other device puts the same words back; the delete goes again. */
async function deleteAgain(run: Run, { d, other, fails }: Meeting): Promise<boolean> {
  await adds(run, d, PAGE);
  await rest(run);
  const text = readText(fileOf(d, PAGE))!;
  await changeOn(run, d, PAGE, () => ({ name: 'delete file', after: null }));
  detail(run, `${d.name} deletes ${PAGE}`);
  const lost = !fails || await tickLosing(run, d, 'drop-after', 'remove', PAGE, run.rng.chance(0.5));
  if (!fails) await tick(run, d);
  await tick(run, other);
  const gone = readText(fileOf(other, PAGE)) === null;
  await changeOn(run, other, PAGE, () => ({ name: 'put back', after: text, back: true }));
  detail(run, `${other.name} puts it back as it was`);
  await tick(run, other);
  await tick(run, d);
  return lost && gone;
}

/** The server was one with save ids, and is now one from before them, when words are put back before a resend. */
async function idsForgotten(run: Run, { d, fails }: Meeting): Promise<boolean> {
  await adds(run, d, PAGE);
  await rest(run);
  detail(run, fails ? 'the server is replaced by one that hears no save ids' : 'the server stays as it is');
  run.world.hearIds(!fails);
  const before = run.events.putBacksBeforeResend;
  try {
    await stepWords(run, { kind: 'beforeResend', d, path: PAGE });
    // once: a server with ids again would hide what the device still believes
    await settle(run);
  } finally { run.world.hearIds(true); }
  return run.events.putBacksBeforeResend > before;
}

/** The journal's lines on saves under way, as the version before the seq wrote them; how many there were. */
function dropSeqs(d: Device): number {
  const file = path.join(d.root, '.neo-sync', 'journal.jsonl');
  let changed = 0;
  const lines = fs.readFileSync(file, 'utf8').split('\n').map((raw) => {
    if (!raw.includes('"sending"')) return raw;
    const line = JSON.parse(raw) as { seq?: number };
    delete line.seq;
    changed += 1;
    return JSON.stringify(line);
  });
  fs.writeFileSync(file, lines.join('\n'));
  return changed;
}

/** A save is lost on its way, the device is upgraded from the version that wrote no seq, and it sends again to a server without ids. Nobody else has touched the file. */
async function upgradedSave(run: Run, { d, fails }: Meeting): Promise<boolean> {
  run.world.hearIds(false);
  try {
    await adds(run, d, PAGE);
    await rest(run);
    await adds(run, d, PAGE);
    const word = wordsIn(readText(fileOf(d, PAGE))!).at(-1)!;
    const lost = await tickLosing(run, d, 'drop-before', 'put', PAGE, false);
    const lines = fails ? dropSeqs(d) : 1;
    say(run, `${d.name} restarts${fails ? `, ${lines} saves in its journal with no seq, as the version before wrote them` : ''}`);
    crash(run, d);
    const clashes = d.sync.clashes().length;
    await tick(run, d);
    await tick(run, d);
    // a spare copy of the server's bytes may be kept, so long as the words go in
    const page = (await run.world.serverFiles()).get(PAGE)?.toString('utf8') ?? '';
    if (d.sync.clashes().length > clashes && !page.includes(word)) run.found.violations.push(`False-Clash step ${run.steps.length}: ${d.name}'s ${word} in ${PAGE} is called a clash, and nobody else has touched the file`);
    return lost && lines > 0;
  } finally { run.world.hearIds(true); }
}

/** Both delete a chapter, one unheard; the first puts it back and hears no answer; the second's delete goes; the first sends again. */
async function restoredTwice(run: Run, { d, other, book, o, fails }: Meeting): Promise<boolean> {
  const p = run.rng.pick(await sharedBook(run, d, book, 2));
  other.link.online = false;
  await deleteChapter(run, d, p);
  await deleteChapter(run, other, p);
  await tick(run, d);
  await restoreChapter(run, d, p, 'same');
  const lost = !fails || await tickLosing(run, d, 'drop-after', 'put', p, run.rng.chance(0.5));
  if (!fails) await tick(run, d);
  await tick(run, other);
  const gone = !(await run.world.serverFiles()).has(p);
  detail(run, `${p} is ${gone ? 'gone from' : 'on'} the server`);
  await tick(run, d);
  if (o.closes ?? run.rng.chance(0.5)) { closeWindow(run, d, book); closeWindow(run, other, book); detail(run, 'both close the book'); }
  return lost && gone;
}

const KINDS = { deleteAgain, idsForgotten, upgradedSave, restoredTwice };
const TALLY: Record<keyof typeof KINDS, keyof ListTallies> = {
  deleteAgain: 'deletesAgain', idsForgotten: 'idsForgotten', upgradedSave: 'upgradedSaves', restoredTwice: 'restoredTwice',
};

export async function stepRepeat(run: Run, o: RepeatStep = {}): Promise<void> {
  const kind = o.kind ?? run.rng.weighted({ deleteAgain: 35, idsForgotten: 20, upgradedSave: 15, restoredTwice: 30 });
  const [d, other] = twoDevices(run, o.d);
  const book = o.book ?? run.rng.pick(['book-a', 'book-b'] as const);
  await endStuck(run);
  say(run, `${kind}, ${d.name} first`);
  if (!await restWithBook(run, d, book)) return;
  if (await KINDS[kind](run, { d, other, book, o, fails: o.fails ?? true })) run.events[TALLY[kind]] += 1;
  await settle(run);
}
