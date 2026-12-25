// What the scripted histories of the open window are made of: the chapters a window has, a split at
// the last paragraph, and a word planted as a fault would.
import assert from 'node:assert/strict';
import { chapterPath } from './books.ts';
import { wordsIn } from './oracle.ts';
import { played, type Script } from './play.ts';
import { changeOn, detail, fileOf, readText, writeText, type Run } from './run.ts';
import { chaptersIn, split, type Win } from './window.ts';
import type { Device } from './world.ts';

export const pages = (w: Win) => chaptersIn(w).map((id) => chapterPath(w.book, id));
export const adds = async (run: Run, d: Device, p: string) =>
  detail(run, `${d.name}: ${await changeOn(run, d, p, (before, mint) => ({ name: 'new paragraph', after: `${before}<p>${mint()}</p>` }))} in ${p}`);
export const last = (w: Win) => chaptersIn(w).at(-1)!;
/** The last paragraph goes to a chapter of its own. */
export function cutAtEnd(w: Win, id: string): [string, string] {
  const at = w.pages.get(id)!.lastIndexOf('<p>');
  assert.ok(at > 0);
  return [w.pages.get(id)!.slice(0, at), w.pages.get(id)!.slice(at)];
}
export const splitAt = (w: Win, id: string) => split(w, id, cutAtEnd(w, id));
export const splits = (w: Win) => splitAt(w, last(w));
/** Puts a word on the page `p` once more, as a fault would: no writer did it. */
export async function plants(run: Run, p: string, word: string): Promise<void> {
  const { A } = run.world.devices;
  await A.sync.write([''], () => writeText(fileOf(A, p), `${readText(fileOf(A, p))!}<p>${word}</p>`));
  detail(run, `${word} is planted in ${p}`);
}
/** A word of the chapter the split takes, and one of the chapter above it. */
export const wordOf = (w: Win, which: number) => wordsIn(w.pages.get(chaptersIn(w).at(which)!)!).at(-1)!;
/** Plays a script in which one word is planted, and nothing but that fails. */
export const doubled = async (word: () => string, script: Script) => {
  const out = await played(script, null);
  assert.deepEqual(out.classes, ['Doubled-Words'], out.said);
  assert.match(out.said, new RegExp(`Doubled-Words step \\d+: ${word()} `), 'the planted word is the one told of');
  return out;
};
