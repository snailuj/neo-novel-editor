// Rules: on a server given a list of names (--folders) the librarian's commits work as they do
// in one library folder: each holds what was edited and its line of hoard's log, is judged by
// hoard's own check, and is credited to the librarian later when it could not be made. None of
// it reads, commits, unstages or tells a device of a file outside the list, but for that line,
// and nothing follows a link out of the library or the clone.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../server/folders.ts';
import { createServer } from '../../../server/http.ts';
import { openOps } from '../../../server/ops.ts';
import { fakeUv } from './fake-uv.ts';
import { commits, git, LIBRARIAN, openWithHistory, pushFrom, syncHoard } from './history-support.ts';
import { opDone } from './ops-support.ts';
import { clientFor } from './support.ts';
import { LIST, write } from './vault.ts';

type T = Parameters<typeof openWithHistory>[0];

const note = (...lines: string[]) => ['<meta name="type" content="lore">', ...lines, ''].join('\n');
const QUAY = '<p data-block="a">The quay is old.</p>';
const SHUT = '<p data-block="b">The gate is shut.</p>';
const OPEN = '<p data-block="b">The gate is open.</p>';
const TYPED = '<p data-block="c">Typed since.</p>';
const BEFORE = note(QUAY, SHUT);
const AFTER = note(QUAY, OPEN);
const PAGE = 'lore/Tide.html';
const LOG = '_meta/log.d/';
const REFUSES = { exit: 1, findings: [`${PAGE}: GC2 human span changed in a librarian commit`] };
/** Where the library's files are in the clone: at its top, by a list of names, or in one folder. */
const MODES = { 'a served list': '', 'one library folder': 'library/' } as const;

interface Setup { at?: string; extra?: (repo: string) => void; before?: (repo: string, state: string) => void; syncSeconds?: number }

/**
 * A server over a clone of a remote. `extra` is run on the clone before its last commit, and
 * `before` after it, so what that leaves is uncommitted when the server starts.
 */
async function served(t: T, { at = '', extra = () => {}, before = () => {}, syncSeconds = 0 }: Setup = {}) {
  const h = syncHoard(t);
  write(h.repo, `${at}${PAGE}`, BEFORE);
  write(h.repo, `${at}inbox/a.html`, '<p>a</p>\n');
  write(h.repo, '_meta/LOG.md', '# Log\n');
  write(h.repo, '_meta/tool.py', 'print(1)\n');
  write(h.repo, '_meta/infra/tools/librarian/cli.py', '# hoard\'s own, which the stand-in for uv never runs\n');
  write(h.repo, 'secret.txt', 'secret\n');
  extra(h.repo);
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'the vault');
  git(h.repo, 'push', '-q', 'origin', 'main');
  before(h.repo, h.state);
  const seeded = commits(h.repo).length;
  const fake = fakeUv(t);
  const lib = await openWithHistory(t, { ...h, library: at }, { uv: fake.uv, syncSeconds, ...(at === '' ? { folders: listFolders(LIST) } : {}) });
  const ops = await openOps(lib, { log: () => {}, state: h.state });
  const server = createServer(lib.tree, { log: () => {}, ops, gate: lib.history.gate });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await ops.close();
  });
  const client = clientFor(server, 'tablet');
  const op = (channel: string, payload: unknown) => opDone(client, channel, payload);
  /** Makes git refuse the librarian's commits until the function returned is called. */
  const failing = () => {
    const real = lib.history.git.run;
    lib.history.git.run = (cwd, args, o) => (args.includes('commit') && o?.env?.GIT_AUTHOR_EMAIL === LIBRARIAN.email ? Promise.reject(new Error('the disk is full')) : real.call(lib.history.git, cwd, args, o));
    return () => { lib.history.git.run = real; };
  };
  return {
    h, lib, fake, client, op, failing,
    edit: () => op('pages.edit', { page: PAGE, before: BEFORE, after: AFTER, as: 'librarian' }),
    checkpoint: async () => assert.equal((await op('git.checkpoint', { reason: 'book-close' })).status, 200),
    put: async (page: string, text: string) => lib.tree.put(page, Buffer.from(text), { ...(lib.tree.version(page) === null ? { ifNoneMatch: '*' as const } : { ifMatch: lib.tree.version(page)! }), device: 'laptop' }),
    /** The commits made since the server started, oldest first: whose, and their files, each line of the log by its folder alone. */
    made: () => commits(h.repo).slice(0, -seeded).reverse().map((c) => [
      git(h.repo, 'show', '-s', '--format=%ae', c.sha).trim() === LIBRARIAN.email ? 'librarian' : 'author',
      ...c.files.map((f) => (f.startsWith(LOG) ? LOG : f)),
    ]),
    claims: () => readdirSync(path.join(h.state, 'librarian-claims')),
    page: () => readFileSync(path.join(h.repo, at, PAGE), 'utf8'),
    who: async () => Object.fromEntries((await op('git.blame', { page: PAGE })).json.result.map((l: { html: string; who: string }) => [/>([^<]+)</.exec(l.html)?.[1], l.who]).filter(([words]: string[]) => words)),
  };
}

const byLibrarian = (...files: string[]) => ['librarian', ...files.sort()];
const status = (repo: string) => git(repo, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).sort();
const lines = (repo: string) => (existsSync(path.join(repo, LOG)) ? readdirSync(path.join(repo, LOG)) : []);

/** Files outside the library as someone may leave them, each way git tells apart; what it returns is their status. */
function handWork(repo: string): string[] {
  write(repo, 'secret.txt', 'changed\n');
  write(repo, '_meta/tool.py', 'print(2)\n');
  write(repo, '_meta/staged.md', 'staged\n');
  git(repo, 'add', '_meta/tool.py', '_meta/staged.md');
  write(repo, '_meta/tool.py', 'print(3)\n');
  write(repo, '.claude/new', 'untracked\n');
  return [' M secret.txt', '?? .claude/new', 'A  _meta/staged.md', 'MM _meta/tool.py'];
}

for (const [mode, at] of Object.entries(MODES)) {
  test(`in ${mode}, a librarian edit is one commit of the page and its log line, whatever is staged or changed outside, and is asked of hoard's check as made`, async (t) => {
    const s = await served(t, { at, before: handWork });
    const outside = status(s.h.repo);
    assert.equal(outside.length, 4, 'the baseline: work of each kind lies outside');
    const done = await s.edit();
    assert.deepEqual(done.json.result, { ok: true }, JSON.stringify(done.json));
    await s.checkpoint();
    assert.deepEqual(s.made(), [byLibrarian(LOG, `${at}${PAGE}`)]);
    assert.equal(s.fake.checks().at(-1)?.tree, git(s.h.repo, 'rev-parse', 'HEAD^{tree}').trim());
    assert.deepEqual(status(s.h.repo), outside);
    assert.equal(git(s.h.repo, 'show', ':_meta/tool.py'), 'print(2)\n', 'what was staged is still what was staged');
    assert.deepEqual(s.claims(), []);
  });

  for (const [when, from] of [['before the page is written', 1], ['only at the commit', 2]] as const) {
    test(`in ${mode}, an edit hoard's check refuses ${when} leaves the page, the index and the status as they were`, async (t) => {
      const s = await served(t, { at, before: handWork });
      const [outside, index, head] = [status(s.h.repo), git(s.h.repo, 'ls-files', '-s'), git(s.h.repo, 'rev-parse', 'HEAD')];
      s.fake.steer({ ...REFUSES, from });
      const done = await s.edit();
      assert.deepEqual([done.json.result?.ok, done.json.result?.reason], [false, 'refused'], JSON.stringify(done.json));
      assert.equal(s.fake.checks().length, from, 'the baseline: it was the check that refused');
      const now = () => [status(s.h.repo), git(s.h.repo, 'ls-files', '-s'), git(s.h.repo, 'rev-parse', 'HEAD')];
      assert.equal(s.page(), BEFORE);
      assert.deepEqual(now(), [outside, index, head]);
      await s.checkpoint();
      assert.deepEqual(now(), [outside, index, head]);
      assert.deepEqual([s.claims(), s.lib.history.gate.held(), lines(s.h.repo)], [[], [], []]);
    });
  }

  test(`in ${mode}, the words of a librarian commit that failed are credited to it at the next one, and what lies outside is untouched throughout`, async (t) => {
    const s = await served(t, { at, before: handWork });
    const outside = status(s.h.repo);
    const rest = () => status(s.h.repo).filter((line) => !line.endsWith(PAGE));
    const mend = s.failing();
    assert.notEqual((await s.edit()).status, 200);
    assert.deepEqual([s.page(), s.made()], [AFTER, []], 'the baseline: the words are on the page and in no commit');
    assert.deepEqual([rest(), lines(s.h.repo)], [outside, []]);
    mend();
    await s.put(PAGE, note(QUAY, OPEN, TYPED));
    await s.checkpoint();
    assert.deepEqual(s.made(), [['author', `${at}${PAGE}`], byLibrarian(LOG, `${at}${PAGE}`)]);
    assert.deepEqual(await s.who(), { 'The quay is old.': 'author', 'The gate is open.': 'librarian', 'Typed since.': 'author' });
    assert.deepEqual([status(s.h.repo), s.claims()], [outside, []]);
  });

  test(`in ${mode}, an edit of a tracked page the clone's ignore file names is the librarian's once, and one of an untracked page is in no commit and claimed no more`, async (t) => {
    const s = await served(t, { at, extra: (repo) => {
      git(repo, 'add', '-A');
      write(repo, '.gitignore', `${at}lore/\n`);
    } });
    assert.deepEqual((await s.edit()).json.result, { ok: true });
    await s.checkpoint();
    const once = [byLibrarian(LOG, `${at}${PAGE}`)];
    assert.deepEqual([s.made(), s.claims()], [once, []]);

    const loose = 'lore/Loose.html';
    await s.put(loose, BEFORE);
    assert.deepEqual((await s.op('pages.edit', { page: loose, before: BEFORE, after: AFTER, as: 'librarian' })).json.result, { ok: true });
    assert.deepEqual(s.claims(), []);
    // accepted away from the server, their pages come after them; one is in a repository of its own
    git(s.h.repo, 'init', '-q', `${at}inbox/own`);
    for (const away of ['lore/Away.html', 'inbox/own/Away.html']) {
      assert.equal((await s.op('git.credit', { page: away, before: BEFORE, after: AFTER })).status, 200);
      await s.put(away, note(QUAY, OPEN, TYPED));
    }
    await s.checkpoint();
    assert.deepEqual(s.made(), once);
    assert.deepEqual(status(s.h.repo), [`?? ${at}inbox/own/`]);
  });
}

// Rule: a rename takes a page out of the history only when its new name is one the history
// leaves out by its own rule, never because the clone's ignore file names it.
for (const [mode, at] of Object.entries(MODES)) {
  /** The clone ignores `lore/`, which holds a tracked page, a loose one and a loose one that links to the first. */
  const ignoring = (t: T) => served(t, { at, extra: (repo) => {
    git(repo, 'add', '-A');
    write(repo, '.gitignore', `${at}lore/\n`);
    write(repo, `${at}lore/Loose.html`, BEFORE);
    write(repo, `${at}lore/Ref.html`, note('<p data-block="r">See [[Tide]].</p>'));
  } });
  type Served = Awaited<ReturnType<typeof served>>;
  // a rename is told by its new name alone
  const pages = (s: Served) => s.made().map(([who, ...files]) => [who, ...files.filter((f) => f!.startsWith(`${at}lore/`)).sort()]);
  /** What the history holds of the folder the clone ignores. */
  const kept = (s: Served) => git(s.h.repo, 'ls-tree', '--name-only', `HEAD:${at}lore`).split('\n').filter(Boolean);

  test(`in ${mode}, a tracked page is committed under its new name though the ignore file names it, once and as the author's, and a loose page or a link's page is not`, async (t) => {
    const s = await ignoring(t);
    const renamed = await s.op('pages.rename', { id: PAGE, newPath: 'Ebb.html', openBookId: null });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
    assert.match(readFileSync(path.join(s.h.repo, at, 'lore/Ref.html'), 'utf8'), /\[\[Ebb/, 'the baseline: the rename wrote the link\'s page');
    const once = [['author', `${at}lore/Ebb.html`]];
    assert.deepEqual(pages(s), once);
    assert.deepEqual([kept(s), git(s.h.repo, 'show', `HEAD:${at}lore/Ebb.html`)], [['Ebb.html'], BEFORE]);
    assert.equal((await s.op('pages.rename', { id: 'lore/Loose.html', newPath: 'Free.html', openBookId: null })).status, 200);
    await s.checkpoint();
    assert.deepEqual(pages(s).filter((c) => c.length > 1), once);
    assert.deepEqual(status(s.h.repo), []);
  });

  test(`in ${mode}, a tracked page's sidecar and marks stay in the history under its new name though the ignore file names a folder of that name anywhere, and a loose page's do not`, async (t) => {
    const kept = (page: string) => ['marks', 'pages'].map((kind) => `${at}.neo/${kind}/lore/${page}.html.json`);
    const s = await served(t, { at, extra: (repo) => {
      for (const file of kept('Tide')) write(repo, file, '{}');
      git(repo, 'add', '-A');
      write(repo, '.gitignore', 'lore/\n');
      for (const file of [`${at}lore/Loose.html`, ...kept('Loose')]) write(repo, file, '{}');
    } });
    const held = () => git(s.h.repo, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').filter((f) => f.includes('lore/')).sort();
    assert.deepEqual(held(), [...kept('Tide'), `${at}lore/Tide.html`].sort(), 'the baseline');
    for (const [id, newPath] of [[PAGE, 'Ebb.html'], ['lore/Loose.html', 'Free.html']]) assert.equal((await s.op('pages.rename', { id, newPath, openBookId: null })).status, 200);
    await s.checkpoint();
    for (const file of kept('Free')) assert.ok(existsSync(path.join(s.h.repo, file)), `${file} moved too`);
    assert.deepEqual(held(), [...kept('Ebb'), `${at}lore/Ebb.html`].sort());
    assert.deepEqual(status(s.h.repo), []);
  });

  test(`in ${mode}, a page renamed into a folder the history leaves out is not staged under its new name`, async (t) => {
    const s = await ignoring(t);
    assert.equal((await s.op('pages.rename', { id: PAGE, newPath: 'Exports/Ebb.html', openBookId: null })).status, 200);
    await s.checkpoint();
    assert.deepEqual(pages(s), [['author', `${at}${PAGE}`]]);
    assert.deepEqual(status(s.h.repo), []);
  });

  test(`in ${mode}, a rename whose commit failed is in the next commit under its new name`, async (t) => {
    const s = await ignoring(t);
    const { git: g } = s.lib.history;
    const real = g.run;
    let failed = 0;
    g.run = async (cwd, args, o) => {
      if (!args.some((a) => a.includes('Neo-Checkpoint: page-rename'))) return real.call(g, cwd, args, o);
      failed += 1;
      throw new Error('the disk is full');
    };
    assert.notEqual((await s.op('pages.rename', { id: PAGE, newPath: 'Ebb.html', openBookId: null })).status, 200);
    g.run = real;
    assert.deepEqual([failed, pages(s)], [1, []], 'the baseline: the rename is in no commit');
    await s.checkpoint();
    assert.deepEqual(pages(s), [['author', `${at}lore/Ebb.html`]]);
    assert.deepEqual(kept(s), ['Ebb.html']);
  });
}

test('the log line of a librarian commit is in no feed and out of every device\'s reach, and the next pull and push take it along', async (t) => {
  const s = await served(t, { syncSeconds: 300 });
  const { seq } = await s.lib.tree.state();
  assert.deepEqual((await s.edit()).json.result, { ok: true });
  const [name, ...more] = lines(s.h.repo);
  assert.ok(name && !more.length, 'the baseline: one line was written');
  const line = `${LOG}${name}`;
  const words = readFileSync(path.join(s.h.repo, line), 'utf8');
  const reach = async () => {
    const version = git(s.h.repo, 'hash-object', line).trim();
    const replies = [
      await s.client.get(line), await s.client.put(line, 'mine', { 'If-Match': `"${version}"` }), await s.client.put(`${LOG}new.md`, 'mine', { 'If-None-Match': '*' }),
      await s.client.del(line, version), await s.client.move(line, 'inbox/line.html', version), await s.client.move('inbox/a.html', `${LOG}new.md`, s.lib.tree.version('inbox/a.html')!),
    ];
    assert.deepEqual(replies.map((r) => r.json.code), replies.map(() => 'not_served'));
    assert.deepEqual([lines(s.h.repo).includes(name), readFileSync(path.join(s.h.repo, line), 'utf8')], [true, words]);
  };
  await reach();

  pushFrom(s.h.other, { 'inbox/b.html': '<p>b</p>\n', [`${LOG}2026-01-02T030405Z-edit-0a1b2c.md`]: '- theirs\n' });
  const synced = await s.lib.sync.runOnce();
  assert.equal(synced.state, 'ok', synced.message);
  await reach();
  const fed = [seq, 0].map((since) => s.lib.tree.changes(since, 5000).changes.map((c) => c.path));
  assert.deepEqual(fed[0], [PAGE, 'inbox/b.html']);
  assert.deepEqual(fed[1]!.filter((p) => p.startsWith('_meta')), []);
  assert.equal(git(s.h.remote, 'show', `main:${line}`), words, 'the push took it along');
  assert.deepEqual(status(s.h.repo), []);
});

test('a rename in a served list is the author\'s, with the links to it, and a page Ripple makes is the librarian\'s, with its line of the log', async (t) => {
  const source = { page: 'sources/Notes.html', title: 'Notes' };
  const at = '2026-12-01T10:00:00Z';
  const RULINGS = '.neo/ripple/rulings.jsonl';
  const s = await served(t, {
    extra: (repo) => {
      write(repo, 'lore/Ref.html', note('<p data-block="r">See [[Tide]].</p>'));
      write(repo, source.page, '<p data-block="n">They built a wharf of stone.</p>\n');
      write(repo, RULINGS, [
        { version: 1, type: 'job', id: 'j-000000000003', at, state: 'judged', origin: 'asked', source, source_hash: 'a'.repeat(64), commit: null, hop: 0 },
        { version: 1, type: 'proposal', id: 'r-000000000003', at, job: 'j-000000000003', kind: 'mint', status: 'proposed', hop: 0, source, reason: 'New place.', target: 'Wharf', quote: 'a wharf of stone', text: 'A wharf.', model: 'judge-1' },
      ].map((r) => `${JSON.stringify(r)}\n`).join(''));
    },
    before: handWork,
  });
  const outside = status(s.h.repo);
  const renamed = await s.op('pages.rename', { id: PAGE, newPath: 'Ebb.html', openBookId: null });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
  const rename = s.made();
  assert.deepEqual(rename.map(([who]) => who), ['author']);
  assert.deepEqual(git(s.h.repo, 'show', '--format=', '--name-only', '--no-renames', 'HEAD').trim().split('\n').filter((f) => !f.startsWith('.neo/')).sort(), ['lore/Ebb.html', 'lore/Ref.html', PAGE]);

  const applied = await s.op('ripple.decide', { id: 'r-000000000003', decision: 'apply' });
  assert.equal(applied.json.result?.proposal.status, 'applied', JSON.stringify(applied.json));
  assert.deepEqual(s.made().slice(1), [['librarian', RULINGS, LOG, 'lore/Wharf.html']]);
  const line = lines(s.h.repo);
  assert.match(readFileSync(path.join(s.h.repo, LOG, line[0]!), 'utf8'), / · ripple · lore\/Wharf\.html · /);
  await s.checkpoint();
  assert.deepEqual([s.made().flat().filter((f) => /secret|tool|staged|claude/.test(f)), status(s.h.repo), s.claims()], [[], outside, []]);
});

const SECRET = note(QUAY, '<p data-block="b">SECRETWORD is open.</p>');

test('a claim on a page that is not served, or that a link leads to, is refused, and one kept from before puts none of its words in a commit', { skip: process.platform === 'win32' }, async (t) => {
  // each names a file outside the list, whose words are what the claimed edit would have made
  const reached = ['wiki/Wharf.html', 'lore/ln/Wharf.html', 'sources/Wharf.html', 'lore/deep/Wharf.html', 'lore/One.html'];
  const s = await served(t, {
    extra: (repo) => {
      write(repo, 'wiki/Wharf.html', BEFORE);
      write(repo, 'lore/deep/Wharf.html', BEFORE);
    },
    before: (repo, state) => {
      write(repo, 'wiki/Wharf.html', SECRET);
      write(repo, '_meta/Wharf.html', SECRET);
      symlinkSync('../_meta', path.join(repo, 'lore/ln'));
      symlinkSync('_meta', path.join(repo, 'sources'));
      renameSync(path.join(repo, 'lore/deep'), path.join(repo, '..', 'deep'));
      symlinkSync('../_meta', path.join(repo, 'lore/deep'));
      symlinkSync('../_meta/Wharf.html', path.join(repo, 'lore/One.html'));
      const kept = path.join(state, 'librarian-claims');
      mkdirSync(kept, { recursive: true });
      [...reached, PAGE].forEach((page, n) => writeFileSync(path.join(kept, `${n}.json`), JSON.stringify({ path: page, before: BEFORE, after: page === PAGE ? AFTER : SECRET, device: 'tablet', at: Date.now() + n })));
    },
  });
  for (const page of reached) {
    const asked = await s.op('git.credit', { page, before: BEFORE, after: SECRET });
    assert.deepEqual([asked.status, asked.json.code], [403, 'not_served'], page);
  }
  assert.equal((await s.op('git.credit', { page: 'lore/New.html', before: BEFORE, after: AFTER })).status, 200, 'a served page may be on its way');
  await s.put(PAGE, AFTER);
  await s.checkpoint();
  assert.ok(s.made().some(([who, ...files]) => who === 'librarian' && files.includes(PAGE)), `the baseline: a claim on a served page is credited, in ${JSON.stringify(s.made())}`);
  assert.equal(git(s.h.repo, 'log', '--all', '--format=%H', '-S', 'SECRETWORD').trim(), '', JSON.stringify(s.made()));
  for (const file of ['wiki/Wharf.html', '_meta/Wharf.html']) assert.equal(readFileSync(path.join(s.h.repo, file), 'utf8'), SECRET);
  assert.deepEqual(s.lib.history.gate.held(), []);
});

test('while .neo holds a link no claim is taken and no edit made', { skip: process.platform === 'win32' }, async (t) => {
  const s = await served(t, { before: (repo) => {
    mkdirSync(path.join(repo, '.neo'));
    symlinkSync('../_meta', path.join(repo, '.neo/pages'));
  } });
  const outside = status(s.h.repo).filter((line) => !line.includes('.neo'));
  for (const reply of [await s.edit(), await s.op('git.credit', { page: PAGE, before: BEFORE, after: AFTER })]) assert.deepEqual([reply.status, reply.json.code], [409, 'linked']);
  assert.deepEqual([s.page(), s.claims(), s.fake.checks(), status(s.h.repo).filter((line) => !line.includes('.neo'))], [BEFORE, [], [], outside]);
});

for (const link of ['_meta', '_meta/log.d']) {
  test(`where ${link} is a link, no line of the log is written or cleared through it, and the librarian's edit is committed`, { skip: process.platform === 'win32' }, async (t) => {
    const theirs = '2026-01-02T030405Z-neo-edit-0a1b2c.md';
    let elsewhere = '';
    const s = await served(t, { before: (repo) => {
      elsewhere = path.join(repo, '..', 'elsewhere');
      if (link === '_meta') renameSync(path.join(repo, '_meta'), elsewhere);
      else mkdirSync(elsewhere);
      const log = link === '_meta' ? path.join(elsewhere, 'log.d') : elsewhere;
      mkdirSync(log, { recursive: true });
      writeFileSync(path.join(log, theirs), '- line\n');
      rmSync(path.join(repo, link), { recursive: true, force: true });
      symlinkSync(elsewhere, path.join(repo, link));
      elsewhere = log;
    } });
    const done = await s.edit();
    assert.deepEqual(done.json.result, { ok: true }, JSON.stringify(done.json));
    assert.deepEqual(s.made(), [['librarian', PAGE]]);
    assert.deepEqual(readdirSync(elsewhere), [theirs]);
    assert.deepEqual(s.lib.lines.filter((l) => l.msg.startsWith('history.log_linked')).map((l) => l.link), [link]);
  });
}
