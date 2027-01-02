// What the page says about the server and about words that could not go where they belong.
import { storeErrorCode } from '../store/types.ts';
import { SyncOffline } from './files.ts';
import type { Notice, Refused } from './writes.ts';

export type Say = (text: string, vars?: Record<string, string>) => string;

export interface NetState {
  offline: boolean;
  /** When the oldest words still to be sent were written; null when none are. */
  waitingSince: number | null;
  /** Some waiting words are held by this page only. */
  unstored: boolean;
  /** Words that wait and will not be sent as they are. */
  refused: Refused[];
  /** Entries in the browser that this build cannot read. */
  unreadable: number;
  /** A note is on the screen, whose words go to the server only while it is there; and where they wait. '' for none. */
  note: '' | 'phone' | 'browser';
}

/** A save takes a moment; only words that have waited are worth a line. */
const PATIENCE = 5000;
/** Words from the future were written before the clock was put back, nobody knows how long ago. */
const waited = (since: number, now: number) => now < since || now - since > PATIENCE;

function offlineLine(t: Say, { waitingSince, unstored, note }: NetState): string {
  if (unstored) return t('Not connected. This browser cannot keep your words, so keep this page open until the server answers.');
  if (!note || waitingSince !== null) return t('Not connected. Your words are kept in this browser and sent when the server answers.');
  return note === 'phone'
    ? t('Offline. Your words are kept on this phone and saved when it is back online with the note open.')
    : t('Offline. Your words are kept in this browser and saved when it is back online with the note open.');
}

function waitingLine(t: Say, state: NetState, now: number): string {
  const { waitingSince, unstored } = state;
  if (state.offline) return offlineLine(t, state);
  if (unstored) return t('Some words are not on the server yet, and this browser cannot keep them, so keep this page open.');
  if (waitingSince !== null && waited(waitingSince, now)) return t('Some words are not on the server yet. They are kept in this browser and sent again shortly.');
  return '';
}

function refusedLine(t: Say, { kind, name, status, code, stored }: Refused): string {
  const long = status === 413;
  const what = kind === 'chapter'
    ? (long ? t('A chapter of “{name}” is too long for the server to take.', { name }) : t('The server will not take a chapter of “{name}” (it answered {code}).', { name, code }))
    : (long ? t('The notes or lists of “{name}” are too long for the server to take.', { name }) : t('The server will not take the notes or lists of “{name}” (it answered {code}).', { name, code }));
  const where = stored
    ? t('What you wrote is kept in this browser only. It is sent again when it changes, or when this page is next opened.')
    : t('This browser cannot keep what you wrote either, so copy it somewhere safe before you close this page.');
  return `${what} ${where}`;
}

export function netLine(t: Say, state: NetState, now: number): string {
  const strange = state.unreadable > 0
    ? t('This browser holds unsent words from another version of this page ({n}). This version cannot read them, so they stay where they are.', { n: String(state.unreadable) })
    : '';
  return [...new Set([waitingLine(t, state, now), ...state.refused.map((one) => refusedLine(t, one)), strange])].filter(Boolean).join(' ');
}

export function downWords(t: Say, err: unknown, waiting: boolean): { heading: string; lines: string[] } {
  const { message, cause } = err as Error;
  if (err instanceof SyncOffline || cause instanceof SyncOffline) {
    const lines = [t('Check that the computer with your library is on and that this phone is on the same private network, then try again.')];
    if (waiting) lines.push(t('Words waiting in this browser are kept and will be sent.'));
    return { heading: t('Neohoard cannot reach your server.'), lines };
  }
  if (storeErrorCode(err) === 'unreadable') {
    return {
      heading: t('The server answered, but your library file cannot be read.'),
      lines: [t('Nothing has been changed. Repair library.json in the library folder on the server, then try again.')],
    };
  }
  return { heading: t('Your library could not be loaded.'), lines: [String(message ?? err)] };
}

export function noticeLine(t: Say, { kind, file, name = file }: Notice): string {
  if (kind === 'parked') return t('Some words from this browser could not go where they belong. They are kept in {file} on the server.', { file });
  if (kind === 'kept') return t('Another device had also written here. Its version is kept in {file} on the server.', { file });
  if (kind === 'chapter-gone') return t('A chapter of “{name}” was deleted on another device or in another tab. What was written in it here is kept in {file} on the server.', { name, file });
  if (kind === 'book-gone') return t('“{name}” was deleted on another device or in another tab. What was written in it here is kept on the server, in files whose names begin with “{file}”.', { name, file });
  if (kind === 'half-deleted') return t('“{name}” was not completely moved to Deleted Books. Some of its chapters may be there already. Delete it again to finish.', { name });
  return t('“{name}” could not be moved to Deleted Books. It is still on the shelf.', { name });
}
