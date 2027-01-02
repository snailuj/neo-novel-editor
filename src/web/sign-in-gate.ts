import { signedOut } from '../store/sync/remote.ts';
import { createLock, LOCK_KEY } from './sign-in-lock.ts';

// Whether a page may show the library, and what a check, a clock, another tab or a refused request does to that.
// It knows no DOM: sign-in-cover.ts puts the cover up, sign-in-passkeys.ts asks the phone.
//
//   at            shown                    what leaves it
//   looking       cover, no words yet      the server's answer: open, covered or not-added. No answer: covered + no-answer
//   not-added     cover, code and name     add: adding
//   adding        cover, button busy       passed: open. Wrong code, finger taken away, fault: not-added + problem
//   covered       cover, one button        check: checking. Another tab's check, or a server back with a session: open
//   checking      cover, button busy       passed: open. Stopped, refused, fault, no answer: covered + problem ("failed")
//   open          the page                 30 minutes unused, 12 hours, our 401, another tab's end: covered, once no key came for a second
//   no-passkeys   cover, why, no button    nothing: the address or the browser has to change
//
//   Offline is covered + no-answer, and it looks again by itself. Quick note (`alone`) keeps copies on the phone, so there
//   the button asks the phone's own lock instead and `alone` is true; the first 401 after that covers it again + back.
//   A press in a state the table gives no press for does nothing. `problem` goes with the next press.
//   However long the writer types on, the cover waits: the server gives nothing for the ended session, and what it turns
//   away is kept as unsent. A page put out of sight is covered at once.
//   A browser the writer locked is opened by a passed check and by nothing else in this table: sign-in-lock.ts.

export type At = 'looking' | 'not-added' | 'adding' | 'covered' | 'checking' | 'open' | 'no-passkeys';
export type Problem = 'stopped' | 'refused' | 'bad-code' | 'no-answer' | 'fault' | 'back' | 'no-lock' | 'known' | 'address' | 'browser';
export interface Now {
  at: At;
  problem: Problem | null;
  /** Covered: the button asks the phone alone. Open: the phone's word alone opened it. */
  alone: boolean;
}

/** Which passkey is this device's: no secret, and it opens nothing by itself. */
export interface Key { id: string; transports?: string[] }
export interface Passkeys {
  /** Why there can be no passkey here, or null. */
  missing(): 'address' | 'browser' | null;
  add(options: unknown): Promise<{ answer: unknown; key: Key }>;
  check(options: unknown): Promise<unknown>;
  /** The phone's own lock with nobody else asked; false when its answer is not what was asked for. */
  alone(key: Key): Promise<boolean>;
}

export interface GateOptions {
  fetch: typeof fetch;
  passkeys: Passkeys;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  /** The page shows only what this browser keeps, so with no connection the phone's word is enough. */
  alone: boolean;
  /** A request turned away waits for the check and goes again. Without this its caller gets the answer and keeps the words. */
  holds(method: string, path: string): boolean;
  clock?(): number;
  /** Returns what calls it off. */
  later?(act: () => void, ms: number): () => void;
  /** The page is about to be covered: what was typed is stored now. */
  leaving(): void;
  /** Covered by a press of Lock: settled once what was typed and what waited has gone. */
  sending?(): Promise<unknown>;
  changed(now: Now, was: Now): void;
  /** After a check, before what waited goes. */
  opened(): void;
}
export type Gate = ReturnType<typeof createGate>;

/** When the session ends by itself: unused, and whatever is done. */
interface Ends { idle: number; ends: number; limit: number }
interface Standing { added: boolean; signedIn: boolean; kind?: 'passkey' | 'app' | null; idleMs?: number; leftMs?: number; idleLimitMs: number }
interface Answer { status: number; body: Record<string, unknown> }

/** Written by every tab of this browser: the session they share, or `null` when one of them found it over. */
export const SESSION_KEY = 'neo-sign-in';
export const DEVICE_KEY = 'neo-sign-in-key';
const USED_EVERY = 60_000;
/** After a use the server did not hear of. */
const TELL_AGAIN = 10_000;
const LOOK_AGAIN = 15_000;
const ANSWER_MS = 8_000;
/** Letters on their way as the cover comes up would be lost, so it waits for this long with no key. */
export const TYPING_ENDS = 1_000;
/** A browser runs a timer longer than this at once. */
const LONGEST_TIMER = 2 ** 31 - 1;
/** What a computer's own key has left, which the server gives no number for. */
const NO_END = 2 ** 52;
/** Each opening sends a request again. A server that lets the page in and turns this one away every time gets to say so. */
const SENDS = 3;

const wait = (act: () => void, ms: number) => {
  const timer = setTimeout(act, ms);
  return () => clearTimeout(timer);
};
const WHY: Record<string, Problem> = { NotAllowedError: 'stopped', AbortError: 'stopped', InvalidStateError: 'known', ConstraintError: 'no-lock', NotSupportedError: 'no-lock', SecurityError: 'address' };
export const why = (err: unknown): Problem => WHY[(err as Error).name] ?? 'fault';

/** As the computer shows it: XXXXX-XXXXX. */
const asShown = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(.{5})(?=.)/, '$1-');

const isStanding = (body: unknown): body is Standing => typeof (body as Standing | null)?.signedIn === 'boolean' && typeof (body as Standing).added === 'boolean';

/** `init` for another go: the time it had for an answer went by while it waited, and was never its own. */
function again(init: RequestInit | undefined): RequestInit | undefined {
  if (!init?.signal?.aborted) return init;
  if ((init.signal.reason as Error | undefined)?.name !== 'TimeoutError') throw init.signal.reason;
  return { ...init, signal: AbortSignal.timeout(20_000) };
}

export function createGate({ fetch: fetchFn, passkeys, storage, alone: canBeAlone, holds, clock = Date.now, later = wait, leaving, sending = async () => {}, changed, opened }: GateOptions) {
  let now: Now = { at: 'looking', problem: null, alone: false };
  let mine: Ends | null = null;
  /** One more at every opening and every covering: an answer sent for before the last of them says nothing of now. */
  let turn = 0;
  let told = 0;
  let typedAt = -Infinity;
  /** Covers now. Set while the cover waits for the typing to end. */
  let closing: (() => void) | null = null;
  let waiting: (() => void)[] = [];
  let unset = () => {};
  let unlook = () => {};
  let kind: 'passkey' | 'app' | null = null;
  const lock = createLock({ storage, clock, later, out: () => ask('/out', {}) });

  const read = <T>(key: string): T | null => {
    try { return JSON.parse(storage.getItem(key) ?? 'null') as T | null; } catch { return null; }
  };
  const write = (key: string, value: unknown) => {
    try { storage.setItem(key, JSON.stringify(value)); } catch (err) { console.warn('sign-in: this browser stores nothing', err); }
  };

  function set(at: At, problem: Problem | null = null, alone = false) {
    const was = now;
    if (was.at === at && was.problem === problem && was.alone === alone) return;
    now = { at, problem, alone };
    changed(now, was);
  }

  /** The session of this browser, as far as any tab knows. A page opened on the phone's word has only its own. */
  function ends(): Ends | null {
    const shared = now.alone ? null : read<Ends>(SESSION_KEY);
    if (!shared || !mine) return mine;
    return { idle: Math.max(mine.idle, shared.idle), ends: Math.max(mine.ends, shared.ends), limit: mine.limit };
  }
  const due = (one = ends()) => !one || clock() >= Math.min(one.idle, one.ends);

  function watch() {
    unset();
    const one = ends();
    if (one) unset = later(() => { if (now.at === 'open') due() ? cover() : watch(); }, Math.min(LONGEST_TIMER, Math.max(0, Math.min(one.idle, one.ends) - clock())));
  }

  /** `then`: once it is up. */
  function cover(problem: Problem | null = null, then = () => {}) {
    if (now.at !== 'open' || closing) return;
    closing = () => {
      unset();
      closing = null;
      turn++;
      leaving();
      set('covered', problem);
      then();
    };
    whenTyped();
  }
  function whenTyped() {
    unset();
    const quiet = clock() - typedAt;
    if (quiet >= TYPING_ENDS) closing?.();
    else unset = later(whenTyped, TYPING_ENDS - quiet);
  }

  /** With no wait for the typing to end. */
  function coverNow() {
    typedAt = -Infinity;
    cover();
    closing?.();
  }

  /** Of a page that was to be covered and is still open: the cover is called off. */
  function open(until: Ends, alone = false) {
    mine = until;
    if (!alone) write(SESSION_KEY, until);
    const was = now.at;
    if (was !== 'open' || closing) turn++;
    closing = null;
    set('open', null, alone);
    watch();
    if (was !== 'open') opened();
    const due = waiting;
    waiting = [];
    for (const go of due) go();
  }
  /** `first`: not sent yet, so it may be one that the writer's words need before the lock. */
  const opening = (first: boolean) => ((now.at === 'open' && !closing) || (first && lock.isSending) ? Promise.resolve() : new Promise<void>((resolve) => { waiting.push(resolve); }));

  /** null: no answer, or one that is not the library server's. */
  async function ask(route: string, body?: unknown): Promise<Answer | null> {
    try {
      const res = await fetchFn(`/v1/sign-in${route}`, {
        method: body ? 'POST' : 'GET', cache: 'no-store', signal: AbortSignal.timeout(ANSWER_MS),
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
      const answer = res.status === 204 ? {} : await res.json() as Record<string, unknown> | null;
      return answer && (res.ok || typeof answer.code === 'string') ? { status: res.status, body: answer } : null;
    } catch (err) {
      console.warn(`sign-in: no answer to ${route || 'the first question'}`, (err as Error).message);
      return null;
    }
  }

  const unanswered = (): [Problem | null, boolean] => (canBeAlone && read<Key>(DEVICE_KEY) ? [null, true] : ['no-answer', false]);

  /** What a look finds does not wipe what went wrong: the phone's prompt closing is itself a coming back to the page. */
  const still = (at: At) => (now.at === at && now.problem !== 'no-answer' ? now.problem : null);

  function notAdded() {
    write(DEVICE_KEY, null);
    write(SESSION_KEY, null);
    set('not-added', still('not-added'));
  }

  function lookLater() {
    unlook();
    unlook = later(() => { if (now.at === 'covered') look(); }, LOOK_AGAIN);
  }
  async function end(sent?: Promise<unknown>) {
    if (!(await lock.end(sent))) lookLater();
  }

  function take(body: Standing) {
    kind = body.kind ?? null;
    // the computer's own key has no check to pass
    const isLocked = kind !== 'app' && lock.mark() !== null;
    if (isLocked && body.signedIn) end();
    else if (body.signedIn) {
      const at = clock();
      open({ idle: at + (body.idleMs ?? NO_END), ends: at + (body.leftMs ?? NO_END), limit: body.idleLimitMs });
      return;
    }
    if (read(SESSION_KEY)) write(SESSION_KEY, null);
    if (now.at === 'open') return isLocked && lock.isNews() ? coverNow() : turnedAway();
    const missing = passkeys.missing();
    if (missing) set('no-passkeys', missing);
    else if (body.added) set('covered', still('covered'));
    else notAdded();
  }

  const busy = () => now.at === 'adding' || now.at === 'checking';
  /** Asks the server how this browser stands. A page that is open stays so while nobody answers. */
  async function look(): Promise<void> {
    const sent = turn;
    const answer = await ask('');
    if (sent !== turn || busy()) return;
    unlook();
    if (answer && isStanding(answer.body)) return take(answer.body);
    if (now.at === 'looking' || now.at === 'covered') {
      const [problem, alone] = unanswered();
      set('covered', now.problem ?? problem, alone);
      lookLater();
    }
  }

  /** One ceremony: the options, the phone, the answer. `at` is where a problem leaves it. */
  async function ceremony(at: 'not-added' | 'covered', route: 'add' | 'check', body: object, press: (options: unknown) => Promise<unknown>) {
    const missing = passkeys.missing();
    if (missing) return set('no-passkeys', missing);
    const since = lock.mark();
    await lock.asked();
    const given = await ask(`/${route}/options`, body);
    if (given?.status !== 200) return refused(at, given);
    let response: unknown;
    try { response = await press(given.body.options); } catch (err) {
      console.info(`sign-in: the phone said ${(err as Error).name}`);
      return set(at, why(err));
    }
    const answer = await ask(`/${route}`, { ceremony: given.body.ceremony, response });
    if (answer?.status !== 200 || !isStanding(answer.body) || !answer.body.signedIn) return refused(at, answer);
    lock.passed(since);
    take(answer.body);
  }
  async function refused(at: 'not-added' | 'covered', answer: Answer | null): Promise<void> {
    if (!answer) {
      if (at === 'covered' && canBeAlone) return byPhone();
      return set(at, 'no-answer');
    }
    const { code } = answer.body;
    if (code === 'not_added') return notAdded();
    if (code === 'needs_address') return set('no-passkeys', 'address');
    set(at, code === 'bad_code' ? 'bad-code' : code === 'check_failed' ? 'refused' : 'fault');
  }

  /** What the browser keeps, opened by the phone's own lock. The server hears nothing of it and gives nothing for it. */
  async function byPhone(): Promise<void> {
    const key = read<Key>(DEVICE_KEY);
    if (!key) return set('covered', 'no-answer');
    try {
      if (!(await passkeys.alone(key))) return set('covered', 'refused', true);
    } catch (err) {
      console.info(`sign-in: the phone said ${(err as Error).name}`);
      return set('covered', why(err), true);
    }
    const at = clock();
    const limit = mine?.limit ?? 30 * 60_000;
    lock.openedUnder();
    open({ idle: at + limit, ends: at + 12 * 60 * 60_000, limit }, true);
  }

  /** The server turned this browser away: covered at once, and then asked, for the answer may be of a session since renewed. */
  function turnedAway() {
    cover(now.alone ? 'back' : null, () => { look(); });
  }

  async function tell() {
    const answer = await ask('/used', {});
    if (!answer) told = clock() - USED_EVERY + TELL_AGAIN;
    else if (answer.status === 401 && now.at === 'open') turnedAway();
  }

  return {
    get now() { return now; },
    /** What this browser is to the server, once it has said. */
    get kind() { return kind; },
    look,

    /** A press of Lock (sign-in-lock.ts). */
    lock(): void {
      if (now.at !== 'open' || kind !== 'passkey') return;
      if (!lock.set()) { // a full browser has the room of the session's own entry
        write(SESSION_KEY, null);
        lock.set();
      }
      coverNow();
      write(SESSION_KEY, null);
      end(sending());
    },

    /** The server took this device off at its own word. */
    gone(): void {
      if (now.at === 'open') coverNow();
      else turn++;
      notAdded();
    },

    /** A press of the button under the code. */
    async add(code: string, name: string): Promise<void> {
      if (now.at !== 'not-added') return;
      set('adding');
      await ceremony('not-added', 'add', { code: asShown(code), name: name.trim() }, async (options) => {
        const { answer, key } = await passkeys.add(options);
        write(DEVICE_KEY, key);
        return answer;
      });
    },

    /** A press of the one button. */
    async check(): Promise<void> {
      if (now.at !== 'covered') return;
      const { alone, problem } = now;
      set('checking', null, alone);
      if (problem === 'no-answer') {
        const answer = await ask('');
        if (!answer) return refused('covered', null);
        if (isStanding(answer.body) && answer.body.signedIn && lock.mark() === null) return take(answer.body);
      }
      await ceremony('covered', 'check', {}, (options) => {
        const [key] = (options as { allowCredentials?: Key[] }).allowCredentials ?? [];
        if (key) write(DEVICE_KEY, { id: key.id, transports: key.transports });
        return passkeys.check(options);
      });
    },

    /** A touch, a key or a scroll of the person's own. */
    used(typed = false): void {
      if (now.at !== 'open' || !mine) return;
      if (due()) cover();
      const at = clock();
      if (typed) typedAt = at;
      if (closing || now.at !== 'open') return;
      if (at - told < USED_EVERY) return;
      told = at;
      const one = ends()!;
      mine = { ...one, idle: Math.max(one.idle, at + one.limit) };
      if (!now.alone) write(SESSION_KEY, mine);
      watch();
      tell();
    },

    /** The page is looked at again, or the phone has a connection again. A timer does not run while a phone sleeps. */
    woke(): void {
      if (now.at === 'open') {
        if (lock.isNews()) coverNow(); // a page asleep hears nothing of the others
        else if (due()) cover();
        else if (now.alone) look();
      } else if (!busy() && now.at !== 'no-passkeys') look();
    },

    /** The page is out of sight, or going: nobody types in it, and it may be shown again with no time to cover it. */
    left(): void {
      typedAt = -Infinity;
      closing?.();
    },

    /** Another tab wrote `key`. */
    heard(key: string | null): void {
      if (key === LOCK_KEY && now.at === 'open' && lock.isNews()) return coverNow();
      if (key !== SESSION_KEY || now.alone) return;
      const shared = read<Ends>(SESSION_KEY);
      if (now.at === 'open') {
        if (!shared) cover();
        else if (closing) look();
        else watch();
      } else if (shared && !due(shared) && !busy()) look();
    },

    /** `fetch` for everything the page asks of the library. */
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(input instanceof Request ? input.url : input, 'http://localhost').pathname;
      const held = holds(init?.method ?? 'GET', path);
      for (let sends = 1; ; sends++) {
        if (held) await opening(sends === 1);
        const sent = turn;
        const res = await fetchFn(input, sends > 1 || held ? again(init) : init);
        if (!(await signedOut(res))) return res;
        if (sent === turn && now.at === 'open') turnedAway();
        if (!held || sends === SENDS) return res;
      }
    }) as typeof fetch,
  };
}
