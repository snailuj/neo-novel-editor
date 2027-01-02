import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appendLineDurable, writeFileDurable } from '../durable.ts';
import type { Log } from '../types.ts';
import { STOP_AFTER, SYNC_DIR, type Ahead, type Fetched, type Sent, type Sync, type Touched } from './engine.ts';
import { localPath } from './paths.ts';
import { holdsMore } from './words.ts';
import { SyncOffline, type OpResult, type Remote } from './remote.ts';

// The librarian's write channels (marks, page edits, verdicts) as ops on the server
// (`POST /v1/ops/<channel>`, Librarian-Moves-To-Server), so the server commits them under the
// librarian's identity where they are the librarian's.
//
// Online with nothing queued, an op goes straight to the server, and the pull that follows
// brings its files down before the window has its answer. Otherwise the op runs here on the
// local copy, so the window has a real answer at once, and is queued in .neo-sync/ops.jsonl.
// The files it wrote are held: they are not sent as files, since the op will make them on
// the server. Queued ops go up in order on each tick. Ids the server gives in place of the
// ones made here (a new mark's) are remembered and put into the later ops that name them.
// Once an op is done the server's copy of its files replaces the local one; a refused op's
// local files are kept aside under .neo-sync/clashes/ first.
//
// Every send of one op carries the same Idempotency-Key, a random token written on the op's
// line (op ids start again after a compaction, so they cannot be the key). A send whose answer
// was lost (a timeout, a crash before the answer was written down) is sent again under that key,
// and the server answers it from its record instead of running it twice. A server from before
// the keys ignores the header, and a lost answer there can still repeat the op.
//
// What the writer does to a note (`isWriters`) is an op only while the server answers. Otherwise it
// is a file, as their chapters are: it goes up in its own time, whatever the queue waits for, and
// is merged with another device's edits, where an op on a page changed since would only be stale.
//
// A rename of a page stays an op when the page, or one that links to it, has words that have not gone:
// what other devices put on the page meanwhile, a comment say, moves only with the server's own rename.
// Those words are kept as they were before the rename and go up as files right before it (`ahead`).
//
// A librarian edit of a page can end up inside a file instead: the page had unsent words, the op was
// let go, or the server refused it and the writer had typed on the page since. The server is then told
// of the edit (`git.credit`) right before it is sent that file, so its commit gives those lines to the
// librarian. This is not queued with the ops, since the file does not wait for them; and a server that
// will not take it still gets the file. One that gives no answer is asked again
// under the same key, a few ticks long.
//
// A send the server puts off (one of the few refusals that pass, or no answer) leaves that op at
// the head of the queue for the next tick; the ops behind it wait, so the order holds, and the
// pull and the file sends go on. An op that is done on the server and whose files cannot be
// brought down yet (a locked page, a refused fetch) keeps only those files held: the ops behind it go up.

// An op about a page the server does not list (`offList`) is no op: the server would say there is no
// such page. It runs here, and its files wait for their names as any file does (engine.ts). The same
// goes for one queued before the name came off the list, and what it wrote elsewhere goes up as files.

/** How often a git.credit that gets no answer is sent, a push apart, before its page goes up without it. */
const CREDIT_TRIES = 5;

export const QUEUED_CHANNELS: ReadonlySet<string> = new Set([
  'marks.add', 'marks.reply', 'marks.state',
  'pages.write', 'pages.create', 'pages.rename', 'pages.edit',
  'review.verdict', 'companion.quiet',
]);

/** The writer's own change to the words of a note. A rename stays with the ops: it rewrites the links in other pages too. */
const isWriters = (channel: string, payload: unknown): boolean =>
  channel === 'pages.write' || channel === 'pages.create' || (channel === 'pages.edit' && (payload as { as?: unknown } | null)?.as === 'author');

/** An edit of a page that is not the writer's own. */
const isLibrarianEdit = (channel: string, payload: unknown): payload is { page: string; before: string; after: string } =>
  channel === 'pages.edit' && !isWriters(channel, payload);

/** The path of the page an op changes; null for one that makes a page, or is about something else. */
const pageOf = (payload: unknown): string | null => {
  const { page, id } = (payload ?? {}) as { page?: unknown; id?: unknown };
  return typeof page === 'string' ? page : typeof id === 'string' ? id : null;
};

/** Every page and chapter an op names, in each way a channel names one (schemas/ipc). */
function pagesNamed(payload: unknown): string[] {
  const { tree, path: made, newPath, bookId, chId } = (payload ?? {}) as Record<string, unknown>;
  const page = pageOf(payload);
  return [
    page,
    typeof tree === 'string' && typeof made === 'string' ? `${tree}/${made}` : null,
    // a rename stays inside the page's own tree
    page !== null && typeof newPath === 'string' ? `${page.slice(0, page.indexOf('/'))}/${newPath}` : null,
    typeof bookId === 'string' && typeof chId === 'string' ? `${bookId}/chapters/${chId}.html` : null,
  ].filter((p) => p !== null);
}

/** A server that does not serve this op: one from before Librarian-Moves-To-Server, one not set up for ops (503 tool_unavailable), or a channel it leaves to the device. */
const notServed = (out: Exclude<OpResult, { ok: true }>) => out.code === 'unknown_op' || out.code === 'tool_unavailable' || (out.status === 404 && /^no route /.test(out.message ?? ''));

/**
 * An error in the library server's own form is its verdict on the op, and final: sending again
 * cannot change it, so the op is refused, kept aside and recorded, and the queue moves on. Only
 * the codes in the two sets below pass, and leave the op at the head of the queue to send again.
 * It always goes under the same key: once a send may have reached the server, a new key could run
 * the op twice, and #39 keeps nothing under the key for these. Pulls and file sends go on.
 * - `PUT_OFF_CODES`, and a `{ ok: false }` answer whose reason is in `RESULT_PUT_OFF`, count as
 *   put-offs. After `PUT_OFF_TRIES` over at least `PUT_OFF_MS` the op is refused as well, so a
 *   stale op, or one that breaks the server each time (internal), never blocks the queue for good.
 * - `WAIT_CODES` say the server itself is stuck. They are waited out for as long as that lasts and
 *   never use up a try. So is every answer that is not the library server's (no answer, a proxy's
 *   error), which remote.ts throws as SyncOffline.
 */
const PUT_OFF_CODES = new Set(['busy', 'stale', 'internal']);
const WAIT_CODES = new Set(['rebase_in_progress']);
const isFinal = (out: Exclude<OpResult, { ok: true }>) => !PUT_OFF_CODES.has(out.code) && !WAIT_CODES.has(out.code);
const PUT_OFF_TRIES = 20;
/** `{ ok: false }` answers whose reason can change on a later send (#39 does not keep them under the key); any other reason is final. */
const RESULT_PUT_OFF = new Set(['stale', 'held']);
const failedResult = (result: unknown): string | null => {
  if (!result || typeof result !== 'object' || (result as { ok?: unknown }).ok !== false) return null;
  const reason = (result as { reason?: unknown }).reason;
  return typeof reason === 'string' ? reason : 'unknown';
};
/** Why an op did nothing on the server; null for one that ran. An answer of { ok: false } is a refusal by another name. */
const turnedAway = (out: OpResult): string | null => (out.ok ? failedResult(out.result) : `${out.status} ${out.code}`);
/** A refusal that a later send may not meet. */
const mayPass = (out: OpResult): boolean => (out.ok ? RESULT_PUT_OFF.has(failedResult(out.result) ?? '') : PUT_OFF_CODES.has(out.code));
const PUT_OFF_MS = 60 * 60_000;

/** How long a learned id is kept: past this, no window still holds the local id. */
const IDS_KEPT_MS = 7 * 24 * 60 * 60_000;
const IDS_MAX = 10_000;

interface QueuedOp { id: number; key: string; channel: string; payload: unknown; local: unknown; touched: Touched[]; ahead?: (Ahead & { went?: true })[]; at: string }
/** A librarian edit that goes up inside its page's file. */
interface Credit { credit: string; page: string; before: string; after: string; at: number; /** its place among the ops */ n: number; /** the server knows of it; it stays here until the page is there */ told?: true; /** the page was refused, which the server is still to hear */ refused?: true }
type Line = QueuedOp | Credit | { told: string } | { unsent: string } | { credited: string } | { done: number } | { sent: number; result: unknown; refused?: string } | { ids: Record<string, string>; at: number }
  | { putOff: number; at: number } | { went: number; path: string } | { left: number; touched: Touched[] };
type Queued = QueuedOp & { sent?: { result: unknown; refused?: string }; putOffs?: number; firstPutOff?: number };

export class OpRefused extends Error {
  readonly code: string;
  readonly reason?: string;
  constructor(channel: string, out: Exclude<OpResult, { ok: true }>) {
    super(`${channel} refused by the server (${out.status} ${out.code}${out.reason ? `, ${out.reason}` : ''})${out.message ? `: ${out.message}` : ''}`);
    this.name = 'OpRefused';
    this.code = out.code;
    this.reason = out.reason;
  }
}

export interface OpsQueue {
  /** Answers one channel call: through the server, or here and queued. `local` is the channel's own handler on the local copy. */
  call(channel: string, payload: unknown, local: (payload: unknown) => unknown): Promise<unknown>;
  /** Sends the queued ops in order, stopping at one the server puts off or does not answer, and brings down the files of those that are done. */
  flush(r: Remote): Promise<void>;
  pending(): number;
  /** How many ops wait, and when the oldest was made. */
  queued(): { count: number; oldestAt: string | null };
  /** Calls `fn` after an op joins or leaves the queue. Returns the unsubscribe. */
  onChange(fn: () => void): () => void;
}

export interface OpsQueueOptions {
  root: string;
  sync: Sync;
  remote: () => Remote | null;
  log: Log;
  channels?: ReadonlySet<string>;
  now?: () => number;
}

/**
 * The id the server gave the thing an op made, where the local run gave it another: the
 * top-level `id` of the two answers (marks.add answers `{ id, marks }`). Nothing deeper: the
 * server's lists hold other devices' entries too, so the same place in two lists is no match.
 */
function learnedId(local: unknown, server: unknown): [string, string] | null {
  const idOf = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as { id?: unknown }).id : undefined);
  const a = idOf(local);
  const b = idOf(server);
  return typeof a === 'string' && typeof b === 'string' && a !== b ? [a, b] : null;
}

function mapIds(value: unknown, ids: ReadonlyMap<string, { to: string }>): unknown {
  if (typeof value === 'string') return ids.get(value)?.to ?? value;
  if (Array.isArray(value)) return value.map((v) => mapIds(v, ids));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapIds(v, ids)]));
  return value;
}

export function createOpsQueue({ root, sync, remote, log, channels = QUEUED_CHANNELS, now = Date.now }: OpsQueueOptions): OpsQueue {
  const file = path.join(root, SYNC_DIR, 'ops.jsonl');
  const trace = (line: string) => {
    try { fs.appendFileSync(path.join(root, SYNC_DIR, 'sync.log'), `${new Date().toISOString()} sync ops: ${line}\n`); } catch (err) { log('sync ops', err); }
  };
  let queue: Queued[] | null = null;
  // local id -> server id, and when it was learned; insertion order is age order
  const ids = new Map<string, { to: string; at: number }>();
  // in the order they were made
  let credits: Credit[] = [];
  let next = 1;
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const fn of listeners) { try { fn(); } catch (err) { log('sync change', err); } }
  };
  // the op the server is putting off, and why: logged once, traced after that
  let stuck: { id: number; why: string } | null = null;

  function append(line: Line): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    appendLineDurable(file, JSON.stringify(line));
  }

  function load(): NonNullable<typeof queue> {
    if (queue) return queue;
    queue = [];
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
    for (const raw of text.split('\n')) {
      if (!raw.trim()) continue;
      let line: Line;
      try { line = JSON.parse(raw); } catch { log('sync ops', 'dropped an unreadable line of ops.jsonl'); continue; }
      if ('channel' in line) { queue.push(line); next = Math.max(next, line.id + 1); }
      else if ('credit' in line) { credits.push(line); next = Math.max(next, line.n + 1); }
      else if ('told' in line) credits = credits.map((c) => (c.credit === line.told ? { ...c, told: true } : c));
      else if ('unsent' in line) credits = credits.map((c) => (c.credit === line.unsent ? { ...c, refused: true } : c));
      else if ('credited' in line) credits = credits.filter((c) => c.credit !== line.credited);
      else if ('done' in line) queue = queue.filter((op) => op.id !== line.done);
      else if ('sent' in line) { const op = queue.find((o) => o.id === line.sent); if (op) op.sent = { result: line.result, refused: line.refused }; }
      else if ('putOff' in line) { const op = queue.find((o) => o.id === line.putOff); if (op) putOff(op, line.at); }
      else if ('went' in line) { for (const a of queue.find((o) => o.id === line.went)?.ahead ?? []) if (a.path === line.path) a.went = true; }
      else if ('left' in line) { const op = queue.find((o) => o.id === line.left); if (op) op.touched = line.touched; }
      else if ('ids' in line) for (const [k, to] of Object.entries(line.ids)) { ids.delete(k); ids.set(k, { to, at: line.at }); }
    }
    for (const op of queue) sync.hold(op.touched);
    sweepAhead();
    return queue;
  }

  const sweepAhead = () => sync.keepAhead(queue!.flatMap((op) => [...(op.ahead ?? []).map((a) => a.version), ...op.touched.flatMap((t) => t.made ?? [])]));

  function putOff(op: Queued, at: number): void {
    op.putOffs = (op.putOffs ?? 0) + 1;
    op.firstPutOff ??= at;
  }

  function compact(): void {
    const q = load();
    for (const [k, v] of ids) if (now() - v.at > IDS_KEPT_MS || ids.size > IDS_MAX) ids.delete(k);
    // one whose page never went up (the server's copy took its place) is of no use later
    const waiting = new Set(sync.pending());
    credits = credits.filter((c) => waiting.has(c.page) || sync.offList(c.page) || now() - c.at <= IDS_KEPT_MS);
    const kept = [...ids].map(([k, v]) => ({ ids: { [k]: v.to }, at: v.at }));
    const body = [...kept, ...credits, ...q.flatMap((op) => [{ ...op, sent: undefined, putOffs: undefined, firstPutOff: undefined }, ...(op.sent ? [{ sent: op.id, ...op.sent }] : [])])];
    writeFileDurable(file, body.map((l) => JSON.stringify(l)).join('\n') + '\n');
  }

  /** Has the server told of a librarian edit before it is sent the page's file. `n`: the id of the op that made it, if one did. */
  function credit(channel: string, payload: unknown, n = next++): void {
    // noted already: this device stopped before the op was marked done
    if (!isLibrarianEdit(channel, payload) || credits.some((c) => c.n === n)) return;
    const { page, before, after } = payload;
    const line: Credit = { credit: randomUUID(), page, before, after, at: now(), n };
    append(line);
    credits.push(line);
  }

  /**
   * The page is sent under another name from here on. `refused`: the server took no page under the old
   * one, so what it was told of there it is to forget, and to hear again under the new name.
   */
  function creditsMoved(from: string, to: string, refused = false): void {
    if (!credits.some((c) => c.page === from && (refused || !c.refused))) return;
    credits = credits.flatMap((c) => {
      if (c.page !== from) return [c];
      if (!refused || !c.told) return [c.refused ? c : { ...c, page: to }];
      const { credit: _, told: __, refused: ___, ...edit } = c;
      // a stop part way can leave the new one already made
      const made = credits.some((x) => x.page === to && x.n === c.n);
      return [{ ...c, refused: true as const }, ...(made ? [] : [{ ...edit, credit: randomUUID(), page: to }])];
    });
    compact();
  }

  /** How often each credit got no answer, or one that may pass, from a server that answered other requests. */
  const unanswered = new Map<string, number>();
  /** Throws `err` while the file is to wait for this; returns when it has waited long enough. */
  async function waitsFor(r: Remote, what: string, err: unknown): Promise<void> {
    // no answer from the server at all: the file would fare no better
    if (!(err instanceof SyncOffline) || err.whole || !(await r.state().then(() => true, () => false))) throw err;
    // A line cut once, or a fault that passes, only puts the file off to a later tick; one that stays does not hold it for good.
    const tries = (unanswered.get(what) ?? 0) + 1;
    unanswered.set(what, tries);
    if ((err.status === undefined || err.status >= 500) && tries < CREDIT_TRIES) throw err;
  }
  /** Tells the server of a librarian edit, or that its page was refused. Answers why it did not take that, or null; no answer, or one that may pass, throws. */
  async function tell(r: Remote, { page, before, after, credit: key }: Credit, withdrawn?: true): Promise<string | null> {
    const out = await r.op('git.credit', { page, before, after, ...(withdrawn ? { withdrawn } : {}) }, withdrawn ? `${key}-withdrawn` : key);
    if (out.ok) return null;
    if (WAIT_CODES.has(out.code)) throw new SyncOffline(`git.credit: ${out.status} ${out.code}`, { whole: true });
    if (out.status >= 500) throw new SyncOffline(`git.credit: ${out.status} ${out.code}`, { status: out.status });
    // the page's name has just come off the list: the edit waits with it
    if (out.code === 'not_served') throw new SyncOffline(`git.credit: ${out.status} ${out.code}`, { refused: true });
    return `${out.status} ${out.code}`;
  }
  async function withdraw(r: Remote): Promise<void> {
    for (const c of credits.filter((x) => x.refused && !sync.offList(x.page))) {
      try {
        const why = await tell(r, c, true);
        if (why !== null) log('sync ops', `the server did not take back the librarian's edit of ${c.page}, whose page it refused: ${why}`);
      } catch (err) {
        if (!(err instanceof SyncOffline)) throw err;
        trace(`the server is still to hear that the librarian's edit of ${c.page} did not reach it: ${err.message}`);
        return;
      }
      append({ credited: c.credit });
      credits = credits.filter((x) => x.credit !== c.credit);
    }
    if (!credits.length && !load().length) compact();
  }
  sync.setBeforePut(async (r, p) => {
    // Refused, and the server's copy not here yet: a later op of the page was let go, so the file goes first, with this edit in it.
    for (const op of load()) {
      if (op.sent?.refused === undefined || pageOf(op.payload) !== p || !op.touched.some((x) => x.path === p)) continue;
      credit(op.channel, op.payload, op.id);
      op.touched = op.touched.filter((x) => x.path !== p);
      append({ left: op.id, touched: op.touched });
    }
    // in the order they were made: an op can be refused, or let go, after a later edit went into the file
    const made = credits.filter((x) => x.page === p && !x.refused).sort((a, b) => a.n - b.n);
    if (!made.length) return;
    for (const c of made) {
      if (c.told) continue;
      let why: string | null = null;
      try { why = await tell(r, c); } catch (err) {
        await waitsFor(r, c.credit, err);
        why = (err as Error).message;
      }
      unanswered.delete(c.credit);
      if (why !== null) log('sync ops', `the librarian's edit of ${p} at ${new Date(c.at).toISOString()} is credited to the writer: ${why}`);
      append({ told: c.credit });
      credits = credits.map((x) => (x.credit === c.credit ? { ...x, told: true } : x));
    }
    const ids = new Set(made.map((c) => c.credit));
    const outcome = (sent: Sent) => {
      for (const c of made) {
        // the writer's words that the librarian replaced before they were sent are in no other copy
        if (sent !== 'whole' && holdsMore(p, Buffer.from(c.before), Buffer.from(c.after))) sync.keepAside(p, 'as it was before a librarian edit', c.before);
        append(sent === 'none' ? { unsent: c.credit } : { credited: c.credit });
      }
      // told of an edit that never came, the server would look for it in what others write
      credits = sent === 'none' ? credits.map((x) => (ids.has(x.credit) ? { ...x, refused: true } : x)) : credits.filter((x) => !ids.has(x.credit));
      if (!credits.length && !load().length) compact();
    };
    return outcome;
  });

  /** The page's new name, when the op is a rename; `out` is its answer here. */
  const renamedTo = (channel: string, out: unknown): string | null => {
    const id = channel === 'pages.rename' ? (out as { id?: unknown } | null)?.id : null;
    return typeof id === 'string' ? id : null;
  };

  /** Whether an op names a page or a chapter off the server's list; `to`: the name a rename gave the page. */
  const offList = (payload: unknown, to: string | null = null): boolean => [...pagesNamed(payload), ...(to === null ? [] : [to])].some(sync.offList);
  /** The same, asked again of a server that turned an op away: its list may have changed since. */
  async function nowOffList(r: Remote, payload: unknown, to?: string | null): Promise<boolean> {
    await sync.askList(r);
    return offList(payload, to);
  }

  /** The op is over without the server: what it wrote here stands, and goes up as files. */
  function letGo(op: Queued, because: string): false {
    trace(`${op.channel} ${because}; what it wrote here goes up as files`);
    credit(op.channel, op.payload, op.id);
    sync.unhold(op.touched);
    dropCopies(op);
    append({ done: op.id });
    return false;
  }

  /** One more try that did not do; true once the op has had its tries. */
  function triedOut(op: Queued): boolean {
    const at = now();
    putOff(op, at);
    append({ putOff: op.id, at });
    return op.putOffs! >= PUT_OFF_TRIES && at - op.firstPutOff! >= PUT_OFF_MS;
  }

  /** Sends the words kept to go before the op. Why it is to be let go, when they never can. */
  async function sendWordsBefore(r: Remote, op: Queued): Promise<string | null> {
    for (const a of op.ahead ?? []) {
      if (a.went || sync.offList(a.path)) continue;
      try { await sync.sendAhead(r, a); } catch (err) {
        // a page the way to the server never lets through must not hold the ops behind it for good
        if (!(err instanceof SyncOffline) || err.whole || !(await r.state().then(() => true, () => false)) || !triedOut(op)) throw err;
        return `waited for ${a.path}, which could not be sent (${err.message})`;
      }
      a.went = true;
      append({ went: op.id, path: a.path });
    }
    return null;
  }

  /** Writes down how the op ended on the server, and the id it gave there. */
  function ended(op: Queued, sent: NonNullable<Queued['sent']>): void {
    op.sent = sent;
    if (sent.refused !== undefined) dropCopies(op);
    append({ sent: op.id, ...sent });
    if (sent.refused !== undefined) { log('sync ops', `${op.channel} queued at ${op.at} was refused by the server (${sent.refused}); what it wrote here is kept under ${SYNC_DIR}/clashes/`); return; }
    const learned = learnedId(op.local, sent.result);
    if (!learned) return;
    const at = now();
    ids.set(learned[0], { to: learned[1], at });
    append({ ids: { [learned[0]]: learned[1] }, at });
  }

  /** Sends the op if it is not done on the server yet; false when it was let go, so there is nothing to bring down. */
  async function send(r: Remote, op: Queued): Promise<boolean> {
    if (op.sent) return true;
    const to = renamedTo(op.channel, op.local);
    if (offList(op.payload, to)) return letGo(op, 'is about a page the server does not list');
    const never = await sendWordsBefore(r, op);
    if (never !== null) return letGo(op, never);
    const out = await r.op(op.channel, mapIds(op.payload, ids), op.key);
    if (!out.ok && notServed(out)) return letGo(op, 'is not served by the server');
    const failed = out.ok ? failedResult(out.result) : null;
    const why = turnedAway(out);
    if (why !== null && await nowOffList(r, op.payload, to)) return letGo(op, `was refused (${why}): its page has come off the server's list`);
    if (!out.ok && WAIT_CODES.has(out.code)) throw new SyncOffline(`${op.channel}: ${why}, waiting to send again`);
    if (why !== null && isWriters(op.channel, op.payload)) return letGo(op, `did not run on the server (${why})`);
    // a stale page stays stale, and the writer's words on it would wait as long as the op does
    if (why !== null && (failed ?? (out as { code?: string }).code) === 'stale' && sync.writtenSince(op.touched)) return letGo(op, 'is stale on the server, and the writer has written there since');
    if (mayPass(out)) {
      if (!triedOut(op)) throw new SyncOffline(`${op.channel}: ${why}, sending again later`);
      log('sync ops', `${op.channel} queued at ${op.at} was put off ${op.putOffs} times since ${new Date(op.firstPutOff!).toISOString()}; refusing it so the queue moves on`);
    }
    const result = out.ok ? out.result : null;
    ended(op, why === null ? { result } : { result, refused: why });
    return true;
  }

  /**
   * An op that did not run leaves its words in what the later ops on the same note made here, and
   * the server's note lacks them. Lent as a copy both sides started from, they would read as taken
   * out by the other device. Called before the op's end is written down, so a crash cannot skip it.
   */
  function dropCopies(op: Queued): void {
    const lacks = new Set(op.touched.map((t) => t.path).filter((p) => p.endsWith('.html')));
    let dropped = false;
    for (const later of queue!.slice(queue!.indexOf(op) + 1)) {
      const renames = later.channel === 'pages.rename' && lacks.has(pageOf(later.payload) ?? '');
      for (const t of later.touched) {
        if (!t.path.endsWith('.html') || !(renames || lacks.has(t.path))) continue;
        lacks.add(t.path);
        if (t.made) { delete t.made; dropped = true; }
      }
    }
    if (dropped) compact();
  }

  /** The files of an op done on the server whose names came off the list since are the queue's no more: they wait as they are. */
  function leaveUnlisted(op: Queued): void {
    const off = op.touched.filter((t) => sync.offList(t.path));
    if (!off.length) return;
    if (op.sent!.refused !== undefined && off.some((t) => t.path === pageOf(op.payload))) credit(op.channel, op.payload, op.id);
    sync.unhold(off);
    op.touched = op.touched.filter((t) => !off.includes(t));
  }

  /** Brings the server's copy of the op's files down. False when some must wait; throws SyncOffline when asking on is no use. */
  async function bringDown(r: Remote, op: Queued, refusals: { inARow: number }): Promise<boolean> {
    const before = JSON.stringify(op.touched);
    leaveUnlisted(op);
    const server = new Map<string, Fetched | null>();
    let stop: SyncOffline | null = null;
    for (const t of op.touched) {
      const p = t.path;
      try {
        const got = await r.get(p);
        if (got && op.sent!.refused === undefined) await sync.lend(r, t, got.version);
        server.set(p, got && { ...got, seq: (await r.state()).seq });
        refusals.inARow = 0;
      } catch (err) {
        if (!(err instanceof SyncOffline)) throw err;
        refusals.inARow += 1;
        const answers = !err.whole && refusals.inARow < STOP_AFTER && await r.state().then(() => true, () => false);
        if (!answers) { stop = err; break; }
        trace(`${p}: ${err.message}`);
      }
    }
    op.touched = await sync.release(op.touched, server, op.sent!.refused ?? null, op.ahead, (p) => { if (p === pageOf(op.payload)) credit(op.channel, op.payload, op.id); });
    if (!op.touched.length) { append({ done: op.id }); return true; }
    if (JSON.stringify(op.touched) !== before) append({ left: op.id, touched: op.touched });
    if (stop) throw stop;
    return false;
  }

  // a note takes another name: what is queued on it is about that name from here on
  const secondNames = new Map<string, string>();
  sync.setOnMoved((moved, from, to) => {
    secondNames.set(from, to);
    const q = load();
    creditsMoved(from, to, true);
    if (!q.length) return;
    const name = new Map([[from, { to }]]);
    for (const op of q) {
      op.payload = mapIds(op.payload, name);
      for (const t of [...op.touched, ...(op.ahead ?? [])]) {
        const at = moved.get(t.path);
        if (at) { t.path = at.path; if (t.upTo === at.was) t.upTo = at.now; }
      }
    }
    compact();
  });

  /** A change to a page still shown under a name its note has given up (`setOnMoved`), told by the text it starts from: it is the renamed note's. */
  function atItsName(payload: unknown): unknown {
    const { before } = (payload ?? {}) as { before?: unknown };
    const from = pageOf(payload);
    const to = from === null ? undefined : secondNames.get(from);
    if (to === undefined || typeof before !== 'string') return payload;
    const text = (p: string) => { try { return fs.readFileSync(localPath(root, p), 'utf8'); } catch { return null; } };
    return text(from!) !== before && text(to) === before ? mapIds(payload, new Map([[from!, { to }]])) : payload;
  }

  /**
   * What the window asks of a page by the disk's spelling of its folder, in the server's: the two can differ
   * where the disk ignores case, and the server knows only its own. A rename that is one of case stays as asked.
   */
  function inServersNames(payload: unknown): unknown {
    const page = pageOf(payload);
    const name = page === null ? null : sync.serversName(page);
    const mapped = page !== name ? mapIds(payload, new Map([[page!, { to: name! }]])) : payload;
    const { tree, path: made, newPath } = (mapped ?? {}) as { tree?: unknown; path?: unknown; newPath?: unknown };
    const within = (top: string, p: string): string => { const to = sync.inServersFolder(`${top}/${p}`); return to === name ? p : to.slice(top.length + 1); };
    if (name === null && typeof tree === 'string' && typeof made === 'string') return { ...mapped as object, path: within(tree, made) };
    if (name !== null && typeof newPath === 'string') return { ...mapped as object, newPath: within(name.slice(0, name.indexOf('/')), newPath) };
    return mapped;
  }

  /** Whether the server is there: known, or found out with one short question, since a tick that finds nobody asks more than once. */
  const answers = async (r: Remote): Promise<boolean> => sync.status().online === true || r.state().then(() => true, () => false);

  /** What an op changed here (`out` is its answer) travels inside its files instead of as an op. */
  function inFiles(channel: string, payload: unknown, out: unknown): void {
    if (failedResult(out) !== null) return;
    credit(channel, payload);
    const to = renamedTo(channel, out);
    if (to !== null) creditsMoved(pageOf(payload)!, to);
  }

  /** Runs an op here alone: its page is not on the server's list. `payload`: as the server would have it. */
  async function hereOnly(channel: string, payload: unknown, run: () => unknown): Promise<unknown> {
    const out = await sync.write([''], run);
    inFiles(channel, payload, out);
    return out;
  }

  /** Runs an op here and queues it, unless it has to travel inside files that had unsent edits. */
  async function queueUp(channel: string, payload: unknown, run: () => unknown, key: string, sentAt: Map<string, string | null> | undefined): Promise<unknown> {
    const about = channel === 'pages.rename' ? pageOf(payload) ?? undefined : undefined;
    const { out, touched, mixed, ahead } = await sync.writeHeld(run, sentAt, about);
    if (mixed.length) {
      log('sync ops', `${channel} ran here only: ${mixed.join(', ')} had unsent edits from before it, so it goes up as files`);
      inFiles(channel, payload, out);
      return out;
    }
    const op: QueuedOp = { id: next, key, channel, payload, local: out ?? null, touched, ...(ahead.length ? { ahead } : {}), at: new Date().toISOString() };
    next += 1;
    append(op);
    queue!.push(op);
    sweepAhead();
    changed();
    return out;
  }

  const ops: OpsQueue = {
    async call(channel, asked, local) {
      if (!channels.has(channel)) return local(asked);
      const here = atItsName(asked);
      const payload = inServersNames(here);
      const run = () => local(here);
      const q = load();
      const r = remote();
      // made before the first send, so a send whose answer is lost goes again under the same key
      const key = randomUUID();
      let sentAt: Map<string, string | null> | undefined;
      const writers = isWriters(channel, payload);
      const unsent = () => sync.pending().includes(pageOf(payload) ?? '');
      let mayHaveRun = false;
      const isRename = channel === 'pages.rename';
      // the server has to have the words written on a page before an op on it, and a rename changes the links in other pages too
      if (!writers && r && q.length === 0 && (isRename ? sync.pending().length > 0 : unsent()) && await answers(r)) await sync.tick();
      if (offList(payload)) return hereOnly(channel, payload, run);
      if (r && q.length === 0 && !unsent() && !(writers && sync.status().online === false)) {
        sentAt = sync.versions();
        try {
          const out = await r.op(channel, mapIds(payload, ids), key);
          if (turnedAway(out) !== null && await nowOffList(r, payload)) return hereOnly(channel, payload, run);
          if (out.ok) {
            await sync.refresh().catch((err) => log('sync ops', err));
            return out.result;
          }
          // run here, and its files go up as files
          if (notServed(out)) return run();
          if (isFinal(out)) throw new OpRefused(channel, out);
          // any other refusal: queued as if offline, under the same key, since the send may have reached the server
          mayHaveRun = out.code === 'internal';
        } catch (err) {
          if (!(err instanceof SyncOffline)) throw err;
          mayHaveRun = !err.refused;
        }
      }
      if (writers && !mayHaveRun) return sync.write([''], run);
      return queueUp(channel, payload, run, key, sentAt);
    },
    async flush(r) {
      const q = load();
      await withdraw(r);
      if (!q.length) return;
      const refusals = { inARow: 0 };
      let finished = false;
      for (const op of [...q]) {
        try {
          if (await send(r, op) && !(await bringDown(r, op, refusals))) continue;
        } catch (err) {
          if (!(err instanceof SyncOffline)) throw err;
          const why = err.message;
          if (stuck?.id === op.id && stuck.why === why) trace(`${op.channel} queued at ${op.at} still waits: ${why}`);
          else log('sync ops', `${op.channel} queued at ${op.at} waits, with ${q.length - 1 - q.indexOf(op)} op(s) behind it: ${why}`);
          stuck = { id: op.id, why };
          return;
        }
        stuck = null;
        q.splice(q.indexOf(op), 1);
        finished = true;
        changed();
      }
      if (finished) { compact(); sweepAhead(); }
    },
    pending: () => load().length,
    queued: () => ({ count: load().length, oldestAt: load().reduce<string | null>((min, op) => (min === null || op.at < min ? op.at : min), null) }),
    onChange(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
  // read now, so the paths of ops queued before a restart are held before the first send
  load();
  return ops;
}
