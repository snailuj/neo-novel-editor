// A step in which the devices' writing meets in one list: an entry deleted from Darlings forever on
// one while the other puts one in.
import { wordsIn } from './oracle.ts';
import { detail, say, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { restWithBook, tick, twoDevices, type BookId } from './steps-list.ts';
import { addDarling } from './steps-tries.ts';
import { opened } from './steps-undo.ts';
import { keyOfEntry } from './window-sides.ts';
import { reopen, throwAway } from './window.ts';
import type { Device } from './world.ts';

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
