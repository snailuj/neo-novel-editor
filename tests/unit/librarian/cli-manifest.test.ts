// Rule: the manifest only ever grows by whole lines that hoard reads the same way, and a
// command that cannot say the truth about the files writes nothing; only `repair --apply`
// rewrites it, and only the absolute dests of this checkout.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { main } from '../../../src/librarian/cli.ts';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const PAGE = '<!doctype html>\n<title>Tides</title>\n<body>\n<p>High at noon.</p>\n</body>\n';
const NOTE = '---\ntype: source\n---\nLow at dusk.\n';

function vault(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'manifest-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  write('lore/Tides.html', PAGE);
  write('sources/dusk.md', NOTE);
  write('origin.txt', 'as it arrived\n');
  const run = (...argv: string[]) => {
    let out = '';
    let err = '';
    const code = main([...argv, '--vault', root], { stdout: (s) => { out += s; }, stderr: (s) => { err += s; }, env: {}, cwd: root });
    return { code, out, err };
  };
  const manifest = () => (existsSync(path.join(root, '_meta/MANIFEST.jsonl')) ? readFileSync(path.join(root, '_meta/MANIFEST.jsonl'), 'utf8') : '');
  const records = () => manifest().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  return { root, write, run, manifest, records };
}

test('record pins the bytes of the source and of the page, by the page\'s format', (t) => {
  const { run, records, manifest } = vault(t);
  const got = run('record', '--src', 'origin.txt', '--dest', 'lore/Tides.html', '--method', 'verbatim');
  assert.deepEqual([got.code, got.out], [0, 'recorded or already present\n']);
  assert.equal(run('record', '--src', 'drive:abc', '--src-file', 'origin.txt', '--dest', 'sources/dusk.md', '--method', 'verbatim', '--reviewed', '2026-12-01').code, 0);
  assert.equal(run('record', '--src', 'https://example.org/é', '--dest', 'sources/dusk.md', '--method', 'snapshot').code, 0);
  const [html, md, url] = records();
  assert.deepEqual(Object.keys(html!), ['src', 'dest', 'method', 'src_sha256', 'ingested_at', 'file_sha256']);
  assert.deepEqual([html!['src_sha256'], html!['file_sha256']], [sha('as it arrived\n'), sha(PAGE)]);
  assert.deepEqual([md!['src_sha256'], md!['body_sha256'], md!['reviewed']], [sha('as it arrived\n'), sha('Low at dusk.\n'), '2026-12-01']);
  assert.deepEqual([url!['src_sha256'], url!['body_sha256'], url!['file_sha256']], [null, undefined, undefined]);
  assert.match(String(html!['ingested_at']), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+\+00:00$/);
  assert.ok(manifest().includes('"src": "https://example.org/\\u00e9"'), 'as Python writes it');
  assert.equal(run('verify').code, 0);
});

test('a record already there is not written twice, and one for no page is not written at all', (t) => {
  const { run, records } = vault(t);
  const args = ['record', '--src', 'origin.txt', '--dest', 'lore/Tides.html', '--method', 'verbatim'];
  run(...args);
  assert.equal(run(...args).code, 0);
  assert.equal(records().length, 1);
  assert.equal(run('record', '--src', 'origin.txt', '--dest', 'lore/Gone.html', '--method', 'verbatim').code, 3);
  assert.equal(run('record', '--src', 'origin.txt', '--dest', 'lore/Tides.html', '--method', 'html').code, 2);
  assert.equal(run('record', '--dest', 'lore/Tides.html', '--method', 'split').code, 2);
  assert.equal(records().length, 1);
});

test('a line the manifest lacked its end is not joined to the next', (t) => {
  const { run, write, records } = vault(t);
  write('_meta/MANIFEST.jsonl', '{"dest": "lore/Tides.html", "method": "rename"}');
  run('record', '--src', 'origin.txt', '--dest', 'sources/dusk.md', '--method', 'split');
  assert.equal(records().length, 2);
});

test('retire tombstones a page that has gone, and refuses one that is there', (t) => {
  const { run, records } = vault(t);
  const present = run('retire', '--dest', 'lore/Tides.html', '--reason', 'renamed');
  assert.equal(present.code, 3);
  assert.match(present.err, /still exists/);
  assert.equal(records().length, 0);
  assert.equal(run('retire', '--dest', 'lore/Old.html', '--successor', 'lore/Tides.html', '--reason', 'renamed').out, 'retired\n');
  assert.equal(run('retire', '--dest', 'lore/Old.html', '--reason', 'again').out, 'duplicate -- skipped\n');
  assert.deepEqual(records().map((r) => ({ ...r, retired_at: null })),
    [{ dest: 'lore/Old.html', method: 'retire', successor: 'lore/Tides.html', reason: 'renamed', retired_at: null }]);
});

test('move carries the pin to the new path and repoints what named the old one', (t) => {
  const { root, write, run, records } = vault(t);
  run('record', '--src', 'origin.txt', '--dest', 'lore/Tides.html', '--method', 'verbatim');
  run('retire', '--dest', 'lore/Ebb.html', '--successor', 'lore/Tides.html', '--reason', 'merged');
  const early = run('move', '--from', 'lore/Tides.html', '--to', 'lore/Flood.html', '--reason', 'renamed');
  assert.equal(early.code, 3);
  assert.match(early.err, /still exists/);
  rmSync(path.join(root, 'lore/Tides.html'));
  assert.equal(run('move', '--from', 'lore/Tides.html', '--to', 'lore/Flood.html', '--reason', 'renamed').code, 3);
  assert.equal(records().length, 2);
  write('lore/Flood.html', PAGE);
  const got = run('move', '--from', 'lore/Tides.html', '--to', 'lore/Flood.html', '--reason', 'renamed');
  assert.deepEqual([got.code, got.out], [0, 'moved lore/Tides.html -> lore/Flood.html (2 record(s), 1 successor(s) repointed)\n']);
  const [, , tomb, carried, repointed] = records();
  assert.deepEqual([tomb!['method'], tomb!['dest'], tomb!['successor']], ['retire', 'lore/Tides.html', null]);
  assert.deepEqual([carried!['dest'], carried!['moved_from'], carried!['file_sha256']], ['lore/Flood.html', 'lore/Tides.html', sha(PAGE)]);
  assert.deepEqual([repointed!['dest'], repointed!['successor']], ['lore/Ebb.html', 'lore/Flood.html']);
  assert.equal(run('verify').code, 0);
  assert.equal(run('move', '--from', 'lore/Tides.html', '--to', 'lore/Flood.html', '--reason', 'twice').code, 3);
});

test('repair rewrites this checkout\'s absolute dests with --apply, and only then', (t) => {
  const { root, write, run, manifest, records } = vault(t);
  // a Windows root holds backslashes, so the dest is escaped as JSON; the rest is spelled as the librarian writes it
  const line = (dest: string) => `{"dest": ${JSON.stringify(dest)}, "method": "rename", "reason": "caf\\u00e9"}\n`;
  const before = line(`${root}/lore/Tides.html`) + line('/elsewhere/x.html');
  write('_meta/MANIFEST.jsonl', before);
  const report = run('repair');
  assert.equal(report.code, 1);
  assert.match(report.out, /dest absolute -> vault-relative: .*lore\/Tides.html -> lore\/Tides.html/);
  assert.match(report.out, /NOT under .*: \/elsewhere\/x.html/);
  assert.equal(manifest(), before);
  assert.equal(run('repair', '--apply').code, 0);
  assert.equal(manifest(), line('lore/Tides.html') + line('/elsewhere/x.html'));
  assert.equal(run('repair', '--apply').code, 1, 'the stranded one is still to fix elsewhere');
  write('_meta/MANIFEST.jsonl', line('lore/Tides.html'));
  assert.equal(run('repair', '--apply').code, 0);
  assert.equal(records().length, 1);
});

/** Renames a page on the disk and records the move, with the manifest verified after it. */
function mover(v: ReturnType<typeof vault>) {
  return (from: string, to: string, reason = 'renamed') => {
    renameSync(path.join(v.root, from), path.join(v.root, to));
    const got = v.run('move', '--from', from, '--to', to, '--reason', reason);
    assert.equal(got.code, 0, got.err);
    assert.equal(v.run('verify').out, '', `after ${from} -> ${to}: ${v.manifest()}`);
    return got.out;
  };
}

test('however often a page is moved, and back, the manifest verifies and every move is said', (t) => {
  const places = ['lore/Tides.html', 'lore/Flood.html', 'lore/Neap.html'] as const;
  for (const filed of [true, false]) {
    for (const route of [[0, 1, 2], [0, 1, 0], [0, 1, 0, 1], [0, 1, 2, 0]]) {
      const v = vault(t);
      if (filed) v.run('record', '--src', 'origin.txt', '--dest', places[0], '--method', 'verbatim');
      else v.write('_meta/MANIFEST.jsonl', '');
      const move = mover(v);
      for (let i = 1; i < route.length; i++) {
        const before = v.records().length;
        const said = move(places[route[i - 1]!]!, places[route[i]!]!);
        const wrote = v.records().length - before;
        assert.equal(wrote, filed || i > 1 ? 2 : 1, `${filed} ${route.join()} step ${i}`);
        assert.match(said, new RegExp(`\\(${wrote} record\\(s\\)`));
      }
      const last = v.records().at(-1)!;
      assert.deepEqual([last['dest'], last['file_sha256']], [places[route.at(-1)!], filed ? sha(PAGE) : undefined]);
    }
  }
});

test('a move run again adds nothing, and one that wrote only its first line is finished', (t) => {
  for (const filed of [true, false]) {
    const v = vault(t);
    v.run('record', '--src', 'origin.txt', '--dest', filed ? 'lore/Tides.html' : 'sources/dusk.md', '--method', 'split');
    v.run('retire', '--dest', 'lore/Ebb.html', '--successor', 'lore/Tides.html', '--reason', 'merged');
    const move = mover(v);
    move('lore/Tides.html', 'lore/Flood.html');
    const whole = v.records();
    const again = () => v.run('move', '--from', 'lore/Tides.html', '--to', 'lore/Flood.html', '--reason', 'renamed');
    assert.equal(again().out, 'moved lore/Tides.html -> lore/Flood.html (0 record(s), 0 successor(s) repointed)\n');
    assert.deepEqual(v.records(), whole);
    if (!filed) continue;
    const lines = v.manifest().split('\n');
    v.write('_meta/MANIFEST.jsonl', `${lines.slice(0, 3).join('\n')}\n`);
    assert.equal(v.run('move', '--from', 'lore/Tides.html', '--to', 'lore/Flood.html', '--reason', 'another').code, 3, 'not the move that was cut short');
    assert.equal(again().code, 0);
    assert.deepEqual(v.records(), whole);
  }
});

test('a move writes all its lines at once', (t) => {
  const v = vault(t);
  v.run('record', '--src', 'origin.txt', '--dest', 'lore/Tides.html', '--method', 'verbatim');
  v.run('retire', '--dest', 'lore/Ebb.html', '--successor', 'lore/Tides.html', '--reason', 'merged');
  renameSync(path.join(v.root, 'lore/Tides.html'), path.join(v.root, 'lore/Flood.html'));
  const appends = t.mock.method(fs, 'appendFileSync');
  syncBuiltinESMExports();
  t.after(() => {
    appends.mock.restore();
    syncBuiltinESMExports();
  });
  v.run('move', '--from', 'lore/Tides.html', '--to', 'lore/Flood.html', '--reason', 'renamed');
  assert.equal(appends.mock.callCount(), 1);
  assert.equal(v.records().length, 5);
});
