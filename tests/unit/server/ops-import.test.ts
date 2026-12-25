// Rules for Import List on the server (POST /v1/ops/wiki.import):
// - Import-Reads-The-Old-Vault-Alone: a list's paths resolve against the checkout it names (the
//   server's hoard clone or its old vault), and a path outside that checkout, inside the
//   library, or in the clone and not served, is left out with why, never read;
// - Import-Preview-Writes-Nothing: without apply the answer says what would come in, and
//   the seq does not move;
// - Import-Writes-Through-The-Tree: an applied import leaves nothing for a rescan to find, and
//   lands as the author's commit, then the librarian's;
// - Ripple-Watches-Before-Import: an import into a library Ripple has never run on sets
//   Ripple's cursor first, so the next run makes jobs for the imported pages.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../../../server/http.ts';
import { openLibrary } from '../../../server/library.ts';
import { openOps } from '../../../server/ops.ts';
import { fakeClock } from './clock.ts';
import { tempDir } from './history/git-support.ts';
import { git, LIBRARIAN } from './history-support.ts';
import { captureLog, tempHoard } from './hoard.ts';
import { filesUnder, opDone, stopMerge, stuckAfter } from './ops-support.ts';
import { clientFor } from './support.ts';

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

async function started(t: Parameters<typeof tempHoard>[0], o: { oldVault?: boolean } = {}) {
  const h = tempHoard(t);
  const lib = path.join(h.repo, 'library');
  write(path.join(lib, 'wiki', 'Existing.html'), '<p data-block="e1">Already here.</p>');
  const oldVault = tempDir(t, 'old-vault-');
  mkdirSync(path.join(oldVault, '.obsidian'));
  // the clone holds the pages too, beside its library, where no import reads them
  for (const [root, wall] of [[oldVault, 'timber'], [h.repo, 'brick']] as const) {
    write(path.join(root, 'lore', 'Harbour.md'), `---\ntype: lore\n---\n# Harbour\n\nThe harbour wall is made of ${wall}.\n`);
    write(path.join(root, 'writing', 'notes', 'Field Notes.md'), '# Field Notes\n\nNotes on the [[Harbour]].\n');
  }
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  write(path.join(oldVault, 'Old Pier.md'), '# Old Pier\n\nThe pier the storm took.\n');
  write(path.join(oldVault, 'pictures', 'pier.png'), 'not really a png');
  write(path.join(oldVault, '..', 'outside.md'), '# Outside\n\nNever read.\n');
  const { lines, log } = captureLog();
  const library = await openLibrary({ repo: h.repo, library: h.library, state: h.state, log, author: null, librarian: LIBRARIAN, idleSeconds: 60, syncSeconds: 0, uv: { command: 'uv' }, clock: fakeClock().clock });
  const ops = await openOps(library, { log, state: h.state, ...(o.oldVault === false ? {} : { oldVault }) });
  const server = createServer(library.tree, { log, ops, gate: library.history.gate });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await ops.settled(); await library.close(); });
  const client = clientFor(server, 'laptop');
  return { h, lib, library, client, lines, oldVault, op: (channel: string, payload: unknown) => opDone(client, channel, payload) };
}

const LIST = [
  '# a list from the old vault',
  'writing/notes/Field Notes.md',
  '../outside.md',
  'to: wiki',
  'lore/Harbour.md',
].join('\n');

test('Import-Preview-Writes-Nothing and Import-Reads-The-Old-Vault-Alone: a preview says what comes in and leaves out what is not the checkout\'s', async (t) => {
  const { library, op } = await started(t);
  const seq0 = library.tree.currentSeq();
  const preview = await op('wiki.import', { list: { name: 'part-1.txt', text: LIST }, from: 'old-vault' });
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.equal(preview.job, null, 'a preview answers at once');
  const { count, message, detail, left } = preview.json.result;
  assert.equal(count, 2);
  assert.equal(message, 'Import 2 pages into sources and the wiki?');
  assert.match(detail, /Field Notes/);
  assert.deepEqual(left.map((l: { path: string; why: string }) => [l.path, l.why]), [
    ['../outside.md', 'it is outside the old vault checkout'],
  ]);
  assert.equal(library.tree.currentSeq(), seq0, 'a preview writes nothing');

  // a list of the clone's own pages: those in the library are in already, and the rest are not served
  const text = ['lore/Harbour.md', '../outside.md', 'library/wiki/Existing.md', 'no/such.md'].join('\n');
  for (const apply of [false, true]) {
    const own = await op('wiki.import', { list: { name: 'own.txt', text }, from: 'hoard', apply });
    assert.deepEqual([own.status, own.json.result.count], [200, 0], JSON.stringify(own.json));
    assert.deepEqual(own.json.result.left.map((l: { path: string; why: string }) => [l.path, l.why]), [
      ['lore/Harbour.md', 'the server does not serve it: it serves what --folders (NEO_SERVER_FOLDERS) lists, and no link'],
      ['../outside.md', 'it is outside the hoard checkout'],
      ['library/wiki/Existing.md', 'it is inside the library'],
      ['no/such.md', 'the server does not serve it: it serves what --folders (NEO_SERVER_FOLDERS) lists, and no link'],
    ]);
  }
  assert.equal(library.tree.currentSeq(), seq0);
});

test('Import-Writes-Through-The-Tree and Ripple-Watches-Before-Import: an applied import is in the tree, committed, and Ripple has jobs for it', async (t) => {
  const { h, lib, library, client, op } = await started(t);
  const seq0 = library.tree.currentSeq();
  const applied = await op('wiki.import', { list: { name: 'part-1.txt', text: LIST }, from: 'old-vault', apply: true });
  assert.ok(applied.job, 'an applied import runs as a job');
  assert.equal(applied.status, 200, JSON.stringify(applied.json));
  assert.equal(applied.json.result.message, '2 pages are in sources and the wiki.');
  assert.equal(applied.json.result.ripple, 'watching', 'the import set Ripple watching first');
  assert.match((await client.get('wiki/Harbour.html')).body.toString('utf8'), /made of timber/);
  assert.match((await client.get('sources/writing/notes/Field Notes.html')).body.toString('utf8'), /Notes on the/);
  assert.equal(await library.tree.rescan(filesUnder(lib)), 0, 'every file the import wrote was already counted by the tree');
  const changed = (await client.changes(seq0)).json.changes.map((c: { path: string }) => c.path);
  for (const p of ['.neo/manifest.jsonl', '.neo/changes.jsonl', '.neo/pages/wiki/Harbour.html.json', '.neo/ripple/rulings.jsonl']) {
    assert.ok(changed.includes(p), `${p} is in the changes: ${changed.join(', ')}`);
  }
  const authors = git(h.repo, 'log', '-2', '--format=%an|%(trailers:key=Neo-Device,valueonly,separator=%x2C)').trim().split('\n');
  assert.deepEqual(authors, [`${LIBRARIAN.name}|laptop`, 'Test|laptop']);
  const run = await op('ripple.run', {});
  assert.equal(run.json.result.baseline, false);
  assert.ok(run.json.result.made >= 2, `the imported pages are jobs: ${JSON.stringify(run.json.result)}`);
});

test('the old vault is read only where the server has one, and a list that does not read is a 400', async (t) => {
  const none = await started(t, { oldVault: false });
  const refused = await none.op('wiki.import', { list: { name: 'old.txt', text: 'Old Pier.md' }, from: 'old-vault' });
  assert.deepEqual([refused.status, refused.json.code], [503, 'tool_unavailable']);
  const bad = await none.op('wiki.import', { list: { name: 'bad.txt', text: 'to: nowhere\nx.md' }, from: 'hoard' });
  assert.deepEqual([bad.status, bad.json.code], [400, 'bad_list']);
  const schema = await none.op('wiki.import', { from: 'pages' });
  assert.deepEqual([schema.status, schema.json.code], [400, 'bad_payload']);

  const withVault = await started(t);
  const old = await withVault.op('wiki.import', { list: { name: 'old.txt', text: 'Old Pier.md' }, from: 'old-vault', apply: true });
  assert.equal(old.status, 200, JSON.stringify(old.json));
  assert.match((await withVault.client.get('sources/Old Pier.html')).body.toString('utf8'), /storm took/);
});

// Rule Images-From-The-Old-Vault: `@old-vault` names the old vault's checkout in an `images
// from:` line, so a list finds images in a part of it that is a vault of its own. A folder of
// the clone is left out: its images are not served.
test('Images-From-The-Old-Vault: a list looks for images there through @old-vault, and in no folder of the clone', async (t) => {
  const { h, oldVault: old, client, op } = await started(t);
  mkdirSync(path.join(old, 'writing', '.obsidian'), { recursive: true });
  write(path.join(old, 'writing', 'Pier Page.md'), '# Pier Page\n\n![[pier.png]]\n');
  write(path.join(h.repo, 'pictures', 'pier.png'), 'the clone\'s own');
  const clones = await op('wiki.import', { list: { name: 'none.txt', text: `images from: ${h.repo}/pictures\nwriting/Pier Page.md` }, from: 'old-vault' });
  assert.match(clones.json.result.detail, /pier\.png/, 'the image is told as missing');
  const oldVault = (await op('wiki.import', { list: { name: 'none.txt', text: 'images from: @old-vault/pictures\nwriting/Pier Page.md' }, from: 'old-vault', apply: true })).json;
  assert.equal(oldVault.result.applied, true, JSON.stringify(oldVault));
  assert.equal((await client.get('sources/attachments/pier.png')).status, 200, 'the image came from the old vault');
});

// Rule Import-Commits-Only-Its-Own: an import's two commits hold only the files the import
// wrote, so a device's PUT that lands mid-import is never committed under the librarian's
// name, and stays for the author's next commit.
test('Import-Commits-Only-Its-Own: a PUT that lands mid-import stays out of the import\'s commits', async (t) => {
  const { serverImport } = await import('../../../server/import.ts');
  const { treeWriter } = await import('../../../server/writer.ts');
  const { asDevice } = await import('../../../server/device.ts');
  const { h, lib, library, oldVault } = await started(t);
  const landed: string[] = [];
  const importer = serverImport({
    sources: { hoard: h.repo, oldVault }, serves: library.history.repo.serves, library: lib, writer: treeWriter(lib, library.tree), history: library.history, tree: library.tree,
    // a device writes while the import is between its two commits
    pages: { announce: async () => { if (!landed.length) { landed.push('book-1/chapters/c1.html'); await library.tree.put('book-1/chapters/c1.html', Buffer.from('<p>Typed meanwhile.</p>'), { ifNoneMatch: '*', device: 'tablet' }); } }, list: async () => [] },
    marks: { list: async () => [], addAll: async () => {} },
    ripple: { watch: async () => false },
    refusal: library.refusal,
    log: () => {},
  });
  const done = await asDevice('laptop', () => importer.run({ list: { name: 'one.txt', text: 'to: wiki\nlore/Harbour.md' }, from: 'old-vault', apply: true }));
  assert.equal((done as { applied: boolean }).applied, true);
  assert.deepEqual(landed, ['book-1/chapters/c1.html'], 'the PUT landed mid-import');
  const files = (sha: string) => git(h.repo, 'show', '--name-only', '--format=', sha).trim().split('\n').filter(Boolean).sort();
  const [librarian, author] = git(h.repo, 'log', '-2', '--format=%H|%an').trim().split('\n').map((l) => l.split('|'));
  assert.equal(librarian![1], LIBRARIAN.name);
  assert.deepEqual(git(h.repo, 'log', '-2', '--format=%s').trim().split('\n').map((s) => s.startsWith('librarian: ')), [true, false], 'only the librarian\'s commit says it is');
  assert.ok(!files(librarian![0]!).includes('library/book-1/chapters/c1.html'), `the librarian's commit holds only the import's files: ${files(librarian![0]!).join(', ')}`);
  assert.ok(!files(author![0]!).includes('library/book-1/chapters/c1.html'), 'and so does the author\'s');
  assert.match(git(h.repo, 'status', '--porcelain'), /library\/book-1\//, 'the PUT waits for the next commit');
});

// An importer with `announce` in place of the page store's, for tests that act between the
// import's writes.
async function importerFor(t: Parameters<typeof tempHoard>[0], announce: (change: { page: string }, s: Awaited<ReturnType<typeof started>>) => Promise<void>) {
  const { serverImport } = await import('../../../server/import.ts');
  const { treeWriter } = await import('../../../server/writer.ts');
  const { asDevice } = await import('../../../server/device.ts');
  const s = await started(t);
  const importer = serverImport({
    sources: { hoard: s.h.repo, oldVault: s.oldVault }, serves: s.library.history.repo.serves, library: s.lib, writer: treeWriter(s.lib, s.library.tree), history: s.library.history, tree: s.library.tree,
    pages: { announce: (change) => announce(change, s), list: async () => [] },
    marks: { list: async () => [], addAll: async () => {} },
    ripple: { watch: async () => false },
    refusal: s.library.refusal, log: () => {},
  });
  const run = (text: string) => asDevice('laptop', () => importer.run({ list: { name: 'one.txt', text }, from: 'old-vault', apply: true }));
  return { ...s, run };
}
const BOTH = 'to: wiki\nlore/Harbour.md\nwriting/notes/Field Notes.md';
const tabletPut = (s: Awaited<ReturnType<typeof started>>, p: string, text: string) => {
  const version = s.library.tree.version(p);
  return s.library.tree.put(p, Buffer.from(text), version === null ? { ifNoneMatch: '*', device: 'tablet' } : { ifMatch: version, device: 'tablet' });
};

// Rule Import-Never-Writes-Over-A-Device: each import write names the bytes it read, so a
// device's write that lands between the import's read and its write is kept, and the import
// stops with a 409 rather than writing over it.
test('Import-Never-Writes-Over-A-Device: a page a device writes mid-import keeps the device\'s words', async (t) => {
  const seen: string[] = [];
  const s = await importerFor(t, async (change, s) => {
    seen.push(change.page);
    // Harbour's first, author-only text is already written; its full text is written after this
    if (seen.length === 1) await tabletPut(s, 'wiki/Harbour.html', '<p>The tablet\'s harbour.</p>');
  });
  assert.equal(s.library.tree.version('wiki/Harbour.html'), null, 'the baseline: no Harbour page yet');
  await assert.rejects(s.run(BOTH), (err: unknown) => (err as { code?: string }).code === 'stale', 'a stop that a device write caused is a stale refusal, which a retry under the same key runs again');
  assert.deepEqual(seen, ['wiki/Field Notes.html'], 'the import stopped at Harbour');
  assert.equal(readFileSync(path.join(s.lib, 'wiki', 'Harbour.html'), 'utf8'), '<p>The tablet\'s harbour.</p>');
});

// Rule Import-Commits-Only-What-Stands: the librarian's commit takes an imported file only
// while the disk still holds what the import wrote; a later write by a device, or by a program
// outside the server, waits for the author's next commit.
test('Import-Commits-Only-What-Stands: a page a device writes after the import wrote it stays out of the librarian\'s commit', async (t) => {
  const seen: string[] = [];
  const s = await importerFor(t, async (change, s) => {
    seen.push(change.page);
    if (seen.length === 2) await tabletPut(s, 'wiki/Field Notes.html', '<p>The tablet\'s notes.</p>');
  });
  const done = await s.run(BOTH);
  assert.equal((done as { applied: boolean }).applied, true);
  assert.equal(seen.length, 2, 'the device wrote mid-import');
  const [librarian] = git(s.h.repo, 'log', '-1', '--format=%H %an').trim().split(' ');
  assert.equal(git(s.h.repo, 'log', '-1', '--format=%an').trim(), LIBRARIAN.name);
  const files = git(s.h.repo, 'show', '--name-only', '--format=', librarian!).trim().split('\n');
  assert.ok(files.includes('library/wiki/Harbour.html'), `the baseline: the commit holds the import's other page: ${files.join(', ')}`);
  assert.ok(!files.includes('library/wiki/Field Notes.html'), 'the device\'s page is not committed as the librarian\'s');
  assert.match(git(s.h.repo, 'status', '--porcelain'), /wiki\/Field Notes\.html/, 'it waits for the next commit');
});

test('Import-Commits-Only-What-Stands: a page changed outside the server after the import wrote it stays out of the librarian\'s commit', async (t) => {
  const seen: string[] = [];
  const s = await importerFor(t, async (change, s) => {
    seen.push(change.page);
    if (seen.length === 2) writeFileSync(path.join(s.lib, 'wiki', 'Field Notes.html'), '<p>Typed outside.</p>');
  });
  await s.run(BOTH);
  assert.equal(seen.length, 2, 'the page changed mid-import');
  assert.equal(git(s.h.repo, 'log', '-1', '--format=%an').trim(), LIBRARIAN.name);
  const files = git(s.h.repo, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n');
  assert.ok(files.includes('library/wiki/Harbour.html'), `the baseline: the commit holds the import's other page: ${files.join(', ')}`);
  assert.ok(!files.includes('library/wiki/Field Notes.html'), 'the changed page is not committed as the librarian\'s');
  assert.equal(readFileSync(path.join(s.lib, 'wiki', 'Field Notes.html'), 'utf8'), '<p>Typed outside.</p>');
});

// Rule Idle-Commits-Leave-An-Import-Out: while an import runs, a commit of the devices'
// writing holds none of the files the import wrote, so none is credited to the author.
test('Idle-Commits-Leave-An-Import-Out: an idle commit mid-import takes the device\'s writing and none of the import\'s', async (t) => {
  let idle: string | null = null;
  let dirty = '';
  const s = await importerFor(t, async (change, s) => {
    // Harbour is announced once its full text, the librarian's too, is written
    if (change.page !== 'wiki/Harbour.html') return;
    await tabletPut(s, 'book-1/chapters/c1.html', '<p>Typed meanwhile.</p>');
    dirty = git(s.h.repo, 'status', '--porcelain');
    idle = (await s.library.history.commit('idle')) ?? '';
  });
  await s.run(BOTH);
  assert.ok(idle, 'the idle commit was made');
  assert.match(dirty, /library\/wiki\/Harbour\.html/, 'the baseline: the import\'s page was uncommitted when the idle commit ran');
  const files = git(s.h.repo, 'show', '--name-only', '--format=', idle!).trim().split('\n');
  assert.ok(files.includes('library/book-1/chapters/c1.html'), `the baseline: the idle commit holds the device's chapter: ${files.join(', ')}`);
  assert.deepEqual(files.filter((f) => f.startsWith('library/wiki/') || f.startsWith('library/.neo/')), [], 'and none of the import\'s files');
});

// Taken out after parsing, as JSON writes each backslash of a Windows path twice.
const record = (line: string, repo: string) => JSON.parse(line, (_key, v) => (typeof v === 'string' ? v.split(repo).join('<repo>') : v)) as Record<string, unknown>;

test('a record loses the clone\'s folder from its paths, a Windows one too, and nothing else', () => {
  const line = JSON.stringify({ src: 'D:\\neo-temp\\repo\\lore\\Harbour.md', dest: 'wiki/Harbour.html', hop: 2 });
  assert.deepEqual(record(line, 'D:\\neo-temp\\repo'), { src: '<repo>\\lore\\Harbour.md', dest: 'wiki/Harbour.html', hop: 2 });
});

// What a library holds after an import, less what differs between any two clean runs
// (times, the clone's folder, block ids and the hashes and ids made from them), so two compare.
function footprint(lib: string, repo: string) {
  const read = (rel: string) => readFileSync(path.join(lib, rel), 'utf8');
  const lines = (rel: string) => read(rel).split('\n').filter(Boolean).map((l) => record(l, repo));
  const keep = (r: Record<string, unknown>, ...k: string[]) => JSON.stringify(Object.fromEntries(k.map((x) => [x, r[x]])));
  return {
    files: filesUnder(lib).sort(),
    // A retry that writes a page anew adds a record with the new file hash (wiki-page-import's
    // rule), so the records are compared as a set, and the newest for each file must name it.
    manifest: [...new Set(lines('.neo/manifest.jsonl').map((r) => keep(r, 'src', 'dest', 'method', 'src_sha256')))].sort(),
    current: Object.entries(Object.fromEntries(lines('.neo/manifest.jsonl').map((r) => [r.dest, r.file_sha256])))
      .every(([dest, sha]) => createHash('sha256').update(readFileSync(path.join(lib, dest as string))).digest('hex') === sha),
    changes: lines('.neo/changes.jsonl').map((r) => keep(r, 'kind', 'page', 'dest', 'src')).sort(),
    rulings: lines('.neo/ripple/rulings.jsonl').map((r) => keep(r, 'type', 'state', 'origin', 'hop', 'source')).sort(),
    pages: ['wiki/Harbour.html', 'sources/writing/notes/Field Notes.html'].map((p) => read(p).replace(/ data-block="[^"]*"/g, '')),
  };
}

// Rule Import-Survives-A-Stuck-Rebase: an import that meets a stuck rebase part way fails as
// 503 rebase_in_progress, its job record still reads, and the same list run again once the
// rebase is gone leaves the library as one clean import does, with nothing doubled.
type Started = Awaited<ReturnType<typeof started>>;
const importAll = (s: Started) => s.op('wiki.import', { list: { name: 'part-1.txt', text: LIST }, from: 'old-vault', apply: true });

// Stops the import at each of its writes in turn, in a library `prepare` readied, and
// checks that the import run again leaves the library as one import that never stopped.
async function survivesEveryStop(t: Parameters<typeof tempHoard>[0], prepare: (s: Started) => Promise<void>, least: number) {
  const ready = async () => {
    const s = await started(t);
    await prepare(s);
    return s;
  };
  const clean = await ready();
  assert.equal((await importAll(clean)).status, 200);
  assert.equal((await clean.op('ripple.run', {})).status, 200);
  const want = footprint(clean.lib, clean.oldVault);
  assert.equal(want.current, true, 'the baseline: a clean import\'s records name its files');
  let writes = 0;
  {
    const counting = await ready();
    const state = stuckAfter(counting.library, Number.POSITIVE_INFINITY);
    await importAll(counting);
    writes = state.seen;
  }
  assert.ok(writes >= least, `the baseline: the import makes many writes (${writes})`);
  const wrong: string[] = [];
  for (let at = 0; at < writes; at++) {
    const s = await ready();
    const state = stuckAfter(s.library, at);
    const refused = await importAll(s);
    assert.deepEqual([refused.status, refused.json.code], [503, 'rebase_in_progress'], `stuck after ${at} writes: ${JSON.stringify(refused.json)}`);
    assert.ok(state.stuck, 'the baseline: the rebase stuck inside the import');
    const record = await s.client.call('GET', `/v1/ops/jobs/${encodeURIComponent(refused.job!)}`);
    assert.deepEqual([record.status, record.json.state, record.json.error.code], [200, 'failed', 'rebase_in_progress'], 'the job record reads');
    state.stuck = false;
    state.seen = Number.NEGATIVE_INFINITY;
    const again = await importAll(s);
    assert.equal(again.status, 200, `stuck after ${at} writes, the second run: ${JSON.stringify(again.json)}`);
    assert.equal((await s.op('ripple.run', {})).status, 200);
    const got = footprint(s.lib, s.oldVault);
    for (const k of Object.keys(want) as (keyof typeof want)[]) {
      if (JSON.stringify(got[k]) !== JSON.stringify(want[k])) wrong.push(`stuck after ${at} writes: ${k} differs: ${JSON.stringify(got[k])}`);
    }
    const again2 = await s.op('wiki.import', { list: { name: 'part-1.txt', text: LIST }, from: 'old-vault' });
    if (again2.json.result.count !== 0) wrong.push(`stuck after ${at} writes: a later import still finds ${again2.json.result.count} to do: ${again2.json.result.detail}`);
  }
  assert.deepEqual(wrong, [], 'every stopping point leaves the library as one clean import does');
}

// Each of these runs the import twice for every write it makes, so its time goes on starting git,
// which Windows does slowly: the first runs past the run's usual 120 s there. Reusing one readied
// library would not help it, as readying is about an eighth of its time.
const EVERY_STOP = { timeout: 300_000 };

test('Import-Survives-A-Stuck-Rebase: a first import refused part way finishes on a second run, with nothing doubled', EVERY_STOP, async (t) => {
  await survivesEveryStop(t, async () => {}, 7);
});

test('Import-Survives-A-Stuck-Rebase: an update refused part way finishes on a second run, with nothing doubled', EVERY_STOP, async (t) => {
  await survivesEveryStop(t, async (s) => {
    assert.equal((await importAll(s)).status, 200);
    assert.equal((await s.op('ripple.run', {})).status, 200);
    // the source changes, so the next import updates its page
    write(path.join(s.oldVault, 'lore', 'Harbour.md'), '---\ntype: lore\n---\n# Harbour\n\nThe harbour wall is made of stone now.\n');
  }, 4);
});

// Rule Ripple-Run-Survives-A-Stuck-Rebase: a Ripple run that meets a stuck rebase part way
// fails as 503 rebase_in_progress, its job record still reads, and the run again once the
// rebase is gone leaves Ripple's files as one clean run does, with no job or packet doubled.
test('Ripple-Run-Survives-A-Stuck-Rebase: a run refused part way finishes on a second run, with nothing doubled', async (t) => {
  const imported = async () => {
    const s = await started(t);
    assert.equal((await s.op('wiki.import', { list: { name: 'part-1.txt', text: LIST }, from: 'old-vault', apply: true })).status, 200);
    return s;
  };
  const ripple = (lib: string, repo: string) => {
    const { rulings } = footprint(lib, repo);
    return { rulings, files: filesUnder(lib).filter((f) => f.startsWith('.neo/ripple/')).map((f) => f.replace(/j-[0-9a-f]{12}/, 'j-*')).sort() };
  };
  const clean = await imported();
  assert.equal((await clean.op('ripple.run', {})).status, 200);
  const want = ripple(clean.lib, clean.oldVault);
  assert.ok(want.files.some((f) => f.startsWith('.neo/ripple/packets/')), `the baseline: a clean run writes packets: ${want.files.join(', ')}`);
  let writes = 0;
  {
    const counting = await imported();
    const state = stuckAfter(counting.library, Number.POSITIVE_INFINITY);
    await counting.op('ripple.run', {});
    writes = state.seen;
  }
  assert.ok(writes >= 2, `the baseline: the run makes more than one write (${writes})`);
  const wrong: string[] = [];
  for (let at = 0; at < writes; at++) {
    const s = await imported();
    const state = stuckAfter(s.library, at);
    const refused = await s.op('ripple.run', {});
    assert.deepEqual([refused.status, refused.json.code], [503, 'rebase_in_progress'], `stuck after ${at} writes: ${JSON.stringify(refused.json)}`);
    assert.ok(state.stuck, 'the baseline: the rebase stuck inside the run');
    const record = await s.client.call('GET', `/v1/ops/jobs/${encodeURIComponent(refused.job!)}`);
    assert.deepEqual([record.status, record.json.state, record.json.error.code], [200, 'failed', 'rebase_in_progress'], 'the job record reads');
    state.stuck = false;
    state.seen = Number.NEGATIVE_INFINITY;
    const again = await s.op('ripple.run', {});
    assert.equal(again.status, 200, `stuck after ${at} writes, the second run: ${JSON.stringify(again.json)}`);
    const got = ripple(s.lib, s.oldVault);
    for (const k of Object.keys(want) as (keyof typeof want)[]) {
      if (JSON.stringify(got[k]) !== JSON.stringify(want[k])) wrong.push(`stuck after ${at} writes: ${k} differs: ${JSON.stringify(got[k])}`);
    }
  }
  assert.deepEqual(wrong, [], 'every stopping point leaves Ripple\'s files as one clean run does');
});

// Rule Long-Op-Key-Replays-Its-Job: a long op sent again under its Idempotency-Key gets the
// job the first send started, never a second job, whether that job still runs or has ended.
test('Long-Op-Key-Replays-Its-Job: an import sent twice under one key is one job', async (t) => {
  const { client, op } = await started(t);
  const payload = { list: { name: 'part-1.txt', text: LIST }, from: 'old-vault', apply: true };
  const send = () => client.call('POST', '/v1/ops/wiki.import', { body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'import-once' } });
  const first = await send();
  assert.equal(first.status, 202, JSON.stringify(first.json));
  const running = await send();
  assert.deepEqual([running.status, running.json.job.id, running.json.replayed], [202, first.json.job.id, true], 'a retry while it runs gets the same job');
  for (let i = 0; i < 500 && (await client.call('GET', `/v1/ops/jobs/${first.json.job.id}`)).json.state === 'running'; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  const ended = await send();
  assert.deepEqual([ended.status, ended.json.job.id, ended.json.replayed], [202, first.json.job.id, true], 'and so does one after it ended');
  const preview = await op('wiki.import', { ...payload, apply: false });
  assert.equal(preview.json.result.count, 0, 'the import ran once: nothing is left to bring in');
});

// Rule Long-Op-Key-Runs-Again-When-It-Can-Pass: a long op refused under its key with a refusal
// that passes on its own (busy, a stuck rebase) runs under that same key once it has passed.
test('Long-Op-Key-Runs-Again-When-It-Can-Pass: a busy import, and one a stuck rebase failed, run under their key later', async (t) => {
  const s = await started(t);
  const send = (payload: unknown, key: string) => s.client.call('POST', '/v1/ops/wiki.import', { body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key } });
  const poll = async (id: string) => {
    for (let i = 0; i < 500; i++) {
      const seen = await s.client.call('GET', `/v1/ops/jobs/${id}`);
      if (seen.json.state !== 'running') return seen.json;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`job ${id} never ended`);
  };
  // the first import waits at its first write until let go, so a second import meets it running
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const tree = s.library.tree as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const put = tree.put!.bind(tree);
  let first = true;
  tree.put = async (...args: unknown[]) => { if (first) { first = false; await held; } return put(...args); };
  const a = await send({ list: { name: 'part-1.txt', text: 'to: wiki\nlore/Harbour.md' }, from: 'old-vault', apply: true }, 'import-a');
  assert.equal(a.status, 202);
  const other = { list: { name: 'part-2.txt', text: 'writing/notes/Field Notes.md' }, from: 'old-vault', apply: true };
  const busy = await send(other, 'import-b');
  assert.deepEqual([busy.status, busy.json.code], [409, 'busy'], 'the baseline: the second import met the first running');
  release();
  assert.equal((await poll(a.json.job.id)).state, 'done');
  const b = await send(other, 'import-b');
  assert.equal(b.status, 202, `the busy import starts under its key once the first has ended: ${JSON.stringify(b.json)}`);
  assert.equal(b.json.replayed, undefined);
  assert.equal((await poll(b.json.job.id)).state, 'done');
  // an import a stuck rebase fails runs again under its key once the rebase is gone
  write(path.join(s.oldVault, 'lore', 'Harbour.md'), '---\ntype: lore\n---\n# Harbour\n\nThe harbour wall is made of stone now.\n');
  const state = stuckAfter(s.library, 0);
  const update = { list: { name: 'part-3.txt', text: 'to: wiki\nlore/Harbour.md' }, from: 'old-vault', apply: true };
  const stuck = await send(update, 'import-c');
  assert.equal(stuck.status, 202);
  assert.equal((await poll(stuck.json.job.id)).error.code, 'rebase_in_progress');
  state.stuck = false;
  state.seen = Number.NEGATIVE_INFINITY;
  const rerun = await send(update, 'import-c');
  assert.equal(rerun.status, 202);
  assert.notEqual(rerun.json.job.id, stuck.json.job.id, 'a new job runs under the key');
  assert.equal((await poll(rerun.json.job.id)).state, 'done');
  const again = await send(update, 'import-c');
  assert.deepEqual([again.json.job.id, again.json.replayed], [rerun.json.job.id, true], 'and now the key answers with it');
});

// Holds `s`'s tree at its next write until the returned function lets it go.
function holdNextWrite(s: Started): () => void {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const tree = s.library.tree as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const put = tree.put!.bind(tree);
  let first = true;
  tree.put = async (...args: unknown[]) => { if (first) { first = false; await held; } return put(...args); };
  return release;
}
const sendKeyed = (s: Started, channel: string, payload: unknown, key: string) => s.client.call('POST', `/v1/ops/${channel}`, { body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key } });
async function jobEnd(s: Started, id: string) {
  for (let i = 0; i < 500; i++) {
    const seen = await s.client.call('GET', `/v1/ops/jobs/${id}`);
    if (seen.json.state !== 'running') return seen.json;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`job ${id} never ended`);
}

// Rule Long-Op-Keys-Join-The-Running-Job: a second key sent for the job already running with
// the same payload joins that job: it is answered with it as a replay, then and after it ends.
test('Long-Op-Keys-Join-The-Running-Job: two keys for one running import are one job', async (t) => {
  const s = await started(t);
  const release = holdNextWrite(s);
  const payload = { list: { name: 'part-1.txt', text: LIST }, from: 'old-vault', apply: true };
  const a = await sendKeyed(s, 'wiki.import', payload, 'join-a');
  assert.equal(a.status, 202);
  const b = await sendKeyed(s, 'wiki.import', payload, 'join-b');
  assert.deepEqual([b.status, b.json.job.id, b.json.replayed], [202, a.json.job.id, true], 'the second key gets the running job, as a replay');
  release();
  assert.equal((await jobEnd(s, a.json.job.id)).state, 'done');
  const later = await sendKeyed(s, 'wiki.import', payload, 'join-b');
  assert.deepEqual([later.json.job.id, later.json.replayed], [a.json.job.id, true], 'and after it ended, never a new job');
});

// Rule One-Key-One-Op: a key names one op, short or long; using it for another is a 422.
test('One-Key-One-Op: a key a short op used cannot start a long op, nor the other way', async (t) => {
  const s = await started(t);
  const preview = { list: { name: 'part-1.txt', text: LIST }, from: 'old-vault' };
  const apply = { ...preview, apply: true };
  assert.equal((await sendKeyed(s, 'wiki.import', preview, 'shared-1')).status, 200, 'the baseline: the short op ran under the key');
  const long = await sendKeyed(s, 'wiki.import', apply, 'shared-1');
  assert.deepEqual([long.status, long.json.code], [422, 'key_reused']);
  const started2 = await sendKeyed(s, 'wiki.import', apply, 'shared-2');
  assert.equal(started2.status, 202, 'the baseline: the long op started under the key');
  await jobEnd(s, started2.json.job.id);
  const short = await sendKeyed(s, 'wiki.import', preview, 'shared-2');
  assert.deepEqual([short.status, short.json.code], [422, 'key_reused']);
});

// Rule Long-Op-Key-Runs-Again-When-It-Can-Pass, for a merge stopped by hand in the clone: the
// import is refused before a job starts, and runs under its key once the merge is gone.
test('Long-Op-Key-Runs-Again-When-It-Can-Pass: an import a stopped merge refuses runs under its key once the merge is gone', async (t) => {
  const s = await started(t);
  const lift = stopMerge(s.h.repo);
  const payload = { list: { name: 'part-1.txt', text: LIST }, from: 'old-vault', apply: true };
  const refused = await sendKeyed(s, 'wiki.import', payload, 'merge-stopped');
  assert.deepEqual([refused.status, refused.json.code], [503, 'rebase_in_progress'], JSON.stringify(refused.json));
  lift();
  const again = await sendKeyed(s, 'wiki.import', payload, 'merge-stopped');
  assert.deepEqual([again.status, again.json.replayed], [202, undefined], JSON.stringify(again.json));
  assert.equal((await jobEnd(s, again.json.job.id)).state, 'done');
});

// Rule Import-Survives-A-Stopped-Merge: an import that meets a merge stopped part way through
// it fails as 503 rebase_in_progress whatever it was doing, its commits included, and run
// again under its key once the merge is gone it leaves the library as one clean import does.
test('Import-Survives-A-Stopped-Merge: a merge stopped before either of the import\'s commits', async (t) => {
  const clean = await started(t);
  let commits = 0;
  const count = clean.library.history.commit.bind(clean.library.history);
  clean.library.history.commit = (...args) => { commits++; return count(...args); };
  assert.equal((await importAll(clean)).status, 200);
  const made = commits;
  assert.ok(made >= 2, `the baseline: the import makes its commits one by one (${made})`);
  assert.equal((await clean.op('ripple.run', {})).status, 200);
  const want = footprint(clean.lib, clean.oldVault);
  for (let at = 0; at < made; at++) {
    const s = await started(t);
    const commit = s.library.history.commit.bind(s.library.history);
    let seen = 0;
    let lift: (() => void) | null = null;
    s.library.history.commit = (...args) => {
      if (seen++ === at) lift = stopMerge(s.h.repo, path.join(s.h.repo, 'lore', 'Harbour.md'));
      return commit(...args);
    };
    const payload = { list: { name: 'part-1.txt', text: LIST }, from: 'old-vault', apply: true };
    const first = await sendKeyed(s, 'wiki.import', payload, 'merge-midway');
    const refused = await jobEnd(s, first.json.job.id);
    assert.ok(lift, 'the baseline: the merge stopped inside the import');
    assert.deepEqual([refused.state, refused.error.code, refused.error.status], ['failed', 'rebase_in_progress', 503], `commit ${at}: ${JSON.stringify(refused.error)}`);
    assert.equal(git(s.h.repo, 'diff', '--cached', '--name-only'), '', 'nothing was staged into the merge');
    (lift as () => void)();
    const again = await sendKeyed(s, 'wiki.import', payload, 'merge-midway');
    assert.notEqual(again.json.job.id, first.json.job.id, 'the key runs the import again');
    assert.equal((await jobEnd(s, again.json.job.id)).state, 'done');
    assert.equal((await s.op('ripple.run', {})).status, 200);
    assert.deepEqual(footprint(s.lib, s.oldVault), want, `stopped at commit ${at}`);
  }
});

// Rule Long-Op-Reports-A-Stopped-Merge: whatever a job trips on while git is stopped, such as a
// log that holds conflict markers, it reports as 503 rebase_in_progress, never as a server fault.
test('Long-Op-Reports-A-Stopped-Merge: an import that reads a log with conflict markers says a merge is in progress', async (t) => {
  const s = await started(t);
  assert.equal((await s.op('ripple.run', {})).status, 200);
  const keepOut = s.library.history.keepOut;
  let lift: (() => void) | null = null;
  s.library.history.keepOut = (paths) => { lift ??= stopMerge(s.h.repo, path.join(s.lib, '.neo', 'ripple', 'rulings.jsonl')); return keepOut(paths); };
  const refused = await importAll(s);
  assert.ok(lift, 'the baseline: the merge stopped inside the import');
  assert.deepEqual([refused.status, refused.json.code], [503, 'rebase_in_progress'], JSON.stringify(refused.json));
  (lift as () => void)();
  assert.equal((await importAll(s)).status, 200);
});
