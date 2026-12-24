// Keeps an accepted suggestion's card in step with the page. Accepting is typing, so Ctrl+Z
// takes the words out again, and with the card left closed they would stand nowhere the writer
// looks. So when an undo takes an accepted change out of the page its suggestion is open
// again, and a redo that puts it back closes it. The same goes for a page that comes in from
// another device without it.
//
// It goes by what the page says, not by counting undos: the paragraph as it read before the
// change and after it are kept until the book closes, which is as long as the editor's undo
// reaches. Undoing something bigger, such as a chapter merge, can take a change out too.
import type { Mark } from '../../generated/hoard-marks-v1.js';
import { askedBy, type Asked } from '../marks/model.ts';

/** An accepted change, in the file its suggestion is kept in. */
interface Accepted {
  home: string;
  id: string;
  asked: Asked;
  /** The paragraph before the change, after each part of it, and after all of it. None when the page had the change already. */
  steps: readonly string[];
  /** How many paragraphs read like each step before the change was made. */
  were: number[];
  now: 'accepted' | 'open';
  /** The card is yet to say so. */
  due: boolean;
  /** Its own accept is not written yet. */
  held: boolean;
  sending: boolean;
}

export interface Watched {
  /** The text of every paragraph in the open book. */
  texts(): Iterable<string>;
  find(home: string, id: string): Mark | undefined;
  /** Whether the page has a suggestion's change ('accepted') or could take it ('open'). */
  stands(home: string, id: string): 'accepted' | 'open' | undefined;
  /** Writes the state and shows it; throws when it cannot be written. */
  write(home: string, id: string, state: 'accepted' | 'open', asked: Asked): Promise<void>;
  /** Undoes (or redoes) once more: the parts of one change are each their own step to the editor. */
  again(way: 'undo' | 'redo'): void;
  tell(text: string): void;
  warn(text: string): void;
}

const RETRY_MS = 5_000;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function watchAccepted(page: Watched) {
  const changes = new Map<string, Accepted>();
  let retry: ReturnType<typeof setTimeout> | undefined;

  const count = (wanted: ReadonlySet<string>) => {
    const n = new Map<string, number>();
    for (const text of page.texts()) if (wanted.has(text)) n.set(text, (n.get(text) ?? 0) + 1);
    return (text: string) => n.get(text) ?? 0;
  };

  async function send(c: Accepted) {
    const mark = page.find(c.home, c.id);
    // Answered in another way meanwhile, that answer stands.
    const from = c.now === 'open' ? ['accepted'] : ['open', 'flagged'];
    if (!mark || !from.includes(mark.state)) { c.due = false; return; }
    c.sending = true;
    const state = c.now;
    try {
      await page.write(c.home, c.id, state, c.asked);
      c.due = c.now !== state;
      page.warn('');
      page.tell(state === 'open' ? 'Accept undone; the suggestion is waiting again.' : 'Change applied again, as yours.');
    } catch (err) {
      page.warn(`${state === 'open' ? 'The change is off the page, but its suggestion could not be opened again' : 'The change is back on the page, but its suggestion could not be closed'}: ${message(err)}. NEO tries again in a few seconds.`);
      clearTimeout(retry);
      retry = setTimeout(flush, RETRY_MS);
      return;
    } finally {
      c.sending = false;
    }
    if (c.due) await send(c);
  }

  function flush() {
    return Promise.all([...changes.values()].filter((c) => c.due && !c.held && !c.sending).map(send));
  }

  const track = (home: string, mark: Mark, steps: readonly string[], were: number[]) => {
    changes.set(mark.id, { home, id: mark.id, asked: askedBy(mark), steps, were, now: 'accepted', due: false, held: true, sending: false });
  };
  /** The state the page now asks for, 'part' when some of the change is on it, undefined when the paragraph was written in since. */
  const reads = (c: Accepted, has: (text: string) => number) => {
    const last = c.steps.length - 1;
    const step = c.steps.findLastIndex((text, i) => (i > 0 ? has(text) > c.were[i] : has(text) >= c.were[0]));
    return step === -1 ? undefined : step === last ? 'accepted' : step === 0 ? 'open' : 'part';
  };

  return {
    /** Before a change is made: the paragraph as it reads now and after each part. Returns what to call once it is on the page. */
    about(home: string, mark: Mark, steps: readonly string[]) {
      const has = count(new Set(steps));
      const were = steps.map(has);
      return () => track(home, mark, steps, were);
    },
    /**
     * The page had the change already. It may be the writer's own typing, sent and given back as
     * this suggestion, and the page drawn next, as the other devices have it, is without it.
     */
    had(home: string, mark: Mark) {
      const mine = changes.get(mark.id); // put there by an accept whose card could not be closed
      if (mine?.now === 'accepted') mine.held = true;
      else track(home, mark, [], []);
    },
    /** Its accept is written, or could not be: from now on its card follows the page. */
    answered(id: string) {
      const c = changes.get(id);
      if (c) c.held = false;
      return flush();
    },
    forget: (id: string) => { changes.delete(id); },
    /** After an undo, a redo, or the chapters drawn anew. */
    look(way?: 'undo' | 'redo') {
      if (changes.size === 0) return Promise.resolve([]);
      const has = count(new Set([...changes.values()].flatMap((c) => c.steps)));
      let part = false;
      for (const c of changes.values()) {
        const now = c.steps.length > 0 ? reads(c, has) : way ? undefined : page.stands(c.home, c.id);
        if (now === 'part') { part = true; continue; }
        if (now !== undefined && now !== c.now) { c.now = now; c.due = true; }
      }
      if (part && way) page.again(way);
      return flush();
    },
    /** The book is closing: what is due is written, and nothing can be undone after it. */
    async close() {
      clearTimeout(retry);
      const last = flush();
      changes.clear();
      await last;
    },
  };
}
