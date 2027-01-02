// Rule Sync-Keeps-To-The-List: what the sync writes or tells while it brings in the remote's
// commit keeps to what the server serves. No copy in Conflicts/ comes from a file that is not
// served, and no clash or change in one stops the served ones, unless the pull would write over
// words that nobody committed. No file is written, read or deleted beyond a link, and a device is
// told only the number of files that are not served. Each check has its twin on a served file, or
// with no link.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { PULL_MARKER } from '../../../server/history.ts';
import { GitError } from '../../../server/history/runner.ts';
import { NOTICE } from '../../../server/waiting-copies.ts';
import { git, longAgo, pushFrom } from './history-support.ts';
import { refused } from './hoard.ts';
import { by, clash, clone, files, head, LINES, logged, below, SECRET, seedAll, text, type Clone, type Lib } from './clone.ts';
import { write } from './vault.ts';

for (const mode of ['a list', 'a library folder'] as const) {
  test(`with ${mode}, a clash in a served page is settled, its other version is in Conflicts/ and every device hears of both`, async (t) => {
    const { h, at, open } = clone(t, mode);
    const l = await open();
    const { seq } = await l.tree.state();
    clash(h, `${at}lore/a.html`);
    const status = await l.sync.runOnce();
    assert.equal(status.state, 'ok', status.message);
    const [copy, ...more] = files(h, `${at}Conflicts`);
    assert.deepEqual([more, text(h, `${at}lore/a.html`), text(h, `${at}Conflicts/${copy}`)], [[], by('server'), by(SECRET)]);
    assert.deepEqual(l.tree.changes(seq, 500).changes.map((c) => c.path).sort(), [`Conflicts/${copy}`, 'lore/a.html']);
    assert.equal((await l.tree.read(`Conflicts/${copy}`)).bytes.toString(), by(SECRET));
  });

  test(`with ${mode}, a pull that would write below a link writes nothing and names the link, until the link is gone`, async (t) => {
    const { h, at, open } = clone(t, mode);
    const l = await open();
    for (const [folder, bring] of [
      ['Conflicts', () => clash(h, `${at}lore/a.html`)],
      ['lore/new', () => pushFrom(h.other, { [`${at}lore/new/b.html`]: SECRET })],
    ] as const) {
      const link = path.join(h.repo, at, folder);
      symlinkSync(path.join(h.repo, '_deprecated'), link, 'junction');
      bring();
      const before = [head(h.remote, 'main'), below(h, '_deprecated')];
      const status = await l.sync.runOnce();
      // Where git keeps the link, the server has committed it by now, and it clashes with the folder.
      assert.match(`${status.state}: ${status.message}`, new RegExp(folder === 'Conflicts' ? `^error: a link .*: ${at}Conflicts$` : `^(error: a link .*: ${at}lore/new$|conflict: .*${at}lore/new)`));
      assert.deepEqual([head(h.remote, 'main'), below(h, '_deprecated')], before);
      assert.equal(existsSync(path.join(h.state, PULL_MARKER)), false, 'no move was begun');
      rmSync(link);
      const again = await l.sync.runOnce();
      assert.equal(again.state, 'ok', again.message);
      assert.equal(files(h, `${at}${folder}`).length, 1, 'the twin: with no link there it is written');
      assert.deepEqual(below(h, '_deprecated'), before[1]);
    }
  });
}

/** Where the other version of an unserved file is saved, below the clone's top. */
const ASIDE = '_conflicts';

/** No device is told of an unserved clash but by number, and none can ask for either version. */
async function assertKeptFromDevices(l: Lib, since: number, names: readonly string[]): Promise<void> {
  const said = JSON.stringify([l.tree.changes(since, 500), await l.tree.state(), l.sync.status()]);
  for (const name of names) {
    assert.ok(!said.includes(path.posix.basename(name)), `${name} in ${said}`);
    await refused(l.tree.read(name), 'not_served', 403);
  }
  assert.ok(!said.includes(SECRET) && !said.includes(ASIDE), said);
}

for (const [what, file] of [
  ['a file that is not on the list', '_meta/tool.py'],
  ['the marks of a page that is not on the list', '.neo/marks/_deprecated/old.json'],
  ['the details of a page that is not on the list', '.neo/pages/_deprecated/old.json'],
] as const) {
  test(`a clash in ${what} holds nothing up: both versions are kept whole where no device gets them, and listed pages go both ways`, async (t) => {
    const { h, open } = clone(t, 'a list', { [file]: LINES, 'lore/b.html': LINES });
    const l = await open();
    const { seq } = await l.tree.state();
    clash(h, file);
    pushFrom(h.other, { 'lore/b.html': by('laptop') });
    await l.tree.put('lore/a.html', Buffer.from(by('phone')), { ifMatch: l.tree.version('lore/a.html')!, device: 'phone' });
    const status = await l.sync.runOnce();
    assert.equal(status.state, 'ok', status.message);
    assert.match(status.message, /1 file the server does not serve clashed .*, named in its log/);
    const [copy, ...more] = files(h, ASIDE);
    assert.deepEqual([more, text(h, file), text(h, `${ASIDE}/${copy}`)], [[], by('server'), by(SECRET)]);
    // Only its first characters are the file's: nothing takes it for a page, a script or a line of a log.
    assert.match(copy, /^.*\/[^/]+ \(from GitHub [0-9a-f]{7}\)\.clash$/);
    assert.ok(copy.startsWith(file));
    assert.deepEqual([text(h, 'lore/b.html'), git(h.remote, 'show', 'main:lore/a.html')], [by('laptop'), by('phone')], 'listed pages arrived and went out');
    assert.equal(git(h.remote, 'show', `main:${ASIDE}/${copy}`), by(SECRET), 'the other version is on GitHub too');
    assert.deepEqual([files(h, 'Conflicts'), git(h.repo, 'status', '--porcelain')], [[path.basename(NOTICE)], '']);
    await assertKeptFromDevices(l, seq, [file, `${ASIDE}/${copy}`]);
    const said = logged(l, 'sync.clash_settled');
    assert.ok(said.includes(file) && said.includes(copy), said);
  });
}

test('with a library folder, a clash outside it is settled the same way', async (t) => {
  const { h, open } = clone(t, 'a library folder');
  const l = await open();
  const { seq } = await l.tree.state();
  clash(h, 'README.md');
  clash(h, 'library/lore/a.html');
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);
  const [copy] = files(h, ASIDE);
  assert.deepEqual([text(h, 'README.md'), text(h, `${ASIDE}/${copy}`), files(h, 'library/Conflicts').filter((p) => p !== path.basename(NOTICE)).length], [by('server'), by(SECRET), 1], 'the page beside it has its copy in Conflicts/');
  assert.ok(!JSON.stringify([l.tree.changes(seq, 500), l.sync.status()]).includes('README'));
});

test('the copy of a program that clashed is no program, and the file in its place still is one', async (t) => {
  const { h, open } = clone(t, 'a list');
  git(h.other, 'update-index', '--chmod=+x', '_meta/tool.py');
  git(h.other, 'commit', '-q', '-m', 'a program');
  git(h.other, 'push', '-q', 'origin', 'main');
  git(h.other, 'checkout', '-f', '-q', 'main');
  git(h.repo, 'pull', '-q', 'origin', 'main');
  const l = await open();
  clash(h, '_meta/tool.py');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.deepEqual(git(h.repo, 'ls-tree', '-r', 'HEAD', '_meta/tool.py', ASIDE).trim().split('\n').map((line) => line.split(' ')[0]).sort(), ['100644', '100755']);
});

test('an unserved file that clashes again and again keeps every version there was', async (t) => {
  const { h, open } = clone(t, 'a list');
  const l = await open();
  for (const n of [1, 2, 3]) {
    write(h.repo, '_meta/tool.py', `server ${n}`);
    git(h.repo, 'commit', '-q', '-m', 'by hand', '--', '_meta/tool.py');
    pushFrom(h.other, { '_meta/tool.py': `laptop ${n}` });
    const status = await l.sync.runOnce();
    assert.equal(status.state, 'ok', status.message);
    assert.equal(text(h, '_meta/tool.py'), `server ${n}`);
    assert.deepEqual(files(h, ASIDE).map((p) => text(h, `${ASIDE}/${p}`)).sort(), Array.from({ length: n }, (_, i) => `laptop ${i + 1}`));
  }
});

/** Clashes of unserved files that git cannot put into one file. Each gives what the server's side does, what the other does, and the words that must be left on disk. */
const ODD: Record<string, { server(at: string): void; laptop(at: string): void; kept: string[] }> = {
  'two different renames of one file, changed on both sides': {
    server: (at) => { renameSync(path.join(at, '_meta/long.md'), path.join(at, '_meta/one.md')); write(at, '_meta/one.md', by('server')); },
    laptop: (at) => { renameSync(path.join(at, '_meta/long.md'), path.join(at, '_meta/two.md')); write(at, '_meta/two.md', by(SECRET)); },
    kept: [by('server'), by(SECRET)],
  },
  'a rename on one side and a change on the other': {
    server: (at) => { renameSync(path.join(at, '_meta/long.md'), path.join(at, '_meta/one.md')); write(at, '_meta/one.md', by('server')); },
    laptop: (at) => write(at, '_meta/long.md', by(SECRET)),
    kept: [by('server'), by(SECRET)],
  },
  'a file against a folder': {
    server: (at) => write(at, '_meta/long.md', by('server')),
    laptop: (at) => { rmSync(path.join(at, '_meta/long.md')); write(at, '_meta/long.md/in.md', SECRET); },
    kept: [by('server'), SECRET],
  },
  'a change on one side and a delete on the other': {
    server: (at) => rmSync(path.join(at, '_meta/long.md')),
    laptop: (at) => write(at, '_meta/long.md', by(SECRET)),
    kept: [by(SECRET)],
  },
};
for (const [kind, { server, laptop, kept }] of Object.entries(ODD)) {
  test(`${kind}, in an unserved folder, holds nothing up and loses no words`, async (t) => {
    const { h, open } = clone(t, 'a list', { '_meta/long.md': LINES });
    const l = await open();
    server(h.repo);
    seedAll(h.repo);
    laptop(h.other);
    seedAll(h.other);
    pushFrom(h.other, { 'lore/new.html': 'from the laptop' });
    const status = await l.sync.runOnce();
    assert.equal(status.state, 'ok', status.message);
    const words = ['_meta', ASIDE].flatMap((dir) => below(h, dir).filter((p) => statSync(path.join(h.repo, dir, p)).isFile()).map((p) => text(h, `${dir}/${p}`)));
    for (const each of kept) assert.ok(words.includes(each), `${JSON.stringify(each)} is in no file of ${JSON.stringify(words)}`);
    assert.ok(words.every((each) => !/^(<{7}|>{7})/m.test(each)), 'and no file holds a marker');
    assert.deepEqual([text(h, 'lore/new.html'), git(h.repo, 'status', '--porcelain'), head(h.remote, 'main')], ['from the laptop', '', head(h.repo)]);
  });
}

test('an unserved clash is settled in a clone reached by a link, and one whose copy would go beyond a link writes nothing there', async (t) => {
  const { h, open } = clone(t, 'a list');
  const real = h.repo;
  h.repo = path.join(h.root, 'by-link');
  symlinkSync(real, h.repo, 'junction');
  const l = await open();
  clash(h, '_meta/tool.py');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(files(h, ASIDE).length, 1);

  rmSync(path.join(h.repo, ASIDE), { recursive: true });
  git(h.repo, 'commit', '-q', '-a', '-m', 'read and done with');
  mkdirSync(path.join(h.root, 'elsewhere'));
  symlinkSync(path.join(h.root, 'elsewhere'), path.join(h.repo, ASIDE), 'junction');
  clash(h, '.claude/x');
  const status = await l.sync.runOnce();
  assert.match(status.message, /a link is in the way .*1 file the server does not serve/);
  assert.match(logged(l, 'sync.failed'), new RegExp(ASIDE));
  assert.deepEqual(readdirSync(path.join(h.root, 'elsewhere')), []);
  rmSync(path.join(h.repo, ASIDE));
  assert.equal((await l.sync.runOnce()).state, 'ok', 'the twin: with the link gone');
  assert.equal(files(h, ASIDE).length, 1);
});

// Elsewhere git sees a folder's place taken by a link as its files deleted, which holds a pull up already.
test('an unserved clash is settled though a junction has its folder\'s place, and the file beyond it is left as it is', { skip: process.platform !== 'win32' }, async (t) => {
  const { h, open } = clone(t, 'a list');
  const l = await open();
  clash(h, '_meta/tool.py');
  renameSync(path.join(h.repo, '_meta'), path.join(h.root, 'meta-elsewhere'));
  symlinkSync(path.join(h.root, 'meta-elsewhere'), path.join(h.repo, '_meta'), 'junction');
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);
  assert.deepEqual([files(h, ASIDE).length, text(h, '_meta/tool.py')], [1, by('server')]);
});

/** Another machine moves a page to an unserved folder, with `words` in it. */
function movedAway(h: Clone, words: string): void {
  mkdirSync(path.join(h.other, '_deprecated'), { recursive: true });
  pushFrom(h.other, { 'lore/a.html': null, '_deprecated/a.html': words });
}

test('a page typed into on a device, and moved out of the served folders with the same line changed elsewhere, stays on the devices in Conflicts/ as they had it', async (t) => {
  const { h, open } = clone(t, 'a list');
  // a page that stays where it is, and comes to hold the same words
  pushFrom(h.other, { 'inbox/same.html': by('phone') });
  const l = await open();
  assert.equal((await l.sync.runOnce()).state, 'ok', 'the baseline');
  const { seq } = await l.tree.state();
  await l.tree.put('lore/a.html', Buffer.from(by('phone')), { ifMatch: l.tree.version('lore/a.html')!, device: 'phone' });
  movedAway(h, by(SECRET));
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);
  assert.match(status.message, /1 page was moved out of the served folders on GitHub .* it is in Conflicts\/ as it was here/);
  const [copy, ...more] = files(h, 'Conflicts');
  assert.match(copy, /^lore\/a \(moved on GitHub [0-9a-f]{7}\)\.html$/);
  assert.deepEqual([more, (await l.tree.read(`Conflicts/${copy}`)).bytes.toString()], [[], by('phone')]);
  assert.deepEqual([text(h, '_deprecated/a.html'), files(h, ASIDE)], [by(SECRET), []], 'the one who moved it finds it as they left it');
  assert.ok(l.tree.changes(seq, 500).changes.some((c) => c.path === `Conflicts/${copy}`));
  assert.ok(!JSON.stringify([l.tree.changes(seq, 500), l.sync.status()]).includes(SECRET));
  await refused(l.tree.read('_deprecated/a.html'), 'not_served', 403);
});

// A pull may take away a link that git keeps, so the merge itself must not put a folder in its place.
const save = (l: Lib, rel: string, words: string) => l.tree.put(rel, Buffer.from(words), { ifMatch: l.tree.version(rel)!, device: 'phone' });
const COPIES: [kind: string, folder: string, both: (h: Clone, l: Lib) => unknown][] = [
  ['of an unserved file', ASIDE, (h) => clash(h, '_meta/tool.py')],
  ['of a page moved out', 'Conflicts', async (h, l) => { await save(l, 'lore/a.html', by('phone')); movedAway(h, by(SECRET)); }],
  ['of a page renamed on both sides', 'Conflicts', async (h, l) => {
    await l.tree.move('lore/a.html', 'lore/here.html', l.tree.version('lore/a.html')!, 'phone');
    await save(l, 'lore/here.html', by('phone'));
    pushFrom(h.other, { 'lore/a.html': null, 'lore/there.html': by('laptop') });
  }],
  ['of a page renamed here and moved out there', 'Conflicts', async (h, l) => {
    await l.tree.move('lore/a.html', 'lore/here.html', l.tree.version('lore/a.html')!, 'phone');
    await save(l, 'lore/here.html', by('phone'));
    movedAway(h, by(SECRET));
  }],
];
for (const [kind, folder, both] of COPIES) {
  test(`a copy ${kind} that would go into ${folder}/ stops the pull while git keeps a link there, and the link stays`, { skip: process.platform === 'win32' }, async (t) => {
    const { h, open } = clone(t, 'a list');
    mkdirSync(path.join(h.root, 'elsewhere'));
    symlinkSync(path.join(h.root, 'elsewhere'), path.join(h.repo, folder));
    seedAll(h.repo);
    const l = await open();
    assert.equal((await l.sync.runOnce()).state, 'ok', 'the baseline');
    await both(h, l);
    const status = await l.sync.runOnce();
    assert.match(status.message, /a link is in the way/);
    assert.match(git(h.repo, 'ls-tree', 'HEAD', folder), /^120000 /);
    assert.deepEqual([lstatSync(path.join(h.repo, folder)).isSymbolicLink(), readdirSync(path.join(h.root, 'elsewhere'))], [true, []]);
  });
}

test('a page deleted on a device and moved out of the served folders elsewhere is settled without a copy', async (t) => {
  const { h, open } = clone(t, 'a list');
  const l = await open();
  await l.tree.remove('lore/a.html', l.tree.version('lore/a.html')!, 'phone');
  movedAway(h, LINES);
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);
  assert.deepEqual([files(h, 'Conflicts'), files(h, ASIDE), files(h, 'lore'), text(h, '_deprecated/a.html')], [[], [], [], LINES]);
});

const status = (h: Clone) => git(h.repo, 'status', '--porcelain', '--untracked-files=no').split('\n').filter(Boolean).sort();
for (const mode of ['a list', 'a library folder'] as const) {
  test(`with ${mode}, a change to an unserved file that nobody committed stops only a pull that touches the file, and is never touched itself`, async (t) => {
    const { h, at, open } = clone(t, mode);
    pushFrom(h.other, { '_tasks/changed.md': LINES, '_tasks/staged.md': LINES, '_tasks/gone.md': LINES });
    git(h.repo, 'pull', '-q', 'origin', 'main');
    const l = await open();
    write(h.repo, '_tasks/changed.md', 'by hand');
    write(h.repo, '_tasks/staged.md', 'by hand, staged');
    git(h.repo, 'add', '_tasks/staged.md');
    rmSync(path.join(h.repo, '_tasks/gone.md'));
    const mine = status(h);
    assert.deepEqual(mine, [' D _tasks/gone.md', ' M _tasks/changed.md', 'M  _tasks/staged.md'], 'the baseline');

    // A pull alone, a push alone, and a merge of both sides that clashes.
    pushFrom(h.other, { [`${at}lore/new.html`]: 'new', '_meta/tool.py': 'print(2)' });
    const say = async () => { const s = await l.sync.runOnce(); return [s.state, status(h), head(h.remote, 'main') === head(h.repo)]; };
    assert.deepEqual(await say(), ['ok', mine, true]);
    assert.equal(text(h, `${at}lore/new.html`), 'new');
    const save = (words: string) => l.tree.put('lore/a.html', Buffer.from(words), { ifMatch: l.tree.version('lore/a.html')!, device: 'phone' });
    await save(by('phone'));
    assert.deepEqual(await say(), ['ok', mine, true]);
    await save(by('phone again'));
    pushFrom(h.other, { [`${at}lore/a.html`]: by('laptop') });
    assert.deepEqual(await say(), ['ok', mine, true]);
    assert.equal(files(h, `${at}Conflicts`).length, 1);

    for (const file of ['_tasks/changed.md', '_tasks/staged.md', '_tasks/gone.md']) {
      const from = head(h.repo);
      pushFrom(h.other, { [file]: `${LINES}${SECRET}` });
      const stopped = await l.sync.runOnce();
      assert.equal(stopped.state, 'error', stopped.message);
      assert.match(stopped.message, /uncommitted changes.*1 file the server does not serve, named in its log/);
      assert.ok(logged(l, 'sync.failed').includes(file));
      assert.deepEqual([status(h), head(h.repo), existsSync(path.join(h.state, PULL_MARKER))], [mine, from, false], file);
      pushFrom(h.other, { [file]: LINES });
      assert.deepEqual(await say(), ['ok', mine, true], 'the twin: the pull leaves the file as the clone has it');
    }
  });
}

test('a move that fails part way is undone without unstaging or changing what was changed by hand in an unserved file', async (t) => {
  const { h, open } = clone(t, 'a list', { 'lore/b.html': LINES });
  const l = await open();
  write(h.repo, '_meta/tool.py', 'by hand, staged');
  git(h.repo, 'add', '_meta/tool.py');
  write(h.repo, 'secret.txt', 'by hand');
  const [mine, from] = [status(h), head(h.repo)];
  pushFrom(h.other, { 'lore/a.html': by('laptop'), 'lore/new.html': 'new' });
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = async (cwd, args, options) => {
    if (args[0] !== 'merge') return run(cwd, args, options);
    // Git got as far as the files and the index, and not as far as HEAD.
    git(h.repo, 'read-tree', '-u', '-m', from, 'FETCH_HEAD');
    throw new GitError('exit', args, { exitCode: 1, stderr: 'stopped' });
  };
  assert.equal((await l.sync.runOnce()).state, 'error');
  assert.ok(logged(l, 'recovery.put_back'), 'the baseline: it was undone');
  assert.deepEqual([status(h), head(h.repo), text(h, 'lore/a.html'), existsSync(path.join(h.repo, 'lore/new.html'))], [mine, from, LINES, false]);
  l.history.git.run = run;
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.deepEqual([status(h), text(h, 'lore/a.html')], [mine, by('laptop')]);
});

test('during a merge by hand a device is told so, without where the clone lies, and the sync goes on once it is committed', async (t) => {
  const { h, open } = clone(t, 'a list');
  const l = await open();
  clash(h, '_meta/tool.py');
  git(h.repo, 'fetch', '-q', 'origin');
  assert.throws(() => git(h.repo, 'merge', '-q', 'origin/main'), 'the baseline: git stops on the clash');
  const during = await l.sync.runOnce();
  assert.equal(during.state, 'error');
  assert.match(during.message, /a merge is in progress in the clone/i);
  assert.ok(!during.message.includes(path.basename(h.root)), during.message);
  write(h.repo, '_meta/tool.py', 'both');
  git(h.repo, 'commit', '-q', '-a', '-m', 'merged by hand');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(git(h.remote, 'show', 'main:_meta/tool.py'), 'both');
});

test('the marks of a page on the list are settled like the page, with their other version in Conflicts/', async (t) => {
  const { h, open } = clone(t, 'a list', { '.neo/marks/lore/a.json': '{"a":1}' });
  const l = await open();
  write(h.repo, '.neo/marks/lore/a.json', '{"a":2}');
  git(h.repo, 'commit', '-q', '-m', 'by hand', '--', '.neo/marks/lore/a.json');
  pushFrom(h.other, { '.neo/marks/lore/a.json': '{"a":3}' });
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);
  assert.deepEqual([files(h, 'Conflicts').length, text(h, '.neo/marks/lore/a.json')], [1, '{"a":2}']);
});

test('a link in an unserved folder stops a pull too, and a device is told only that there is one; a link that git keeps does not', async (t) => {
  const { h, open } = clone(t, 'a list');
  for (const at of [h.repo, h.other]) git(at, 'config', 'core.symlinks', 'true');
  symlinkSync('../lore', path.join(h.other, '_meta/kept'));
  pushFrom(h.other, { '_meta/more.py': '1' });
  git(h.repo, 'pull', '-q', 'origin', 'main');
  const l = await open();
  symlinkSync(path.join(h.repo, 'lore'), path.join(h.repo, '_meta/mine'), 'junction');
  pushFrom(h.other, { '_meta/mine/a.html': SECRET });
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'error');
  assert.match(status.message, /a link .*1 file the server does not serve/);
  assert.doesNotMatch(status.message, /mine/);
  assert.match(logged(l, 'sync.failed'), /_meta\/mine/);
  assert.equal(text(h, 'lore/a.html'), LINES);
  rmSync(path.join(h.repo, '_meta/mine'));
  rmSync(path.join(h.other, '_meta/kept'));
  pushFrom(h.other, { '_meta/kept/a.html': 'a folder now' });
  const again = await l.sync.runOnce();
  assert.equal(again.state, 'ok', again.message);
  assert.deepEqual([text(h, '_meta/kept/a.html'), text(h, 'lore/a.html')], ['a folder now', LINES], 'git takes its own link away and writes beside nothing');
});

/** A server killed half way through a move that adds, changes and deletes pages, with the marker as the step wrote it. */
async function killed(t: TestContext): Promise<{ h: Clone; open(): Promise<Lib> }> {
  const { h, open } = clone(t, 'a list', { 'lore/sub/changed.html': LINES, 'lore/sub/plain.html': LINES });
  const l = await open();
  pushFrom(h.other, { 'lore/new/added.html': 'added by the laptop', 'lore/sub/changed.html': by('laptop') });
  const run = l.history.git.run.bind(l.history.git);
  let left = '';
  l.history.git.run = (cwd, args, options) => {
    if (args[0] !== 'merge') return run(cwd, args, options);
    left = readFileSync(path.join(h.state, PULL_MARKER), 'utf8');
    return Promise.reject(new Error('killed'));
  };
  await l.sync.runOnce();
  await l.close();
  assert.notEqual(left, '', 'the baseline: the move had begun');
  write(h.repo, 'lore/new/added.html', 'added by');
  write(h.repo, 'lore/sub/changed.html', by('laptop').slice(0, 9));
  writeFileSync(path.join(h.state, PULL_MARKER), left);
  return { h, open };
}

test('a move undone after a crash puts back and removes nothing beyond a link that came since, and does both where there is none', async (t) => {
  const twin = await killed(t);
  longAgo(twin.h);
  await (await twin.open()).close();
  assert.deepEqual([existsSync(path.join(twin.h.repo, 'lore/new')), text(twin.h, 'lore/sub/changed.html')], [false, LINES], 'the twin: undone');

  const { h, open } = await killed(t);
  // What the crash left is moved to folders no device sees, and links take their places.
  for (const [from, to] of [['lore/new', '_deprecated/new'], ['lore/sub', '_deprecated/sub']]) {
    renameSync(path.join(h.repo, from), path.join(h.repo, to));
    symlinkSync(path.join(h.repo, to), path.join(h.repo, from), 'junction');
  }
  longAgo(h);
  const l = await open();
  assert.deepEqual([text(h, '_deprecated/new/added.html'), text(h, '_deprecated/sub/changed.html')], ['added by', by('laptop').slice(0, 9)]);
  assert.match(logged(l, 'recovery.left'), /lore\/sub\/changed\.html/);
  assert.equal(existsSync(path.join(h.repo, 'lore/sub/plain.html')), true, 'the link is still there');
});

test('a file deleted by the pull is not removed beyond a link that took its folder\'s place in the same instant', async (t) => {
  const { h, open } = clone(t, 'a list', { 'lore/sub/gone.html': LINES, 'lore/sub/kept.html': LINES });
  const l = await open();
  mkdirSync(path.join(h.repo, '_deprecated/sub'));
  for (const name of ['gone.html', 'kept.html']) write(h.repo, `_deprecated/sub/${name}`, LINES);
  pushFrom(h.other, { 'lore/sub/gone.html': null });
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = async (cwd, args, options) => {
    const result = await run(cwd, args, options);
    if (args[0] !== 'merge') return result;
    rmSync(path.join(h.repo, 'lore/sub'), { recursive: true });
    symlinkSync(path.join(h.repo, '_deprecated/sub'), path.join(h.repo, 'lore/sub'), 'junction');
    return result;
  };
  await l.sync.runOnce();
  assert.deepEqual(files(h, '_deprecated/sub'), ['gone.html', 'kept.html']);
});

test('files a program holds open after their delete are told to a device by name where they are served, by number where not', async (t) => {
  const { h, open } = clone(t, 'a list');
  const l = await open();
  l.history.recovery.finish = async () => ['lore/a.html', '_meta/tool.py'];
  pushFrom(h.other, { 'lore/b.html': 'b' });
  const status = await l.sync.runOnce();
  assert.match(status.message, /held open by a program .*: lore\/a\.html, 1 file the server does not serve, named in its log$/);
  assert.match(logged(l, 'sync.failed'), /_meta\/tool\.py/);
});

test('files nobody added to git that are in the way of a pull stop it with a reason that counts them, and stay as they are', async (t) => {
  const { h, open } = clone(t, 'a list');
  const l = await open();
  write(h.repo, '_meta/new.py', 'mine');
  write(h.repo, '_tasks/new.md', 'mine');
  pushFrom(h.other, { '_meta/new.py': 'theirs', '_tasks/new.md': 'theirs' });
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'error');
  assert.match(status.message, /^files that git does not track are where the pull would put its own, so nothing is pulled until each is moved, deleted or committed by hand: 2 files the server does not serve, named in its log$/);
  assert.match(logged(l, 'sync.failed'), /_meta\/new\.py, _tasks\/new\.md/);
  assert.deepEqual([text(h, '_meta/new.py'), text(h, '_tasks/new.md')], ['mine', 'mine']);
  rmSync(path.join(h.repo, '_meta/new.py'));
  rmSync(path.join(h.repo, '_tasks/new.md'));
  assert.equal((await l.sync.runOnce()).state, 'ok', 'the twin: with nothing in the way');
});

test('a file in the way is told the same where git speaks another language', async (t) => {
  const { h, open } = clone(t, 'a list');
  const l = await open();
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = (cwd, args, options) => run(cwd, args, options).catch((err: unknown) => {
    if (!(err instanceof GitError) || options?.env?.LC_ALL === 'C') throw err;
    throw new GitError(err.kind, err.args, { exitCode: err.exitCode, stdout: err.stdout, stderr: err.stderr.replace(/^error: .*files.*:$/m, 'Fehler: Dateien im Weg:') });
  });
  write(h.repo, '_meta/new.py', 'mine');
  pushFrom(h.other, { '_meta/new.py': 'theirs' });
  assert.match((await l.sync.runOnce()).message, /^files that git does not track .*: 1 file the server does not serve, named in its log$/);
});

test('changes that nobody committed to files off the list are named in the log once, and again when there are others; a listed page never is', async (t) => {
  const { h, open } = clone(t, 'a list', { '.gitignore': '*.log\n', '_tasks/t.md': 'tracked' });
  write(h.repo, '_meta/tool.py', 'by hand');
  write(h.repo, '_tasks/loose.md', 'by hand');
  write(h.repo, '_tasks/run.log', 'ignored');
  write(h.repo, 'new-tool/a/b.py', 'by hand');
  write(h.repo, 'lore/new.html', 'by hand');
  const l = await open();
  const told = () => l.lines.filter((x) => x.msg.startsWith('sync.left_alone')).map((x) => [x.level, x.files, x.count]);
  await l.sync.runOnce();
  const first = ['warn', ['_meta/tool.py', '_tasks/loose.md', 'new-tool/'], 3];
  assert.deepEqual(told(), [first]);
  await l.sync.runOnce();
  assert.deepEqual(told(), [first], 'not again while they are the same');
  write(h.repo, '.claude/x', 'by hand');
  await l.sync.runOnce();
  assert.deepEqual(told(), [first, ['warn', ['.claude/x', '_meta/tool.py'], 2]]);
  assert.doesNotMatch(JSON.stringify(l.sync.status()), /tool|loose|claude/);
});

test('a clone with no such change gets no such line', async (t) => {
  const { open } = clone(t, 'a list');
  const l = await open();
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(logged(l, 'sync.left_alone'), '');
});

test('a git repository inside the clone, off the list, that each side points elsewhere is left to a person: nothing moves, and a device hears only that there is one', async (t) => {
  const { h, open } = clone(t, 'a list');
  const point = (at: string, to: string) => {
    git(at, 'update-index', '--add', '--cacheinfo', `160000,${to.repeat(40)},_meta/sub`);
    git(at, 'commit', '-q', '-m', 'by hand');
  };
  point(h.other, '1');
  git(h.other, 'push', '-q', 'origin', 'main');
  git(h.repo, 'pull', '-q', 'origin', 'main');
  const l = await open();
  assert.equal((await l.sync.runOnce()).state, 'ok', 'the baseline');
  point(h.repo, '2');
  point(h.other, '3');
  git(h.other, 'push', '-q', 'origin', 'main');
  const [from, pushed] = [head(h.repo), head(h.remote, 'main')];
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'conflict');
  assert.match(status.message, /both changed 1 file the server does not serve/);
  assert.doesNotMatch(status.message, /sub/);
  assert.match(logged(l, 'sync.conflict'), /_meta\/sub.*_meta\/sub is not an ordinary file/);
  assert.deepEqual([head(h.repo), head(h.remote, 'main'), files(h, ASIDE)], [from, pushed, []]);
});

test('a marker the server cannot read is told to a device without where it lies, and with that in the log', async (t) => {
  const { h, open } = clone(t, 'a list');
  const l = await open();
  writeFileSync(path.join(h.state, PULL_MARKER), '{');
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'rebase_in_progress');
  assert.match(status.message, /could not be undone \(.*its log names the file\); library reads and writes are refused/);
  assert.doesNotMatch(status.message, new RegExp(path.basename(h.root)));
  assert.match(logged(l, 'sync.stuck'), new RegExp(PULL_MARKER));
});

test('a clash that git tells of in a way the server does not know is left to a person: nothing moves', async (t) => {
  const { h, open } = clone(t, 'a list');
  const l = await open();
  assert.equal((await l.sync.runOnce()).state, 'ok', 'the baseline');
  const run = l.history.git.run.bind(l.history.git);
  let told = 0;
  l.history.git.run = (cwd, args, options) => run(cwd, args, options).catch((err: unknown) => {
    if (!(err instanceof GitError) || !args.includes('merge-tree')) throw err;
    told += 1;
    throw new GitError(err.kind, err.args, { exitCode: err.exitCode, stderr: err.stderr, stdout: `${err.stdout}a record of a later git\0` });
  });
  clash(h, '_meta/tool.py');
  const from = head(h.repo);
  const status = await l.sync.runOnce();
  assert.deepEqual([status.state, told, head(h.repo), files(h, ASIDE)], ['conflict', 1, from, []], status.message);
  assert.doesNotMatch(status.message, /tool/);
  l.history.git.run = run;
  assert.equal((await l.sync.runOnce()).state, 'ok', 'the twin: without that record');
  assert.equal(files(h, ASIDE).length, 1);
});
