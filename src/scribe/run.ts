// The loop: look at the drop folder, take what has settled, do what is waiting, sleep.
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Log } from '../../server/log.ts';
import { Unavailable } from './claude.ts';
import type { Config } from './config.ts';
import { ProgramError, runProgram, type RunProgram } from './exec.ts';
import { Failure, LastFailure, logText, plainReason, TRIES } from './failure.ts';
import { Hold } from './hold.ts';
import { createIntake, type Look, type Present } from './intake.ts';
import { takeLock } from './lock.ts';
import { PHOTO_SUFFIXES } from './photo.ts';
import type { Answered, Context, Reader } from './reader.ts';
import { exists, removeOwn, writeBeside } from './result.ts';
import { hashFile, openStore, shortId, type Item, type Store } from './store.ts';

/** A photo that has waited this long for claude gets a note saying why. */
const NOTE_AFTER = 24 * 60 * 60_000;
/** With --once, how many looks in a row may find nothing to do but what cannot be done now. */
const PATIENCE = 5;

export interface Deps {
  now: () => number;
  /** Returns early when the signal aborts. */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  log: Log;
  readers: readonly Reader[];
  /** Default: the real one. */
  run?: RunProgram;
  signal: AbortSignal;
}

interface Scribe extends Deps {
  config: Config;
  store: Store;
  run: RunProgram;
  /** The number of the drive the drop folder was on at the start. */
  drive: number;
  /** Why each text or note could not be written so far, which is logged when it changes. */
  owed: Map<string, string>;
  /** For each item that has no name, the files that may yet turn out to be its own. */
  awaited: Map<string, readonly string[]>;
  /** The suffixes of the readers the settings leave unused: what they would read stays as it is. */
  idle: ReadonlySet<string>;
  /** The wait for claude, when it cannot be reached. */
  hold: Hold;
  /** What claude answered that no record holds yet, by item. */
  unsaved: Map<string, Answered>;
}

/** A program that cannot be started: no recording is to blame, and none can be done. */
const isSetupFault = (e: unknown) => e instanceof ProgramError && e.fault === 'missing';

const madeUp = ({ sha256, ext }: Item) => `${PHOTO_SUFFIXES.includes(ext) ? 'photo' : 'recording'} ${shortId(sha256)}.${ext}`;

/** A dropped name that still holds these contents, or the first name they came under, or one made up. */
const nameOf = (item: Item, present: readonly Present[]) => present.find((p) => p.sha256 === item.sha256)?.name ?? item.names[0] ?? madeUp(item);

/** Whether a reader the settings allow takes this kind of file. */
const usable = (reader: Reader, config: Config) => reader.usable?.(config) ?? true;

/**
 * Whether an item with no name has to wait: until every file that was in the drop folder when
 * it was found has settled and been read, one of them may be its own. Later ones are not waited for.
 */
function isHeld({ awaited, log }: Scribe, item: Item, { ripening, names }: Look): boolean {
  if (item.names.length > 0) return false;
  if (!names) return true;
  const before = awaited.get(item.sha256);
  const left = (before ?? [...ripening]).filter((name) => ripening.has(name));
  if (!before && left.length > 0) log('info', 'item.held', { id: shortId(item.sha256), files: left.length });
  awaited.set(item.sha256, left);
  return left.length > 0;
}

/**
 * Has a file written beside the recording. Failing is not the recording's fault, so it is
 * logged once for each reason and tried at every look until it succeeds. False means still owed.
 */
async function putBeside({ config, log, drive, owed }: Scribe, item: Item, what: 'text' | 'note' | 'waiting-note', write: () => Promise<void>): Promise<boolean> {
  const id = shortId(item.sha256);
  const key = `${what} ${id}`;
  try {
    // where a drive has gone away, the empty folder it leaves may still be written to
    await readdir(config.drop);
    if ((await stat(config.drop)).dev !== drive) throw new Error('the drop folder is on another drive than when scribe started');
    await write();
  } catch (e) {
    const error = logText(e);
    if (owed.get(key) !== error) log('warn', `${what}.not-written`, { id, error });
    owed.set(key, error);
    return false;
  }
  log('info', `${what}.written`, { id, late: owed.delete(key) });
  return true;
}

async function writeNote(scribe: Scribe, item: Item, name: string): Promise<void> {
  const { config, store } = scribe;
  const body = `Scribe could not make a text of "${name}". ${item.reason} It tried ${item.tries} times and has stopped. To try again, delete this note.\n`;
  await putBeside(scribe, item, 'note', () => writeBeside(config.drop, { name, mark: '.failed', id: shortId(item.sha256) }, body, item.note, async (note) => {
    item.note = note;
    await store.save(item);
  }));
}

/** Says why a photo is still waiting, once, when it has waited a day. */
async function writeWaitNote(scribe: Scribe, item: Item, name: string): Promise<void> {
  const { config, store, hold } = scribe;
  if (item.waitNote?.written) return;
  // a note half made is finished with the words it was begun with
  const body = item.waitNote?.body ?? `Scribe is still waiting to read "${name}". ${hold.plain} It has waited for a day and goes on trying. Scribe removes this note when the text is there, unless the note has been changed.\n`;
  await putBeside(scribe, item, 'waiting-note', () => writeBeside(config.drop, { name, mark: '.waiting', id: shortId(item.sha256) }, body, item.waitNote, async (note) => {
    item.waitNote = { ...note, body };
    await store.save(item);
  }));
}

/** A photo that claude cannot be asked about just now. Nothing is counted against it. */
async function keepWaiting(scribe: Scribe, item: Item, name: string): Promise<void> {
  const { store, now } = scribe;
  if (item.waiting === null) {
    item.waiting = now();
    await store.save(item);
  }
  if (now() - item.waiting >= NOTE_AFTER) await writeWaitNote(scribe, item, name);
}

/** Saves an answer, or holds it until it can be saved: it has been paid for. */
async function bank({ store, unsaved }: Scribe, item: Item, answered: Answered): Promise<void> {
  Object.assign(item, answered);
  unsaved.set(item.sha256, answered);
  await store.save(item);
  unsaved.delete(item.sha256);
}

/** Has a reader make the text and keeps it in the store. A failure is counted against the item. False means no text yet. */
async function read(scribe: Scribe, item: Item, name: string): Promise<boolean> {
  const { config, store, readers, run, log, signal, now } = scribe;
  const id = shortId(item.sha256);
  const started = now();
  log('info', 'item.started', { id, tries: item.tries, finishedPieces: item.finished.length });
  try {
    const reader = readers.find((r) => r.suffixes.includes(item.ext));
    if (!reader) throw new Failure('This kind of file is not one scribe can read.', `no reader for ${item.ext}`);
    const context: Context = { config, run, log, signal, save: () => store.save(item), bank: (answered) => bank(scribe, item, answered), answered: () => scribe.hold.answered() };
    await store.saveText(item.sha256, await reader.read({ item, name, original: store.original(item), work: store.work(item.sha256) }, context));
  } catch (e) {
    if (signal.aborted || (e instanceof ProgramError && e.fault === 'stopped')) {
      log('info', 'item.interrupted', { id });
      return false;
    }
    if (isSetupFault(e)) throw e;
    if (e instanceof Unavailable) {
      scribe.hold.failed(e, item.sha256);
      await keepWaiting(scribe, item, name);
      return false;
    }
    // the answer is safe in memory, so nothing is wrong but the disk
    if (scribe.unsaved.has(item.sha256)) throw e;
    item.tries = e instanceof LastFailure ? e.tries : item.tries + 1;
    item.waiting = null;
    item.reason = plainReason(e);
    if (item.tries >= TRIES || e instanceof LastFailure) item.state = 'failed';
    await store.save(item);
    log('error', 'item.try-failed', { id, tries: item.tries, state: item.state, error: logText(e) });
    if (item.state === 'failed') await store.clearWork(item.sha256);
    return false;
  }
  log('info', 'item.read', { id, ms: now() - started });
  return true;
}

/**
 * Takes away the note that said a photo was waiting, now that its text is there. False
 * means it could not be taken away, which is logged once for each reason.
 */
async function dropWaitNote({ config, log, owed }: Scribe, { sha256, waitNote }: Item): Promise<boolean> {
  if (!waitNote) return true;
  const id = shortId(sha256);
  const key = `waiting-note ${id}`;
  try {
    const removed = await removeOwn(path.join(config.drop, waitNote.file), waitNote.body);
    log('info', removed ? 'waiting-note.removed' : 'waiting-note.kept', { id });
  } catch (e) {
    const error = logText(e);
    if (owed.get(key) !== error) log('warn', 'waiting-note.not-removed', { id, error });
    owed.set(key, error);
    return false;
  }
  owed.delete(key);
  return true;
}

/** False while the text is still owed. */
async function deliver(scribe: Scribe, item: Item, name: string): Promise<boolean> {
  const { config, store, log } = scribe;
  const written = item.text?.written || await putBeside(scribe, item, 'text', async () => {
    await writeBeside(config.drop, { name, mark: '', id: shortId(item.sha256) }, await store.readText(item.sha256), item.text, async (output) => {
      item.text = output;
      await store.save(item);
    });
  });
  if (!written) return false;
  // the item stays waiting until its note has gone
  if (!await dropWaitNote(scribe, item)) return false;
  Object.assign(item, { state: 'done', waiting: null });
  await store.save(item);
  log('info', 'item.done', { id: shortId(item.sha256) });
  return true;
}

/** Does `act` for each, and logs trouble with one rather than let it stop the rest. Says how many had any, or gave false. */
async function eachApart<T extends { sha256: string }>({ log, signal }: Scribe, each: readonly T[], act: (one: T) => Promise<boolean | void>): Promise<number> {
  let troubled = 0;
  for (const one of each) {
    if (signal.aborted) break;
    try {
      if (await act(one) === false) troubled += 1;
    } catch (e) {
      if (isSetupFault(e)) throw e;
      troubled += 1;
      log('error', 'item.trouble', { id: shortId(one.sha256), error: logText(e) });
    }
  }
  return troubled;
}

/** A failed recording still in the drop folder whose note has been deleted starts afresh. */
async function revive(scribe: Scribe, { present, names }: Look): Promise<number> {
  const { config, store, log } = scribe;
  return eachApart(scribe, present, async ({ sha256 }) => {
    const item = await store.load(sha256);
    if (item?.state !== 'failed' || !item.note?.written) return;
    // it must be missing from the listing too: when the whole folder goes away, so does the note
    if (names?.has(item.note.file) || await exists(path.join(config.drop, item.note.file))) return;
    // a turn that was in doubt is found afresh
    const photo = item.photo?.looks === undefined ? item.photo && { ...item.photo, unmarked: 0 } : null;
    Object.assign(item, { state: 'waiting', tries: 0, reason: null, note: null, waiting: null, asked: 0, photo });
    await store.save(item);
    log('info', 'item.retry', { id: shortId(sha256) });
  });
}

interface Pass { worked: boolean; stuck: number }

/** Whether this item's next step is a question for claude, and it is too soon to ask one. */
const heldBack = ({ readers, hold }: Scribe, item: Item) => hold.held && readers.some((r) => r.suffixes.includes(item.ext) && r.asksClaude?.(item));

/** Every waiting item, and every note still owed. `stuck` counts those that scribe could not deal with. */
async function pass(scribe: Scribe, look: Look, touched: Set<string>): Promise<Pass> {
  let worked = false;
  const { store, hold } = scribe;
  const { items, unread } = await store.list();
  items.sort((a, b) => Number(a.sha256 === hold.blamed) - Number(b.sha256 === hold.blamed));
  const troubled = await eachApart(scribe, items, async (item) => {
    const owed = item.state === 'waiting' || (item.state === 'failed' && !item.note?.written);
    if (!owed || isHeld(scribe, item, look)) return true;
    const name = nameOf(item, look.present);
    if (item.state === 'waiting') {
      const answered = scribe.unsaved.get(item.sha256);
      if (answered) await bank(scribe, item, answered);
      let ready = await store.hasText(item.sha256);
      if (!ready && scribe.idle.has(item.ext)) return true;
      touched.add(item.sha256);
      if (!ready && heldBack(scribe, item)) {
        await keepWaiting(scribe, item, name);
        return true;
      }
      if (!ready) {
        ready = await read(scribe, item, name);
        worked = true;
      }
      if (ready) {
        const delivered = await deliver(scribe, item, name);
        // the text is safe in the store, whether or not it could be put beside the recording
        await store.clearWork(item.sha256);
        return delivered;
      }
    }
    if (item.state === 'failed') await writeNote(scribe, item, name);
    return true;
  });
  return { worked, stuck: unread + troubled };
}

/** With `once`, whether to stop, and whether something was left undone. */
type Ending = 'finished' | 'gave-up' | null;

/** Counts the looks at which nothing was done, no file was settling, and nothing is left but what scribe cannot deal with. */
function createEnding(): (worked: boolean, ripening: number, waiting: number, stuck: number) => Ending {
  let looks = 0;
  return (worked, ripening, waiting, stuck) => {
    if (stuck === 0 || ripening > 0) looks = 0;
    else if (!worked && waiting <= stuck) looks += 1;
    if (looks >= PATIENCE) return 'gave-up';
    return ripening + waiting + stuck === 0 ? 'finished' : null;
  };
}

/** The recordings that were in the drop folder or worked on: a failure among these makes --once exit with 1. */
interface Upshot { touched: Set<string>; gaveUp: boolean }

async function loop(scribe: Scribe): Promise<Upshot> {
  const { config, store, readers, log, signal, now, sleep } = scribe;
  const suffixes = readers.filter((r) => usable(r, config)).flatMap((r) => r.suffixes);
  const intake = createIntake(config.drop, suffixes, store, log, signal, hashFile, [...scribe.idle]);
  const ending = createEnding();
  const touched = new Set<string>();
  const quiet = async () => {
    const { ripening, names } = await intake.look(now());
    return ripening.size === 0 && names !== null;
  };
  // a run that was cut off can leave an hour of decoded sound behind it
  await eachApart(scribe, (await store.list()).items.filter((item) => item.state !== 'waiting'), (item) => store.clearWork(item.sha256));
  while (!signal.aborted) {
    const look = await intake.look(now());
    if (signal.aborted) break;
    for (const { sha256 } of look.present) touched.add(sha256);
    const unrevived = await revive(scribe, look);
    const { worked, stuck } = await pass(scribe, look, touched);
    const waiting = (await store.list()).items.filter((item) => item.state === 'waiting' && !scribe.idle.has(item.ext)).length;
    const end = config.once ? ending(worked, look.ripening.size - look.refused, waiting, stuck + look.refused + unrevived + (look.names ? 0 : 1)) : null;
    if (end === 'gave-up') return { touched, gaveUp: true };
    // work takes long enough for more to have been dropped, so look once more before leaving
    if (end === 'finished' && (!worked || await quiet())) break;
    await sleep(config.everySeconds * 1000, signal);
  }
  return { touched, gaveUp: false };
}

/** Runs until the signal aborts, or with `once` until nothing is left to do. Returns the exit code. */
export async function watch(config: Config, deps: Deps): Promise<number> {
  const release = await takeLock(config.store, deps.log);
  try {
    const store = await openStore(config.store, deps.log, deps.now);
    const drive = (await stat(config.drop)).dev;
    deps.log('info', 'watching', { everySeconds: config.everySeconds, once: config.once });
    const idle = new Set(deps.readers.filter((r) => !usable(r, config)).flatMap((r) => r.suffixes));
    const hold = new Hold(deps.log, deps.now);
    const scribe: Scribe = { ...deps, config, store, run: deps.run ?? runProgram, drive, owed: new Map(), awaited: new Map(), idle, hold, unsaved: new Map() };
    const { touched, gaveUp } = await loop(scribe);
    const failed = (await store.list()).items.filter((item) => item.state === 'failed' && touched.has(item.sha256)).length;
    deps.log('info', 'stopped', { failed, gaveUp, interrupted: deps.signal.aborted });
    return config.once && (failed > 0 || gaveUp) ? 1 : 0;
  } finally {
    await release();
  }
}
