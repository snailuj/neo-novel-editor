// The librarian edits whose words may be in the library and in no commit of the librarian's:
// one is claimed just before it is written, and let go once its own commit is made. After a
// failed commit, or a stop between the two, the next commit credits by it (credit.ts). Kept in
// the state folder, a file each, so a claim outlives the server.
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { GitLog } from './runner.ts';

export interface Claim {
  /** The page, relative to the library. */
  path: string;
  /** Its text on either side of the edit; null before one that made it. */
  before: string | null;
  after: string;
  device: string;
  /** The op that made the edit, for hoard's log. */
  channel?: string;
}

export interface Claims {
  /** Keeps a claim, and returns its id; the same edit claimed twice is one. */
  add(claim: Claim): Promise<string>;
  drop(ids: readonly string[]): Promise<void>;
  /** Those standing, oldest first. */
  all(): (Claim & { id: string; at: number })[];
}

/** A claim whose words were never seen in this long is for an edit that was undone, or never landed. */
export const CLAIM_DAYS = 7;

export async function openClaims(dir: string, log: GitLog, now: () => number = Date.now): Promise<Claims> {
  await mkdir(dir, { recursive: true });
  const claims = new Map<string, Claim & { at: number }>();
  const file = (id: string) => path.join(dir, `${id}.json`);
  const remove = async (id: string) => { claims.delete(id); await rm(file(id), { force: true }); };
  for (const name of await readdir(dir)) {
    if (!name.endsWith('.json')) { await rm(path.join(dir, name), { force: true }); continue; } // cut off while it was written
    const id = name.slice(0, -'.json'.length);
    try {
      claims.set(id, JSON.parse(await readFile(file(id), 'utf8')) as Claim & { at: number });
    } catch (err) {
      log('warn', 'git.claims: a claim does not read, so its edit is credited to the author', { name, message: String(err) });
      await remove(id);
    }
  }
  const expire = async () => {
    for (const [id, { at, path: page }] of [...claims]) {
      if (now() - at < CLAIM_DAYS * 86_400_000) continue;
      log('info', 'git.claims: the words of a librarian edit were never found uncommitted, so its claim is let go', { page });
      await remove(id);
    }
  };
  await expire();
  return {
    async add(claim) {
      await expire();
      const id = createHash('sha256').update(JSON.stringify([claim.path, claim.before, claim.after])).digest('hex').slice(0, 32);
      const kept = { ...claim, at: now() };
      await writeFile(`${file(id)}.part`, JSON.stringify(kept));
      await rename(`${file(id)}.part`, file(id));
      claims.set(id, kept);
      return id;
    },
    async drop(ids) { for (const id of ids) await remove(id); },
    all: () => [...claims].map(([id, claim]) => ({ ...claim, id })).sort((a, b) => a.at - b.at),
  };
}
