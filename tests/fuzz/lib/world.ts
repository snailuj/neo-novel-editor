// One history's world: a server with its history on a fake clock, in a fresh hoard, and two
// devices that reach it through the fault wrapper.
import fs from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';
import { createSync, type Sync } from '../../../src/store/sync/engine.ts';
import { createRemote } from '../../../src/store/sync/remote.ts';
import { createServer } from '../../../server/http.ts';
import { openLibrary, type OpenLibrary } from '../../../server/library.ts';
import type { Log } from '../../../server/log.ts';
import { openOps, type Ops } from '../../../server/ops.ts';
import { fakeClock } from '../../unit/server/clock.ts';
import { tempHoard, type Hoard } from '../../unit/server/hoard.ts';
import { tempDir } from '../../unit/server/history/git-support.ts';
import { clientFor, type Client } from '../../unit/server/support.ts';
import { librarianOps, type LibrarianOps } from './device-ops.ts';
import { faultyRemote, newLink, newTally, type Link, type Tally } from './faults.ts';
import type { Files } from './oracle.ts';

export type Name = 'A' | 'B';
export interface Device { name: Name; root: string; link: Link; sync: Sync; ops: LibrarianOps }

/** A server op stopped part way: `reached` once it gets there, `release` to let it go on. */
export interface Hold { reached: Promise<void>; release(): void }

/** What the next op to ask for HEAD waits on; the server asks between reading a sidecar and writing it. */
interface OpGate { next: (() => Promise<void>) | null }

interface Host { library: OpenLibrary; ops: Ops; server: Server; client: Client; time: ReturnType<typeof fakeClock> }

/**
 * What an ops queue says in the ordinary course: an op that could not be held goes up as
 * files, and a queued op the server refused has its local copy kept aside.
 */
const EXPECTED_OPS_LOG = /^\S+ (?:ran here only:|queued at \S+ was refused by the server)/;

export const expected = (source: string, message: string): boolean =>
  source === 'sync clash' || (source === 'sync ops' && EXPECTED_OPS_LOG.test(message));

/** Longer than any history, so no timer of an engine or a server ever fires by itself. */
const NEVER_MS = 2 ** 31 - 1;
const IDLE_SECONDS = 60;

async function openHost(hoard: Hoard, log: Log, gate: OpGate): Promise<Host> {
  const time = fakeClock();
  const library = await openLibrary({
    repo: hoard.repo, library: hoard.library, state: hoard.state, log, clock: time.clock,
    author: { name: 'Fuzz', email: 'fuzz@example.invalid' }, idleSeconds: IDLE_SECONDS, syncSeconds: 0,
  });
  // The ops get the server's own history but for head(), which waits on the gate when one is
  // armed. The tree takes its version at write time, so a send that lands during the wait is
  // the file the op writes over.
  const head = async () => {
    const wait = gate.next;
    gate.next = null;
    await wait?.();
    return library.history.head();
  };
  const ops = await openOps({ ...library, history: { ...library.history, head } }, { log });
  const server = createServer(library.tree, { log, ops });
  // Longer than a step may take, so an idle socket never closes under a device and passes for a fault.
  server.keepAliveTimeout = 10 * 60_000;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { library, ops, server, client: clientFor(server, 'oracle'), time };
}

async function closeHost(host: Host): Promise<void> {
  host.server.closeAllConnections();
  await new Promise((resolve) => host.server.close(resolve));
  await host.ops.settled();
  await host.library.close();
}

/** Every file under `dir`, by wire path, but for the top folders in `skip`. */
export function readFiles(dir: string, skip: readonly string[] = []): Files {
  const out: Files = new Map();
  const walk = (at: string, rel: string) => {
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      const p = rel === '' ? e.name : `${rel}/${e.name}`;
      if (rel === '' && skip.includes(e.name)) continue;
      if (e.isDirectory()) walk(path.join(at, e.name), p); else out.set(p, fs.readFileSync(path.join(at, e.name)));
    }
  };
  if (fs.existsSync(dir)) walk(dir, '');
  return out;
}

export interface World {
  devices: Record<Name, Device>;
  tally: Tally & { mergeRefused: number };
  /** Errors the server logged and problems an engine logged: none is expected. */
  problems: string[];
  /** Throws the device's engine away without saving and opens another on the same folder. */
  restartDevice(d: Device): void;
  restartServer(): Promise<void>;
  /** Stops the next server op that asks for HEAD (marks.add does, after its read). */
  holdNextOp(): Hold;
  /** Lets the server's idle commit run. */
  idle(): Promise<void>;
  serverSeq(): number;
  /** The server's live files, as a client is given them. */
  serverFiles(): Promise<Files>;
  close(): Promise<void>;
}

export async function openWorld(): Promise<World> {
  const cleanups: (() => void)[] = [];
  const t = { after: (fn: () => void) => { cleanups.push(fn); } };
  const hoard = tempHoard(t);
  const problems: string[] = [];
  const tally = { ...newTally(), mergeRefused: 0 };
  const serverLog: Log = (level, msg, data) => {
    if (level === 'error') problems.push(`server error: ${msg} ${JSON.stringify(data)}`);
    if (msg === 'merge.refused') tally.mergeRefused += 1;
  };
  const gate: OpGate = { next: null };
  let host = await openHost(hoard, serverLog, gate);
  const engines: Sync[] = [];

  function engine(name: Name, root: string, link: Link): Pick<Device, 'sync' | 'ops'> {
    const real = () => createRemote({ url: `http://127.0.0.1:${(host.server.address() as { port: number }).port}`, device: name, timeoutMs: 60_000 });
    const log = (source: string, detail: unknown) => {
      const message = detail instanceof Error ? detail.message : String(detail);
      if (!expected(source, message)) problems.push(`device ${name} logged ${source}: ${message}`);
    };
    const sync = createSync({ root, log, remote: faultyRemote(real, link, tally), saveDelayMs: NEVER_MS, nudgeDelayMs: NEVER_MS });
    engines.push(sync);
    return { sync, ops: librarianOps(root, sync, log) };
  }
  function device(name: Name): Device {
    const root = tempDir(t, `neo-fuzz-${name}-`);
    const link = newLink();
    return { name, root, link, ...engine(name, root, link) };
  }

  return {
    devices: { A: device('A'), B: device('B') },
    tally,
    problems,
    restartDevice(d) { Object.assign(d, engine(d.name, d.root, d.link)); },
    async restartServer() {
      await closeHost(host);
      host = await openHost(hoard, serverLog, gate);
    },
    holdNextOp() {
      let release = () => {};
      let arrived = () => {};
      const reached = new Promise<void>((resolve) => { arrived = resolve; });
      const held = new Promise<void>((resolve) => { release = resolve; });
      gate.next = () => { arrived(); return held; };
      return { reached, release: () => { gate.next = null; release(); } };
    },
    async idle() {
      await host.time.advance(IDLE_SECONDS * 1000 + 1);
      await host.library.history.drained();
    },
    serverSeq: () => host.library.tree.currentSeq(),
    async serverFiles() {
      const live: Files = new Map();
      for (let since = 0, more = true; more;) {
        const page = (await host.client.changes(since, 5000)).json as { seq: number; more: boolean; changes: { path: string; version: string | null }[] };
        for (const c of page.changes) if (c.version !== null) live.set(c.path, (await host.client.get(c.path)).body);
        ({ seq: since, more } = page);
      }
      return live;
    },
    async close() {
      // Stopping saves each index and clears its timers; the folders go next.
      for (const sync of engines) await sync.stop();
      await closeHost(host);
      for (const fn of cleanups.reverse()) fn();
    },
  };
}
