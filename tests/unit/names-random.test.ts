// Rule: Refreshed-Equals-Fresh. After any run of writes, creates and renames through the
// store, and of edits, additions and removals made outside NEO, the refreshed index answers
// as one built from the disk at that moment does; after store changes alone it does so with
// no refresh. Steps are picked by a seeded generator, so a failure names the run that made it.
import assert from 'node:assert/strict';
import { existsSync, rmSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { NoteIndex } from '../../src/hoard/names/note-index.ts';
import { PageRefused } from '../../src/hoard/pages/identity.ts';
import { PageStore } from '../../src/hoard/pages/store.ts';
import { pagesLibrary } from './pages-support.ts';

const NAMES = ['Tide', 'Bell', 'Quay', 'Gull', 'Rope'];
const FOLDERS = ['wiki', 'wiki/Ports', 'sources', 'lore'];

function seeded(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { below, pick: <T>(list: readonly T[]): T => list[below(list.length)]!, chance: (p: number) => next() < p };
}

type Random = ReturnType<typeof seeded>;

function page(r: Random): string {
  const links = Array.from({ length: r.below(4) }, () => (r.chance(0.6)
    ? `[[${r.pick(NAMES)}]]`
    : `<a href="../${r.pick(FOLDERS)}/${r.pick(NAMES)}.html">there</a>`));
  const body = `<p>Turn ${r.below(1000)}. See ${links.join(' and ')}.</p>`;
  if (r.chance(0.4)) return body;
  const head = [
    r.chance(0.5) ? `<meta name="aliases" content="Old ${r.pick(NAMES)}">\n` : '',
    r.chance(0.3) ? `<meta name="topics" content="[[${r.pick(NAMES)}]]">\n` : '',
  ].join('');
  return `<!doctype html>\n${head}<body>\n${body}\n</body>\n`;
}

/** Everything the index can be asked. */
async function answers(index: NoteIndex) {
  const { rows } = await index.names();
  const notes = [];
  for (const { id } of rows) notes.push({ id, facts: await index.facts(id), back: await index.backlinks(id) });
  return { rows, notes, dead: (await index.deadNames()).names };
}

async function run(t: { after(fn: () => void): void }, seed: number) {
  const { library, store, put, get } = pagesLibrary(t);
  const r = seeded(seed);
  const quiet = () => {};
  const live = new NoteIndex(store, quiet);
  const done = { write: 0, create: 0, rename: 0, edit: 0, add: 0, remove: 0, rewritten: 0, linked: 0, dead: 0, stale: 0, untouched: 0 };
  const ids: string[] = [];
  const known = () => ids.filter((id) => existsSync(path.join(library, id)));
  const fileAt = () => `${r.pick(FOLDERS)}/${r.pick(NAMES)}.html`;
  // each outside write gets a time of its own, as a sync from another device would
  let time = Date.UTC(2025, 0, 1);
  const outside = (id: string) => {
    put(id, page(r));
    time += 1000;
    utimesSync(path.join(library, id), new Date(time), new Date(time));
  };
  for (let i = 0; i < 6; i++) {
    const id = fileAt();
    outside(id);
    ids.push(id);
  }
  let unseen = false;
  const steps: Record<'write' | 'create' | 'rename' | 'edit' | 'add' | 'remove', () => Promise<boolean>> = {
    write: async () => {
      const id = r.pick(known());
      return (await store.write(id, get(id), page(r))).ok;
    },
    create: async () => {
      const id = fileAt();
      const slash = id.indexOf('/');
      const made = await store.create(id.slice(0, slash) as 'wiki', id.slice(slash + 1), page(r));
      ids.push(made.id);
      return true;
    },
    rename: async () => {
      const id = r.pick(known());
      // mostly a name nothing holds, so the rename goes through and rewrites what linked here
      const name = r.chance(0.3) ? r.pick(NAMES) : `${r.pick(NAMES)} ${r.below(40)}`;
      const to = r.chance(0.3) ? `Ports/${name}.html` : `${name}.html`;
      const got = await store.rename(id, to, null);
      ids.push(got.id);
      if (got.rewrittenFiles) done.rewritten++;
      return got.id !== id;
    },
    edit: async () => { outside(r.pick(known())); unseen = true; return true; },
    add: async () => { const id = fileAt(); outside(id); ids.push(id); unseen = true; return true; },
    remove: async () => {
      if (known().length < 3) return false;
      rmSync(path.join(library, r.pick(known())));
      unseen = true;
      return true;
    },
  };
  const kinds = [...Object.keys(steps) as (keyof typeof steps)[], 'rename', 'add'] as const;

  for (let step = 0; step < 120; step++) {
    const kind = r.pick(kinds);
    try {
      if (await steps[kind]()) done[kind]++;
    } catch (err) {
      // a name already taken, or a page an outside removal took from under the store
      if (!(err instanceof PageRefused)) throw err;
    }
    if (!r.chance(0.35)) continue;
    const fresh = await answers(new NoteIndex(new PageStore({ library: () => library, log: quiet }), quiet));
    if (unseen) {
      if (JSON.stringify(await answers(live)) !== JSON.stringify(fresh)) done.stale++;
      await live.refresh();
      unseen = false;
    } else done.untouched++;
    assert.deepEqual(await answers(live), fresh, `seed ${seed}, step ${step}, after ${kind}`);
    if (fresh.notes.some((n) => n.back.length)) done.linked++;
    if (fresh.dead.length) done.dead++;
  }
  return done;
}

for (const seed of [11, 2024, 90210]) {
  test(`Refreshed-Equals-Fresh: seed ${seed}`, async (t) => {
    const done = await run(t, seed);
    // every kind of change happened, with links to follow, and an index not yet refreshed did fall behind
    for (const [what, count] of Object.entries(done)) assert.ok(count > 0, `seed ${seed} never reached ${what}: ${JSON.stringify(done)}`);
  });
}
