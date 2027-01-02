import { why, type Problem as SignInProblem } from './sign-in-gate.ts';
import type { Where } from './kept-here.ts';

// The Devices screen: which of its views is up, and what a press or an answer does to that. It knows no DOM:
// devices-dialog.ts draws it, and devices.ts has what it asks for.
//
//   at        shown                                     what comes                   what it does
//   closed    nothing                                   open                         loading
//   loading   that it looks                             the list, or no answer       list, or unread
//   unread    what went wrong                           again                        loading
//   list      the devices                               add                          busy, then code; else list + problem
//                                                       ask (Remove beside one)      sure
//   code      the address, the code, its minutes        a device added with it       list + done
//                                                       its time is up               spent
//                                                       back                         list
//   spent     that the code is over                     add                          busy, then code; else spent + problem
//                                                       back                         list
//   sure      what removing it does                     remove, of another device    busy, then list + done; else sure + problem
//                                                       remove, of this one          busy sending, then busy, then closed and the page locked;
//                                                                                    words that do not go: waits
//                                                       back                         list
//   waits     what has not reached the library          remove, back                 as in sure
//
//   Busy is a flag and not a view: the same words with their button at work. `sending` is the words' time to go, `asking`
//   the passkey and the server. While it is on, no press but back and close does anything, and those call it off: what was not
//   asked of the server yet is not asked. What was asked already is done there, and the list shows it if it is up.
//   A press in a view the table gives no press for does nothing. `problem` and `done` go with the next press.
//   close, and Escape: closed, from every view.
//   The cover (sign-in-cover.ts) hides any view and gives it back as it was, but for a code: that is put away, list +
//   put-away, and one that comes while the cover is up is never shown. Once the page is open again the list is read again.
//   What was asked as the session ended comes back locked: nothing was done.

/** As `GET /v1/sign-in/devices` tells of it. */
export interface Device { id: string; name: string; kind: 'passkey' | 'app'; addedAt: string; addedFrom?: string; addedFromId?: string; this: boolean }
export type At = 'closed' | 'loading' | 'unread' | 'list' | 'code' | 'spent' | 'sure' | 'waits';
/** `locked`: the page was covered before it was done. */
export type Problem = SignInProblem | 'locked' | 'put-away';
export interface Made { code: string; minutes: number; address: string | null }
export interface Now {
  at: At;
  busy: 'asking' | 'sending' | null;
  problem: Problem | null;
  /** What was just done, for the list to say. `gone`: it was removed already. */
  done: { what: 'added' | 'removed' | 'gone'; name: string } | null;
  devices: Device[];
  /** Device files that the server cannot read. */
  unreadable: number;
  code: Made | null;
  /** The device asked about. */
  target: Device | null;
  waits: Where[];
}

export interface Answer { status: number; body: Record<string, unknown> }
export interface DevicesOptions {
  /** Under `/v1/sign-in/devices`: POST with a body, else GET. null: no answer, or one that is not the library server's. */
  ask(route: string, body?: object): Promise<Answer | null>;
  /** The phone's answer to a check of this device's passkey. */
  press(options: unknown): Promise<unknown>;
  /** Stores what is typed, sends all that waits, and says where words still do. */
  send(): Promise<Where[]>;
  /** Stores what is typed, and says where words wait now. */
  waits(): Where[];
  /** Whether the server no longer has this device: for an answer that was lost. */
  isOff(): Promise<boolean>;
  /** This device is removed: the page is to be locked and cleared. */
  gone(): void;
  /** The person has the list before them. */
  saw(devices: Device[]): void;
  clock?(): number;
  /** Returns what calls it off. */
  later?(act: () => void, ms: number): () => void;
  changed(now: Now, was: Now): void;
}
export type Devices = ReturnType<typeof createDevices>;

/** How often the list is looked at while a code shows. */
export const LOOK_EVERY = 3_000;
const CLOSED: Now = { at: 'closed', busy: null, problem: null, done: null, devices: [], unreadable: 0, code: null, target: null, waits: [] };

const wait = (act: () => void, ms: number) => {
  const timer = setTimeout(act, ms);
  return () => clearTimeout(timer);
};
const problemOf = (answer: Answer | null): Problem => {
  if (!answer) return 'no-answer';
  if (answer.status === 401) return 'locked';
  return answer.body.code === 'check_failed' ? 'refused' : 'fault';
};
const listIn = (answer: Answer | null): Pick<Now, 'devices' | 'unreadable'> | null => (answer?.status === 200 && Array.isArray(answer.body.devices)
  ? { devices: answer.body.devices as Device[], unreadable: Number(answer.body.unreadable ?? 0) } : null);

export function createDevices({ ask, press, send, waits, isOff, gone, saw, clock = Date.now, later = wait, changed }: DevicesOptions) {
  let now: Now = CLOSED;
  /** One more whenever a press calls off what is under way: an answer to what was asked before it changes no view. */
  let turn = 0;
  let isCovered = false;
  let unwatch = () => {};

  function set(at: At, more: Partial<Now> = {}) {
    const was = now;
    now = { ...CLOSED, devices: was.devices, unreadable: was.unreadable, at, ...more };
    if (at === 'list') saw(now.devices);
    changed(now, was);
  }
  /** The same view, with something to say or its button at work. */
  const still = (more: Partial<Now>) => { set(now.at, { code: now.code, target: now.target, waits: now.waits, ...more }); };
  const callOff = () => { unwatch(); return ++turn; };

  async function read() {
    const mine = callOff();
    set('loading');
    const answer = await ask('');
    if (mine !== turn) return;
    const list = listIn(answer);
    if (list) set('list', list);
    else set('unread', { problem: problemOf(answer) });
  }

  /**
   * One change, with a check of its own. `ready`: the last look before the server is asked for it.
   * Undefined: it was not asked for, and the view says why or was left.
   */
  async function change(mine: number, route: 'code' | 'remove', body: object, ready = () => true): Promise<Answer | null | undefined> {
    still({ busy: 'asking' });
    const given = await ask(`/${route}/options`, body);
    if (mine !== turn) return undefined;
    if (given?.status !== 200) return given;
    let response: unknown;
    try { response = await press(given.body.options); } catch (err) {
      console.info(`devices: the phone said ${(err as Error).name}`);
      if (mine === turn) still({ problem: why(err) });
      return undefined;
    }
    if (mine !== turn || !ready()) return undefined;
    return ask(`/${route}`, { ceremony: given.body.ceremony, response });
  }

  /** Looks for a device added with the code till its time is up; `known` were there before it was made. */
  function watch(until: number, known: readonly Device[]) {
    const mine = turn;
    const me = known.find((device) => device.this)?.id;
    unwatch = later(async () => {
      const isOver = clock() >= until;
      const list = listIn(await ask(''));
      if (mine !== turn) return;
      const added = list?.devices.find((device) => device.addedFromId === me && !known.some(({ id }) => id === device.id));
      if (added) {
        callOff();
        set('list', { ...list, done: { what: 'added', name: added.name } });
      } else if (isOver) set('spent');
      else watch(until, known);
    }, Math.min(LOOK_EVERY, Math.max(0, until - clock())));
  }

  /** What is typed in this browser is at the library, or the view says where it waits. */
  async function allSent(mine: number, target: Device): Promise<boolean> {
    still({ busy: 'sending' });
    const left = await send();
    if (mine !== turn) return false;
    set(left.length ? 'waits' : 'sure', { target, waits: left });
    return left.length === 0;
  }
  function nothingWaits(target: Device): boolean {
    const left = waits();
    if (left.length) set('waits', { target, waits: left });
    return left.length === 0;
  }

  async function removeThis(mine: number, target: Device) {
    if (!(await allSent(mine, target))) return;
    const answer = await change(mine, 'remove', { id: target.id }, () => nothingWaits(target));
    if (answer === undefined) return;
    if (answer?.body.removed === target.id || (!answer && await isOff())) {
      callOff();
      set('closed');
      gone();
    } else if (mine === turn) still({ problem: problemOf(answer) });
  }

  async function removeOther(mine: number, target: Device) {
    const answer = await change(mine, 'remove', { id: target.id });
    if (answer === undefined || now.at === 'closed') return;
    const isGone = answer?.body.code === 'no_device';
    let list = { devices: now.devices.filter(({ id }) => id !== target.id), unreadable: now.unreadable };
    if (!isGone && answer?.status !== 200) {
      // an answer lost on its way says nothing of what was done
      const found = answer ? null : listIn(await ask(''));
      if (!found || found.devices.some(({ id }) => id === target.id)) {
        if (mine === turn) still({ problem: problemOf(answer) });
        return;
      }
      list = found;
    }
    if (mine !== turn && now.at !== 'list') return;
    set('list', { ...list, done: { what: isGone ? 'gone' : 'removed', name: target.name } });
  }

  return {
    get now() { return now; },

    async open(): Promise<void> {
      if (now.at === 'closed') await read();
    },
    /** Try again, of a list that could not be read. */
    async again(): Promise<void> {
      if (now.at === 'unread') await read();
    },
    close(): void {
      if (now.at === 'closed') return;
      callOff();
      set('closed');
    },
    /** To the list, from any other view. */
    back(): void {
      if (!['code', 'spent', 'sure', 'waits'].includes(now.at)) return;
      callOff();
      set('list');
    },

    /** Add a device, or a new code where the last is over. */
    async add(): Promise<void> {
      if ((now.at !== 'list' && now.at !== 'spent') || now.busy) return;
      const mine = callOff();
      // a device may have been added since the list was read, and is not to be taken for one added with this code
      const fresh = ask('');
      const answer = await change(mine, 'code', {});
      const known = listIn(await fresh) ?? { devices: now.devices, unreadable: now.unreadable };
      if (answer === undefined || mine !== turn) return;
      if (answer?.status !== 200) return still({ problem: problemOf(answer) });
      if (isCovered) return set('list', { problem: 'put-away' });
      const { code, minutes, address } = answer.body as unknown as Made;
      set('code', { ...known, code: { code, minutes, address } });
      watch(clock() + minutes * 60_000, known.devices);
    },

    /** Remove, beside a device in the list: the question comes first. */
    ask(id: string): void {
      const target = now.devices.find((device) => device.id === id);
      if (now.at !== 'list' || now.busy || !target) return;
      callOff();
      set('sure', { target });
    },
    async remove(): Promise<void> {
      if ((now.at !== 'sure' && now.at !== 'waits') || now.busy || !now.target) return;
      const mine = callOff();
      await (now.target.this ? removeThis : removeOther)(mine, now.target);
    },

    /** The cover is up. */
    covered(): void {
      isCovered = true;
      if (now.at !== 'code' && now.at !== 'spent') return;
      callOff();
      set('list', { problem: 'put-away' });
    },
    /** A check was passed. */
    async uncovered(): Promise<void> {
      isCovered = false;
      if (now.at === 'loading' || now.at === 'unread') return read();
      if (now.at !== 'list' || now.busy) return;
      const mine = turn;
      const list = listIn(await ask(''));
      if (list && mine === turn && now.at === 'list') still({ ...list, problem: now.problem, done: now.done });
    },
  };
}
