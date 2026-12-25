// Two steps in which the devices' writing meets in one place: a footnote on one and typing in the
// same chapter on the other, whose window has not looked; and an entry deleted from Darlings
// forever on one while the other puts one in.
import { withNewNote, wordedAnew, type Noted } from './footnotes.ts';
import { wordsIn } from './oracle.ts';
import { detail, mintFor, say, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { restWithBook, tick, twoDevices, type BookId } from './steps-list.ts';
import { typesAhead } from './steps-trouble.ts';
import { addDarling } from './steps-tries.ts';
import { opened, types } from './steps-undo.ts';
import { keyOfEntry } from './window-sides.ts';
import { look, pageOf, reopen, throwAway, typeIn, type Win } from './window.ts';
import type { Device } from './world.ts';

const lastOf = (w: Win) => w.meta.chapterOrder.at(-1)!;

/** The writer puts a word in a footnote of the chapter: a new one, or the first there is. */
async function notes(w: Win, id: string, how: Noted['how']): Promise<void> {
  const [page, word] = [pageOf(w, id), mintFor(w.run, w.d.name)()];
  const html = how === 'new' ? withNewNote(page, word) : wordedAnew(page, `${page}<p>${word}</p>`, word)!;
  detail(w.run, `${w.d.name} puts ${word} in a footnote of ${id}, ${how}`);
  await typeIn(w, id, html);
}

export interface FootnoteStep {
  /** The device that types; the other makes the footnote. */
  d?: Device;
  book?: BookId;
  how?: Noted['how'];
  /** The words typed are not saved yet when the window looks at the disk; else they are saved before it looks. */
  ahead?: boolean;
}

/** One device puts words in a footnote, and nothing else; the other has them on its disk when it types in the chapter as its window shows it. */
export async function stepFootnote(run: Run, o: FootnoteStep = {}): Promise<void> {
  const [d, other] = twoDevices(run, o.d);
  const book = o.book ?? run.rng.pick(['book-a', 'book-b'] as const);
  const how = o.how ?? run.rng.pick(['new', 'worded anew'] as const);
  await endStuck(run);
  say(run, `a footnote of ${other.name}'s in ${book}, ${how}, meets what ${d.name} types`);
  if (!await restWithBook(run, d, book)) return;
  await opened(run, d, book);
  const theirs = reopen(run, other, book)!;
  const id = lastOf(theirs);
  if (how === 'worded anew') { await notes(theirs, id, 'new'); await rest(run); }
  const w = reopen(run, d, book)!;
  await notes(theirs, id, how);
  await tick(run, other);
  await tick(run, d);
  if (o.ahead ?? run.rng.chance(0.4)) { typesAhead(w, id); await look(w); } else await types(w, id);
  await settle(run);
}

export interface ThrowStep {
  /** The device that deletes the entry; the other puts one in. */
  d?: Device;
  book?: BookId;
  first?: 'delete' | 'add';
}

/** Each device changes Darlings unheard, and the second to send is refused as stale. */
export async function stepThrow(run: Run, o: ThrowStep = {}): Promise<void> {
  const [d, other] = twoDevices(run, o.d);
  const book = o.book ?? run.rng.pick(['book-a', 'book-b'] as const);
  await endStuck(run);
  say(run, `${d.name} deletes an entry from Darlings of ${book} forever while ${other.name} puts one in`);
  if (!await restWithBook(run, d, book)) return;
  await addDarling(await opened(run, d, book));
  await rest(run);
  const [w, theirs] = [reopen(run, d, book)!, reopen(run, other, book)!];
  const entry = run.rng.pick(w.sides.darlings.now);
  detail(run, `${d.name} deletes ${wordsIn(JSON.stringify(entry)).join()}`);
  await throwAway(w, keyOfEntry(entry));
  await addDarling(theirs);
  const inTurn = (o.first ?? run.rng.pick(['delete', 'add'] as const)) === 'delete' ? [d, other] : [other, d];
  await tick(run, inTurn[0]);
  const { stale } = run.world.tally;
  await tick(run, inTurn[1]);
  if (run.world.tally.stale > stale) run.events.throwsMeetAdds += 1;
  await settle(run);
}
