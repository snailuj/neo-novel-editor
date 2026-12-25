// What the capture page keeps in the phone's localStorage. A browser may refuse it: full, blocked,
// or gone. A refusal comes back as false, so the page can say so while the words are still in reach.

export interface Store {
  /** null when there is none, or when it cannot be read; that is logged and the entry stays where it is. */
  get<T>(name: string): T | null;
  /** Kept copies of pages give up their room first: the server still has those. */
  set(name: string, value: unknown): boolean;
  /** For what can be fetched again: takes no room from anything else. */
  spare(name: string, value: unknown): boolean;
  remove(name: string): void;
  /** Every name that starts so, in order. */
  names(prefix: string): string[];
}

const PREFIX = 'neo.capture.';
export const PAGE = 'page.';

export const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

export function createStore(storage: Storage | null, log: (message: string) => void): Store {
  const names = (prefix: string): string[] => {
    const found: string[] = [];
    for (let i = 0; i < (storage?.length ?? 0); i++) {
      const key = storage!.key(i);
      if (key?.startsWith(PREFIX + prefix)) found.push(key.slice(PREFIX.length));
    }
    return found.sort();
  };
  const spare = (name: string, value: unknown): boolean => {
    try {
      if (!storage) throw new Error('no localStorage');
      storage.setItem(PREFIX + name, JSON.stringify(value));
      return true;
    } catch (err) {
      log(`not stored: ${name}: ${(err as Error).message}`);
      return false;
    }
  };
  const remove = (name: string) => { storage?.removeItem(PREFIX + name); };
  return {
    get<T>(name: string): T | null {
      const text = storage?.getItem(PREFIX + name) ?? null;
      if (text === null) return null;
      try { return JSON.parse(text) as T; } catch (err) {
        log(`unreadable: ${name}: ${(err as Error).message}`);
        return null;
      }
    },
    set(name, value) {
      if (spare(name, value)) return true;
      const pages = names(PAGE);
      pages.forEach(remove);
      return pages.length > 0 && spare(name, value);
    },
    spare, remove, names,
  };
}
