import { createCard, type Card } from './sign-in-card.ts';
import { createCover, type Cover } from './sign-in-cover.ts';
import { createGate, type Now } from './sign-in-gate.ts';
import { createPasskeys } from './sign-in-passkeys.ts';
import type { Kind } from './sign-in-words.ts';
import type { Say } from './status.ts';

// The sign-in of a page, for all three: what is due, by sign-in-gate.ts, shown by sign-in-cover.ts or by the page's own
// panel, and told of the writer's touches, of the page coming back to the front and of the other tabs.

export interface SignInOptions {
  t: Say;
  kind: Kind;
  /** Which requests wait for a check and go again by themselves (sign-in-gate.ts). */
  holds(method: string, path: string): boolean;
  /** What shows the card: the cover, which calls the page by this name while it is up, or the page's own. */
  shown: string | ((card: Card) => Cover);
}
export interface SignIn {
  readonly now: Now;
  /** What this browser is to the server: null till it has said. Only a passkey's has a lock of its own and a list of devices. */
  readonly kind: 'passkey' | 'app' | null;
  /** For everything the page asks of the library. */
  readonly fetch: typeof fetch;
  /** Before the page is covered, to store what was typed. */
  onLeave(act: () => void): void;
  /** After a check, with the page in sight again. */
  onOpen(act: () => void): void;
  /** Locks the whole browser until a check is passed (sign-in-lock.ts). */
  lock(): void;
  /** Under the cover of a lock, for the few seconds the session has left: settled once what was typed has gone. */
  onLock(act: () => Promise<unknown>): void;
  /** The server took this device off at its own word: covered at once, as one never added. */
  gone(): void;
  /** Something showed that the session may be over: a picture or a recording that did not come. */
  look(): Promise<void>;
}

/** One that fails keeps no other from being told, nor the cover from coming up. */
const tellAll = (acts: readonly (() => void)[]) => {
  for (const act of acts) {
    try { act(); } catch (err) { console.error('sign-in: the page did not do its part', err); }
  }
};

/** A browser may let a page keep nothing; then each tab has its own session's end to go by. */
function shared(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  try { return window.localStorage; } catch (err) {
    console.info('sign-in: no storage', err);
    return { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  }
}

/** The writer's own, and never the code's, and whether it is typing. A scroll by hand is a wheel or a finger that moves. */
const USES = {
  pointerdown: false, wheel: false, touchmove: false,
  keydown: true, beforeinput: true, input: true, compositionstart: true, compositionupdate: true, compositionend: true,
} as const;

/** On Android a note's letters come by an EditContext (src/note-editor/phone.ts), and the window hears of none of them. */
function hearEditContexts(typed: (event: Event) => void): void {
  // an editor may come by its context with the focus in it already, so the caret's moves tell of one too
  for (const type of ['focusin', 'selectionchange']) {
    window.addEventListener(type, () => {
      const { editContext } = (document.activeElement ?? {}) as { editContext?: EventTarget | null };
      for (const change of ['textupdate', 'compositionstart', 'compositionend']) editContext?.addEventListener(change, typed); // once, however often it is asked for
    }, true);
  }
}

export function startSignIn({ t, kind, holds, shown }: SignInOptions): SignIn {
  const leaves: (() => void)[] = [];
  const opens: (() => void)[] = [];
  const sends: (() => Promise<unknown>)[] = [];
  const card = createCard({ t, kind, add: (code, name) => { gate.add(code, name); }, check: () => { gate.check(); } });
  const cover = typeof shown === 'string' ? createCover(card, shown) : shown(card);
  const gate = createGate({
    fetch: (input, init) => fetch(input, init),
    passkeys: createPasskeys(), storage: shared(), alone: kind === 'notes', holds,
    leaving() { tellAll([cover.leave, ...leaves]); },
    sending: () => Promise.all(sends.map((act) => act())),
    changed: (now) => { cover.draw(now); },
    opened() { tellAll(opens); },
  });
  cover.draw(gate.now);
  const used = (typed: boolean) => (event: Event) => { if (event.isTrusted) gate.used(typed); };
  for (const [type, typed] of Object.entries(USES)) window.addEventListener(type, used(typed), { capture: true, passive: true });
  hearEditContexts(used(true));
  const woke = () => { if (document.visibilityState === 'visible') gate.woke(); };
  document.addEventListener('visibilitychange', () => { document.visibilityState === 'hidden' ? gate.left() : gate.woke(); }, true);
  window.addEventListener('pagehide', () => { gate.left(); });
  for (const type of ['pageshow', 'focus', 'online']) window.addEventListener(type, (event) => { if (event.target === window) woke(); });
  window.addEventListener('storage', (event) => { gate.heard(event.key); });
  // the language comes with the library's settings, after the first words are up
  new MutationObserver(() => { if (gate.now.at !== 'open') card.draw(gate.now); }).observe(document.documentElement, { attributeFilter: ['lang'] });
  gate.look();
  return {
    get now() { return gate.now; },
    get kind() { return gate.kind; },
    fetch: gate.fetch, look: gate.look, lock: gate.lock, gone: gate.gone,
    onLock(act) { sends.push(act); },
    onLeave(act) { leaves.push(act); },
    onOpen(act) { opens.push(act); },
  };
}
