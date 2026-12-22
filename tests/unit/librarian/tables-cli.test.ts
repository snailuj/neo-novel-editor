// Rule: `librarian tables` on a real folder under git reports in hoard's words and exit
// codes, takes an edit back through what git holds of the page, and `--check` writes nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { main } from '../../../src/librarian/cli.ts';

const HUB = [
  '<!doctype html>', '<meta name="type" content="project">', '<meta name="project" content="tide">', '<body>', '<h1>Tide</h1>',
  '<!-- hoard-table', 'where:', '  project: self', '  type: writing', 'columns: [page, draft_status]', '-->', '<!-- /hoard-table -->',
  '<ul>', '<li><a href="../writing/Neap.html">Neap</a></li>', '</ul>', '</body>', '',
].join('\r\n');
const piece = (project: string) => `<!doctype html>\n<meta name="type" content="writing">\n<meta name="project" content="${project}">\n<meta name="draft_status" content="updraft">\n<body>\n<p>Salt.</p>\n</body>\n`;

function library(t: TestContext) {
  const repo = mkdtempSync(path.join(tmpdir(), 'tables-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  // the library in a folder of the repository, its hub under a name with an accent
  const root = path.join(repo, 'library');
  for (const dir of ['projects', 'writing']) mkdirSync(path.join(root, dir), { recursive: true });
  writeFileSync(path.join(root, 'projects/Marée.html'), HUB);
  writeFileSync(path.join(root, 'writing/Ebb.html'), piece('tide'));
  writeFileSync(path.join(root, 'writing/Neap.html'), piece('kelp'));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args]);
  git('init', '-q');
  const run = (...argv: string[]) => {
    let out = '';
    let err = '';
    const code = main(['tables', '--vault', root, ...argv], { stdout: (s) => { out += s; }, stderr: (s) => { err += s; }, env: {}, cwd: root });
    return { code, out, ...(code === 3 ? { err } : {}) } as { code: number; out: string; err: string };
  };
  return {
    root, run, git,
    commit: () => { git('add', '-A'); git('commit', '-qm', 'x'); },
    read: (rel: string) => readFileSync(path.join(root, rel), 'utf8'),
    write: (rel: string, text: string) => writeFileSync(path.join(root, rel), text),
  };
}
const HINT = /projects\/Marée\.html:\d+: \[\[Neap\]\] is listed here but no table on this page shows it/;

test('a check names what a run would do, writes nothing, and a clean library says so', (t) => {
  const { run, read, root } = library(t);
  const first = run('--check');
  assert.equal(first.code, 1);
  assert.match(first.out, /^projects\/Marée\.html:6: STALE -- the generator would rewrite this table/);
  assert.equal(read('projects/Marée.html'), HUB);
  assert.deepEqual(run(), { code: 0, out: 'librarian tables: the vault is clean -- no region needs rewriting and no note has a pending edit.\n' });
  assert.match(read('projects/Marée.html'), /-->\r\n\r\n<table>[\s\S]*<td><a href="\.\.\/writing\/Ebb\.html">Ebb<\/a><\/td>/);
  const clean = run('--check');
  // the hub's list is reported beside the check and leaves its exit alone
  assert.equal(clean.code, 0);
  assert.match(clean.out, /^librarian tables --check: the vault is clean/);
  assert.match(clean.out, HINT);
  assert.doesNotMatch(run().out, /Neap/);
  assert.deepEqual(readdirSync(path.join(root, 'projects')), ['Marée.html']);
  assert.equal(run('--apply').code, 2);
});

test('an edit is read against the page git has, through a rename of the page', (t) => {
  const lib = library(t);
  lib.run();
  lib.commit();
  renameSync(path.join(lib.root, 'projects/Marée.html'), path.join(lib.root, 'projects/Grande marée.html'));
  const hub = 'projects/Grande marée.html';
  lib.write(hub, lib.read(hub).replace('<td>updraft</td>', '<td>revising</td>'));
  // renamed and edited in one commit, as a backup of the writer's work may hold them
  lib.commit();
  const check = lib.run('--check');
  assert.match(check.out, /^writing\/Ebb\.html: draft_status: updraft -> revising$/m);
  assert.doesNotMatch(lib.read('writing/Ebb.html'), /revising/);
  assert.equal(lib.run().code, 0);
  assert.match(lib.read('writing/Ebb.html'), /content="revising"/);
  assert.match(lib.read('writing/Ebb.html'), /<meta name="modified" content="\d{4}-\d\d-\d\d">/);
  assert.equal(lib.run('--check').code, 0);
});

test('an edit git cannot account for is refused with exit 1 and kept', (t) => {
  const lib = library(t);
  lib.run();
  const hub = 'projects/Marée.html';
  lib.write(hub, lib.read(hub).replace('<td>updraft</td>', '<td>revising</td>'));
  const got = lib.run();
  assert.equal(got.code, 1);
  assert.match(got.out, /no earlier write of this region could be recovered/);
  assert.match(lib.read(hub), /<td>revising<\/td>/);
  assert.match(lib.read('writing/Ebb.html'), /content="updraft"/);
});

test('no run of tables writes any file where one it would write leads out of the library', (t) => {
  for (const out of ['writing/Weir.html', 'projects/Marée.html']) {
    const lib = library(t);
    lib.write('writing/Weir.html', piece('tide'));
    lib.run();
    lib.commit();
    const hub = 'projects/Marée.html';
    // two notes to write and a hub to render afresh
    lib.write(hub, lib.read(hub).replaceAll('<td>updraft</td>', '<td>revising</td>'));
    const elsewhere = path.join(lib.root, '..', 'elsewhere.html');
    renameSync(path.join(lib.root, out), elsewhere);
    symlinkSync(elsewhere, path.join(lib.root, out));
    const files = ['writing/Ebb.html', 'writing/Weir.html', hub];
    const held = files.map(lib.read);
    const got = lib.run();
    assert.equal(got.code, 3, out);
    assert.ok(got.err.includes(`${out} leads out of the library`), got.err);
    assert.deepEqual(files.map(lib.read), held, out);
  }
});

test('a page that leads out of the library and needs no writing stops nothing', (t) => {
  const lib = library(t);
  lib.run();
  const elsewhere = path.join(lib.root, '..', 'elsewhere.html');
  renameSync(path.join(lib.root, 'projects/Marée.html'), elsewhere);
  symlinkSync(elsewhere, path.join(lib.root, 'projects/Marée.html'));
  assert.equal(lib.run().code, 0);
});
