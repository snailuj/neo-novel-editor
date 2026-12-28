// The notes that have suggestions typed in them (librarian/typed-marks.ts), so the writer
// can go from one to the next. Asked for when the Ripple section is drawn and after one is
// settled, so what a file held is kept until its size or time changes: only the first ask
// reads every note, one at a time.
import { isHtmlNote } from '../../librarian/html-note.ts';
import { typedMarks } from '../../librarian/typed-marks.ts';
import { isUnread } from './identity.ts';
import type { PageStore } from './store.ts';

export interface TypedNote {
  id: string;
  title: string;
  /** How many suggestions wait in it. */
  count: number;
}

type Log = (level: 'error' | 'warn' | 'info' | 'debug', message: string, data?: unknown) => void;

/** Reads the list, in the pages' order. */
export function typedNotes(store: Pick<PageStore, 'list' | 'read'>, log: Log): () => Promise<TypedNote[]> {
  let known = new Map<string, { stamp: string; count: number }>();
  const countIn = async (id: string): Promise<number | null> => {
    try {
      const html = (await store.read(id))?.html ?? '';
      return isHtmlNote(html) ? typedMarks(html).length : 0;
    } catch (err) {
      log('warn', 'pages.typed: a note does not read, so its suggestions are not counted', { id, why: String(err) });
      return null;
    }
  };
  return async () => {
    const start = performance.now();
    const now = new Map<string, { stamp: string; count: number }>();
    const found: TypedNote[] = [];
    let read = 0;
    for (const { id, title, size, mtime } of await store.list()) {
      if (isUnread(id)) continue;
      const stamp = `${mtime}:${size}`;
      const was = known.get(id);
      if (was?.stamp !== stamp) read++;
      const count = was?.stamp === stamp ? was.count : await countIn(id);
      if (count === null) continue;
      now.set(id, { stamp, count });
      if (count) found.push({ id, title, count });
    }
    known = now;
    log('info', 'pages.typed', { notes: found.length, suggestions: found.reduce((n, note) => n + note.count, 0), read, ms: Math.round(performance.now() - start) });
    return found;
  };
}

/** The note to go to after `id`: the next in the list, round to the first; null when no other has any. */
export function noteAfter(notes: readonly TypedNote[], id: string): TypedNote | null {
  const others = notes.filter((note) => note.id !== id);
  return others.find((note) => note.id > id) ?? others[0] ?? null;
}
