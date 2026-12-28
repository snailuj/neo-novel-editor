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

/** Two pages called Harbour, a note that links the one under writing/, and a picture. */
function contested(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'setkey-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  const HELD = '<link  rel="topic" href="../writing/w/Harbour.html">';
  write('lore/Harbour.html', '<title>Harbour</title>\n<body>\n<p>One.</p>\n</body>\n');
  write('writing/w/Harbour.html', '<title>Harbour</title>\n<body>\n<p>Two.</p>\n</body>\n');
  write('lore/Gate.html', '<title>Gate</title>\n<body>\n<p>Oak.</p>\n</body>\n');
  write('lore/chart.png', 'png');
  write('lore/Tide.html', `<title>Tide</title>\n${HELD}\n<body>\n<p>In.</p>\n</body>\n`);
  const run = (...argv: string[]) => {
    let out = '';
    let err = '';
    const code = main(['setkey', '--vault', root, ...argv], { stdout: (s) => { out += s; }, stderr: (s) => { err += s; }, env: {}, cwd: root });
    return { code, out, err };
  };
  const tide = () => readFileSync(path.join(root, 'lore/Tide.html'), 'utf8');
  const topics = () => tide().split('\n').filter((l) => /topic/.test(l));
  return { run, tide, topics, HELD };
}

test('no write of a topic moves one the note already holds to another page of the same name', (t) => {
  const { run, topics, HELD } = contested(t);
  assert.equal(run('lore/Tide.html', 'topics', '[[Gate]]', '--append').code, 0);
  assert.deepEqual(topics(), [HELD, '<link rel="topic" href="Gate.html">']);
});

test('no new topic is linked to one of two pages that answer to its name, and the log says so', (t) => {
  const { run, topics } = contested(t);
  run('lore/Tide.html', 'topics', '[[Gate]]');
  const got = run('lore/Tide.html', 'topics', '[[Harbour]]', '--append');
  assert.equal(got.code, 0);
  assert.deepEqual(topics(), ['<link rel="topic" href="Gate.html">', '<meta name="topics" content="[[Harbour]]">']);
  assert.match(got.err, /lore\/Tide\.html: \[\[Harbour\]\] names more than one page/);
});

test('a topic is linked only to a note, so a picture\'s name is written as a name and read back', (t) => {
  const { run, topics, HELD } = contested(t);
  assert.equal(run('lore/Tide.html', 'topics', '[[chart.png]]', '--append').code, 0);
  assert.deepEqual(topics(), [HELD, '<meta name="topics" content="[[chart.png]]">']);
});

test('a topic the note holds is not added again, whatever letter case names it', (t) => {
  const { run, topics, tide, HELD } = contested(t);
  run('lore/Tide.html', 'topics', '[[gate]]', '--append');
  const once = tide();
  // the second names a held tag that is not written as a new one would be
  for (const name of ['[[gate]]', '[[w/harbour]]']) {
    assert.equal(run('lore/Tide.html', 'topics', name, '--append').code, 0);
    assert.equal(tide(), once, name);
  }
  assert.deepEqual(topics(), [HELD, '<link rel="topic" href="Gate.html">']);
});

test('no append adds a topic the note holds under another letter case, page or no page', (t) => {
  const { run, topics, tide, HELD } = contested(t);
  run('lore/Tide.html', 'topics', '[[Unmade Ré]]', '--append');
  const once = tide();
  // the last with its accent as two code points
  for (const name of ['[[unmade ré]]', '[[UNMADE RÉ]]', '[[unmade re\u0301]]']) {
    assert.equal(run('lore/Tide.html', 'topics', name, '--append').code, 0);
    assert.equal(tide(), once, name);
  }
  run('lore/Tide.html', 'topics', '[[Unmade reef]]', '--append');
  assert.deepEqual(topics(), [HELD, '<meta name="topics" content="[[Unmade Ré]]">', '<meta name="topics" content="[[Unmade reef]]">']);
});

test('letter case counts for a value that is no link', (t) => {
  const { run, tide } = contested(t);
  run('lore/Tide.html', 'tags', 'ebb', '--append');
  run('lore/Tide.html', 'tags', 'Ebb', '--append');
  assert.equal(tide().split('name="tags"').length - 1, 2);
});

test('a nested key is refused here, though the properties block may write one', (t) => {
  const { run, read } = vault(t);
  const was = read();
  const got = run('lore/Harbour.html', 'pipeline.state', 'sent');
  assert.deepEqual([got.code, got.out.trim()], [1, 'Not written: `pipeline.state` is outside the vocabulary.']);
  assert.equal(read(), was);
});
