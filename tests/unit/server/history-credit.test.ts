// Rule: words the librarian wrote are the librarian's in the history even when its own commit
// was not made as they were written: git failed, the server stopped, a device saved the page
// first, or the edit was applied on a device away from the server. What the writer typed is
// theirs, before it or after it; an edit that was put back credits nothing; and where a check
// refuses the librarian's part, the page is committed whole as the author's.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openOps } from '../../../server/ops.ts';
import { fakeUv } from './fake-uv.ts';
import { commits, git, LIBRARIAN, openWithHistory } from './history-support.ts';
import { tempHoard, type Hoard } from './hoard.ts';

const PAGE = 'wiki/Harbour.html';
const block = (html: string) => [...html.matchAll(/data-block="[^"]*">([^<]*)</g)].map((m) => m[1]!);
const HEAD = ['<p data-block="a">The quay is old.</p>\n', '<p data-block="b">The gate is shut.</p>\n', '<p data-block="c">The bell rings.</p>\n'];
const L = '<p data-block="b">The gate is open.</p>\n';
const EDITED = [HEAD[0]!, L, HEAD[2]!].join('');
const typed = (id: string, words: string) => `<p data-block="${id}">${words}</p>\n`;

type T = Parameters<typeof tempHoard>[0];

function vault(t: T, { tools = false } = {}): Hoard {
  const h = tempHoard(t);
  const put = (rel: string, text: string) => { const f = path.join(h.repo, ...rel.split('/')); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
  put(`library/${PAGE}`, HEAD.join(''));
  put(`library/.neo/pages/${PAGE}.json`, JSON.stringify({
    version: 1, source: { path: '/vault/Harbour.md', name: 'Harbour', sha256: 'a'.repeat(64) },
    frontmatter: { type: 'lore', provenance: { author: 'librarian' } }, imported: '2026-10-15T10:00:00Z',
  }));
  put('_meta/LOG.md', '# Log\n');
  if (tools) put('_meta/infra/tools/librarian/cli.py', '# never run\n');
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  return h;
}

async function served(t: T, h: Hoard, uv?: { command: string; args: string[] }) {
  const lib = await openWithHistory(t, h, uv ? { uv } : {});
  const ops = await openOps(lib, { log: () => {}, state: h.state });
  t.after(() => ops.close());
  const run = async (channel: string, payload: unknown) => (await ops.run(channel, payload, 'tablet') as { result: any }).result;
  const put = (text: string) => lib.tree.put(PAGE, Buffer.from(text), { ifMatch: lib.tree.version(PAGE)!, device: 'laptop' });
  /** Makes git refuse the librarian's commits, or all of them, until the function returned is called. */
  const failing = (all = false) => {
    const real = lib.history.git.run;
    lib.history.git.run = (cwd, args, o) => (args.includes('commit') && (all || o?.env?.GIT_AUTHOR_EMAIL === LIBRARIAN.email) ? Promise.reject(new Error('the disk is full')) : real.call(lib.history.git, cwd, args, o));
    return () => { lib.history.git.run = real; };
  };
  return {
    lib, run, put, failing,
    edit: () => run('pages.edit', { page: PAGE, before: HEAD.join(''), after: EDITED, as: 'librarian' }),
    checkpoint: () => run('git.checkpoint', { reason: 'book-close' }),
    page: () => readFileSync(path.join(h.repo, 'library', PAGE), 'utf8'),
    who: async () => Object.fromEntries((await run('git.blame', { page: PAGE })).map((l: { html: string; who: string }) => [block(l.html)[0], l.who])),
  };
}

const claims = (h: Hoard) => readdirSync(path.join(h.state, 'librarian-claims'));
/** The newest commits, up to the seed: who made each, and whether it holds a line of the log. */
const made = (h: Hoard) => commits(h.repo).slice(0, -1).map((c) => [c.checkpoint, c.files.some((f) => f.startsWith('_meta/log.d/'))]);
const OLD = { 'The quay is old.': 'author', 'The bell rings.': 'author' };

test('after a librarian commit that failed, the next commit credits its words to it and the writer\'s to the writer', async (t) => {
  const h = vault(t);
  const s = await served(t, h);
  const mend = s.failing();
  await assert.rejects(s.edit());
  assert.equal(s.page(), EDITED, 'the baseline: the words are on the page and in no commit');
  assert.deepEqual(made(h), []);
  mend();
  await s.put(EDITED + typed('d', 'Typed since.'));
  await s.checkpoint();
  assert.deepEqual(made(h), [['book-close', false], ['librarian-after', true]]);
  assert.equal(git(h.repo, 'show', '-s', '--format=%ae', 'HEAD^').trim(), LIBRARIAN.email);
  assert.deepEqual(await s.who(), { ...OLD, 'The gate is open.': 'librarian', 'Typed since.': 'author' });
  assert.equal(git(h.repo, 'status', '--porcelain').trim(), '');
  assert.deepEqual(claims(h), []);
});

test('after a stop between the edit and its commit, the next start credits its words to the librarian', async (t) => {
  const h = vault(t);
  const first = await served(t, h);
  first.failing(true);
  await assert.rejects(first.edit());
  await first.lib.close();
  assert.deepEqual(made(h), [], 'the baseline: the server stopped with the words uncommitted');
  const s = await served(t, h);
  assert.deepEqual(made(h), [['librarian-after', true]], 'the page holds nothing of the writer\'s, so no commit of theirs follows');
  assert.equal((await s.who())['The gate is open.'], 'librarian');
  assert.deepEqual(claims(h), []);
});

test('a device\'s save that joins the edit before its commit takes only its own words', async (t) => {
  const h = vault(t);
  const s = await served(t, h);
  const real = s.lib.tree.put.bind(s.lib.tree);
  let joined = false;
  s.lib.tree.put = async (name, bytes, pre) => {
    const done = await real(name, bytes, pre);
    if (name === PAGE && !joined) { joined = true; await s.put(EDITED + typed('d', 'Typed since.')); }
    return done;
  };
  await s.edit();
  assert.deepEqual(made(h), [], 'the baseline: the librarian\'s commit was not made');
  await s.checkpoint();
  assert.deepEqual(await s.who(), { ...OLD, 'The gate is open.': 'librarian', 'Typed since.': 'author' });
  assert.deepEqual(claims(h), []);
});

test('an edit accepted on a device while offline is the librarian\'s, among what was typed there before and after it', async (t) => {
  const h = vault(t);
  const s = await served(t, h);
  const before = typed('t1', 'Typed first.') + HEAD.join('');
  const after = typed('t1', 'Typed first.') + EDITED;
  await s.run('git.credit', { page: PAGE, before, after });
  assert.equal(s.page(), HEAD.join(''), 'it writes nothing to the library');
  await s.checkpoint();
  assert.deepEqual([made(h), claims(h).length], [[], 1], 'it waits for the page');
  await s.put(after + typed('t2', 'Typed last.'));
  await s.checkpoint();
  assert.deepEqual(await s.who(), { ...OLD, 'Typed first.': 'author', 'The gate is open.': 'librarian', 'Typed last.': 'author' });
  assert.deepEqual(claims(h), []);
  await assert.rejects(s.run('git.credit', { page: '../x.html', before, after }), { status: 400 });
});

test('an edit that landed, or was refused and put back, leaves no claim on what the writer types later', async (t) => {
  const h = vault(t, { tools: true });
  const fake = fakeUv(t);
  const s = await served(t, h, fake.uv);
  fake.steer({ exit: 1, findings: ['GC2 human span changed in a librarian commit'] });
  assert.equal((await s.edit()).reason, 'refused');
  assert.deepEqual(claims(h), []);
  fake.steer({});
  await s.put(EDITED);
  await s.checkpoint();
  assert.equal((await s.who())['The gate is open.'], 'author', 'the same words, typed');
  assert.equal((await s.run('pages.edit', { page: PAGE, before: EDITED, after: HEAD.join(''), as: 'librarian' })).ok, true);
  assert.deepEqual(claims(h), []);
});

test('where hoard\'s check refuses the librarian\'s part, the page is committed whole as the author\'s and nothing is held', async (t) => {
  const h = vault(t, { tools: true });
  const fake = fakeUv(t);
  const s = await served(t, h, fake.uv);
  const mend = s.failing();
  await assert.rejects(s.edit());
  mend();
  fake.steer({ exit: 1, findings: ['GC2 human span changed in a librarian commit'] });
  await s.checkpoint();
  assert.deepEqual(made(h), [['book-close', false]]);
  assert.equal(git(h.repo, 'show', `HEAD:library/${PAGE}`), EDITED);
  assert.deepEqual([s.lib.history.gate.held(), claims(h)], [[], []]);
  assert.equal(git(h.repo, 'status', '--porcelain').trim(), '');
});
