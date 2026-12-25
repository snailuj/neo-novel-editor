// Old-Copy-Outlives-A-Split-And-Delete, a clash over one chapter (limits.ts). One device splits the
// chapter, the server refuses what is left of it, and the device deletes it; the other, not having
// heard, lets the whole chapter go too, and gets it back, for the server's copy is newer than the
// one it let go. When the first one's delete lands, the other's list names the chapter, and its
// engine sends the old copy again, with the words that are in the new chapter by now. Every part is
// noted as it happens, and what stands twice is a known limit only when all of them did.
import fs from 'node:fs';
import path from 'node:path';
import { readText } from './books.ts';
import type { Gone } from './gone.ts';
import { hadHeard, knowsIfAsked, type Knew } from './heard.ts';
import { clash, type Act, type Copy, type Limits } from './limits.ts';
import { wordsIn } from './oracle.ts';

/** A delete of a chapter in a device's window, as things stood when its file went. */
export interface LetGo {
  /** Which change of all this was, and what the device had heard of the chapter. */
  turn: number; knew: Knew;
  /** The splits of it whose new chapter the device had, in its list or as a file. */
  shown: Act[];
  /** Its words are in Darlings. */
  aside: boolean;
  /** How often its engine had sent an old copy of this chapter again by then. */
  again: number;
}

interface Dev { name: string; root: string }
/** The engine's own line in its trace (src/store/sync/engine.ts deleteChapter), so far. */
function timesSentAgain({ root }: Dev, p: string): number {
  const said = `sync pull: ${p} was deleted on the server, but `;
  return (readText(path.join(root, '.neo-sync', 'sync.log')) ?? '').split('\n').filter((line) => line.includes(said) && line.endsWith('names it: sending it again')).length;
}

const splitsOf = (limits: Limits, p: string): Act[] => limits.acts.filter((act) => act.p === p && act.made !== undefined);
const shows = ({ order, text }: Copy, id: string): boolean => order.includes(id) || text(id) !== null;

/** The device's window is about to let the chapter's file go. Returns what to call once it has. */
export function lettingGo(limits: Limits, gone: Gone, p: string, d: Dev, { copy, aside }: { copy: Copy; aside: boolean }): () => void {
  const knew = knowsIfAsked(gone.heard, p, d.name);
  const shown = splitsOf(limits, p).filter((act) => shows(copy, act.made!));
  const one: LetGo = { turn: gone.heard.last.get(p)!.get(d.name)!, knew, shown, aside, again: timesSentAgain(d, p) };
  return () => {
    // a look on the way may have put the chapter back in the window, and its file stayed
    if (fs.existsSync(path.join(d.root, ...p.split('/')))) return;
    limits.letGo.set(p, new Map(limits.letGo.get(p)).set(d.name, one));
  };
}

/** The server, or something before it, answered no to this text of the chapter: is it what `who` left of it by a split? One whose save the disk refused goes up whole. */
export function refusedSend(limits: Limits, p: string, who: string, text: string): void {
  for (const act of splitsOf(limits, p)) if (act.by === who && !wordsIn(text).some((x) => act.went!.includes(x))) act.refused = true;
}

/** The server took this text of the chapter from the device. */
export function tookSend(limits: Limits, p: string, d: Dev, text: string): void {
  const mine = limits.letGo.get(p)?.get(d.name);
  if (!mine) return;
  for (const act of splitsOf(limits, p)) {
    const theirs = limits.letGo.get(p)!.get(act.by);
    if (act.by === d.name || !act.refused || !theirs || theirs.aside) continue;
    if (mine.shown.includes(act) || hadHeard(theirs.knew, d.name, mine.turn)) continue;
    if (timesSentAgain(d, p) > mine.again) clash(limits, 'Old-Copy-Outlives-A-Split-And-Delete', p, act.went!.filter((x) => wordsIn(text).includes(x)));
  }
}
