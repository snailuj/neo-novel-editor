// Rules for pages.lately where it is asked for:
// - on the server it goes by the clone's history, and an edit not committed yet is the writer's;
//   it is a read, so a key sent with it is not kept; git failing leaves the list as it was;
// - on a desktop it goes by the library's own history where one is kept, from the moment it is,
//   and by the files' dates where none is.
// Every name here is made up.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { GitLayer, resolveSettings } from '../../server/history/layer.ts';
import type { Times } from '../../server/history/note-times.ts';
import { createGit } from '../../server/history/runner.ts';
import { openLibrary } from '../../server/library.ts';
import { openOps } from '../../server/ops.ts';
import { startPages } from '../../src/hoard/pages/main.ts';
import { pagesLibrary } from './pages-support.ts';
import { fakeClock } from './server/clock.ts';
import { git, LIBRARIAN } from './server/history-support.ts';
import { isolateGitConfig, tempDir } from './server/history/git-support.ts';
import { captureLog, tempHoard } from './server/hoard.ts';

const DAY = Date.UTC(2026, 0, 1);
const hour = (n: number) => DAY + n * 3_600_000;
const commit = (repo: string, hours: number, email: string) => {
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.name=x', '-c', `user.email=${email}`, 'commit', '-q', '-m', 'x', `--date=${new Date(hour(hours)).toISOString()}`);
};
const brief = (notes: { id: string; at: number; by: string | null }[]) => notes.map((n) => [n.id, (n.at - DAY) / 3_600_000, n.by]);

test('on the server it goes by the clone\'s history, not by the dates a sync gave the files', async (t) => {
  const h = tempHoard(t);
  const write = (rel: string, text: string) => {
    const file = path.join(h.repo, 'library', rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  write('lore/Tide.html', '<p>one</p>'); write('lore/Coast.html', '<p>one</p>');
  commit(h.repo, 1, 'wren@example.invalid');
  write('lore/Tide.html', '<p>two</p>');
  commit(h.repo, 2, LIBRARIAN.email);
  const { log, lines } = captureLog();
  const library = await openLibrary({ repo: h.repo, library: h.library, state: h.state, log, author: null, librarian: LIBRARIAN, idleSeconds: 60, syncSeconds: 0, uv: { command: 'uv' }, clock: fakeClock().clock });
  const ops = await openOps(library, { log, state: h.state });
  t.after(async () => { await ops.close(); await library.close(); });
  const lately = async () => (await ops.run('pages.lately', null, undefined, 'asked-1') as { result: Parameters<typeof brief>[0] }).result;

  assert.deepEqual(brief(await lately()), [['lore/Tide.html', 2, 'librarian'], ['lore/Coast.html', 1, 'writer']]);
  const now = Date.now();
  // by another program: found by the look after an answer
  write('lore/Coast.html', '<p>two</p>');
  const until = async (id: string): Promise<void> => {
    assert.ok(Date.now() - now < 10_000, 'the look after the answer finds it');
    if ((await lately())[0]!.id === id) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
    await until(id);
  };
  await until('lore/Coast.html');
  // through the app: in the next answer
  await ops.run('pages.create', { tree: 'inbox', path: 'Kelp.html', html: '<p>weed</p>' });
  const [kelp, coast, tide] = await lately();
  assert.deepEqual([kelp!.id, kelp!.by, coast!.id, coast!.by, tide!.id], ['inbox/Kelp.html', 'writer', 'lore/Coast.html', 'writer', 'lore/Tide.html']);
  assert.ok(kelp!.at >= now && coast!.at >= now - 1000);
  const kept = path.join(h.state, 'ops-keys.jsonl');
  assert.ok(!existsSync(kept) || !readFileSync(kept, 'utf8').includes('asked-1'));
  // git failing from now on is for the log: the list is still there
  writeFileSync(path.join(h.repo, '.git', 'HEAD'), 'spoilt\n');
  while (!lines.some(({ msg }) => String(msg).startsWith('pages.lately: the history could not be read'))) {
    assert.ok(Date.now() - now < 20_000, 'the failure is logged');
    assert.equal((await lately()).length, 3);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.deepEqual((await lately()).map((n) => n.id), ['inbox/Kelp.html', 'lore/Coast.html', 'lore/Tide.html']);
});

test('on a desktop it goes by the files\' dates until a history is kept, and by that from then on', async (t) => {
  isolateGitConfig(t, { name: 'Wren', email: 'wren@example.invalid' });
  const { library, put } = pagesLibrary(t);
  put('library.json', '{"shelves":[]}');
  for (const [i, name] of ['Tide', 'Coast'].entries()) {
    put(`lore/${name}.html`, '<p>x</p>');
    utimesSync(path.join(library, `lore/${name}.html`), new Date(hour(i + 1)), new Date(hour(i + 1)));
  }
  const layer = new GitLayer({
    git: createGit({ hooksPath: tempDir(t) }), library, settings: resolveSettings({}, () => {}), attributesFile: path.join(tempDir(t), 'a'), textconv: { command: 'cat' }, log: () => {},
  });
  t.after(async () => { layer.stop(); await layer.drained(); });
  const handlers = new Map<string, (payload: unknown) => unknown>();
  const host = { handle: (channel: string, fn: (payload: unknown) => unknown) => { handlers.set(channel, fn); }, log: () => {}, paths: { library: () => library } };
  const opened = layer.open();
  startPages(host as unknown as NeoMainHost, layer, opened);
  const lately = async () => brief(await handlers.get('pages.lately')!(undefined) as Parameters<typeof brief>[0]);
  assert.deepEqual(await lately(), [['lore/Coast.html', 2, null], ['lore/Tide.html', 1, null]]);
  await layer.keepHistory();
  for (let i = 0; i < 500 && (await lately())[0]![2] === null; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  // the first commit holds every note, and is of none of their changes
  assert.deepEqual(await lately(), [['lore/Coast.html', 2, 'writer'], ['lore/Tide.html', 1, 'writer']]);
});

test('Ctrl+O\'s names are dated by the same rule once it is known, and told again when a date moves', async (t) => {
  const { library, put } = pagesLibrary(t);
  for (const name of ['Tide', 'Coast', 'Kelp', 'Moss', 'Fern', 'Old']) put(`lore/${name}.html`, '<p>x</p>');
  const times = new Map<string, Times>([
    ['lore/Tide.html', { writer: hour(9) }], ['lore/Coast.html', { writer: hour(1), librarian: hour(13) }], ['lore/Kelp.html', { librarian: hour(12) }],
    ['lore/Moss.html', { librarian: hour(11) }], ['lore/Fern.html', { writer: hour(3), librarian: hour(10) }],
  ]);
  const handlers = new Map<string, (payload: unknown) => unknown>();
  const host = { handle: (channel: string, fn: (payload: unknown) => unknown) => { handlers.set(channel, fn); }, log: () => {}, paths: { library: () => library } };
  startPages(host as unknown as NeoMainHost, { noteTimes: async () => ({ times: new Map(times), open: new Set<string>() }) } as unknown as GitLayer);
  const names = async (since?: number) => await handlers.get('pages.names')!({ since }) as { revision: number; rows?: { title: string; mtime: number }[] };
  const told = async (since: number, tries = 200): Promise<Awaited<ReturnType<typeof names>>> => {
    const answer = await names(since);
    if (answer.rows) return answer;
    assert.ok(tries, 'the names are told again');
    await new Promise((resolve) => setTimeout(resolve, 10));
    return told(since, tries - 1);
  };
  const first = await names(); // from the files' dates, with no wait for the history
  assert.ok(first.rows!.every((row) => row.mtime > hour(24)));
  const { revision, rows } = await told(first.revision);
  assert.deepEqual(Object.fromEntries(rows!.map((row) => [row.title, row.mtime && (row.mtime - DAY) / 3_600_000])), { Tide: 9, Coast: 13, Kelp: 12, Moss: 11, Fern: 3, Old: 0 });
  await handlers.get('pages.lately')!(undefined);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal((await names(revision)).rows, undefined, 'nothing moved');
  times.set('lore/Old.html', { writer: hour(14) });
  assert.equal((await told(revision)).rows!.find((row) => row.title === 'Old')!.mtime, hour(14));
});
