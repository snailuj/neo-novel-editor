// One history's world: a server with its history on a fake clock, in a fresh hoard, and two
// devices, or three, that reach it through the fault wrapper.
import fs from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';
import { createSync, type Sync } from '../../../src/store/sync/engine.ts';
import { createRemote, type Remote } from '../../../src/store/sync/remote.ts';
import { createServer } from '../../../server/http.ts';
import { openLibrary, type OpenLibrary } from '../../../server/library.ts';
import type { Log } from '../../../server/log.ts';
import { openOps, type Ops } from '../../../server/ops.ts';
import type { SyncStatus } from '../../../server/sync.ts';
import { fakeClock } from '../../unit/server/clock.ts';
import { tempHoard, type Hoard } from '../../unit/server/hoard.ts';
import { tempDir } from '../../unit/server/history/git-support.ts';
import { clientFor, type Client } from '../../unit/server/support.ts';
import { librarianOps, type LibrarianOps } from './device-ops.ts';
import { faultyRemote, newLink, newTally, type Link, type Tally } from './faults.ts';
import { rebaseStopped, setUpOrigin, type Origin } from './origin.ts';
import type { Files } from './oracle.ts';
import { lastKept, newBases, watched, writeRecord, type KeptCopy, type WriteRecord } from './clashes.ts';
import { startingBooks } from './books.ts';
import { newLife, within, type DiskFault, type Life } from './disk.ts';

export type Name = 'A' | 'B' | 'C';
export interface Device { name: Name; root: string; link: Link; sync: Sync; ops: LibrarianOps }

/** A server op stopped part way: `reached` once it gets there, `release` to let it go on. */
export interface Hold { reached: Promise<void>; release(): void }

/** What the next op to ask for HEAD waits on; the server asks between reading a sidecar and writing it. */
interface OpGate { next: (() => Promise<void>) | null }

interface Host {
  library: OpenLibrary; ops: Ops; server: Server; client: Client; time: ReturnType<typeof fakeClock>;
  /** What the disk knows this server by. */
  life: Life;
  /** Resolves if the server dies. */
  died: Promise<void>;
  port: number;
}

/**
 * What an ops queue says in the ordinary course: an op that could not be held goes up as
 * files, a queued op the server refused has its local copy kept aside, and one whose answer
 * was lost waits. An op that waits for good shows up as Unsettled.
 */
const EXPECTED_OPS_LOG = /^\S+ (?:ran here only:|queued at \S+ (?:was refused by the server|waits, with))/;

export const expected = (source: string, message: string): boolean =>
  source === 'sync clash' || (source === 'sync ops' && EXPECTED_OPS_LOG.test(message));

/** A device's own line about a file whose call the harness lost again and again. */
export const isRepeated = ({ repeated }: Link, message: string): boolean =>
  /: harness: the (?:reply|request) was lost$/.test(message) && repeated.has(message.slice(0, message.indexOf(' ')));

/** A device's own line about a write the harness failed, or about the file it walled off. */
const askedFor = (link: Link, message: string): boolean =>
  isRepeated(link, message) || message.includes('harness: injected') || (link.wall !== null && (link.wall.path === null ? /^\S+ could not be synced/.test(message) : message.startsWith(`${link.wall.path} `)));

/** Whether something between device and server answers the puts of `p`. */
const putWall = ({ wall }: Link, p: string): boolean => wall !== null && (wall.on ?? 'put') === 'put' && (wall.path ?? p) === p;

/** Each write the server tells its history of is the asking device's. */
function creditWrites({ history }: OpenLibrary, written: WriteRecord): void {
  const wrote = history.wrote.bind(history);
  history.wrote = (device) => { written.by(device ?? 'server'); wrote(device); };
}

/** `byOp` holds a refused op's files while the store gives them up. */
function markRefusedOps(sync: Sync, byOp: Set<string>): void {
  const release = sync.release.bind(sync);
  sync.release = async (touched, server, refused) => {
    if (refused !== null) for (const t of touched) byOp.add(t.path);
    try { return await release(touched, server, refused); } finally { byOp.clear(); }
  };
}

/** A conflict with the remote is the server's to report; a failed abort only when the harness made it fail. */
const expectedServerError = (msg: string, sticking: boolean): boolean =>
  msg.startsWith('sync.conflict') || (sticking && msg.startsWith('sync.rebase_stuck'));

/** Longer than any history, so no timer of an engine or a server ever fires by itself. */
const NEVER_MS = 2 ** 31 - 1;
/** Any time will do, so long as it is no time before the epoch. */
const DEVICE_START_MS = Date.UTC(2027, 0, 1);
const IDLE_SECONDS = 60;
/** Far longer than a history's idle steps add up to, so the sync runs only when a step asks. */
const SYNC_SECONDS = 100_000;

/** A server on the hoard, its calls under `life`; `onDeath` is told once a fault has ended it. */
async function openHost(hoard: Hoard, log: Log, gate: OpGate, onDeath: () => void): Promise<Host> {
  let die = () => {};
  const died = new Promise<void>((resolve) => { die = resolve; });
  let server: Server | null = null;
  const life = newLife({ library: path.join(hoard.repo, hoard.library), state: hoard.state }, () => {
    // its callers hear the connection drop, as when a process goes
    server?.closeAllConnections();
    server?.close();
    onDeath();
    die();
  });
  const host = await within(life, () => startServer(hoard, log, gate));
  server = host.server;
  // kept, as a closed server has no address: a call to a dead one is refused like any other
  const { port } = server.address() as { port: number };
  return { ...host, life, died, port };
}

async function startServer(hoard: Hoard, log: Log, gate: OpGate): Promise<Omit<Host, 'life' | 'died' | 'port'>> {
  const time = fakeClock();
  const library = await openLibrary({
    repo: hoard.repo, library: hoard.library, state: hoard.state, log, clock: time.clock,
    author: { name: 'Fuzz', email: 'fuzz@example.invalid' }, librarian: { name: 'Librarian', email: 'librarian@example.invalid' },
    idleSeconds: IDLE_SECONDS, syncSeconds: SYNC_SECONDS,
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
  const ops = await openOps({ ...library, history: { ...library.history, head } }, { log, state: hoard.state });
  const server = createServer(library.tree, { log, ops });
  // Longer than a step may take, so an idle socket never closes under a device and passes for a fault.
  server.keepAliveTimeout = 10 * 60_000;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { library, ops, server, client: clientFor(server, 'oracle'), time };
}

async function closeHost(host: Host): Promise<void> {
  if (host.life.dead) {
    // nothing of a dead server is waited for: its queue never moves again
    host.library.sync.stop();
    return;
  }
  host.server.closeAllConnections();
  await new Promise((resolve) => host.server.close(resolve));
  await host.ops.settled();
  await host.ops.close();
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

/** How a rebase came to stick: in the server's own sync, or in a pull run by hand. */
export type StuckMode = 'abort-fails' | 'by-hand';

export interface World {
  devices: Record<'A' | 'B', Device>;
  /** Those two, and the third where there is one: only a free stretch has it do anything but tick and look. */
  all: Device[];
  origin: Origin;
  /** The server's clone. */
  repo: string;
  /** Where the running server answers. */
  url(): string;
  /** Paths the last `serverFiles` was listed but refused as not there. */
  unservable: string[];
  /** Set while a rebase sits in the server's clone. */
  stuck: StuckMode | null;
  /** Lets the server's sync timer fire, and waits for the cycle. */
  sync(): Promise<void>;
  syncStatus(): SyncStatus;
  /** Tries to leave the server's clone in a stopped rebase; `stuck` says whether it did. */
  stick(mode: StuckMode): Promise<void>;
  /** The person's abort; returns the files they had to move out of its way. */
  unstick(): string[];
  /** Told of each send of a file, or of its delete (null); what it returns is called once the server has that. */
  onSend: ((device: Name, p: string, text: string | null) => () => void) | null;
  /** Told of each file that was refused with an answer, whether the server's or that of something before it: a call that was lost had none, and a stale one is no refusal. */
  onRefusal: ((device: Name, p: string, text: string) => void) | null;
  tally: Tally & { mergeRefused: number; serverMerged: number; commitFailed: number };
  /** Errors the server logged and problems an engine logged: none is expected. */
  problems: string[];
  /** Throws the device's engine away without saving and opens another on the same folder. */
  restartDevice(d: Device): void;
  restartServer(): Promise<void>;
  /** Sets the fault the running server's disk calls will meet, or takes it away with null. */
  armDisk(fault: DiskFault | null): void;
  /** Whether a disk fault has ended the server, so a new one is needed. */
  serverDead(): boolean;
  /** What disk faults struck, over every server this world had. */
  struck(): string[];
  /** How many of those hit between a merge and the end of its save. */
  struckInMerge(): number;
  /** Every copy a device has kept aside, classed by why. */
  keptCopies(): KeptCopy[];
  /** Stops the next server op that asks for HEAD (marks.add does, after its read). */
  holdNextOp(): Hold;
  /** Lets the server's idle commit run. */
  idle(): Promise<void>;
  serverSeq(): number;
  /** Moves the devices' clock on. The server has a clock of its own, which only its own steps move. */
  passTime(ms: number): void;
  /** False: from now on the server is one from before the save ids. */
  hearIds(on: boolean): void;
  hearsIds(): boolean;
  /** The server's live files, as a client is given them. */
  serverFiles(): Promise<Files>;
  close(): Promise<void>;
}

/** `saveIds` false: the server is one from before the save ids, which hears none. `three`: there is a third device. */
export interface WorldOptions { saveIds?: boolean; three?: boolean }

/** The server as one from before the save ids: it hears none. A client that looks for word of them in the answers finds none there either. */
const withoutIds = (r: Remote): Remote => ({
  ...r,
  async put(p, bytes, base) {
    const out = await r.put(p, bytes, base);
    delete (out as { knowsIds?: true }).knowsIds;
    return out;
  },
});

const textOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString('utf8');

/** The server's word that it has a device's send goes to `sends` too. */
const told = (r: Remote, sends: (p: string, text: string | null) => (() => void) | undefined): Remote => {
  const after = async <T extends { ok: boolean }>(p: string, text: string | null, send: () => Promise<T>): Promise<T> => {
    const has = sends(p, text);
    const out = await send();
    if (out.ok) has?.();
    return out;
  };
  return { ...r, put: (p, bytes, ...rest) => after(p, textOf(bytes), () => r.put(p, bytes, ...rest)), remove: (p, base) => after(p, null, () => r.remove(p, base)) };
};

export async function openWorld({ saveIds = true, three = false }: WorldOptions = {}): Promise<World> {
  const cleanups: (() => void)[] = [];
  const t = { after: (fn: () => void) => { cleanups.push(fn); } };
  const hoard = tempHoard(t);
  const origin = setUpOrigin(hoard.repo, hoard.root, hoard.library, startingBooks());
  const problems: string[] = [];
  const tally = { ...newTally(), mergeRefused: 0, serverMerged: 0, commitFailed: 0 };
  // a rebase is only made to stick on purpose
  let sticking = false;
  const serverLog: Log = (level, msg, data) => {
    const said = level === 'error' ? `server error: ${msg} ${JSON.stringify(data)}` : '';
    // the server's own line about a write the harness failed
    if (said.includes('harness: injected')) tally.serverFailed += 1;
    else if (said && !expectedServerError(msg, sticking)) problems.push(said);
    if (msg === 'merge.refused') tally.mergeRefused += 1;
    if (msg === 'history.commit.failed') tally.commitFailed += 1;
    if (msg === 'merge') merged(data as { server: string; merged: string });
    written.logged(msg, data);
  };
  /** The server has merged; a result it holds already is filed with nothing written. */
  function merged(out: { server: string; merged: string }): void {
    tally.serverMerged += 1;
    const life = lives.at(-1);
    if (life && out.merged !== out.server) life.merging = true;
  }
  const gate: OpGate = { next: null };
  const written = writeRecord();
  const kept: KeptCopy[] = [];
  const lives: Life[] = [];
  const open = async () => {
    const opened = await openHost(hoard, serverLog, gate, () => { tally.serverDown = true; });
    lives.push(opened.life);
    creditWrites(opened.library, written);
    tally.serverDown = false;
    return opened;
  };
  let host = await open();
  // the devices' clock: only steps move it, so a history waits the same however slow the machine is
  let time = DEVICE_START_MS;
  let idsHeard = saveIds;
  const now = () => time;
  const engines: { sync: Sync; isDead(): boolean }[] = [];

  function engine(name: Name, root: string, link: Link): Pick<Device, 'sync' | 'ops'> {
    const bases = newBases();
    // the files the op now being given up holds, so their copies are told from a refused file's
    const byOp = new Set<string>();
    const real = () => watched(createRemote({ url: world.url(), device: name, timeoutMs: 60_000 }), bases, (p, bytes) => written.sent(name, p, bytes));
    const log = (source: string, detail: unknown) => {
      if (source === 'sync clash') {
        const copy = lastKept(root, name, bases, written, byOp, (p) => putWall(link, p));
        if (copy) kept.push(copy);
      }
      const message = detail instanceof Error ? detail.message : String(detail);
      if (!expected(source, message) && !askedFor(link, message)) problems.push(`device ${name} logged ${source}: ${message}`);
    };
    const heard = (): Remote => { const r = told(real(), (p, text) => world.onSend?.(name, p, text)); return idsHeard ? r : withoutIds(r); };
    const remote = faultyRemote(heard, link, tally);
    const sync = createSync({ root, log, remote, saveDelayMs: NEVER_MS, nudgeDelayMs: NEVER_MS, now });
    markRefusedOps(sync, byOp);
    engines.push({ sync, isDead: remote.isDead });
    return { sync, ops: librarianOps(root, sync, log, now) };
  }
  function device(name: Name): Device {
    const root = tempDir(t, `neo-fuzz-${name}-`);
    const link = newLink();
    link.refused = (p, bytes) => world.onRefusal?.(name, p, textOf(bytes));
    return { name, root, link, ...engine(name, root, link) };
  }

  /** Work the harness asks of the server, run as its own; over once it is done or the server dies. */
  const asServer = (work: () => Promise<void>) => within(host.life, () => Promise.race([work(), host.died]));
  const sync = () => asServer(async () => {
    await host.time.advance(SYNC_SECONDS * 1000);
    await host.library.sync.settled();
    await host.library.history.drained();
  });

  const devices = { A: device('A'), B: device('B') };
  const world: World = {
    devices,
    all: [devices.A, devices.B, ...(three ? [device('C')] : [])],
    origin,
    repo: hoard.repo,
    url: () => `http://127.0.0.1:${host.port}`,
    unservable: [],
    stuck: null,
    onSend: null,
    onRefusal: null,
    sync,
    syncStatus: () => host.library.sync.status(),
    async stick(mode) {
      if (mode === 'by-hand') {
        // the server commits what it holds, so the pull has nothing uncommitted to refuse
        await world.idle();
        origin.pullByHand();
        tally.holding = rebaseStopped(hoard.repo);
        await sync();
      } else {
        sticking = true;
        tally.holding = true;
        await origin.whileAbortFails(sync);
        sticking = false;
      }
      tally.holding = rebaseStopped(hoard.repo);
      world.stuck = tally.holding ? mode : null;
    },
    unstick() {
      const moved = origin.abortRebase();
      world.stuck = null;
      tally.holding = false;
      return moved;
    },
    tally,
    problems,
    restartDevice(d) { Object.assign(d, engine(d.name, d.root, d.link)); },
    async restartServer() {
      await closeHost(host);
      host = await open();
      // a restart aborts a rebase the server itself began
      if (world.stuck && !rebaseStopped(hoard.repo)) {
        world.stuck = null;
        tally.holding = false;
      }
    },
    holdNextOp() {
      let release = () => {};
      let arrived = () => {};
      const reached = new Promise<void>((resolve) => { arrived = resolve; });
      const held = new Promise<void>((resolve) => { release = resolve; });
      gate.next = () => { arrived(); return held; };
      return { reached, release: () => { gate.next = null; release(); } };
    },
    armDisk(fault) {
      host.life.fault = fault;
      host.life.merging = false;
      if (!fault) host.life.failing = null;
    },
    serverDead: () => host.life.dead,
    struck: () => lives.flatMap((life) => life.struck),
    struckInMerge: () => lives.reduce((n, life) => n + life.struckInMerge, 0),
    keptCopies: () => kept,
    idle: () => asServer(async () => {
      await host.time.advance(IDLE_SECONDS * 1000 + 1);
      await host.library.history.drained();
    }),
    passTime(ms) { time += ms; },
    hearIds(on) { idsHeard = on; },
    hearsIds: () => idsHeard,
    serverSeq: () => host.library.tree.currentSeq(),
    async serverFiles() {
      const live: Files = new Map();
      world.unservable = [];
      for (let since = 0, more = true; more;) {
        const page = (await host.client.changes(since, 5000)).json as { seq: number; more: boolean; changes: { path: string; version: string | null }[] };
        for (const c of page.changes) {
          if (c.version === null) continue;
          const reply = await host.client.get(c.path);
          if (reply.status === 404) world.unservable.push(c.path);
          else if (reply.status !== 200) throw new Error(`reading ${c.path}: ${reply.status} ${reply.body.toString('utf8')}`);
          else live.set(c.path, reply.body);
        }
        ({ seq: since, more } = page);
      }
      return live;
    },
    async close() {
      // Stopping saves each index and clears its timers; the folders go next.
      // A crashed engine may wait on a call that never answers, so nothing waits for it.
      for (const { sync, isDead } of engines) {
        const stopped = sync.stop();
        if (isDead()) stopped.catch(() => undefined); else await stopped;
      }
      await closeHost(host);
      for (const fn of cleanups.reverse()) fn();
    },
  };
  return world;
}
