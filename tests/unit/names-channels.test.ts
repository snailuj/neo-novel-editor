// Rules for the note finder's channels:
// - they answer what the index holds, a change made through the store's channels included, and
//   a malformed request is refused before the index is asked;
// - Asking-For-Names-Looks-Outside: each ask for names answers from memory, then looks at the
//   disk, so a change made outside NEO is in the next answer;
// - on the server all three are reads: a key sent with one is not kept.
// Every name here is made up.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openLibrary } from '../../server/library.ts';
import { openOps } from '../../server/ops.ts';
import { startPages } from '../../src/hoard/pages/main.ts';
import { pagesLibrary } from './pages-support.ts';
import { fakeClock } from './server/clock.ts';
import { git, LIBRARIAN } from './server/history-support.ts';
import { captureLog, tempHoard } from './server/hoard.ts';

function host(library: string) {
  const handlers = new Map<string, (payload: unknown) => unknown>();
  const fake = {
    handle: (channel: string, fn: (payload: unknown) => unknown) => { handlers.set(channel, fn); },
    log: () => {},
    paths: { library: () => library },
  };
  const call = async (channel: string, payload?: unknown): Promise<any> => handlers.get(channel)!(payload);
  return { fake: fake as unknown as NeoMainHost, call };
}

const words = (answer: { rows: { id: string; words: number }[] }) => answer.rows.map((r) => [r.id, r.words]);

test('the three channels answer from the index, and a write through the channels shows in them', async (t) => {
  const { library, put } = pagesLibrary(t);
  put('wiki/Tide.html', '<p>one</p>');
  put('sources/Log.html', '<p>At [[Tide]] see [[Kelp]].</p>');
  const h = host(library);
  startPages(h.fake, undefined);
  assert.deepEqual(words(await h.call('pages.names')), [['sources/Log.html', 4], ['wiki/Tide.html', 1]]);
  assert.deepEqual(await h.call('pages.backlinks', { id: 'wiki/Tide.html' }),
    [{ id: 'sources/Log.html', title: 'Log', folder: 'sources', topic: false, sentences: [{ text: 'At Tide see Kelp.', at: [3, 7] }] }]);
  assert.deepEqual(await h.call('pages.dead-names'), [{ name: 'Kelp', count: 1, notes: ['sources/Log.html'], file: false }]);

  assert.deepEqual(await h.call('pages.write', { id: 'wiki/Tide.html', before: '<p>one</p>', after: '<p>[[Log]] two</p>' }), { ok: true });
  assert.deepEqual(words(await h.call('pages.names')), [['sources/Log.html', 4], ['wiki/Tide.html', 2]]);
  assert.equal((await h.call('pages.backlinks', { id: 'sources/Log.html' }))[0].id, 'wiki/Tide.html');
});

test('a malformed ask for backlinks is refused', async (t) => {
  const { library } = pagesLibrary(t);
  const h = host(library);
  startPages(h.fake, undefined);
  for (const payload of [undefined, {}, { id: '' }, { id: 3 }, { id: 'wiki/Tide.html', also: 1 }]) {
    await assert.rejects(h.call('pages.backlinks', payload), { name: 'TypeError', message: /^pages\.backlinks: / }, JSON.stringify(payload));
  }
  assert.deepEqual(await h.call('pages.backlinks', { id: 'wiki/Tide.html' }), []);
});

test('an ask for names answers from memory and then finds what changed outside', async (t) => {
  const { library, put } = pagesLibrary(t);
  put('wiki/Tide.html', '<p>one</p>');
  const h = host(library);
  startPages(h.fake, undefined);
  const first = await h.call('pages.names');
  // waits for the look that the first ask began, so what follows is not in it
  await h.call('pages.dead-names');
  put('wiki/Quay.html', '<p>stone steps</p>');
  assert.deepEqual(await h.call('pages.names'), first);
  const next = await h.call('pages.names');
  assert.deepEqual(words(next), [['wiki/Quay.html', 2], ['wiki/Tide.html', 1]]);
  assert.notEqual(next.revision, first.revision);
});

test('on the server the three channels are reads: a key sent with one is not kept', async (t) => {
  const h = tempHoard(t);
  const file = path.join(h.repo, 'library', 'wiki', 'Tide.html');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '<p>[[Kelp]]</p>');
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  const { log } = captureLog();
  const library = await openLibrary({ repo: h.repo, library: h.library, state: h.state, log, author: null, librarian: LIBRARIAN, idleSeconds: 60, syncSeconds: 0, uv: { command: 'uv' }, clock: fakeClock().clock });
  const ops = await openOps(library, { log, state: h.state });
  t.after(async () => { await ops.close(); await library.close(); });

  for (const [channel, payload] of [['pages.names', null], ['pages.backlinks', { id: 'wiki/Tide.html' }], ['pages.dead-names', null]] as const) {
    assert.ok('result' in await ops.run(channel, payload, undefined, `read-${channel}`), channel);
  }
  await ops.run('pages.create', { tree: 'wiki', path: 'Kelp.html', html: '<p>weed</p>' }, undefined, 'make-1');
  const again = await ops.run('pages.dead-names', null, undefined, 'read-pages.dead-names');
  assert.deepEqual(again, { result: [], seq: again.seq }, 'asked again with its key, it answers as the library is now');
  const kept = readFileSync(path.join(h.state, 'ops-keys.jsonl'), 'utf8');
  assert.ok(!kept.includes('read-') && kept.includes('make-1'), kept);
});
