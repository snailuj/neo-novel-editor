// The server as it is started: server/main.ts in its own process, spoken to over HTTP. The
// other tests put a server together themselves, so only this one sees what main.ts leaves out.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { git, LIBRARIAN } from './history-support.ts';
import { tempHoard, type Hoard } from './hoard.ts';
import { opDone } from './ops-support.ts';
import { addedTo, clientAt, launch } from './support.ts';
import { LIST, vault } from './vault.ts';

const SERVER = path.resolve(import.meta.dirname, '../../../server');

/** Starts main.ts with `preload` loaded before it, and gives its port once it listens; the test's end stops it. */
async function running(t: { after(fn: () => Promise<void>): void }, h: Hoard, preload: string, extra: string[] = [], said: string[] = []): Promise<number> {
  const listening = await addedTo(['--state', h.state]);
  const child = spawn(process.execPath, [
    '--import', pathToFileURL(preload).href, path.join(SERVER, 'main.ts'),
    '--repo', h.repo, '--state', h.state, '--port', '0', '--idle-seconds', '3600', '--sync-seconds', '0',
    '--librarian', `${LIBRARIAN.name} <${LIBRARIAN.email}>`, ...extra,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const ended = once(child, 'exit');
  t.after(async () => { child.kill(); await ended; });
  let out = '';
  return new Promise((resolve, reject) => {
    const read = (chunk: Buffer) => {
      out += chunk.toString();
      const port = /"msg":"listening".*?"port":(\d+)/.exec(out)?.[1];
      if (port) { said.push(out); resolve(listening(Number(port))); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    ended.then(() => reject(new Error(`the server stopped before it listened: ${out}`)), reject);
  });
}

// Loaded before main.ts, this keeps every page of a refused librarian commit held: each changes on disk
// before the librarian puts it back, and the history, which knows the edit's words by its claim and would
// take the page over, is kept from letting it go. A file without a claim stays held like this.
const HELD_AS_THE_CHECK_REFUSES = (library: string) => `
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { Gate } from ${JSON.stringify(pathToFileURL(path.join(SERVER, 'history', 'gate.ts')).href)};
const judge = Gate.prototype.judge;
Gate.prototype.judge = function (staged, blocking) {
  if (!blocking) return judge.call(this, staged, blocking);
  for (const rel of staged) appendFileSync(path.join(${JSON.stringify(library)}, rel), '<p>By hand.</p>');
  this.refuse(staged, []);
};
Gate.prototype.release = () => {};
`;

const BEFORE = '<p data-block="b1">The quay is old.</p>';
const REFUSED = '<p data-block="b1">The quay is new.</p>';
const TYPED = '<p data-block="b1">Typed on the tablet.</p>';

test('Held-Until-The-Writer-Saves: on the server as it is started, a device\'s save, delete or move of a held page frees it for the next commit', async (t) => {
  const h = tempHoard(t);
  const lib = path.join(h.repo, 'library');
  const put = (file: string, text: string) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
  const pages = ['wiki/Deleted.html', 'wiki/Moved.html', 'wiki/Saved.html'] as const;
  for (const page of pages) {
    put(path.join(lib, page), BEFORE);
    put(path.join(lib, '.neo', 'pages', `${page}.json`), JSON.stringify({
      version: 1, source: { path: '/vault/Harbour.md', name: 'Harbour', sha256: 'a'.repeat(64) },
      frontmatter: { type: 'lore', provenance: { author: 'librarian' } }, imported: '2026-10-15T10:00:00Z',
    }));
  }
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  const preload = path.join(h.root, 'preload.mjs');
  writeFileSync(preload, HELD_AS_THE_CHECK_REFUSES(lib));
  const client = clientAt(await running(t, h, preload), 'tablet');
  const held = async () => (await opDone(client, 'git.findings', null)).json.result.held as string[];

  for (const page of pages) await opDone(client, 'pages.edit', { page, before: BEFORE, after: REFUSED, as: 'librarian' });
  assert.deepEqual(await held(), [...pages], 'the baseline: every page is held');

  const [deleted, moved, saved] = pages;
  const version = async (page: string) => String((await client.get(page)).headers.etag).replaceAll('"', '');
  assert.equal((await client.put(saved, TYPED, { 'If-Match': `"${await version(saved)}"` })).status, 200);
  assert.deepEqual(await held(), [deleted, moved], 'the save frees its page alone');
  assert.equal((await client.del(deleted, await version(deleted))).status, 200);
  assert.deepEqual(await held(), [moved], 'the delete frees its page');
  assert.equal((await client.move(moved, 'wiki/Elsewhere.html', await version(moved))).status, 200);
  assert.deepEqual(await held(), [], 'the move frees its page');

  assert.equal((await opDone(client, 'git.checkpoint', { reason: 'book-close' })).status, 200);
  assert.equal(git(h.repo, 'status', '--porcelain').trim(), '', 'nothing is left for the sync to wait on');
  assert.equal(git(h.repo, 'show', `HEAD:library/${saved}`), TYPED);
  assert.equal(readFileSync(path.join(lib, saved), 'utf8'), TYPED);
  assert.notEqual(git(h.repo, 'log', '-1', '--format=%an', '--', `library/${saved}`).trim(), LIBRARIAN.name, 'the words typed are the writer\'s');
});

test('the server as it is started with --folders serves the listed names of the clone, and says the list as it starts to listen', async (t) => {
  const h = vault(t);
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  const preload = path.join(h.root, 'preload.mjs');
  writeFileSync(preload, '');
  const said: string[] = [];
  const client = clientAt(await running(t, h, preload, ['--folders', LIST.join(',')], said));

  assert.equal((await client.get('inbox/a.html')).body.toString(), '<p>a</p>');
  assert.equal((await client.get('secret.txt')).json.code, 'not_served');
  assert.equal((await opDone(client, 'pages.create', { tree: 'lore', path: 'Tide.html', html: '<p>Tide.</p>' })).status, 200);
  assert.equal(existsSync(path.join(h.repo, 'lore', 'Tide.html')), true);
  const listening = said.join('').split('\n').find((line) => line.includes('"msg":"listening"'))!;
  assert.deepEqual(JSON.parse(listening).folders, ['.neo/', 'Conflicts/', 'INDEX.html', 'Unsaved/', 'book-*/', 'inbox/', 'library.json', 'lore/', 'projects/', 'sources/', 'writing/']);
});

// The server credits an edit told of by a device only once it has heard of a save by that device, which
// it does through the `history` main.ts passes on. Left out, nothing else fails: the words become the writer's.
test('on the server as it is started, a page saved with words of the librarian and of two devices credits each line to who wrote it', async (t) => {
  const h = tempHoard(t);
  const page = 'wiki/Harbour.html';
  const file = path.join(h.repo, 'library', page);
  const line = (id: string, words: string) => `<p data-block="${id}">${words}</p>\n`;
  const [quay, bell] = [line('a', 'The quay is old.'), line('c', 'The bell rings.')];
  const seed = quay + line('b', 'The gate is shut.') + bell;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, seed);
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  const port = await launch(t, ['--repo', h.repo, '--state', h.state, '--idle-seconds', '3600', '--sync-seconds', '0']);
  const [tablet, laptop] = [clientAt(port, 'tablet'), clientAt(port, 'laptop')];
  const save = async (device: typeof tablet, words: string) => {
    const { headers } = await device.get(page);
    assert.equal((await device.put(page, words, { 'If-Match': String(headers.etag) })).status, 200);
  };

  const gate = line('b', 'The gate is open.');
  await save(laptop, seed + line('d', 'Typed on the laptop.'));
  assert.equal((await opDone(tablet, 'git.credit', { page, before: seed, after: quay + gate + bell })).status, 200);
  const merged = quay + gate + bell + line('d', 'Typed on the laptop.') + line('e', 'Typed on the tablet.');
  await save(tablet, merged);
  assert.equal((await opDone(tablet, 'git.checkpoint', { reason: 'book-close' })).status, 200);

  assert.equal(git(h.repo, 'show', `HEAD:library/${page}`), merged);
  const blame = (await opDone(tablet, 'git.blame', { page })).json.result as { html: string; who: string }[];
  assert.deepEqual(blame.map(({ html, who }) => [/>([^<]+)</.exec(html)?.[1], who]), [
    ['The quay is old.', 'author'], ['The gate is open.', 'librarian'], ['The bell rings.', 'author'],
    ['Typed on the laptop.', 'author'], ['Typed on the tablet.', 'author'],
  ]);
});
