// The rule for blocks one device moved, swapped or copied while another changed the same page:
// once the send has settled, the change is on the merged page, or proposed in a mark, or the
// offline page is kept aside. It reads bytes only, so nothing the server answered can excuse it.
// One thing asks nothing: a moved block the other device took out whole. Delete wins over a
// move, and no word of the mover's own goes with it.
import { wordBlocks } from './content.ts';
import { wordsIn } from './oracle.ts';

export interface MoveCase {
  path: string;
  /** The page both devices held, the offline device's version of it and the other's. */
  base: string; offline: string; other: string;
  /** The server's page after the settle. */
  merged: string;
  /** The `proposed` text of each mark the send added to the page's sidecar. */
  proposed: string[];
  /** The copies of this page the offline device keeps under .neo-sync/clashes/. */
  keptAside: string[];
  /** The words of each block moved, swapped or copied. */
  moved: string[][];
}

/** Where each word stands in a text, in reading order. */
function places(text: string): Map<string, number[]> {
  const out = new Map<string, number[]>();
  wordsIn(text).forEach((word, i) => out.set(word, [...out.get(word) ?? [], i]));
  return out;
}

type Places = Map<string, number[]>;
const spotsOf = (at: Places, block: string[]) => block.flatMap((word) => at.get(word) ?? []);
const firstOf = (at: Places, block: string[]) => Math.min(...spotsOf(at, block));

/** Whether some word of `x` stands before (`ahead`) or after some word of `y`. */
function ordered(at: Places, x: string[], y: string[], ahead: boolean): boolean {
  const xs = spotsOf(at, x);
  const ys = spotsOf(at, y);
  return ahead ? Math.min(...xs) < Math.max(...ys) : Math.max(...xs) > Math.min(...ys);
}

/** The blocks each thing wrong with `x` involves: `x` alone when its words are missing, else `x` and a block it did not get past. */
function faults(c: MoveCase, x: string[]): (string[] | null)[] {
  const [base, offline, other, merged] = [c.base, c.offline, c.other, c.merged].map(places);
  const count = (at: Places, word: string) => at.get(word)?.length ?? 0;
  const isCopy = x.some((w) => count(offline, w) > count(base, w));
  // a word the other device took out stands once less than offline had it
  const due = (w: string) => (isCopy ? count(offline, w) - (other.has(w) ? 0 : 1) : 1);
  if (!isCopy && !x.some((w) => other.has(w))) return [];
  if (x.some((w) => count(merged, w) < due(w))) return [null];
  if (isCopy) return [];
  const passed = wordBlocks(c.path, c.offline).filter((y) => !y.some((w) => x.includes(w)));
  return passed.filter((y) => {
    const ahead = firstOf(offline, x) < firstOf(offline, y);
    if (ahead === firstOf(base, x) < firstOf(base, y)) return false;
    return spotsOf(merged, y).length > 0 && !ordered(merged, x, y, ahead);
  });
}

/** The words of each moved block that is neither in place, proposed nor kept aside: empty when the rule holds. */
export function droppedMoves(c: MoveCase): string[] {
  if (c.keptAside.includes(c.offline)) return [];
  const proposed = new Set(c.proposed.flatMap(wordsIn));
  const carried = (block: string[]) => block.every((w) => proposed.has(w));
  return c.moved.flatMap((x) => faults(c, x)
    .filter((y) => !carried(x) && !(y && carried(y)))
    .map(() => x.join(' ')));
}
