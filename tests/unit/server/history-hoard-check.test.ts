// Rules: in a clone that holds hoard's tools, a librarian commit is made only if hoard's own
// commit check passes it, and it holds just what the check was shown; one the check refuses, or
// cannot judge, is not made, and the page is put back as it was with nothing left held; and
// the author's commits, or a clone without the tools, never wait on the check. The check is asked
// before the page is written too, so a refused text is never on it: not while the check runs, nor
// after git fails or the server stops at any point.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openOps } from '../../../server/ops.ts';
import { fakeUv } from './fake-uv.ts';
import { commits, git, LIBRARIAN, openWithHistory } from './history-support.ts';
import { tempHoard } from './hoard.ts';

const PAGE = 'wiki/Harbour.html';
const BEFORE = '<p data-block="b1">The quay is old.</p>';
const AFTER = '<p data-block="b1">The quay is new.</p>';

async function vault(t: Parameters<typeof tempHoard>[0], { tools = true, checkTimeoutMs = 20_000 } = {}) {
  const h = tempHoard(t);
  const put = (rel: string, text: string) => { const f = path.join(h.repo, ...rel.split('/')); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
  put(`library/${PAGE}`, BEFORE);
  put(`library/.neo/pages/${PAGE}.json`, JSON.stringify({
    version: 1, source: { path: '/vault/Harbour.md', name: 'Harbour', sha256: 'a'.repeat(64) },
    frontmatter: { type: 'lore', provenance: { author: 'librarian' } }, imported: '2026-10-15T10:00:00Z',
  }));
  put('_meta/LOG.md', '# Log\n');
  put('lore/Tide.html', '<p>Another page of the vault.</p>\n');
  if (tools) put('_meta/infra/tools/librarian/cli.py', '# hoard\'s own, which the stand-in for uv never runs\n');
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  const fake = fakeUv(t);
  const lib = await openWithHistory(t, h, { uv: fake.uv, checkTimeoutMs });
  const ops = await openOps(lib, { log: () => {}, state: h.state });
  t.after(() => ops.close());
  const edit = async (before = BEFORE, after = AFTER) => (await ops.run('pages.edit', { page: PAGE, before, after, as: 'librarian' }, 'tablet') as { result: { ok: boolean; reason?: string; findings?: { path: string; message: string }[] } }).result;
  const head = () => git(h.repo, 'rev-parse', 'HEAD').trim();
  return { h, put, fake, lib, ops, edit, head, page: () => readFileSync(path.join(h.repo, 'library', PAGE), 'utf8') };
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
