// The librarian's channels on the server, for `POST /v1/ops/<channel>`. The same start
// functions the plugin's main half calls register them here, given a host that only collects
// handlers, the server's history in place of the plugin's git layer, and a writer that sends
// every store change through the tree. Nothing here opens a dialog or touches Electron: what
// the plugin showed in a message box is returned, and the window shows it.
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { validateHoardGitBlameV1, validateHoardGitCheckpointV1, validateHoardGitCreditV1, validateHoardPingV1, validateHoardRippleAskV1, validateHoardRippleDecideV1, validateHoardRippleRunV1 } from '../src/generated/validators.cjs';
import { checked } from '../src/hoard/checked.ts';
import { CompanionFileError } from '../src/hoard/companion/store.ts';
import { startCompanion } from '../src/hoard/companion/main.ts';
import type { ChannelHost } from '../src/hoard/host.ts';
import { startMarks } from '../src/hoard/marks/main.ts';
import { MarkFileError, randomId, targeted } from '../src/hoard/marks/store.ts';
import { PageRefused, parseId } from '../src/hoard/pages/identity.ts';
import { startPages } from '../src/hoard/pages/main.ts';
import { signalPageChanges } from '../src/hoard/pages/signals.ts';
import { startReview } from '../src/hoard/review/main.ts';
import { ListError } from '../src/hoard/wiki/import-list.ts';
import { ownerOf } from '../src/hoard/review/owner.ts';
import { Ripple, type Steady } from '../src/hoard/ripple/engine.ts';
import { topUp } from '../src/hoard/ripple/embed-cli.ts';
import { EmbedderMissing, GEMMA, loadEmbedder, type EmbedOptions } from '../src/hoard/ripple/embedder.ts';
import type { Embed } from '../src/hoard/ripple/shortlist.ts';
import { describeRun } from '../src/hoard/ripple/summary.ts';
import { asDevice, asOp, opId } from './device.ts';
import { ApiError } from './errors.ts';
import { refuseLinked } from './folders.ts';
import { GateRefused } from './history/gate.ts';
import { serverImport } from './import.ts';
import { openJobs, type OpJob } from './jobs.ts';
import type { OpenLibrary } from './library.ts';
import type { Log } from './log.ts';
import { openOpKeys } from './op-keys.ts';
import { checkPath } from './paths.ts';
import { treeWriter } from './writer.ts';

/** A long op's answer: the job to ask after (202). */
export interface Started { job: Pick<OpJob, 'id' | 'channel' | 'state' | 'startedAt'>; seq: number }

export interface Ops {
  /** The channels served, sorted. */
  readonly channels: readonly string[];
  /**
   * Runs `channel` with `payload`, crediting its writes to `device`; a long op answers with its
   * job. With `key` (the Idempotency-Key header) an op already answered under that key is not
   * run again: the first answer, a long op's job included, comes back with `replayed: true`.
   */
  run(channel: string, payload: unknown, device?: string, key?: string): Promise<({ result: unknown; seq: number } | Started) & { replayed?: true }>;
  /** A job a long op started, running or ended. */
  job(id: string): OpJob;
  /** Resolves once no job is running. */
  settled(): Promise<void>;
  /** Waits for the keys' last write. */
  close(): Promise<void>;
}

type Handler = (payload: unknown) => unknown;

/**
 * The ops that can outrun a request, each with when it runs as a job (always, unless it
 * says). A job checks its payload before it starts, so a bad one is still a 400 at once.
 */
interface Long { check(payload: unknown): void; long(payload: unknown): boolean; key?(payload: unknown): string }

/** Channels that change nothing: a key on one is ignored, since keeping its answer would only cost room. */
const READS: ReadonlySet<string> = new Set([
  'ping', 'git.status', 'git.blame', 'git.findings', 'marks.list', 'pages.list', 'pages.read', 'pages.typed', 'review.owners', 'companion.state',
  'ripple.overview', 'pages.names', 'pages.backlinks', 'pages.dead-names',
]);

const asData = (data: unknown): Record<string, unknown> | undefined =>
  (data === undefined ? undefined : data !== null && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : { data });

/** A store's error as the API reports it, naming a file by its path inside `library`; anything else is the caller's to log as a 500. */
function apiErrorOf(err: unknown, channel: string, library: string): unknown {
  const reported = storeErrorOf(err, channel);
  if (reported === err || !(reported instanceof ApiError)) return reported;
  const named = err instanceof MarkFileError || err instanceof CompanionFileError
    ? reported.message.replaceAll(err.file, path.relative(library, err.file).split(path.sep).join('/'))
    : reported.message;
  return new ApiError(reported.code, reported.status, named.replaceAll(library + path.sep, ''), reported.extra);
}

function storeErrorOf(err: unknown, channel: string): unknown {
  if (err instanceof ApiError) return err;
  if (err instanceof PageRefused) return new ApiError('refused', 409, err.message, { reason: err.code });
  if (err instanceof GateRefused) return new ApiError('gate_refused', 409, err.message, { findings: err.findings });
  if (err instanceof MarkFileError || err instanceof CompanionFileError) return new ApiError('unreadable', 422, err.message);
  // The channels throw TypeError for a payload their schema or their own checks refuse,
  // and RangeError for a mark or a page that is not there.
  if (err instanceof TypeError) return new ApiError('bad_payload', 400, err.message);
  if (err instanceof ListError) return new ApiError('bad_list', 400, err.message);
  if (err instanceof RangeError) return new ApiError('not_found', 404, err.message);
  return Object.assign(err instanceof Error ? err : new Error(String(err)), { channel });
}

export interface OpsOptions {
  log: Log;
  /** The server's state folder, outside the library; op keys and job records are kept in it. */
  state: string;
  /** How long and how many op keys are kept. */
  keys?: { retentionMs?: number; maxEntries?: number };
  /**
   * Ripple's meaning model: the device it runs on, the folder its vectors are cached in
   * (outside the library), and, for a test, what loads it. By default it runs on the CPU
   * with its cache in the state folder.
   */
  embed?: { device: string; cache: string; load?: (o: EmbedOptions) => Promise<Embed> };
  /** The old vault's checkout, for Import List lists that read from it. */
  oldVault?: string;
}

export async function openOps(library: OpenLibrary, options: OpsOptions): Promise<Ops> {
  const { tree, history } = library;
  const { library: dir, serves } = history.repo;
  const refuseLinks = () => refuseLinked(dir);
  const handlers = new Map<string, Handler>();
  const longs = new Map<string, Long>();
  const log = (level: 'error' | 'warn' | 'info' | 'debug', message: string, data?: unknown) => options.log(level, message, asData(data));
  const host: ChannelHost = {
    handle(channel, fn) {
      if (handlers.has(channel)) throw new TypeError(`ops: ${channel} has a handler already`);
      handlers.set(channel, fn);
    },
    log,
    paths: { library: () => dir, serves },
  };
  const writer = treeWriter(dir, tree);
  // The tree tells the history of every write itself, so the stores' wrote() has nothing to add.
  const layer = {
    around: history.around,
    head: () => history.head(),
    held: history.held,
    release: history.release,
    handOver: history.handOver,
    wrote: () => {},
  };

  host.handle('ping', (payload) => checked('ping', validateHoardPingV1, payload));
  // where the clone is on the server's disk is not the device's to know
  host.handle('git.status', () => ({ state: 'tracked' }));
  host.handle('git.checkpoint', async (payload) => {
    const { reason } = checked('git.checkpoint', validateHoardGitCheckpointV1, payload);
    await tree.exclusive(() => history.commit(reason));
    return null;
  });
  host.handle('git.credit', async (payload) => {
    const { page, before, after, withdrawn } = checked('git.credit', validateHoardGitCreditV1, payload);
    parseId(page);
    checkPath(page);
    await (withdrawn ? history.uncredit : history.credit)({ path: page, before, after });
    return null;
  });
  host.handle('git.blame', (payload) => history.blame(targeted(checked('git.blame', validateHoardGitBlameV1, payload))));
  host.handle('git.findings', () => ({ findings: history.gate.findings().filter((f) => serves(f.path)), held: history.gate.held().filter(serves) }));

  const marks = startMarks(host, layer, writer, (prefix) => opId(prefix) ?? randomId(prefix));
  const { store: pages, recovery } = startPages(host, layer, refuseLinks(), writer);
  // No window holds a page here, so no librarian pair waits on a save; the gate still hears the author's.
  signalPageChanges(pages, history.gate, { landed: () => {} }, log);
  startReview(host, marks, { layer, pages });
  startCompanion(host, layer, marks, pages, writer);

  // Ripple names its files relative to the library, which is where a device's local copy holds them.
  const shown = (file: string) => path.relative(dir, file).split(path.sep).join('/') || '.';
  // While git is stopped in the clone, a file may hold conflict markers. Rejects then; what
  // looks stopped may be the server's own pull, which ends inside its hold: ask again after it.
  const refuseWhileStopped = async (): Promise<void> => {
    const refusal = library.refusal() && await tree.exclusive(async () => library.refusal());
    if (refusal) throw refusal;
  };
  // A job reads long after its op was let in, and may write long after it read, so what it
  // read is taken only if nothing was stopped just after; else it reads again, or fails.
  const steady: Steady = async (read) => {
    for (;;) {
      const [got] = await Promise.allSettled([read()]);
      if (library.refusal()) await refuseWhileStopped();
      else if (got.status === 'fulfilled') return got.value;
      else throw got.reason;
    }
  };
  // The meaning model loads at the first ripple.embed and then serves every run's packets too.
  const embedding = options.embed ?? { device: 'cpu', cache: path.join(options.state, 'neo-ripple') };
  let model: Promise<Embed> | null = null;
  let loadedModel: Embed | undefined;
  const ripple = new Ripple({
    library: () => dir, pages, marks, writer, shown, steady, log, serves, part: history.repo.folders !== undefined,
    embed: () => loadedModel,
    ownerOf: (root, page) => ownerOf(root, page, log, serves),
    layer: { head: history.head, show: history.show, changed: history.changed, around: history.around, held: history.held, release: history.release, handOver: history.handOver },
    blame: (page) => history.blame({ page }),
  });
  // A run and a top-up both write packets, so one waits for the other.
  let lane: Promise<unknown> = Promise.resolve();
  const inLane = <T>(job: () => Promise<T>): Promise<T> => {
    // a link may have come while it waited
    const next = lane.then(refuseLinks).then(job);
    lane = next.catch(() => {});
    return next;
  };
  host.handle('ripple.run', async (payload) => {
    checked('ripple.run', validateHoardRippleRunV1, payload);
    const summary = await inLane(() => ripple.run());
    return { ...summary, said: describeRun(summary) };
  });
  longs.set('ripple.run', { check: (payload) => checked('ripple.run', validateHoardRippleRunV1, payload), long: () => true });
  host.handle('ripple.embed', (payload) => inLane(async () => {
    checked('ripple.embed', validateHoardRippleRunV1, payload);
    const notes: string[] = [];
    const say = (message: string) => { notes.push(message); log('info', 'ripple.embed', { message }); };
    const t0 = performance.now();
    if (!model) {
      const o: EmbedOptions = { ...GEMMA, device: embedding.device, cacheFile: path.join(embedding.cache, `${GEMMA.model.replace(/[^\w.-]+/g, '_')}-${GEMMA.dtype}.jsonl`) };
      model = (async () => {
        if (!embedding.load) await mkdir(embedding.cache, { recursive: true });
        return (embedding.load ?? ((x) => loadEmbedder(x, say)))(o);
      })();
      model.catch(() => { model = null; }); // a failed load is tried again next time
    }
    let embed: Embed;
    try {
      embed = await model;
    } catch (err) {
      if (err instanceof EmbedderMissing) throw new ApiError('tool_unavailable', 503, `the meaning model ${err.message}`);
      throw err;
    }
    loadedModel = embed;
    const loadMs = Math.round(performance.now() - t0);
    const done = await topUp(dir, embed, say, { writer, shown, steady, serves });
    const ms = Math.round(performance.now() - t0);
    const timing = { device: embedding.device, waiting: done.waiting, written: done.written, loadMs, ms, msPerPacket: done.waiting ? Math.round((ms - loadMs) / done.waiting) : null };
    log('info', 'ripple.embed.timing', timing);
    return { ...timing, notes };
  }));
  longs.set('ripple.embed', { check: (payload) => checked('ripple.embed', validateHoardRippleRunV1, payload), long: () => true });
  host.handle('ripple.ask', (payload) => ripple.ask(checked('ripple.ask', validateHoardRippleAskV1, payload)));
  host.handle('ripple.decide', (payload) => {
    const { id, decision } = checked('ripple.decide', validateHoardRippleDecideV1, payload);
    return ripple.decide(id, decision);
  });
  host.handle('ripple.overview', () => ripple.overviewOfPart());

  const importer = serverImport({
    sources: { hoard: history.repo.top, ...(options.oldVault ? { oldVault: options.oldVault } : {}) },
    library: dir, writer, history, tree, pages, marks, ripple, refusal: library.refusal, log, serves,
  });
  host.handle('wiki.import', (payload) => importer.run(payload));
  // the same list asked again gets the running import; another list waits for it to end
  longs.set('wiki.import', { check: (payload) => importer.applies(payload), long: (payload) => importer.applies(payload), key: (payload) => JSON.stringify(payload) });
  await asDevice('server', () => recovery);
  const keys = await openOpKeys({ state: options.state, scope: tree.scope, log: options.log, ...options.keys });
  const channels = [...handlers.keys()].sort();
  log('info', 'ops.open', { channels: channels.length });

  // An op or a job that met git stopped part way may fail in words of its own (a log that holds
  // conflict markers does not parse, git refuses a commit), so it reports the tree's refusal.
  const reportedOf = (err: unknown, channel: string): unknown => {
    const reported = apiErrorOf(err, channel, dir);
    const refusal = reported instanceof ApiError ? null : library.refusal();
    if (!refusal) return reported;
    log('warn', 'ops.failed_while_stopped', { channel, message: String(err) });
    return refusal;
  };

  // Job records live in the state folder, so a poll after a restart finds them.
  const jobs = await openJobs({ scope: tree.scope, log: options.log, seq: () => tree.currentSeq(), reported: reportedOf, dir: path.join(options.state, 'ops-jobs') });

  /** Whether `payload` runs `channel` as a job; a payload the op refuses is its 400 at once. */
  function isLong(channel: string, payload: unknown): boolean {
    const long = longs.get(channel);
    if (!long) return false;
    try {
      long.check(payload);
      return long.long(payload);
    } catch (err) {
      throw apiErrorOf(err, channel, dir);
    }
  }

  async function runNow(channel: string, handler: Handler, payload: unknown, device: string | undefined, key?: string, fp?: string): Promise<({ result: unknown; seq: number } | Started) & { replayed?: true }> {
    // The stores read the files themselves, so the tree's refusals are asked for here too.
    await refuseWhileStopped().then(refuseLinks).catch((err: unknown) => {
      if (err instanceof ApiError) log('info', 'ops.refused', { channel, code: err.code, message: err.message });
      throw err;
    });
    if (isLong(channel, payload)) {
      // A long op's key is kept with its job, not as an answer: a retry gets the job back,
      // unless the job failed in a way that passes on its own, and then it runs again.
      const idem = key !== undefined && fp !== undefined ? { key, fp } : undefined;
      if (idem && keys.has(idem.key)) throw new ApiError('key_reused', 422, `idempotency key ${idem.key} was used for a different op or payload`);
      const prior = idem ? jobs.forKey(idem.key, idem.fp) : null;
      const job = prior ?? jobs.start(channel, () => asOp(device, key, async () => handler(payload), channel), longs.get(channel)!.key?.(payload), idem);
      // a key that joined a job another key started is answered with it as a replay
      const replayed = prior !== null || (idem !== undefined && job.idems?.[0]?.key !== idem.key);
      return { job: { id: job.id, channel: job.channel, state: job.state, startedAt: job.startedAt }, seq: tree.currentSeq(), ...(replayed ? { replayed: true as const } : {}) };
    }
    const start = performance.now();
    try {
      const result = await asOp(device, key, async () => handler(payload), channel);
      log('debug', 'ops.run', { channel, device: device ?? null, seq: tree.currentSeq(), ms: Math.round(performance.now() - start) });
      return { result: result ?? null, seq: tree.currentSeq() };
    } catch (err) {
      const reported = reportedOf(err, channel);
      if (reported instanceof ApiError) log('info', 'ops.refused', { channel, code: reported.code, message: reported.message });
      throw reported;
    }
  }

  return {
    channels,
    job: (id) => jobs.get(id),
    settled: () => jobs.settled(),
    async run(channel, payload, device, key) {
      const handler = handlers.get(channel);
      if (!handler) throw new ApiError('unknown_op', 404, `no op ${channel}`);
      if (key === undefined || READS.has(channel)) return runNow(channel, handler, payload, device);
      const fingerprint = createHash('sha256').update(`${channel}\n${JSON.stringify(payload)}`).digest('hex');
      if (isLong(channel, payload)) return runNow(channel, handler, payload, device, key, fingerprint);
      // one key names one op: a key a long op's job answers is not a short op's
      if (jobs.forKey(key, fingerprint)) throw new ApiError('key_reused', 422, `idempotency key ${key} was used for a different op or payload`);
      const { value, replayed } = await keys.once(key, fingerprint, () => runNow(channel, handler, payload, device, key));
      return replayed ? { ...value, replayed: true } : value;
    },
    close: () => keys.close(),
  };
}
