// Rule No-Words-Of-Unserved-Pages: what the server keeps or makes from a page (its marks, its
// details, Ripple's jobs and cards, an answer kept for a retry, a job's result) is told only
// while the page itself is served. Each check has its twin on a served page.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../server/folders.ts';
import { createServer } from '../../../server/http.ts';
import { openLibrary } from '../../../server/library.ts';
import { openOps, type OpsOptions } from '../../../server/ops.ts';
import { fakeClock } from './clock.ts';
import { commits, git, LIBRARIAN } from './history-support.ts';
import { captureLog, type Hoard } from './hoard.ts';
import { opDone } from './ops-support.ts';
import { clientFor } from './support.ts';
import { vault, write } from './vault.ts';

type T = Parameters<typeof vault>[0];
const note = (words: string) => `<meta name="type" content="lore">\n<p data-block="t1">${words}</p>`;
const marksOf = (page: string) => `.neo/marks/${page}.json`;
const detailsOf = (page: string) => `.neo/pages/${page}.json`;
const [WHARF, TIDE] = ['wiki/Wharf.html', 'lore/Tide.html'];

/** A clone holding `files`, committed. */
function cloneOf(t: T, files: Record<string, string>): Hoard {
  const h = vault(t);
  for (const [rel, text] of Object.entries(files)) write(h.repo, rel, text);
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  return h;
}

/** The server on `h`, serving `list` until `stop`, which a restart with another list calls first. */
async function serving(t: T, h: Hoard, list: string[], options: Partial<OpsOptions> = {}) {
  const { log } = captureLog();
  const library = await openLibrary({ repo: h.repo, library: '', folders: listFolders(list), state: h.state, log, author: null, librarian: LIBRARIAN, idleSeconds: 60, syncSeconds: 0, uv: { command: 'uv' }, clock: fakeClock().clock });
  const ops = await openOps(library, { log, state: h.state, ...options });
  const server = createServer(library.tree, { log, ops, gate: library.history.gate });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= (async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await ops.settled();
    await ops.close();
    await library.close();
  })());
  t.after(stop);
  const client = clientFor(server, 'tablet');
  return { library, client, stop, op: (channel: string, payload: unknown) => opDone(client, channel, payload) };
}

const text = (h: Hoard, rel: string) => readFileSync(path.join(h.repo, rel), 'utf8');
const live = async (s: Awaited<ReturnType<typeof serving>>) => (await s.client.changes(0)).json.changes.filter((c: { version: string | null }) => c.version !== null).map((c: { path: string }) => c.path) as string[];

test('a page\'s marks and details are read, written, moved and told of only where the page is served', async (t) => {
  const h = cloneOf(t, Object.fromEntries([WHARF, TIDE].flatMap((p) => [[p, note('Words.')], [marksOf(p), '{"a":1}'], [detailsOf(p), '{"b":1}']])));
  const s = await serving(t, h, ['lore']);
  const files = await live(s);
  for (const kept of [marksOf, detailsOf]) {
    const [no, yes] = [kept(WHARF), kept(TIDE)];
    assert.deepEqual([files.includes(no), files.includes(yes)], [false, true]);
    const { version } = (await s.client.put(yes, '{"c":1}', { 'If-Match': (await s.client.get(yes)).headers.etag as string })).json;
    for (const p of [no, no.replace('.neo/', '.neo/../.neo/'), no.replace(/marks|pages/, (kind) => kind.toUpperCase()), `${no}.bak`, kept('wiki/New.html')]) {
      for (const [how, reply] of Object.entries({
        get: await s.client.get(p), put: await s.client.put(p, 'x', { 'If-None-Match': '*' }), del: await s.client.del(p, version), from: await s.client.move(p, kept('lore/B.html'), version), to: await s.client.move(yes, p, version),
      })) assert.match(String(reply.status), /^40[03]$/, `${how} ${p}`);
    }
    assert.equal(text(h, no).length, 7);
    assert.equal((await s.client.move(yes, kept('lore/New.html'), version)).status, 200, 'the twin: details may come before their page');
  }
  for (const p of ['.neo/pages/renames.json', '.neo/companion.json', '.neo/ripple/brief.md']) assert.equal((await s.client.put(p, '{}', { 'If-None-Match': '*' })).status, 200, `${p} is of no one page`);
});

test('the marks and details of a page the list leaves out are still committed', async (t) => {
  const h = cloneOf(t, { [WHARF]: note('Words.'), [marksOf(WHARF)]: '{"a":1}' });
  const s = await serving(t, h, ['lore']);
  write(h.repo, marksOf(WHARF), '{"a":2}');
  await s.op('git.checkpoint', { reason: 'book-close' });
  assert.deepEqual(commits(h.repo)[0]!.files, [marksOf(WHARF)]);
});

test('the marks of a page whose place a link takes are gone from the devices with the page, and come back with it', async (t) => {
  const h = cloneOf(t, { [TIDE]: note('Words.'), [marksOf(TIDE)]: '{"a":1}' });
  const { library: { tree }, ...s } = await serving(t, h, ['lore']);
  const both = async () => { await tree.rescan([TIDE]); const files = await live({ library: { tree }, ...s } as never); return [TIDE, marksOf(TIDE)].map((p) => files.includes(p)); };
  assert.deepEqual(await both(), [true, true]);
  rmSync(path.join(h.repo, TIDE));
  symlinkSync('../secret.txt', path.join(h.repo, TIDE));
  assert.deepEqual(await both(), [false, false]);
  rmSync(path.join(h.repo, TIDE));
  write(h.repo, TIDE, note('Words.'));
  assert.deepEqual(await both(), [true, true]);
  assert.ok(existsSync(path.join(h.repo, marksOf(TIDE))));
});
