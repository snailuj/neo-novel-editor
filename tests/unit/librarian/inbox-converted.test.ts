// Rule: a commit that converted a note is not an event in that note's life, and the note's
// history goes on in the file it came from. All names and words are made up.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { main } from '../../../src/librarian/cli.ts';
import { isolateGitConfig, tempDir } from '../server/history/git-support.ts';

const RECORD = '_meta/infra/docs/ownership/html-conversion.jsonl';
const LIBRARIAN = 'Librarian';
const html = (body: string) => `<!doctype html>\n<meta charset="utf-8">\n<title>A note</title>\n<body>\n${body}\n</body>\n`;
/** A minute or so before now: well inside the quiet window. */
const justNow = () => new Date(Math.floor(Date.now() / 1000 - 60) * 1000).toISOString().replace('.000', '');
const LONG_AGO = '2026-01-02T03:04:05Z';

function vault(t: TestContext) {
  isolateGitConfig(t, null);
  const root = tempDir(t, 'inbox-converted-');
  const git = (args: string[], who = 'Ann', at = LONG_AGO) => execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8', stdio: 'pipe',
    env: {
      ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at, GIT_AUTHOR_NAME: who, GIT_COMMITTER_NAME: who,
      GIT_AUTHOR_EMAIL: `${who.toLowerCase()}@example.com`, GIT_COMMITTER_EMAIL: `${who.toLowerCase()}@example.com`,
    },
  });
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  const commit = (who?: string, at?: string) => {
    git(['add', '-A']);
    git(['commit', '-qm', 'words'], who, at);
  };
  /** As a converter does it: each X.md gone, X.html there, and the record replaced by this commit's rows. */
  const convert = (notes: string[], at = justNow()) => {
    const rows = notes.map((from) => {
      const page = from.replace(/\.md$/, '.html');
      rmSync(path.join(root, from));
      write(page, html(`<p>Words of ${from}.</p>`));
      return JSON.stringify({ path: page, from, owners: [[5, 5, 'Ann']] });
    });
    write(RECORD, `${rows.join('\n')}\n`);
    commit(LIBRARIAN, at);
  };
  const run = (...argv: string[]) => {
    let out = '';
    let err = '';
    const code = main([...argv, '--vault', root], { stdout: (s) => { out += s; }, stderr: (s) => { err += s; }, env: {}, cwd: root });
    return { code, out, err };
  };
  const rows = () => {
    const got = run('inbox', 'status', '--json');
    assert.equal(got.code, 0, got.err);
    return Object.fromEntries((JSON.parse(got.out) as { path: string; state: string; last_commit: string }[]).map((r) => [r.path, [r.state, r.last_commit]]));
  };
  git(['init', '-q']);
  return { root, git, write, commit, convert, run, rows };
}

test('a conversion is no edit: each note keeps the clock of the file it came from', (t) => {
  const v = vault(t);
  for (const name of ['Tide', 'Buoy', 'Rope']) v.write(`inbox/${name}.md`, `The ${name}.\n`);
  v.commit();
  const at = justNow();
  // the same commit mends a link in a note it does not convert, which is an edit of that one
  v.write('inbox/Rope.md', 'The Rope, mended.\n');
  v.convert(['inbox/Tide.md'], at);
  // a later conversion replaces the record with its own rows
  v.convert(['inbox/Buoy.md'], at);
  assert.deepEqual(v.rows(), {
    'inbox/Buoy.html': ['ready', LONG_AGO], 'inbox/Rope.md': ['settling', at], 'inbox/Tide.html': ['ready', LONG_AGO],
  });
});

test('a later commit on the page is an edit', (t) => {
  const v = vault(t);
  v.write('inbox/Tide.md', 'The tide.\n');
  v.commit();
  v.convert(['inbox/Tide.md']);
  const at = justNow();
  v.write('inbox/Tide.html', html('<p>More on the tide.</p>'));
  v.commit('Ann', at);
  assert.deepEqual(v.rows(), { 'inbox/Tide.html': ['settling', at] });
});

test('a new note under the old name is not the converted note going on', (t) => {
  const v = vault(t);
  v.write('inbox/Untitled.md', 'First.\n');
  v.commit();
  v.convert(['inbox/Untitled.md']);
  const at = justNow();
  v.write('inbox/Untitled.md', 'Second.\n');
  v.commit('Ann', at);
  assert.deepEqual(v.rows(), { 'inbox/Untitled.html': ['ready', LONG_AGO], 'inbox/Untitled.md': ['settling', at] });
});

const authorsOf = (v: ReturnType<typeof vault>, rel: string) => {
  const got = v.run('inbox', 'facts', '--path', rel);
  assert.equal(got.code, 0, got.err);
  return (JSON.parse(got.out) as Record<string, { commit_authors: string[] }>)[rel]!.commit_authors;
};

test('facts lists who wrote the note before its conversion and after, and not who converted it', (t) => {
  const v = vault(t);
  v.write('inbox/Tide.md', 'The tide.\n');
  v.commit('Ann');
  v.write('inbox/Tide.md', 'The tide turns.\n');
  v.commit('Bea');
  v.convert(['inbox/Tide.md']);
  assert.deepEqual(authorsOf(v, 'inbox/Tide.html'), ['Bea', 'Ann']);
  v.write('inbox/Tide.html', html('<p>More.</p>'));
  v.commit('Cal', justNow());
  assert.deepEqual(authorsOf(v, 'inbox/Tide.html'), ['Cal', 'Bea', 'Ann']);
});

test('whoever converted a note is listed where they also wrote it', (t) => {
  const v = vault(t);
  v.write('inbox/Tide.md', 'The tide.\n');
  v.commit('Ann');
  v.write('inbox/Tide.md', 'The tide turns.\n');
  v.commit(LIBRARIAN);
  v.convert(['inbox/Tide.md']);
  assert.deepEqual(authorsOf(v, 'inbox/Tide.html'), [LIBRARIAN, 'Ann']);
});

test('facts does not credit a converted note with a new one under its old name', (t) => {
  const v = vault(t);
  v.write('inbox/Untitled.md', 'First.\n');
  v.commit('Ann');
  v.convert(['inbox/Untitled.md']);
  v.write('inbox/Untitled.md', 'Second.\n');
  v.commit('Dee', justNow());
  assert.deepEqual(authorsOf(v, 'inbox/Untitled.html'), ['Ann']);
});

test('words written elsewhere before the conversion, and joined after it, are still their writer\'s', (t) => {
  const v = vault(t);
  v.write('inbox/Tide.md', 'The tide.\n');
  v.commit('Ann');
  v.git(['checkout', '-qb', 'away']);
  v.write('inbox/Tide.md', 'The tide turns.\n');
  v.commit('Bea');
  v.git(['checkout', '-q', '-']);
  v.convert(['inbox/Tide.md']);
  // whoever joins the branches wrote none of it
  v.git(['merge', '-q', '-s', 'ours', '-m', 'join', 'away'], 'Mo', justNow());
  assert.deepEqual(authorsOf(v, 'inbox/Tide.html'), ['Bea', 'Ann']);
});

const FIELDS = JSON.stringify({ type: 'writing', draft_status: 'pantsing', role: ['writer'], provenance: { author: 'Ann' } });

/** The `created` that filing the note would stamp. */
function createdOf(v: ReturnType<typeof vault>, rel: string) {
  const got = v.run('inbox', 'file', '--path', rel, '--dest', 'writing/quay/Filed.html', '--fields', FIELDS, '--dry-run');
  return /<meta name="created" content="([^"]*)">/.exec(got.out)?.[1] ?? got.err;
}

test('created is the day the Markdown note was first committed, through renames on both sides', (t) => {
  const v = vault(t);
  v.write('inbox/Spring.md', 'The tide at spring, and at neap, and at the turn of each.\n');
  v.commit('Ann', '2026-01-02T03:04:05Z');
  v.git(['mv', 'inbox/Spring.md', 'inbox/Tide.md']);
  v.commit('Ann', '2026-02-03T03:04:05Z');
  v.convert(['inbox/Tide.md'], '2026-03-04T03:04:05Z');
  assert.equal(createdOf(v, 'inbox/Tide.html'), '2026-01-02');
  v.git(['mv', 'inbox/Tide.html', 'inbox/Neap.html']);
  v.commit('Ann', '2026-04-05T03:04:05Z');
  assert.equal(createdOf(v, 'inbox/Neap.html'), '2026-01-02');
});

test('a note that was never Markdown keeps its own date', (t) => {
  const v = vault(t);
  v.write('inbox/Old.md', 'Old.\n');
  v.commit('Ann', '2026-01-02T03:04:05Z');
  v.convert(['inbox/Old.md'], '2026-02-03T03:04:05Z');
  // long enough that git does not take it for a copy of the other page
  const words = Array.from({ length: 12 }, (_, i) => `<p>Harbour light number ${i} was seen from the quay.</p>`).join('\n');
  v.write('inbox/New.html', html(words));
  v.commit('Ann', '2026-03-04T03:04:05Z');
  assert.equal(createdOf(v, 'inbox/New.html'), '2026-03-04');
  // a short one git does take for a copy; a copy is another note, so it gets no Markdown note's date
  v.write('inbox/Short.html', html('<p>Words of inbox/Old.md!</p>'));
  v.commit('Ann', '2026-04-05T03:04:05Z');
  assert.match(createdOf(v, 'inbox/Short.html'), /^2026-0[234]-/);
});

test('a note given the old name later lends the converted one no date', (t) => {
  const v = vault(t);
  v.write('inbox/Older.md', 'An older note about the lighthouse keeper and the winter stores.\n');
  v.commit('Ann', '2025-01-02T03:04:05Z');
  v.write('inbox/Untitled.md', 'First.\n');
  v.commit('Ann', '2026-01-02T03:04:05Z');
  v.convert(['inbox/Untitled.md'], '2026-02-03T03:04:05Z');
  v.git(['mv', 'inbox/Older.md', 'inbox/Untitled.md']);
  v.commit('Ann', '2026-03-04T03:04:05Z');
  assert.equal(createdOf(v, 'inbox/Untitled.html'), '2026-01-02');
});

test('a record in the very first commit converted nothing', (t) => {
  const v = vault(t);
  v.write('inbox/Tide.html', html('<p>The tide.</p>'));
  v.write(RECORD, `${JSON.stringify({ path: 'inbox/Tide.html', from: 'inbox/Tide.md', owners: [] })}\n`);
  v.commit();
  assert.deepEqual(v.rows(), { 'inbox/Tide.html': ['ready', LONG_AGO] });
  assert.deepEqual(authorsOf(v, 'inbox/Tide.html'), ['Ann']);
  assert.equal(createdOf(v, 'inbox/Tide.html'), '2026-01-02');
});
