// Rule: words the librarian wrote are the librarian's in the history even when its own commit
// was not made as they were written: git failed, the server stopped, a device saved the page
// first, or the edit was applied on a device away from the server. What the writer typed is
// theirs, before it or after it, and so is a line of theirs that an edit replaced: it is in the
// history before the edit is, and on the page again when a check refuses the edit. An edit that
// was put back credits nothing, and a check that cannot run decides nothing.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../../../server/http.ts';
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
  const run = async (channel: string, payload: unknown, device = 'tablet') => (await ops.run(channel, payload, device) as { result: any }).result;
  const put = (text: string) => lib.tree.put(PAGE, Buffer.from(text), { ifMatch: lib.tree.version(PAGE)!, device: 'laptop' });
  /**
   * The save of the device that told of an edit, as PUT /v1/files makes it. `base`: the version it was made on, and
   * `sent` then the page a server that merges makes of the two.
   */
  const save = (sent: string, { device = 'tablet', base = lib.tree.version(PAGE)! } = {}) => lib.history.saving(PAGE, { device, base }, () => lib.tree.put(PAGE, Buffer.from(sent), { ifMatch: lib.tree.version(PAGE)!, device }));
  /** Makes git refuse the librarian's commits, or all of them, until the function returned is called. */
  const failing = (all = false) => {
    const real = lib.history.git.run;
    lib.history.git.run = (cwd, args, o) => (args.includes('commit') && (all || o?.env?.GIT_AUTHOR_EMAIL === LIBRARIAN.email) ? Promise.reject(new Error('the disk is full')) : real.call(lib.history.git, cwd, args, o));
    return () => { lib.history.git.run = real; };
  };
  return {
    lib, run, put, save, failing,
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
  assert.deepEqual(made(h), [['librarian-after', true], ['book-close', false]]);
  assert.equal(git(h.repo, 'show', '-s', '--format=%ae', 'HEAD').trim(), LIBRARIAN.email);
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
  s.lib.tree.put = (async (name: string, bytes: Buffer, pre: Parameters<typeof real>[2]) => {
    const done = await real(name, bytes, pre);
    if (name === PAGE && !joined) { joined = true; await s.put(EDITED + typed('d', 'Typed since.')); }
    return done;
  }) as typeof real;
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
  await s.save(after + typed('t2', 'Typed last.'));
  await s.checkpoint();
  assert.deepEqual(await s.who(), { ...OLD, 'Typed first.': 'author', 'The gate is open.': 'librarian', 'Typed last.': 'author' });
  assert.deepEqual(claims(h), []);
  await assert.rejects(s.run('git.credit', { page: '../x.html', before, after }), { status: 400 });
});

test('an edit whose page never arrived is taken back by the device that told of it, and what the writer then does is theirs', async (t) => {
  const h = vault(t);
  const s = await served(t, h);
  const edit = { page: PAGE, before: HEAD.join(''), after: HEAD[0]! };
  await s.run('git.credit', edit);
  await s.run('git.credit', { ...edit, withdrawn: true }, 'laptop');
  assert.equal(claims(h).length, 1, 'only the device that told of it takes it back');
  await s.run('git.credit', { ...edit, withdrawn: true });
  await s.run('git.credit', { ...edit, withdrawn: true });
  assert.deepEqual(claims(h), []);
  await s.put(HEAD[0]!);
  await s.checkpoint();
  assert.deepEqual(made(h), [['book-close', false]], 'the writer took the line out');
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

const REFUSES = { exit: 1, findings: ['GC2 human span changed in a librarian commit'] };
/** Whether the author committed `line` somewhere in the page's history. */
const byAuthor = (h: Hoard, line: string) => git(h.repo, 'log', '--format=%x01%ae', '-p', '--', `library/${PAGE}`).split('\x01').some((c) => !c.startsWith(LIBRARIAN.email) && c.includes(`+${line.trim()}`));

test('where hoard\'s check refuses an edit accepted offline, it is taken off the page, the line it replaced is back, and what was typed stays', async (t) => {
  const mine = typed('t1', 'Typed first.');
  for (const [name, before, after] of [
    ['a committed line', mine + HEAD.join(''), mine + EDITED],
    ['a line typed offline, in no commit yet', mine + HEAD.join(''), typed('t1', 'By the librarian.') + HEAD.join('')],
    ['a line taken out', mine + HEAD.join(''), mine + HEAD[0]! + HEAD[2]!],
  ] as const) {
    const h = vault(t, { tools: true });
    const fake = fakeUv(t);
    const s = await served(t, h, fake.uv);
    fake.steer(REFUSES);
    await s.run('git.credit', { page: PAGE, before, after });
    await s.save(after + typed('t2', 'Typed last.'));
    assert.notEqual(s.page(), before + typed('t2', 'Typed last.'), 'the baseline: the edit is on the page');
    await s.checkpoint();
    const right = before + typed('t2', 'Typed last.');
    assert.equal(s.page(), right, name);
    assert.equal((await s.lib.tree.read(PAGE)).bytes.toString(), right, `${name}: a device reads the same`);
    assert.equal(git(h.repo, 'show', `HEAD:library/${PAGE}`), right, name);
    assert.deepEqual(made(h), [['book-close', false]], name);
    assert.ok(byAuthor(h, mine), name);
    assert.deepEqual([s.lib.history.gate.held(), claims(h), git(h.repo, 'status', '--porcelain').trim()], [[], [], ''], name);
    const aside = path.join(h.state, 'librarian-claims-refused');
    assert.deepEqual(readdirSync(aside).map((f) => JSON.parse(readFileSync(path.join(aside, f), 'utf8')).after), [after], `${name}: the refused edit is kept`);
  }
});

test('a refused edit takes off what was built on its words, and no other edit', async (t) => {
  const h = vault(t, { tools: true });
  const fake = fakeUv(t);
  const s = await served(t, h, fake.uv);
  const again = EDITED.replace('The gate is open.', 'The gate is wide open.');
  const last = again + typed('n', 'A new line.');
  await s.run('git.credit', { page: PAGE, before: HEAD.join(''), after: EDITED });
  await s.run('git.credit', { page: PAGE, before: EDITED, after: again });
  await s.run('git.credit', { page: PAGE, before: again, after: last });
  await s.save(last);
  // the first check is refused, the second passes
  fake.steer({ ...REFUSES, until: 1 });
  await s.checkpoint();
  assert.equal(s.page(), HEAD.join('') + typed('n', 'A new line.'));
  assert.deepEqual(await s.who(), { ...OLD, 'The gate is shut.': 'author', 'A new line.': 'librarian' });
  assert.deepEqual([claims(h), git(h.repo, 'status', '--porcelain').trim()], [[], '']);
});

// Rule: a refused edit puts back what its own save took off the page, and nothing the writer took off elsewhere.
// `sent` is the page the server makes of the save, which it can merge with what another device did meanwhile.
const [A, B, C] = HEAD as [string, string, string];
const PAD = typed('p', 'Typed here.');
const B2 = typed('b', 'The gate is shut fast.');
const EMPTY = '<p data-block="b"></p>\n';
for (const { name, elsewhere, after, sent, then, right } of [
  { name: 'took the same line out', elsewhere: A + C, after: A + C, sent: A + C + PAD, right: A + C + PAD },
  { name: 'rewrote the line the librarian took out', elsewhere: A + B2 + C, after: A + C, sent: A + B2 + C + PAD, right: A + B2 + C + PAD },
  { name: 'rewrote the line the librarian emptied', elsewhere: A + B2 + C, after: A + EMPTY + C, sent: A + B2 + EMPTY + C + PAD, right: A + B2 + C + PAD },
  { name: 'took out, after the save, a line it had left', elsewhere: A + B + C + L, after: A + C, sent: A + B + C + L + PAD, then: A + C + L + PAD, right: A + C + L + PAD },
  { name: 'changed another line', elsewhere: A + B + C + L, after: A + C, sent: A + C + L + PAD, right: A + B + C + L + PAD },
]) {
  test(`a refused librarian edit, where the writer on another device ${name}`, async (t) => {
    for (const first of [false, true]) {
      const h = vault(t, { tools: true });
      const fake = fakeUv(t);
      const s = await served(t, h, fake.uv);
      const base = s.lib.tree.version(PAGE)!;
      await s.put(elsewhere);
      if (first) await s.checkpoint();
      fake.steer(REFUSES);
      await s.run('git.credit', { page: PAGE, before: HEAD.join(''), after });
      await s.save(sent, { base });
      if (then) await s.put(then);
      await s.checkpoint();
      const when = first ? 'the other words committed before' : 'the other words not committed yet';
      assert.equal(s.page(), right, when);
      assert.equal(git(h.repo, 'show', `HEAD:library/${PAGE}`), right, when);
      assert.deepEqual([s.lib.history.gate.held(), git(h.repo, 'status', '--porcelain').trim()], [[], ''], when);
    }
  });
}

test('an edit told of before a save made without it is judged once a save has it', async (t) => {
  for (const { taken, refuses } of [{ taken: B, refuses: true }, { taken: PAD, refuses: true }, { taken: B, refuses: false }]) {
    for (const between of ['nothing', 'a commit', 'a restart', 'the writer elsewhere takes the line out'] as const) {
      const h = vault(t, { tools: true });
      const fake = fakeUv(t);
      let s = await served(t, h, fake.uv);
      const before = HEAD.join('') + PAD;
      const after = before.replace(taken, '') + L;
      if (refuses) fake.steer(REFUSES);
      await s.run('git.credit', { page: PAGE, before, after });
      await s.save(before);
      if (between !== 'nothing') await s.checkpoint();
      if (between === 'a restart') { await s.lib.close(); s = await served(t, h, fake.uv); }
      if (between.startsWith('the writer')) await s.put(before.replace(taken, ''));
      await s.save(after);
      await s.checkpoint();
      const what = `${between}, ${refuses ? 'refused' : 'taken'}: ${taken}`;
      assert.equal(s.page(), !refuses ? after : between.startsWith('the writer') ? before.replace(taken, '') : before, what);
      if (!refuses) assert.equal((await s.who())['The gate is open.'], 'librarian', what);
      assert.deepEqual(git(h.repo, 'status', '--porcelain').trim(), '', what);
    }
  }
});

test('an edit told of by a device whose page has not come changes nothing, also after a restart', async (t) => {
  const h = vault(t, { tools: true });
  const fake = fakeUv(t);
  const s = await served(t, h, fake.uv);
  fake.steer(REFUSES);
  const edit = { page: PAGE, before: HEAD.join(''), after: A + C };
  await s.run('git.credit', edit);
  // refused, and the device has not yet said so
  await assert.rejects(s.lib.history.saving(PAGE, { device: 'tablet', base: s.lib.tree.version(PAGE)! }, () => s.lib.tree.put(PAGE, Buffer.from(A + C + PAD), { ifMatch: 'f'.repeat(40), device: 'tablet' })), { status: 412 });
  await s.put(A + C);
  await s.checkpoint();
  assert.equal(s.page(), A + C, 'the writer took the line out');
  assert.equal(claims(h).length, 1);
  await s.lib.close();
  const again = await served(t, h, fake.uv);
  await again.put(A + C + PAD);
  await again.checkpoint();
  assert.equal(again.page(), A + C + PAD);
  await again.run('git.credit', { ...edit, withdrawn: true });
  assert.deepEqual(claims(h), []);
});

test('the same edit made on two devices is the librarian\'s while one of them has it on the page', async (t) => {
  const h = vault(t);
  const s = await served(t, h);
  const edit = { page: PAGE, before: HEAD.join(''), after: EDITED };
  await s.run('git.credit', edit);
  await s.run('git.credit', edit, 'laptop');
  await s.save(EDITED + PAD, { device: 'laptop' });
  await s.run('git.credit', { ...edit, withdrawn: true });
  await s.checkpoint();
  assert.deepEqual(await s.who(), { ...OLD, 'The gate is open.': 'librarian', 'Typed here.': 'author' });
  assert.deepEqual(claims(h), []);
});

test('the same edit saved by two devices is taken off once when it is refused, and its line can be taken out after', async (t) => {
  for (const after of [EDITED, A + C]) {
    const h = vault(t, { tools: true });
    const fake = fakeUv(t);
    const s = await served(t, h, fake.uv);
    const base = s.lib.tree.version(PAGE)!;
    const edit = { page: PAGE, before: HEAD.join(''), after };
    fake.steer(REFUSES);
    for (const device of ['tablet', 'laptop']) await s.run('git.credit', edit, device);
    await s.save(after, { device: 'tablet', base });
    await s.save(after + PAD, { device: 'laptop', base });
    await s.checkpoint();
    assert.equal(s.page(), HEAD.join('') + PAD);
    assert.deepEqual(claims(h), []);
    await s.put(A + C + PAD);
    await s.checkpoint();
    assert.equal(s.page(), A + C + PAD, 'the writer took the line out');
  }
});

test('a save over HTTP tells the history which lines it took off the page', async (t) => {
  const h = vault(t, { tools: true });
  const fake = fakeUv(t);
  const s = await served(t, h, fake.uv);
  const server = createServer(s.lib.tree, { log: () => {}, history: s.lib.history, gate: s.lib.history.gate, signIn: 'open-for-tests' });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => server.close());
  fake.steer(REFUSES);
  await s.run('git.credit', { page: PAGE, before: HEAD.join(''), after: A + C });
  const { port } = server.address() as AddressInfo;
  const out = await fetch(`http://127.0.0.1:${port}/v1/files/${PAGE}`, { method: 'PUT', body: A + C + PAD, headers: { 'If-Match': `"${s.lib.tree.version(PAGE)}"`, 'X-Neo-Device': 'tablet' } });
  assert.equal(out.status, 200);
  await s.checkpoint();
  assert.equal(s.page(), HEAD.join('') + PAD);
});

test('two edits of one paragraph, and one of a page the writer made offline, are the librarian\'s', async (t) => {
  const h = vault(t);
  const s = await served(t, h);
  const [mine, end] = [typed('t1', 'Typed first.'), typed('t2', 'Typed last.')];
  const again = EDITED.replace('The gate is open.', 'The gate is wide open.');
  await s.run('git.credit', { page: PAGE, before: mine + HEAD.join(''), after: mine + EDITED });
  await s.run('git.credit', { page: PAGE, before: mine + EDITED, after: mine + again });
  await s.save(mine + again + end);
  const made2 = 'wiki/Made.html';
  await s.run('git.credit', { page: made2, before: mine + end, after: mine + L + end });
  await s.lib.history.saving(made2, { device: 'tablet' }, () => s.lib.tree.put(made2, Buffer.from(mine + L + end), { ifNoneMatch: '*', device: 'tablet' }));
  await s.checkpoint();
  assert.deepEqual(await s.who(), { ...OLD, 'Typed first.': 'author', 'The gate is wide open.': 'librarian', 'Typed last.': 'author' });
  assert.deepEqual(Object.fromEntries((await s.run('git.blame', { page: made2 })).map((l: { html: string; who: string }) => [block(l.html)[0], l.who])), { 'Typed first.': 'author', 'The gate is open.': 'librarian', 'Typed last.': 'author' });
  assert.deepEqual([claims(h), git(h.repo, 'status', '--porcelain').trim()], [[], '']);
});

test('while hoard\'s check cannot run the librarian\'s words wait, the writer\'s are committed, and the credit is given once it runs', async (t) => {
  const h = vault(t, { tools: true });
  const fake = fakeUv(t);
  const s = await served(t, h, fake.uv);
  fake.steer({ exit: 2 });
  await s.run('git.credit', { page: PAGE, before: HEAD.join(''), after: EDITED });
  await s.save(EDITED + typed('t2', 'Typed last.'));
  await s.checkpoint();
  assert.equal(git(h.repo, 'show', `HEAD:library/${PAGE}`), HEAD.join('') + typed('t2', 'Typed last.'));
  assert.equal(s.page(), EDITED + typed('t2', 'Typed last.'));
  assert.deepEqual([s.lib.history.gate.held(), claims(h).length], [[PAGE], 1]);
  await s.put(EDITED + typed('t2', 'Typed last.') + typed('t3', 'And since.'));
  assert.deepEqual(s.lib.history.gate.held(), [PAGE], 'a save does not make the librarian\'s words the writer\'s');
  assert.equal((await s.run('pages.edit', { page: PAGE, before: s.page(), after: s.page() + L, as: 'librarian' })).reason, 'held');
  await assert.rejects(s.lib.history.around([PAGE], async () => assert.fail('it must not run')), { code: 'busy' });
  fake.steer({});
  await s.lib.time.advance(600_000);
  await s.lib.history.drained();
  assert.deepEqual(await s.who(), { ...OLD, 'The gate is open.': 'librarian', 'Typed last.': 'author', 'And since.': 'author' }, 'tried again with nobody asking');
  assert.deepEqual([s.lib.history.gate.held(), claims(h), git(h.repo, 'status', '--porcelain').trim()], [[], [], '']);
});

test('a page id no file can have is refused, and one kept from before stops no commit', async (t) => {
  const h = vault(t);
  const state = path.join(h.state, 'librarian-claims');
  mkdirSync(state, { recursive: true });
  const bad = [`${PAGE}/x.html`, `wiki/${'x'.repeat(300)}.html`];
  bad.forEach((page, n) => writeFileSync(path.join(state, `${n}.json`), JSON.stringify({ path: page, before: 'a', after: 'b', device: 'tablet', at: Date.now() })));
  const s = await served(t, h);
  for (const page of bad) await assert.rejects(s.run('git.credit', { page, before: 'a', after: 'b' }), { status: 400 }, page);
  await s.put(HEAD.join('') + typed('d', 'Typed since.'));
  await s.checkpoint();
  assert.equal(git(h.repo, 'status', '--porcelain').trim(), '');
  assert.deepEqual(made(h), [['book-close', false]]);
});
