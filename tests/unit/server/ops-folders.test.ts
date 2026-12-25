// Rule: on a server given a list, the librarian and the hoard tools work below the listed
// names as they do in one library folder, and an op that would write outside them is refused
// with nothing written.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders, servesFile } from '../../../server/folders.ts';
import { openHoardTools } from '../../../server/hoard.ts';
import { createServer } from '../../../server/http.ts';
import { openLibrary } from '../../../server/library.ts';
import { openOps, type OpsOptions } from '../../../server/ops.ts';
import { fakeClock } from './clock.ts';
import { tempDir } from './history/git-support.ts';
import { commits, git, LIBRARIAN } from './history-support.ts';
import { captureLog, tempHoard } from './hoard.ts';
import { filesUnder, opDone } from './ops-support.ts';
import { clientFor } from './support.ts';
import { LIST, vault, write } from './vault.ts';

/** `extra` is run on the clone before it is committed and the server opens it. */
async function served(t: Parameters<typeof tempHoard>[0], extra: (repo: string) => void = () => {}, options: Partial<OpsOptions> = {}) {
  const h = vault(t);
  write(h.repo, 'writing/Field Notes.md', '# Field Notes\n');
  write(h.repo, '_deprecated/Gone.md', '# Gone\n');
  write(h.repo, 'projects/Quay.md', '# Quay\n');
  // a librarian's own page, which is the kind an op may edit
  write(h.repo, 'lore/Tide.html', '<p data-block="t1">The tide is slow.</p>');
  write(h.repo, '.neo/pages/lore/Tide.html.json', JSON.stringify({
    version: 1, source: { path: '/vault/Tide.md', name: 'Tide', sha256: 'a'.repeat(64) },
    frontmatter: { type: 'lore', provenance: { author: 'librarian' } }, imported: '2026-10-15T10:00:00Z',
  }));
  extra(h.repo);
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  const { lines, log } = captureLog();
  const library = await openLibrary({ repo: h.repo, library: h.library, folders: listFolders(LIST), state: h.state, log, author: null, librarian: LIBRARIAN, idleSeconds: 60, syncSeconds: 0, uv: { command: 'uv' }, clock: fakeClock().clock });
  const ops = await openOps(library, { log, state: h.state, ...options });
  const hoard = await openHoardTools({ repo: h.repo, state: h.state, log, serves: (name) => servesFile(library.history.repo, path.join(h.repo, name)), uv: { command: process.execPath } });
  const server = createServer(library.tree, { log, ops, hoard, gate: library.history.gate });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await hoard.close();
    await ops.close();
    await library.close();
  });
  const client = clientFor(server, 'tablet');
  return { h, library, ops, lines, client, op: (channel: string, payload: unknown) => opDone(client, channel, payload) };
}

test('Import List on a server given a list refuses every page inside the clone, as inside the library or as not served, and says so rather than failing', async (t) => {
  const { library, op } = await served(t);
  const seq = library.tree.currentSeq();
  const text = ['writing/Field Notes.md', '_deprecated/Gone.md', '../outside.md', 'to: wiki'].join('\n');
  const preview = await op('wiki.import', { list: { name: 'part.txt', text }, from: 'hoard' });
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.equal(preview.json.result.count, 0);
  assert.deepEqual(preview.json.result.left.map((l: { path: string; why: string }) => [l.path, l.why]), [
    ['writing/Field Notes.md', 'it is inside the library'],
    ['_deprecated/Gone.md', 'the server does not serve it: it serves what --folders (NEO_SERVER_FOLDERS) lists, and no link'],
    ['../outside.md', 'it is outside the hoard checkout'],
  ]);
  assert.equal(library.tree.currentSeq(), seq);
});

test('the hoard projects of a clone served by list are still listed', async (t) => {
  const { client } = await served(t);
  const reply = await client.call('GET', '/v1/hoard/projects');
  assert.deepEqual([reply.status, reply.json], [200, { projects: [{ name: 'Quay' }] }]);
});

test('librarian ops create, edit, mark and blame a page of a listed folder', async (t) => {
  const { h, op } = await served(t);
  const created = await op('pages.create', { tree: 'lore', path: 'Ebb.html', html: '<p data-block="e1">The ebb.</p>' });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  const edited = await op('pages.edit', { page: 'lore/Tide.html', before: '<p data-block="t1">The tide is slow.</p>', after: '<p data-block="t1">The tide is very slow.</p>', as: 'librarian' });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(edited.json.result.ok, true, JSON.stringify(edited.json));
  assert.equal(existsSync(path.join(h.repo, 'lore', 'Ebb.html')), true);
  assert.equal(readFileSync(path.join(h.repo, 'lore', 'Tide.html'), 'utf8'), '<p data-block="t1">The tide is very slow.</p>');
  assert.deepEqual(commits(h.repo)[0].files, ['lore/Tide.html']);

  const anchor = { exact: 'tide', prefix: 'The ', suffix: ' is very slow.', pIdx: 0, off: 4 };
  const marked = await op('marks.add', { page: 'lore/Tide.html', kind: 'comment', anchor, body: 'Which tide?' });
  assert.equal(marked.status, 200, JSON.stringify(marked.json));
  assert.equal(existsSync(path.join(h.repo, '.neo', 'marks', 'lore', 'Tide.html.json')), true);

  const blame = await op('git.blame', { page: 'lore/b.html' });
  assert.equal(blame.status, 200, JSON.stringify(blame.json));
  assert.deepEqual(blame.json.result.map((line: { who: string }) => line.who), ['author']);
});

test('a librarian op on a tree the list does not serve is refused, with nothing written', async (t) => {
  const { h, op } = await served(t);
  const head = git(h.repo, 'rev-parse', 'HEAD');
  const refusedOp = await op('pages.create', { tree: 'wiki', path: 'New.html', html: '<p>new</p>' });
  assert.deepEqual([refusedOp.status, refusedOp.json.code, refusedOp.json.reason], [409, 'refused', 'unsafe'], JSON.stringify(refusedOp.json));
  assert.equal(existsSync(path.join(h.repo, 'wiki')), false);
  assert.equal(git(h.repo, 'status', '--porcelain', '--untracked-files=all', '--', '.', ':!.neo'), '');
  assert.equal(git(h.repo, 'rev-parse', 'HEAD'), head);
});

// Rule: on a server given a list, no librarian op reads, lists, links to, marks or writes a
// page outside the list. Each check has its twin on a listed page.

const note = (body: string, type = 'lore') => `<meta name="type" content="${type}">\n${body}`;
// an existing page outside the list, which the librarian's own rules would take as its own
const WHARF = note('<p data-block="w1">Zebrawood {++piles++}.</p>');
const TIDE = note('<p data-block="t1">The tide is slow {++today++}.</p>');
const REF = note('<p data-block="r1">See [[Tide]].</p>');
const META = '<p>See [[Tide]].</p>';
const UNLISTED = 'wiki/Wharf.html';
const LISTED = 'lore/Tide.html';

function pagesAround(repo: string): void {
  write(repo, UNLISTED, WHARF);
  write(repo, LISTED, TIDE);
  write(repo, 'lore/Ref.html', REF);
  write(repo, '_meta/notes.html', META);
}
const onDisk = (repo: string, rel: string) => readFileSync(path.join(repo, rel), 'utf8');
/** What an op answered, for one line of assertion. */
const answered = (reply: { status: number; json: any }) => [reply.status, reply.json.code, reply.json.reason];

test('pages ops neither list, read nor write an unlisted page, and do all three to a listed one', async (t) => {
  const { h, op } = await served(t, pagesAround);
  const list = await op('pages.list', null);
  const ids = list.json.result.map((p: { id: string }) => p.id);
  assert.deepEqual(ids, ['lore/Ref.html', 'lore/Tide.html', 'lore/b.html', 'inbox/a.html'].sort((a, b) => (a < b ? -1 : 1)));
  const typed = await op('pages.typed', null);
  assert.deepEqual(typed.json.result.map((n: { id: string }) => n.id), [LISTED]);

  assert.equal((await op('pages.read', { id: UNLISTED })).json.result, null);
  assert.equal((await op('pages.read', { id: LISTED })).json.result.html, TIDE);

  const wrote = await op('pages.write', { id: UNLISTED, before: WHARF, after: `${WHARF}<p>more</p>` });
  assert.deepEqual(wrote.json.result, { ok: false, reason: 'missing' }, JSON.stringify(wrote.json));
  assert.deepEqual((await op('pages.write', { id: LISTED, before: TIDE, after: `${TIDE}<p>more</p>` })).json.result, { ok: true });

  // an existing page and a new one are refused alike, so the answer does not say which is there
  for (const file of ['Wharf.html', 'New.html']) {
    assert.deepEqual(answered(await op('pages.create', { tree: 'wiki', path: file, html: '<p>x</p>' })), [409, 'refused', 'unsafe'], file);
  }
  assert.equal((await op('pages.create', { tree: 'lore', path: 'New.html', html: '<p>x</p>' })).status, 200);
  assert.deepEqual(answered(await op('pages.rename', { id: UNLISTED, newPath: 'Pier.html', openBookId: null })), [409, 'refused', 'unsafe']);
  assert.equal(onDisk(h.repo, UNLISTED), WHARF);
  assert.equal(existsSync(path.join(h.repo, 'wiki', 'Pier.html')), false);

  // a path that goes below a file is the store's own refusal, listed or not
  assert.deepEqual(answered(await op('pages.read', { id: `${LISTED}/x.html` })), [409, 'refused', 'unsafe']);
});

test('a rename of a listed page changes the listed links to it and leaves an unlisted one byte for byte', async (t) => {
  const { h, op } = await served(t, pagesAround);
  const renamed = await op('pages.rename', { id: LISTED, newPath: 'Ebb.html', openBookId: null });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
  assert.equal(renamed.json.result.rewrittenFiles, 1);
  assert.equal(onDisk(h.repo, 'lore/Ref.html'), REF.replace('[[Tide]]', '[[Ebb]]'));
  assert.equal(onDisk(h.repo, '_meta/notes.html'), META);
  assert.equal(existsSync(path.join(h.repo, 'lore', 'Ebb.html')), true);
  assert.equal(existsSync(path.join(h.repo, '.neo', 'pages', '.rename.json')), false);
  assert.equal(git(h.repo, 'status', '--porcelain', '--', '_meta', 'wiki'), '');
});

test('a rename left part way, its note naming an unlisted file, is finished at the start without touching that file', async (t) => {
  const { h, op } = await served(t, (repo) => {
    pagesAround(repo);
    write(repo, '.neo/pages/.rename.json', JSON.stringify({
      version: 1, from: LISTED, to: 'lore/Ebb.html', files: ['_meta/notes.html', 'lore/Ref.html'], titles: true, at: '2026-12-24T10:00:00Z',
    }));
  });
  assert.equal(existsSync(path.join(h.repo, '.neo', 'pages', '.rename.json')), false);
  assert.equal(onDisk(h.repo, 'lore/Ref.html'), REF.replace('[[Tide]]', '[[Ebb]]'));
  assert.equal(onDisk(h.repo, '_meta/notes.html'), META);
  assert.equal((await op('pages.read', { id: 'lore/Ebb.html' })).json.result.html, TIDE);
});

test('a listed tree that is a link to an unlisted folder gives none of that folder\'s pages', async (t) => {
  const { op } = await served(t, (repo) => {
    pagesAround(repo);
    symlinkSync(path.join(repo, '_meta'), path.join(repo, 'sources'), 'junction');
  });
  const ids = (await op('pages.list', null)).json.result.map((p: { id: string }) => p.id);
  assert.equal(ids.includes('sources/notes.html'), false, String(ids));
  assert.equal(ids.includes(LISTED), true);
  assert.equal((await op('pages.read', { id: 'sources/notes.html' })).json.result, null);
});

const sidecarOfMarks = (page: string) => `.neo/marks/${page}.json`;
/** A sidecar with one comment and one suggestion, as the marks store writes them. */
const MARKS = JSON.stringify({
  version: 1,
  marks: [['m-one1', 'comment'], ['m-two2', 'substitution']].map(([id, kind]) => ({
    id, kind, state: 'open', created: { who: 'author', at: '2026-12-01T10:00:00.000Z' }, history: [],
    anchor: { exact: 'tide', prefix: 'The ', suffix: ' is', pIdx: 0, off: 4, commit: null },
    ...(kind === 'comment' ? {} : { proposed: 'ebb' }),
    thread: kind === 'comment' ? [{ id: 'e-one1', who: 'author', at: '2026-12-01T10:00:00.000Z', body: 'Which?' }] : [],
  })),
});

function marksAround(repo: string): void {
  pagesAround(repo);
  write(repo, sidecarOfMarks(UNLISTED), MARKS);
  write(repo, sidecarOfMarks(LISTED), MARKS);
}

test('marks ops neither show nor change the marks of an unlisted page, and do both for a listed one', async (t) => {
  const { h, op } = await served(t, marksAround);
  const anchor = { exact: 'tide', prefix: 'The ', suffix: ' is', pIdx: 0, off: 4 };
  const ask = (page: string) => [
    ['marks.add', { page, kind: 'comment', anchor, body: 'And?' }],
    ['marks.reply', { page, markId: 'm-one1', body: 'This one.' }],
    ['marks.state', { page, markId: 'm-one1', state: 'resolved' }],
    ['review.verdict', { page, markId: 'm-two2', state: 'flagged', reason: 'No.' }],
  ] as const;

  const none = await op('marks.list', { page: UNLISTED });
  assert.deepEqual(none.json.result, [], JSON.stringify(none.json));
  for (const [channel, payload] of ask(UNLISTED)) {
    assert.deepEqual(answered(await op(channel, payload)), [409, 'refused', 'missing'], channel);
  }
  assert.equal(onDisk(h.repo, sidecarOfMarks(UNLISTED)), MARKS);

  assert.equal((await op('marks.list', { page: LISTED })).json.result.length, 2);
  for (const [channel, payload] of ask(LISTED)) {
    const reply = await op(channel, payload);
    assert.equal(reply.status, 200, `${channel}: ${JSON.stringify(reply.json)}`);
  }
});

test('review ops never take an unlisted page for the librarian\'s or edit it, and do a listed one', async (t) => {
  const { h, op } = await served(t, (repo) => {
    pagesAround(repo);
    write(repo, `.neo/pages/${UNLISTED}.json`, '{}');
  });
  assert.deepEqual((await op('review.owners', { pages: [UNLISTED, LISTED] })).json.result, { librarian: [LISTED] });
  assert.deepEqual((await op('review.owners', { tree: 'wiki' })).json.result, { librarian: [] });
  assert.deepEqual((await op('review.owners', { tree: 'lore' })).json.result, { librarian: ['lore/Ref.html', LISTED] });

  const edit = (page: string, before: string, as: string) => op('pages.edit', { page, before, after: before.replace('<p', '<p class="x"'), as });
  assert.deepEqual((await edit(UNLISTED, WHARF, 'librarian')).json.result, { ok: false, reason: 'owned' });
  assert.deepEqual((await edit(UNLISTED, WHARF, 'author')).json.result, { ok: false, reason: 'missing' });
  assert.equal(onDisk(h.repo, UNLISTED), WHARF);
  assert.deepEqual((await edit(LISTED, TIDE, 'librarian')).json.result, { ok: true });
  assert.notEqual(onDisk(h.repo, LISTED), TIDE);
});

test('companion ops neither name nor quiet an unlisted page, and do both for a listed one', async (t) => {
  const quiet = (...ids: string[]) => ({ version: 1, quiet: Object.fromEntries(ids.map((id) => [id, { title: path.basename(id, '.html'), at: '2026-12-01T10:00:00.000Z' }])) });
  const { h, op } = await served(t, (repo) => {
    pagesAround(repo);
    // quietened while the list still named wiki, or by NEO on the whole library
    write(repo, '.neo/companion.json', JSON.stringify(quiet('wiki/Old.html', 'lore/b.html')));
  });
  assert.deepEqual((await op('companion.state', null)).json.result, { quiet: ['lore/b.html'] });

  const read = await op('companion.read', { page: 'lore/Ref.html', before: '', after: '<p>The Wharf met the Tide.</p>' });
  assert.deepEqual(read.json.result, { added: 1 }, JSON.stringify(read.json));
  const marks = (await op('marks.list', { page: 'lore/Ref.html' })).json.result;
  assert.deepEqual(marks.map((m: { anchor: { exact: string } }) => m.anchor.exact), ['Tide']);

  const refusedQuiet = await op('companion.quiet', { page: UNLISTED, quiet: true });
  assert.deepEqual([refusedQuiet.status, refusedQuiet.json.code], [404, 'not_found'], JSON.stringify(refusedQuiet.json));
  assert.deepEqual((await op('companion.quiet', { page: LISTED, quiet: true })).json.result, { quiet: ['lore/b.html', LISTED] });
  assert.equal(Object.hasOwn(JSON.parse(onDisk(h.repo, '.neo/companion.json')).quiet, 'wiki/Old.html'), true, 'what was there is kept');
});

/** A waiting job and a waiting card of one source page, as ripple's log holds them. */
function ruled(n: number, page: string): string {
  const at = '2026-12-01T10:00:00Z';
  const source = { page, title: path.basename(page, '.html') };
  const job = `j-00000000000${n}`;
  return [
    { version: 1, type: 'job', id: job, at, state: 'judged', origin: 'asked', source, source_hash: 'a'.repeat(64), commit: null, hop: 0 },
    { version: 1, type: 'job', id: `j-10000000000${n}`, at, state: 'packeted', origin: 'asked', source, source_hash: 'b'.repeat(64), commit: null, hop: 0 },
    { version: 1, type: 'proposal', id: `r-00000000000${n}`, at, job, kind: 'topic', status: 'proposed', hop: 0, source, reason: 'Same coast.', target: 'Ref', line: '[[Tide]]' },
  ].map((r) => `${JSON.stringify(r)}\n`).join('');
}

test('ripple ops neither take, tell of nor put in a packet an unlisted page, and do all three for a listed one', async (t) => {
  const { h, client, op } = await served(t, (repo) => {
    pagesAround(repo);
    write(repo, '.neo/ripple/rulings.jsonl', ruled(1, UNLISTED) + ruled(2, LISTED));
  });
  const overview = async () => (await op('ripple.overview', null)).json.result;
  const before = await overview();
  assert.deepEqual(before.jobs.map((j: { title: string }) => j.title), ['Tide']);
  assert.deepEqual(before.proposals.map((p: { from: string }) => p.from), ['Tide']);

  const log = onDisk(h.repo, '.neo/ripple/rulings.jsonl');
  const refused = await op('ripple.ask', { page: UNLISTED });
  assert.notEqual(refused.status, 200, JSON.stringify(refused.json));
  assert.equal(onDisk(h.repo, '.neo/ripple/rulings.jsonl'), log);

  const asked = await op('ripple.ask', { page: 'lore/Ref.html' });
  assert.equal(asked.json.result.made, true, JSON.stringify(asked.json));
  const packet = (await client.get(asked.json.result.packet)).body.toString('utf8');
  assert.equal(packet.includes('lore/Tide'), true, packet);
  assert.equal(/Zebrawood|wiki\/Wharf/.test(packet), false, packet);
});

test('applying a card for a new page never reads an unlisted file at the path it would take', async (t) => {
  const at = '2026-12-01T10:00:00Z';
  const source = { page: 'sources/Notes.html', title: 'Notes' };
  const card = [
    { version: 1, type: 'job', id: 'j-000000000003', at, state: 'judged', origin: 'asked', source, source_hash: 'a'.repeat(64), commit: null, hop: 0 },
    { version: 1, type: 'proposal', id: 'r-000000000003', at, job: 'j-000000000003', kind: 'mint', status: 'proposed', hop: 0, source, reason: 'New place.', target: 'Wharf', quote: 'a wharf of stone', text: 'A wharf.' },
  ].map((r) => `${JSON.stringify(r)}\n`).join('');
  const applied = async (lore: boolean) => {
    const { h, op } = await served(t, (repo) => {
      if (!lore) rmSync(path.join(repo, 'lore'), { recursive: true });
      // a folder where the page would be: whatever reads it fails
      write(repo, `${UNLISTED}/keep`, 'x');
      write(repo, source.page, '<p data-block="n1">They built a wharf of stone.</p>');
      write(repo, '.neo/ripple/rulings.jsonl', card);
    });
    const reply = await op('ripple.decide', { id: 'r-000000000003', decision: 'apply' });
    assert.equal(reply.status, 200, JSON.stringify(reply.json));
    return { h, ...reply.json.result.proposal as { status: string; delta?: string } };
  };

  const refused = await applied(false);
  assert.deepEqual([refused.status, /does not serve/.test(refused.delta ?? '')], ['deferred', true], refused.delta);
  const listed = await applied(true);
  assert.equal(listed.status, 'applied', listed.delta);
  assert.equal(existsSync(path.join(listed.h.repo, 'lore', 'Wharf.html')), true);
});

test('the library check resolves no citation to an unlisted page, and reads a listed one for it', async (t) => {
  const { op } = await served(t, pagesAround);
  const made = await op('pages.create', { tree: 'lore', path: 'Cites.html', html: note('<p>[[Wharf#^w1]] and [[Tide#^gone]].</p>') });
  assert.equal(made.status, 200, JSON.stringify(made.json));
  assert.equal((await op('git.checkpoint', { reason: 'book-close' })).status, 200);
  const { findings } = (await op('git.findings', null)).json.result;
  assert.deepEqual(findings.filter((f: { rule: string }) => f.rule === 'Citations-Resolve').map((f: { message: string }) => f.message), [
    '[[Wharf#^w1]] names no page',
    "[[Tide#^gone]] names no block 'gone' in lore/Tide.html",
  ]);
});

test('Import List leaves out, with why, a page bound for an unlisted tree, and brings in one bound for a listed tree', async (t) => {
  const oldVault = tempDir(t, 'neo-old-vault-');
  write(oldVault, 'Kept.md', '# Kept\n');
  write(oldVault, 'Wharf.md', '# Wharf\n');
  const { h, op } = await served(t, pagesAround, { oldVault });
  const list = { name: 'part.txt', text: ['Kept.md', 'to: wiki', 'Wharf.md'].join('\n') };
  const preview = await op('wiki.import', { list, from: 'old-vault' });
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.deepEqual([preview.json.result.count, preview.json.result.left.map((l: { path: string; why: string }) => [l.path, l.why])],
    [1, [['Wharf.md', 'the server does not serve wiki/']]]);
  const done = await op('wiki.import', { list, from: 'old-vault', apply: true });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(existsSync(path.join(h.repo, 'sources', 'Kept.html')), true);
  assert.equal(onDisk(h.repo, UNLISTED), WHARF);
  assert.equal(existsSync(path.join(h.repo, '.neo', 'pages', 'wiki')), false);
});

test('a ripple run leaves a waiting job of an unlisted page as it is, and packets a listed one\'s', async (t) => {
  const open = (n: number, page: string) => `${JSON.stringify({
    version: 1, type: 'job', id: `j-20000000000${n}`, at: '2026-12-01T10:00:00Z', state: 'open', origin: 'asked',
    source: { page, title: path.basename(page, '.html') }, source_hash: 'c'.repeat(64), commit: null, hop: 0,
  })}\n`;
  const { h, op } = await served(t, (repo) => {
    pagesAround(repo);
    write(repo, '.neo/ripple/rulings.jsonl', open(1, UNLISTED) + open(2, LISTED));
  });
  const run = await op('ripple.run', {});
  assert.equal(run.status, 200, JSON.stringify(run.json));
  const states = new Map(onDisk(h.repo, '.neo/ripple/rulings.jsonl').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.type === 'job').map((r) => [r.source.page, r.state]));
  assert.deepEqual([states.get(UNLISTED), states.get(LISTED)], ['open', 'packeted']);
});

test('ripple.embed gives the meaning model no unlisted page, and the listed ones', async (t) => {
  const seen: string[] = [];
  const load = async () => async (texts: string[]) => { seen.push(...texts); return texts.map((text) => [text.length, 1]); };
  const { client, op } = await served(t, pagesAround, { embed: { device: 'cpu', cache: '', load } });
  const asked = await op('ripple.ask', { page: 'lore/Ref.html' });
  assert.equal(asked.status, 200, JSON.stringify(asked.json));
  const embedded = await op('ripple.embed', {});
  assert.equal(embedded.status, 200, JSON.stringify(embedded.json));
  assert.equal(seen.some((text) => text.includes('tide is slow')), true, String(seen));
  assert.equal(seen.some((text) => text.includes('Zebrawood')), false, String(seen));
  const packet = (await client.get(asked.json.result.packet)).body.toString('utf8');
  assert.equal(/Zebrawood|wiki\/Wharf/.test(packet), false, packet);
});

// Rule: while .neo is a link or holds one, at any depth, no op runs, whichever store would
// have followed it, and neither does the rename the start would finish.

const SECRET = 'Greenheart';
/** What stands behind the links: names the stores would open, with words that are no JSON. */
const BEHIND = ['companion.json', 'rulings.jsonl', 'marks/lore/Tide.html.json', 'lore/Tide.html.json', 'c1.json', 'brief.md'];

/** Turns `at` into a link to `to`, both from the clone's top. A folder's link is a junction, which Windows lets anyone make. */
function link(repo: string, at: string, to: string): void {
  mkdirSync(path.join(repo, path.dirname(at)), { recursive: true });
  rmSync(path.join(repo, at), { recursive: true, force: true });
  symlinkSync(path.join(repo, to), path.join(repo, at), to.endsWith('.json') || to.endsWith('.md') ? 'file' : 'junction');
}

const LINKS: [at: string, to: string][] = [
  ['.neo', '_meta'], ['.neo/marks', '_meta'], ['.neo/ripple', '_meta'], ['.neo/ripple/packets', '_meta'], ['.neo/pages/lore', '_meta/lore'], ['.neo/a/b/c/d', '_meta/gone'],
  ...(process.platform === 'win32' ? [] : [['.neo/companion.json', '_meta/companion.json'], ['.neo/marks/lore/Tide.html.json', '_meta/rulings.jsonl'], ['.neo/ripple/brief.md', '_meta/brief.md']] as [string, string][]),
];

for (const [at, to] of LINKS) {
  test(`with ${at} a link, every op and every long job is refused by name, and nothing behind it is read, made or told`, async (t) => {
    const { h, ops, op, client, lines } = await served(t, (repo) => {
      pagesAround(repo);
      for (const rel of BEHIND) write(repo, `_meta/${rel}`, `${SECRET} is no JSON`);
      link(repo, at, to);
    });
    const before = filesUnder(path.join(h.repo, '_meta'));
    const answers = [];
    // every channel, known by the server's own list, then those that take a payload with one they would run
    for (const channel of ops.channels) answers.push([channel, await op(channel, null)] as const);
    for (const [channel, payload] of [
      ['marks.list', { page: LISTED }], ['companion.state', null], ['companion.quiet', { page: LISTED, quiet: true }], ['ripple.run', {}], ['ripple.embed', {}], ['ripple.ask', { page: LISTED }],
      ['wiki.import', { list: { name: 'l.txt', text: 'a.md' }, from: 'hoard', apply: true }],
    ] as const) answers.push([channel, await op(channel, payload)] as const);
    for (const [channel, reply] of answers) {
      assert.deepEqual([reply.status, reply.json.code, reply.json.path, reply.job], [409, 'linked', at, null], `${channel}: ${JSON.stringify(reply.json)}`);
      assert.ok(reply.json.message.includes(at), reply.json.message);
    }
    assert.ok(answers.length > 20, 'the channels were asked');
    assert.deepEqual(filesUnder(path.join(h.repo, '_meta')), before);
    assert.equal(JSON.stringify([answers, lines]).includes(SECRET), false);

    // the twin: a key refused so is not spent, and its op runs once the link is gone
    const keyed = () => client.call('POST', '/v1/ops/pages.create', {
      body: JSON.stringify({ tree: 'lore', path: 'Later.html', html: '<p>x</p>' }), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'later' },
    });
    assert.equal((await keyed()).json.code, 'linked');
    rmSync(path.join(h.repo, at));
    const later = await keyed();
    assert.equal(later.status, 200, JSON.stringify(later.json));
  });
}

test('a long job that waited while .neo became a link is refused when its turn comes', async (t) => {
  let go = () => {};
  const loading = new Promise<void>((resolve) => { go = resolve; });
  const { h, ops, client } = await served(t, pagesAround, { embed: { device: 'cpu', cache: '', load: async () => { await loading; throw new Error('no model'); } } });
  const start = async (channel: string) => (await client.call('POST', `/v1/ops/${channel}`, { body: '{}', headers: { 'Content-Type': 'application/json' } }));
  assert.equal((await start('ripple.embed')).status, 202);
  const waiting = await start('ripple.run');
  assert.equal(waiting.status, 202, 'the baseline: it was let in');
  link(h.repo, '.neo/ripple', '_meta');
  const before = filesUnder(path.join(h.repo, '_meta'));
  go();
  await ops.settled();
  const ended = ops.job(waiting.json.job.id);
  assert.deepEqual([ended.state, ended.error?.code, ended.error?.path], ['failed', 'linked', '.neo/ripple']);
  assert.deepEqual(filesUnder(path.join(h.repo, '_meta')), before);
});

test('a rename left part way is not finished at the start while its note is reached by a link, and is once it is not', async (t) => {
  for (const at of ['.neo', '.neo/pages']) {
    const under = at === '.neo' ? '_meta/pages' : '_meta';
    for (const linked of [true, false]) {
      const { h, lines } = await served(t, (repo) => {
        pagesAround(repo);
        write(repo, `${under}/.rename.json`, JSON.stringify({ version: 1, from: LISTED, to: 'lore/Ebb.html', files: [], titles: true, at: '2026-12-24T10:00:00Z' }));
        if (linked) { link(repo, at, '_meta'); return; }
        rmSync(path.join(repo, at), { recursive: true, force: true });
        renameSync(path.join(repo, '_meta'), path.join(repo, at));
      });
      assert.equal(existsSync(path.join(h.repo, 'lore/Ebb.html')), !linked, `${at} linked ${linked}`);
      assert.equal(existsSync(path.join(h.repo, `${linked ? under : '.neo/pages'}/.rename.json`)), linked, 'its note stays with it');
      assert.equal(lines.some((l) => JSON.stringify(l).includes(`${at} is a link`)), linked, 'and the log says why');
    }
  }
});
