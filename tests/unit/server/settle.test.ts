// Rule: after any clash the server can settle, the push goes out in the same cycle, every
// other file's changes have arrived, no file holds conflict markers, and both versions of
// each clashing file can be opened as ordinary files.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { toRepo } from '../../../server/history/pathspec.ts';
import { createGit, GitError } from '../../../server/history/runner.ts';
import { newLine } from '../../../server/history/vault-log.ts';
import { copyPath, settle } from '../../../server/settle.ts';
import { treeWriter } from '../../../server/writer.ts';
import { git, LIBRARIAN, NEW, openWithHistory, pushFrom, syncHoard } from './history-support.ts';
import { refused } from './hoard.ts';

type SyncHoard = ReturnType<typeof syncHoard>;
type Lib = Awaited<ReturnType<typeof openWithHistory>>;

const SYNC = { syncSeconds: 300 };
const LINES = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n';
const lib = (h: SyncHoard, rel: string) => path.join(h.repo, 'library', rel);
const onDisk = (h: SyncHoard, rel: string) => readFileSync(lib(h, rel), 'utf8');
const head = (repo: string, ref = 'HEAD') => git(repo, 'rev-parse', ref).trim();
const short = (h: SyncHoard, ref = 'main') => head(h.remote, ref).slice(0, 7);
const copies = (h: SyncHoard) => git(h.repo, 'ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', 'library/Conflicts').split('\0').filter(Boolean).map((p) => p.slice('library/'.length)).sort();
const settledLines = (l: Lib) => l.lines.filter((x) => x.msg.startsWith('sync.clash_settled'));

/** Puts files into the remote and the server's clone before the server opens. */
function seed(h: SyncHoard, files: Record<string, string>): void {
  pushFrom(h.other, files, 'more seed');
  git(h.repo, 'pull', '-q', 'origin', 'main');
}

/** A device's save, or its delete when `text` is null. */
async function save(l: Lib, rel: string, text: string | Buffer | null): Promise<void> {
  const version = l.tree.version(rel);
  if (text === null) await l.tree.remove(rel, version!, 'tablet');
  else await l.tree.put(rel, Buffer.from(text), { ...(version === null ? NEW : { ifMatch: version }), device: 'tablet' });
}

/** Every git command the sync runs from now on, as its arguments joined. */
function watch(l: Lib): string[] {
  const seen: string[] = [];
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = (cwd, args, options) => { seen.push(args.join(' ')); return run(cwd, args, options); };
  return seen;
}

/** The library is whole: HEAD is on the remote, the work tree matches it, and no file holds a marker line. */
function assertWhole(h: SyncHoard): void {
  assert.equal(head(h.remote, 'main'), head(h.repo), 'the remote holds the server\'s HEAD');
  assert.equal(git(h.repo, 'status', '--porcelain').trim(), '', 'nothing is left uncommitted');
  assert.deepEqual(markedFiles(h.repo), []);
}

function markedFiles(repo: string): string[] {
  return git(repo, 'ls-files', '-z').split('\0').filter(Boolean).filter((p) => lstatSync(path.join(repo, p)).isFile() && /^(<{7}|\|{7}|={7}|>{7})/m.test(readFileSync(path.join(repo, p), 'latin1')));
}

test('every kind of clash the server settles leaves the server\'s lines live, takes the rest, saves the other version whole, holds no marker, and is pushed in the same cycle', async (t) => {
  const h = syncHoard(t);
  const long = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
  seed(h, {
    'library/notes/Tides.html': LINES, 'library/notes/plain.html': LINES, 'library/notes/gone-there.html': LINES, 'library/notes/gone-here.html': LINES,
    'library/notes/old-name.html': long, 'library/notes/driver.lined': LINES, 'library/.neo/marks.json': '{\n"a": 1,\n"b": 1,\n"c": 1,\n"d": 1,\n"e": 1\n}\n',
    'library/book-a/chapters/c1.html': LINES, 'library/pic.png': '\0\x01 base',
    // A merge driver ignores -X, so it leaves markers where git's own merge would not.
    '.gitattributes': '*.lined merge=lined\n',
  });
  git(h.repo, 'config', 'merge.lined.driver', 'git merge-file %A %O %B');
  const l = await openWithHistory(t, h, SYNC);

  await save(l, 'notes/Tides.html', LINES.replace('two', 'two, server'));
  await save(l, 'notes/gone-there.html', LINES.replace('two', 'two, server'));
  await save(l, 'notes/gone-here.html', null);
  await save(l, 'notes/old-name.html', long.replace('line 3\n', 'line 3, server\n'));
  await save(l, 'notes/driver.lined', LINES.replace('two', 'two, server'));
  await save(l, 'notes/new.html', 'made here');
  await save(l, '.neo/marks.json', '{\n"a": 2,\n"b": 1,\n"c": 1,\n"d": 1,\n"e": 1\n}\n');
  await save(l, 'book-a/chapters/c1.html', LINES.replace('two', 'two, server'));
  await save(l, 'pic.png', '\0\x02 server');
  const theirs = {
    'notes/Tides.html': LINES.replace('two', 'two, laptop').replace('eight', 'eight, laptop'),
    'notes/driver.lined': LINES.replace('two', 'two, laptop'),
    'notes/new.html': 'made there',
    'notes/new-name.html': long.replace('line 3\n', 'line 3, laptop\n'),
    '.neo/marks.json': '{\n"a": 3,\n"b": 1,\n"c": 1,\n"d": 1,\n"e": 9\n}\n',
    'book-a/chapters/c1.html': LINES.replace('two', 'two, laptop'),
    'pic.png': '\0\x03 laptop',
  };
  pushFrom(h.other, {
    ...Object.fromEntries(Object.entries(theirs).map(([p, text]) => [`library/${p}`, text])),
    'library/notes/old-name.html': null, 'library/notes/gone-there.html': null,
    'library/notes/gone-here.html': LINES.replace('two', 'two, laptop'),
    'library/notes/plain.html': LINES.replace('two', 'two, laptop'), 'library/notes/fresh.html': 'fresh',
  });
  const remote = short(h);
  const seen = watch(l);

  const status = await l.sync.runOnce();
  assert.ok(seen.some((a) => a.includes('merge-tree')), 'the baseline: both sides had moved, so they were merged');
  assert.equal(status.state, 'ok', status.message);
  assertWhole(h);

  assert.equal(onDisk(h, 'notes/Tides.html'), LINES.replace('two', 'two, server').replace('eight', 'eight, laptop'), 'the clashing line is the server\'s, the other change is taken');
  assert.equal(onDisk(h, 'notes/driver.lined'), LINES.replace('two', 'two, server'));
  assert.equal(onDisk(h, 'notes/new.html'), 'made here');
  assert.equal(onDisk(h, 'notes/new-name.html'), long.replace('line 3\n', 'line 3, server\n'), 'an edit follows the other machine\'s rename');
  assert.equal(existsSync(lib(h, 'notes/old-name.html')), false);
  assert.equal(onDisk(h, '.neo/marks.json'), '{\n"a": 2,\n"b": 1,\n"c": 1,\n"d": 1,\n"e": 1\n}\n', 'a JSON file is the server\'s, whole');
  assert.equal(onDisk(h, 'pic.png'), '\0\x02 server');
  assert.equal(onDisk(h, 'notes/gone-there.html'), LINES.replace('two', 'two, server'), 'changed here, deleted there: kept');
  assert.equal(onDisk(h, 'notes/gone-here.html'), LINES.replace('two', 'two, laptop'), 'deleted here, changed there: kept');
  assert.equal(onDisk(h, 'notes/plain.html'), LINES.replace('two', 'two, laptop'), 'a file only the other machine changed arrives');
  assert.equal(onDisk(h, 'notes/fresh.html'), 'fresh');

  const named = (p: string) => { const ext = path.posix.extname(p); return `Conflicts/${p.slice(0, -ext.length)} (from GitHub ${remote})${ext}`; };
  assert.deepEqual(copies(h), Object.keys(theirs).map(named).sort(), 'one copy for each file changed on both sides, and none for a file deleted on one');
  for (const [p, text] of Object.entries(theirs)) assert.equal(onDisk(h, named(p)), text, `${p}: the other version, whole`);
  assert.ok(copies(h).includes(`Conflicts/notes/Tides (from GitHub ${remote}).html`), 'the name as the brief writes it');
});

/** One clashing file, saved on the server and pushed from the laptop. */
async function clash(h: SyncHoard, l: Lib, rel: string, word: string): Promise<void> {
  const base = existsSync(lib(h, rel)) ? onDisk(h, rel) : '';
  await save(l, rel, base.replace(/^two.*$/m, `two, server ${word}`));
  pushFrom(h.other, { [`library/${rel}`]: LINES.replace('two', `two, laptop ${word}`) }, `laptop ${word}`);
}

test('what a settled clash changed reaches the clients, copies included, and a save based on the version before the merge gets 412', async (t) => {
  const h = syncHoard(t);
  seed(h, { 'library/notes/a.html': LINES, 'library/notes/b.html': LINES, 'library/notes/c.html': LINES });
  const l = await openWithHistory(t, h, SYNC);
  await save(l, 'notes/a.html', LINES.replace('two', 'two, server'));
  await save(l, 'notes/b.html', LINES.replace('two', 'two, server'));
  const seq = (await l.tree.state()).seq;
  const before = { a: l.tree.version('notes/a.html')!, b: l.tree.version('notes/b.html')! };
  // b clashes on every line the laptop changed, so its bytes stay the server's.
  pushFrom(h.other, {
    'library/notes/a.html': LINES.replace('two', 'two, laptop').replace('eight', 'eight, laptop'),
    'library/notes/b.html': LINES.replace('two', 'two, laptop'), 'library/notes/c.html': LINES.replace('two', 'two, laptop'),
  });
  const remote = short(h);
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok');

  assert.deepEqual(l.tree.changes(seq, 500).changes.map((c) => c.path).sort(), [
    `Conflicts/notes/a (from GitHub ${remote}).html`, `Conflicts/notes/b (from GitHub ${remote}).html`, 'notes/a.html', 'notes/c.html',
  ]);
  await refused(l.tree.put('notes/a.html', Buffer.from('late'), { ifMatch: before.a, device: 'phone' }), 'stale', 412);
  await l.tree.put('notes/b.html', Buffer.from('in time'), { ifMatch: before.b, device: 'phone' });
  assert.equal(l.history.lastCommit(), head(h.repo));

  assert.match(status.message, /2 files/);
  assert.match(status.message, /Conflicts\//);
  assert.equal(settledLines(l).length, 1);
  const [line] = settledLines(l);
  assert.equal(line.level, 'warn');
  assert.deepEqual(line.paths, ['notes/a.html', 'notes/b.html']);
  assert.deepEqual(line.copies, [`Conflicts/notes/a (from GitHub ${remote}).html`, `Conflicts/notes/b (from GitHub ${remote}).html`]);
  assert.deepEqual([line.server, line.remote, line.commit], [head(h.repo, 'HEAD^1'), head(h.repo, 'HEAD^2'), head(h.repo)]);
  assert.equal(git(h.repo, 'log', '-1', '--format=%an <%ae> %cn <%ce>').trim(), 'Test <test@example.invalid> Test <test@example.invalid>');
  assert.match(git(h.repo, 'log', '-1', '--format=%s'), /2 files/);
});

test('after a settled clash, a device\'s save based on a version the merge took away gets 412 with what stands there now, nothing for a page renamed or deleted, and no delete or move from it changes anything', async (t) => {
  const h = syncHoard(t);
  const page = (name: string) => Array.from({ length: 20 }, (_, i) => `${name} line ${i}`).join('\n');
  const pages = ['clash', 'renamed', 'renamed-edited', 'deleted', 'deleted-edited', 'back'];
  seed(h, Object.fromEntries(pages.map((name) => [`library/notes/${name}.html`, page(name)])));
  const l = await openWithHistory(t, h, SYNC);
  const at = (name: string) => `notes/${name}.html`;
  const edit = (name: string, who: string) => page(name).replace('line 3\n', `line 3, ${who}\n`);
  /** What an offline device read before the server's own edits, and what one read just before the merge. */
  const early = Object.fromEntries(pages.map((name) => [name, l.tree.version(at(name))!]));
  for (const name of ['clash', 'renamed-edited', 'deleted-edited']) await save(l, at(name), edit(name, 'server'));
  await save(l, at('back'), null);
  const late = Object.fromEntries(pages.map((name) => [name, l.tree.version(at(name)) ?? early[name]]));
  pushFrom(h.other, {
    'library/notes/clash.html': edit('clash', 'laptop').replace('line 15\n', 'line 15, laptop\n'), 'library/notes/back.html': edit('back', 'laptop'),
    'library/notes/renamed.html': null, 'library/notes/renamed to.html': page('renamed'),
    'library/notes/renamed-edited.html': null, 'library/notes/renamed-edited to.html': edit('renamed-edited', 'laptop'),
    'library/notes/deleted.html': null, 'library/notes/deleted-edited.html': null,
  });
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(copies(h).length, 2, 'the baseline: the clash and the page renamed and edited each left a copy');

  const now = { clash: l.tree.version(at('clash')), renamed: null, 'renamed-edited': null, deleted: null, 'deleted-edited': late['deleted-edited'], back: l.tree.version(at('back')) };
  assert.ok(now.clash && now.back, 'the baseline: both are live');
  const seq = (await l.tree.state()).seq;
  for (const [name, standing] of Object.entries(now)) {
    for (const base of new Set([early[name], late[name]])) {
      if (base === standing) continue;
      const save412 = await refused(l.tree.put(at(name), Buffer.from('offline words'), { ifMatch: base, device: 'phone' }), 'stale', 412);
      assert.deepEqual(save412.extra, { version: standing }, name);
      const [remove, move] = [() => l.tree.remove(at(name), base, 'phone'), () => l.tree.move(at(name), 'notes/elsewhere.html', base, 'phone')];
      if (standing) {
        await refused(remove(), 'stale', 412);
        await refused(move(), 'stale', 412);
      } else {
        await remove(); // already gone, which is what the device asked for
        await refused(move(), 'not_found', 404);
      }
    }
  }
  assert.equal((await l.tree.state()).seq, seq, 'nothing was written');
  // The page deleted on one side was kept as the server had it, so a device that saw that version is not behind.
  await l.tree.put(at('deleted-edited'), Buffer.from('in time'), { ifMatch: late['deleted-edited'], device: 'phone' });
});

test('a copy\'s name is always one a disk takes: long names are cut between characters, with a hash of the path that tells two of them apart', () => {
  const remote = '1a2b3c4d5e';
  const name = (rel: string, library = '/hoard/library') => copyPath(library, rel, remote);
  assert.equal(name('notes/Tides.html'), 'Conflicts/notes/Tides (from GitHub 1a2b3c4).html', 'a name that fits is left whole');
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
  const long = [
    `notes/${'\u0434'.repeat(120)}.html`, `notes/Ten bytes ${family.repeat(12)}.html`, `notes/${'word. '.repeat(40)}end.html`, `${'deep folder/'.repeat(25)}Tides.html`,
    `${'\u6e2f'.repeat(80)}/Tides.json`, `notes/A. ${'title without a type '.repeat(10)}`.trimEnd(), `.${'dots'.repeat(60)}`,
  ];
  for (const rel of long) {
    const copy = name(rel);
    assert.match(copy, /^Conflicts\/([^/]*[^/. ] )?[0-9a-f]{8} \(from GitHub 1a2b3c4\)(\.\w+)?$/u, rel);
    assert.ok(copy.split('/').every((part) => Buffer.byteLength(part) <= 200) && `/hoard/library/${copy}`.length <= 250, `${rel} -> ${copy}`);
    assert.equal(name(rel), copy, 'the same path gives the same name');
    assert.notEqual(name(`x/${rel}`), copy, 'and another path another');
    assert.equal(copy, Buffer.from(copy).toString(), 'no character is cut in two');
  }
  assert.match(name(long[0]), /^Conflicts\/\u0434{20,} /, 'it starts as the note does');
  assert.match(name(long[1]), new RegExp(`^Conflicts/Ten bytes (${family})+ [0-9a-f]{8} `, 'u'), 'a character made of several is kept whole');
  const deep = `/${'x'.repeat(170)}`;
  assert.ok(`${deep}/${name(`notes/${'a'.repeat(60)}.html`, deep)}`.length <= 250, 'the folder the library is in counts');
  assert.throws(() => name('notes/a.html', `/${'x'.repeat(240)}`), /no name a disk would take/);
});

test('a note whose copy would have too long a name is settled with a short one, and its other version is whole', async (t) => {
  const h = syncHoard(t);
  const rel = `notes/${'\u0434'.repeat(120)}.html`;
  seed(h, { [`library/${rel}`]: LINES });
  const l = await openWithHistory(t, h, SYNC);
  await clash(h, l, rel, 'x');
  const remote = short(h);
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);
  assertWhole(h);
  const [copy] = copies(h);
  assert.match(copy, new RegExp(`^Conflicts/\u0434+ [0-9a-f]{8} \\(from GitHub ${remote}\\)\\.html$`));
  assert.equal(onDisk(h, copy), LINES.replace('two', 'two, laptop x'));
});

test('the merge is by the author the server was given, not by the clone\'s git config', async (t) => {
  const h = syncHoard(t);
  seed(h, { 'library/notes/a.html': LINES });
  const l = await openWithHistory(t, h, { ...SYNC, author: { name: 'Given', email: 'given@example.invalid' } });
  await clash(h, l, 'notes/a.html', 'x');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(git(h.repo, 'log', '--merges', '--format=%an <%ae> %cn <%ce>').trim(), 'Given <given@example.invalid> Given <given@example.invalid>');
  assert.notEqual(git(h.repo, 'config', 'user.email').trim(), 'given@example.invalid', 'the baseline: the config says another');
});

test('a page renamed on the server and deleted on the laptop stays under its new name', async (t) => {
  const h = syncHoard(t);
  seed(h, { 'library/notes/a.html': LINES });
  const l = await openWithHistory(t, h, SYNC);
  await l.tree.move('notes/a.html', 'notes/b.html', l.tree.version('notes/a.html')!, 'tablet');
  pushFrom(h.other, { 'library/notes/a.html': null });
  const seen = watch(l);
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.ok(seen.some((a) => a.includes('merge-tree')), 'the baseline: both sides had moved, so they were merged');
  assertWhole(h);
  assert.deepEqual([existsSync(lib(h, 'notes/a.html')), onDisk(h, 'notes/b.html'), copies(h)], [false, LINES, []]);
});

test('a clashing JSON file is the server\'s whole wherever it is, and where the laptop\'s other lines would have merged', async (t) => {
  const h = syncHoard(t);
  const json = (title: string, last: string) => `{\n"title": "${title}",\n"a": 1,\n"b": 1,\n"c": 1,\n"d": 1,\n"last": "${last}"\n}\n`;
  const files = ['book-a/book.json', '.neo/marks.json', 'notes/list.JSON'];
  seed(h, { ...Object.fromEntries(files.map((p) => [`library/${p}`, json('base', 'base')])), 'library/notes/list.txt': json('base', 'base') });
  const l = await openWithHistory(t, h, SYNC);
  for (const p of [...files, 'notes/list.txt']) await save(l, p, json('server', 'base'));
  pushFrom(h.other, Object.fromEntries([...files, 'notes/list.txt'].map((p) => [`library/${p}`, json('laptop', 'laptop')])));
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(onDisk(h, 'notes/list.txt'), json('server', 'laptop'), 'the baseline: as text it merges line by line');
  for (const p of files) assert.equal(onDisk(h, p), json('server', 'base'), p);
  assert.equal(copies(h).length, 4);
});

test('the message of a settled clash stays through cycles that bring nothing new and through a failed one, and a later clash replaces it', async (t) => {
  const h = syncHoard(t);
  seed(h, { 'library/notes/a.html': LINES, 'library/notes/b.html': LINES });
  const l = await openWithHistory(t, h, SYNC);
  assert.equal((await l.sync.runOnce()).message, 'in sync with the remote', 'the baseline: no clash, no word of one');
  await clash(h, l, 'notes/a.html', 'first');
  const first = await l.sync.runOnce();
  assert.match(first.message, /1 file /);
  assert.equal((await l.sync.runOnce()).message, first.message);
  git(h.repo, 'remote', 'set-url', 'origin', path.join(h.root, 'nowhere.git'));
  const failed = await l.sync.runOnce();
  assert.equal(failed.state, 'error');
  assert.notEqual(failed.message, first.message);
  git(h.repo, 'remote', 'set-url', 'origin', h.remote);
  assert.equal((await l.sync.runOnce()).message, first.message);

  await save(l, 'notes/a.html', LINES.replace('two', 'two, again'));
  await save(l, 'notes/b.html', LINES.replace('two', 'two, again'));
  pushFrom(h.other, { 'library/notes/a.html': LINES.replace('two', 'TWO'), 'library/notes/b.html': LINES.replace('two', 'TWO') });
  assert.match((await l.sync.runOnce()).message, /2 files/);
});

/** Three notes in a folder, each long enough for git to see a rename through an edit. */
const FOLDER = Object.fromEntries(['a', 'b', 'c'].map((name) => [name, Array.from({ length: 20 }, (_, i) => `${name} line ${i}`).join('\n')]));
const inFolder = (folder: string) => Object.fromEntries(Object.entries(FOLDER).map(([name, text]) => [`library/${folder}/${name}.html`, text]));

test('a folder renamed on the laptop while the server adds a note to it settles: each file at its new name with the server\'s edits, and the new note where it was made', async (t) => {
  const h = syncHoard(t);
  seed(h, inFolder('old'));
  const l = await openWithHistory(t, h, SYNC);
  await save(l, 'old/new.html', 'a new note');
  await save(l, 'old/a.html', FOLDER.a.replace('a line 3\n', 'a line 3, server\n'));
  await save(l, 'old/b.html', FOLDER.b.replace('b line 3\n', 'b line 3, server\n'));
  const gone = Object.fromEntries(Object.keys(inFolder('old')).map((p) => [p, null]));
  const theirs = FOLDER.b.replace('b line 3\n', 'b line 3, laptop\n').replace('b line 15\n', 'b line 15, laptop\n');
  pushFrom(h.other, { ...gone, ...inFolder('fresh'), 'library/fresh/b.html': theirs });
  const copy = `Conflicts/fresh/b (from GitHub ${short(h)}).html`;
  const seen = watch(l);

  const status = await l.sync.runOnce();
  assert.ok(seen.some((a) => a.includes('merge-tree')), 'the baseline: both sides had moved, so they were merged');
  assert.equal(status.state, 'ok', status.message);
  assertWhole(h);
  assert.deepEqual(git(h.repo, 'ls-files', 'library/old', 'library/fresh').trim().split('\n'), ['library/fresh/a.html', 'library/fresh/b.html', 'library/fresh/c.html', 'library/old/new.html']);
  assert.equal(onDisk(h, 'old/new.html'), 'a new note');
  assert.equal(onDisk(h, 'fresh/a.html'), FOLDER.a.replace('a line 3\n', 'a line 3, server\n'));
  assert.equal(onDisk(h, 'fresh/b.html'), FOLDER.b.replace('b line 3\n', 'b line 3, server\n').replace('b line 15\n', 'b line 15, laptop\n'));
  assert.deepEqual([copies(h), onDisk(h, copy)], [[copy], theirs], 'only the file both changed has a copy');
});

test('a folder renamed on the server while the laptop adds a note to it settles the same way, and with no clashing file the message names none', async (t) => {
  const h = syncHoard(t);
  seed(h, inFolder('old'));
  const l = await openWithHistory(t, h, SYNC);
  for (const name of Object.keys(FOLDER)) await l.tree.move(`old/${name}.html`, `fresh/${name}.html`, l.tree.version(`old/${name}.html`)!, 'tablet');
  pushFrom(h.other, { 'library/old/new.html': 'a new note', 'library/old/a.html': FOLDER.a.replace('a line 3\n', 'a line 3, laptop\n') });
  const seen = watch(l);
  const status = await l.sync.runOnce();
  assert.ok(seen.some((a) => a.includes('merge-tree')), 'the baseline: both sides had moved, so they were merged');
  assert.deepEqual([status.state, status.message], ['ok', 'in sync with the remote']);
  assertWhole(h);
  assert.equal(onDisk(h, 'old/new.html'), 'a new note');
  assert.equal(onDisk(h, 'fresh/a.html'), FOLDER.a.replace('a line 3\n', 'a line 3, laptop\n'), 'the laptop\'s edit follows the server\'s rename');
  assert.deepEqual([copies(h), settledLines(l)], [[], []]);
});

/** Ways two sides can clash that the server does not settle. Each gives the server's side, then the laptop's. */
const UNSETTLED: Record<string, { server(h: SyncHoard, l: Lib): Promise<void>; laptop(h: SyncHoard): void; inFolder?: string }> = {
  'a file against a folder': {
    server: (_h, l) => save(l, 'notes/a.html', LINES.replace('two', 'two, server')),
    laptop: (h) => pushFrom(h.other, { 'library/notes/a.html': null, 'library/notes/a.html/inside.html': 'inside' }),
  },
  'two different renames of one file': {
    server: async (_h, l) => { await l.tree.move('notes/a.html', 'notes/a-server.html', l.tree.version('notes/a.html')!, 'tablet'); },
    laptop: (h) => pushFrom(h.other, { 'library/notes/a.html': null, 'library/notes/a-laptop.html': LINES }),
  },
  'a clash outside the library': {
    server: async (h, l) => {
      await save(l, 'notes/a.html', LINES.replace('two', 'two, server'));
      writeFileSync(path.join(h.repo, 'README.md'), 'by hand, server');
      git(h.repo, 'commit', '-q', '-m', 'by hand', 'README.md');
    },
    laptop: (h) => pushFrom(h.other, { 'README.md': 'by hand, laptop' }),
  },
  'a file outside the library deleted on one side': {
    server: async (h) => {
      writeFileSync(path.join(h.repo, 'README.md'), 'by hand, server');
      git(h.repo, 'commit', '-q', '-m', 'by hand', 'README.md');
    },
    laptop: (h) => pushFrom(h.other, { 'README.md': null }),
  },
  // The folder the library is in takes up nearly all of the 250 characters.
  'a clash whose copy can have no usable name': {
    inFolder: 'x'.repeat(185),
    server: (_h, l) => save(l, 'notes/a.html', LINES.replace('two', 'two, server')),
    laptop: (h) => pushFrom(h.other, { 'library/notes/a.html': LINES.replace('two', 'two, laptop') }),
  },
  'a clashing symlink': {
    server: async (h) => { rmSync(lib(h, 'notes/link')); symlinkSync('b-server', lib(h, 'notes/link')); },
    laptop: (h) => {
      git(h.other, 'pull', '-q', '--rebase', 'origin', 'main');
      rmSync(path.join(h.other, 'library/notes/link'));
      symlinkSync('b-laptop', path.join(h.other, 'library/notes/link'));
      pushLink(h);
    },
  },
};

function pushLink(h: SyncHoard): void {
  git(h.other, 'add', '-A');
  git(h.other, 'commit', '-q', '-m', 'link');
  git(h.other, 'push', '-q', 'origin', 'main');
}

for (const [kind, { server, laptop, inFolder }] of Object.entries(UNSETTLED)) {
  test(`${kind} is not settled: the state is conflict, and the library, its history and the remote stay as they were`, async (t) => {
    const h = syncHoard(t);
    if (inFolder) {
      const repo = path.join(h.root, inFolder, 'repo');
      mkdirSync(path.dirname(repo));
      renameSync(h.repo, repo);
      h.repo = repo;
    }
    git(h.other, 'pull', '-q', 'origin', 'main');
    mkdirSync(path.join(h.other, 'library/notes'), { recursive: true });
    symlinkSync('b.html', path.join(h.other, 'library/notes/link'));
    pushLink(h);
    seed(h, { 'library/notes/a.html': LINES });
    const l = await openWithHistory(t, h, SYNC);
    await server(h, l);
    laptop(h);
    const pushed = head(h.remote, 'main');
    const status = await l.sync.runOnce();
    assert.equal(status.state, 'conflict', status.message);
    assert.match(status.message, /the remote and the server both changed .*(a[-.\w]*\.html|README\.md|link).*; the server's version stays until the remote's is merged by hand/);
    assert.equal(git(h.repo, 'status', '--porcelain').trim(), '');
    assert.deepEqual([copies(h), markedFiles(h.repo), settledLines(l)], [[], [], []]);
    assert.equal(head(h.remote, 'main'), pushed);
    assert.equal(git(h.repo, 'rev-list', '--merges', 'HEAD').trim(), '');
    assert.equal(l.lines.filter((x) => x.msg === 'sync.conflict').length, 1);
  });
}

test('two sides that git cannot merge at all leave the state conflict, with git\'s reason in the log and nothing written', async (t) => {
  const h = syncHoard(t);
  seed(h, { 'library/notes/a.html': LINES });
  const l = await openWithHistory(t, h, SYNC);
  await clash(h, l, 'notes/a.html', 'x');
  const run = l.history.git.run.bind(l.history.git);
  let asked = 0;
  l.history.git.run = (cwd, args, options) => {
    if (!args.includes('merge-tree')) return run(cwd, args, options);
    asked += 1;
    return Promise.reject(new GitError('exit', args, { exitCode: 128, stderr: 'fatal: no merge today' }));
  };
  const status = await l.sync.runOnce();
  assert.equal(asked, 1, 'the baseline: git was asked');
  assert.equal(status.state, 'conflict');
  assert.match(status.message, /could not be merged/);
  assert.deepEqual(copies(h), []);
  assert.equal(git(h.repo, 'status', '--porcelain'), '');
  assert.match(JSON.stringify(l.lines.find((x) => x.msg === 'sync.conflict')), /no merge today/, 'the log says why');
  l.history.git.run = run;
  assert.equal((await l.sync.runOnce()).state, 'ok', 'the negative twin: this git settles it');
});

test('two sides that changed different files, or different lines of one, merge with a plain subject, no copies and no word of a clash', async (t) => {
  const h = syncHoard(t);
  seed(h, { 'library/notes/a.html': LINES });
  const l = await openWithHistory(t, h, SYNC);
  await save(l, 'notes/a.html', LINES.replace('two', 'two, server'));
  await save(l, 'notes/mine.html', 'mine');
  pushFrom(h.other, { 'library/notes/a.html': LINES.replace('eight', 'eight, laptop'), 'library/notes/theirs.html': 'theirs' });
  const status = await l.sync.runOnce();
  assert.deepEqual([status.state, status.message], ['ok', 'in sync with the remote']);
  assertWhole(h);
  assert.equal(git(h.repo, 'log', '-1', '--format=%s %an').trim(), 'Merge with the remote Test');
  assert.equal(onDisk(h, 'notes/a.html'), LINES.replace('two', 'two, server').replace('eight', 'eight, laptop'));
  assert.deepEqual([onDisk(h, 'notes/mine.html'), onDisk(h, 'notes/theirs.html')], ['mine', 'theirs']);
  assert.deepEqual([copies(h), settledLines(l)], [[], []]);
});

test('librarian edits on two machines in the same second never stop the sync over hoard\'s log, nor does a laptop that folds the lines into LOG.md', async (t) => {
  const h = syncHoard(t);
  const FOLDER_OF_LINES = '_meta/log.d';
  const linesOf = (repo: string, ref: string) => git(repo, 'ls-tree', '-r', '--name-only', ref, FOLDER_OF_LINES).split('\n').filter(Boolean);
  seed(h, { '_meta/LOG.md': '# Log\n', 'library/notes/a.html': LINES });
  const l = await openWithHistory(t, h, SYNC);
  const writer = treeWriter(path.join(h.repo, 'library'), l.tree);
  const every: string[] = [];
  let folded = '# Log\n';
  for (const round of [1, 2, 3]) {
    const before = linesOf(h.repo, 'HEAD');
    await l.history.around(['notes/a.html'], () => writer.write(lib(h, 'notes/a.html'), LINES.replace('two', `two, librarian ${round}`)));
    const [mine] = linesOf(h.repo, 'HEAD').filter((p) => !before.includes(p));
    assert.ok(mine, 'the baseline: the server wrote a line');
    const [, day, h2, m2, s2] = /(\d{4}-\d\d-\d\d)T(\d\d)(\d\d)(\d\d)Z/.exec(mine)!;
    const theirs = newLine({ operation: 'edit', text: 'Edited on the laptop.' }, ['library/notes/a.html'], new Date(`${day}T${h2}:${m2}:${s2}Z`));
    const fold = Object.fromEntries(before.map((p) => [p, null]));
    folded += before.map((p) => git(h.repo, 'show', `HEAD:${p}`)).join('');
    pushFrom(h.other, { ...fold, '_meta/LOG.md': folded, [theirs.rel]: theirs.text }, `laptop ${round}`);
    const status = await l.sync.runOnce();
    assert.deepEqual([status.state, status.message], ['ok', 'in sync with the remote']);
    assertWhole(h);
    every.push(mine, theirs.rel);
    assert.deepEqual(linesOf(h.repo, 'HEAD').sort(), [mine, theirs.rel].sort(), 'both lines are there, and the folded ones are gone');
    assert.equal(readFileSync(path.join(h.repo, '_meta/LOG.md'), 'utf8'), folded);
  }
  assert.equal(new Set(every).size, 6);
});

/** Makes every push fail while the returned function has not been called. */
function noPush(l: Lib): () => void {
  const run = l.history.git.run.bind(l.history.git);
  l.history.git.run = (cwd, args, options) => (args[0] === 'push' ? Promise.reject(new Error('the line is down')) : run(cwd, args, options));
  return () => { l.history.git.run = run; };
}

test('a clash settled but not pushed is kept whatever the remote does next: moved on over the same lines or put back, nothing is lost and no commit is copied twice', async (t) => {
  for (const next of ['clashes again', 'puts the lines back', 'touches another file', 'does not move']) {
    await t.test(next, async (t) => {
      const h = syncHoard(t);
      seed(h, { 'library/notes/a.html': LINES, 'library/notes/b.html': LINES });
      const l = await openWithHistory(t, h, SYNC);
      await clash(h, l, 'notes/a.html', 'first');
      const [r1, theirs1] = [short(h), git(h.remote, 'show', 'main:library/notes/a.html')];
      const reconnect = noPush(l);
      assert.equal((await l.sync.runOnce()).state, 'error');
      assert.notEqual(head(h.remote, 'main'), head(h.repo), 'the baseline: the merge was not pushed');
      const kept = [`Conflicts/notes/a (from GitHub ${r1}).html`];
      assert.deepEqual(copies(h), kept, 'the baseline: the clash was settled');
      await save(l, 'notes/b.html', LINES.replace('five', 'five, server'));
      if (next === 'clashes again') pushFrom(h.other, { 'library/notes/a.html': LINES.replace('two', 'two, laptop second') });
      if (next === 'puts the lines back') pushFrom(h.other, { 'library/notes/a.html': LINES });
      if (next === 'touches another file') pushFrom(h.other, { 'library/notes/c.html': 'c' });
      const r2 = short(h);
      reconnect();

      const status = await l.sync.runOnce();
      assert.equal(status.state, 'ok', status.message);
      assertWhole(h);
      // Lines put back clash too: the server's merge changed nothing there, but its edit did.
      const again = next === 'clashes again' || next === 'puts the lines back';
      assert.deepEqual(copies(h).sort(), (again ? [...kept, `Conflicts/notes/a (from GitHub ${r2}).html`] : kept).sort());
      assert.equal(onDisk(h, kept[0]), theirs1);
      assert.match(onDisk(h, 'notes/a.html'), /^two, server first$/m);
      assert.match(onDisk(h, 'notes/b.html'), /^five, server$/m);
      if (next === 'touches another file') assert.equal(onDisk(h, 'notes/c.html'), 'c');

      const after = head(h.repo);
      const seen = watch(l);
      assert.equal((await l.sync.runOnce()).state, 'ok');
      assert.equal(head(h.repo), after, 'the next cycle is an ordinary one that finds nothing to do');
      assert.ok(seen.some((a) => a.startsWith('fetch')) && !seen.some((a) => /^merge |merge-tree|commit-tree/.test(a)));
    });
  }
});

test('a merge a person finished by hand in the clone and did not push goes out at the next cycle, as they made it', async (t) => {
  const h = syncHoard(t);
  seed(h, { 'library/notes/a.html': LINES });
  const l = await openWithHistory(t, h, SYNC);
  await save(l, 'notes/a.html', LINES.replace('two', 'two, server'));
  await l.tree.exclusive(() => l.history.commit('idle'));
  pushFrom(h.other, { 'library/notes/a.html': LINES.replace('two', 'two, laptop') });
  git(h.repo, 'fetch', '-q', 'origin');
  assert.throws(() => execFileSync('git', ['merge', 'origin/main'], { cwd: h.repo, stdio: 'pipe' }), 'the baseline: the merge conflicts');
  writeFileSync(lib(h, 'notes/a.html'), LINES.replace('two', 'two, by hand'));
  git(h.repo, 'commit', '-q', '-a', '-m', 'merged by hand');
  const merged = head(h.repo);

  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);
  assert.equal(head(h.repo), merged, 'no commit is added');
  assertWhole(h);
  assert.equal(onDisk(h, 'notes/a.html'), LINES.replace('two', 'two, by hand'));
  assert.deepEqual([copies(h), settledLines(l)], [[], []]);
});

test('several server commits over the same lines settle once, with one copy, and a second clone gets both versions and goes on writing', async (t) => {
  const h = syncHoard(t);
  seed(h, { 'library/notes/a.html': LINES });
  const l = await openWithHistory(t, h, SYNC);
  for (const word of ['once', 'twice', 'thrice']) {
    await save(l, 'notes/a.html', LINES.replace('two', `two, server ${word}`));
    assert.ok(await l.tree.exclusive(() => l.history.commit('idle')), 'the baseline: each save is a commit');
  }
  pushFrom(h.other, { 'library/notes/a.html': LINES.replace('two', 'two, laptop') });
  const copy = `Conflicts/notes/a (from GitHub ${short(h)}).html`;
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assertWhole(h);
  assert.deepEqual(copies(h), [copy]);
  assert.equal(git(h.repo, 'rev-list', '--merges', '--count', 'HEAD').trim(), '1');

  pushFrom(h.other, { 'library/notes/a.html': LINES.replace('two', 'two, laptop again') });
  assert.equal(readFileSync(path.join(h.other, 'library', copy), 'utf8'), LINES.replace('two', 'two, laptop'));
  assert.equal(git(h.other, 'show', 'HEAD~1:library/notes/a.html'), LINES.replace('two', 'two, server thrice'), 'the second clone had the server\'s version');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(onDisk(h, 'notes/a.html'), LINES.replace('two', 'two, laptop again'), 'its next edit goes through');
  assert.deepEqual(copies(h), [copy]);
});

test('a crash between the merge commit and the move to it leaves the clone clean, and the server opened again settles the clash with one copy', async (t) => {
  const h = syncHoard(t);
  seed(h, { 'library/notes/a.html': LINES });
  const l = await openWithHistory(t, h, SYNC);
  await clash(h, l, 'notes/a.html', 'x');
  const run = l.history.git.run.bind(l.history.git);
  let made = '';
  l.history.git.run = async (cwd, args, options) => {
    if (args[0] === 'merge') throw new Error('the power went');
    const out = await run(cwd, args, options);
    if (args.includes('commit-tree')) made = out.stdout.trim();
    return out;
  };
  assert.match((await l.sync.runOnce()).message, /the power went/);
  assert.equal(git(h.repo, 'cat-file', '-t', made).trim(), 'commit', 'the baseline: the merge commit was made');
  assert.equal(git(h.repo, 'status', '--porcelain').trim(), '');
  assert.equal(git(h.repo, 'rev-list', '--merges', 'HEAD').trim(), '');
  assert.deepEqual([copies(h), markedFiles(h.repo)], [[], []]);
  await l.close();

  // What a crash while git writes the scratch index leaves behind.
  writeFileSync(path.join(h.state, 'settle-index'), 'half written');
  writeFileSync(path.join(h.state, 'settle-index.lock'), '');
  const again = await openWithHistory(t, h, SYNC);
  const status = await again.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);
  assertWhole(h);
  assert.equal(copies(h).length, 1);
  assert.equal(existsSync(path.join(h.state, 'settle-index')), false);
});

test('a library that is its own clone settles a clash anywhere in it, a file at its top included, with the copies at its own Conflicts/', async (t) => {
  const h = syncHoard(t);
  seed(h, { 'top.html': LINES, 'notes/a.html': LINES, 'top.json': '{}' });
  const side = (word: string) => ({ 'top.html': LINES.replace('two', `two, ${word}`), 'notes/a.html': LINES.replace('two', `two, ${word}`), 'top.json': `{"by": "${word}"}` });
  for (const [rel, text] of Object.entries(side('server'))) writeFileSync(path.join(h.repo, rel), text);
  git(h.repo, 'commit', '-q', '-a', '-m', 'server');
  pushFrom(h.other, side('laptop'));
  git(h.repo, 'fetch', '-q', 'origin', 'main');
  mkdirSync(h.state);
  const repo = toRepo(h.repo);
  assert.equal(repo.prefix, '', 'the baseline: the library is the whole clone');

  const settled = await settle({ git: createGit({ hooksPath: h.state }), repo, author: null, state: h.state, timeoutMs: 30_000, server: head(h.repo), remote: head(h.repo, 'FETCH_HEAD') });
  git(h.repo, 'merge', '-q', '--ff-only', settled.commit);
  const tag = `(from GitHub ${short(h)})`;
  assert.deepEqual(settled.paths, ['notes/a.html', 'top.html', 'top.json']);
  assert.deepEqual(settled.copies, [`Conflicts/notes/a ${tag}.html`, `Conflicts/top ${tag}.html`, `Conflicts/top ${tag}.json`]);
  settled.copies.forEach((copy, i) => {
    const rel = settled.paths[i] as keyof ReturnType<typeof side>;
    assert.equal(readFileSync(path.join(h.repo, copy), 'utf8'), side('laptop')[rel]);
    assert.equal(readFileSync(path.join(h.repo, rel), 'utf8'), side('server')[rel]);
  });
  assert.deepEqual([git(h.repo, 'status', '--porcelain'), markedFiles(h.repo)], ['', []]);
});

test('history.changed names every page a merge changed, and says the author changed one whose words are only together in the merge', async (t) => {
  const h = syncHoard(t);
  const long = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
  seed(h, { 'library/wiki/a.html': LINES, 'library/wiki/b.html': LINES, 'library/wiki/c.html': LINES, 'library/wiki/old.html': long });
  const l = await openWithHistory(t, h, SYNC);
  const from = head(h.repo);
  await save(l, 'wiki/a.html', LINES.replace('two', 'two, server'));
  await save(l, 'wiki/old.html', long.replace('line 3\n', 'line 3, server\n'));
  // The librarian's own work on another machine: a page edited, and one the author is writing in renamed.
  git(h.other, 'config', 'user.email', LIBRARIAN.email);
  pushFrom(h.other, {
    'library/wiki/a.html': LINES.replace('two', 'two, laptop').replace('eight', 'eight, laptop'), 'library/wiki/b.html': LINES.replace('two', 'two, laptop'),
    'library/wiki/old.html': null, 'library/wiki/renamed.html': long,
  });
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(git(h.repo, 'rev-list', '--merges', '--count', 'HEAD').trim(), '1', 'the baseline: the cycle made a merge');
  assert.match(onDisk(h, 'wiki/renamed.html'), /^line 3, server$/m, 'the baseline: the author\'s edit followed the rename');
  const changed = (await l.history.changed(from, head(h.repo), 'wiki/')).sort((a, b) => (a.rel < b.rel ? -1 : 1));
  assert.deepEqual(changed, [
    { rel: 'wiki/a.html', byAuthor: true }, { rel: 'wiki/b.html', byAuthor: false },
    { rel: 'wiki/old.html', byAuthor: true }, { rel: 'wiki/renamed.html', byAuthor: true },
  ]);
  const blamed = await l.history.blame({ page: 'wiki/a.html' });
  const wrote = (words: string) => blamed.find((line) => line.html.includes(words))?.who;
  assert.deepEqual([wrote('two, server'), wrote('eight, laptop')], ['author', 'librarian'], 'blame reads through the merge to whoever wrote each line');
});
