// Rules: in a clone that holds hoard's tools, a librarian commit is made only if hoard's own
// commit check passes it, and it holds just what the check was shown; one the check refuses, or
// cannot judge, is not made, and the page is put back as it was with nothing left held; and
// the author's commits, or a clone without the tools, never wait on the check. The check is asked
// before the page is written too, so a refused text is never on it: not while the check runs, nor
// after git fails or the server stops at any point.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../server/folders.ts';
import { openOps } from '../../../server/ops.ts';
import { asDevice, treeWriter } from '../../../server/writer.ts';
import { asLibrarian } from '../../../src/hoard/review/edit.ts';
import { fakeUv } from './fake-uv.ts';
import { commits, git, LIBRARIAN, openWithHistory } from './history-support.ts';
import { tempHoard } from './hoard.ts';

const PAGE = 'wiki/Harbour.html';
const BEFORE = '<p data-block="b1">The quay is old.</p>';
const AFTER = '<p data-block="b1">The quay is new.</p>';

async function vault(t: Parameters<typeof tempHoard>[0], { tools = true, checkTimeoutMs = 20_000, list = undefined as readonly string[] | undefined } = {}) {
  const h = tempHoard(t, list ? '' : undefined);
  const root = list ? '' : 'library/';
  const put = (rel: string, text: string) => { const f = path.join(h.repo, ...rel.split('/')); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
  put(`${root}${PAGE}`, BEFORE);
  put(`${root}.neo/pages/${PAGE}.json`, JSON.stringify({
    version: 1, source: { path: '/vault/Harbour.md', name: 'Harbour', sha256: 'a'.repeat(64) },
    frontmatter: { type: 'lore', provenance: { author: 'librarian' } }, imported: '2026-10-15T10:00:00Z',
  }));
  put('_meta/LOG.md', '# Log\n');
  put('lore/Tide.html', '<p>Another page of the vault.</p>\n');
  if (tools) put('_meta/infra/tools/librarian/cli.py', '# hoard\'s own, which the stand-in for uv never runs\n');
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  const fake = fakeUv(t);
  const lib = await openWithHistory(t, h, { uv: fake.uv, checkTimeoutMs, ...(list ? { folders: listFolders(list) } : {}) });
  const ops = await openOps(lib, { log: () => {}, state: h.state });
  t.after(() => ops.close());
  const edit = async (before = BEFORE, after = AFTER) => (await ops.run('pages.edit', { page: PAGE, before, after, as: 'librarian' }, 'tablet') as { result: { ok: boolean; reason?: string; findings?: { path: string; message: string }[] } }).result;
  const head = () => git(h.repo, 'rev-parse', 'HEAD').trim();
  return { h, put, fake, lib, ops, edit, head, root, page: () => readFileSync(path.join(h.repo, root, PAGE), 'utf8') };
}

test('a librarian commit holds just what the check was shown, whatever else is staged or typed meanwhile', async (t) => {
  const { h, put, fake, edit } = await vault(t);
  put('lore/Tide.html', '<p>Staged by hand.</p>\n');
  git(h.repo, 'add', 'lore/Tide.html');
  fake.steer({ append: { file: path.join(h.repo, 'library', PAGE), text: '<p>By hand.</p>', at: 2 } });
  assert.deepEqual(await edit(), { ok: true });
  const [, check, ...more] = fake.checks();
  assert.equal(more.length, 0);
  assert.equal(git(h.repo, 'rev-parse', 'HEAD^{tree}').trim(), check!.tree);
  assert.equal(git(h.repo, 'log', '-1', '--format=%ae%n%B').trim(), `${check!.author}\n${check!.message.trim()}`);
  assert.equal(check!.author, LIBRARIAN.email);
  assert.equal(git(h.repo, 'show', `HEAD:library/${PAGE}`), AFTER);
  assert.equal(commits(h.repo)[0].files.filter((f) => f.startsWith('_meta/log.d/')).length, 1, 'the log line is part of what was checked');
  assert.deepEqual(git(h.repo, 'status', '--porcelain').trimEnd().split('\n').sort(), [' M library/wiki/Harbour.html', 'M  lore/Tide.html'], 'what was typed, and what was staged by hand, both stay for their owner');
});

const REFUSALS = {
  'finds a line of the author\'s changed': { steer: { exit: 1, findings: [`library/${PAGE}: GC2 human span changed in a librarian commit`] }, says: /GC2 human span/ },
  'crashes, which python also reports as exit 1': { steer: { exit: 1 }, says: /could not run/ },
  'ends in a way it never should': { steer: { exit: 3, findings: ['half a line'] }, says: /could not run/ },
  'never answers': { steer: { hangCheck: true }, says: /could not run/, checkTimeoutMs: 1500 },
  'cannot be started': { steer: {}, says: /could not run/, missing: true },
};
for (const [why, { steer, says, ...o }] of Object.entries(REFUSALS)) {
  test(`when hoard's check ${why}, the librarian's edit is refused and the page put back`, async (t) => {
    const { h, fake, lib, edit, head, page } = await vault(t, { ...('checkTimeoutMs' in o ? { checkTimeoutMs: o.checkTimeoutMs } : {}) });
    if ('missing' in o) rmSync(fake.uv.args[0]!);
    fake.steer({ ...steer, watch: path.join(h.repo, 'library', PAGE) });
    const was = head();
    const done = await edit();
    assert.deepEqual([done.ok, done.reason, done.findings?.map((f) => f.path)], [false, 'refused', [PAGE]]);
    assert.match(done.findings![0]!.message, says);
    assert.equal(head(), was);
    assert.equal(page(), BEFORE);
    assert.deepEqual(lib.history.gate.held(), []);
    assert.deepEqual(fake.checks().map((c) => c.seen), 'missing' in o ? [] : [BEFORE], 'it was asked once, with the page still as it was');
    assert.equal(git(h.repo, 'status', '--porcelain').trim(), '', 'no page, log line or staged file is left');
  });
}

test('an edit refused only at its commit is put back, also when git cannot unstage it', async (t) => {
  const { fake, lib, edit, head, page } = await vault(t);
  fake.steer({ exit: 1, findings: [`library/${PAGE}: GC2 human span changed`], from: 2 });
  const real = lib.history.git.run;
  lib.history.git.run = (cwd, args, o) => (args.includes('reset') ? Promise.reject(new Error('index.lock is there')) : real.call(lib.history.git, cwd, args, o));
  const was = head();
  const [seq, held] = [lib.tree.currentSeq(), lib.tree.version(PAGE)];
  assert.equal((await edit()).reason, 'refused');
  assert.equal(fake.checks().length, 2, 'the baseline: it passed before the page was written');
  assert.deepEqual([head(), page(), lib.history.gate.held()], [was, BEFORE, []]);
  // Clients hear of the edit and of its undoing: what the tree says of the page is what the disk holds.
  assert.deepEqual([await lib.tree.differing(), lib.tree.changes(seq, 50).changes], [[], [{ path: PAGE, version: held }]]);
});

test('a page saved by hand while the check runs is not written over', async (t) => {
  const { h, fake, edit, head, page } = await vault(t);
  fake.steer({ append: { file: path.join(h.repo, 'library', PAGE), text: '<p>By hand.</p>' } });
  const was = head();
  assert.deepEqual(await edit(), { ok: false, reason: 'stale' });
  assert.deepEqual([head(), page()], [was, `${BEFORE}<p>By hand.</p>`]);
});

// Rule: a refused edit never keeps a page out of the history. Changed by hand before it could be put back,
// the page is committed as it stands without the edit, and nobody has to save it first.
const REFUSED_AT_ITS_COMMIT = { exit: 1, findings: [`library/${PAGE}: GC2 human span changed`], from: 2 };
const BY_HAND = '<p>By hand.</p>';
const EDITS = {
  'the next checkpoint': ({ ops }: Awaited<ReturnType<typeof vault>>) => ops.run('git.checkpoint', { reason: 'book-close' }, 'tablet'),
  'the idle commit, which nobody asks for': async ({ lib }: Awaited<ReturnType<typeof vault>>) => { await lib.time.advance(61_000); await lib.history.drained(); },
};
const PLACES = { 'one library folder': undefined, 'a list': ['wiki'] };
for (const [how, commit, where, list] of Object.entries(EDITS).flatMap((e) => Object.entries(PLACES).map((p) => [...e, ...p] as const))) {
  test(`a page of ${where} changed by hand while its refused commit is checked is in the history without the edit, by ${how}`, async (t) => {
    const v = await vault(t, { list });
    const { h, put, fake, lib, edit, page, root } = v;
    const file = path.join(h.repo, root, PAGE);
    put('lore/Tide.html', '<p>Changed by hand, outside the library.</p>');
    fake.steer({ exit: 1, findings: [`${root}${PAGE}: GC2 human span changed`], from: 2, append: { file, text: BY_HAND, at: 2 } });
    await assert.rejects(edit(), /could not put/);
    assert.equal(page(), `${AFTER}${BY_HAND}`, 'the baseline: the words typed by hand are on the page, beside the refused edit');
    await commit(v);
    assert.equal(page(), `${BEFORE}${BY_HAND}`, 'the line the edit replaced is back');
    assert.equal(git(h.repo, 'show', `HEAD:${root}${PAGE}`), page());
    assert.equal(git(h.repo, 'log', '-1', '--format=%an', '--', `${root}${PAGE}`).trim(), 'Test', 'as the writer\'s');
    assert.equal(git(h.repo, 'status', '--porcelain'), ' M lore/Tide.html\n', 'what is outside the library waits for its owner');
    assert.deepEqual([lib.history.gate.held(), readdirSync(path.join(h.state, 'librarian-claims'))], [[], []]);
    assert.equal(readdirSync(path.join(h.state, 'librarian-claims-refused')).length, 1, 'the refused edit is kept');
    fake.steer({});
    assert.deepEqual(await edit(page(), `${AFTER}${BY_HAND}`), { ok: true }, 'the librarian may edit the page again');
  });
}

test('a page changed by hand again while the check is asked what to take off it: the new words stay, and the next try commits them', async (t) => {
  const { h, fake, lib, ops, edit, page } = await vault(t);
  const file = path.join(h.repo, 'library', PAGE);
  fake.steer({ ...REFUSED_AT_ITS_COMMIT, append: { file, text: BY_HAND, at: 2 } });
  await assert.rejects(edit(), /could not put/);
  fake.steer({ ...REFUSED_AT_ITS_COMMIT, append: { file, text: '<p>And again.</p>', at: 3 } });
  const checkpoint = () => ops.run('git.checkpoint', { reason: 'book-close' }, 'tablet');
  await checkpoint();
  assert.equal(fake.checks().length, 3, 'the baseline: the check was asked once more');
  assert.match(page(), /And again/);
  await checkpoint();
  assert.equal(page(), `${BEFORE}${BY_HAND}<p>And again.</p>`);
  assert.equal(git(h.repo, 'show', `HEAD:library/${PAGE}`), page());
  assert.deepEqual([lib.history.gate.held(), git(h.repo, 'status', '--porcelain').trim()], [[], '']);
  assert.equal(await lib.tree.rescan([PAGE]), 0, 'the devices have heard of all of it');
});

test('a page changed by hand after the last check, right before the edit is taken off it: the new words stay, and the next commit has them', async (t) => {
  const { h, fake, lib, ops, edit, page } = await vault(t);
  const file = path.join(h.repo, 'library', PAGE);
  fake.steer({ ...REFUSED_AT_ITS_COMMIT, append: { file, text: BY_HAND, at: 2 } });
  await assert.rejects(edit(), /could not put/);
  fake.steer(REFUSED_AT_ITS_COMMIT);
  // whatever the write asks the tree first, the page has changed by then
  let changed = 0;
  const { exclusive, put } = lib.tree;
  const late = () => { if (fake.checks().length === 3 && !changed) { changed += 1; appendFileSync(file, '<p>And again.</p>'); } };
  t.mock.method(lib.tree, 'exclusive', (job: Parameters<typeof exclusive>[0]) => { late(); return exclusive(job); });
  t.mock.method(lib.tree, 'put', (...args: Parameters<typeof put>) => { late(); return put(...args); });
  const checkpoint = () => ops.run('git.checkpoint', { reason: 'book-close' }, 'tablet');
  await checkpoint();
  assert.equal(changed, 1, 'the baseline: the page was changed at that moment');
  assert.match(page(), /And again/);
  await checkpoint();
  assert.equal(page(), `${BEFORE}${BY_HAND}<p>And again.</p>`);
  assert.equal(git(h.repo, 'show', `HEAD:library/${PAGE}`), page());
  assert.deepEqual([lib.history.gate.held(), git(h.repo, 'status', '--porcelain').trim()], [[], '']);
});

test('the refused line itself changed by hand is the writer\'s, and is in the history', async (t) => {
  const { h, fake, ops, edit, page } = await vault(t);
  fake.steer({ ...REFUSED_AT_ITS_COMMIT, append: { file: path.join(h.repo, 'library', PAGE), text: BY_HAND, at: 2 } });
  await assert.rejects(edit(), /could not put/);
  const mine = `<p data-block="b1">The quay is new, says I.</p>${BY_HAND}`;
  writeFileSync(path.join(h.repo, 'library', PAGE), mine);
  await ops.run('git.checkpoint', { reason: 'book-close' }, 'tablet');
  assert.deepEqual([page(), git(h.repo, 'show', `HEAD:library/${PAGE}`)], [mine, mine]);
  assert.equal(git(h.repo, 'log', '-1', '--format=%an', '--', `library/${PAGE}`).trim(), 'Test');
});

test('of a refused edit of two files, the one put back leaves no claim, and the one changed by hand is in the history without the edit', async (t) => {
  const { h, fake, lib, ops } = await vault(t);
  const OTHER = 'wiki/Tide.html';
  const dir = path.join(h.repo, 'library');
  const at = (p: string) => path.join(dir, ...p.split('/'));
  const text = (p: string) => readFileSync(at(p), 'utf8');
  const writer = treeWriter(dir, lib.tree);
  await lib.tree.put(OTHER, Buffer.from(BEFORE), { ifNoneMatch: '*' });
  await ops.run('git.checkpoint', { reason: 'book-close' }, 'tablet');
  fake.steer({ ...REFUSED_AT_ITS_COMMIT, from: 3, append: { file: at(PAGE), text: BY_HAND, at: 3 } });
  await assert.rejects(asDevice('tablet', () => asLibrarian({ layer: lib.history, log: () => {} }, 'two files', {}, [PAGE, OTHER], async () => {
    for (const p of [PAGE, OTHER]) await writer.write(at(p), AFTER, BEFORE);
    return null;
  }, async () => {
    await writer.write(at(OTHER), BEFORE, AFTER);
    throw new Error('one is changed');
  })), /one is changed/);
  assert.equal(fake.checks().length, 3, 'the baseline: refused at the commit');
  assert.equal(readdirSync(path.join(h.state, 'librarian-claims')).length, 1, 'the page changed by hand alone is claimed');
  await ops.run('git.checkpoint', { reason: 'book-close' }, 'tablet');
  assert.deepEqual([text(PAGE), text(OTHER)], [`${BEFORE}${BY_HAND}`, BEFORE]);
  assert.deepEqual([lib.history.gate.held(), git(h.repo, 'status', '--porcelain').trim()], [[], '']);
});

test('the author\'s commit never asks the check', async (t) => {
  const { h, fake, ops } = await vault(t);
  fake.steer({ exit: 1, findings: ['GC1 refused'] });
  await ops.run('pages.edit', { page: PAGE, before: BEFORE, after: AFTER, as: 'author' }, 'tablet');
  await ops.run('git.checkpoint', { reason: 'book-close' }, 'tablet');
  assert.deepEqual(commits(h.repo)[0].files, [`library/${PAGE}`]);
  assert.deepEqual(fake.checks(), []);
});

test('a clone without hoard\'s tools commits the librarian\'s edit unchecked', async (t) => {
  const { fake, edit, head } = await vault(t, { tools: false });
  fake.steer({ exit: 1, findings: ['GC1 refused'] });
  const was = head();
  assert.deepEqual(await edit(), { ok: true });
  assert.notEqual(head(), was);
  assert.deepEqual(fake.checks(), []);
});
