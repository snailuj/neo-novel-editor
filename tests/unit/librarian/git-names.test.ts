// Rule: a file's name is a name to every git call the librarian makes, never a pattern. A
// note whose name holds [ ], ? or * takes no other file with it and borrows nothing from one.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { git as librarianGit, runGitBytes } from '../../../src/librarian/cli-git.ts';
import { main } from '../../../src/librarian/cli.ts';

const html = (body: string) => `<!doctype html>\n<meta charset="utf-8">\n<title>x</title>\n<body>\n${body}\n</body>\n`;
const prose = (of: string) => html(Array.from({ length: 8 }, (_, i) => `<p>${of} tide ${i} came over the wall and went out again.</p>`).join('\n'));
const FIELDS = JSON.stringify({ type: 'writing', draft_status: 'pantsing', role: ['writer'], provenance: { author: 'Ann' } });
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/** Each pattern with a name that only the pattern, never the name, would take in. */
const PAIRS = [['Untitled [1]', 'Untitled 1'], ['Gate?', 'Gates'], ['Quay*', 'Quay north']] as const;

function vault(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'names-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (args: string[], on = '2024-03-01T00:00:00Z', who = 'Ann') => execFileSync('git', ['-C', root, '-c', 'core.quotePath=false', ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_DATE: on, GIT_COMMITTER_DATE: on, GIT_AUTHOR_NAME: who, GIT_AUTHOR_EMAIL: 'a@example.invalid', GIT_COMMITTER_NAME: who, GIT_COMMITTER_EMAIL: 'a@example.invalid' },
  });
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  const commit = (on?: string, who?: string) => {
    git(['add', '-A']);
    git(['commit', '-qm', 'capture'], on, who);
  };
  git(['init', '-q']);
  write('.gitignore', '_meta/infra/derived/\n');
  write('_meta/LOG.md', '');
  commit();
  const run = (...argv: string[]) => {
    let out = '';
    let err = '';
    const code = main([...argv, '--vault', root], { stdout: (s) => { out += s; }, stderr: (s) => { err += s; }, env: {}, cwd: root });
    return { code, out, err };
  };
  const state = () => git(['status', '--porcelain', '--untracked-files=all', '--no-renames']).replaceAll('"', '').split('\n').filter(Boolean).sort();
  return { root, git, write, commit, run, state };
}

for (const [name, neighbour] of PAIRS) {
  // NTFS refuses ? and * in a file name, so Windows cannot hold such a note
  const skip = process.platform === 'win32' && /[?*]/.test(name) && 'Windows refuses ? and * in a file name';
  test(`filing "${name}" stages only its own files, though "${neighbour}" sits beside it`, { skip }, (t) => {
    const v = vault(t);
    v.write(`inbox/${neighbour}.html`, prose('Other'));
    v.write(`inbox/${name}.html`, prose('Mine'));
    v.commit();
    const got = v.run('inbox', 'file', '--path', `inbox/${name}.html`, '--dest', `writing/tide/${name}.html`, '--fields', FIELDS);
    assert.equal(got.code, 0, got.err);
    assert.deepEqual(v.state(),
      ['A  _meta/MANIFEST.jsonl', `A  writing/tide/${name}.html`, `D  inbox/${name}.html`]);
  });

  test(`filing "${name}" takes neither a refusal nor a day from "${neighbour}"`, { skip }, (t) => {
    const v = vault(t);
    v.write(`inbox/${name}.html`, prose('Mine'));
    v.commit('2024-05-06T00:00:00Z');
    v.write(`inbox/${neighbour}.html`, prose('Other'));
    v.commit('2020-01-01T00:00:00Z');
    // an edit of the neighbour's that is not committed is neither this note's nor the filing's
    v.write(`inbox/${neighbour}.html`, prose('Edited'));
    const got = v.run('inbox', 'file', '--path', `inbox/${name}.html`, '--dest', `writing/tide/${name}.html`, '--fields', FIELDS, '--dry-run');
    assert.equal(got.code, 0, got.err);
    assert.equal((JSON.parse(got.err.slice(got.err.indexOf('\n{') + 1)) as { created: string }).created, '2024-05-06', 'the day is its own commit\'s');
  });

  test(`the facts of "${name}" name no author of "${neighbour}"`, { skip }, (t) => {
    const v = vault(t);
    v.write(`inbox/${neighbour}.html`, prose('Other'));
    v.commit(undefined, 'Bo');
    v.write(`inbox/${name}.html`, prose('Mine'));
    v.commit(undefined, 'Ann');
    const got = v.run('inbox', 'facts', '--path', `inbox/${name}.html`);
    assert.deepEqual((JSON.parse(got.out) as Record<string, { commit_authors: string[] }>)[`inbox/${name}.html`]!.commit_authors, ['Ann']);
  });

  test(`verify finds no bytes for "${name}" in the history of "${neighbour}"`, { skip }, (t) => {
    const v = vault(t);
    const theirs = prose('Other');
    v.write(`writing/${neighbour}.html`, theirs);
    v.commit();
    v.write(`writing/${name}.html`, prose('Mine'));
    v.commit();
    v.write('_meta/MANIFEST.jsonl', `${JSON.stringify({ src: 'a', dest: `writing/${name}.html`, method: 'verbatim', file_sha256: sha(theirs) })}\n`);
    const got = v.run('verify');
    assert.equal(got.code, 1, `${got.out}${got.err}`);
  });
}

test('every git the librarian runs may take a path past the 260 characters Windows stops at unasked', (t) => {
  const v = vault(t);
  v.git(['config', 'core.longpaths', 'false']);
  assert.equal(librarianGit(v.root, 'config', 'core.longpaths'), 'true\n');
  assert.equal(runGitBytes(v.root, ['config', 'core.longpaths']).stdout.toString(), 'true\n');
});

test('no module runs git but through the one helper that takes names for names', () => {
  const src = fileURLToPath(new URL('../../../src/librarian/', import.meta.url));
  const callers = (readdirSync(src, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && /['"]git['"]/.test(readFileSync(path.join(src, f), 'utf8')));
  assert.deepEqual(callers, ['cli-git.ts']);
});
