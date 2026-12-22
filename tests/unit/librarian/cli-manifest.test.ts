// Rule: the manifest only ever grows by whole lines that hoard reads the same way, and a
// command that cannot say the truth about the files writes nothing; only `repair --apply`
// rewrites it, and only the absolute dests of this checkout.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
  const line = (dest: string) => `{"dest": "${dest}", "method": "rename", "reason": "caf\\u00e9"}\n`;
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
