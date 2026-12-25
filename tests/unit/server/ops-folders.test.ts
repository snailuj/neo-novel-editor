// Rule: on a server given a list, the librarian and the hoard tools work below the listed
// names as they do in one library folder, and an op that would write outside them is refused
// with nothing written.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../server/folders.ts';
import { openHoardTools } from '../../../server/hoard.ts';
import { createServer } from '../../../server/http.ts';
import { openLibrary } from '../../../server/library.ts';
import { openOps } from '../../../server/ops.ts';
import { fakeClock } from './clock.ts';
import { commits, git, LIBRARIAN } from './history-support.ts';
import { captureLog, tempHoard } from './hoard.ts';
import { opDone } from './ops-support.ts';
import { clientFor } from './support.ts';
import { LIST, vault, write } from './vault.ts';

async function served(t: Parameters<typeof tempHoard>[0]) {
  const h = vault(t);
  write(h.repo, 'writing/Field Notes.md', '# Field Notes\n');
  write(h.repo, '_deprecated/Gone.md', '# Gone\n');
  write(h.repo, 'projects/Quay.md', '# Quay\n');
  // a librarian's own page, which is the kind an op may edit
  write(h.repo, 'lore/Tide.html', '<p data-block="t1">The tide is slow.</p>');
  write(h.repo, '.neo/pages/lore/Tide.html.json', JSON.stringify({
    version: 1, source: { path: '/vault/Tide.md', name: 'Tide', sha256: 'a'.repeat(64) },
    frontmatter: { type: 'lore', provenance: { author: 'librarian' } }, imported: '2026-10-15T10:00:00Z',
  }));
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  const { log } = captureLog();
  const library = await openLibrary({ repo: h.repo, library: h.library, folders: listFolders(LIST), state: h.state, log, author: null, librarian: LIBRARIAN, idleSeconds: 60, syncSeconds: 0, clock: fakeClock().clock });
  const ops = await openOps(library, { log, state: h.state });
  const hoard = await openHoardTools({ repo: h.repo, state: h.state, log, uv: { command: process.execPath } });
  const server = createServer(library.tree, { log, ops, hoard, gate: library.history.gate });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await hoard.close();
    await ops.close();
    await library.close();
  });
  const client = clientFor(server, 'tablet');
  return { h, library, client, op: (channel: string, payload: unknown) => opDone(client, channel, payload) };
}

test('Import List on a server given a list refuses every page inside the clone as inside the library, and says so rather than failing', async (t) => {
  const { library, op } = await served(t);
  const seq = library.tree.currentSeq();
  const text = ['writing/Field Notes.md', '_deprecated/Gone.md', '../outside.md', 'to: wiki'].join('\n');
  const preview = await op('wiki.import', { list: { name: 'part.txt', text }, from: 'hoard' });
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.equal(preview.json.result.count, 0);
  assert.deepEqual(preview.json.result.left.map((l: { path: string; why: string }) => [l.path, l.why]), [
    ['writing/Field Notes.md', 'it is inside the library'],
    ['_deprecated/Gone.md', 'it is inside the library'],
    ['../outside.md', 'it is outside the hoard checkout'],
  ]);
  assert.equal(library.tree.currentSeq(), seq);
});

test('the hoard projects of a clone served by list are still listed', async (t) => {
  const { client } = await served(t);
  const reply = await client.call('GET', '/v1/hoard/projects');
  assert.deepEqual([reply.status, reply.json], [200, { projects: [{ name: 'Quay' }] }]);
});

test('librarian ops create, edit, mark and blame a page of a listed folder', async (t) => {
  const { h, op } = await served(t);
  const created = await op('pages.create', { tree: 'lore', path: 'Ebb.html', html: '<p data-block="e1">The ebb.</p>' });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  const edited = await op('pages.edit', { page: 'lore/Tide.html', before: '<p data-block="t1">The tide is slow.</p>', after: '<p data-block="t1">The tide is very slow.</p>', as: 'librarian' });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(edited.json.result.ok, true, JSON.stringify(edited.json));
  assert.equal(existsSync(path.join(h.repo, 'lore', 'Ebb.html')), true);
  assert.equal(readFileSync(path.join(h.repo, 'lore', 'Tide.html'), 'utf8'), '<p data-block="t1">The tide is very slow.</p>');
  assert.deepEqual(commits(h.repo)[0].files, ['lore/Tide.html']);

  const anchor = { exact: 'tide', prefix: 'The ', suffix: ' is very slow.', pIdx: 0, off: 4 };
  const marked = await op('marks.add', { page: 'lore/Tide.html', kind: 'comment', anchor, body: 'Which tide?' });
  assert.equal(marked.status, 200, JSON.stringify(marked.json));
  assert.equal(existsSync(path.join(h.repo, '.neo', 'marks', 'lore', 'Tide.html.json')), true);

  const blame = await op('git.blame', { page: 'lore/b.html' });
  assert.equal(blame.status, 200, JSON.stringify(blame.json));
  assert.deepEqual(blame.json.result.map((line: { who: string }) => line.who), ['author']);
});

test('a librarian op on a tree the list does not serve is refused, with nothing written', async (t) => {
  const { h, op } = await served(t);
  const head = git(h.repo, 'rev-parse', 'HEAD');
  const refusedOp = await op('pages.create', { tree: 'wiki', path: 'New.html', html: '<p>new</p>' });
  assert.deepEqual([refusedOp.status, refusedOp.json.code], [403, 'not_served'], JSON.stringify(refusedOp.json));
  assert.equal(existsSync(path.join(h.repo, 'wiki')), false);
  assert.equal(git(h.repo, 'status', '--porcelain', '--untracked-files=all', '--', '.', ':!.neo'), '');
  assert.equal(git(h.repo, 'rev-parse', 'HEAD'), head);
});
