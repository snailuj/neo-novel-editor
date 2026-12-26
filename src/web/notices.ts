// Notices that stay until they are dismissed, one stored name each, so two tabs never write over
// each other's.
import type { Notice } from './writes.ts';

const PREFIX = 'neo-notice:';
/** Where an earlier build kept them all together. */
const TOGETHER = 'neo-notices';

type Told = Notice & { at: number };
const keyOf = ({ kind, file }: Notice) => `${PREFIX}${kind}:${file}`;

export function keepNotices(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'> | null, clock: () => number = Date.now) {
  /** What the storage would not take. */
  const held = new Map<string, Told>();

  function read<T>(key: string): T | null {
    try { return JSON.parse(storage!.getItem(key) ?? 'null') as T | null; } catch (err) {
      console.error('an earlier notice could not be read', key, err);
      return null;
    }
  }

  function add(notice: Notice): void {
    const key = keyOf(notice);
    if (held.has(key) || storage?.getItem(key)) return;
    const told = { ...notice, at: clock() };
    try {
      if (!storage) throw new Error('this browser has no storage');
      storage.setItem(key, JSON.stringify(told));
    } catch (err) {
      console.warn('the notice is not kept for the next load', err);
      held.set(key, told);
    }
  }

  const earlier = storage && read<Notice[]>(TOGETHER);
  if (Array.isArray(earlier)) {
    for (const notice of earlier) add(notice);
    storage!.removeItem(TOGETHER);
  }

  return {
    add,
    remove(notice: Notice): void {
      held.delete(keyOf(notice));
      storage?.removeItem(keyOf(notice));
    },
    /** Every tab's, oldest first. */
    all(): Notice[] {
      const keys = Array.from({ length: storage?.length ?? 0 }, (_, i) => storage!.key(i)).filter((key): key is string => Boolean(key?.startsWith(PREFIX)));
      const kept = keys.map((key) => read<Told>(key)).filter((told): told is Told => told !== null);
      return [...kept, ...held.values()].sort((a, b) => a.at - b.at).map(({ at: _, ...notice }) => notice);
    },
  };
}
