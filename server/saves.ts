// The saves the server remembers by the id the device sent with them, so a save sent again
// after a lost answer is known for what it is, whatever was written since. The contract with
// the device is port-plan/holiday-review/save-id.md.
//
// A record says the file once held the save, so it is kept only once that is known. The
// marker `save-pending.json` is written before the file. Once the file write has landed, the
// record joins the file's own list and the marker goes. A save whose file write failed leaves
// no record, so sending it again saves it. After a crash, the next start keeps the marker's
// record only if the file on disk hashes to what the save wrote.
//
// Records live in the state folder, one small file per path (`saves/<sha-256 of the path>.json`).
// The path is the one in the clone, `library/lore/a.html` or `./lore/a.html`: the state folder
// outlives a change of what is served, and `lore/a.html` is then another file. A device waits for each answer before its next save of a file, so only its
// newest few records can ever be asked for, and no other device's saves push them out.
import { createHash } from 'node:crypto';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { SyncDir, WriteDurable } from './durable.ts';
import type { Log } from './log.ts';

/**
 * One save: `sent` is the version of the bytes sent on `base` (null for a create), `saved` what the file then held.
 * `marks` are the suggestions that hold words of `sent` the file does not.
 */
export interface SaveRecord { id: string; device: string; base: string | null; sent: string; saved: string; marks?: string[] }
interface Pending extends SaveRecord { path: string }

/** Records kept of each file for each device. */
export const SAVES_PER_DEVICE = 16;
const MARKER = 'save-pending.json';

function isRecord(x: unknown): x is SaveRecord {
  const r = x as SaveRecord | null;
  return typeof r === 'object' && r !== null && [r.id, r.device, r.sent, r.saved].every((v) => typeof v === 'string')
    && (r.base === null || typeof r.base === 'string')
    && (r.marks === undefined || (Array.isArray(r.marks) && r.marks.every((id) => typeof id === 'string')));
}

export interface Saves {
  /** The save of `p` with this id, if it is known to have landed. */
  find(p: string, id: string): Promise<SaveRecord | null>;
  /** The marks that hold what the file lacks of the bytes this device sent as `version`: it bases its next save on those while it types on. */
  marksOf(p: string, device: string, version: string): Promise<string[]>;
  /** Records a save that writes nothing: the file already holds what it came to. */
  add(p: string, record: SaveRecord): Promise<void>;
  /** Writes the marker before the file is written. */
  begin(p: string, record: SaveRecord): Promise<void>;
  /** The file write landed: from here on the save is known by its id. */
  landed(): void;
  /** Files the record of a landed save and removes the marker; drops one that never landed. */
  settle(): Promise<void>;
  /** Settles the marker a crash left, given what each file holds now. */
  recover(versionOnDisk: (p: string) => string | null): Promise<void>;
}

/** `root` is the library's folder in the clone, ending in a slash: `./` for the clone's top. */
export function openSaves(stateDir: string, root: string, write: WriteDurable, sync: SyncDir, log: Log): Saves {
  const dir = path.join(stateDir, 'saves');
  const marker = path.join(stateDir, MARKER);
  const fileFor = (p: string) => path.join(dir, `${createHash('sha256').update(p).digest('hex')}.json`);
  let pending: (Pending & { landed: boolean }) | null = null;

  async function readText(file: string): Promise<string | null> {
    try {
      return await readFile(file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  async function load(p: string): Promise<SaveRecord[]> {
    const text = await readText(fileFor(p));
    if (text === null) return [];
    try {
      const data = JSON.parse(text);
      if (data?.path === p && Array.isArray(data.records) && data.records.every(isRecord)) return data.records;
    } catch { /* logged below */ }
    // A save it held that is sent again is then judged as a new one.
    log('warn', 'saves.unreadable', { path: p, file: fileFor(p), note: 'started again' });
    return [];
  }

  async function append(p: string, record: SaveRecord): Promise<void> {
    const records = [...(await load(p)).filter((r) => r.id !== record.id), record];
    const mine = records.filter((r) => r.device === record.device);
    const old = new Set(mine.slice(0, Math.max(0, mine.length - SAVES_PER_DEVICE)));
    await mkdir(dir, { recursive: true });
    await write(fileFor(p), JSON.stringify({ path: p, records: records.filter((r) => !old.has(r)) }));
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

  async function settle(): Promise<void> {
    if (pending === null) return;
    const { path: p, landed, ...record } = pending;
    if (landed) await append(p, record);
    else log('info', 'saves.dropped', { path: p, id: record.id, note: 'its file write did not land' });
    await clearMarker();
    pending = null;
  }

  return {
    async find(p, id) {
      return (await load(root + p)).find((r) => r.id === id) ?? null;
    },

    async marksOf(p, device, version) {
      return (await load(root + p)).findLast((r) => r.device === device && r.sent === version)?.marks ?? [];
    },

    add: (p, record) => append(root + p, record),

    async begin(p, record) {
      const kept = { path: root + p, ...record };
      await write(marker, JSON.stringify(kept));
      pending = { ...kept, landed: false };
    },

    landed() {
      if (pending !== null) pending.landed = true;
    },

    settle,

    async recover(versionOnDisk) {
      const text = await readText(marker);
      if (text === null) return;
      let found: Pending | null = null;
      try {
        const data = JSON.parse(text);
        if (typeof data?.path === 'string' && isRecord(data)) found = data as Pending;
      } catch { /* logged below */ }
      if (found === null) {
        log('warn', 'saves.marker_unreadable', { file: marker });
        await clearMarker();
        return;
      }
      const landed = found.path.startsWith(root) && versionOnDisk(found.path.slice(root.length)) === found.saved;
      log('info', 'saves.recovered', { path: found.path, id: found.id, landed });
      pending = { ...found, landed };
      await settle();
    },
  };
}
