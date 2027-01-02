// The writer's own lock on the whole browser: the 30 minutes run out by a press. Lock-Holds-Until-A-Check: what locks it
// is a mark in the browser's storage, set before anything else is done and taken away by a passed check alone, so a
// reload, another tab and a server that still has the session open nothing. sign-in-gate.ts asks here before it opens.
//
//   mark   what comes                                what is done
//   none   a press                                   the mark, every page covered at once, and the end of the session (below)
//   none   anything else                             as sign-in-gate.ts has it
//   set    a press                                   no page is open to be pressed in, but for one the phone alone opened: a new mark
//   set    the server has the session still          stays covered, and the end of the session
//   set    the server has none, or does not answer   stays covered
//   set    the phone's own word, with no connection  that page alone opens, and the mark stays for the others
//   set    a passed check, or this device added      the mark goes, unless it was set after that check was begun
//
//   The end of the session: what waits has SENDING_MS to go, counted from the press, whichever page asks for the end and
//   however often. Then the server is asked, unless a check was passed meanwhile: that one's session is a new one.
//   No answer: a page under the cover looks again by itself, finds the session live, and asks again.

export const LOCK_KEY = 'neo-sign-in-lock';
export const SENDING_MS = 5_000;

export interface LockOptions {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  clock(): number;
  /** Returns what calls it off. */
  later(act: () => void, ms: number): () => void;
  /** Ends the session at the server; null for no answer. */
  out(): Promise<unknown>;
}

export function createLock({ storage, clock, later, out }: LockOptions) {
  /** The mark of a browser that keeps nothing: this page's own, and gone with it. */
  let own: string | null = null;
  /** The mark this page was opened under, by the phone alone. */
  let under: string | null = null;
  /** The mark whose session is being ended by this page. */
  let ending: string | null = null;
  let words = false;
  let asked: Promise<unknown> = Promise.resolve();

  const mark = () => own ?? (storage.getItem(LOCK_KEY) || null);

  return {
    mark,
    /** Whether an open page is to be covered: the browser was locked since it opened. */
    isNews: () => mark() !== null && mark() !== under,
    openedUnder(): void { under = mark(); },

    /** False where the browser does not keep it, and then the lock lasts as long as the page. */
    set(): boolean {
      own = String(clock());
      try { storage.setItem(LOCK_KEY, own); } catch (err) { console.warn('sign-in: this browser did not keep the lock', err); }
      if (storage.getItem(LOCK_KEY) === own) own = null;
      return own === null;
    },
    /** A check begun under the mark `since` was passed. */
    passed(since: string | null): void {
      if (mark() !== since) return;
      own = null;
      storage.removeItem(LOCK_KEY);
    },

    /** Whether the words of this page have their time to go, under the cover. */
    get isSending() { return words; },
    /** `sent`: settled once the words of this page have gone. False: nobody answered, so the session may live. */
    async end(sent?: Promise<unknown>): Promise<boolean> {
      const at = mark();
      if (at === null || ending === at) return true;
      ending = at;
      words = sent !== undefined;
      const left = Math.min(SENDING_MS, Math.max(0, Number(at) + SENDING_MS - clock()));
      await new Promise<void>((resolve) => {
        const off = later(resolve, left);
        sent?.catch((err) => { console.warn('sign-in: what waited did not go before the lock', err); }).then(() => { off(); resolve(); });
      });
      if (ending === at) { ending = null; words = false; }
      if (mark() !== at) return true;
      asked = out();
      return (await asked) !== null;
    },
    /** Settled when no end of a session is on its way to the server, which could end the next one. */
    asked: () => asked,
  };
}
