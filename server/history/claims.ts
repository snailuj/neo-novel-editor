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
  /** On an edit made away from the server and told of by its device: what that device's saves of the page have done since. */
  sent?: Sent;
}

/** Of the lines the edit took out. Empty before the first save, which may be one made before the edit. */
export interface Sent {
  /** Those the device's saves took off the page. */
  took?: string[];
  /** Those the server has had in the page: any not in `took` is still there, or someone else took it off. */
  known?: string[];
  /** The page as it was before a save that is under way, or that a stop cut off. */
  stood?: string;
}

export interface Claims {
  /** Keeps a claim, and returns its id; the same edit claimed twice by one device is one. */
  add(claim: Claim): Promise<string>;
  drop(ids: readonly string[]): Promise<void>;
  /** Notes what the saves of an edit's device have done. */
  mark(id: string, sent: Sent): Promise<void>;
  /** Drops a claim, for the device that made it; false when it holds none. */
  withdraw(claim: Claim): Promise<boolean>;
  /** Lets go of refused edits, keeping their files in a folder beside the claims, which is returned: the page no longer holds their words. */
  setAside(ids: readonly string[]): Promise<string>;
  /** Lets go of those that are CLAIM_DAYS old: called for claims whose words were looked for and not found. */
  lapse(ids: readonly string[]): Promise<void>;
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
  let latest = Math.max(0, ...[...claims.values()].map((c) => c.at));
  const idOf = (claim: Claim) => createHash('sha256').update(JSON.stringify([claim.path, claim.before, claim.after, claim.device])).digest('hex').slice(0, 32);
  const keep = async (id: string, kept: Claim & { at: number }) => {
    await writeFile(`${file(id)}.part`, JSON.stringify(kept));
    await rename(`${file(id)}.part`, file(id));
    claims.set(id, kept);
  };
  return {
    async add(claim) {
      const id = idOf(claim);
      if (claims.has(id)) return id;
      // no two alike, as a page's edits are taken in the order they were made
      latest = Math.max(now(), latest + 1);
      await keep(id, { ...claim, at: latest });
      return id;
    },
    async mark(id, sent) {
      const claim = claims.get(id);
      if (claim) await keep(id, { ...claim, sent });
    },
    async drop(ids) { for (const id of ids) await remove(id); },
    async withdraw(claim) {
      const id = idOf(claim);
      if (!claims.has(id)) return false;
      await remove(id);
      return true;
    },
    async setAside(ids) {
      const aside = `${dir}-refused`;
      await mkdir(aside, { recursive: true });
      for (const id of ids) {
        await rename(file(id), path.join(aside, `${id}.json`));
        claims.delete(id);
      }
      return aside;
    },
    async lapse(ids) {
      for (const id of ids) {
        const claim = claims.get(id);
        if (!claim || now() - claim.at < CLAIM_DAYS * 86_400_000) continue;
        log('info', 'git.claims: the words of a librarian edit were never found uncommitted, so its claim is let go', { page: claim.path });
        await remove(id);
      }
    },
    all: () => [...claims].map(([id, claim]) => ({ ...claim, id })).sort((a, b) => a.at - b.at),
  };
}
