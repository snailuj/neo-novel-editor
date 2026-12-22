// Rule: however a filing stops, at any change it makes to the disk or to git, running it
// again ends where an undisturbed filing ends, and a step that fails leaves the note where
// it was.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../../../src/librarian/cli.ts', import.meta.url));
const DEST = 'writing/quay/Harbour log.html';
const JOURNAL = '_meta/infra/derived/ambient/filing.json';
const note = (body: string, head = '') => `<!doctype html>\n<meta charset="utf-8">\n<title>dock</title>\n${head}<body>\n${body}\n</body>\n`;
const PROSE = Array.from({ length: 8 }, (_, i) => `<p>Tide ${i} came over the wall and went out again.</p>`).join('\n');
const FIELDS = JSON.stringify({ type: 'writing', draft_status: 'pantsing', role: ['writer'], provenance: { author: 'Ann' } });
const ARGS = ['inbox', 'file', '--path', 'inbox/dock.html', '--dest', DEST, '--fields', FIELDS, '--fix-links'];

// Stops the command at one change to the disk or to git: kills it outright, or makes that change fail.
const STOP = `
import fs from 'node:fs';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const { STOP_AT, STOP_ON, STOP_HOW } = process.env;
let n = 0;
let done = false;
function step(label) {
  n++;
  if (done || !(n === Number(STOP_AT) || (STOP_ON && new RegExp(STOP_ON).test(label)))) return;
  done = true;
  process.stderr.write('stopped at ' + label + '\\n');
  if (STOP_HOW === 'kill') process.kill(process.pid, 'SIGKILL');
  throw new Error('no space left: ' + label);
}
for (const name of ['appendFileSync', 'copyFileSync', 'mkdirSync', 'renameSync', 'rmSync', 'writeFileSync']) {
  const real = fs[name];
  fs[name] = (...args) => { step(name + ' ' + args[name === 'renameSync' ? 1 : 0]); return real(...args); };
}
const spawn = cp.spawnSync;
cp.spawnSync = (command, args, options) => {
  const verb = args.indexOf('core.quotePath=false') + 1;
  if (['add', 'mv', 'rm', 'update-index'].includes(args[verb])) step('git ' + args.slice(verb).join(' '));
  return spawn(command, args, options);
};
syncBuiltinESMExports();
`;

function vault(t: TestContext, seed: (write: (rel: string, text: string) => void) => void = () => {}) {
  const base = mkdtempSync(path.join(tmpdir(), 'resume-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'vault');
  const stop = path.join(base, 'stop.mjs');
  writeFileSync(stop, STOP);
  const at = (rel: string) => path.join(root, rel);
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(at(rel)), { recursive: true });
    writeFileSync(at(rel), text);
  };
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=Ann', '-c', 'user.email=a@example.invalid', ...args], { encoding: 'utf8' });
  mkdirSync(root);
  git('init', '-q');
  write('.gitignore', '_meta/infra/derived/\n');
  write('_meta/MANIFEST.jsonl', '{"dest": "lore/Tides.html", "method": "split"}\n');
  write('inbox/dock.html', note(PROSE, '<meta name="settle_hours" content="0">\n'));
  write('lore/Tides.html', note('<p>x</p>', '<meta name="type" content="subject">\n'));
  write('lore/Linker.html', note('<p><a href="../inbox/dock.html">the dock</a></p>'));
  seed(write);
  git('add', '-A');
  git('commit', '-qm', 'capture');
  const run = (argv: string[] = ARGS, env: Record<string, string> = {}) => {
    const got = spawnSync(process.execPath, ['--import', stop, CLI, ...argv, '--vault', root], { encoding: 'utf8', env: { ...process.env, ...env } });
    return { code: got.status, signal: got.signal, out: got.stdout, err: got.stderr };
  };
  const read = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null);
  /** What a filing is judged by: the index, the four files it may touch, and the journal. A temporary file a kill left is no part of it. */
  const state = () => ({
    status: git('status', '--porcelain', '--untracked-files=all').split('\n').filter((l) => l && !/\.write-[\d-]+\.tmp/.test(l)),
    files: ['inbox/dock.html', DEST, 'lore/Linker.html'].map(read),
    records: (read('_meta/MANIFEST.jsonl') ?? '').replace(/"ingested_at": "[^"]*"/g, '"ingested_at": ""'),
    journal: read(JOURNAL) !== null,
  });
  return { root, at, write, read, git, run, state };
}

test('a filing killed before any change it makes is finished by running it again', (t) => {
  const clean = vault(t);
  const before = clean.state();
  assert.equal(clean.run().code, 0);
  const done = clean.state();
  assert.notDeepEqual(done, before);
  assert.equal(done.journal, false, 'a finished filing leaves nothing under way');
  let stops = 0;
  for (; ; stops++) {
    const v = vault(t);
    const killed = v.run(ARGS, { STOP_AT: String(stops + 1), STOP_HOW: 'kill' });
    if (killed.signal !== 'SIGKILL') break;
    const again = v.run();
    assert.equal(again.code, 0, `${killed.err}\n${again.err}`);
    assert.deepEqual(v.state(), done, killed.err);
    assert.equal(JSON.parse(again.out).dest, DEST);
  }
  assert.ok(stops >= 12, `only ${stops} changes to stop at`);
});

test('a filing whose change fails is undone, or done whole, and running it again files the note', (t) => {
  const clean = vault(t);
  const before = clean.state();
  clean.run();
  const done = clean.state();
  let undone = 0;
  for (let n = 1; ; n++) {
    const v = vault(t);
    const failed = v.run(ARGS, { STOP_AT: String(n), STOP_HOW: 'fail' });
    if (!/stopped at /.test(failed.err)) break;
    const now = v.state();
    // a failure that costs nothing, such as a cache not written, lets the filing finish
    if (failed.code === 0) {
      assert.deepEqual(now, done, failed.err);
      continue;
    }
    assert.equal(failed.code, 3, failed.err);
    assert.match(failed.err, /no space left/);
    if (!now.journal) {
      assert.deepEqual(now, before, failed.err);
      undone++;
    }
    const again = v.run();
    assert.equal(again.code, 0, `${failed.err}\n${again.err}`);
    assert.deepEqual(v.state(), done, failed.err);
  }
  assert.ok(undone >= 10, `only ${undone} failures undone`);
});

test('a name as long as the disk takes is filed, with the note\'s mode', (t) => {
  const v = vault(t);
  chmodSync(v.at('inbox/dock.html'), 0o600);
  const dest = `writing/${'a'.repeat(244)}.html`;
  const got = v.run(['inbox', 'file', '--path', 'inbox/dock.html', '--dest', dest, '--fields', FIELDS]);
  assert.equal(got.code, 0, got.err);
  assert.match(v.read(dest)!, /<meta name="type" content="writing">/);
  assert.equal(statSync(v.at(dest)).mode & 0o777, 0o600);
});

test('a name longer than the disk takes leaves the note where it was', (t) => {
  const v = vault(t);
  const before = v.state();
  const got = v.run(['inbox', 'file', '--path', 'inbox/dock.html', '--dest', `writing/${'a'.repeat(260)}.html`, '--fields', FIELDS]);
  assert.equal(got.code, 3);
  assert.match(got.err, /nothing has moved/);
  assert.deepEqual(v.state(), before);
});

test('a filing cut short holds up every other until it is finished, and says the command', (t) => {
  const v = vault(t, (write) => write('inbox/other.html', note(PROSE)));
  v.run(ARGS, { STOP_ON: 'git add', STOP_HOW: 'kill' });
  const half = v.state();
  for (const argv of [
    ['inbox', 'file', '--path', 'inbox/other.html', '--dest', 'writing/b.html', '--fields', FIELDS],
    [...ARGS, '--dry-run'],
  ]) {
    const got = v.run(argv);
    assert.equal(got.code, 2, got.err);
    assert.match(got.err, /was cut short.*librarian inbox file --path 'inbox\/dock\.html' --dest 'writing\/quay\/Harbour log\.html' --fields '\{"type"/);
  }
  assert.deepEqual(v.state(), half);
});

test('words written since a filing was cut short are left, and the steps it gives start it again', (t) => {
  const v = vault(t);
  // the new page is in place and the record is not yet written
  v.run(ARGS, { STOP_ON: 'renameSync .*Linker', STOP_HOW: 'kill' });
  const mine = `${v.read(DEST)}<p>and more</p>\n`;
  v.write(DEST, mine);
  const got = v.run();
  assert.equal(got.code, 2);
  assert.ok(got.err.includes(`refused: the filing of inbox/dock.html to ${DEST} was cut short, and ${DEST} has changed since. Nothing more is written.`), got.err);
  assert.equal(v.read(DEST), mine);
  // the steps, as the message gives them
  const [restore, unstage] = [...got.err.matchAll(/`git ([^`]+)`/g)].map((m) => [...m[1]!.matchAll(/'([^']*)'|(\S+)/g)].map((a) => a[1] ?? a[2]!));
  v.git(...restore!);
  v.git(...unstage!);
  rmSync(v.at(DEST));
  rmSync(v.at(JOURNAL));
  assert.match(got.err, /remove the line naming writing\/quay\/Harbour log\.html from _meta\/MANIFEST\.jsonl/);
  assert.equal(v.run().code, 0);
});

test('the steps a stuck filing gives name its own files, and none that their names would match', (t) => {
  const [from, to] = ['inbox/dock [1].html', 'writing/quay/Log [2].html'];
  const v = vault(t, (write) => {
    write(from, note(PROSE.replaceAll('Tide', 'Ebb')));
    write('inbox/dock 1.html', note('<p>kept</p>'));
    write('writing/quay/Log 2.html', note('<p>kept too</p>'));
  });
  v.run(['inbox', 'file', '--path', from, '--dest', to, '--fields', FIELDS], { STOP_ON: 'renameSync .*Log', STOP_HOW: 'kill' });
  v.write(to, `${v.read(to)}<p>and more</p>\n`);
  v.write('inbox/dock 1.html', note('<p>words not yet committed</p>'));
  const got = v.run(['inbox', 'file', '--path', from, '--dest', to, '--fields', FIELDS]);
  assert.equal(got.code, 2, got.err);
  const steps = [...got.err.matchAll(/`git ([^`]+)`/g)].map((m) => [...m[1]!.matchAll(/'([^']*)'|(\S+)/g)].map((a) => a[1] ?? a[2]!));
  assert.equal(steps.length, 2);
  for (const step of steps) v.git(...step);
  assert.equal(v.read(from), note(PROSE.replaceAll('Tide', 'Ebb')), 'the note is back');
  assert.equal(v.read('inbox/dock 1.html'), note('<p>words not yet committed</p>'));
  assert.ok(v.git('ls-files').includes('writing/quay/Log 2.html'), 'the neighbour stays tracked');
});

test('a filing already recorded is closed without writing over what came after it', (t) => {
  const v = vault(t);
  v.run(ARGS, { STOP_ON: 'rmSync .*filing', STOP_HOW: 'kill' });
  assert.equal(v.read(JOURNAL) !== null, true);
  v.git('commit', '-qm', 'filed');
  const mine = `${v.read(DEST)}<p>and more</p>\n`;
  v.write(DEST, mine);
  const got = v.run();
  assert.equal(got.code, 0, got.err);
  assert.equal(v.read(DEST), mine);
  assert.equal(v.read(JOURNAL), null);
  assert.match(v.git('status', '--porcelain'), /^ M "?writing/m);
});

test('a filing killed inside git\'s own move is finished by running it again', (t) => {
  const clean = vault(t);
  clean.run();
  const v = vault(t);
  v.run(ARGS, { STOP_ON: '^git mv', STOP_HOW: 'kill' });
  // what git leaves when it dies between renaming the file and writing its index
  mkdirSync(path.dirname(v.at(DEST)), { recursive: true });
  renameSync(v.at('inbox/dock.html'), v.at(DEST));
  const got = v.run();
  assert.equal(got.code, 0, got.err);
  assert.deepEqual(v.state(), clean.state());
});
