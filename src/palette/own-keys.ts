// The writer's own keys, as they stand in library.json: `ownKeys`, by command. They are read whenever
// NEO's other settings there are, so a key set on another device works here once those do: at the
// next start, or when the writer comes back to NEO with the shelf showing. The menu is told, which
// shows them; the window answers them (window.ts).
import { t } from '../hoard/say.ts';
import { withKeys } from './commands.ts';
import { chosen, keyed, type Keyed, type OwnKeys } from './keys.ts';
import { MAC, ownSources, placeWords, type Source, type Spot } from './sources.ts';

/** NEO's own (app/core.js): the library in memory, once it is read, and its way to the disk. */
declare let library: { ownKeys?: OwnKeys } | null;
declare function writeLibrary(): Promise<unknown>;

const app = window as unknown as { neo?: { menuKeys?(keys: Record<string, string | null>): void } };

const sources: Source[] = [...ownSources];
/** The keys of commands whose own list has none, by id. */
const firsts = new Map<string, string>();

export function ownKeys(): OwnKeys {
  const kept = typeof library === 'undefined' ? null : library?.ownKeys;
  return kept && typeof kept === 'object' && !Array.isArray(kept) ? kept : {};
}
export const anyOwn = () => Object.keys(ownKeys()).length > 0;

/** Every command there is, as it stands for a writer at `spot`, with the key it has now. */
export const commandsAt = (spot: Spot): Keyed[] =>
  keyed(sources.flatMap((source) => source(spot)).map((command) => ({ ...command, key: command.key ?? firsts.get(command.id) ?? null })), ownKeys(), MAC);

/** Who else hears that keys have changed: an open palette. */
let heard = () => {};
export const onKeys = (listener: () => void) => { heard = listener; };
const NOWHERE: Spot = { element: null, typing: false, chosen: false, inChapter: false, styled: false };
/** The key a command has now, as the platform writes it; null for none. The window's `neo-keys` event tells when one may have changed. */
export function keyOf(id: string): string | null {
  const key = commandsAt(NOWHERE).find((command) => command.id === id)?.key;
  return key ? withKeys(key, MAC) : null;
}

/** The menu hears which keys to show, and which to let go. */
export function tellKeys() {
  const all = anyOwn() ? commandsAt(NOWHERE) : [];
  const known = new Set(all.map(({ id }) => id));
  app.neo?.menuKeys?.(Object.fromEntries([
    ...chosen(ownKeys(), MAC).filter(([id]) => !known.has(id)), // one the menu hides just now
    ...all.filter((c) => c.own || c.key !== c.first).map((c) => [c.id, c.key]),
  ]));
  heard();
  window.dispatchEvent(new Event('neo-keys'));
}

export function addSource(source: Source, keysById: Record<string, string>) {
  sources.push(source);
  for (const [id, key] of Object.entries(keysById)) firsts.set(id, key);
  if (anyOwn()) tellKeys();
}

/** A key for each command, null for none, and undefined for the one NEO gives. */
export type Changes = Record<string, unknown>;
function put(changes: Changes): Changes {
  const kept: Changes = { ...ownKeys() };
  const before = Object.fromEntries(Object.keys(changes).map((id) => [id, kept[id]]));
  for (const [id, key] of Object.entries(changes)) {
    if (key === undefined) Reflect.deleteProperty(kept, id);
    else kept[id] = key;
  }
  library!.ownKeys = kept;
  if (!anyOwn()) delete library!.ownKeys;
  tellKeys();
  return before;
}

/** Sets the keys and keeps them. Answers with what was there, which put back is the undo; throws, with all as it was, when they were not kept. */
export async function setKeys(changes: Changes): Promise<Changes> {
  const before = put(changes);
  try {
    await writeLibrary();
  } catch (err) {
    put(before);
    throw err;
  }
  return before;
}

interface Section { title: string; rows: [keys: string | string[], does: string, more?: string][] }
// the window writes ⌘⌥⇧V where a Mac's menu has ⌥⇧⌘V
const letters = (keys: string) => Array.from(keys).sort().join('');
/** The parts of the shortcuts window with the writer's keys in place of NEO's. Those it has no row for come last, in a part of their own. */
export function inShortcuts(sections: Section[]): Section[] {
  const changed = anyOwn() ? commandsAt(NOWHERE).filter((c) => c.key !== c.first) : [];
  const shown = new Set<Keyed>();
  const now = (keys: string) => {
    const command = changed.find((c) => c.place !== 'note' && c.first && letters(withKeys(c.first, MAC)) === letters(keys)); // the window tells of a book's keys
    // one that was no command's has gone to one, and so its old work is no more
    if (!command) return changed.some((c) => c.key && letters(withKeys(c.key, MAC)) === letters(keys)) ? [] : keys;
    shown.add(command);
    return command.key ? withKeys(command.key, MAC) : [];
  };
  const rows = sections.map((section): Section => ({ ...section, rows: section.rows.map(([keys, ...rest]) => [[keys].flat().flatMap(now), ...rest]) }));
  const rest = changed.flatMap((c): Section['rows'] => (c.key && !shown.has(c) ? [[withKeys(c.key, MAC), c.words, placeWords(c)]] : []));
  return rest.length ? [...rows, { title: t('Your own keys'), rows: rest }] : rows;
}
