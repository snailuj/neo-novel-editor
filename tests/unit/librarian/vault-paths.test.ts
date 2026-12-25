// Rule: no librarian command writes outside the library, whatever linked folder or file a
// path goes through, and a write through a link that stays inside lands in the file the
// link leads to, with its mode.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { main } from '../../../src/librarian/cli.ts';
import { OutsideVault, inVault, writeAtomic } from '../../../src/librarian/vault-fs.ts';

const note = (body: string, head = '') => `<!doctype html>\n<title>Log</title>\n${head}<body>\n${body}\n</body>\n`;
const PROSE = Array.from({ length: 8 }, (_, i) => `<p>Tide ${i} came over the wall and went out again.</p>`).join('\n');
const FIELDS = JSON.stringify({ type: 'writing', draft_status: 'pantsing', role: ['writer'], provenance: { author: 'Ann' } });

/** A library in a folder of its own, with room beside it for what is outside. */
function vault(t: TestContext) {
  // the commands name the library by its real path, and a Mac's temp folder is behind a link
  const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'paths-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'vault');
  const out = path.join(base, 'outside');
  const at = (rel: string) => path.join(root, rel);
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(at(rel)), { recursive: true });
    writeFileSync(at(rel), text);
  };
  const link = (rel: string, to: string) => {
    mkdirSync(path.dirname(at(rel)), { recursive: true });
    symlinkSync(path.relative(path.dirname(at(rel)), to) || '.', at(rel));
  };
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=Ann', '-c', 'user.email=a@example.invalid', ...args], { encoding: 'utf8' });
  mkdirSync(out);
  mkdirSync(root);
  git('init', '-q');
  write('.gitignore', '_meta/infra/derived/\n');
  write('inbox/dock.html', note(PROSE));
  write('lore/Tides.html', note('<p>x</p>', '<meta name="type" content="subject">\n'));
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'capture');
  };
  const run = (...argv: string[]) => {
    let said = '';
    const code = main([...argv, '--vault', root], { stdout: (s) => { said += s; }, stderr: (s) => { said += s; }, env: {}, cwd: root });
    return { code, said };
  };
  /** Everything outside the library, names and words. */
  const outside = () => readdirSync(out, { recursive: true, encoding: 'utf8' }).sort()
    .map((rel) => [rel, statSync(path.join(out, rel)).isFile() ? readFileSync(path.join(out, rel), 'utf8') : '']);
  return { root, out, at, write, link, git, commit, run, outside, state: () => git('status', '--porcelain', '--untracked-files=all') };
}

test('setkey writes through no linked folder or file that leads out of the library', (t) => {
  const v = vault(t);
  writeFileSync(path.join(v.out, 'N.html'), note('<p>n</p>'));
  v.link('lore/ext', v.out);
  v.link('lore/Away.html', path.join(v.out, 'N.html'));
  const before = v.outside();
  for (const rel of ['lore/ext/N.html', 'lore/Away.html']) {
    const got = v.run('setkey', rel, 'type', 'subject');
    assert.equal(got.code, 1, got.said);
    assert.match(got.said, new RegExp(`Not written: ${rel} leads out of the library.*inside the library`));
  }
  assert.deepEqual(v.outside(), before);
  assert.equal(lstatSync(v.at('lore/Away.html')).isSymbolicLink(), true);
});

test('a write through a link inside the library lands in the file it leads to, and keeps its mode', (t) => {
  const v = vault(t);
  v.link('lore/Linked.html', v.at('lore/Tides.html'));
  v.link('lore/sub', v.at('lore'));
  chmodSync(v.at('lore/Tides.html'), 0o600);
  assert.equal(v.run('setkey', 'lore/Linked.html', 'stage', 'baby').code, 0);
  assert.equal(v.run('setkey', 'lore/sub/Tides.html', 'role', 'writer').code, 0);
  assert.equal(lstatSync(v.at('lore/Linked.html')).isSymbolicLink(), true);
  assert.match(readFileSync(v.at('lore/Tides.html'), 'utf8'), /content="baby"[\s\S]*content="writer"/);
  // Windows keeps no 0600: a writable file there reads back 0666
  if (process.platform !== 'win32') assert.equal(statSync(v.at('lore/Tides.html')).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(v.at('lore')).filter((f) => f.startsWith('.')), []);
});

test('the folder that holds the library is outside it, by name or through a link', (t) => {
  const v = vault(t);
  v.link('lore/up', path.dirname(v.root));
  for (const rel of ['..', 'lore/up', 'lore/up/outside', '.']) assert.throws(() => inVault(v.root, rel), OutsideVault, rel);
  // a name that only begins with two dots is inside
  for (const rel of ['..tides', 'lore/Tides.html']) assert.doesNotThrow(() => inVault(v.root, rel), rel);
});

test('a write leaves a mode the umask would not give', (t) => {
  const v = vault(t);
  chmodSync(v.at('lore/Tides.html'), 0o666);
  writeAtomic(v.root, 'lore/Tides.html', 'x\n');
  assert.equal(statSync(v.at('lore/Tides.html')).mode & 0o777, 0o666);
});

test('a filing whose destination or note goes through a link is refused before anything moves', (t) => {
  const v = vault(t);
  writeFileSync(path.join(v.out, 'keep.txt'), 'k');
  v.link('writing/ext', v.out);
  v.link('writing/gone', path.join(v.out, 'not-made'));
  v.link('writing/within', v.at('lore'));
  v.link('inbox/other.html', v.at('lore/Tides.html'));
  v.commit();
  const [before, state] = [v.outside(), v.state()];
  for (const [from, dest, why] of [
    ['inbox/dock.html', 'writing/ext/b.html', /writing\/ext\/b\.html leads out of the library/],
    ['inbox/dock.html', 'writing/gone/b.html', /leads out of the library/],
    ['inbox/dock.html', 'writing/within/b.html', /writing\/within\/b\.html goes through a link/],
    ['inbox/other.html', 'writing/b.html', /inbox\/other\.html goes through a link/],
  ] as const) {
    for (const more of [[], ['--dry-run']]) {
      const got = v.run('inbox', 'file', '--path', from, '--dest', dest, '--fields', FIELDS, ...more);
      assert.equal(got.code, 2, `${dest}: ${got.said}`);
      assert.match(got.said, why);
    }
  }
  assert.deepEqual(v.outside(), before);
  assert.equal(v.state(), state);
  assert.equal(existsSync(v.at('_meta/infra')), false);
});

test('--fix-links refuses a page that leads out of the library, and writes nothing', (t) => {
  const v = vault(t);
  writeFileSync(path.join(v.out, 'Linker.html'), note('<p><a href="../inbox/dock.html">d</a></p>'));
  v.link('lore/Linker.html', path.join(v.out, 'Linker.html'));
  v.commit();
  const [before, state] = [v.outside(), v.state()];
  const got = v.run('inbox', 'file', '--path', 'inbox/dock.html', '--dest', 'writing/b.html', '--fields', FIELDS, '--fix-links');
  assert.equal(got.code, 2, got.said);
  assert.match(got.said, /lore\/Linker\.html leads out of the library/);
  assert.deepEqual(v.outside(), before);
  assert.equal(v.state(), state);
});

test('no command that keeps a file under _meta/ writes it outside the library', (t) => {
  const v = vault(t);
  writeFileSync(path.join(v.out, 'MANIFEST.jsonl'), `${JSON.stringify({ dest: `${v.root}/lore/Tides.html`, method: 'split' })}\n`);
  v.link('_meta', v.out);
  v.commit();
  const before = v.outside();
  for (const argv of [
    ['record', '--src', 'drive:x', '--dest', 'lore/Tides.html', '--method', 'split'],
    ['retire', '--dest', 'lore/Old.html', '--reason', 'r'],
    ['move', '--from', 'lore/Old.html', '--to', 'lore/Tides.html', '--reason', 'r'],
    ['repair', '--apply'],
    ['inbox', 'decide', '--path', 'inbox/dock.html', '--decision', 'keep', '--reason', 'r'],
    ['ambient', 'tick'],
    ['inbox', 'file', '--path', 'inbox/dock.html', '--dest', 'writing/b.html', '--fields', FIELDS],
  ]) {
    const got = v.run(...argv);
    assert.ok(got.code === 3 || got.code === 2, `${argv.join(' ')}: ${got.code} ${got.said}`);
    assert.match(got.said, /leads out of the library/);
  }
  assert.deepEqual(v.outside(), before);
  assert.equal(existsSync(v.at('inbox/dock.html')), true);
});

test('relink writes no note while one it would write leads out of the library', (t) => {
  const v = vault(t);
  writeFileSync(path.join(v.out, 'Far.html'), note('<p>[[Tides]]</p>'));
  v.write('lore/Aft.html', note('<p>[[Tides]]</p>'));
  v.link('lore/Far.html', path.join(v.out, 'Far.html'));
  const before = v.outside();
  const got = v.run('relink', '--apply');
  assert.equal(got.code, 3, got.said);
  assert.match(got.said, /lore\/Far\.html leads out of the library/);
  assert.deepEqual(v.outside(), before);
  assert.match(readFileSync(v.at('lore/Aft.html'), 'utf8'), /\[\[Tides\]\]/);
});
