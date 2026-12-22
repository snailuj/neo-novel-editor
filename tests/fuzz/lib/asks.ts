// What the server under test can do, found by asking it: a pull request that brings merges may
// or may not be in the set. A test that needs what this server lacks is skipped, and says why.
import { createRemote } from '../../../src/store/sync/remote.ts';
import { openWorld } from './world.ts';

const FILE = 'wiki/Harbour.html';
const page = (...paragraphs: string[]) => Buffer.from(paragraphs.map((p) => `<p>${p}</p>`).join(''));

/** Two saves on one base, in paragraphs apart: is the second merged? And is a save sent again by its id known, when others have been taken since? */
async function ask(): Promise<{ merges: boolean; hearsIds: boolean }> {
  const world = await openWorld();
  try {
    const remote = createRemote({ url: world.url(), device: 'asks', timeoutMs: 60_000 });
    const units = ['one', 'two', 'three', 'four', 'five'];
    const base = await remote.put(FILE, page(...units), null, 'asks-1');
    if (!base.ok || base.version === null) throw new Error(`harness: the server took no new page: ${JSON.stringify(base)}`);
    const first = await remote.put(FILE, page('one more', ...units.slice(1)), base.version, 'asks-2');
    if (!first.ok) throw new Error(`harness: the server took no save on its own version: ${JSON.stringify(first)}`);
    const stale = await remote.put(FILE, page(...units.slice(0, -1), 'five more'), base.version, 'asks-3');
    if (!stale.ok && stale.code !== 'stale') throw new Error(`harness: a stale save was answered ${JSON.stringify(stale)}`);
    const again = await remote.put(FILE, page(...units), null, 'asks-1');
    return { merges: stale.ok && stale.merged === true, hearsIds: again.ok };
  } finally { await world.close(); }
}

export const server = await ask();
/** Options for a test about a stale save that merges, or that a merge refuses. */
export const needsMerges = { skip: server.merges ? false : 'this server merges no stale save: PR 38 is not in' };
/** Options for a test about the ids and records of saves. */
export const needsIds = { skip: server.hearsIds ? false : 'this server hears no save ids and keeps no record of saves: PR 38 is not in' };
