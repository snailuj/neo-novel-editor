// The device's side of the waiting tray. The list is the server's. What the person changes in
// an item's title or text stays on the device until a note has it: a Keep that does not go
// through, a reload and a lost connection all leave it there.
import { newId, type Store } from './capture-store.ts';
import { mayHaveDone, notDone, suggestTitle, type Ask } from './waiting-text.ts';

export interface Item {
  id: string;
  kind: 'recording' | 'photo';
  name: string;
  date: string;
  lengthMs: number | null;
  bytes: number;
  type: string;
  state: 'working' | 'failed' | 'waiting' | 'set-aside' | 'kept';
  text: string | null;
  remarks: string[];
  reason: string | null;
  keptAs: string | null;
}

/** Why the last ask did not work: `status` 0, no answer. */
export interface Problem { status: number; code: string }
/** `items` null: the server has not given a list yet. */
export interface Listing { items: Item[] | null; unreadable: number; problem: Problem | null }
export interface Words { title: string; text: string; changed: boolean }
/** What came of the last thing asked of an item. `blank`: there was nothing to keep. */
export interface Said { ok: boolean; text: string; blank?: true }

/** `title` null: the one suggested from the text. `sent`: words of a Keep that the server may have. */
interface Draft { title: string | null; text: string; sent?: { title: string; text: string } }

export interface Desk {
  listing(): Listing;
  find(id: string): Item | undefined;
  words(id: string): Words;
  type(id: string, change: { title?: string; text?: string }): void;
  keep(id: string): Promise<void>;
  setAside(id: string, aside: boolean): Promise<void>;
  /** What is being asked of the item just now. */
  busy(id: string): Ask | null;
  said(id: string): Said | null;
  /** Words changed on this device that the note of a kept item may not have. */
  leftover(id: string): { title: string; text: string } | null;
  /** Whether some words are held by this page alone, because the device would not store them. */
  loose(): boolean;
  refresh(): Promise<void>;
  close(): void;
}

export interface DeskOptions { url: string; fetch: typeof fetch; store: Store; log(message: string): void; changed?(): void; timeoutMs?: number }

const DRAFT = 'tray.';
const SOON_MS = 15_000;
const LATER_MS = 60_000;

interface Answer { status: number; code: string; json: Record<string, unknown> }

function deviceName(store: Store): string {
  const known = store.get<string>('device');
  if (known) return known;
  const name = `phone-${newId().slice(0, 8)}`;
  store.spare('device', name);
  return name;
}

export function createDesk({ url, fetch: ask, store, log, changed = () => {}, timeoutMs = 20_000 }: DeskOptions): Desk {
  let items: Item[] | null = null;
  let unreadable = 0;
  let problem: Problem | null = null;
  /** Drafts the device would not store. */
  const held = new Map<string, Draft>();
  const flights = new Map<string, Ask>();
  const outcomes = new Map<string, Said>();
  /** Counts the changes the server has answered, so that a list asked for before one is asked for again. */
  let answered = 0;
  let listing: Promise<void> | null = null;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const device = deviceName(store);

  async function call(method: string, route: string, init: RequestInit = {}): Promise<Answer> {
    try {
      const res = await ask(`${url}/v1/waiting${route}`, { ...init, method, headers: { 'X-Neo-Device': device, ...init.headers }, signal: AbortSignal.timeout(timeoutMs) });
      const json = await res.json().catch(() => ({})) as Record<string, unknown>;
      return { status: res.status, code: res.ok ? '' : String(json.code ?? res.status), json };
    } catch (err) {
      log(`no answer: ${method} ${route.replace(/[0-9a-f]{64}/, (id) => id.slice(0, 12))}: ${(err as Error).message}`);
      return { status: 0, code: '', json: {} };
    }
  }

  // ---- the words

  const draftOf = (id: string) => held.get(id) ?? store.get<Draft>(DRAFT + id);
  const find = (id: string) => items?.find((item) => item.id === id);
  const isChanged = (id: string, draft: Draft) => draft.title !== null || draft.text !== (find(id)?.text ?? draft.text);

  function forget(id: string): void {
    store.remove(DRAFT + id);
    held.delete(id);
  }

  /** Stores the draft, or drops it where it says nothing the server's text does not. */
  function save(id: string, draft: Draft): void {
    if (draft.sent === undefined && draft.title === null && draft.text === find(id)?.text) { forget(id); return; }
    if (store.set(DRAFT + id, draft)) held.delete(id); else held.set(id, draft);
  }

  function words(id: string): Words {
    const draft = draftOf(id);
    const text = draft?.text ?? find(id)?.text ?? '';
    return { title: draft?.title ?? suggestTitle(text), text, changed: draft !== null && isChanged(id, draft) };
  }

  // ---- the list

  async function fetchList(): Promise<void> {
    for (;;) {
      const asked = answered;
      const { status, code, json } = await call('GET', '');
      if (asked !== answered) continue;
      if (status === 200 && Array.isArray(json.items)) {
        items = json.items as Item[];
        unreadable = Number(json.unreadable ?? 0);
        problem = null;
      } else {
        problem = { status, code };
        // the tray was turned off: what was listed is not there to work on
        if (code === 'not_served') items = null;
      }
      return;
    }
  }

  function refresh(): Promise<void> {
    listing ??= fetchList().finally(() => { listing = null; schedule(); changed(); });
    return listing;
  }

  function schedule(): void {
    clearTimeout(timer);
    if (closed) return;
    const soon = problem !== null || items?.some((item) => item.state === 'working');
    timer = setTimeout(() => { refresh().catch((err: unknown) => { log(`error: ${(err as Error).stack}`); }); }, soon ? SOON_MS : LATER_MS);
    // a test's process need not wait for the next look
    (timer as { unref?: () => void }).unref?.();
  }

  // ---- asking

  /** One thing at a time of one item: a press while it is out does nothing. */
  async function flight(id: string, what: Ask, run: () => Promise<Said>): Promise<void> {
    if (flights.has(id)) return;
    flights.set(id, what);
    outcomes.delete(id);
    changed();
    try {
      outcomes.set(id, await run());
    } finally {
      flights.delete(id);
      changed();
    }
  }

  /** The item as the server has just said it is, ahead of the next list. */
  function now(id: string, change: Partial<Item>): void {
    answered += 1;
    items = items?.map((item) => (item.id === id ? { ...item, ...change } : item)) ?? null;
  }

  async function sendKeep(id: string): Promise<Said> {
    const { title, text } = words(id);
    const draft = draftOf(id) ?? { title: null, text };
    const earlier = draft.sent;
    const sent = { title, text };
    // noted before it is asked, so that a reload in the middle knows the server may have it
    save(id, { ...draft, sent: earlier ?? sent });
    const { status, code, json } = await call('POST', `/${id}/keep`, { headers: { 'Content-Type': 'application/json', 'Idempotency-Key': newId() }, body: JSON.stringify(sent) });
    if (status === 200 && typeof json.path === 'string') {
      // the server finishes a Keep it has begun with that Keep's own words
      const other = earlier !== undefined && (earlier.title !== title || earlier.text !== text);
      if (other) save(id, { title, text, sent: earlier }); else forget(id);
      now(id, { state: 'kept', keptAs: json.path, reason: null });
      const kept = `Kept in your inbox as "${json.path.replace(/^inbox\/|\.html$/g, '')}".`;
      return { ok: true, text: other ? `${kept} An earlier try may have got there first, so check that the note has your last changes.` : kept };
    }
    log(`not kept: ${status} ${code}`);
    if (!earlier && !mayHaveDone(status, code)) {
      const { sent: _, ...rest } = draftOf(id)!;
      save(id, rest);
    }
    if (code === 'not_found' || code === 'not_ready') await refresh();
    return { ok: false, text: notDone('keep', status, code) };
  }

  async function sendAside(id: string, aside: boolean): Promise<Said> {
    const { status, code, json } = await call('POST', `/${id}/${aside ? 'set-aside' : 'put-back'}`);
    if (status === 200) {
      now(id, { state: json.state as Item['state'] });
      return { ok: true, text: aside ? 'Set aside.' : 'Put back.' };
    }
    log(`not ${aside ? 'set aside' : 'put back'}: ${status} ${code}`);
    if (code === 'not_found' || code === 'already_kept') await refresh();
    return { ok: false, text: notDone(aside ? 'aside' : 'back', status, code) };
  }

  return {
    listing: () => ({ items, unreadable, problem }),
    find,
    words,
    type(id, change) {
      const draft = draftOf(id) ?? { title: null, text: find(id)?.text ?? '' };
      outcomes.delete(id);
      save(id, { ...draft, ...change });
      changed();
    },
    async keep(id) {
      const { title, text } = words(id);
      if (!flights.has(id) && !title.trim() && !text.trim()) {
        outcomes.set(id, { ok: false, text: 'Write a title or some words first.', blank: true });
        changed();
        return;
      }
      await flight(id, 'keep', () => sendKeep(id));
    },
    setAside: (id, aside) => flight(id, aside ? 'aside' : 'back', () => sendAside(id, aside)),
    busy: (id) => flights.get(id) ?? null,
    said: (id) => outcomes.get(id) ?? null,
    leftover(id) {
      const draft = draftOf(id);
      if (find(id)?.state !== 'kept' || draft === null || !isChanged(id, draft)) return null;
      const { title, text } = words(id);
      return { title, text };
    },
    loose: () => held.size > 0,
    refresh,
    close() { closed = true; clearTimeout(timer); },
  };
}
