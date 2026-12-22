// The merged offline writes the server remembers, so a retry of one (the same bytes against
// the same base, after a lost answer) is answered without merging it again.
//
// A record says the file once held the merged bytes, so it is kept only once that is known.
// The merge writes `merge-pending.json` before it writes the file. Once the file write has
// landed, the record joins the file's own record list and the marker goes. A merge whose file
// write failed leaves no record, so its retry is merged again. After a crash, the next start
// keeps the marker's record only if the file on disk hashes to the merged version.
//
// Records live in the state folder, one small file per library path that was ever merged into
// (`merges/<sha-256 of the path>.json`), so a merge into one file never evicts another file's
// records and an ordinary write never rewrites any of them.
import { createHash } from 'node:crypto';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { SyncDir, WriteDurable } from './durable.ts';
import type { Log } from './log.ts';

export interface MergeRecord { base: string; offline: string; merged: string; kept: unknown[] }
interface Pending extends MergeRecord { path: string }

/** Records kept per library path; a retry has to come back within this many merges into one file. */
export const MERGES_PER_FILE = 64;
const MARKER = 'merge-pending.json';

const isRecord = (m: unknown): m is MergeRecord => typeof m === 'object' && m !== null
  && typeof (m as MergeRecord).base === 'string' && typeof (m as MergeRecord).offline === 'string'
  && typeof (m as MergeRecord).merged === 'string' && Array.isArray((m as MergeRecord).kept);

export interface Merges {
  /** The record of this offline write at `p`, if its merge is known to have landed. */
  find(p: string, base: string, offline: string): Promise<MergeRecord | null>;
  /** Records a merge that changes no file: the file already holds what it merged to. */
  add(p: string, record: MergeRecord): Promise<void>;
  /** Writes the marker before the merged file is written. */
  begin(p: string, record: MergeRecord): Promise<void>;
  /** The file write landed: from here on a retry is answered from the record. */
  landed(): void;
  /** Files the record of a landed merge and removes the marker; drops one that never landed. */
  settle(): Promise<void>;
  /** The marker a crash left, if any, and whether its file holds the merged version now. */
  recover(versionOnDisk: (p: string) => string | null): Promise<void>;
}

export function openMerges(stateDir: string, write: WriteDurable, sync: SyncDir, log: Log, perFile = MERGES_PER_FILE): Merges {
  const dir = path.join(stateDir, 'merges');
  const marker = path.join(stateDir, MARKER);
  const fileFor = (p: string) => path.join(dir, `${createHash('sha256').update(p).digest('hex')}.json`);
  let pending: (Pending & { landed: boolean }) | null = null;

  async function load(p: string): Promise<MergeRecord[]> {
    let text: string;
    try {
      text = await readFile(fileFor(p), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
    try {
      const data = JSON.parse(text);
      if (data?.path === p && Array.isArray(data.records) && data.records.every(isRecord)) return data.records;
    } catch { /* logged below */ }
    // Losing the list means a retry of a merge it held is merged again: words may double, never go.
    log('warn', 'merges.unreadable', { path: p, file: fileFor(p), note: 'started again' });
    return [];
  }

  async function append(p: string, record: MergeRecord): Promise<void> {
    const records = (await load(p)).filter((r) => r.base !== record.base || r.offline !== record.offline);
    records.push(record);
    const dropped = Math.max(0, records.length - perFile);
    await mkdir(dir, { recursive: true });
    await write(fileFor(p), JSON.stringify({ path: p, records: records.slice(dropped) }));
    if (dropped > 0) log('info', 'merges.trimmed', { path: p, dropped, kept: perFile });
  }

  async function clearMarker(): Promise<void> {
    try {
      await unlink(marker);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      return;
    }
    await sync(stateDir);
  }

  return {
    async find(p, base, offline) {
      if (pending?.landed && pending.path === p && pending.base === base && pending.offline === offline) return pending;
      return (await load(p)).find((r) => r.base === base && r.offline === offline) ?? null;
    },

    add: append,

    async begin(p, record) {
      await write(marker, JSON.stringify({ path: p, ...record }));
      pending = { path: p, ...record, landed: false };
    },

    landed() {
      if (pending !== null) pending.landed = true;
    },

    async settle() {
      if (pending === null) return;
      const { path: p, landed, ...record } = pending;
      if (landed) await append(p, record);
      else log('info', 'merges.dropped', { path: p, base: record.base, offline: record.offline, note: 'its file write did not land' });
      await clearMarker();
      pending = null;
    },

    async recover(versionOnDisk) {
      let text: string;
      try {
        text = await readFile(marker, 'utf8');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw e;
      }
      let found: Pending | null = null;
      try {
        const data = JSON.parse(text);
        if (typeof data?.path === 'string' && isRecord(data)) found = data as Pending;
      } catch { /* logged below */ }
      if (found === null) {
        log('warn', 'merges.marker_unreadable', { file: marker });
        await clearMarker();
        return;
      }
      const landed = versionOnDisk(found.path) === found.merged;
      log('info', 'merges.recovered', { path: found.path, base: found.base, offline: found.offline, landed });
      pending = { ...found, landed };
      await this.settle();
    },
  };
}
