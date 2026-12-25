// Rules: with a list of names (--folders), a page changed by hand in a listed place reaches
// every device and the history, and one in an unlisted place is neither read, named nor
// touched, however the disk spells it or whatever leads to it; and a pipe in a page's place
// is no page, and keeps nobody waiting.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, constants, existsSync, lstatSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders, noLinks, serveOnly } from '../../../server/folders.ts';
import { openTree, type Disk } from '../../../server/tree.ts';
import { commits, git, NEW, openWithHistory, pushFrom, syncHoard } from './history-support.ts';
import { captureLog, foldingDisk, openTestTree, refused, tempHoard, type Hoard } from './hoard.ts';
import { LIST, UNSERVED, vault, write } from './vault.ts';

type T = Parameters<typeof tempHoard>[0];
const read = (h: Hoard, rel: string) => readFileSync(path.join(h.repo, rel), 'utf8');

async function served(t: T, h: Hoard, disk: Disk = noLinks(h.repo)) {
  const { lines, log } = captureLog();
  const folders = listFolders(LIST);
  const tree = serveOnly(await openTree({ repo: h.repo, library: '', state: h.state, log, folders, disk }), folders, h.repo);
  t.after(() => tree.close());
  const seq = tree.currentSeq();
  return { tree, lines, since: () => tree.changes(seq, 500).changes.map((c) => [c.path, c.version === null ? 'gone' : 'held']) };
}

test('a page changed by hand in a listed place is on the feed, in the history and at the remote after a cycle; one in an unlisted place is in none and stays as it is', async (t) => {
  const h = { ...syncHoard(t), library: '' };
  pushFrom(h.other, { ...UNSERVED, 'INDEX.html': '<p>index</p>', 'inbox/a.html': '<p>a</p>', 'lore/b.html': '<p>b</p>' }, 'a vault');
  git(h.repo, 'pull', '-q', 'origin', 'main');
  const l = await openWithHistory(t, h, { folders: listFolders(LIST), syncSeconds: 300 });
  assert.equal((await l.sync.runOnce()).state, 'ok', 'the baseline');
  const { seq } = await l.tree.state();
  const unlisted = { '_meta/hand.html': 'by hand', '_meta/.neo-tmp-x': 'half', '.neo-tmp-top': 'half', 'stray.txt': 'by hand' };
  for (const [rel, text] of Object.entries({ ...unlisted, 'INDEX.html': '<p>by hand</p>', 'lore/new.html': '<p>new</p>' })) write(h.repo, rel, text);
  rmSync(path.join(h.repo, 'inbox/a.html'));
  const from = l.lines.length;

  assert.deepEqual(await l.tree.differing(), ['INDEX.html', 'lore/new.html', 'inbox/a.html'], 'the look itself passes over the rest');
  const synced = await l.sync.runOnce();
  assert.equal(synced.state, 'ok', synced.message);
  const hand = ['INDEX.html', 'inbox/a.html', 'lore/new.html'];
  assert.deepEqual(l.tree.changes(seq, 500).changes.map((c) => c.path).sort(), hand);
  assert.deepEqual(commits(h.remote)[0].files, hand);
  assert.equal((await l.tree.read('INDEX.html')).bytes.toString(), '<p>by hand</p>');
  for (const [rel, text] of Object.entries(unlisted)) assert.equal(read(h, rel), text, rel);
  assert.deepEqual(l.lines.slice(from).filter((line) => /_meta|stray|neo-tmp-(x|top)/.test(JSON.stringify(line))), []);

  // a tracked one stops the pull until its owner has dealt with it, and is still not touched
  write(h.repo, '_meta/tool.py', 'by hand');
  write(h.repo, 'lore/new.html', '<p>again</p>');
  assert.equal((await l.sync.runOnce()).state, 'error');
  assert.equal(read(h, '_meta/tool.py'), 'by hand');
  assert.deepEqual([commits(h.repo)[0].files, (await l.tree.read('lore/new.html')).bytes.toString()], [['lore/new.html'], '<p>again</p>'], 'the listed one is served and committed all the same');
});

test('on a disk that folds case, a listed name never leads to an unlisted folder spelt otherwise: nothing in it is raised, and no page is made over or into it', async (t) => {
  const h = vault(t);
  rmSync(path.join(h.repo, 'lore'), { recursive: true });
  const { tree, since } = await served(t, h, foldingDisk());
  // as a pull brings it, after the start has looked at the top
  write(h.repo, 'Lore/a.html', 'not served');
  await refused(tree.read('lore/a.html'), 'not_found', 404);
  const version = tree.version('inbox/a.html')!;
  for (const p of ['lore/a.html', 'lore/new.html']) {
    const err = await refused(tree.put(p, Buffer.from('mine'), NEW), 'case_clash', 409);
    assert.deepEqual([err.extra?.path, /Lore/.test(err.message)], [undefined, false], 'the unlisted name is not told');
    await refused(tree.move('inbox/a.html', p, version), 'case_clash', 409);
  }
  assert.deepEqual([since(), read(h, 'Lore/a.html'), readdirSync(h.repo).includes('lore')], [[], 'not served', false]);
  // the twin: a listed page spelt otherwise is raised and clashes by name
  write(h.repo, 'inbox/hand.html', 'by hand');
  assert.equal((await refused(tree.put('inbox/HAND.html', Buffer.from('mine'), NEW), 'case_clash', 409)).extra?.path, 'inbox/hand.html');
  assert.deepEqual(since(), [['inbox/hand.html', 'held']]);
});

test('of an edit\'s writes, one the list does not serve or a link now leads to does not stand, and only the second is told, as gone', { skip: process.platform === 'win32' }, async (t) => {
  const h = vault(t);
  write(h.repo, '_meta/a.html', '<p>a</p>');
  const { tree, since } = await served(t, h);
  const [a, b] = [tree.version('inbox/a.html')!, tree.version('lore/b.html')!];
  const writes = [['inbox/a.html', a], ['lore/b.html', b], ['secret.txt', null], ['_meta/a.html', a]] as const;
  assert.deepEqual(await tree.standing(writes), ['inbox/a.html', 'lore/b.html'], 'the baseline');
  rmSync(path.join(h.repo, 'inbox'), { recursive: true });
  // the same bytes through the link, so only the link tells
  symlinkSync('_meta', path.join(h.repo, 'inbox'));
  assert.deepEqual(await tree.standing(writes), ['lore/b.html']);
  assert.deepEqual(since(), [['inbox/a.html', 'gone']]);
});

for (const [what, open] of Object.entries({
  'a list': async (t: T) => { const h = vault(t); return { h, at: 'inbox/a.html', tree: (await served(t, h)).tree }; },
  'one folder': async (t: T) => {
    const h = tempHoard(t);
    write(h.repo, 'library/inbox/a.html', '<p>a</p>');
    const { tree } = await openTestTree(h);
    t.after(() => tree.close());
    return { h, at: 'library/inbox/a.html', tree };
  },
})) {
  test(`a pipe in the place of a page of ${what} is answered as no file, and a save made anew takes its place`, { skip: process.platform === 'win32', timeout: 60_000 }, async (t) => {
    const { h, at, tree } = await open(t);
    const pipe = path.join(h.repo, at);
    const version = tree.version('inbox/a.html')!;
    rmSync(pipe);
    execFileSync('mkfifo', [pipe]);
    // whoever reads a pipe waits for a writer: a wrong read ends here rather than never
    const free = setInterval(() => { if (lstatSync(pipe).isFIFO()) closeSync(openSync(pipe, constants.O_RDWR)); }, 5_000);
    t.after(() => clearInterval(free));
    const started = performance.now();
    assert.equal((await refused(tree.put('inbox/a.html', Buffer.from('mine'), { ifMatch: version }), 'stale', 412)).extra?.version, null);
    await refused(tree.read('inbox/a.html'), 'not_found', 404);
    assert.ok(performance.now() - started < 4_000, 'nothing waited on the pipe');
    await tree.put('inbox/a.html', Buffer.from('mine'), NEW);
    assert.equal(existsSync(pipe) && readFileSync(pipe, 'utf8'), 'mine');
  });
}
