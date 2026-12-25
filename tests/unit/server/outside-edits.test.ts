// Rules: a library file changed on disk by anything but the server is never written over,
// moved or deleted by a client that has not seen the change, and the refusal raises the
// change so every client hears of it; the bytes a read returns and their version always
// belong together; an ordinary read stores nothing in git, and one that meets an outside edit
// stores the edit, so its text outlives the save that replaces it; and what a refusal must not cost: a
// retried save, or a save of what the disk already holds, is still a success.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ApiError } from '../../../server/errors.ts';
import { TEMP_PREFIX } from '../../../server/paths.ts';
import { openTree, type TreeOptions } from '../../../server/tree.ts';
import { captureLog, foldingDisk, openTestTree, refused, tempHoard } from './hoard.ts';
import { startServer } from './support.ts';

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
  assert.deepEqual(answer, { version: retry.v1, seq: retry.seq, sent: retry.v1 });
  assert.equal(onDisk(retry.h, 'wiki/a.html'), 'by hand');
  assert.deepEqual(retry.tree.changes(answer.seq, 50).changes, [{ path: 'wiki/a.html', version: hand }]);
  await retry.tree.close();
});

test('a retried save whose file was deleted outside after it landed is a success that does not bring the file back', async (t) => {
  const { h, tree, v1 } = await changedOutside(t, () => {});
  const save = () => tree.put('wiki/a.html', Buffer.from('v2'), { ifMatch: v1 });
  const landed = await save();
  rmSync(at(h, 'wiki/a.html'));
  assert.equal(tree.version('wiki/a.html'), landed.version, 'the baseline: the tree has not heard of the delete');
  assert.deepEqual(await save(), landed, 'the retry gets the first answer, whose seq is from before the delete');
  assert.equal(existsSync(at(h, 'wiki/a.html')), false);
  assert.deepEqual(tree.changes(landed.seq, 50).changes, [{ path: 'wiki/a.html', version: null }], 'the client hears of the delete');
  // The twin: a save of other text from the same old version is refused, and brings nothing back either.
  await refused(tree.put('wiki/a.html', Buffer.from('v3'), { ifMatch: v1 }), 'stale', 412);
  assert.equal(existsSync(at(h, 'wiki/a.html')), false);
  await tree.close();
});

test('a save that names the outside edit it replaces is written, also when it puts back the text the server last held', async (t) => {
  const cases = {
    'over the edit': { outside: edited, pre: (h: { repo: string }) => ({ ifMatch: blob(h.repo, 'by hand') }) },
    'over a delete': { outside: (h: { repo: string }) => rmSync(at(h, 'wiki/a.html')), pre: () => NEW },
  };
  for (const [name, { outside, pre }] of Object.entries(cases)) {
    const { h, tree, v1, seq, since } = await changedOutside(t, outside);
    assert.deepEqual(await tree.put('wiki/a.html', Buffer.from('v1'), pre(h)), { version: v1, seq: seq + 2, sent: v1 }, `${name}: one seq for the edit, one for the save`);
    assert.equal(onDisk(h, 'wiki/a.html'), 'v1', name);
    assert.deepEqual(since(), [{ path: 'wiki/a.html', version: v1 }], name);
    await tree.close();
  }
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

/** Every object in the repo's store. */
const objects = (repo: string) => execFileSync('git', ['cat-file', '--batch-all-objects', '--batch-check=%(objectname)'], { cwd: repo, encoding: 'utf8' }).split('\n').filter(Boolean).sort();

test('a read after an outside edit gives the new bytes under their own version and raises it once; a read of a file deleted outside is 404 and raises the delete', async (t) => {
  const { h, tree, since } = await changedOutside(t, edited);
  const hand = blob(h.repo, 'by hand');
  for (const again of [false, true]) {
    const got = await tree.read('wiki/a.html');
    assert.deepEqual([got.bytes.toString(), got.version], ['by hand', hand], `again: ${again}`);
    assert.deepEqual(since(), [{ path: 'wiki/a.html', version: hand }]);
  }
  await tree.exclusive(async () => {
    writeFileSync(at(h, 'wiki/a.html'), 'by hand, in a hold');
    assert.equal((await tree.read('wiki/a.html')).version, blob(h.repo, 'by hand, in a hold'), 'the job that holds the tree reads the same way');
  });
  rmSync(at(h, 'wiki/a.html'));
  await refused(tree.read('wiki/a.html'), 'not_found', 404);
  assert.deepEqual(since(), [{ path: 'wiki/a.html', version: null }]);
  await tree.close();
});

test('an ordinary read stores nothing in git; one that meets an outside edit stores its text, which git still gives by that version after a client saved over it', async (t) => {
  const { h, tree } = await changedOutside(t, () => {});
  // A file whose blob the store lacks, as after a prune, so a read that stored what it read would show.
  const v1 = blob(h.repo, 'v1');
  rmSync(path.join(h.repo, '.git', 'objects', v1.slice(0, 2), v1.slice(2)), { force: true });
  const stored = objects(h.repo);
  assert.ok(!stored.includes(v1), 'the baseline: the store lacks the file');
  assert.equal((await tree.read('wiki/a.html')).version, v1);
  assert.deepEqual(objects(h.repo), stored);

  edited(h);
  const { version } = await tree.read('wiki/a.html');
  await tree.put('wiki/a.html', Buffer.from('saved over'), { ifMatch: version });
  assert.equal(onDisk(h, 'wiki/a.html'), 'saved over', 'the edit is no longer on the disk');
  assert.equal(execFileSync('git', ['cat-file', 'blob', version], { cwd: h.repo, encoding: 'utf8', stdio: 'pipe' }), 'by hand');
  await tree.close();
});

test('an outside edit that lands while a read is under way is not returned under the version before it', async (t) => {
  const h = tempHoard(t);
  let interfere = false;
  let reads = 0;
  const readFile: NonNullable<TreeOptions['readFile']> = async (file) => {
    reads += 1;
    if (interfere) { interfere = false; writeFileSync(file, 'by hand'); }
    return readFileSync(file);
  };
  const tree = await openTree({ repo: h.repo, library: 'library', state: h.state, log: captureLog().log, readFile });
  await tree.put('a.html', Buffer.from('v1'), NEW);
  assert.equal((await tree.read('a.html')).bytes.toString(), 'v1');
  assert.equal(reads, 1, 'the twin: a read that meets no change reads the file once');
  interfere = true;
  const got = await tree.read('a.html');
  assert.equal(interfere, false, 'the edit landed inside the read');
  assert.deepEqual([got.bytes.toString(), got.version], ['by hand', blob(h.repo, 'by hand')]);
  await tree.close();
});

test('a client that read before an outside edit has its save refused, reads the edit and its version, finds it in changes, and then saves', async (t) => {
  const h = tempHoard(t);
  const { client } = await startServer(t, h);
  await client.put('wiki/a.html', 'v1', { 'If-None-Match': '*' });
  const first = await client.get('wiki/a.html');
  const cursor = (await client.changes(0)).json.seq;
  edited(h);
  const save = await client.put('wiki/a.html', 'v2', { 'If-Match': String(first.headers.etag) });
  assert.deepEqual([save.status, save.json.code, save.json.version], [412, 'stale', blob(h.repo, 'by hand')]);
  const second = await client.get('wiki/a.html');
  assert.deepEqual([second.body.toString(), second.headers.etag], ['by hand', `"${blob(h.repo, 'by hand')}"`]);
  assert.deepEqual((await client.changes(cursor)).json.changes, [{ path: 'wiki/a.html', version: blob(h.repo, 'by hand') }]);
  assert.equal((await client.put('wiki/a.html', 'both', { 'If-Match': String(second.headers.etag) })).status, 200);
  assert.equal(onDisk(h, 'wiki/a.html'), 'both');
});

test('a look at the whole disk names what changed, came or went, leaves a temp file the server may be writing, and names a file it cannot read as unchanged', async (t) => {
  const h = tempHoard(t);
  let locked = '';
  const { lines, log } = captureLog();
  const readFile = async (file: string) => {
    if (path.basename(file) === locked) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    return readFileSync(file);
  };
  const tree = await openTree({ repo: h.repo, library: 'library', state: h.state, log, readFile });
  for (const name of ['same', 'edited', 'gone', 'held']) await tree.put(`wiki/${name}.html`, Buffer.from(name), NEW);
  assert.deepEqual(await tree.differing(), [], 'the baseline: nothing differs');
  const temp = at(h, `wiki/${TEMP_PREFIX}half`);
  writeFileSync(temp, 'half written');
  writeFileSync(at(h, 'wiki/edited.html'), 'by hand');
  writeFileSync(at(h, 'wiki/made.html'), 'by hand');
  rmSync(at(h, 'wiki/gone.html'));
  locked = 'held.html';
  const seq = tree.currentSeq();
  assert.deepEqual((await tree.differing()).sort(), ['wiki/edited.html', 'wiki/gone.html', 'wiki/made.html']);
  assert.ok(existsSync(temp));
  assert.ok(lines.some((l) => l.level === 'warn' && l.path === 'wiki/held.html'), 'the file it could not read is logged');
  assert.equal(tree.currentSeq(), seq, 'looking raises nothing by itself');
  await tree.close();
});

test('a read of a path the tree holds none for looks at the disk before it answers 404', async (t) => {
  const { h, tree, seq, since } = await changedOutside(t, (r) => writeFileSync(at(r, 'wiki/b.html'), 'made by hand'));
  await refused(tree.read('wiki/never.html'), 'not_found', 404);
  assert.equal(tree.currentSeq(), seq);
  assert.equal((await tree.read('wiki/b.html')).bytes.toString(), 'made by hand');
  assert.deepEqual(since(), [{ path: 'wiki/b.html', version: blob(h.repo, 'made by hand') }]);
  await tree.close();
});

test('a save or a move is refused when another program changes the file after the server looked at it and before it is replaced', async (t) => {
  const acts = {
    save: (tree: Awaited<ReturnType<typeof openTree>>, v: string) => tree.put('wiki/a.html', Buffer.from('v2'), { ifMatch: v }),
    move: (tree: Awaited<ReturnType<typeof openTree>>, v: string) => tree.move('wiki/a.html', 'wiki/b.html', v),
  };
  for (const [name, act] of Object.entries(acts)) {
    const h = tempHoard(t);
    const armed = { on: false };
    const readFile = async (file: string) => {
      const bytes = readFileSync(file);
      if (armed.on && file.endsWith('a.html')) { armed.on = false; edited(h); }
      return bytes;
    };
    const { tree } = await openTestTree(h, captureLog(), { readFile });
    const { version: v1 } = await tree.put('wiki/a.html', Buffer.from('v1'), NEW);
    armed.on = true;
    const err = await refused(act(tree, v1), 'stale', 412);
    assert.deepEqual([armed.on, err.extra.version], [false, blob(h.repo, 'by hand')], name);
    assert.deepEqual([readdirSync(at(h, 'wiki')), onDisk(h, 'wiki/a.html')], [['a.html'], 'by hand'], name);
    await tree.close();
  }
});

/** A tree whose renames onto the library fail with EBUSY while `hold.busy` lasts, as Windows does for a file another program has open. */
async function lockable(t: Parameters<typeof tempHoard>[0]) {
  const h = tempHoard(t);
  const hold = { busy: 0, during: () => {}, tries: 0 };
  const rename: NonNullable<TreeOptions['rename']> = async (from, to) => {
    hold.tries += 1;
    if (hold.busy > 0) { hold.busy -= 1; hold.during(); throw Object.assign(new Error('locked'), { code: 'EBUSY' }); }
    renameSync(from, to);
  };
  const tree = await openTree({ repo: h.repo, library: 'library', state: h.state, log: captureLog().log, rename });
  const { version: v1 } = await tree.put('wiki/a.html', Buffer.from('v1'), NEW);
  hold.tries = 0;
  return { h, tree, v1, hold };
}

test('a save or a move that waits for another program to let go of the file is refused if that program saved it meanwhile, and lands if it did not', async (t) => {
  const { h, tree, v1, hold } = await lockable(t);
  hold.during = () => edited(h);
  hold.busy = 2;
  assert.equal((await refused(tree.put('wiki/a.html', Buffer.from('v2'), { ifMatch: v1 }), 'stale', 412)).extra.version, blob(h.repo, 'by hand'));
  assert.equal(hold.tries, 1, 'the lock was met, and the change stopped the save before a second try');
  assert.deepEqual([onDisk(h, 'wiki/a.html'), readdirSync(at(h, 'wiki'))], ['by hand', ['a.html']]);

  // The program saves only as it refuses the second try, so a look before that try alone would miss it.
  let refusals = 0;
  hold.during = () => { if ((refusals += 1) === 2) writeFileSync(at(h, 'wiki/a.html'), 'by hand, later'); };
  hold.busy = 3;
  hold.tries = 0;
  assert.equal((await refused(tree.put('wiki/a.html', Buffer.from('v2'), { ifMatch: tree.version('wiki/a.html')! }), 'stale', 412)).extra.version, blob(h.repo, 'by hand, later'));
  assert.deepEqual([refusals, hold.tries, onDisk(h, 'wiki/a.html')], [2, 2, 'by hand, later']);

  const hand = tree.version('wiki/a.html')!;
  hold.during = () => writeFileSync(at(h, 'wiki/a.html'), 'by hand again');
  hold.busy = 1;
  await refused(tree.move('wiki/a.html', 'wiki/b.html', hand), 'stale', 412);
  hold.during = () => writeFileSync(at(h, 'wiki/b.html'), 'made by hand');
  hold.busy = 1;
  await refused(tree.move('wiki/a.html', 'wiki/b.html', tree.version('wiki/a.html')!), 'exists', 409);
  assert.deepEqual([onDisk(h, 'wiki/a.html'), onDisk(h, 'wiki/b.html')], ['by hand again', 'made by hand']);

  hold.during = () => {};
  hold.busy = 3;
  hold.tries = 0;
  await tree.put('wiki/a.html', Buffer.from('v2'), { ifMatch: tree.version('wiki/a.html')! });
  hold.busy = 1;
  await tree.move('wiki/a.html', 'wiki/c.html', tree.version('wiki/a.html')!);
  assert.equal(hold.tries, 6);
  assert.equal(onDisk(h, 'wiki/c.html'), 'v2');
  await tree.close();
});

test('a write to a file that cannot be read fails and changes nothing, save where a short wait frees it', async (t) => {
  const h = tempHoard(t);
  const fault = { code: '', times: 0 };
  const readFile = async (file: string) => {
    if (fault.times > 0) { fault.times -= 1; throw Object.assign(new Error(`${fault.code}: no read`), { code: fault.code }); }
    return readFileSync(file);
  };
  const tree = await openTree({ repo: h.repo, library: 'library', state: h.state, log: captureLog().log, readFile });
  const { version: v1, seq } = await tree.put('a.html', Buffer.from('v1'), NEW);
  for (const act of [() => tree.put('a.html', Buffer.from('v2'), { ifMatch: v1 }), () => tree.remove('a.html', v1), () => tree.move('a.html', 'b.html', v1)]) {
    Object.assign(fault, { code: 'EACCES', times: 1 });
    await assert.rejects(act(), /EACCES/);
    assert.equal(fault.times, 0, 'the read was tried');
    assert.deepEqual([onDisk(h, 'a.html'), tree.currentSeq()], ['v1', seq]);
  }
  Object.assign(fault, { code: 'EBUSY', times: 2 });
  await tree.put('a.html', Buffer.from('v2'), { ifMatch: v1 });
  assert.equal(onDisk(h, 'a.html'), 'v2');
  await tree.close();
});

test('a difference that is a git command\'s conflict markers, left while the write looked at the disk, is refused as held and never raised', async (t) => {
  const h = tempHoard(t);
  let stopped = false;
  let merge = () => {};
  const tree = await openTree({
    repo: h.repo, library: 'library', state: h.state, log: captureLog().log,
    hold: () => (stopped ? new ApiError('rebase_in_progress', 503, 'a merge is in progress') : null),
    readFile: async (file) => { merge(); return readFileSync(file); },
  });
  const { version: v1, seq } = await tree.put('a.html', Buffer.from('v1'), NEW);
  merge = () => { stopped = true; writeFileSync(at(h, 'a.html'), '<<<<<<< ours'); };
  await refused(tree.put('a.html', Buffer.from('v2'), { ifMatch: v1 }), 'rebase_in_progress', 503);
  assert.equal(onDisk(h, 'a.html'), '<<<<<<< ours', 'the markers came while the write looked');
  assert.deepEqual([tree.currentSeq(), tree.version('a.html')], [seq, v1]);
  await tree.close();
});
