// Ripple's command line on made-up pages in a repository of its own. The rule: what a judge
// has already seen is not asked again, and nothing but ripple's own files is written.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { DEFAULT_BRIEF } from '../../src/hoard/ripple/engine.ts';
import { sha256 } from '../../src/hoard/ripple/rulings.ts';
import type { Scan } from '../../src/hoard/ripple/cli.ts';
import { isolateGitConfig, tempDir } from './server/history/git-support.ts';

const CLI = path.join(import.meta.dirname, '../../src/hoard/ripple/cli.ts');
const EARLY = '2026-01-02T03:04:05Z';
const LATER = '2026-02-02T03:04:05Z';
const html = (body: string, meta = '') => `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>A page</title>\n${meta}</head>\n<body>\n${body}\n</body>\n</html>\n`;

function vault(t: TestContext) {
  isolateGitConfig(t, { name: 'Ann', email: 'ann@example.com' });
  const root = tempDir(t, 'ripple-cli-');
  const git = (args: string[], at = EARLY) => execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
  });
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  const commit = (at?: string) => { git(['add', '-A']); git(['commit', '-qm', 'words'], at); };
  const run = (...argv: string[]) => spawnSync(process.execPath, [CLI, ...argv, '--vault', root], { encoding: 'utf8' });
  const scan = (...argv: string[]): Scan => {
    const { stdout, stderr, status } = run('scan', '--json', ...argv);
    assert.equal(status, 0, stderr);
    return JSON.parse(stdout) as Scan;
  };
  git(['init', '-q']);
  return { root, git, write, commit, run, scan };
}

/** A diary that names a tower, rippled in January; the tower's page came in February. */
function diary(t: TestContext) {
  const v = vault(t);
  v.write('writing/Diary.html', html('<p>We climbed the Glass Tower at noon.</p>'));
  v.write('.neo/ripple/seen.jsonl', `${JSON.stringify({ page: 'writing/Diary.html', at: '2026-01-20T00:00:00Z' })}\n`);
  v.commit();
  v.write('lore/Glass Tower.html', html('<p>A tower.</p>'));
  v.commit(LATER);
  return v;
}

const FLAGGED = [{ page: 'writing/Diary.html', names: ['lore/Glass Tower.html'] }];

test('a scan finds the note, writes nothing, and --ask writes one packet for it', (t) => {
  const v = diary(t);
  assert.deepEqual(v.scan(), { flagged: FLAGGED, packets: [] });
  assert.equal(v.git(['status', '--porcelain']), '', 'a scan only looks');
  const [packet, ...rest] = v.scan('--ask').packets;
  assert.deepEqual(rest, []);
  assert.match(readFileSync(packet!, 'utf8'), /links none of them: \[\[Glass Tower\]\] \(lore\/Glass Tower\.html\)/);
  assert.deepEqual(v.scan('--ask').packets, [packet], 'asked again, the same packet waits');
  const written = v.git(['status', '--porcelain', '-uall']).split('\n').filter(Boolean).map((l) => l.slice(3));
  assert.ok(written.length && written.every((f) => f.startsWith('.neo/')), written.join(', '));
});

test('once the judge has answered, the note is not flagged again', (t) => {
  const v = diary(t);
  const [packet] = v.scan('--ask').packets;
  const status = JSON.parse(v.run('status', '--json').stdout) as { jobs: { packet: string; answer: string }[] };
  assert.deepEqual(status.jobs.map((j) => j.packet), [packet]);
  const echo = 'When you are unsure, say nothing about the page: the writer would rather miss a ripple than undo a wrong one.';
  const lines = [
    { kind: 'preflight', brief_sha256: sha256(DEFAULT_BRIEF), echo, model: 'a-judge' },
    { kind: 'nothing', target: 'Glass Tower', reason: 'The diary adds nothing.' },
  ];
  mkdirSync(path.dirname(status.jobs[0]!.answer), { recursive: true });
  writeFileSync(status.jobs[0]!.answer, lines.map((l) => JSON.stringify(l)).join('\n'));
  const ran = v.run('run', '--librarian', 'librarian@example.com');
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.deepEqual(v.scan().flagged, []);
});

test('a page is as old as the file it was renamed or converted from', (t) => {
  const v = vault(t);
  v.write('writing/Diary.html', html('<p>We climbed the Glass Tower and swam in Mirror Lake.</p>'));
  v.write('lore/Tower.html', html('<p>A tower that has stood since the first winter anyone recalls.</p>'));
  v.write('lore/Mirror Lake.md', 'A lake.\n');
  v.write('.neo/ripple/seen.jsonl', `${JSON.stringify({ page: 'writing/Diary.html', at: '2026-01-20T00:00:00Z' })}\n`);
  v.commit();
  renameSync(path.join(v.root, 'lore/Tower.html'), path.join(v.root, 'lore/Glass Tower.html'));
  rmSync(path.join(v.root, 'lore/Mirror Lake.md'));
  v.write('lore/Mirror Lake.html', html('<p>A lake.</p>'));
  v.write('_meta/infra/docs/ownership/html-conversion.jsonl', `${JSON.stringify({ path: 'lore/Mirror Lake.html', from: 'lore/Mirror Lake.md', owners: [] })}\n`);
  v.commit(LATER);
  assert.deepEqual(v.scan().flagged, []);
});

test('--limit leaves the rest for next time, and a note set aside is never asked about', (t) => {
  const v = diary(t);
  v.write('sources/Letter.html', html('<p>The Glass Tower again.</p>'));
  v.write('sources/Memo.html', html('<p>The Glass Tower once more.</p>'));
  v.write('.neo/ripple/seen.jsonl', `${JSON.stringify({ page: 'sources/Memo.html', skip: true })}\n`);
  v.commit(LATER);
  const { flagged, packets } = v.scan('--ask', '--limit', '1');
  assert.deepEqual(flagged.map((f) => f.page), ['sources/Letter.html', 'writing/Diary.html']);
  assert.equal(packets.length, 1);
});

test('a shallow clone and a wrong command are refused', (t) => {
  const v = diary(t);
  const shallow = path.join(tempDir(t, 'ripple-shallow-'), 'copy');
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${v.root}`, shallow], { stdio: 'pipe' });
  const refused = spawnSync(process.execPath, [CLI, 'scan', '--vault', shallow], { encoding: 'utf8' });
  assert.equal(refused.status, 3);
  assert.match(refused.stderr, /shallow clone/);
  assert.equal(v.run('sweep').status, 2);
  assert.equal(v.run('run').status, 2, 'run needs the librarian');
  assert.equal(v.run('scan', '--limit', 'none').status, 2);
});
