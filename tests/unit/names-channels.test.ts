// Rules for the note finder's channels:
// - they answer what the index holds, a change made through the store's channels included, and
//   a malformed request is refused before the index is asked;
// - Asking-Looks-Outside: each question is answered from memory, and the disk is looked at
//   after it, so a change made outside NEO is in the next answer;
// - Names-Only-When-Changed: a caller who names the revision it holds gets no rows while it stands;
// - Properties-Come-From-The-Scheme: pages.properties answers the library's own scheme where it
//   has one that reads and the neutral one where it does not, with the values its notes hold;
// - Tags-Are-Looked-For: pages.tags looks at the disk before each answer, and one it could not look
//   for is a failure, for the window to tell of, and never the old numbers;
// - on the server all five are reads: a key sent with one is not kept.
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

function host(library: string | (() => string)) {
  const handlers = new Map<string, (payload: unknown) => unknown>();
  let looks = 0;
  const logs: string[] = [];
  const fake = {
    handle: (channel: string, fn: (payload: unknown) => unknown) => { handlers.set(channel, fn); },
    log: (level: string, message: string) => { logs.push(`${level} ${message}`); if (message === 'pages.names.refresh') looks++; },
    paths: { library: typeof library === 'string' ? () => library : library },
  };
  const call = async (channel: string, payload?: unknown): Promise<any> => handlers.get(channel)!(payload);
  /** Settles once `count` looks at the disk have ended. */
  const until = async (count: number) => {
    const start = performance.now();
    const ended = async (): Promise<void> => {
      if (looks >= count) return;
      assert.ok(performance.now() - start < 10_000, `${looks} of ${count} looks`);
      await new Promise((resolve) => setTimeout(resolve, 2));
      await ended();
    };
    await ended();
  };
  return { fake: fake as unknown as NeoMainHost, call, until, logs };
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
  const { revision, names } = await h.call('pages.dead-names');
  assert.deepEqual(names, [{
    name: 'Kelp', count: 1, notes: ['sources/Log.html'], file: false, near: [], start: { title: 'Kelp' },
    used: { id: 'sources/Log.html', title: 'Log', words: { text: 'At Tide see Kelp.', at: [12, 16] } },
  }]);
  assert.deepEqual(await h.call('pages.dead-names', { since: revision }), { revision });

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

test('each question is answered from memory and then finds what changed outside', async (t) => {
  for (const [channel, payload] of [['pages.names', undefined], ['pages.backlinks', { id: 'wiki/Tide.html' }], ['pages.properties', undefined]] as const) {
    const { library, put } = pagesLibrary(t);
    put('wiki/Tide.html', '<p>one</p>');
    const h = host(library);
    startPages(h.fake, undefined);
    const first = await h.call(channel, payload);
    // the look the first question began has ended, so what follows is not in it
    await h.until(1);
    put('wiki/Quay.html', '<meta name="tags" content="stone">\n<p>[[Tide]] [[Kelp]]</p>');
    assert.deepEqual(await h.call(channel, payload), first, channel);
    await h.until(2);
    assert.notDeepEqual(await h.call(channel, payload), first, channel);
    await h.until(3);
  }
});

test('the names with no note are looked for on the disk before each answer, and a pointing takes in what changed there', async (t) => {
  const { library, put, get } = pagesLibrary(t);
  put('wiki/Kelp Beds.html', '<p>one</p>');
  put('wiki/Quay.html', '<p>[[Kelp Bed]]</p>');
  let gone = false;
  const h = host(() => { if (gone) throw new Error('no library'); return library; });
  startPages(h.fake, undefined);
  const dead = async () => (await h.call('pages.dead-names')).names.map((n: { name: string; count: number }) => [n.name, n.count]);
  assert.deepEqual(await dead(), [['Kelp Bed', 1]]);
  put('wiki/Quay.html', '<p>[[Kelp Bed]] and [[Kelp Bed]] again</p>');
  assert.deepEqual(await dead(), [['Kelp Bed', 2]]);
  gone = true;
  assert.deepEqual(await dead(), [['Kelp Bed', 2]]);
  assert.equal(h.logs.filter((l) => l === 'warn pages.names: the look for changes made outside NEO failed').length, 1);
  gone = false;
  put('sources/Log.html', '<p>[[Kelp Bed]]</p>');
  assert.equal((await h.call('pages.point', { name: 'Kelp Bed', id: 'wiki/Kelp Beds.html' })).notes, 2);
  assert.equal(get('sources/Log.html'), '<p>[[Kelp Beds|Kelp Bed]]</p>');
});

test('the tags are looked for on the disk before each answer, and a look that fails is told of', async (t) => {
  const { library, put } = pagesLibrary(t);
  const tagged = (...tags: string[]) => `${tags.map((tag) => `<meta name="tags" content="${tag}">\n`).join('')}<p>one</p>`;
  put('wiki/Tide.html', tagged('sea'));
  let gone = false;
  const h = host(() => { if (gone) throw new Error('no library'); return library; });
  startPages(h.fake, undefined);
  assert.deepEqual(await h.call('pages.tags'), [{ value: 'sea', count: 1 }]);
  put('wiki/Quay.html', tagged('sea', 'stone'));
  assert.deepEqual(await h.call('pages.tags'), [{ value: 'sea', count: 2 }, { value: 'stone', count: 1 }]);
  gone = true;
  await assert.rejects(h.call('pages.tags'), /no library/);
  gone = false;
  put('wiki/Quay.html', tagged('stone', 'more'));
  assert.deepEqual(await h.call('pages.tags'), [{ value: 'stone', count: 1 }, { value: 'more', count: 1 }, { value: 'sea', count: 1 }]);
});

test('a look at the disk that fails is logged, and the old answer given', async (t) => {
  const { library, put } = pagesLibrary(t);
  put('wiki/Tide.html', '<p>one</p>');
  let gone = false;
  const h = host(() => { if (gone) throw new Error('no library'); return library; });
  startPages(h.fake, undefined);
  const first = await h.call('pages.names');
  await h.until(1);
  const failed = () => h.logs.filter((l) => l === 'warn pages.names: the look for changes made outside NEO failed').length;
  assert.equal(failed(), 0);
  gone = true;
  assert.deepEqual(await h.call('pages.names'), first);
  assert.deepEqual(await h.call('pages.names'), first);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(failed(), 2);
});

test('names asked for with the revision held come without rows until something changes', async (t) => {
  const { library, put } = pagesLibrary(t);
  put('wiki/Tide.html', '<p>one</p>');
  const h = host(library);
  startPages(h.fake, undefined);
  const { revision } = await h.call('pages.names', null);
  assert.deepEqual(await h.call('pages.names', { since: revision }), { revision });
  assert.equal((await h.call('pages.names', { since: 1 })).rows.length, 1);
  await h.call('pages.write', { id: 'wiki/Tide.html', before: '<p>one</p>', after: '<p>one two</p>' });
  assert.deepEqual(words(await h.call('pages.names', { since: revision })), [['wiki/Tide.html', 2]]);
  for (const payload of [{ since: 'x' }, { since: 1.5 }, { also: 1 }, 3, [], 'x', false]) {
    await assert.rejects(h.call('pages.names', payload), { name: 'TypeError', message: /^pages\.names: / }, JSON.stringify(payload));
  }
});

const NEUTRAL = {
  keys: ['type', 'project', 'setting', 'draft_status', 'pipeline', 'provenance', 'created', 'modified', 'aliases', 'topics', 'tags', 'role', 'format', 'stage', 'wg-word-goal', 'wg-daily-word-goal'],
  fixed: {
    type: ['source', 'writing', 'lore', 'subject', 'project', 'meta'],
    draft_status: ['pantsing', 'downdraft', 'updraft', 'revising', 'revised', 'submitted', 'published', 'evergreen'],
    stage: ['baby', 'child', 'adult', 'elder', 'evergreen'],
  },
};
const OWN = {
  vocabulary: ['type', 'mood', 'role'], types: ['chart', 'log'], draftStatuses: ['rough', 'fair'], roles: ['keeper', 'pilot'], stages: ['ebb', 'flow'],
};
const scheme = (library: string, text: string) => {
  mkdirSync(path.join(library, '.neo'), { recursive: true });
  writeFileSync(path.join(library, '.neo', 'scheme.json'), text);
};

test('properties are answered from the library\'s scheme, else the neutral one, with the values in use', async (t) => {
  const { library, put } = pagesLibrary(t);
  put('wiki/Tide.html', '<!doctype html>\n<meta name="type" content="log">\n<body>\n<p>one</p>\n</body>\n');
  const h = host(library);
  startPages(h.fake, undefined);
  const used = { type: [{ value: 'log', count: 1 }] };
  const unloaded = () => h.logs.filter((l) => l === 'warn pages.properties: the scheme will not load, so the neutral one is used').length;

  // a library with no scheme of its own is nothing to warn of
  assert.deepEqual(await h.call('pages.properties'), { ...NEUTRAL, used });
  assert.equal(unloaded(), 0);

  scheme(library, JSON.stringify(OWN));
  assert.deepEqual(await h.call('pages.properties'), {
    keys: ['type', 'mood', 'role'],
    fixed: { type: ['chart', 'log'], draft_status: ['rough', 'fair'], stage: ['ebb', 'flow'], role: ['keeper', 'pilot'] },
    used,
  });

  for (const [n, broken] of ['{ not json', JSON.stringify({ ...OWN, moods: [] }), '[]'].entries()) {
    scheme(library, broken);
    assert.deepEqual(await h.call('pages.properties'), { ...NEUTRAL, used }, broken);
    assert.equal(unloaded(), n + 1, broken);
  }
});

test('on the server the channels are reads: a key sent with one is not kept', async (t) => {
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

  for (const [channel, payload] of [['pages.names', null], ['pages.backlinks', { id: 'wiki/Tide.html' }], ['pages.dead-names', null], ['pages.properties', null], ['pages.tags', null]] as const) {
    assert.ok('result' in await ops.run(channel, payload, undefined, `read-${channel}`), channel);
  }
  await ops.run('pages.create', { tree: 'wiki', path: 'Kelp.html', html: '<p>weed</p>' }, undefined, 'make-1');
  const again = await ops.run('pages.dead-names', null, undefined, 'read-pages.dead-names');
  assert.deepEqual((again as { result: { names: unknown } }).result.names, [], 'asked again with its key, it answers as the library is now');
  const kept = readFileSync(path.join(h.state, 'ops-keys.jsonl'), 'utf8');
  assert.ok(!kept.includes('read-') && kept.includes('make-1'), kept);
});
