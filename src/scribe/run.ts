// The loop: look at the drop folder, take what has settled, do what is waiting, sleep.
import path from 'node:path';
import type { Log } from '../../server/log.ts';
import type { Config } from './config.ts';
import { ProgramError, runProgram, type RunProgram } from './exec.ts';
import { Failure, plainReason } from './failure.ts';
import { createIntake, type Present } from './intake.ts';
import { takeLock } from './lock.ts';
import type { Context, Reader } from './reader.ts';
import { exists, writeBeside } from './result.ts';
import { openStore, shortId, type Item, type Store } from './store.ts';

const TRIES = 3;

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

interface Scribe extends Deps { config: Config; store: Store; run: RunProgram }

/** A dropped name that still holds these contents, or the first name they came under. */
const nameOf = (item: Item, present: readonly Present[]) => present.find((p) => p.sha256 === item.sha256)?.name ?? item.names[0];

async function writeNote({ config, store, log }: Scribe, item: Item, name: string): Promise<void> {
  const body = `Scribe could not make a text of "${name}". ${item.reason} It tried ${item.tries} times and has stopped. To try again, delete this note.\n`;
  try {
    await writeBeside(config.drop, `${name}.failed`, body, item.note, async (note) => {
      item.note = note;
      await store.save(item);
    });
    log('info', 'note.written', { id: shortId(item.sha256) });
  } catch (e) {
    log('error', 'note.not-written', { id: shortId(item.sha256), error: (e as Error).message });
  }
}

/** Has a reader make the text, keeps it in the store and writes it beside the recording. */
async function deliver(scribe: Scribe, item: Item, name: string): Promise<void> {
  const { config, store, readers, run, log, signal } = scribe;
  const save = () => store.save(item);
  // once there is a text file, or the start of one, its bytes are those already kept
  if (!item.text) {
    const reader = readers.find((r) => r.suffixes.includes(item.ext));
    if (!reader) throw new Failure('This kind of file is not one scribe can read.', `no reader for ${item.ext}`);
    const context: Context = { config, run, log, signal, save };
    await store.saveText(item.sha256, await reader.read({ item, name, original: store.original(item), work: store.work(item.sha256) }, context));
  }
  const text = await store.readText(item.sha256);
  try {
    await writeBeside(config.drop, name, text, item.text, async (output) => {
      item.text = output;
      await save();
    });
  } catch (e) {
    throw new Failure('The text could not be written beside the recording.', (e as Error).message);
  }
}

async function work(scribe: Scribe, item: Item, name: string): Promise<void> {
  const { store, log, signal, now } = scribe;
  const id = shortId(item.sha256);
  const started = now();
  log('info', 'item.started', { id, tries: item.tries, finishedPieces: item.finished.length });
  try {
    await deliver(scribe, item, name);
    item.state = 'done';
    await store.save(item);
    await store.clearWork(item.sha256);
    log('info', 'item.done', { id, ms: now() - started });
  } catch (e) {
    const fault = e instanceof ProgramError ? e.fault : null;
    if (signal.aborted || fault === 'stopped') {
      log('info', 'item.interrupted', { id });
      return;
    }
    // a program that cannot be started is a fault of the setup: stop, and blame no recording
    if (fault === 'missing') throw e;
    item.tries += 1;
    item.reason = plainReason(e);
    if (item.tries >= TRIES) item.state = 'failed';
    await store.save(item);
    log('error', 'item.try-failed', { id, tries: item.tries, state: item.state, error: (e as Error).message });
    if (item.state !== 'failed') return;
    await store.clearWork(item.sha256);
    await writeNote(scribe, item, name);
  }
}

/** A failed recording still in the drop folder whose note has been deleted starts afresh. */
async function revive({ config, store, log }: Scribe, present: readonly Present[]): Promise<void> {
  for (const { sha256 } of present) {
    const item = await store.load(sha256);
    if (item?.state !== 'failed' || !item.note?.written || await exists(path.join(config.drop, item.note.file))) continue;
    Object.assign(item, { state: 'waiting', tries: 0, reason: null, note: null });
    await store.save(item);
    log('info', 'item.retry', { id: shortId(sha256) });
  }
}

/** Every waiting item, and every note still owed. Says whether it worked on anything. */
async function pass(scribe: Scribe, present: readonly Present[], touched: Set<string>): Promise<boolean> {
  let worked = false;
  for (const item of await scribe.store.list()) {
    if (scribe.signal.aborted) break;
    if (item.state === 'waiting') {
      worked = true;
      touched.add(item.sha256);
      await work(scribe, item, nameOf(item, present));
    } else if (item.state === 'failed' && !item.note?.written) {
      await writeNote(scribe, item, nameOf(item, present));
    }
  }
  return worked;
}

async function loop(scribe: Scribe): Promise<Set<string>> {
  const { config, store, readers, log, signal, now, sleep } = scribe;
  const intake = createIntake(config.drop, readers.flatMap((r) => r.suffixes), store, log);
  /** What is in the drop folder or was worked on: a failure among these makes --once exit with 1. */
  const touched = new Set<string>();
  while (!signal.aborted) {
    const look = await intake.look(now());
    for (const { sha256 } of look.present) touched.add(sha256);
    await revive(scribe, look.present);
    const worked = await pass(scribe, look.present, touched);
    const idle = look.ripening === 0 && (await store.list()).every((item) => item.state !== 'waiting');
    // work takes long enough for more to have been dropped, so look once more before leaving
    if (config.once && idle && (!worked || (await intake.look(now())).ripening === 0)) break;
    await sleep(config.everySeconds * 1000, signal);
  }
  return touched;
}

/** Runs until the signal aborts, or with `once` until nothing is left to do. Returns the exit code. */
export async function watch(config: Config, deps: Deps): Promise<number> {
  const release = await takeLock(config.store, deps.log);
  try {
    const store = await openStore(config.store, deps.log, deps.now);
    deps.log('info', 'watching', { everySeconds: config.everySeconds, once: config.once });
    const scribe: Scribe = { ...deps, config, store, run: deps.run ?? runProgram };
    const touched = await loop(scribe);
    const failed = (await store.list()).filter((item) => item.state === 'failed' && touched.has(item.sha256)).length;
    deps.log('info', 'stopped', { failed, interrupted: deps.signal.aborted });
    return config.once && failed > 0 ? 1 : 0;
  } finally {
    await release();
  }
}
