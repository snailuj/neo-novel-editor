// The composite step about the app's own store, the one write here that goes through it: a
// window holds library.json as it read it, another device adds a book to a shelf, renames the
// shelf or sets a note beside the shelves, and the window then renames that shelf and writes
// what it holds. A note this device has not seen stands apart from the rename, so the server
// merges the two; `shelves` is one value there, so the other two touch and are refused.
import { createFsStore } from '../../../src/store/fs-store.ts';
import { createSyncedStore, type SyncedStore } from '../../../src/store/synced-store.ts';
import type { LibraryRecord } from '../../../src/store/types.ts';
import { note } from './oracle.ts';
import { anyDevice, change, detail, fileOf, mintFor, readText, runTick, say, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import type { Device } from './world.ts';

const FILE = 'library.json';
interface Shelf { id: string; name: string; bookIds: string[] }
type Library = LibraryRecord & { shelves: Shelf[] };
type Change = 'add' | 'rename' | 'note';
const DOES: Record<Change, string> = { add: 'adds a book to its shelf', rename: 'renames its shelf', note: 'sets a note beside its shelves' };
const TOKEN: Record<Change, string> = { add: 'shelves', rename: 'names it', note: 'notes' };

export interface ShelveStep {
  d?: Device;
  theirs?: Change;
  /** Whether the other device's change is on this one's disk when the window writes. */
  pulled?: boolean;
}

const windowOf = (run: Run, d: Device): SyncedStore => createSyncedStore(createFsStore({
  root: d.root,
  log: (source, said) => { run.world.problems.push(`device ${d.name} store logged ${source}: ${String(said)}`); },
}), d.sync);

/** The window writes `data` over what it read as `seen`: what it took out of that, it meant to. */
async function write(run: Run, d: Device, store: SyncedStore, seen: Library, data: Library): Promise<void> {
  note(run.ledger, FILE, JSON.stringify(seen), JSON.stringify(data), d.name);
  await store.writeLibrary(data);
}

const edited = (lib: Library, how: Change, token: string): Library => how === 'note' ? { ...lib, note: token } : {
  ...lib,
  shelves: lib.shelves.map((shelf, i) => {
    if (i > 0) return shelf;
    return how === 'add' ? { ...shelf, bookIds: [...shelf.bookIds, token] } : { ...shelf, name: token };
  }),
};

/** A library.json with a shelf holding a book, on both devices. */
async function shelved(run: Run, d: Device): Promise<void> {
  await rest(run);
  const text = readText(fileOf(d, FILE));
  if (text !== null && (JSON.parse(text) as Partial<Library>).shelves?.length) return;
  await d.sync.write([''], () => {
    change(run, fileOf(d, FILE), FILE, d.name, (before, mint) => {
      const shelves = [{ id: 'shelf-1', name: mint(), bookIds: [mint()] }];
      return { name: 'add a shelf', after: `${JSON.stringify({ ...JSON.parse(before ?? '{}') as object, shelves }, null, 2)}\n` };
    });
  });
  await rest(run);
}

/** What the other device did and what this window then named the shelf. */
export interface Sides { theirs: Change; token: string; name: string; by: string; step: number }

/**
 * A book one device shelved has to be on the shelf whatever the other's window did to its name,
 * a note set beside the shelves has to stay, and either way the window's rename, which nothing
 * else touched, has to arrive.
 */
export function lostOnShelf(library: string | undefined, { theirs, token, name, by, step }: Sides): string[] {
  if (theirs === 'rename') return [];
  const held = JSON.parse(library ?? '{}') as Partial<Library> & { note?: string };
  const shelf = held.shelves?.[0];
  const lost: string[] = [];
  if (theirs === 'add' && !shelf?.bookIds.includes(token)) lost.push(`Unshelved-Book step ${step}: ${token}, shelved by ${by}, is not on the shelf`);
  if (theirs === 'note' && held.note !== token) lost.push(`Unkept-Note step ${step}: ${token}, noted by ${by}, is not in the library`);
  if (shelf?.name !== name) lost.push(`Unrenamed-Shelf step ${step}: ${name} is not the name of the shelf`);
  return lost;
}

export async function stepShelve(run: Run, o: ShelveStep = {}): Promise<void> {
  const d = o.d ?? anyDevice(run);
  const other = d === run.world.devices.A ? run.world.devices.B : run.world.devices.A;
  const theirs = o.theirs ?? run.rng.weighted({ add: 50, note: 35, rename: 15 });
  const pulled = o.pulled ?? run.rng.chance(0.6);
  await endStuck(run);
  say(run, `${d.name}'s window holds ${FILE} while ${other.name} ${DOES[theirs]}${pulled ? ', which is pulled' : ''}; then ${d.name} renames the shelf`);
  await shelved(run, d);
  const mine = windowOf(run, d);
  const seen = await mine.readLibrary() as Library;
  const their = windowOf(run, other);
  const held = await their.readLibrary() as Library;
  const token = mintFor(run, other.name)();
  detail(run, `${other.name} ${TOKEN[theirs]} ${token}`);
  await write(run, other, their, held, edited(held, theirs, token));
  await runTick(run, other, true);
  if (pulled) await runTick(run, d, true);
  const name = mintFor(run, d.name)();
  detail(run, `${d.name} renames it ${name}`);
  await write(run, d, mine, seen, edited(seen, 'rename', name));
  run.events.shelfSteps += 1;
  await settle(run);
  const library = (await run.world.serverFiles()).get(FILE)?.toString('utf8');
  run.found.violations.push(...lostOnShelf(library, { theirs, token, name, by: other.name, step: run.steps.length }));
}
