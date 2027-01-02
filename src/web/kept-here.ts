// What this browser keeps of Neohoard's, for the three pages together, and which of it the library may not have
// (No-Words-Lost): a device is not removed while there is any, and nothing else of theirs is left once it is.
import { shaped } from './unsent.ts';

/** Where words wait, as the writer would go to them. `unreadable`: words this version cannot read, whosever they are. */
export type Where = 'books' | 'notes' | 'quick' | 'tray' | 'unreadable';
const ORDER: Where[] = ['books', 'notes', 'quick', 'tray', 'unreadable'];

/** The stores of words typed in Notes (keptWords, src/hoard/wiki/note-edit.ts): an entry goes when its words are in a file, or are let go. */
export const NOTE_STORES = ['hoard-note-drafts', 'hoard-note-beside', 'hoard-page-lines', 'hoard-status-wishes', 'hoard-unsent', 'hoard-unsent-replies'];

type Kept = Pick<Storage, 'getItem' | 'removeItem' | 'key' | 'length'>;
interface Rule { starts: string; where: Where; /** Whether there are words in it. null: it cannot be told. */ holds(value: unknown, key: string): boolean | null }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const RULES: Rule[] = [
  // `gone`: a delete still to be finished, and no words
  { starts: 'neo-unsent:', where: 'books', holds(v, key) { const entry = shaped(key, v); return entry && entry.kind !== 'gone'; } },
  { starts: 'neo.capture.wait.', where: 'quick', holds: () => true },
  { starts: 'neo.capture.draft', where: 'quick', holds: (v) => (isObject(v) && typeof v.text === 'string' ? v.text !== '' : null) },
  { starts: 'neo.capture.tray.', where: 'tray', holds: () => true },
];
const notes: Rule = { starts: '', where: 'notes', holds: (v) => (isObject(v) ? Object.keys(v).length > 0 : null) };

/** A store's name ends with its library's, or is bare where an earlier build kept it. */
const ruleOf = (key: string) => (NOTE_STORES.includes(key.split(' ')[0]!) ? notes : RULES.find(({ starts }) => key.startsWith(starts)));

/** Where the words under `key` wait, or null where there are none. */
function waitsIn(key: string, text: string | null): Where | null {
  const rule = ruleOf(key);
  if (!rule || text === null) return null;
  let holds: boolean | null = null;
  try { holds = rule.holds(JSON.parse(text), key); } catch { /* told as unreadable */ }
  return holds === null ? 'unreadable' : holds ? rule.where : null;
}

const keysOf = (storage: Kept) => Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((key): key is string => /^(neo|hoard)[-.]/.test(key ?? ''));
const inOrder = (found: readonly (Where | null)[]) => ORDER.filter((where) => found.includes(where));

export const whatWaits = (storage: Kept): Where[] => inOrder(keysOf(storage).map((key) => waitsIn(key, storage.getItem(key))));

/** Takes out all that Neohoard keeps here but words that wait. Where those are, if there are any. */
export function clearKept(storage: Kept): Where[] {
  return inOrder(keysOf(storage).map((key) => {
    const where = waitsIn(key, storage.getItem(key));
    if (!where) storage.removeItem(key);
    return where;
  }));
}

const EVERY = 200;
const pauseFor = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** Settled when nothing waits any more, or with what still does after `ms`. */
export async function untilSent({ waits, ms, clock = Date.now, pause = pauseFor }: { waits(): Where[]; ms: number; clock?(): number; pause?(ms: number): Promise<void> }): Promise<Where[]> {
  const until = clock() + ms;
  let left = waits();
  while (left.length && clock() < until) {
    await pause(EVERY);
    left = waits();
  }
  return left;
}
