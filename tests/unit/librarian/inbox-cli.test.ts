// Rule: the inbox commands read the clock and the history from git, write only what they
// say they wrote, stage it and never commit; a refusal leaves the repository as it was.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { main } from '../../../src/librarian/cli.ts';

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const html = (body: string, head = '') => `<!doctype html>\n<meta charset="utf-8">\n<title>Harbour log</title>\n${head}<body>\n${body}\n</body>\n`;
const PROSE = Array.from({ length: 8 }, (_, i) => `<p>Tide ${i} came over the wall and went out again before the gate shut.</p>`).join('\n\n');
const WRITING = JSON.stringify({ type: 'writing', draft_status: 'pantsing', role: ['writer'], provenance: { author: 'Ann' } });
const DAY = 86_400_000;

function vault(t: TestContext, notes: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'inbox-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (args: string[], at = new Date(Date.now() - 10 * DAY), who = 'Ann') => execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_DATE: at.toISOString(), GIT_COMMITTER_DATE: at.toISOString(), GIT_AUTHOR_NAME: who, GIT_AUTHOR_EMAIL: 'a@example.invalid', GIT_COMMITTER_NAME: who, GIT_COMMITTER_EMAIL: 'a@example.invalid' },
  });
  const write = (rel: string, text: string | Buffer) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  const commit = (at?: Date, who?: string) => {
    git(['add', '-A']);
    git(['commit', '-qm', 'capture'], at, who);
  };
  git(['init', '-q']);
  write('.gitignore', '_meta/infra/derived/\n');
  write('_meta/LOG.md', '');
  for (const [rel, text] of Object.entries(notes)) write(rel, text);
  commit();
  const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
  const run = (...argv: string[]) => {
    let out = '';
    let err = '';
    const code = main([...argv, '--vault', root], { stdout: (s) => { out += s; }, stderr: (s) => { err += s; }, env: {}, cwd: root });
    return { code, out, err };
  };
  const state = () => git(['status', '--porcelain', '--untracked-files=all']);
  return { root, git, write, commit, read, run, state };
}

type Vault = ReturnType<typeof vault>;
const states = (v: Vault, ...args: string[]) => Object.fromEntries((JSON.parse(v.run('inbox', 'status', '--json', ...args).out) as { path: string; state: string }[]).map((r) => [r.path, r.state]));

// Windows refuses " in a file name; an apostrophe is still a name that a command line can misread
const ODD = `inbox/old ${process.platform === 'win32' ? "'quoted'" : '"quoted"'} né.html`;

test('status takes each note\'s clock from its last commit', (t) => {
  const v = vault(t, { [ODD]: html('<p>a</p>'), 'inbox/edited.md': 'b\n', 'inbox/sub/deep.md': 'c\n', 'inbox/.debris': 'x', 'lore/x.md': 'x\n' });
  v.write('inbox/fresh.md', 'd\n');
  v.write('inbox/edited.md', 'b, appended\n');
  v.commit(new Date(Date.now() - DAY / 6));
  v.write('inbox/sub/deep.md', 'c, not committed\n');
  v.write('inbox/untracked.html', html('<p>e</p>'));
  v.write('inbox/photo.jpg', Buffer.from([0xff, 0xd8]));
  assert.deepEqual(states(v), {
    'inbox/edited.md': 'settling', 'inbox/fresh.md': 'settling', [ODD]: 'ready', 'inbox/photo.jpg': 'settling',
    'inbox/sub/deep.md': 'settling', 'inbox/untracked.html': 'settling',
  });
  assert.equal(states(v, '--quiet-hours', '1')['inbox/edited.md'], 'ready');
  const got = v.run('inbox', 'status');
  assert.equal(got.code, 0);
  assert.match(got.out, new RegExp(`^ready {9}${ODD.replaceAll('.', '\\.')} {2}\\(quiet for 240\\.0h\\)$`, 'm'));
  assert.equal(v.run('inbox', 'status', '--quiet-hours', 'soon').code, 2);
});

test('decide appends one line, which status obeys, and refuses what is not an inbox note', (t) => {
  const v = vault(t, { 'inbox/list.md': 'milk\n', 'inbox/idea.html': html('<p>half</p>') });
  const got = v.run('inbox', 'decide', '--path', 'inbox/list.md', '--decision', 'keep', '--reason', 'running list');
  assert.equal(got.code, 0);
  v.run('inbox', 'decide', '--path', 'inbox/idea.html', '--decision', 'defer', '--reason', 'unfinished', '--by', 'Ann');
  const lines = v.read('_meta/INBOX-DECISIONS.jsonl').trim().split('\n').map((l) => JSON.parse(l) as Record<string, string>);
  assert.deepEqual(lines.map((l) => [l['path'], l['decision'], l['by'], l['sha256']]),
    [['inbox/list.md', 'keep', 'librarian', undefined], ['inbox/idea.html', 'defer', 'Ann', sha(v.read('inbox/idea.html'))]]);
  assert.equal(got.out, `${v.read('_meta/INBOX-DECISIONS.jsonl').split('\n')[0]}\n`);
  assert.deepEqual(states(v), { 'inbox/idea.html': 'deferred', 'inbox/list.md': 'kept' });
  assert.equal(v.run('inbox', 'decide', '--path', 'lore/x.md', '--decision', 'keep', '--reason', 'x').code, 3);
  assert.equal(v.run('inbox', 'decide', '--path', 'inbox/list.md', '--decision', 'drop', '--reason', 'x').code, 2);
  assert.equal(v.read('_meta/INBOX-DECISIONS.jsonl').trim().split('\n').length, 2);
});

test('facts reads the history, the vault and the manifest', (t) => {
  const v = vault(t, { 'inbox/a.html': html('<p>[[Nobody]]</p>'), 'lore/x.md': '---\ntype: subject\n---\nx\n' });
  v.write('inbox/a.html', html('<p>[[Nobody]], again</p>'));
  v.commit(undefined, 'Keeper');
  const got = v.run('inbox', 'facts', '--path', 'inbox/a.html', '--path', './inbox//a.html');
  assert.equal(got.code, 0);
  const sheet = (JSON.parse(got.out) as Record<string, any>)['inbox/a.html'];
  assert.deepEqual([sheet.commit_authors, sheet.manifest, sheet.sha256, sheet.links.dangling], [['Keeper', 'Ann'], 'not ingested', sha(v.read('inbox/a.html')), ['Nobody']]);
  v.write('inbox/pic.jpg', 'jpeg');
  v.write('writing/shows.html', html('<p><img src="../inbox/pic.jpg"></p>'));
  const picture = JSON.parse(v.run('inbox', 'facts', '--path', 'inbox/pic.jpg').out) as Record<string, any>;
  assert.deepEqual(picture['inbox/pic.jpg'].linked_from, ['writing/shows.html']);
  assert.equal(v.run('inbox', 'facts').code, 2);
  assert.equal(v.run('inbox', 'facts', '--path', 'inbox/gone.md').code, 3);
});

function filing(t: TestContext) {
  const note = html(`<h1>Harbour log</h1>\n\n<p>See <a href="../lore/Tides.html">the tides</a>.</p>\n\n${PROSE}`, '<meta name="settle_hours" content="0">\n');
  const v = vault(t, {
    'inbox/dock.html': note,
    'lore/Tides.html': html('<p>x</p>', '<meta name="type" content="subject">\n'),
    'lore/Linker.html': html('<p><a href="../inbox/dock.html">the dock</a></p>'),
  });
  const file = (...more: string[]) => v.run('inbox', 'file', '--path', 'inbox/dock.html', '--dest', 'writing/quay/Harbour log.html', '--fields', WRITING, ...more);
  return { ...v, note, file };
}

test('file moves the note with its history, records it and stages, and never commits', (t) => {
  const v = filing(t);
  const before = v.git(['rev-parse', 'HEAD']);
  const got = v.file();
  assert.equal(got.code, 0, got.err);
  const said = JSON.parse(got.out) as Record<string, any>;
  assert.deepEqual(Object.keys(said), ['path', 'dest', 'src_sha256', 'legacy_moved', 'aliases_added', 'created', 'relink_needed', 'lint', 'lint_fails',
    'gate_sees_move', 'src_copy', 'recorded', 'staged']);
  assert.deepEqual([said.gate_sees_move, said.recorded, said.relink_needed, said.aliases_added], [true, true, ['lore/Linker.html'], ['dock']]);
  assert.deepEqual(said.staged, ['_meta/MANIFEST.jsonl', 'inbox/dock.html', 'writing/quay/Harbour log.html']);
  assert.equal(v.git(['rev-parse', 'HEAD']), before);
  assert.equal(v.state(), 'A  _meta/MANIFEST.jsonl\nR  inbox/dock.html -> "writing/quay/Harbour log.html"\n');
  const page = v.read('writing/quay/Harbour log.html');
  assert.equal(page.slice(page.indexOf('<body>')), v.note.slice(v.note.indexOf('<body>')).replace('../lore/', '../../lore/'));
  assert.match(page, new RegExp(`<meta name="created" content="${new Date(Date.now() - 10 * DAY).toISOString().slice(0, 10)}">`));
  assert.equal(v.read(said.src_copy), v.note);
  assert.equal(said.src_copy, `_meta/infra/derived/ambient/filed/${sha(v.note)}.html`);
  const record = JSON.parse(v.read('_meta/MANIFEST.jsonl')) as Record<string, string>;
  assert.deepEqual([record['src'], record['dest'], record['method'], record['src_sha256'], record['file_sha256']],
    ['inbox/dock.html', 'writing/quay/Harbour log.html', 'verbatim', sha(v.note), sha(page)]);
  assert.equal(v.run('verify').code, 0);
  v.commit();
  assert.match(v.git(['log', '--follow', '--format=%s', '--name-only', '--', 'writing/quay/Harbour log.html']), /inbox\/dock\.html/);
  assert.equal(v.run('verify').code, 0);
  assert.equal(v.read('lore/Linker.html').includes('../inbox/dock.html'), true);
});

test('--fix-links corrects the addresses that led to the note, and stages them', (t) => {
  const v = filing(t);
  const got = v.file('--fix-links');
  assert.equal(got.code, 0, got.err);
  const said = JSON.parse(got.out) as Record<string, any>;
  assert.deepEqual([said.relink_needed, said.links_fixed], [[], ['lore/Linker.html']]);
  assert.ok(said.staged.includes('lore/Linker.html'));
  assert.equal(v.read('lore/Linker.html'), html('<p><a href="../writing/quay/Harbour%20log.html">the dock</a></p>'));
  assert.match(v.state(), /^M {2}lore\/Linker\.html$/m);
});

test('--fix-links will not stage a page with words not yet committed', (t) => {
  const v = filing(t);
  v.write('lore/Linker.html', html('<p>new words <a href="../inbox/dock.html">the dock</a></p>'));
  const before = v.state();
  const got = v.file('--fix-links');
  assert.equal(got.code, 2);
  assert.match(got.err, /refused: .*lore\/Linker\.html has uncommitted changes/);
  assert.equal(v.state(), before);
});

test('a refusal changes nothing, and a dry run prints the page and changes nothing', (t) => {
  const v = filing(t);
  const file = (dest: string, fields = WRITING, ...more: string[]) => v.run('inbox', 'file', '--path', 'inbox/dock.html', '--dest', dest, '--fields', fields, ...more);
  const before = v.state();
  for (const [got, why] of [
    [file('lore/Tides.html'), /refused: lore\/Tides\.html already exists/], [file('writing/n.html', '{not json'), /refused: --fields is not JSON/],
    [file('lore/n.html', '{"type": "lore"}'), /refused: lint would fail on the filed page: .*FM10/s],
  ] as const) {
    assert.equal(got.code, 2);
    assert.match(got.err, why);
    assert.equal(v.state(), before);
  }
  const dry = file('writing/n.html', WRITING, '--dry-run');
  assert.equal(dry.code, 0);
  assert.ok(dry.out.startsWith('<!doctype html>\n') && dry.out.endsWith('</body>\n'));
  assert.match(dry.err, /"dest": "writing\/n.html"/);
  assert.equal(file('lore/n.html', '{"type": "lore"}', '--dry-run').code, 1);
  assert.equal(v.state(), before);
  assert.equal(existsSync(path.join(v.root, '_meta/infra')), false);
});

test('a note that is only half committed is refused before anything moves', (t) => {
  const v = filing(t);
  v.write('inbox/dock.html', html(`${PROSE}\n<p>still writing</p>`));
  const before = v.state();
  assert.match(v.file().err, /uncommitted changes/);
  assert.equal(v.state(), before);
});

test('tick writes the work order, says so by its exit code, and keeps facts at one HEAD', (t) => {
  const v = vault(t, { 'inbox/a.md': 'A note.\n', 'inbox/b.html': html('<p>b</p>') });
  const got = v.run('ambient', 'tick', '--max-inbox', '1');
  assert.equal(got.code, 1);
  const file = path.join(v.root, '_meta/infra/derived/ambient/work-order.json');
  assert.equal(got.out, `inbox: 2 ready; batch 1, held back 1\nwork order: ${file}\n`);
  const order = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual([order.head, order.inbox.batch[0].path, order.inbox.batch[0].facts.sha256], [v.git(['rev-parse', 'HEAD']).trim(), 'inbox/a.md', sha('A note.\n')]);
  order.inbox.batch[0].facts.marked = true;
  writeFileSync(file, JSON.stringify(order));
  const again = v.run('ambient', 'tick', '--json', '--max-inbox', '1');
  assert.equal((JSON.parse(again.out) as typeof order).inbox.batch[0].facts.marked, true);
  assert.equal(again.out, readFileSync(file, 'utf8'));
  for (const rel of ['inbox/a.md', 'inbox/b.html']) v.run('inbox', 'decide', '--path', rel, '--decision', 'keep', '--reason', 'x');
  assert.equal(v.run('ambient', 'tick').code, 0);
  assert.equal(v.run('ambient', 'tick', '--dispatch', 'sh').code, 2);
});

test('a marker is held until its media is here whole, and the hash is kept', (t) => {
  const v = vault(t);
  const store = mkdtempSync(path.join(tmpdir(), 'media-'));
  t.after(() => rmSync(store, { recursive: true, force: true }));
  const media = path.join(store, 'memo.m4a');
  writeFileSync(media, 'audio');
  const marker = (hash: string) => `# Media arrived\n\n- file: ${media}\n- size: 5 bytes\n- sha256: ${hash}\n`;
  v.write('inbox/media-arrived-good.md', marker(sha('audio')));
  v.write('inbox/media-arrived-bad.md', marker(sha('other')));
  v.commit();
  assert.deepEqual(states(v), { 'inbox/media-arrived-bad.md': 'held', 'inbox/media-arrived-good.md': 'media-marker' });
  const cache = JSON.parse(v.read('_meta/infra/derived/ambient/media-hashes.json')) as Record<string, { sha256: string }>;
  assert.equal(cache[media]!.sha256, sha('audio'));
  v.write('_meta/infra/derived/ambient/media-hashes.json', JSON.stringify({ [media]: { ...cache[media], sha256: sha('other') } }));
  assert.equal(states(v)['inbox/media-arrived-bad.md'], 'media-marker', 'an unchanged file is not hashed again');
});

test('a move git cannot pair is said to be unseen by the gate', (t) => {
  const v = vault(t, { 'inbox/scrap.html': html('<p>Low tide.</p>') });
  const tags = Array.from({ length: 40 }, (_, i) => `harbour-${i}`);
  const got = v.run('inbox', 'file', '--path', 'inbox/scrap.html', '--dest', 'writing/quay/Low tide.html', '--fields', JSON.stringify({ ...JSON.parse(WRITING), tags }));
  assert.equal(got.code, 0, got.err);
  assert.equal((JSON.parse(got.out) as Record<string, unknown>)['gate_sees_move'], false);
  assert.match(v.state(), /^A {2}"?writing\/quay\/Low tide\.html"?$/m);
  assert.match(v.state(), /^D {2}inbox\/scrap\.html$/m);
});
