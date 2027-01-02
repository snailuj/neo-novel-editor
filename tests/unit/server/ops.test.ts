// Rules for POST /v1/ops/<channel>:
// - Ops-Write-Through-The-Tree: whatever an op writes, a rescan of the whole library afterwards
//   finds nothing the tree had not already counted, and the op's files are in /v1/changes;
// - Librarian-Edit-Is-Paired-On-Server: a librarian page edit lands as a librarian commit of the
//   page alone, after the pending writing, naming the device that asked;
// - Ops-Report-Refusals: an unknown channel is 404, a body that is not JSON or that the
//   channel's schema refuses is 400, and a page refusal is 409 with its reason;
// - Ops-Retry-Applies-Once: an op sent again with the same Idempotency-Key, even after the
//   server restarts, is not applied again and answers what it answered first.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../../../server/http.ts';
import { openLibrary } from '../../../server/library.ts';
import { openOps } from '../../../server/ops.ts';
import { treeWriter } from '../../../server/writer.ts';
import { fakeClock } from './clock.ts';
import { commits, git, LIBRARIAN } from './history-support.ts';
import { captureLog, tempHoard } from './hoard.ts';
import { tempDir } from './history/git-support.ts';
import { clientFor } from './support.ts';
import { within } from './wait.ts';

const OURS = 'wiki/Harbour.html';
const THEIRS = 'wiki/Ferry.html';
const BEFORE = '<p data-block="b1">The quay is old.</p>';
const AFTER = '<p data-block="b1">The quay is very old.</p>';
const sidecar = (frontmatter: object) => JSON.stringify({
  version: 1,
  source: { path: '/vault/Harbour.md', name: 'Harbour', sha256: 'a'.repeat(64) },
  frontmatter,
  imported: '2026-10-15T10:00:00Z',
});

/** Every file under `dir`, library-relative with forward slashes. */
function filesUnder(dir: string, rel = ''): string[] {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const p = rel === '' ? e.name : `${rel}/${e.name}`;
    return e.isDirectory() ? filesUnder(dir, p) : [p];
  });
}

async function started(t: Parameters<typeof tempHoard>[0], again?: ReturnType<typeof tempHoard>) {
  const h = again ?? tempHoard(t);
  const lib = path.join(h.repo, 'library');
  const seed = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(lib, rel)), { recursive: true });
    writeFileSync(path.join(lib, rel), text);
  };
  if (!again) {
    seed(OURS, BEFORE);
    seed(THEIRS, BEFORE);
    seed(`.neo/pages/${OURS}.json`, sidecar({ type: 'lore', provenance: { author: 'librarian' } }));
    seed(`.neo/pages/${THEIRS}.json`, sidecar({ type: 'writing' }));
    seed('book-1/chapters/c1.html', '<p>The ferry names the Harbour.</p>');
    writeFileSync(path.join(h.repo, 'README.md'), 'a hoard');
    git(h.repo, 'add', '-A');
    git(h.repo, 'commit', '-q', '-m', 'seed');
  }
  const { lines, log } = captureLog();
  const library = await openLibrary({ repo: h.repo, library: h.library, state: h.state, log, author: null, librarian: LIBRARIAN, idleSeconds: 60, syncSeconds: 0, uv: { command: 'uv' }, clock: fakeClock().clock });
  const ops = await openOps(library, { log, state: h.state });
  const server = createServer(library.tree, { log, ops, gate: library.history.gate, signIn: 'open-for-tests' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await ops.close();
    await library.close();
  };
  t.after(stop);
  const client = clientFor(server, 'tablet');
  const op = (channel: string, payload: unknown, key?: string) => client.call('POST', `/v1/ops/${channel}`, {
    body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json', ...(key === undefined ? {} : { 'Idempotency-Key': key }) },
  });
  return { h, lib, library, client, op, lines, stop };
}

test('Ops-Write-Through-The-Tree: marks, pages and quiet pages written by ops leave nothing for a rescan to find', async (t) => {
  const { lib, library, client, op } = await started(t);
  const seq0 = library.tree.currentSeq();
  const anchor = { exact: 'quay', prefix: 'The ', suffix: ' is old.', pIdx: 0, off: 4 };
  const added = await op('marks.add', { page: OURS, kind: 'comment', anchor, body: 'Which quay?' });
  assert.equal(added.status, 200, JSON.stringify(added.json));
  assert.equal(added.json.result.marks.length, 1);
  assert.ok(added.json.seq > seq0);
  assert.equal((await op('marks.reply', { page: OURS, markId: added.json.result.id, body: 'The old one.' })).status, 200);
  assert.equal((await op('marks.add', { bookId: 'book-1', chId: 'c1', kind: 'highlight', anchor: { ...anchor, exact: 'ferry', prefix: 'The ', suffix: ' names', off: 4 } })).status, 200);
  assert.equal((await op('pages.create', { tree: 'wiki', path: 'Lighthouse.html', html: '<p>A light.</p>' })).status, 200);
  assert.equal((await op('pages.write', { id: 'wiki/Lighthouse.html', before: '<p>A light.</p>', after: '<p>A bright light.</p>' })).json.result.ok, true);
  const renamed = await op('pages.rename', { id: OURS, newPath: 'Old Harbour.html', openBookId: null });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
  assert.equal((await op('companion.quiet', { page: THEIRS, quiet: true })).status, 200);

  assert.equal(await library.tree.rescan(filesUnder(lib)), 0, 'every file an op wrote was already counted by the tree');
  const changed = (await client.changes(seq0)).json.changes.map((c: { path: string }) => c.path);
  for (const p of ['.neo/marks/wiki/Old Harbour.html.json', '.neo/book-1/chapters/c1.json', 'wiki/Lighthouse.html', 'wiki/Old Harbour.html', '.neo/companion.json']) {
    assert.ok(changed.includes(p), `${p} is in the changes: ${changed.join(', ')}`);
  }
  assert.deepEqual((await op('pages.read', { id: 'wiki/Old Harbour.html' })).json.result.html, BEFORE);
  assert.deepEqual((await op('companion.state', null)).json.result, { quiet: [THEIRS] });
});

test('Librarian-Edit-Is-Paired-On-Server: a librarian page edit is a librarian commit of the page alone, naming the device', async (t) => {
  const { h, op, library } = await started(t);
  await library.tree.put('book-1/chapters/c1.html', Buffer.from('<p>Typed meanwhile.</p>'), { ifMatch: library.tree.version('book-1/chapters/c1.html')!, device: 'laptop' });
  const edited = await op('pages.edit', { page: OURS, before: BEFORE, after: AFTER, as: 'librarian' });
  assert.deepEqual(edited.json.result, { ok: true });
  const [edit, before] = commits(h.repo);
  assert.deepEqual(edit.files, [`library/${OURS}`]);
  assert.deepEqual(edit.devices, ['tablet']);
  assert.equal(git(h.repo, 'log', '-1', '--format=%an', edit.sha).trim(), LIBRARIAN.name);
  assert.deepEqual(before.files, ['library/book-1/chapters/c1.html']);
  assert.deepEqual(before.devices, ['laptop']);
  const owners = await op('review.owners', { pages: [OURS, THEIRS] });
  assert.deepEqual(owners.json.result, { librarian: [OURS] });
  const refused = await op('pages.edit', { page: THEIRS, before: BEFORE, after: AFTER, as: 'librarian' });
  assert.deepEqual(refused.json.result, { ok: false, reason: 'owned' });
});

test('the history channels answer without a dialog: status, checkpoint, blame and findings', async (t) => {
  const { h, op, library } = await started(t);
  assert.equal((await op('git.status', null)).json.result.state, 'tracked');
  await library.tree.put(THEIRS, Buffer.from(AFTER), { ifMatch: library.tree.version(THEIRS)! });
  const count = commits(h.repo).length;
  assert.equal((await op('git.checkpoint', { reason: 'book-close' })).status, 200);
  assert.equal(commits(h.repo).length, count + 1);
  assert.equal(commits(h.repo)[0].checkpoint, 'book-close');
  const blame = await op('git.blame', { page: THEIRS });
  assert.deepEqual(blame.json.result.map((l: { who: string }) => l.who), ['author']);
  assert.deepEqual((await op('git.findings', null)).json.result, { findings: [], held: [] });
  assert.deepEqual((await op('ping', { n: 7 })).json.result, { n: 7 });
});

test('Ops-Report-Refusals: unknown channel, bad JSON, a payload the schema refuses, and a page refusal', async (t) => {
  const { client, op } = await started(t);
  const unknown = await op('wiki.import', {});
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.code, 'unknown_op');
  const bad = await client.call('POST', '/v1/ops/marks.list', { body: '{not json' });
  assert.deepEqual([bad.status, bad.json.code], [400, 'bad_json']);
  const refusedBySchema = await op('marks.add', { page: OURS });
  assert.deepEqual([refusedBySchema.status, refusedBySchema.json.code], [400, 'bad_payload']);
  const taken = await op('pages.create', { tree: 'wiki', path: 'Harbour.html', html: '<p>again</p>' });
  assert.deepEqual([taken.status, taken.json.code, taken.json.reason], [409, 'refused', 'taken']);
  const get = await client.call('GET', '/v1/ops/marks.list');
  assert.equal(get.status, 405);
});

test('Ops-Retry-Applies-Once: a mark sent twice with one key is added once, and the retry gets the first answer', async (t) => {
  const { op, library } = await started(t);
  const anchor = { exact: 'quay', prefix: 'The ', suffix: ' is old.', pIdx: 0, off: 4 };
  const mark = { page: OURS, kind: 'comment', anchor, body: 'Which quay?' };
  const first = await op('marks.add', mark, 'device-a:1');
  const seq = library.tree.currentSeq();
  const retry = await op('marks.add', mark, 'device-a:1');
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.json, { ...first.json, replayed: true });
  assert.equal(library.tree.currentSeq(), seq, 'the retry wrote nothing');
  assert.equal((await op('marks.list', { page: OURS })).json.result.length, 1);
  const other = await op('marks.add', mark, 'device-a:2');
  assert.equal(other.json.replayed, undefined);
  assert.equal((await op('marks.list', { page: OURS })).json.result.length, 2, 'a new key is a new op');
});

test('Ops-Retry-Applies-Once: a key answered before a restart is answered after it, without applying the op', async (t) => {
  const first = await started(t);
  const created = await first.op('pages.create', { tree: 'wiki', path: 'Lighthouse.html', html: '<p>A light.</p>' }, 'k-create');
  assert.equal(created.status, 200);
  await first.stop();
  const second = await started(t, first.h);
  const retry = await second.op('pages.create', { tree: 'wiki', path: 'Lighthouse.html', html: '<p>A light.</p>' }, 'k-create');
  assert.equal(retry.status, 200, 'not refused as taken: the create was not run again');
  assert.deepEqual(retry.json, { ...created.json, replayed: true });
});

test('Ops-Retry-Applies-Once: a key sent with another op is 422, and a key that is no key is 400', async (t) => {
  const { op } = await started(t);
  await op('companion.quiet', { page: THEIRS, quiet: true }, 'k');
  const reused = await op('companion.quiet', { page: THEIRS, quiet: false }, 'k');
  assert.deepEqual([reused.status, reused.json.code], [422, 'key_reused']);
  const bad = await op('companion.quiet', { page: THEIRS, quiet: false }, 'has space');
  assert.deepEqual([bad.status, bad.json.code], [400, 'bad_header']);
});

// Rule: Ops-Never-Deadlock: page saves, renames and librarian page edits arriving together all
// finish, in any order, and the tree still takes writes afterwards.
test('Ops-Never-Deadlock: a librarian page edit and page saves arriving together all finish', async (t) => {
  const { op, library } = await started(t);
  await op('pages.create', { tree: 'wiki', path: 'Lighthouse.html', html: '<p>A light.</p>' });
  let text = '<p>A light.</p>';
  const saves = [];
  for (let i = 0; i < 4; i += 1) {
    const before = text;
    text = `<p>A light ${i}.</p>`;
    saves.push(op('pages.write', { id: 'wiki/Lighthouse.html', before, after: text }));
  }
  const edit = op('pages.edit', { page: OURS, before: BEFORE, after: AFTER, as: 'librarian' });
  const rename = op('pages.rename', { id: THEIRS, newPath: 'Old Ferry.html', openBookId: null });
  const answers = await within(Promise.all([edit, rename, ...saves]), 'the ops') as { status: number }[];
  assert.deepEqual(answers.map((a) => a.status), [200, 200, 200, 200, 200, 200]);
  await within(library.tree.put('wiki/After.html', Buffer.from('<p>after</p>'), { ifNoneMatch: '*' }), 'a write after the ops');
});

test('Ops-Retry-Applies-Once: a read sent with a key is answered fresh each time and its answer is not kept', async (t) => {
  const { op, h } = await started(t);
  assert.deepEqual((await op('marks.list', { page: OURS }, 'read-1')).json.result, []);
  const anchor = { exact: 'quay', prefix: 'The ', suffix: ' is old.', pIdx: 0, off: 4 };
  await op('marks.add', { page: OURS, kind: 'comment', anchor, body: 'Which quay?' }, 'add-1');
  const again = await op('marks.list', { page: OURS }, 'read-1');
  assert.equal(again.json.replayed, undefined);
  assert.equal(again.json.result.length, 1);
  const kept = readFileSync(path.join(h.state, 'ops-keys.jsonl'), 'utf8');
  assert.ok(!kept.includes('read-1') && kept.includes('add-1'), kept);
});

test('Ops-Retry-Applies-Once: an add and a reply run again under their key, with the key\'s record lost, make no second mark or reply', async (t) => {
  const { library, h } = await started(t);
  const anchor = { exact: 'quay', prefix: 'The ', suffix: ' is old.', pIdx: 0, off: 4 };
  const add = { page: OURS, kind: 'comment', anchor, body: 'Which quay?' };
  const first = await openOps(library, { log: () => {}, state: tempDir(t, 'neo-keys-a-') });
  const made = await first.run('marks.add', add, 'tablet', 'add-k') as { result: { id: string } };
  await first.run('marks.reply', { page: OURS, markId: made.result.id, body: 'The old one.' }, 'tablet', 'reply-k');
  // The server stopped after writing and before keeping the keys: a second life has none of them.
  const second = await openOps(library, { log: () => {}, state: tempDir(t, 'neo-keys-b-') });
  const again = await second.run('marks.add', add, 'tablet', 'add-k') as { result: { id: string; marks: { thread: unknown[] }[] } };
  assert.equal(again.result.id, made.result.id);
  await second.run('marks.reply', { page: OURS, markId: made.result.id, body: 'The old one.' }, 'tablet', 'reply-k');
  const listed = await second.run('marks.list', { page: OURS }) as { result: { thread: unknown[] }[] };
  assert.equal(listed.result.length, 1, 'one mark');
  assert.equal(listed.result[0].thread.length, 2, 'the comment and one reply');
  await Promise.all([first.close(), second.close()]);
  assert.ok(h);
});

// Rule: Ops-Survive-A-Stuck-Rebase: an op that meets a rebase that sticks while it runs answers
// 503 rebase_in_progress, keeps no answer for its key and holds nothing; once the rebase is gone,
// the same op under the same key runs, finishes what the refused run began, and applies once.
function stuckAfter(library: Awaited<ReturnType<typeof started>>['library'], writes: number) {
  const state = { stuck: false, seen: 0 };
  const real = library.sync.status.bind(library.sync);
  library.sync.status = () => state.stuck ? { ...real(), state: 'rebase_in_progress', message: 'a rebase is stuck in the clone' } : real();
  // The rebase sticks after the op has passed the check at its start and made `writes` writes.
  for (const name of ['put', 'remove', 'move'] as const) {
    const fn = library.tree[name].bind(library.tree) as (...args: unknown[]) => Promise<unknown>;
    (library.tree as unknown as Record<string, unknown>)[name] = async (...args: unknown[]) => {
      if (state.seen++ === writes) state.stuck = true;
      return fn(...args);
    };
  }
  return state;
}

test('Ops-Survive-A-Stuck-Rebase: a mark refused part way is not kept, and its retry under the key adds one mark', async (t) => {
  const { op, library, h } = await started(t);
  const anchor = { exact: 'quay', prefix: 'The ', suffix: ' is old.', pIdx: 0, off: 4 };
  const mark = { page: OURS, kind: 'comment', anchor, body: 'Which quay?' };
  const state = stuckAfter(library, 0);
  const seq = library.tree.currentSeq();
  const refused = await op('marks.add', mark, 'add-stuck');
  assert.deepEqual([refused.status, refused.json.code], [503, 'rebase_in_progress']);
  assert.ok(state.stuck, 'the baseline: the rebase stuck inside the op');
  assert.equal(library.tree.currentSeq(), seq, 'nothing was written');
  const again = await op('marks.add', mark, 'add-stuck');
  assert.equal(again.status, 503, 'still refused while the rebase is stuck');
  state.stuck = false;
  state.seen = Number.NEGATIVE_INFINITY;
  const ran = await op('marks.add', mark, 'add-stuck');
  assert.equal(ran.status, 200, JSON.stringify(ran.json));
  assert.equal(ran.json.replayed, undefined, 'the op ran: a 503 is not replayed');
  assert.equal((await op('marks.list', { page: OURS })).json.result.length, 1);
  assert.ok(!readFileSync(path.join(h.state, 'ops-keys.jsonl'), 'utf8').includes('"status":503'));
});

test('Ops-Survive-A-Stuck-Rebase: a rename refused part way is finished by its retry under the key, links and all', async (t) => {
  const { op, library, lib } = await started(t);
  await library.tree.put('wiki/Quay.html', Buffer.from('<p data-block="q1">By the [[Harbour]].</p>'), { ifNoneMatch: '*' });
  // The rename writes its note, moves the page, then meets the stuck rebase moving the sidecar.
  const state = stuckAfter(library, 2);
  const rename = { id: OURS, newPath: 'Old Harbour.html', openBookId: null };
  const refused = await op('pages.rename', rename, 'rename-stuck');
  assert.deepEqual([refused.status, refused.json.code], [503, 'rebase_in_progress']);
  const part = filesUnder(lib);
  assert.ok(state.stuck && part.includes('wiki/Old Harbour.html') && part.includes(`.neo/pages/${OURS}.json`) && part.includes('.neo/pages/.rename.json'),
    `the baseline: the page moved, its sidecar did not, the note is kept: ${part.join(', ')}`);
  state.stuck = false;
  state.seen = Number.NEGATIVE_INFINITY;
  const ran = await op('pages.rename', rename, 'rename-stuck');
  assert.equal(ran.status, 200, JSON.stringify(ran.json));
  assert.equal(ran.json.replayed, undefined);
  assert.equal((await op('pages.read', { id: 'wiki/Old Harbour.html' })).json.result.html, BEFORE);
  assert.equal((await op('pages.read', { id: 'wiki/Quay.html' })).json.result.html, '<p data-block="q1">By the [[Old Harbour]].</p>');
  const files = filesUnder(lib);
  assert.ok(!files.includes(OURS) && !files.includes(`.neo/pages/${OURS}.json`) && files.includes('.neo/pages/wiki/Old Harbour.html.json') && !files.includes('.neo/pages/.rename.json'), files.join(', '));
  assert.equal(await library.tree.rescan(files), 0);
});

test('Ops-Survive-A-Stuck-Rebase: a librarian edit refused part way holds nothing, and the next edit is one librarian commit', async (t) => {
  const { op, library, h, lib } = await started(t);
  const state = stuckAfter(library, 0);
  const edit = { page: OURS, before: BEFORE, after: AFTER, as: 'librarian' };
  const refused = await within(op('pages.edit', edit, 'edit-stuck'), 'the refused edit') as { status: number; json: { code: string } };
  assert.deepEqual([refused.status, refused.json.code], [503, 'rebase_in_progress']);
  assert.ok(state.stuck, 'the baseline: the rebase stuck inside the edit');
  assert.equal(readFileSync(path.join(lib, OURS), 'utf8'), BEFORE, 'the page is as it was');
  state.stuck = false;
  state.seen = Number.NEGATIVE_INFINITY;
  // Nothing is left holding the tree or the page: a device save and a commit of it go through.
  const typed = '<p data-block="b1">The quay is old and wet.</p>';
  await within(library.tree.put(OURS, Buffer.from(typed), { ifMatch: library.tree.version(OURS)!, device: 'laptop' }), 'a save after the refusal');
  assert.equal((await within(op('git.checkpoint', { reason: 'book-close' }), 'a checkpoint') as { status: number }).status, 200);
  assert.deepEqual(commits(h.repo)[0].files, [`library/${OURS}`], 'the edited page is no longer kept out of commits');
  const retry = { ...edit, before: typed, after: AFTER };
  const ran = await within(op('pages.edit', retry, 'edit-stuck-2'), 'the retried edit') as { status: number; json: { result: unknown; replayed?: boolean } };
  assert.deepEqual([ran.status, ran.json.result, ran.json.replayed], [200, { ok: true }, undefined]);
  const [librarian] = commits(h.repo);
  assert.deepEqual(librarian.files, [`library/${OURS}`]);
  assert.equal(git(h.repo, 'log', '-1', '--format=%an', librarian.sha).trim(), LIBRARIAN.name);
});

// Rule: Ops-Refuse-A-Stopped-Clone: while a rebase, merge, cherry-pick or revert is stopped in
// the clone, every op answers as a device's save does, 503 rebase_in_progress, reads no page,
// writes nothing and keeps no answer; once it is ended, the same ops under the same keys run.
// The server's own pull is no such stop: an op sent during one waits for it.
const STOPS = ['rebase', 'merge', 'cherry-pick', 'revert'] as const;
/** Stops `operation` on a conflict in THEIRS, with git itself and behind the server's back; the function returned aborts it. */
function stopOn(h: ReturnType<typeof tempHoard>, operation: (typeof STOPS)[number]): () => void {
  const file = path.join(h.repo, 'library', THEIRS);
  const commit = (text: string) => { writeFileSync(file, text); git(h.repo, 'commit', '-q', '-a', '-m', text); };
  const main = git(h.repo, 'symbolic-ref', '--short', 'HEAD').trim();
  git(h.repo, 'checkout', '-q', '-b', 'side');
  commit('side');
  git(h.repo, 'checkout', '-q', main);
  commit('between');
  commit('main');
  assert.throws(() => execFileSync('git', [operation, operation === 'revert' ? 'HEAD~1' : 'side'], { cwd: h.repo, stdio: 'pipe' }));
  assert.match(readFileSync(file, 'utf8'), /^<<<<<<< /m, `the baseline: the ${operation} stopped on a conflict`);
  return () => { git(h.repo, operation, '--abort'); };
}

for (const operation of STOPS) {
  test(`Ops-Refuse-A-Stopped-Clone: every op is refused while a ${operation} is stopped, and runs under its key once that is aborted`, async (t) => {
    const { h, lib, library, op } = await started(t);
    const channels = (await openOps(library, { log: () => {}, state: tempDir(t, 'neo-keys-') })).channels;
    const edit = { page: OURS, before: BEFORE, after: AFTER, as: 'librarian' };
    const mark = { page: OURS, kind: 'comment', anchor: { exact: 'quay', prefix: 'The ', suffix: ' is old.', pIdx: 0, off: 4 }, body: 'Which quay?' };
    const abort = stopOn(h, operation);
    const [seq, head, disk] = [library.tree.currentSeq(), git(h.repo, 'rev-parse', 'HEAD'), filesUnder(lib).map((f) => readFileSync(path.join(lib, f), 'utf8'))];
    const save = await library.tree.put(OURS, Buffer.from('typed'), { ifMatch: library.tree.version(OURS)!, device: 'laptop' }).catch((err: unknown) => err as { code: string; status: number; message: string });
    assert.ok('code' in save && channels.length > 20, 'the baseline: a device\'s save is refused');
    for (const [channel, payload, key] of [...channels.map((c) => [c, null, undefined] as const), ['pages.edit', edit, 'edit-1'] as const, ['marks.add', mark, 'mark-1'] as const]) {
      const { status, json } = await op(channel, payload, key);
      assert.deepEqual([channel, status, json.code, json.message], [channel, save.status, save.code, save.message]);
    }
    assert.deepEqual(filesUnder(lib).map((f) => readFileSync(path.join(lib, f), 'utf8')), disk, 'no file changed');
    assert.deepEqual([library.tree.currentSeq(), git(h.repo, 'rev-parse', 'HEAD')], [seq, head], 'nothing was counted or committed');

    abort();
    for (const [channel, payload, key] of [['pages.edit', edit, 'edit-1'], ['marks.add', mark, 'mark-1']] as const) {
      const ran = await op(channel, payload, key);
      assert.deepEqual([ran.status, ran.json.replayed], [200, undefined], JSON.stringify(ran.json));
    }
    assert.equal(readFileSync(path.join(lib, OURS), 'utf8'), AFTER);
  });
}

test('Ops-Refuse-A-Stopped-Clone: an edit whose commit meets a merge that stopped meanwhile answers 503, not a server fault', async (t) => {
  const { h, library, op } = await started(t);
  const put = library.tree.put.bind(library.tree);
  let sent = false;
  library.tree.put = (async (...args: Parameters<typeof put>) => {
    const done = await put(...args);
    if (!sent) writeFileSync(path.join(h.repo, '.git', 'MERGE_HEAD'), git(h.repo, 'rev-parse', 'HEAD'));
    sent = true;
    return done;
  }) as typeof put;
  const { status, json } = await op('pages.edit', { page: OURS, before: BEFORE, after: AFTER, as: 'librarian' }, 'edit-1');
  assert.ok(sent, 'the baseline: the merge stopped after the edit was written');
  assert.deepEqual([status, json.code], [503, 'rebase_in_progress']);
});

test('Ops-Refuse-A-Stopped-Clone: an op sent during the server\'s own pull waits for it and runs', async (t) => {
  const { h, library, op } = await started(t);
  let end!: () => void;
  const rebase = path.join(h.repo, '.git', 'rebase-merge');
  const pull = library.tree.exclusive(async () => {
    mkdirSync(rebase);
    await new Promise<void>((resolve) => { end = resolve; });
    rmSync(rebase, { recursive: true });
  });
  while (!existsSync(rebase)) await new Promise((resolve) => setImmediate(resolve));
  let answered = false;
  const read = op('pages.read', { id: OURS }).then((r) => { answered = true; return r; });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(answered, false, 'the baseline: the read waits');
  end();
  await pull;
  assert.equal((await read).json.result?.html, BEFORE);
});

test('Keys-Keep-Final-Answers: a page save refused as stale is not kept, so its retry under the key saves once the page is back', async (t) => {
  const { op, library, lib } = await started(t);
  const typed = '<p data-block="b1">The quay is wet.</p>';
  await library.tree.put(THEIRS, Buffer.from(typed), { ifMatch: library.tree.version(THEIRS)!, device: 'laptop' });
  const save = { id: THEIRS, before: BEFORE, after: AFTER };
  const refused = await op('pages.write', save, 'save-1');
  assert.deepEqual(refused.json.result, { ok: false, reason: 'stale' }, 'the baseline: the save met a device write');
  // The device undoes its edit, so the save's base is the page again.
  await library.tree.put(THEIRS, Buffer.from(BEFORE), { ifMatch: library.tree.version(THEIRS)!, device: 'laptop' });
  const ran = await op('pages.write', save, 'save-1');
  assert.deepEqual([ran.json.result, ran.json.replayed], [{ ok: true }, undefined]);
  assert.equal(readFileSync(path.join(lib, THEIRS), 'utf8'), AFTER);
});

const note = (title: string, body: string) => `<!doctype html>\n<title>${title}</title>\n<body>\n<h1>${title}</h1>\n${body}\n</body>\n`;

test('Ops-Write-Through-The-Tree: an ordinary HTML note moved to another folder, and one renamed in its own, leave nothing for a rescan to find', async (t) => {
  const { lib, library, client, op } = await started(t);
  assert.equal((await op('pages.create', { tree: 'lore', path: 'Tide.html', html: note('Tide', '<p>See <a href="Ebb.html">Ebb</a>.</p>') })).status, 200);
  assert.equal((await op('pages.create', { tree: 'lore', path: 'Ebb.html', html: note('Ebb', '<p>From <a href="Tide.html">Tide</a>.</p>') })).status, 200);
  const seq0 = library.tree.currentSeq();
  const moved = await op('pages.rename', { id: 'lore/Tide.html', newPath: 'Sea/Tide.html', openBookId: null });
  assert.equal(moved.status, 200, JSON.stringify(moved.json));
  const renamed = await op('pages.rename', { id: 'lore/Ebb.html', newPath: 'Low Water.html', openBookId: null });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
  const read = (rel: string) => readFileSync(path.join(lib, rel), 'utf8');
  assert.match(read('lore/Sea/Tide.html'), /href="\.\.\/Low%20Water\.html"/, 'the baseline: the moved note is rewritten for its new folder');
  assert.match(read('lore/Low Water.html'), /<title>Low Water<\/title>[\s\S]*href="Sea\/Tide\.html"/, 'the baseline: the renamed note is rewritten too');

  assert.equal(await library.tree.rescan([...filesUnder(lib), 'lore/Tide.html', 'lore/Ebb.html']), 0, 'every file the moves wrote or removed was already counted by the tree');
  const changed = new Map((await client.changes(seq0)).json.changes.map((c: { path: string; version: string | null }) => [c.path, c.version]));
  assert.deepEqual(['lore/Tide.html', 'lore/Ebb.html'].map((p) => changed.get(p)), [null, null]);
  for (const p of ['lore/Sea/Tide.html', 'lore/Low Water.html']) assert.ok(changed.get(p), `${p} is in the changes`);
});

test('pages.typed counts the suggestions typed in notes, and is a read: a key sent with it is not kept', async (t) => {
  const { op, h } = await started(t);
  await op('pages.create', { tree: 'lore', path: 'Tide.html', html: note('Tide', '<p>It {++slowly++} turns.</p>') });
  const first = await op('pages.typed', null, 'typed-1');
  assert.deepEqual(first.json.result, [{ id: 'lore/Tide.html', title: 'Tide', count: 1 }]);
  await op('pages.create', { tree: 'lore', path: 'Ebb.html', html: note('Ebb', '<p>{--Then--} it stops.</p>') }, 'make-1');
  const again = await op('pages.typed', null, 'typed-1');
  assert.equal(again.json.replayed, undefined);
  assert.deepEqual(again.json.result.map((n: { id: string }) => n.id), ['lore/Ebb.html', 'lore/Tide.html']);
  const kept = readFileSync(path.join(h.state, 'ops-keys.jsonl'), 'utf8');
  assert.ok(!kept.includes('typed-1') && kept.includes('make-1'), kept);
});

// Rule: Cut-Short-Rename-Blocks-Nothing, on the server: whatever a device does to the page just
// before the tree moves it, the rename is refused for good or carries the device's words along,
// and other pages can still be renamed.
for (const [what, newPath, step] of [['in its folder', 'Tide 2.html', 'move'], ['to another folder', 'Sea/Tide.html', 'put']] as const) {
  for (const act of ['deletes', 'moves', 'saves'] as const) {
    test(`Cut-Short-Rename-Blocks-Nothing: a device ${act} an HTML note as an op renames it ${what}`, async (t) => {
      const { lib, library: { tree }, op, h } = await started(t);
      const from = 'lore/Tide.html';
      await op('pages.create', { tree: 'lore', path: 'Tide.html', html: note('Tide', '<p>It turns.</p>') });
      await op('pages.create', { tree: 'lore', path: 'Ebb.html', html: note('Ebb', '<p>It stops.</p>') });
      const real = { put: tree.put.bind(tree), move: tree.move.bind(tree) };
      let raced = false;
      const device = async () => {
        raced = true;
        const v = tree.version(from)!;
        if (act === 'deletes') await tree.remove(from, v, 'phone');
        else if (act === 'moves') await real.move(from, 'lore/Mine.html', v, 'phone');
        else await real.put(from, Buffer.from(note('Tide', '<p>It turns, says the phone.</p>')), { ifMatch: v, device: 'phone' });
      };
      tree.move = async (...args) => { if (!raced && step === 'move' && args[0] === from) await device(); return real.move(...args); };
      tree.put = (async (...args: Parameters<typeof tree.put>) => { if (!raced && step === 'put' && args[0] === '.neo/pages/.rename.json') await device(); return real.put(...args); }) as typeof tree.put;
      const renamed = await op('pages.rename', { id: from, newPath, openBookId: null }, 'rename-1');
      assert.ok(raced, 'the baseline: the device came first');
      if (act === 'saves') {
        assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
        assert.match(readFileSync(path.join(lib, 'lore', newPath), 'utf8'), /says the phone/);
      } else {
        assert.deepEqual([renamed.status, renamed.json.code, renamed.json.reason], [409, 'refused', 'missing']);
      }
      assert.ok(!filesUnder(lib).includes('.neo/pages/.rename.json'));
      assert.equal(existsSync(path.join(h.repo, 'library', from)), false);
      const other = await op('pages.rename', { id: 'lore/Ebb.html', newPath: 'Neap.html', openBookId: null });
      assert.equal(other.status, 200, JSON.stringify(other.json));
      assert.equal(await tree.rescan([...filesUnder(lib), from]), 0);
    });
  }
}

test('Held-Until-The-Writer-Saves: a held page is the writer\'s again once their device changes its file, however it does, and not when the change is refused', async (t) => {
  const { h, lib, library, client } = await started(t);
  const writer = treeWriter(lib, library.tree);
  const { gate } = library.history;
  const BAD = '<p data-block="not citable">Refused words.</p>';
  const version = () => library.tree.version(OURS)!;
  const ways: Record<string, () => Promise<{ status: number }>> = {
    save: () => client.put(OURS, AFTER, { 'If-Match': `"${version()}"` }),
    remove: () => client.del(OURS, version()),
    move: () => client.move(OURS, 'wiki/Moved.html', version()),
  };
  for (const [way, change] of Object.entries(ways)) {
    // as an edit refused at its commit leaves them, before whoever asked has put them back
    for (const page of [OURS, THEIRS]) await writer.write(path.join(lib, page), BAD);
    assert.throws(() => gate.refuse([OURS, THEIRS], []), /gate refused/);
    assert.deepEqual(gate.held(), [THEIRS, OURS].sort(), `${way}: both pages are held`);
    assert.equal((await client.put(OURS, AFTER, { 'If-Match': '"stale"' })).status, 412);
    assert.ok(gate.held().includes(OURS), `${way}: a refused save frees nothing`);
    assert.equal((await change()).status, 200, way);
    assert.deepEqual(gate.held(), [THEIRS], `${way}: only the page the writer changed is theirs again`);
    assert.equal((await client.put(THEIRS, BEFORE, { 'If-Match': `"${library.tree.version(THEIRS)}"` })).status, 200);
    await library.tree.exclusive(() => library.history.commit('idle'));
    assert.equal(git(h.repo, 'status', '--porcelain').trim(), '', `${way}: nothing is left for the sync to wait on`);
  }
});

test('Outside-Edits-Do-Not-Stop-A-Rename: a rename reads the record and the note of renames as they stand on the disk, so one changed outside the server is taken in, and one deleted is made again', async (t) => {
  const { lib, library, op } = await started(t);
  const record = path.join(lib, '.neo/pages/renames.json');
  const journal = path.join(lib, '.neo/pages/.rename.json');
  assert.equal((await op('pages.create', { tree: 'lore', path: 'One.html', html: note('One', '<p>.</p>') })).status, 200);
  const rename = async (from: string, to: string) => {
    const r = await op('pages.rename', { id: `lore/${from}.html`, newPath: `${to}.html`, openBookId: null });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return (JSON.parse(readFileSync(record, 'utf8')) as { from: string }[]).map((x) => x.from);
  };
  assert.deepEqual(await rename('One', 'Two'), ['lore/One.html']);
  const known = library.tree.version('.neo/pages/renames.json');
  writeFileSync(record, JSON.stringify([{ from: 'lore/Hand.html', to: 'lore/Elsewhere.html' }]));
  writeFileSync(journal, 'left by hand');
  assert.equal(library.tree.version('.neo/pages/renames.json'), known, 'the baseline: the tree has not heard of the edit');
  assert.deepEqual(await rename('Two', 'Three'), ['lore/Hand.html', 'lore/Two.html']);
  rmSync(record);
  assert.deepEqual(await rename('Three', 'Four'), ['lore/Three.html']);
});

test('Outside-Edits-Do-Not-Stop-A-Rename: a record or a note of renames that is not UTF-8 is logged and started again, and the rename after it reads the new record', async (t) => {
  const { lib, op, lines } = await started(t);
  const at = (rel: string) => path.join(lib, '.neo/pages', rel);
  assert.equal((await op('pages.create', { tree: 'lore', path: 'One.html', html: note('One', '<p>.</p>') })).status, 200);
  const rename = async (from: string, to: string) => {
    const r = await op('pages.rename', { id: `lore/${from}.html`, newPath: `${to}.html`, openBookId: null });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return (JSON.parse(readFileSync(at('renames.json'), 'utf8')) as { from: string }[]).map((x) => x.from);
  };
  const restarts = () => lines.filter((l) => l.level === 'warn' && /is not a record of renames/.test(l.msg)).length;
  assert.deepEqual(await rename('One', 'Two'), ['lore/One.html']);
  assert.equal(restarts(), 0);
  const utf16 = Buffer.from(`\ufeff${readFileSync(at('renames.json'), 'utf8')}`, 'utf16le');
  assert.notDeepEqual(Buffer.from(utf16.toString('utf8')), utf16, 'the baseline: its text does not give its bytes back');
  writeFileSync(at('renames.json'), utf16);
  writeFileSync(at('.rename.json'), utf16);
  assert.deepEqual(await rename('Two', 'Three'), ['lore/Two.html']);
  assert.ok(restarts() > 0, 'the loss of the old record is logged');
  assert.deepEqual(await rename('Three', 'Four'), ['lore/Two.html', 'lore/Three.html']);
});

test('Outside-Edits-Do-Not-Stop-A-Rename: a record changed between the rename\'s read of it and its write is read again, and both renames are kept', async (t) => {
  const { lib, library, op } = await started(t);
  const RECORD = '.neo/pages/renames.json';
  assert.equal((await op('pages.create', { tree: 'lore', path: 'One.html', html: note('One', '<p>.</p>') })).status, 200);
  const put = library.tree.put.bind(library.tree);
  let writes = 0;
  t.mock.method(library.tree, 'put', (...args: Parameters<typeof put>) => {
    if (args[0] === RECORD && (writes += 1) === 1) writeFileSync(path.join(lib, RECORD), JSON.stringify([{ from: 'lore/Hand.html', to: 'lore/Elsewhere.html' }]));
    return put(...args);
  });
  const renamed = await op('pages.rename', { id: 'lore/One.html', newPath: 'Two.html', openBookId: null });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
  assert.equal(writes, 2, 'the first write met the change, the second had read it');
  assert.deepEqual((JSON.parse(readFileSync(path.join(lib, RECORD), 'utf8')) as { from: string }[]).map((x) => x.from), ['lore/Hand.html', 'lore/One.html']);
});

test('search.query reads property filters out of its text and answers with the notes they hold for and the keys no note has', async (t) => {
  const { lib, op } = await started(t);
  mkdirSync(path.join(lib, 'lore'), { recursive: true });
  writeFileSync(path.join(lib, 'lore', 'Quay.html'), '<!doctype html>\n<title>Quay</title>\n<meta name="draft_status" content="revising">\n<body>\n<p>Stone.</p>\n</body>\n');
  const asked = async (text: string) => {
    const { status, json } = await op('search.query', { text, scope: 'all', open: null, limit: 50, cap: 100 });
    assert.equal(status, 200, JSON.stringify(json));
    return [json.result.groups.flatMap((g: { hits: { page: string; kind: string; property?: string; match: string }[] }) => g.hits.map((h) => `${h.page} ${h.kind} ${h.property} ${h.match}`)), json.result.unknown];
  };
  assert.deepEqual(await asked('status:revising'), [['lore/Quay.html property draft_status revising'], []]);
  assert.deepEqual(await asked('status:published'), [[], []]);
  assert.deepEqual(await asked('drat:revising'), [[], ['drat']]);
});
