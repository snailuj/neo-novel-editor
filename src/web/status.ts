// What the page says about the server and about words that could not go where they belong.
import { storeErrorCode } from '../store/types.ts';
import { SyncOffline } from './files.ts';
import type { Notice } from './writes.ts';

export type Say = (text: string, vars?: Record<string, string>) => string;

export interface NetState {
  offline: boolean;
  /** When the oldest words still waiting were written; null when none wait. */
  waitingSince: number | null;
  /** Some waiting words are held by this page only. */
  unstored: boolean;
}

/** A save takes a moment; only words that have waited are worth a line. */
const PATIENCE = 5000;

export function netLine(t: Say, { offline, waitingSince, unstored }: NetState, now: number): string {
  if (offline) {
    return unstored
      ? t('Not connected. This browser cannot keep your words, so keep this page open until the server answers.')
      : t('Not connected. Your words are kept in this browser and sent when the server answers.');
  }
  if (unstored) return t('Some words are not on the server yet, and this browser cannot keep them, so keep this page open.');
  if (waitingSince !== null && now - waitingSince > PATIENCE) return t('Some words are not on the server yet. They are kept in this browser and sent again shortly.');
  return '';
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

export function noticeLine(t: Say, { kind, file }: Notice): string {
  if (kind === 'parked') return t('Some words from this browser could not go where they belong. They are kept in {file} on the server.', { file });
  if (kind === 'kept') return t('Another device had also written here. Its version is kept in {file} on the server.', { file });
  return t('“{name}” could not be moved to Deleted Books. It is still on the shelf.', { name: file });
}
