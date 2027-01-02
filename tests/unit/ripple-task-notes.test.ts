// Rule: Ripple leaves the two task notes alone. A task note starts no ripple, however it
// changed or was asked about, and is on no shortlist and no judge's list of targets; an
// ordinary project page beside it is treated as any page is.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { MarkStore } from '../../src/hoard/marks/store.ts';
import { ownerOf } from '../../src/hoard/review/owner.ts';
import { Ripple, type RippleOptions } from '../../src/hoard/ripple/engine.ts';
import { findPage, readLibrary } from '../../src/hoard/ripple/library.ts';
import { newJob } from '../../src/hoard/ripple/reconcile.ts';
import { Rulings } from '../../src/hoard/ripple/rulings.ts';
import { rippleThisPage } from '../../src/hoard/ripple/window.ts';
import { pagesLibrary } from './pages-support.ts';

type T = { after(fn: () => void): void };

const TASKS = ['projects/Task Backlog.html', 'projects/Tasks Done.html'];
const GARDEN = 'projects/Garden.html';
const AT = '2026-11-01T12:00:00.000Z';
const WORDS = 'The Shed needs a roof before the Task Backlog grows, and [[Tasks Done]] says so.';

function setup(t: T, layer: Partial<RippleOptions['layer']> = {}) {
  const lib = pagesLibrary(t);
  const { library, store, log } = lib;
  const ripple = new Ripple({
    library: () => library, pages: store, marks: new MarkStore({ library: () => library, log }),
    ownerOf: (root, id) => ownerOf(root, id, log), log,
    layer: { head: async () => null, show: async () => null, changed: async () => [], around: async (_p, apply) => ({ result: await apply(), before: null, after: null }), release: () => {}, held: () => [], ...layer },
  });
  const page = (id: string, text: string) => lib.put(id, `<p data-block="a1">${text}</p>`);
  for (const id of TASKS) page(id, 'Oil the gate by the Shed, after the Garden is dug.');
  page(GARDEN, WORDS);
  page('projects/Shed.html', 'A shed by the gate.');
  const imported = (...ids: string[]) => lib.put('.neo/changes.jsonl', ids.map((id) => `${JSON.stringify({ version: 1, at: AT, kind: 'page-updated', page: id, src: '/v/x.md' })}\n`).join(''));
  const jobs = () => ripple.overview().jobs.map((j) => j.title);
  /** The names a packet offers the judge. */
  const offered = (job: string) => [...readFileSync(path.join(library, '.neo', 'ripple', 'packets', `${job}.md`), 'utf8').matchAll(/^- \[\[(.*?)\]\]/gm)].map((m) => m[1]);
  return { ...lib, ripple, page, imported, jobs, offered };
}

test('an updated task note starts no ripple and is on no shortlist; a project page beside it does both', async (t) => {
  const { ripple, imported, jobs, offered } = setup(t);
  await ripple.run(); // the first run only starts watching
  imported(...TASKS, GARDEN);
  assert.equal((await ripple.run()).made, 1);
  assert.deepEqual(jobs(), ['Garden']);
  assert.deepEqual(offered(ripple.overview().jobs[0]!.id), ['Shed']);
});

test('a task note is no target a judge can name', async (t) => {
  const { library, store, log } = setup(t);
  const pages = await readLibrary({ root: library, store, ownerOf: async () => 'author', log });
  assert.deepEqual([findPage(pages, 'Task Backlog'), findPage(pages, 'projects/Tasks Done.html')], [null, null]);
  assert.equal(findPage(pages, 'Garden')?.id, GARDEN);
});

test('a task note the writer\'s commits changed starts no ripple', async (t) => {
  let head = 'a'.repeat(40);
  const { ripple, jobs } = setup(t, {
    head: async () => head,
    changed: async (_from, _to, under) => [...TASKS, GARDEN].filter((rel) => rel.startsWith(under)).map((rel) => ({ rel, byAuthor: true })),
    show: async (commit, rel) => (rel.startsWith('.neo') ? null : `<p data-block="a1">Words of ${commit}.</p>`),
  });
  await ripple.run();
  head = 'b'.repeat(40);
  await ripple.run();
  assert.deepEqual(jobs(), ['Garden']);
});

test('Ripple This Page refuses a task note, in the window and behind it', async (t) => {
  const { ripple, jobs } = setup(t);
  for (const page of TASKS) {
    const calls: string[] = [];
    const neo = { invoke: async (channel: string) => { calls.push(channel); return { made: true, packet: '/p.md' }; } };
    assert.deepEqual(await rippleThisPage(neo, () => page), { text: 'Ripple leaves the task notes alone. Open another note, then choose Ripple This Page.', bad: true });
    assert.deepEqual(calls, []);
    await assert.rejects(ripple.ask({ page }), { message: 'Ripple leaves the task notes alone.' });
  }
  assert.deepEqual(jobs(), []);
  assert.equal((await ripple.ask({ page: GARDEN })).made, true);
});

test('a job already waiting for a task note is set aside, with no packet', async (t) => {
  const { library, ripple, jobs, has } = setup(t);
  const source = { page: TASKS[0]!, title: 'Task Backlog' };
  const rulings = new Rulings(() => library);
  const waiting = newJob(rulings.read(), [], { source, html: '<p>Oil the gate.</p>', commit: null, origin: 'asked', hop: 0, at: AT })!;
  await rulings.append([waiting]);
  assert.equal((await ripple.run()).packeted, 0);
  assert.deepEqual(jobs(), []);
  assert.ok(!has(`.neo/ripple/packets/${waiting.id}.md`));
});
