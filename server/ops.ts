// The librarian's channels on the server, for `POST /v1/ops/<channel>`. The same start
// functions the plugin's main half calls register them here, given a host that only collects
// handlers, the server's history in place of the plugin's git layer, and a writer that sends
// every store change through the tree. Nothing here opens a dialog or touches Electron: what
// the plugin showed in a message box is returned, and the window shows it.
import { createHash } from 'node:crypto';
import { validateHoardGitBlameV1, validateHoardGitCheckpointV1, validateHoardPingV1 } from '../src/generated/validators.cjs';
import { checked } from '../src/hoard/checked.ts';
import { CompanionFileError } from '../src/hoard/companion/store.ts';
import { startCompanion } from '../src/hoard/companion/main.ts';
import type { ChannelHost } from '../src/hoard/host.ts';
import { startMarks } from '../src/hoard/marks/main.ts';
import { MarkFileError, randomId, targeted } from '../src/hoard/marks/store.ts';
import { PageRefused } from '../src/hoard/pages/identity.ts';
import { startPages } from '../src/hoard/pages/main.ts';
import { signalPageChanges } from '../src/hoard/pages/signals.ts';
import { startReview } from '../src/hoard/review/main.ts';
import { asDevice, asOp, opId } from './device.ts';
import { ApiError } from './errors.ts';
import { GateRefused } from './history/gate.ts';
import type { OpenLibrary } from './library.ts';
import type { Log } from './log.ts';
import { openOpKeys } from './op-keys.ts';
import { treeWriter } from './writer.ts';

export interface Ops {
  /** The channels served, sorted. */
  readonly channels: readonly string[];
  /**
   * Runs `channel` with `payload`, crediting its writes to `device`. With `key` (the
   * Idempotency-Key header) an op already answered under that key is not run again: the first
   * answer comes back with `replayed: true`.
   */
  run(channel: string, payload: unknown, device?: string, key?: string): Promise<{ result: unknown; seq: number; replayed?: true }>;
  /** Waits for the keys' last write. */
  close(): Promise<void>;
}

type Handler = (payload: unknown) => unknown;

/** Channels that change nothing: a key on one is ignored, since keeping its answer would only cost room. */
const READS: ReadonlySet<string> = new Set([
  'ping', 'git.status', 'git.blame', 'git.findings', 'marks.list', 'pages.list', 'pages.read', 'pages.typed', 'review.owners', 'companion.state',
]);

const asData = (data: unknown): Record<string, unknown> | undefined =>
  (data === undefined ? undefined : data !== null && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : { data });

/** A store's error as the API reports it; anything else is the caller's to log as a 500. */
function apiErrorOf(err: unknown, channel: string): unknown {
  if (err instanceof ApiError) return err;
  if (err instanceof PageRefused) return new ApiError('refused', 409, err.message, { reason: err.code });
  if (err instanceof GateRefused) return new ApiError('gate_refused', 409, err.message, { findings: err.findings });
  if (err instanceof MarkFileError || err instanceof CompanionFileError) return new ApiError('unreadable', 422, err.message);
  // The channels throw TypeError for a payload their schema or their own checks refuse,
  // and RangeError for a mark or a page that is not there.
  if (err instanceof TypeError) return new ApiError('bad_payload', 400, err.message);
  if (err instanceof RangeError) return new ApiError('not_found', 404, err.message);
  return Object.assign(err instanceof Error ? err : new Error(String(err)), { channel });
}

export async function openOps(library: OpenLibrary, options: { log: Log; state: string; keys?: { retentionMs?: number; maxEntries?: number } }): Promise<Ops> {
  const { tree, history } = library;
  const dir = history.repo.library;
  const handlers = new Map<string, Handler>();
  const log = (level: 'error' | 'warn' | 'info' | 'debug', message: string, data?: unknown) => options.log(level, message, asData(data));
  const host: ChannelHost = {
    handle(channel, fn) {
      if (handlers.has(channel)) throw new TypeError(`ops: ${channel} has a handler already`);
      handlers.set(channel, fn);
    },
    log,
    paths: { library: () => dir },
  };
  const writer = treeWriter(dir, tree);
  // The tree tells the history of every write itself, so the stores' wrote() has nothing to add.
  const layer = {
    around: history.around,
    head: () => history.head(),
    held: history.held,
    release: history.release,
    wrote: () => {},
  };

  host.handle('ping', (payload) => checked('ping', validateHoardPingV1, payload));
  host.handle('git.status', () => ({ state: 'tracked', top: history.repo.top }));
  host.handle('git.checkpoint', async (payload) => {
    const { reason } = checked('git.checkpoint', validateHoardGitCheckpointV1, payload);
    await tree.exclusive(() => history.commit(reason));
    return null;
  });
  host.handle('git.blame', (payload) => history.blame(targeted(checked('git.blame', validateHoardGitBlameV1, payload))));
  host.handle('git.findings', () => ({ findings: history.gate.findings(), held: history.gate.held() }));

  const marks = startMarks(host, layer, writer, (prefix) => opId(prefix) ?? randomId(prefix));
  const { store: pages, recovery } = startPages(host, layer, Promise.resolve(), writer);
  // No window holds a page here, so no librarian pair waits on a save; the gate still hears the author's.
  signalPageChanges(pages, history.gate, { landed: () => {} }, log);
  startReview(host, marks, { layer, pages });
  startCompanion(host, layer, marks, pages, writer);
  await asDevice('server', () => recovery);
  const keys = await openOpKeys({ state: options.state, log: options.log, ...options.keys });
  const channels = [...handlers.keys()].sort();
  log('info', 'ops.open', { channels: channels.length });

  async function runNow(channel: string, handler: Handler, payload: unknown, device: string | undefined, key?: string): Promise<{ result: unknown; seq: number }> {
    // The stores read the files themselves, so the tree's refusal is asked for here too. What
    // looks stopped may be the server's own pull, which ends inside its hold: ask again after it.
    if (library.refusal()) {
      const refusal = await tree.exclusive(async () => library.refusal());
      if (refusal) {
        log('info', 'ops.refused', { channel, code: refusal.code, message: refusal.message });
        throw refusal;
      }
    }
    const start = performance.now();
    try {
      const result = await asOp(device, key, async () => handler(payload));
      log('debug', 'ops.run', { channel, device: device ?? null, seq: tree.currentSeq(), ms: Math.round(performance.now() - start) });
      return { result: result ?? null, seq: tree.currentSeq() };
    } catch (err) {
      let reported = apiErrorOf(err, channel);
      // A commit that met an operation stopped since the check above throws git's words, not the tree's refusal.
      if (!(reported instanceof ApiError)) {
        const refusal = library.refusal();
        if (refusal) {
          log('warn', 'ops.failed_while_stopped', { channel, message: String(err) });
          reported = refusal;
        }
      }
      if (reported instanceof ApiError) log('info', 'ops.refused', { channel, code: reported.code, message: reported.message });
      throw reported;
    }
  }

  return {
    channels,
    async run(channel, payload, device, key) {
      const handler = handlers.get(channel);
      if (!handler) throw new ApiError('unknown_op', 404, `no op ${channel}`);
      if (key === undefined || READS.has(channel)) return runNow(channel, handler, payload, device);
      const fingerprint = createHash('sha256').update(`${channel}\n${JSON.stringify(payload)}`).digest('hex');
      const { value, replayed } = await keys.once(key, fingerprint, () => runNow(channel, handler, payload, device, key));
      return replayed ? { ...value, replayed: true } : value;
    },
    close: () => keys.close(),
  };
}
