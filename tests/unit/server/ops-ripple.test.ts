// Rules for Ripple on the server (POST /v1/ops/ripple.*):
// - Ripple-Writes-Through-The-Tree: whatever a run, a judge's answer and an apply write, a
//   rescan of the whole library afterwards finds nothing the tree had not already counted;
// - Long-Ops-Answer-With-A-Job: an op that can outrun a request answers 202 with a job, and
//   GET /v1/ops/jobs/<id> gives its result once it ends;
// - Ripple-Names-Library-Paths: summaries, overviews and packets name ripple's files relative
//   to the library, never by the server's own folders, so a judge on a device finds them in
//   its local copy.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../../../server/http.ts';
import { openLibrary } from '../../../server/library.ts';
import { openOps } from '../../../server/ops.ts';
import { DEFAULT_BRIEF } from '../../../src/hoard/ripple/engine.ts';
import { sha256 } from '../../../src/hoard/ripple/rulings.ts';
import { fakeClock } from './clock.ts';
import { commits, git } from './history-support.ts';
import { captureLog, tempHoard } from './hoard.ts';
import { clientFor, type Client } from './support.ts';

const sidecar = (frontmatter: object) => JSON.stringify({
  version: 1,
  source: { path: '/vault/x.md', name: 'x', sha256: 'a'.repeat(64) },
  frontmatter,
  imported: '2026-10-15T10:00:00Z',
});
const STORM = 'The long storm broke the [[Harbour]] wall. It was rebuilt in stone the next spring.';
const ECHO = 'When you are unsure, say nothing about the page: the writer would rather miss a ripple than undo a wrong one.';

/** Every file under `dir`, library-relative with forward slashes. */
export function filesUnder(dir: string, rel = ''): string[] {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const p = rel === '' ? e.name : `${rel}/${e.name}`;
    return e.isDirectory() ? filesUnder(dir, p) : [p];
  });
}

/** Posts an op; a 202 job is waited on, so either way the op's reply comes back. */
export async function opDone(client: Client, channel: string, payload: unknown): Promise<{ status: number; json: any; job: string | null }> {
  const first = await client.call('POST', `/v1/ops/${channel}`, { body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } });
  if (first.status !== 202) return { status: first.status, json: first.json, job: null };
  const id = first.json.job.id as string;
  assert.equal(first.json.job.channel, channel);
  for (let i = 0; i < 500; i++) {
    const seen = await client.call('GET', `/v1/ops/jobs/${encodeURIComponent(id)}`);
    assert.equal(seen.status, 200, JSON.stringify(seen.json));
    if (seen.json.state !== 'running') return { status: seen.json.state === 'done' ? 200 : seen.json.error.status, json: seen.json.state === 'done' ? { result: seen.json.result, seq: seen.json.seq } : seen.json.error, job: id };
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`job ${id} never ended`);
}

async function started(t: Parameters<typeof tempHoard>[0]) {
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
  git(h.repo, '-c', 'user.name=Librarian', '-c', 'user.email=librarian@neo-hoard.invalid', 'commit', '-q', '-m', 'seed');
  const { lines, log } = captureLog();
  const library = await openLibrary({ repo: h.repo, library: h.library, state: h.state, log, author: null, idleSeconds: 60, syncSeconds: 0, clock: fakeClock().clock });
  const ops = await openOps(library, { log });
  const server = createServer(library.tree, { log, ops });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await library.close(); });
  const client = clientFor(server, 'tablet');
  return { h, lib, library, client, lines, op: (channel: string, payload: unknown) => opDone(client, channel, payload) };
}

test('Ripple-Writes-Through-The-Tree: a run, a judge\'s answer and an apply on the server leave nothing for a rescan to find', async (t) => {
  const { h, lib, library, client, op } = await started(t);
  const seq0 = library.tree.currentSeq();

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
    { kind: 'preflight', brief_sha256: sha256(DEFAULT_BRIEF), echo: ECHO },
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
