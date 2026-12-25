// The entries the devices put in Darlings, each by an action of its own. Two devices that send the
// same passage leave an entry each, as nothing merges two entries into one: the words may then stand
// once more, for as long as both entries do. An entry that goes takes that with it, so a passage
// sent, taken back and sent again is allowed no more than one sent once.
import { copyWords, spendCopy, wordsIn, type Ledger } from './oracle.ts';

interface Holding { who: string; words: string[]; /** How many more of each word were allowed when it went in. */ allowed: Map<string, number> }
/** By the entry's key. */
export type Aside = Map<string, Holding>;

/** An entry of `who` goes in. `there`: the words its own list has beside it. */
export function putAside(ledger: Ledger, aside: Aside, who: string, { key, html }: { key: string; html: string }, there: ReadonlySet<string>): void {
  const words = wordsIn(html);
  const theirs = new Set([...aside.values()].filter((one) => one.who !== who).flatMap((one) => one.words));
  const allowed = new Map<string, number>();
  for (const x of words) if (there.has(x) || theirs.has(x)) allowed.set(x, (allowed.get(x) ?? 0) + 1);
  for (const [x, n] of allowed) copyWords(ledger, Array<string>(n).fill(x));
  aside.set(key, { who, words, allowed });
}

/** The entry is out of the list on a disk: what stood once more for it, or beside it, may no longer. */
export function outOfDarlings(ledger: Ledger, aside: Aside, key: string): void {
  const was = aside.get(key);
  if (!was) return;
  aside.delete(key);
  for (const x of new Set(was.words)) {
    const one = was.allowed.has(x) ? was : [...aside.values()].find(({ allowed }) => allowed.has(x));
    if (!one) continue;
    spendCopy(ledger, x, one.allowed.get(x)!);
    one.allowed.delete(x);
  }
}
