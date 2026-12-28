// What a note says of its own saving: a word beside its title, and a card where the writer must
// know or choose something (save-card.ts). The sync mark in the app's corner says how the whole
// library stands with the server. This says only whether what is on the screen is in the note's
// file: on a computer the one there, in a phone's browser the server's. So "Saved" beside
// "Offline" in the corner is true twice over: it is in the file, and the file is yet to be sent.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
// No state is kept: each is read off the note's session (note-edit.ts) as it is drawn, so none can
// be out of step with the words. The first of these that is true is the one said:
//
//   Choice    what was typed and the file's text cannot both be had
//   Gone      the file was moved or removed elsewhere
//   Offline   words wait, and the phone has no way to the server
//   Not saved words wait, and the last save was refused
//   Saving    words wait, and a save has had no answer for 0.3 s
//   Editing   words wait
//   Saved     a save went through since the note was opened, and the file is what is on the screen
//   (none)    a note opened and left as it was, or one still being made, whose own line says so
//
//   from      | typing       | a pause of 0.8 s, | a save answers     | the file is      | the file   | connection
//             |              | or leaving        |                    | changed elsewhere| is gone    | lost, back
//   (none)    | Editing      | nothing to save   | -                  | taken in         | Gone       | nothing waits
//   Editing   | stays        | Saving            | -                  | found by the save| by the save| Offline, -
//   Saving    | one more save| waits its turn    | Saved, Not saved   | Saved, with the  | Gone       | Offline, -
//             | follows      |                   | or Choice          | joined line, or  |            |
//             |              |                   |                    | Choice           |            |
//   Saved     | Editing, at  | nothing to save   | -                  | found by the next| by the next| nothing waits
//             | once         |                   |                    | save             | save       |
//   Not saved | stays, and is| tried again       | Saved, or stays    | Saved or Choice  | Gone       | Offline, -
//             | tried again  |                   |                    |                  |            |
//   Offline   | stays, kept  | kept, tried       | Saved, or Choice   | found when back  | found when | -, a save is
//             |              |                   |                    |                  | back       | sent at once
//   Choice    | kept, and    | kept: no save goes| -                  | the choice is of | Gone       | the choice
//             | shown in it  | until it is made  |                    | the newest text  |            | waits
//   Gone      | kept         | kept              | -                  | -                | -          | no change
//
//   button              | does                     | pressed twice          | the way back
//   Save again          | sends the save now       | once, until it answers | nothing is changed by it
//   Keep what I typed   | saves the writer's text  | the card has gone      | Put back the file's text
//   Use the file's text | shows the file's text    | the card has gone      | Put back what I typed
//   Put back …          | the other text again     | swaps them each time   | itself
//   Save as a new note  | makes a file of the text | the card has gone      | the note is deleted, like any
//
// Rules:
// - Saved-Means-On-Screen: "Saved" is said only while the file holds just what is on the screen;
// - Left-Out-Is-Kept: the lines of a text not chosen stand beside the note, past a restart, and each
//   goes only when that very line is found in the file, counted, or the writer removes it. A line
//   whose words the other text has too differs in formatting, a link or a tag: it is shown and
//   looked for as its HTML. The day the app writes when a property is set is not one of them;
// - Text-Stands-Still: nothing said here moves the text while the keyboard is in it, but for a card
//   with no room on the screen beside the line being typed (save-card.ts);
// - Composed-Word-First: a change made elsewhere comes into the text once a word being composed is
//   done; a note left with one half composed takes it as it stands;
// - Heard-Once: a failure, a choice, a note gone or joined, and a save that goes through after one
//   failed are told to a screen reader once each. The rest is there to be read.
import { textOf } from '../../librarian/html-note.ts';
import { t } from '../say.ts';
import { linesAdded, noteLines } from './note-merge.ts';
import { footOf, rowsOf } from './property-rows.ts';

declare const NeoI18n: { getLocale?(): string } | undefined;

/** What is true of the note shown. */
export interface Facts {
  conflict: boolean;
  gone: boolean;
  /** It has had no file yet. */
  begun: boolean;
  /** Words typed are not in its file. */
  waits: boolean;
  /** The file, as last read or written, is what is on the screen, letter for letter. */
  same: boolean;
  /** The last save was refused. */
  failed: boolean;
  offline: boolean;
  /** A save has been out for a while. */
  slow: boolean;
  /** A save has gone through since it was opened. */
  saved: boolean;
}
export type SaveState = '' | 'editing' | 'saving' | 'saved' | 'failed' | 'offline' | 'gone' | 'choose';

const FIRST: [SaveState, (at: Facts) => boolean][] = [
  ['choose', (at) => at.conflict],
  ['gone', (at) => at.gone],
  ['offline', (at) => at.waits && at.offline],
  ['failed', (at) => at.waits && at.failed],
  ['', (at) => at.begun],
  ['saving', (at) => at.waits && at.slow],
  ['editing', (at) => at.waits || !at.same],
  ['saved', (at) => at.saved],
];
export const saveState = (at: Facts): SaveState => FIRST.find(([, is]) => is(at))?.[0] ?? '';

/** The writer's language as their own computer has it: it knows how they write the time. */
function clockOf(): string {
  const inUse = typeof NeoI18n === 'undefined' ? undefined : NeoI18n.getLocale?.();
  const language = (locale: string) => locale.split('-')[0];
  return inUse && language(inUse) !== language(navigator.language) ? inUse : navigator.language;
}

/** When the note was saved, with the day where that is not today. */
export function savedAt(at: number, now: number, locale = clockOf()): string {
  const [then, today] = [new Date(at), new Date(now)];
  const yesterday = new Date(now);
  yesterday.setDate(today.getDate() - 1);
  const time = then.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  if (then.toDateString() === today.toDateString()) return t('Saved {time}', { time });
  if (then.toDateString() === yesterday.toDateString()) return t('Saved yesterday {time}', { time });
  const date = then.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: then.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  return t('Saved {date} {time}', { date, time });
}

// ---- the text that was not chosen ---------------------------------------------------------
/** A line of a text not chosen, as it reads, and how many like it the file has once it has this one. `html`: only that tells it from a line the other text has. */
export interface LostLine { text: string; html?: string; of: number; out: true }
/** A property's tag as its field reads. One that has no field is shown as it is written. */
const tagInWords = (tag: string) => rowsOf(tag, null).map(({ label, values }) => `${label}: ${values.map(({ text }) => text).join(', ')}`).join('\n') || tag;
/** A line as the writer is shown it. */
export const shownAs = ({ text, html }: { text: string; html?: string }) => html ?? (/^<(?:meta|link)\b/i.test(text) ? tagInWords(text) : text);
export const SAME_WORDS = () => t('Where HTML is shown, the words are the same: only the formatting, a link or a tag differs.');

const SHOWS = /<(?:img|hr|input|audio|video|object|embed|iframe|svg|meta|link)\b/i;
/** A line of a note as it reads; a picture or a property, which has no words, as its HTML; '' for the end of a list. */
const asRead = (html: string) => textOf(html).trim() || (SHOWS.test(html) ? html.trim() : '');

const asWritten = (html: string) => html.trim();

function counted(html: string, as: (line: string) => string): Map<string, number> {
  const lines = new Map<string, number>();
  for (const line of noteLines(html).map(as)) lines.set(line, (lines.get(line) ?? 0) + 1);
  return lines;
}

type Counts = Record<'won' | 'lost', Map<string, number>>;
/** The day the note was last changed, which the app keeps and nobody typed. */
const isDayKept = (line: string) => /^\s*<meta\b/i.test(line) && !!footOf(line).modified;
/** The lines of `lost` that `won` has not, or has fewer of. */
export function lostLines(won: string, lost: string): LostLine[] {
  const [read, written] = [asRead, asWritten].map((as) => ({ won: counted(won, as), lost: counted(lost, as) })) as [Counts, Counts];
  const has = ({ won, lost }: Counts, line: string) => (won.get(line) ?? 0) >= lost.get(line)!;
  return linesAdded(won, lost).flatMap((line): LostLine[] => {
    const [text, html] = [asRead(line), asWritten(line)];
    if (!text || has(written, html) || isDayKept(line)) return [];
    return [has(read, text) ? { text, html, of: written.lost.get(html)!, out: true } : { text, of: read.lost.get(text)!, out: true }];
  });
}

/** Those the file still has not, each looked for by itself. */
export function stillOut<L extends { text: string; html?: string; of: number }>(file: string, lines: readonly L[]): L[] {
  const [read, written] = [counted(file, asRead), counted(file, asWritten)];
  return lines.filter(({ text, html, of }) => ((html === undefined ? read.get(text) : written.get(html)) ?? 0) < of);
}
