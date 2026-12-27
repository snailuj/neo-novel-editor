// What the tray makes of a text, and how it says things. Nothing here draws or asks.
import { linesOf, read } from './capture-page.ts';

const FEW = 6;
/** A title that stops on one of these looks cut off. */
const HANGING = /^(a|about|an|and|are|at|be|but|by|for|from|in|is|my|of|on|or|our|that|the|this|to|was|with)$/i;
/** What scribe writes into a photo's text, where the writer wrote nothing. */
const NOT_THEIRS = /^There is no writing (in this photo|on page \d+)\.$/;
const MARKS = /\[\?\]|\[illegible\]|\[no writing\]/gi;
/** A mark, with the word before it for `[?]`, which says that word may be wrong. */
const MARKED = /(?:[^\s[\]]+[ \t]?)?\[\?\]|\[illegible\]/gi;

/** The first few words of the first sentence that has any, or '' where the text has none. */
export function suggestTitle(text: string): string {
  const line = linesOf(text).filter((l) => !NOT_THEIRS.test(l)).map((l) => l.replace(MARKS, '')).find((l) => /[\p{L}\p{N}]/u.test(l));
  if (line === undefined) return '';
  const words = line.trim().split(/(?<=[.!?\u2026])\s/)[0]!.split(/\s+/).slice(0, FEW);
  while (words.length > 1 && HANGING.test(words.at(-1)!)) words.pop();
  const few = words.join(' ').replace(/[\s,;:.!?\u2026\u2013\u2014-]+$/, '');
  return read(few, false, new Date())?.title ?? '';
}

/** Where each word to check stands in the text. */
export const marksIn = (text: string): { from: number; to: number }[] =>
  [...text.matchAll(MARKED)].map((m) => ({ from: m.index, to: m.index + m[0].length }));

export const marksCount = (n: number) => (n === 0 ? 'Nothing left marked to check.' : `${n} ${n === 1 ? 'word' : 'words'} to check`);

export function lengthWords(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60];
  const parts = hours ? [[hours, 'hr'], [minutes, 'min']] : [[minutes, 'min'], [seconds % 60, 'sec']];
  return parts.filter(([n]) => n !== 0).map(([n, unit]) => `${n} ${unit}`).join(' ');
}

export function dayWords(iso: string, now: Date): string {
  const at = new Date(iso);
  const year = at.getFullYear() === now.getFullYear() ? undefined : 'numeric';
  const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year }).format(at);
  return `${day}, ${new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)}`;
}

/** An instant by this device's clock, to the minute, as `2026-12-24T22:07`. */
export function localTime(iso: string): string {
  const at = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** What was asked: a Keep, a setting aside, or a putting back. */
export type Ask = 'keep' | 'aside' | 'back';
const UNDONE: Record<Ask, [past: string, no: string]> = { keep: ['kept yet', 'Not kept'], aside: ['set aside', 'Not set aside'], back: ['put back', 'Not put back'] };
const SAFE = 'Your words are safe on this device.';

/** Why the server said no, the end of a sentence that starts "Not kept:", and what to do about a Keep. */
const REASONS: Record<string, [why: string, next: string]> = {
  store_unreachable: ['the server cannot get at the folder with your texts just now.', 'Check that its computer is awake, then press Keep again.'],
  busy: ['the server is busy with your notes (busy).', 'Press Keep again in a moment.'],
  rebase_in_progress: ['the server is busy with your notes (rebase_in_progress).', 'Press Keep again in a moment.'],
  '403 not_served': ['the server is not set up to keep notes in your inbox.', 'Add inbox to its --folders list, start it again and press Keep.'],
  '404 not_served': ['this page is not turned on at the server.', 'Start it with --scribe-store, then press Keep again.'],
  not_ready: ['this one has no text yet.', 'Wait for its text, then press Keep.'],
  not_found: ['the server no longer has this one.', 'Copy anything you need, then go back to the list.'],
  already_kept: ['it is already a note.', 'Open the note to change it.'],
  unreadable: ['the server cannot read its record of this one.', 'To save your words, copy them into a quick note.'],
  no_free_name: ['there are too many notes with this title.', 'Change the title and press Keep again.'],
  too_large: ['the text is too long for the server to take.', 'Cut some of it, then press Keep again.'],
};
/** What to do about a setting aside or putting back that was refused, where trying again is no help. */
const ASIDE_NEXT: Record<string, string> = { not_found: 'Go back to the list.', already_kept: REASONS.already_kept![1] };

/** Why it is not known whether the server did it, or null where it is known that it did not: no answer, one that did not arrive whole, or a fault part of the way. */
function unsure(status: number, code: string): string | null {
  if (status === 0) return 'No answer from the server';
  if (status < 300) return 'The answer from the server could not be read';
  return status >= 500 && !(code in REASONS) ? `The server had a fault (${code})` : null;
}

export const noteName = (path: string) => path.replace(/^inbox\/|\.html$/g, '');

/** What a Keep came to. `has`: which of this device's words the note was made from. */
export function keptAs(path: string, has: 'all' | 'later' | 'none'): string {
  const name = noteName(path);
  if (has === 'none') return `This was already kept as "${name}", made from another version. Your words here are not in that note. They are safe on this device, so copy anything you need.`;
  return `Kept in your inbox as "${name}".${has === 'later' ? ' What was typed since you pressed Keep is not in it. It is safe on this device, so copy anything you need.' : ''}`;
}

/** What did not happen and why. `status` 0: no answer came. */
export function notDone(what: Ask, status: number, code: string): string {
  const [past, no] = UNDONE[what];
  const keeping = what === 'keep';
  const unknown = unsure(status, code);
  if (unknown !== null) {
    const again = status < 300 ? 'Press Keep again' : 'Press Keep again in a moment';
    const next = keeping ? `${SAFE} ${again}: it will not make a second note.` : status === 0 ? 'Try again when it answers.' : 'Try again in a moment.';
    return `${unknown}, so it may not be ${past}. ${next}`;
  }
  const [why, next] = REASONS[`${status} ${code}`] ?? REASONS[code] ?? [`the server would not take it (${code}).`, 'Press Keep again, or copy your words into a quick note.'];
  return [`${no}: ${why}`, ...(keeping ? [SAFE, next] : [ASIDE_NEXT[code] ?? 'Try again in a moment.'])].join(' ');
}

/** The page shows the name, length and date itself, and counts the marks as they stand. */
const SAID_ALREADY = /^(Recording|Photo|Length|Date): |^Marked \[\?\]: /;
export const remarksShown = (remarks: readonly string[]) => remarks.filter((line) => !SAID_ALREADY.test(line)).map((line) => line.replace(/^- /, ''));

export function factsOf({ kind, lengthMs, date }: { kind: 'recording' | 'photo'; lengthMs: number | null; date: string }, now: Date): string {
  const what = kind === 'photo' ? 'Photo' : 'Recording';
  return `${lengthMs === null ? what : `${what}, ${lengthWords(lengthMs)}`} \u00b7 ${dayWords(date, now)}`;
}

/** Why there is no new list. `old`: an earlier one is still on the screen. */
export function listProblem({ status, code }: { status: number; code: string }, old: boolean): string {
  if (code === 'not_served') return 'This page is not turned on yet. To turn it on, start the Neohoard server with --scribe-store and the folder scribe works in. The phone guide says how.';
  if (old) return `${status === 0 ? 'No answer from the server' : 'The server cannot list your texts just now'}. This is what was here when it last answered.`;
  if (status === 0) return 'The server did not answer, so nothing can be shown yet. This page keeps trying.';
  if (code === 'store_unreachable') return 'The server cannot get at the folder with your texts just now. Check that its computer is awake and the folder is connected. This page keeps trying.';
  return `The server could not list your texts (${code}). This page keeps trying.`;
}
