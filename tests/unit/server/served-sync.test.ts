// Rule Sync-Keeps-To-The-List: what the sync writes or tells while it brings in the remote's
// commit keeps to what the server serves. No copy in Conflicts/ comes from a file that is not
// served, no file is written, read or deleted beyond a link, and a device is told only the
// number of files that are not served. Each check has its twin on a served file, or with no link.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { listFolders } from '../../../server/folders.ts';
import { PULL_MARKER } from '../../../server/history.ts';
import { git, longAgo, openWithHistory, pushFrom, syncHoard } from './history-support.ts';
import type { Hoard } from './hoard.ts';
import { LIST, UNSERVED, write } from './vault.ts';

type Clone = Hoard & { remote: string; other: string };
type Lib = Awaited<ReturnType<typeof openWithHistory>>;
type Mode = 'a list' | 'a library folder';

const LINES = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n';
const SECRET = 'SECRET-WORDS';
const by = (who: string) => LINES.replace('two', `two ${who}`);
const text = (h: Clone, rel: string) => readFileSync(path.join(h.repo, rel), 'utf8');
const head = (repo: string, ref = 'HEAD') => git(repo, 'rev-parse', ref).trim();
/** Every file below a folder of the clone, or none where it is not there. */
const below = (h: Clone, rel: string) => (existsSync(path.join(h.repo, rel)) ? (readdirSync(path.join(h.repo, rel), { recursive: true }) as string[]).map((p) => p.split(path.sep).join('/')).sort() : []);
const files = (h: Clone, rel: string) => below(h, rel).filter((p) => /[^/]\.\w+$/.test(p));
const logged = (l: Lib, msg: string) => l.lines.filter((x) => x.msg.startsWith(msg)).map((x) => JSON.stringify(x)).join('\n');

/** A clone with `seed` pulled from its remote, and how a page below it is spelt from the clone's top. */
function clone(t: TestContext, mode: Mode, seed: Record<string, string> = {}): { h: Clone; at: string; open(): Promise<Lib> } {
  const h = syncHoard(t);
  const list = mode === 'a list';
  const at = list ? '' : 'library/';
  pushFrom(h.other, { ...UNSERVED, ...Object.fromEntries(Object.entries({ 'lore/a.html': LINES, ...seed }).map(([p, words]) => [`${at}${p}`, words])) }, 'a vault');
  git(h.repo, 'pull', '-q', 'origin', 'main');
  if (list) h.library = '';
  return { h, at, open: () => openWithHistory(t, h, { syncSeconds: 300, ...(list ? { folders: listFolders(LIST) } : {}) }) };
}

/** Both sides change `file`, the server's by a commit made by hand. */
function clash(h: Clone, file: string): void {
  write(h.repo, file, by('server'));
  git(h.repo, 'commit', '-q', '-m', 'by hand', '--', file);
  pushFrom(h.other, { [file]: by(SECRET) });
}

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

for (const [what, file] of [
  ['a file that is not on the list', '_meta/tool.py'],
  ['the marks of a page that is not on the list', '.neo/marks/_deprecated/old.json'],
  ['the details of a page that is not on the list', '.neo/pages/_deprecated/old.json'],
] as const) {
  test(`a clash in ${what} is left to a person: no copy is made, a device is told how many files clash and the log names them`, async (t) => {
    const { h, open } = clone(t, 'a list', { [file]: LINES });
    const l = await open();
    clash(h, file);
    clash(h, 'lore/a.html');
    const from = head(h.repo);
    const status = await l.sync.runOnce();
    assert.equal(status.state, 'conflict', status.message);
    assert.match(status.message, /both changed lore\/a\.html, 1 file the server does not serve, named in its log; the server's version stays/);
    assert.ok(logged(l, 'sync.conflict').includes(file));
    assert.deepEqual([files(h, 'Conflicts'), head(h.repo), text(h, file)], [[], from, by('server')]);
  });
}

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

test('an untracked file in the way of a pull is named in the log and not to a device', async (t) => {
  const { h, open } = clone(t, 'a list');
  const l = await open();
  write(h.repo, '_meta/new.py', 'mine');
  pushFrom(h.other, { '_meta/new.py': 'theirs' });
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'error');
  assert.doesNotMatch(status.message, /new\.py/);
  assert.match(logged(l, 'sync.failed'), /_meta\/new\.py/);
  assert.equal(text(h, '_meta/new.py'), 'mine');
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
