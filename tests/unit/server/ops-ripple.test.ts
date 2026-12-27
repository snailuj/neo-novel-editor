// Rules for Ripple on the server (POST /v1/ops/ripple.*):
// - Ripple-Writes-Through-The-Tree: whatever a run, a judge's answer and an apply write, a
//   rescan of the whole library afterwards finds nothing the tree had not already counted;
// - Long-Ops-Answer-With-A-Job: an op that can outrun a request answers 202 with a job, and
//   GET /v1/ops/jobs/<id> gives its result once it ends;
// - Ripple-Names-Library-Paths: summaries, overviews and packets name ripple's files relative
//   to the library, never by the server's own folders, so a judge on a device finds them in
//   its local copy.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../../../server/http.ts';
import { openLibrary } from '../../../server/library.ts';
import { openOps, type OpsOptions } from '../../../server/ops.ts';
import { DEFAULT_BRIEF } from '../../../src/hoard/ripple/engine.ts';
import { sha256 } from '../../../src/hoard/ripple/rulings.ts';
import { fakeClock } from './clock.ts';
import { commits, git, LIBRARIAN } from './history-support.ts';
import { captureLog, tempHoard } from './hoard.ts';
import { newNote } from '../../../src/librarian/html-note.ts';
import { filesUnder, opDone, stopMerge } from './ops-support.ts';
import { clientFor } from './support.ts';

const sidecar = (frontmatter: object) => JSON.stringify({
  version: 1,
  source: { path: '/vault/x.md', name: 'x', sha256: 'a'.repeat(64) },
  frontmatter,
  imported: '2026-10-15T10:00:00Z',
});
const STORM = 'The long storm broke the [[Harbour]] wall. It was rebuilt in stone the next spring.';
const ECHO = 'When you are unsure, say nothing about the page: the writer would rather miss a ripple than undo a wrong one.';

async function started(t: Parameters<typeof tempHoard>[0], extra: Partial<OpsOptions> = {}) {
  const h = tempHoard(t);
  const lib = path.join(h.repo, 'library');
  const seed = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(lib, rel)), { recursive: true });
    writeFileSync(path.join(lib, rel), text);
  };
  seed('wiki/Harbour.html', '<p data-block="a1">The harbour wall is made of timber.</p>');
  seed('.neo/pages/wiki/Harbour.html.json', sidecar({ type: 'lore', provenance: { author: 'librarian' } }));
  seed('sources/Notes.html', '<p data-block="n1">Field notes on the harbour.</p>');
  git(h.repo, 'add', '-A');
  // the librarian wrote the wiki page, so blame gives its words to the librarian
  git(h.repo, '-c', `user.name=${LIBRARIAN.name}`, '-c', `user.email=${LIBRARIAN.email}`, 'commit', '-q', '-m', 'seed');
  const { lines, log } = captureLog();
  const library = await openLibrary({ repo: h.repo, library: h.library, state: h.state, log, author: null, librarian: LIBRARIAN, idleSeconds: 60, syncSeconds: 0, uv: { command: 'uv' }, clock: fakeClock().clock });
  const ops = await openOps(library, { log, state: h.state, ...extra });
  const server = createServer(library.tree, { log, ops, gate: library.history.gate });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await library.close(); });
  const client = clientFor(server, 'tablet');
  t.after(() => ops.settled());
  return { h, lib, library, client, lines, op: (channel: string, payload: unknown) => opDone(client, channel, payload) };
}

test('Ripple-Writes-Through-The-Tree: a run, a judge\'s answer and an apply on the server leave nothing for a rescan to find', async (t) => {
  const { h, lib, library, client, op } = await started(t);
  const seq0 = library.tree.currentSeq();
  const start = git(h.repo, 'rev-parse', 'HEAD').trim();

  const first = await op('ripple.run', {});
  assert.ok(first.job, 'ripple.run answers with a job');
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.deepEqual([first.json.result.wiki, first.json.result.baseline, first.json.result.made], [true, true, 0]);

  // the author writes a page from a device, and it is committed
  assert.equal((await client.put('wiki/Storm.html', `<p data-block="s1">${STORM}</p>`, { 'If-None-Match': '*' })).status, 200);
  assert.equal((await op('git.checkpoint', { reason: 'book-close' })).status, 200);

  const second = await op('ripple.run', {});
  assert.deepEqual([second.json.result.made, second.json.result.packeted], [1, 1], JSON.stringify(second.json));
  assert.equal(second.json.result.packets, '.neo/ripple/packets');
  const overview = (await op('ripple.overview', null)).json.result;
  const [job] = overview.jobs;
  assert.equal(overview.brief, '.neo/ripple/brief.md');
  assert.equal(job.packet, `.neo/ripple/packets/${job.id}.md`);
  assert.equal(job.answer, `.neo/ripple/inbox/${job.id}.jsonl`);
  const packet = (await client.get(job.packet)).body.toString('utf8');
  assert.ok(packet.includes(`Answer file: ${job.answer}`), packet);
  assert.ok(!packet.includes(h.repo), 'the packet never names the server\'s folders');

  // the judge answers from a device, into the local copy, and the answer reaches the server
  const answer = [
    { kind: 'preflight', model: 'a-model-1', brief_sha256: sha256(DEFAULT_BRIEF), echo: ECHO },
    { kind: 'claim', target: 'Harbour', anchor: 'made of timber', text: 'rebuilt in stone', reason: 'The storm broke the wall.', quote: 'It was rebuilt in stone the next spring' },
  ].map((l) => JSON.stringify(l)).join('\n');
  assert.equal((await client.put(job.answer, answer, { 'If-None-Match': '*' })).status, 200);
  const third = await op('ripple.run', {});
  assert.deepEqual([third.json.result.read, third.json.result.proposals, third.json.result.problems], [1, 1, []]);

  const [claim] = (await op('ripple.overview', null)).json.result.proposals;
  const applied = await op('ripple.decide', { id: claim.id, decision: 'apply' });
  assert.equal(applied.status, 200, JSON.stringify(applied.json));
  assert.equal(applied.json.result.proposal.outcome, 'written');
  assert.equal((await client.get('wiki/Harbour.html')).body.toString('utf8'), '<p data-block="a1">The harbour wall is rebuilt in stone.</p>');
  const [edit] = commits(h.repo);
  assert.deepEqual(edit.files.sort(), ['library/.neo/ripple/rulings.jsonl', 'library/wiki/Harbour.html']);
  assert.deepEqual(edit.devices, ['tablet']);
  assert.match(edit.subject, /^librarian: /);
  // Ripple makes no job of a page only the librarian changed, so it must know the server's librarian
  assert.deepEqual((await library.history.changed(start, edit.sha, 'wiki/')).sort((a, b) => a.rel.localeCompare(b.rel)), [
    { rel: 'wiki/Harbour.html', byAuthor: false }, { rel: 'wiki/Storm.html', byAuthor: true },
  ]);

  assert.equal(await library.tree.rescan(filesUnder(lib)), 0, 'every file ripple wrote was already counted by the tree');
  const changed = (await client.changes(seq0)).json.changes.map((c: { path: string }) => c.path);
  for (const p of ['.neo/ripple/brief.md', '.neo/ripple/.gitignore', '.neo/ripple/rulings.jsonl', job.packet, 'wiki/Harbour.html']) {
    assert.ok(changed.includes(p), `${p} is in the changes: ${changed.join(', ')}`);
  }
});

test('Ripple This Page answers at once with its packet\'s library path, and ripple.folder is not served', async (t) => {
  const { op } = await started(t);
  await op('ripple.run', {});
  const asked = await op('ripple.ask', { page: 'sources/Notes.html' });
  assert.equal(asked.job, null, 'asking for one page is quick, so it is no job');
  assert.equal(asked.json.result.made, true);
  assert.equal(asked.json.result.packet, `.neo/ripple/packets/${asked.json.result.job}.md`);
  const folder = await op('ripple.folder', null);
  assert.deepEqual([folder.status, folder.json.code], [404, 'unknown_op']);
});

// Rule Embed-On-The-Server: ripple.embed tops up every waiting packet with the meaning
// model's pages through the tree, says how long it took, and, once loaded, the model
// serves the runs after it; with no model installed it fails as unavailable, writing nothing.
test('Embed-On-The-Server: ripple.embed tops up waiting packets through the tree and times itself', async (t) => {
  const letters = async (texts: string[]) => texts.map((s) => Array.from({ length: 26 }, (_, i) => s.toLowerCase().split(String.fromCharCode(97 + i)).length - 1));
  const missing = await started(t);
  await missing.op('ripple.run', {});
  const seq = missing.library.tree.currentSeq();
  const unavailable = await missing.op('ripple.embed', {});
  assert.deepEqual([unavailable.status, unavailable.json.code], [503, 'tool_unavailable'], JSON.stringify(unavailable.json));
  assert.equal(missing.library.tree.currentSeq(), seq, 'a model that will not load writes nothing');

  const loads: string[] = [];
  const { lib, library, client, op, lines } = await started(t, { embed: { device: 'cpu', cache: '', load: async (o) => { loads.push(o.device ?? ''); return letters; } } });
  await op('ripple.run', {});
  assert.equal((await client.put('wiki/Storm.html', `<p data-block="s1">${STORM}</p>`, { 'If-None-Match': '*' })).status, 200);
  await op('git.checkpoint', { reason: 'book-close' });
  await op('ripple.run', {});
  const [job] = (await op('ripple.overview', null)).json.result.jobs;
  assert.match((await client.get(job.packet)).body.toString('utf8'), /meaning model is not set up/);
  // A line added to the packet outside the server, in an encoding that is not UTF-8, is read with it, so it does not stop the top-up.
  writeFileSync(path.join(lib, job.packet), Buffer.concat([readFileSync(path.join(lib, job.packet)), Buffer.from('a line by h\u00e4nd\n', 'latin1')]));
  const embedded = await op('ripple.embed', {});
  assert.ok(embedded.job, 'ripple.embed runs as a job');
  assert.equal(embedded.status, 200, JSON.stringify(embedded.json));
  const { waiting, written, device, ms } = embedded.json.result;
  assert.deepEqual([waiting, written, device], [1, 1, 'cpu']);
  assert.equal(typeof ms, 'number');
  assert.ok(lines.some((l) => l.msg === 'ripple.embed.timing'), 'the timing is logged');
  assert.doesNotMatch((await client.get(job.packet)).body.toString('utf8'), /meaning model is not set up/);
  assert.equal(await library.tree.rescan(filesUnder(lib)), 0, 'the top-up wrote through the tree');
  assert.equal((await op('ripple.embed', {})).json.result.written, 0, 'the same pages write nothing');
  assert.deepEqual(loads, ['cpu'], 'the model loads once');
});

// Rule Ripple-Writes-Through-The-Tree, for a page Ripple makes: NEO's own page in wiki/ with
// its sidecar, or an ordinary HTML note in lore/ where the library keeps one.
for (const tree of ['wiki', 'lore'] as const) {
  test(`Ripple-Writes-Through-The-Tree: a page minted in ${tree}/ leaves nothing for a rescan to find`, async (t) => {
    const { h, lib, library, client, op } = await started(t);
    const put = async (p: string, text: string) => assert.equal((await client.put(p, text, { 'If-None-Match': '*' })).status, 200);
    if (tree === 'lore') await put('lore/Quay.html', newNote('Quay', [['type', 'lore']], ['<p>The quay is old.</p>']));
    const asked = await op('ripple.ask', { page: 'sources/Notes.html' });
    await put(`.neo/ripple/inbox/${asked.json.result.job}.jsonl`, [
      { kind: 'preflight', model: 'a-model-1', brief_sha256: sha256(DEFAULT_BRIEF), echo: ECHO },
      { kind: 'mint', title: 'Field Notes', text: 'Notes on the [[Harbour]].', reason: 'r', quote: 'Field notes on the harbour' },
    ].map((l) => JSON.stringify(l)).join('\n'));
    assert.deepEqual((await op('ripple.run', {})).json.result.problems, []);
    const seq = library.tree.currentSeq();
    const [mint] = (await op('ripple.overview', null)).json.result.proposals;
    const made = await op('ripple.decide', { id: mint.id, decision: 'apply' });
    assert.equal(made.status, 200, JSON.stringify(made.json));
    assert.equal(made.json.result.page, `${tree}/Field Notes.html`);
    const wrote = [...(tree === 'wiki' ? ['.neo/pages/wiki/Field Notes.html.json'] : []), '.neo/ripple/rulings.jsonl', `${tree}/Field Notes.html`];
    const changed = (await client.changes(seq)).json.changes.map((c: { path: string }) => c.path);
    assert.deepEqual(changed.sort(), wrote, 'each file it wrote raised the seq');
    assert.deepEqual(commits(h.repo)[0].files.sort(), wrote.map((p) => `library/${p}`), 'and they are one commit');
    assert.equal(git(h.repo, 'log', '-1', '--format=%an').trim(), LIBRARIAN.name);
    assert.equal(await library.tree.rescan(filesUnder(lib)), 0);
  });
}

// Rule Long-Ops-Never-Use-Conflict-Markers: a job reads pages straight from disk, so what it
// read while a merge was stopped in the clone is never used, even where the merge has ended by
// the time the job writes.
const texts = (lib: string) => filesUnder(lib).filter((f) => f.startsWith('.neo/ripple/')).map((f) => readFileSync(path.join(lib, f), 'utf8')).join('\n');

for (const long of ['ripple.embed', 'ripple.run'] as const) {
  test(`Long-Ops-Never-Use-Conflict-Markers: ${long} meets a merge that ends before it writes`, async (t) => {
    let loading!: () => void;
    let load!: () => void;
    const began = new Promise<void>((resolve) => { loading = resolve; });
    const go = new Promise<void>((resolve) => { load = resolve; });
    let lift: (() => void) | null = null;
    const end = () => { lift?.(); lift = null; };
    const s = await started(t, { embed: { device: 'cpu', cache: '', load: async () => {
      loading();
      await go;
      // the model takes minutes over a library, so the merge ends while it works
      return async (input) => { end(); return input.map((x) => [x.length, 1]); };
    } } });
    assert.equal((await s.op('ripple.run', {})).status, 200);
    const page = await s.client.call('GET', '/v1/files/wiki/Harbour.html');
    assert.equal((await s.client.put('wiki/Harbour.html', '<p data-block="a1">The harbour wall is made of stone.</p>', { 'If-Match': String(page.headers.etag) })).status, 200);
    assert.equal((await s.op('git.checkpoint', { reason: 'book-close' })).status, 200);
    if (long === 'ripple.embed') assert.equal((await s.op('ripple.ask', { page: 'sources/Notes.html' })).status, 200);
    const embedding = s.op('ripple.embed', {});
    await began;
    const running = long === 'ripple.run' ? s.op('ripple.run', {}) : null; // waits its turn behind the model
    if (running) await new Promise((resolve) => setTimeout(resolve, 50));
    const put = s.library.tree.put.bind(s.library.tree);
    s.library.tree.put = ((...args: Parameters<typeof put>) => { end(); return put(...args); }) as typeof put;
    lift = stopMerge(s.h.repo, path.join(s.lib, 'wiki', 'Harbour.html'), path.join(s.lib, 'sources', 'Notes.html'));
    load();
    const refused = await (running ?? embedding);
    assert.deepEqual([refused.status, refused.json.code], [503, 'rebase_in_progress'], JSON.stringify(refused.json));
    await embedding;
    end();
    for (const channel of ['ripple.run', 'ripple.embed']) assert.equal((await s.op(channel, {})).status, 200, channel);
    assert.match(texts(s.lib), /made of stone/, 'the baseline: Ripple read the changed page');
    assert.doesNotMatch(texts(s.lib), /Theirs|<{7}|&lt;{7}/, 'and nothing of the merge');
  });
}
