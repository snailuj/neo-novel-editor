// Rule: `setkey` leaves the note on disk with the one property written, or untouched with
// the reason said.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { main } from '../../../src/librarian/cli.ts';

const NOTE = '<!doctype html>\r\n<title>Harbour</title>\r\n<meta name="type" content="lore">\r\n<body>\r\n<p>Timber.</p>\r\n</body>\r\n';

function vault(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'setkey-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'lore'));
  writeFileSync(path.join(root, 'lore/Harbour.html'), NOTE);
  writeFileSync(path.join(root, 'lore/Tide Table.html'), '<title>Tide Table</title><body></body>');
  const run = (...argv: string[]) => {
    let out = '';
    const code = main(['setkey', '--vault', root, ...argv], { stdout: (s) => { out += s; }, stderr: (s) => { out += s; }, env: {}, cwd: root });
    return { code, out };
  };
  return { run, read: () => readFileSync(path.join(root, 'lore/Harbour.html'), 'utf8') };
}

test('a value is written, and the note keeps its line ends', (t) => {
  const { run, read } = vault(t);
  assert.equal(run('lore/Harbour.html', 'type', 'subject').code, 0);
  assert.match(read(), /<meta name="type" content="subject">[\s\S]*<meta name="modified" content="\d{4}-\d\d-\d\d">/);
  assert.ok(read().endsWith('<body>\r\n<p>Timber.</p>\r\n</body>\r\n'));
});

test('a topic is written as a link to its page', (t) => {
  const { run, read } = vault(t);
  assert.equal(run('--append', 'lore/Harbour.html', 'topics', '[[tide table]]').code, 0);
  assert.match(read(), /<link rel="topic" href="Tide%20Table\.html">/);
  assert.doesNotMatch(read(), /modified/);
});

test('a refusal leaves the note alone and says why', (t) => {
  const { run, read } = vault(t);
  for (const [argv, why] of [
    [['lore/Harbour.html', 'mood', 'grim'], /outside the vocabulary/], [['lore/Nobody.html', 'type', 'lore'], /no file/],
    [['../other.html', 'type', 'lore'], /no file/], [['--append', 'lore/Harbour.html', 'type', 'lore'], /no list/],
  ] as const) {
    const got = run(...argv);
    assert.equal(got.code, 1);
    assert.match(got.out, why);
  }
  assert.equal(run('lore/Harbour.html', 'type').code, 2);
  assert.equal(read(), NOTE);
});
