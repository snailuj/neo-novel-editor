// Rule: with --librarian, lint and quotes ask git blame whose each line of a librarian page
// is: the voice rules leave the author's lines alone, and a page may quote only those of its own. Every line number here is counted by
// hand. All names and words are made up.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { main } from '../../../src/librarian/cli.ts';
import { isolateGitConfig, tempDir } from '../server/history/git-support.ts';

const DASH = '\u2014';
const LIBRARIAN = 'librarian@example.com';
const RECORD = '_meta/infra/docs/ownership/html-conversion.jsonl';
const WHO = { author: ['Ada', 'ada@example.com'], librarian: ['Librarian', LIBRARIAN] } as const;

/** Nine lines: a librarian page starts its own words on line 10. */
const HEAD = '---\ntype: subject\nprovenance:\n  generator: some-model\n---\n# X\n\n> [!librarian] An agent has contributed to this file.\n\n';
const BD1 = 'BD1 inline Dataview field';
const BD2 = "BD2 em dash in librarian prose (use '--')";
const BD3 = 'BD3 wrapped paragraph (one paragraph = one line)';

function folder(t: TestContext) {
  isolateGitConfig(t, null);
  const root = tempDir(t, 'lint-owners-');
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  const append = (rel: string, text: string) => appendFileSync(path.join(root, rel), text);
  const run = (...argv: string[]) => {
    let out = '';
    let err = '';
    const code = main([...argv, '--vault', root], { stdout: (s) => { out += s; }, stderr: (s) => { err += s; }, env: {}, cwd: root });
    return { code, lines: out.split('\n').filter(Boolean), err };
  };
  const lint = () => run('lint', '--librarian', LIBRARIAN);
  return { root, write, append, run, lint };
}

function repo(t: TestContext) {
  const lib = folder(t);
  const git = (args: string[], who: keyof typeof WHO = 'author') => {
    const [name, email] = WHO[who];
    execFileSync('git', ['-C', lib.root, ...args], {
      stdio: 'pipe',
      env: { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email },
    });
  };
  const commit = (who: keyof typeof WHO) => {
    git(['add', '-A']);
    git(['commit', '-qm', 'words'], who);
  };
  git(['init', '-q']);
  return { ...lib, git, commit };
}

test('a line the author committed is exempt; the librarian\'s and an uncommitted one are not', (t) => {
  const { write, append, commit, run, lint } = repo(t);
  write('lore/X.md', `${HEAD}Hers ${DASH} dash.\n\nKey:: hers\n\nHer wrapped\nparagraph.\n`);
  commit('author');
  append('lore/X.md', `\nIts ${DASH} dash.\n\nKey:: its\n\nIts wrapped\nparagraph.\n`);
  commit('librarian');
  append('lore/X.md', `\nNew ${DASH} dash.\n`);
  const librarians = [`lore/X.md:19: ${BD1}`, `lore/X.md:17: ${BD2}`, `lore/X.md:24: ${BD2}`, `lore/X.md:21: ${BD3}`];
  const got = lint();
  assert.deepEqual(got.lines.sort(), librarians.sort());
  assert.equal(got.code, 1);
  // without the option the markers alone decide, and there are none
  const hers = [`lore/X.md:12: ${BD1}`, `lore/X.md:10: ${BD2}`, `lore/X.md:14: ${BD3}`];
  assert.deepEqual(run('lint').lines.sort(), [...hers, ...librarians].sort());
});

test('the index is judged by the same ownership', (t) => {
  const { write, append, commit, run, lint } = repo(t);
  write('INDEX.md', '# Index\n\nHer wrapped\nparagraph.\n');
  commit('author');
  append('INDEX.md', '\nIts wrapped\nparagraph.\n');
  commit('librarian');
  assert.deepEqual(run('lint').lines, [`INDEX.md:3: ${BD3}`, `INDEX.md:6: ${BD3}`]);
  assert.deepEqual(lint().lines, [`INDEX.md:6: ${BD3}`]);
});

// A textconv filter renumbers lines; the lint reads the file itself.
test('blame counts the file\'s own lines, whatever textconv the repository names', (t) => {
  const { write, append, git, commit, lint } = repo(t);
  write('lore/X.md', `${HEAD}Hers ${DASH} dash.\n`);
  commit('author');
  append('lore/X.md', `\nIts ${DASH} dash.\n`);
  write('.gitattributes', '*.md diff=shorter\n');
  commit('librarian');
  git(['config', '--global', 'diff.shorter.textconv', 'sed 1d']);
  assert.deepEqual(lint().lines, [`lore/X.md:12: ${BD2}`]);
});

test('a [!human] span still protects what blame gives the librarian', (t) => {
  const { write, commit, lint } = repo(t);
  write('lore/X.md', `${HEAD}> [!human]\n> quoted\n\nMarked ${DASH} dash.\n\n> [!librarian] Filing\n\nIts ${DASH} dash.\n`);
  commit('librarian');
  assert.deepEqual(lint().lines, [`lore/X.md:17: ${BD2}`]);
});

test('an untracked page has no author lines but its markers', (t) => {
  const { write, commit, lint } = repo(t);
  write('_meta/LOG.md', '');
  commit('author');
  write('lore/X.md', `${HEAD}Loose ${DASH} dash.\n\n> [!human]\n\nMarked ${DASH} dash.\n`);
  const got = lint();
  assert.deepEqual([got.code, got.lines], [1, [`lore/X.md:10: ${BD2}`]]);
});

test('the record says whose each line of a converted page is, whatever the page is called', (t) => {
  const { root, write, append, commit, run, lint } = repo(t);
  const note = 'lore/Tide [2] T\u0101ne.html';
  const from = note.replace('.html', '.md');
  write(from, `${HEAD}Hers ${DASH} dash.\n\nIts ${DASH} dash.\n`);
  commit('author');
  rmSync(path.join(root, from));
  write(note, [
    '<!doctype html>', '<meta name="type" content="subject">', '<meta name="provenance.generator" content="some-model">',
    '<body>', '<h1>X</h1>', '<blockquote data-callout="librarian">An agent has contributed to this file.</blockquote>',
    `<p>Hers ${DASH} dash.</p>`, '', `<p>Its ${DASH} dash.</p>`, '',
  ].join('\n'));
  write(RECORD, `${JSON.stringify({ path: note, from, owners: [[7, 7, 'Ada'], [9, 9, 'librarian']] })}\n`);
  commit('librarian');
  assert.deepEqual(run('lint').lines, [`${note}:7: ${BD2}`, `${note}:9: ${BD2}`]);
  assert.deepEqual(lint().lines, [`${note}:9: ${BD2}`]);
  // the record speaks for the converting commit alone
  append(note, `\n<p>Later ${DASH} dash.</p>\n`);
  commit('librarian');
  assert.deepEqual(lint().lines, [`${note}:9: ${BD2}`, `${note}:11: ${BD2}`]);
});

test('an HTML block over several lines is the author\'s if a line of it is, and no line is uncommitted', (t) => {
  const { root, write, commit, lint } = repo(t);
  const page = (first: string, second: string) => [
    '<!doctype html>', '<meta name="type" content="subject">', '<meta name="provenance.generator" content="some-model">',
    '<body>', '<blockquote data-callout="librarian">An agent has contributed to this file.</blockquote>',
    `<p>${first}`, `${second}</p>`, '',
  ].join('\n');
  write('lore/X.html', page('Its opening', 'and its end.'));
  commit('librarian');
  write('lore/X.html', page('Its opening', `and her ${DASH} dash.`));
  commit('author');
  assert.deepEqual(lint().lines, []);
  writeFileSync(path.join(root, 'lore/X.html'), page(`A new ${DASH} opening`, `and her ${DASH} dash.`));
  assert.deepEqual(lint().lines, [`lore/X.html:6: ${BD2}`]);
});

// The lint breaks a line at a lone CR and at U+2028, and git does not.
test('lines still match when the lint counts more of them than git', (t) => {
  const { write, append, commit, run, lint } = repo(t);
  write('lore/X.md', `${HEAD}`.replaceAll('\n', '\r\n'));
  commit('author');
  append('lore/X.md', 'One\rtwo\u2028three\r\n\r\n');
  commit('librarian');
  append('lore/X.md', `Hers ${DASH} dash.\r\n`);
  commit('author');
  append('lore/X.md', `\r\nIts ${DASH} dash.\r\n`);
  commit('librarian');
  const its = [`lore/X.md:16: ${BD2}`, `lore/X.md:10: ${BD3}`];
  assert.deepEqual(run('lint').lines, [`lore/X.md:14: ${BD2}`, ...its]);
  assert.deepEqual(lint().lines, its);
});

test('an alias-only link on a line of the author\'s is tagged as her bytes', (t) => {
  const { write, append, commit, lint } = repo(t);
  write('lore/Gate.md', `${HEAD.replace('type: subject\n', 'type: subject\naliases: [Sluice]\n')}Gate.\n`);
  write('lore/X.md', `${HEAD}See [[Sluice]].\n`);
  commit('author');
  append('lore/X.md', '\nAlso [[Sluice]].\n');
  commit('librarian');
  assert.deepEqual(lint().lines, [
    'lore/X.md:10: LK1 alias-only link [[Sluice]] -> Gate (author bytes)',
    'lore/X.md:12: LK1 alias-only link [[Sluice]] -> Gate',
  ]);
});

test('only a page with something to excuse is blamed', (t) => {
  const { write, commit, lint } = repo(t);
  write('lore/Clean.md', `${HEAD}Nothing wrong.\n`);
  write('lore/Dashed.md', `${HEAD}A ${DASH} dash.\n`);
  commit('author');
  const blamed = lint().err.split('\n').filter((line) => line.includes('git blame'));
  assert.equal(blamed.length, 1);
  assert.match(blamed[0]!, /lore\/Dashed\.md/);
});

test('a folder that is no repository is an error, in git\'s words, with nothing to report either', (t) => {
  const { write, lint } = folder(t);
  write('lore/X.md', `${HEAD}Nothing wrong.\n`);
  const got = lint();
  assert.deepEqual([got.code, got.lines], [3, []]);
  assert.match(got.err, /librarian lint failed: git rev-parse failed: fatal: not a git repository/);
});

test('a folder inside another repository is not taken for one of its own', (t) => {
  const { root, write, commit } = repo(t);
  write('vault/lore/X.md', `${HEAD}A ${DASH} dash.\n`);
  commit('author');
  let err = '';
  const code = main(['lint', '--librarian', LIBRARIAN, '--vault', path.join(root, 'vault')],
    { stdout: () => {}, stderr: (s) => { err += s; }, env: {}, cwd: root });
  assert.equal(code, 3);
  assert.match(err, /is not the top of its git repository/);
});

test('a shallow clone is an error: it credits older lines to whoever made its first commit', (t) => {
  const { root, write, commit } = repo(t);
  write('lore/X.md', `${HEAD}A ${DASH} dash.\n`);
  commit('librarian');
  write('notes.txt', 'Hers.');
  commit('author');
  const shallow = path.join(tempDir(t, 'lint-shallow-'), 'clone');
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${root}`, shallow], { stdio: 'pipe' });
  let err = '';
  const code = main(['lint', '--librarian', LIBRARIAN, '--vault', shallow],
    { stdout: () => {}, stderr: (text) => { err += text; }, env: {}, cwd: root });
  assert.equal(code, 3);
  assert.match(err, /is a shallow clone: fetch its whole history first/);
});

test('a blame that fails is an error, not a fall back to the markers', (t) => {
  const { write, git, lint } = repo(t);
  // added but never committed: there is no HEAD to blame against
  write('lore/X.md', `${HEAD}A ${DASH} dash.\n`);
  git(['add', '-A']);
  const got = lint();
  assert.deepEqual([got.code, got.lines], [3, []]);
  assert.match(got.err, /git blame failed: fatal: /);
});

test('an empty address is refused, and no other command takes the option', (t) => {
  const { write, commit, run } = repo(t);
  write('lore/X.md', `${HEAD}A ${DASH} dash.\n`);
  commit('author');
  const empty = run('lint', '--librarian=');
  assert.deepEqual([empty.code, empty.lines], [3, []]);
  assert.match(empty.err, /--librarian needs an email address/);
  const other = run('dangling', '--librarian', LIBRARIAN);
  assert.equal(other.code, 2);
  assert.match(other.err, /unrecognized arguments: --librarian/);
});

// Two machines each convert a note; the record is one file, so joining them keeps one side's.
test('a conversion whose record a merge did not keep still speaks for its pages', (t) => {
  const { root, write, git, commit, lint } = repo(t);
  const page = (words: string) => [
    '<!doctype html>', '<meta name="type" content="subject">', '<meta name="provenance.generator" content="some-model">',
    '<body>', '<blockquote data-callout="librarian">An agent has contributed to this file.</blockquote>', `<p>${words}</p>`, '',
  ].join('\n');
  const convert = (name: string) => {
    rmSync(path.join(root, `lore/${name}.md`));
    write(`lore/${name}.html`, page(`${name} is hers ${DASH} dash.`));
    write(RECORD, `${JSON.stringify({ path: `lore/${name}.html`, from: `lore/${name}.md`, owners: [[6, 6, 'Ada']] })}\n`);
    commit('librarian');
  };
  write('lore/Ebb.md', 'Ebb.\n');
  write('lore/Flow.md', 'Flow.\n');
  commit('author');
  git(['checkout', '-qb', 'away']);
  convert('Flow');
  git(['checkout', '-q', '-']);
  convert('Ebb');
  git(['merge', '-q', '--no-commit', '-s', 'ours', 'away']);
  git(['checkout', 'away', '--', 'lore/Flow.html']);
  git(['rm', '-q', 'lore/Flow.md']);
  commit('librarian');
  assert.deepEqual(lint().lines, []);
});

test('a page may quote its own author lines, and never its own librarian lines', (t) => {
  const { write, append, commit, run } = repo(t);
  write('lore/X.md', `${HEAD}The tide keeps its own ledger.\n`);
  commit('author');
  append('lore/X.md', '\n- "The tide keeps its own ledger" ([[X]] -- Ada)\n- "salt remembers every harbour" ([[X]] -- Ada)\n\nIt says salt remembers every harbour.\n');
  commit('librarian');
  const dead = (excerpt: string, line: number) => `lore/X.md:${line}: QV1 quotation not found in [[X]]: "${excerpt}"`;
  const told = run('quotes', '--librarian', LIBRARIAN);
  assert.deepEqual([told.code, told.lines], [1, [dead('salt remembers every harbour', 13)]]);
  // without the option the markers alone say what is hers, and there are none
  assert.deepEqual(run('quotes').lines, [dead('The tide keeps its own ledger', 12), dead('salt remembers every harbour', 13)]);
});
