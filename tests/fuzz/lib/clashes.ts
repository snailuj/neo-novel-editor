// Why a word ends up only on a device. Each copy a device keeps aside is classed as it is made,
// from what refused it and from the server's writes since the version the device sent on; a word
// counts for the earliest copy that holds it.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Remote } from '../../../src/store/sync/remote.ts';
import { wordsIn } from './oracle.ts';

export type KeptClass = 'clashWithOther' | 'clashWithSelf' | 'opRefused' | 'refusedFile' | 'refusedOnTheWay';
export type KeptSplit = Record<KeptClass | 'unexplained', number>;
export const noSplit = (): KeptSplit => ({ clashWithOther: 0, clashWithSelf: 0, opRefused: 0, refusedFile: 0, refusedOnTheWay: 0, unexplained: 0 });

export interface KeptCopy { at: string; text: string; cls: KeptClass | null }

const blobId = (bytes: Uint8Array): string => createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
const DELETED = 'deleted';

/**
 * The server's writes of each file in order, from its log and from what it tells the history. A
 * server that died in a write tells nobody whose it was, so what each device asked for is noted
 * as it is sent: the version left behind says whose it is.
 */
export function writeRecord() {
  const files = new Map<string, { version: string | null; who: string }[]>();
  let asked: { who: string } | null = null;
  /** The device behind each version of a file, by `path version`. */
  const senders = new Map<string, string>();
  const senderOf = (p: string, version: string | null) => senders.get(`${p} ${version ?? DELETED}`) ?? 'unknown';
  return {
    /** `device` sends these bytes as `p`, or its delete (null). */
    sent(device: string, p: string, bytes: Uint8Array | null): void {
      senders.set(`${p} ${bytes ? blobId(bytes) : DELETED}`, device);
    },
    /** A line of the server's log. A write for a caller is followed at once by `by`. */
    logged(msg: string, data: unknown): void {
      if (msg === 'merge') {
        const { path: at, offline, merged } = data as { path: string; offline: string; merged: string };
        senders.set(`${at} ${merged}`, senderOf(at, offline));
      }
      if (!/^(?:put|put\.merged|remove|merge\.report|(?:rescan|reconcile)\.(?:changed|vanished))$/.test(msg)) return;
      const { path: p, version } = data as { path: string; version?: string };
      // a rescan finds the remote's writer's work; a reconcile, a write a dead server never recorded
      const left = msg === 'remove' || msg.endsWith('.vanished') ? null : version!;
      const write = { version: left, who: msg.startsWith('rescan') ? 'origin' : senderOf(p, left) };
      files.set(p, [...(files.get(p) ?? []), write]);
      asked = /^(?:rescan|reconcile)\./.test(msg) ? null : write;
    },
    by(device: string): void {
      if (asked) asked.who = device;
      asked = null;
    },
    /** Who wrote `p` after the last write that left it at `base`; with no such write, everyone who wrote it. */
    since(p: string, base: string | null): Set<string> {
      const writes = files.get(p) ?? [];
      const from = base === null ? -1 : writes.findLastIndex((w) => w.version === base);
      return new Set(writes.slice(from + 1).map((w) => w.who));
    },
  };
}
export type WriteRecord = ReturnType<typeof writeRecord>;

/** `onTheWay`: an answer from between device and server refused it, so with nobody else writing the winner is the version it was sent on. */
export function classOfClash(kind: string, byOp: boolean, writers: ReadonlySet<string>, device: string, onTheWay = false): KeptClass | null {
  if (kind === 'refused') return byOp ? 'opRefused' : 'refusedFile';
  if (onTheWay && !writers.size) return 'refusedOnTheWay';
  if ([...writers].some((who) => who !== device && who !== 'unknown')) return 'clashWithOther';
  return writers.size && !writers.has('unknown') ? 'clashWithSelf' : null;
}

export function splitKept(words: string[], copies: KeptCopy[]): KeptSplit {
  const inOrder = [...copies].sort((a, b) => a.at.localeCompare(b.at)).map((c) => ({ cls: c.cls, words: new Set(wordsIn(c.text)) }));
  const out = noSplit();
  for (const word of words) out[inOrder.find((c) => c.words.has(word))?.cls ?? 'unexplained'] += 1;
  return out;
}

/**
 * The versions one device's sends and pulls name, for the clashes that follow them: what each
 * send was made on, the last version known of each file, and the one known before the pull
 * that changed it.
 */
export interface Bases { sent: Map<string, string | null>; known: Map<string, string>; before: Map<string, string | null> }
export const newBases = (): Bases => ({ sent: new Map(), known: new Map(), before: new Map() });

/** `remote`, noting in `bases` what the device believes the server holds, and telling `sent` what goes out. */
export function watched(remote: Remote, bases: Bases, sent: (p: string, bytes: Uint8Array | null) => void = () => {}): Remote {
  return {
    ...remote,
    async get(p) {
      const got = await remote.get(p);
      if (got && got.version !== bases.known.get(p)) {
        bases.before.set(p, bases.known.get(p) ?? null);
        bases.known.set(p, got.version);
      }
      return got;
    },
    async put(p, bytes, base, ...rest) {
      bases.sent.set(p, base);
      sent(p, bytes);
      const out = await remote.put(p, bytes, base, ...rest);
      if (out.ok && !out.merged && out.version !== null) {
        bases.sent.set(p, out.version);
        bases.known.set(p, out.version);
      }
      return out;
    },
    remove(p, base) {
      bases.sent.set(p, base);
      sent(p, null);
      return remote.remove(p, base);
    },
  };
}

interface Line { at: string; path: string; kind: string; version?: string; kept?: string }

/** The copy the last line of a device's clashes.jsonl keeps, classed; null when it keeps none. */
export function lastKept(root: string, device: string, bases: Bases, record: WriteRecord, byOp: ReadonlySet<string>, onTheWay: (p: string) => boolean = () => false): KeptCopy | null {
  const lines = fs.readFileSync(path.join(root, '.neo-sync', 'clashes.jsonl'), 'utf8').trim().split('\n');
  const line = JSON.parse(lines.at(-1)!) as Line;
  if (!line.kept) return null;
  // A clash over a send names the winner's version. A store that keeps the disk copy aside sent
  // nothing: what it keeps is what the last pull brought, unseen by the window.
  const base = (line.version === undefined ? bases.before : bases.sent).get(line.path) ?? null;
  return {
    at: line.at,
    text: fs.readFileSync(path.join(root, ...line.kept.split('/')), 'utf8'),
    cls: classOfClash(line.kind, byOp.has(line.path), record.since(line.path, base), device, onTheWay(line.path)),
  };
}
