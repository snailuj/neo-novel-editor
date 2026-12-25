// Rules: a library file changed on disk by anything but the server is never written over,
// moved or deleted by a client that has not seen the change, and the refusal raises the
// change so every client hears of it; the bytes a read returns and their version always
// belong together, and a read stores nothing in git; and what a refusal must not cost: a
// retried save, or a save of what the disk already holds, is still a success.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openTree } from '../../../server/tree.ts';
import { captureLog, foldingDisk, openTestTree, refused, tempHoard } from './hoard.ts';

const NEW = { ifNoneMatch: '*' } as const;
const at = (h: { repo: string }, rel: string) => path.join(h.repo, 'library', rel);
const onDisk = (h: { repo: string }, rel: string) => readFileSync(at(h, rel), 'utf8');
const blob = (repo: string, text: string) => execFileSync('git', ['hash-object', '--no-filters', '--stdin'], { cwd: repo, input: text }).toString().trim();

/** A tree holding wiki/a.html as v1, and the disk changed by `outside` behind its back. */
async function changedOutside(t: Parameters<typeof tempHoard>[0], outside: (h: { repo: string }) => void) {
  const h = tempHoard(t);
  const { tree, lines } = await openTestTree(h);
  const { version: v1 } = await tree.put('wiki/a.html', Buffer.from('v1'), NEW);
  outside(h);
  const seq = tree.currentSeq();
  assert.equal(tree.version('wiki/a.html'), v1, 'the baseline: the tree has not heard of the change');
  assert.deepEqual(tree.changes(seq, 50).changes, []);
  return { h, tree, lines, v1, seq, since: () => tree.changes(seq, 50).changes };
}
const edited = (h: { repo: string }) => writeFileSync(at(h, 'wiki/a.html'), 'by hand');

test('a save, a delete and a move based on the version before an outside edit are refused with the edit\'s version, which is raised once', async (t) => {
  const acts = {
    put: (tree: Awaited<ReturnType<typeof openTree>>, v: string) => tree.put('wiki/a.html', Buffer.from('v2'), { ifMatch: v }),
    remove: (tree: Awaited<ReturnType<typeof openTree>>, v: string) => tree.remove('wiki/a.html', v),
    move: (tree: Awaited<ReturnType<typeof openTree>>, v: string) => tree.move('wiki/a.html', 'wiki/b.html', v),
  };
  for (const [name, act] of Object.entries(acts)) {
    const { h, tree, v1, seq, since } = await changedOutside(t, edited);
    const hand = blob(h.repo, 'by hand');
    const err = await refused(act(tree, v1), 'stale', 412);
    assert.equal(err.extra?.version, hand, name);
    assert.equal(onDisk(h, 'wiki/a.html'), 'by hand', name);
    assert.deepEqual(readdirSync(at(h, 'wiki')), ['a.html'], name);
    assert.deepEqual(since(), [{ path: 'wiki/a.html', version: hand }], name);
    // The twin: a client that has seen the edit goes through.
    await act(tree, hand);
    assert.equal(tree.currentSeq(), seq + 2, `${name}: one seq for the edit, one for the act`);
    await tree.close();
  }
});

test('a create or a move onto a file made outside is refused and leaves that file as it was', async (t) => {
  const made = (h: { repo: string }) => writeFileSync(at(h, 'wiki/b.html'), 'made by hand');
  const one = await changedOutside(t, made);
  const hand = blob(one.h.repo, 'made by hand');
  assert.equal((await refused(one.tree.put('wiki/b.html', Buffer.from('mine'), NEW), 'stale', 412)).extra?.version, hand);
  assert.equal(onDisk(one.h, 'wiki/b.html'), 'made by hand');
  assert.deepEqual(one.since(), [{ path: 'wiki/b.html', version: hand }]);
  await one.tree.close();

  const two = await changedOutside(t, made);
  assert.equal((await refused(two.tree.move('wiki/a.html', 'wiki/b.html', two.v1), 'exists', 409)).extra?.version, hand);
  assert.equal(onDisk(two.h, 'wiki/b.html'), 'made by hand');
  assert.equal(onDisk(two.h, 'wiki/a.html'), 'v1');
  assert.deepEqual(two.since(), [{ path: 'wiki/b.html', version: hand }]);
  // The twin: a name nothing holds is still free.
  await two.tree.move('wiki/a.html', 'wiki/c.html', two.v1);
  await two.tree.close();
});

test('a save over a file deleted outside is refused as gone and raised as a delete; a delete of it is a success', async (t) => {
  const gone = (h: { repo: string }) => rmSync(at(h, 'wiki/a.html'));
  const one = await changedOutside(t, gone);
  assert.equal((await refused(one.tree.put('wiki/a.html', Buffer.from('v2'), { ifMatch: one.v1 }), 'stale', 412)).extra?.version, null);
  assert.equal(existsSync(at(one.h, 'wiki/a.html')), false);
  assert.deepEqual(one.since(), [{ path: 'wiki/a.html', version: null }]);
  await one.tree.put('wiki/a.html', Buffer.from('v2'), NEW);
  assert.equal(onDisk(one.h, 'wiki/a.html'), 'v2');
  await one.tree.close();

  const two = await changedOutside(t, gone);
  await two.tree.remove('wiki/a.html', two.v1);
  assert.deepEqual(two.since(), [{ path: 'wiki/a.html', version: null }]);
  await two.tree.close();
});

test('a save of what the disk already holds, and a retried save an outside edit followed, are successes that write nothing', async (t) => {
  const same = await changedOutside(t, edited);
  const hand = blob(same.h.repo, 'by hand');
  assert.equal((await same.tree.put('wiki/a.html', Buffer.from('by hand'), { ifMatch: same.v1 })).version, hand);
  assert.deepEqual(same.since(), [{ path: 'wiki/a.html', version: hand }]);
  await same.tree.close();

  const retry = await changedOutside(t, edited);
  const answer = await retry.tree.put('wiki/a.html', Buffer.from('v1'), NEW);
  // The seq from before the edit, so a client that reads changes from it still hears of the edit.
  assert.deepEqual(answer, { version: retry.v1, seq: retry.seq });
  assert.equal(onDisk(retry.h, 'wiki/a.html'), 'by hand');
  assert.deepEqual(retry.tree.changes(answer.seq, 50).changes, [{ path: 'wiki/a.html', version: hand }]);
  await retry.tree.close();
});

test('on a disk that folds case, a create or a save under another spelling than the disk\'s never lands on the file made or renamed outside', async (t) => {
  const h = tempHoard(t);
  const tree = await openTree({ repo: h.repo, library: 'library', state: h.state, log: captureLog().log, disk: foldingDisk() });
  await tree.put('wiki/kept.html', Buffer.from('kept'), NEW);
  const { version: v1 } = await tree.put('wiki/Old.html', Buffer.from('old'), NEW);
  writeFileSync(at(h, 'wiki/hand.html'), 'by hand');
  renameSync(at(h, 'wiki/Old.html'), at(h, 'wiki/old.html'));
  const seq = tree.currentSeq();
  for (const p of ['wiki/HAND.html', 'WIKI/hand.html']) {
    await refused(tree.put(p, Buffer.from('mine'), NEW), 'case_clash', 409);
    await refused(tree.move('wiki/kept.html', p, tree.version('wiki/kept.html')!), 'case_clash', 409);
  }
  await refused(tree.put('wiki/Old.html', Buffer.from('mine'), { ifMatch: v1 }), 'stale', 412);
  assert.deepEqual(readdirSync(at(h, '')), ['wiki']);
  assert.deepEqual(readdirSync(at(h, 'wiki')).sort(), ['hand.html', 'kept.html', 'old.html']);
  assert.equal(onDisk(h, 'wiki/hand.html'), 'by hand');
  assert.deepEqual(tree.changes(seq, 50).changes, [
    { path: 'wiki/hand.html', version: blob(h.repo, 'by hand') }, { path: 'wiki/Old.html', version: null }, { path: 'wiki/old.html', version: v1 },
  ]);
  await tree.close();
});

test('an outside change met by a write is told to onChange as the server\'s, and a write that meets none tells only its own', async (t) => {
  const h = tempHoard(t);
  const devices: (string | undefined)[] = [];
  const tree = await openTree({ repo: h.repo, library: 'library', state: h.state, log: captureLog().log, onChange: (d) => devices.push(d) });
  const { version } = await tree.put('a.html', Buffer.from('v1'), { ...NEW, device: 'tablet' });
  await tree.put('a.html', Buffer.from('v2'), { ifMatch: version, device: 'tablet' });
  assert.deepEqual(devices, ['tablet', 'tablet']);
  mkdirSync(at(h, 'x'));
  writeFileSync(at(h, 'a.html'), 'by hand');
  await refused(tree.put('a.html', Buffer.from('v3'), { ifMatch: tree.version('a.html')!, device: 'tablet' }), 'stale', 412);
  assert.deepEqual(devices, ['tablet', 'tablet', 'server']);
  await tree.close();
});
