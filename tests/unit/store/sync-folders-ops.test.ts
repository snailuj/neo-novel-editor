import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as validators from '../../../src/generated/validators.cjs';
import { createOpsQueue, QUEUED_CHANNELS } from '../../../src/store/sync/ops.ts';
import { SyncOffline, type OpResult, type Remote } from '../../../src/store/sync/remote.ts';
import { startServer, tempHoard } from '../server/support.ts';
import { faulty, foldCase, ignoresCase, lister, type Faulty } from './sync-support.ts';

// The librarian's ops under a changing list of folders. An op is about a page, and while that page
// is off the list the server takes it for one that is not there. So the op does not go: what it
// wrote stands here, in files that wait for their name as any file does, and it holds nothing up.

interface Cleanup { after(fn: () => void | Promise<void>): void }
// a server lists the app's own folder whatever it was told to serve
const NO_LORE = ['.neo/', 'book-*/', 'inbox/'];
const ALL = [...NO_LORE, 'lore/'];
const A = 'lore/a.html';
const B = 'inbox/b.html';
const marksOf = (p: string) => `.neo/marks/${p}.json`;

/** Where the ops below run: on the server or on a device's copy. */
interface Place { read(p: string): Promise<string | null>; write(p: string, text: string): Promise<void>; remove(p: string): Promise<void>; id(): string }
interface Request { page?: string; id?: string; path?: string; links?: string[]; openBookId?: string | null; before?: string; after?: string; text?: string; tree?: string; html?: string; newPath?: string; bookId?: string; chId?: string; body?: string }

/** The app's ops in short: a page made, changed or renamed (its comments go along, and the links in the pages `links` names change), and what is noted beside a page or a chapter. */
async function runOp(at: Place, channel: string, q: Request): Promise<unknown> {
  if (channel === 'git.credit') return null;
  if (channel === 'pages.create') { await at.write(`${q.tree}/${q.path}`, q.html!); return { id: `${q.tree}/${q.path}` }; }
  const page = q.page ?? q.id ?? `${q.bookId}/chapters/${q.chId}.html`;
  const text = await at.read(page);
  if (text === null) return { ok: false, reason: 'missing' };
  if (channel === 'pages.rename') return runRename(at, page, q);
  if (channel !== 'pages.edit' && channel !== 'pages.write') return runBeside(at, channel, page, q);
  if (text !== q.before) return { ok: false, reason: 'stale' };
  await at.write(page, q.after!);
  return { ok: true };
}
async function runBeside(at: Place, channel: string, page: string, q: Request): Promise<unknown> {
  const id = at.id();
  const beside = q.bookId ? `.neo/${q.bookId}/chapters/${q.chId}.json` : marksOf(page);
  await at.write(beside, JSON.stringify([...JSON.parse(await at.read(beside) ?? '[]'), { id, text: q.text ?? q.body ?? channel }]));
  return { id };
}
async function runRename(at: Place, page: string, q: Request): Promise<unknown> {
  const name = q.path ?? `${page.slice(0, page.indexOf('/'))}/${q.newPath}`;
  for (const [from, to] of [[page, name], [marksOf(page), marksOf(name)]]) {
    const moved = await at.read(from);
    if (moved !== null) { await at.write(to, moved); await at.remove(from); }
  }
  for (const p of q.links ?? []) { const linking = await at.read(p); if (linking !== null) await at.write(p, linking.replaceAll(page, name)); }
  return { id: name };
}

interface OpsDevice extends Faulty {
  online: boolean;
  call(channel: string, q: Request): Promise<unknown>;
  queued(): number;
  /** Runs before each op goes, and can lose it. */
  onOp: ((channel: string) => void) | null;
}

async function setup(t: Cleanup, folders: unknown = ALL) {
  const { client } = await startServer(t, tempHoard(t));
  const server = lister(client.url, folders);
  let n = 0;
  const etag = async (p: string) => (await client.get(p)).headers.etag;
  const there: Place = {
    async read(p) { const got = await client.get(p); return got.status === 200 ? got.body.toString('utf8') : null; },
    async write(p, text) { const old = await etag(p); assert.ok((await client.put(p, text, old ? { 'If-Match': String(old) } : { 'If-None-Match': '*' })).status < 300); },
    async remove(p) { assert.ok((await client.del(p, String(await etag(p)).replace(/"/g, ''))).status < 300); },
    id: () => { n += 1; return `srv-${n}`; },
  };
  const answered = new Map<string, OpResult>();
  const ran: string[] = [];
  // a page outside the list is, to an op there, a page that is not there
  const asServed: Place = { ...there, read: async (p) => (server.serves(p) ? there.read(p) : null) };
  server.runs = async (channel, payload, key) => {
    const seen = answered.get(key!);
    if (seen) return seen;
    ran.push(`${channel} ${(payload as Request).page ?? (payload as Request).id}`);
    const out: OpResult = { ok: true, result: await runOp(asServed, channel, payload as Request), seq: 0 };
    answered.set(key!, out);
    return out;
  };

  const make = (name: string, clock: { at: number } = { at: Date.now() }, root?: string): OpsDevice => {
    const real = server.remote(name);
    const box = { online: true, onOp: null as OpsDevice['onOp'] };
    const gate = <X extends unknown[], R>(fn: (...x: X) => Promise<R>) => async (...x: X): Promise<R> => { if (!box.online) throw new SyncOffline('no server', { refused: true }); return fn(...x); };
    const remote: Remote = {
      url: real.url, state: gate(real.state), changes: gate(real.changes), get: gate(real.get), put: gate(real.put), remove: gate(real.remove),
      op: gate(async (channel, payload, key) => { box.onOp?.(channel); return real.op(channel, payload, key); }),
    };
    const base = faulty(t, client.url, { remote, root });
    const at = (p: string) => path.join(base.root, ...p.split('/'));
    const here: Place = {
      read: async (p) => base.read(p),
      async write(p, text) { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), text); },
      remove: async (p) => fs.rmSync(at(p)),
      id: () => { n += 1; return `${name}-${n}`; },
    };
    const open = () => {
      const made = createOpsQueue({ root: base.root, sync: base.sync, remote: () => remote, log: (s, x) => base.logs.push(`${s}: ${String(x)}`), now: () => clock.at });
      base.sync.setAfterPush((r) => made.flush(r));
      return made;
    };
    let ops = open();
    const crash = base.crash.bind(base);
    base.crash = () => { crash(); ops = open(); };
    return Object.defineProperties(base, {
      online: { get: () => box.online, set: (on: boolean) => { box.online = on; } },
      onOp: { get: () => box.onOp, set: (fn: OpsDevice['onOp']) => { box.onOp = fn; } },
      call: { value: (channel: string, q: Request) => ops.call(channel, q, (p) => runOp(here, channel, p as Request)) },
      queued: { value: () => ops.pending() },
    }) as OpsDevice;
  };
  return { server, client, there, ran, make };
}
const ticks = async (n: number, ...ds: Faulty[]) => { for (let i = 0; i < n; i += 1) for (const d of ds) await d.sync.tick(); };
const edit = (page: string, before: string, after: string) => ({ page, before, after, as: 'librarian' });
const texts = (marks: string | null) => (JSON.parse(marks ?? '[]') as { text: string }[]).map((m) => m.text);
const about = (asked: string[], name: string) => asked.filter((r) => r.includes(name));
const calm = (d: OpsDevice) => assert.deepEqual([d.sync.pending(), d.queued(), d.clashes(), d.sync.status().online], [[], 0, [], true]);

// Rule: an op is not sent while its page is off the list, nor is anything it wrote for that page; the rest of the queue goes on.
test('ops queued offline on a page that then comes off the list stay here, hold up no other, and their words go up when the name returns', async (t) => {
  for (const crash of [false, true]) {
    const { server, there, ran, make } = await setup(t);
    const [a, b] = [make('a'), make('b')];
    await a.write(A, 'one'); await a.write(B, 'b'); await ticks(2, a, b);
    a.online = false; await a.sync.tick();
    await a.call('pages.edit', edit(A, 'one', 'one and the librarian'));
    await a.call('marks.add', { page: A, text: 'a comment' });
    await a.call('marks.add', { page: B, text: 'another' });
    assert.equal(a.queued(), 3);
    await server.restart(NO_LORE); a.online = true; server.asked.length = 0;
    if (crash) { a.sync.saveIndex(); a.crash(); }
    await ticks(2, a, b);
    assert.deepEqual([ran, about(server.asked, A)], [[`marks.add ${B}`], []]);
    assert.deepEqual([a.read(A), texts(a.read(marksOf(A))), texts(await there.read(marksOf(B)))], ['one and the librarian', ['a comment'], ['another']]);
    calm(a);
    await a.write(B, 'b, typed on'); await ticks(1, a);
    assert.equal(await there.read(B), 'b, typed on');

    await server.restart(ALL); await ticks(3, a, b);
    assert.deepEqual([await there.read(A), texts(await there.read(marksOf(A)))], ['one and the librarian', ['a comment']]);
    assert.deepEqual(ran, [`marks.add ${B}`, `git.credit ${A}`], 'its lines are the librarian\'s still');
    assert.deepEqual(b.files(), a.files());
    calm(a); calm(b);
  }
});

test('an op made while its page is off the list runs here only, online or not, whether or not this device knew it was off', async (t) => {
  for (const how of ['known', 'offline', 'not known'] as const) {
    const { server, there, ran, make } = await setup(t);
    const a = make('a');
    await a.write(A, 'one'); await ticks(1, a);
    await server.restart(NO_LORE);
    if (how !== 'not known') await ticks(1, a);
    if (how === 'offline') { a.online = false; await a.sync.tick(); }
    server.asked.length = 0;
    assert.deepEqual(await a.call('pages.edit', edit(A, 'one', 'two')), { ok: true }, how);
    assert.ok((await a.call('marks.add', { page: A, text: 'a comment' }) as { id: string }).id.startsWith('a-'), how);
    a.online = true; await ticks(2, a);
    if (how !== 'not known') assert.deepEqual(about(server.asked, A), [], how);
    assert.deepEqual([a.read(A), await there.read(A), ran.filter((r) => !r.startsWith('pages.edit'))], ['two', 'one', []], how);
    calm(a);
    await server.restart(ALL); await ticks(3, a);
    assert.deepEqual([await there.read(A), texts(await there.read(marksOf(A)))], ['two', ['a comment']], how);
    calm(a);
  }
});

test('a server that starts again with another list at any point of a tick loses no queued op\'s words and keeps none of them aside', async (t) => {
  for (let after = 0; after < 12; after += 1) {
    const { server, there, make } = await setup(t);
    const a = make('a');
    await a.write(A, 'one'); await a.write(B, 'b'); await ticks(1, a);
    a.online = false; await a.sync.tick();
    await a.call('pages.edit', edit(A, 'one', 'two')); await a.call('marks.add', { page: A, text: 'a comment' }); await a.call('marks.add', { page: B, text: 'another' });
    a.online = true;
    server.restartAfter(after, NO_LORE); await ticks(4, a);
    assert.deepEqual([a.read(A), texts(a.read(marksOf(A))), texts(await there.read(marksOf(B)))], ['two', ['a comment'], ['another']], `after ${after}`);
    calm(a);
    await server.restart(ALL); await ticks(3, a);
    assert.deepEqual([await there.read(A), texts(await there.read(marksOf(A)))], ['two', ['a comment']], `after ${after}`);
    assert.deepEqual([a.sync.pending(), a.queued()], [[], 0]);
  }
});

/** What the window sends on each queued channel about `page`, or about `newer` where the op makes a page, and the file its words are in then. A channel is one of these or has none. */
function requests(page: string, before: string): [channel: string, payload: Record<string, unknown>, file: string][] {
  const [tree, name] = page.split('/');
  const [chapter, ch] = ['book-a/chapters/c1.html', { bookId: 'book-a', chId: 'c1' }];
  const anchor = { exact: 'w', prefix: '', suffix: '', pIdx: 0, off: 0 };
  const beside = (channel: string, rest: Record<string, unknown>): [string, Record<string, unknown>, string][] => (page === chapter
    ? [[channel, { ...ch, ...rest }, '.neo/book-a/chapters/c1.json']] : [[channel, { page, ...rest }, marksOf(page)]]);
  return [
    ...beside('marks.add', { kind: 'comment', anchor, body: 'secret' }),
    ...beside('marks.reply', { markId: 'm-1', body: 'secret' }),
    ...beside('marks.state', { markId: 'm-1', state: 'resolved' }),
    ...beside('review.verdict', { markId: 'm-1', state: 'flagged', reason: 'secret' }),
    ...(page === chapter ? [] : [
      ['pages.edit', { page, before, after: 'secret', as: 'librarian' }, page],
      ['pages.edit', { page, before, after: 'secret', as: 'author' }, page],
      ['pages.write', { id: page, before, after: 'secret' }, page],
      ['pages.create', { tree, path: 'New.html', html: 'secret' }, `${tree}/New.html`],
      ['pages.rename', { id: page, newPath: `sub/${name}`, openBookId: null }, `${tree}/sub/${name}`],
      ['companion.quiet', { page, quiet: true }, marksOf(page)],
    ] as [string, Record<string, unknown>, string][]),
  ];
}
const validatorOf = (channel: string) => (validators as unknown as Record<string, (data: unknown) => boolean>)[`validateHoard${channel.split('.').map((w) => w[0].toUpperCase() + w.slice(1)).join('')}V1`];

// Rule: whatever names an op's page, an op about one the server does not list runs here, and one about a page it lists runs there.
test('every channel that is an op on the server is one only for a page the server lists, and elsewhere does its work here', async (t) => {
  const tried = new Set<string>();
  for (const page of [A, 'book-a/chapters/c1.html']) {
    for (const [channel, payload, file] of requests(page, 'secret words')) {
      assert.ok(validatorOf(channel)(payload), `${channel}: not a request the app makes`);
      tried.add(channel);
      for (const how of ['listed', 'off', 'just taken off', 'taken off while it waits'] as const) {
        const what = `${channel} on ${page}, ${how}`;
        const { server, there, ran, make } = await setup(t);
        const a = make('a');
        await a.write(page, 'secret words'); await ticks(1, a);
        const waits = how === 'taken off while it waits';
        const takeOff = () => server.restart(['.neo/', 'inbox/']);
        if (waits) { a.online = false; await a.sync.tick(); } else if (how !== 'listed') await takeOff();
        if (how === 'off') await ticks(1, a);
        server.asked.length = 0;
        const was = JSON.stringify(a.files());
        await a.call(channel, payload);
        const done = a.read(file);
        assert.ok(done !== null && JSON.stringify(a.files()) !== was, `${what}: did nothing here`);
        const posted = server.asked.filter((r) => r.startsWith('OP'));
        if (how === 'listed') { assert.equal(ran.length, 1, what); assert.equal(await there.read(file), done, what); continue; }
        assert.deepEqual([ran, posted.length], [[], how === 'just taken off' ? 1 : 0], what);
        if (waits) { await takeOff(); a.online = true; }
        await ticks(2, a);
        assert.deepEqual(ran, [], what);
        assert.equal(a.read(file), done, what);
        // what is kept beside a chapter is not held back with it: a real server lists every book
        if (page === A) assert.equal(await there.read(file), file === page ? 'secret words' : null, what);
        calm(a);
        await server.restart(ALL); await ticks(3, a);
        assert.equal(await there.read(file), done, what);
      }
    }
  }
  assert.deepEqual([...tried].sort(), [...QUEUED_CHANNELS].sort(), 'a channel is not tried here');
});

// Rule: an op that ended on the server, with files not here yet when their name goes, does not keep the queue waiting.
test('an op done on the server whose page comes off before its files are here leaves the queue, and stands once when the name returns', async (t) => {
  const { server, there, ran, make } = await setup(t);
  const a = make('a');
  await a.write(A, 'one'); await ticks(1, a);
  a.online = false; await a.sync.tick();
  await a.call('pages.edit', edit(A, 'one', 'two')); await a.call('marks.add', { page: A, text: 'a comment' });
  a.online = true;
  a.faults.push({ kind: 'drop', call: 'get', path: A, times: 9 });
  await ticks(1, a);
  assert.deepEqual([ran.length, a.queued()], [2, 1], 'both ran there, and the page is still to come');
  a.faults.length = 0;
  await server.restart(NO_LORE); await ticks(2, a);
  assert.equal(a.queued(), 0);
  await server.restart(ALL); await ticks(3, a);
  assert.deepEqual([a.read(A), await there.read(A), texts(a.read(marksOf(A))), texts(await there.read(marksOf(A)))], ['two', 'two', ['a comment'], ['a comment']]);
  assert.deepEqual([a.sync.pending(), a.queued(), ran.length], [[], 0, 2]);
});

// Rule: a rename that crosses the edge of the list is no op; the server hears of the part it lists, as files.
test('a rename queued offline across the edge of the list is not sent as an op, and no word is lost either way', async (t) => {
  const [inside, off] = ['inbox/a.html', 'lore/a.html'];
  for (const [from, to] of [[inside, off], [off, inside]]) {
    const { server, there, ran, make } = await setup(t);
    const [a, b] = [make('a'), make('b')];
    await a.write(from, 'words'); await a.write(B, `see ${from}`); await ticks(2, a, b);
    await a.call('marks.add', { page: from, text: 'a comment' });
    a.online = false; await a.sync.tick();
    await a.call('pages.rename', { id: from, path: to, links: [B] });
    assert.equal(a.queued(), 1);
    await server.restart(NO_LORE); a.online = true; ran.length = 0; server.asked.length = 0;
    await ticks(2, a, b);
    assert.deepEqual([ran, about(server.asked, 'lore/')], [[], []]);
    assert.deepEqual([a.read(to), a.read(from), await there.read(B), b.read(B)], ['words', null, `see ${to}`, `see ${to}`]);
    // moved, not deleted: the server has it under the old name until it can take the new one
    assert.deepEqual([await there.read(from), b.read(from)], ['words', 'words']);
    calm(a);
    await server.restart(ALL); await ticks(3, a, b);
    assert.deepEqual([await there.read(to), await there.read(from), texts(await there.read(marksOf(to))), await there.read(marksOf(from))], ['words', null, ['a comment'], null], `${from} to ${to}`);
    assert.deepEqual(b.files(), a.files());
    calm(a); calm(b);
  }
});

test('a rename of a listed page goes as an op, though a page that links to it, with words of its own, is off the list', async (t) => {
  const { server, there, ran, make } = await setup(t);
  const a = make('a');
  await a.write(B, '<p>b</p>'); await a.write(A, `see ${B}`); await ticks(1, a);
  a.online = false; await a.sync.tick();
  await a.write(A, `see ${B}, typed`);
  await a.call('pages.rename', { id: B, path: 'inbox/c.html', links: [A] });
  await server.restart(NO_LORE); a.online = true; server.asked.length = 0; await ticks(2, a);
  assert.deepEqual([ran, about(server.asked, A)], [[`pages.rename ${B}`], []]);
  assert.deepEqual([await there.read('inbox/c.html'), a.read(A)], ['<p>b</p>', 'see inbox/c.html, typed']);
  calm(a);
  await server.restart(ALL); await ticks(3, a);
  assert.deepEqual([await there.read(A), a.read(A)], ['see inbox/c.html, typed', 'see inbox/c.html, typed']);
  calm(a);
});

// Rule: what is kept for a page, its comments above all, quotes it, so it travels only when the page does.
test('the comments on a page off the list stay on both sides, though the server lists the folder they are kept in', async (t) => {
  const { server, there, make } = await setup(t);
  const [a, b] = [make('a'), make('b')];
  await a.write(A, 'one'); await a.call('marks.add', { page: A, text: 'first' }); await ticks(2, a, b);
  await server.restart(NO_LORE); await ticks(1, a, b);
  await a.write(marksOf(A), JSON.stringify([{ id: 'x', text: 'mine' }])); await a.write(`.neo/pages/${A}.json`, '{}'); await a.write('.neo/else.json', '{}');
  await b.remove(marksOf(A));
  await ticks(2, a, b);
  assert.deepEqual([texts(await there.read(marksOf(A))), await there.read(`.neo/pages/${A}.json`), b.read('.neo/else.json')], [['first'], null, '{}']);
  assert.deepEqual(about(server.asked, '.neo/pages'), []);
  assert.doesNotMatch(fs.readFileSync(path.join(a.root, '.neo-sync', 'sync.log'), 'utf8'), /sync scan: \.neo /);
  calm(a); calm(b);
  await server.restart(ALL); await ticks(3, a, b);
  assert.deepEqual([texts(await there.read(marksOf(A))), texts(b.read(marksOf(A))), await there.read(`.neo/pages/${A}.json`)], [['mine'], ['mine'], '{}']);
});

// Rule: a librarian edit that waits with its page is credited however long that takes.
test('a librarian edit on a page off the list for longer than a week is still credited, and not used up by a server that has just taken the name off', async (t) => {
  const { server, there, ran, make } = await setup(t);
  const clock = { at: Date.now() };
  const a = make('a', clock);
  await a.write(A, 'one'); await a.write(B, 'b'); await ticks(1, a);
  await server.restart(NO_LORE); await ticks(1, a);
  await a.call('pages.edit', edit(A, 'one', 'two'));
  clock.at += 30 * 24 * 3600_000;
  // an op that goes through rewrites the queue's file, and what is too old in it goes
  a.online = false; await a.sync.tick();
  await a.call('marks.add', { page: B, text: 'a comment' });
  a.online = true; await ticks(1, a);
  assert.equal(a.queued(), 0);
  a.crash();
  // on the list, and off again right before the server is told
  await server.restart(ALL);
  a.onOp = (c) => { if (c === 'git.credit') { a.onOp = null; server.restartAfter(0, NO_LORE); } };
  await ticks(2, a);
  assert.deepEqual([await there.read(A), about(ran, 'git.credit')], ['one', []]);
  await server.restart(ALL); await ticks(2, a);
  assert.deepEqual([await there.read(A), about(ran, 'git.credit')], ['two', [`git.credit ${A}`]]);
});

// Rule: what the server is still to hear of a page off the list waits with it, and what it is to hear of others does not.
test('that the server refused a page with a librarian edit in it is told once the page is on the list, and holds up no other page', async (t) => {
  const { server, there, ran, make } = await setup(t);
  const a = make('a');
  await a.write(A, 'one'); await a.write(B, 'b'); await ticks(1, a);
  a.online = false; await a.sync.tick();
  for (const p of [A, B]) {
    const typed = `${a.read(p)}, typed`;
    await a.write(p, typed);
    await a.call('pages.edit', edit(p, typed, `${typed}, and the librarian`));
    await there.write(p, 'theirs');
  }
  a.online = true;
  a.onOp = () => { if (ran.length === 2) throw new SyncOffline('no answer'); };
  await ticks(1, a);
  assert.deepEqual([ran.toSorted(), [a.read(A), a.read(B)]], [[`git.credit ${B}`, `git.credit ${A}`], ['theirs', 'theirs']], 'told of both, and it took neither');
  a.onOp = null; ran.length = 0; server.asked.length = 0;
  await server.restart(NO_LORE); await ticks(2, a);
  assert.deepEqual([ran, about(server.asked, A)], [[`git.credit ${B}`], []]);
  await server.restart(ALL); await ticks(2, a);
  assert.deepEqual(ran, [`git.credit ${B}`, `git.credit ${A}`]);
});

// Rule: a book's list waits for its new chapters, and both wait while the book is off the list.
test('a book whose folder is off the list keeps its list and its new chapter here, and sends the chapter first when the name returns', async (t) => {
  const [list, c1, c2] = ['book-a/book.json', 'book-a/chapters/c1.html', 'book-a/chapters/c2.html'];
  const book = (...ids: string[]) => JSON.stringify({ id: 'book-a', title: 'A', chapterOrder: ids });
  const { server, there, make } = await setup(t);
  const [a, b] = [make('a'), make('b')];
  await a.write(c1, '<p>c1</p>'); await a.write(list, book('c1')); await ticks(2, a, b);
  a.online = false; await a.sync.tick();
  await a.write(list, book('c1', 'c2')); await a.write(c2, '<p>c2</p>');
  await server.restart(['inbox/']); a.online = true; server.asked.length = 0;
  await a.write(B, 'b'); await ticks(4, a, b);
  assert.deepEqual([about(server.asked, 'book-a'), await there.read(B), await there.read(list)], [[], 'b', book('c1')]);
  assert.deepEqual([a.read(list), a.read(c2), b.read(c1)], [book('c1', 'c2'), '<p>c2</p>', '<p>c1</p>']);
  calm(a); calm(b);
  // the chapter fails to go the first time: its list waits for it
  await server.restart(ALL); a.faults.push({ kind: 'drop', call: 'put', path: c2 }); server.asked.length = 0;
  await a.sync.push();
  assert.deepEqual(server.asked.filter((r) => r.startsWith('PUT')), []);
  await ticks(3, a, b);
  assert.deepEqual(server.asked.filter((r) => r.startsWith('PUT')), [`PUT ${c2}`, `PUT ${list}`]);
  assert.deepEqual(b.files(), a.files());
  calm(a); calm(b);
});

// Rule: a note made here while its folder is off the list is a new note when the name returns, whatever took its name.
test('a note made offline in a folder off the list, its name taken on the server meanwhile, is kept beside that one with its comments', async (t) => {
  // a disk that ignores case is looked through as soon as the list changes, so its files go in another order
  for (const ignores of [false, true]) {
    const { server, there, make } = await setup(t);
    const root = fs.mkdtempSync(path.join(tmpdir(), 'neo-copy-'));
    if (ignores) foldCase(t, root);
    const a = make('a', undefined, root);
    await a.write('lore/x.html', 'x'); await ticks(1, a);
    await server.restart(NO_LORE); await ticks(1, a);
    a.online = false; await a.sync.tick();
    await a.write(A, 'my note'); await a.call('marks.add', { page: A, text: 'my comment' });
    await there.write(A, 'their note'); await there.write(marksOf(A), JSON.stringify([{ id: 's', text: 'their comment' }]));
    a.online = true; await ticks(2, a);
    assert.deepEqual([a.read(A), texts(a.read(marksOf(A)))], ['my note', ['my comment']]);
    calm(a);
    await server.restart(ALL); await ticks(4, a);
    const second = 'lore/a (2).html';
    assert.deepEqual([await there.read(A), await there.read(second), a.read(A), a.read(second)], ['their note', 'my note', 'their note', 'my note']);
    assert.deepEqual([texts(await there.read(marksOf(A))), texts(await there.read(marksOf(second)))], [['their comment'], ['my comment']]);
    assert.deepEqual([a.sync.pending(), a.queued()], [[], 0]);
  }
});

// Rule: a new note goes before what is kept beside it, in whatever order they were found here: only its own answer says under which name both go on.
test('comments found before their new note wait for it, and go on with it when its name was taken', async (t) => {
  for (const taken of [false, true]) {
    const { server, there, make } = await setup(t);
    const a = make('a');
    await a.write('lore/x.html', 'x'); await ticks(1, a);
    a.online = false; await a.sync.tick();
    await a.write(marksOf(A), JSON.stringify([{ id: 'm', text: 'my comment' }])); await a.sync.tick();
    await a.write(A, 'my note'); await a.sync.tick();
    assert.deepEqual(a.sync.pending(), [marksOf(A), A], 'the comments were found first');
    if (taken) { await there.write(A, 'their note'); await there.write(marksOf(A), JSON.stringify([{ id: 's', text: 'their comment' }])); }
    a.online = true; server.asked.length = 0;
    // the note fails to go the first time: its comments wait for it
    a.faults.push({ kind: 'drop', call: 'put', path: A });
    await a.sync.push();
    assert.deepEqual(server.asked.filter((r) => r.startsWith('PUT')), []);
    await ticks(3, a);
    const mine = taken ? 'lore/a (2).html' : A;
    assert.deepEqual([await there.read(mine), texts(await there.read(marksOf(mine)))], ['my note', ['my comment']]);
    if (taken) assert.deepEqual([await there.read(A), texts(await there.read(marksOf(A)))], ['their note', ['their comment']]);
    assert.deepEqual([a.sync.pending(), a.clashes().map(([, p, text]) => [p, text])], [[], taken ? [[A, 'my note']] : []]);
  }
});

/** Makes the `nth` look at `file` from now on fail as Windows fails one while another program has the file: `call` throws EPERM, and `existsSync` says no. */
function busyOnce(file: string, call: 'statSync' | 'readFileSync' | 'existsSync', nth: number): { hit(): boolean; stop(): void } {
  const calls = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
  const plain = calls[call];
  let seen = 0;
  calls[call] = (f, ...rest) => {
    if (f !== file || ++seen !== nth) return plain(f, ...rest);
    if (call === 'existsSync') return false;
    throw Object.assign(new Error(`EPERM: operation not permitted, ${call}`), { code: 'EPERM' });
  };
  return { hit: () => seen >= nth, stop: () => { calls[call] = plain; } };
}

// Rule: only the disk's word that a file is not there makes it a deleted one. A file that cannot be looked at for a moment still has its words, and they are sent or kept.
test('a note, new here or known, and its comments lose no word to a moment in which the disk will not show one of them', async (t) => {
  let hits = 0;
  const looks = [false, true].flatMap((known) => [A, marksOf(A)].flatMap((p) => (['statSync', 'readFileSync', 'existsSync'] as const).map((call) => ({ known, p, call }))));
  for (const { known, p, call } of looks) {
    for (let nth = 1, more = true; more; nth += 1) {
      const { server, there, make } = await setup(t);
      const a = make('a');
      await a.write('lore/x.html', 'x');
      if (known) { await a.write(A, 'old'); await a.write(marksOf(A), '[]'); }
      await ticks(1, a);
      await server.restart(NO_LORE); await ticks(1, a);
      await a.write(A, 'my note'); await a.write(marksOf(A), JSON.stringify([{ id: 'm', text: 'my comment' }]));
      await there.write(A, 'their note'); await there.write(marksOf(A), JSON.stringify([{ id: 's', text: 'their comment' }]));
      await server.restart(ALL);
      const busy = busyOnce(path.join(a.root, ...p.split('/')), call, nth);
      try { await ticks(3, a); } finally { busy.stop(); }
      more = busy.hit();
      if (more) hits += 1;
      await ticks(2, a);
      const second = 'lore/a (2).html';
      const sent = [await there.read(A), await there.read(second), await there.read(marksOf(A)), await there.read(marksOf(second))];
      const all = [...sent, ...a.clashes().map(([, , text]) => text)].join('\n');
      for (const words of ['my note', 'my comment', 'their note', 'their comment']) assert.ok(all.includes(words), `${words} is gone after ${call} ${nth} of ${known ? 'known' : 'new'} ${p} failed\n${all}`);
      assert.deepEqual(a.sync.pending(), [], `${call} ${nth} of ${known ? 'known' : 'new'} ${p}`);
    }
  }
  assert.ok(hits >= 24, `only ${hits} looks were made to fail`);
});

// --- a folder at the top spelled another way here than in the list

/** A copy with `Lore/Old.html` and its comments in it, on a disk that ignores case or one that does not. */
function copyWithLore(t: Cleanup, ignores: boolean): string {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'neo-copy-'));
  if (ignores) foldCase(t, root);
  fs.mkdirSync(path.join(root, 'Lore', 'Deep'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Lore', 'Old.html'), 'old');
  fs.writeFileSync(path.join(root, 'Lore', 'Deep', 'Well.html'), 'well');
  return root;
}
const spelled = (asked: string[]) => asked.filter((r) => / (Lore|index)/.test(r));

// Rule: where the disk takes two spellings for one file, it goes by the one the server lists, before the list says whether it goes at all.
test('a folder spelled in other capitals here goes under the name the server lists, from the first connect on, whatever is done in it', async (t) => {
  for (const has of ['nothing', 'a note']) {
    const { server, there, ran, make } = await setup(t, [...ALL, 'INDEX.html']);
    if (has === 'a note') await there.write('lore/Deep/Theirs.html', 'theirs');
    const [a, b] = [make('a', undefined, copyWithLore(t, true)), make('b')];
    fs.writeFileSync(path.join(a.root, 'index.html'), 'index');
    const texts2 = (ps: string[]) => Promise.all(ps.map((p) => there.read(p)));
    // before it ever met the server: a comment is queued on a page the server does not have yet
    a.online = false; await a.sync.tick();
    await a.call('marks.add', { page: 'lore/Old.html', text: 'at first' });
    a.online = true; await ticks(1, a);
    if (has === 'a note') { assert.equal(await there.read('lore/Old.html'), null, 'it stays here until it is uploaded'); await a.sync.upload(); await ticks(1, a); }
    assert.deepEqual(await texts2(['lore/Old.html', 'lore/Deep/Well.html', 'INDEX.html']), ['old', 'well', 'index'], has);
    assert.deepEqual(texts(await there.read(marksOf('lore/Old.html'))), ['at first']);

    for (const on of [true, false]) {
      a.online = on; await a.sync.tick();
      const n = on ? 'on' : 'off';
      await a.call('pages.create', { tree: 'lore', path: `Made ${n}.html`, html: `made ${n}` });
      await a.write(`Lore/By hand ${n}.html`, `by hand ${n}`);
      const old = a.read('lore/Old.html')!;
      await a.write('Lore/Old.html', `${old}, typed ${n}`);
      await a.call('marks.add', { page: 'lore/Old.html', text: `a comment ${n}` });
      await a.call('pages.edit', edit('lore/Deep/Well.html', a.read('lore/Deep/Well.html')!, `well, by the librarian ${n}`));
      await a.call('pages.rename', { id: `lore/By hand ${n}.html`, newPath: `Named ${n}.html`, openBookId: null });
      a.online = true; await ticks(3, a, b);
      assert.deepEqual(await texts2(['lore/Old.html', `lore/Made ${n}.html`, `lore/By hand ${n}.html`, `lore/Named ${n}.html`, 'lore/Deep/Well.html']), [`${old}, typed ${n}`, `made ${n}`, null, `by hand ${n}`, `well, by the librarian ${n}`], `${has}, ${n}`);
    }
    assert.deepEqual(texts(await there.read(marksOf('lore/Old.html'))), ['at first', 'a comment on', 'a comment off']);
    assert.ok(ran.includes('pages.rename lore/By hand on.html'), 'the ops go as ops');
    assert.deepEqual(spelled(server.asked), []);
    assert.deepEqual(new Set(Object.values(b.files())), new Set(Object.values(a.files())));
    assert.ok(fs.readdirSync(a.root).includes('Lore'), 'the folder here keeps its name');
    calm(a); calm(b);
  }
});

test('a copy that knew the folder under the server\'s old spelling goes by the new one when the list has it, with the edits that waited', async (t) => {
  const { server, there, make } = await setup(t, [...NO_LORE, 'Lore/']);
  const a = make('a', undefined, copyWithLore(t, true));
  await a.write('Lore/Lone/Only here.html', 'only here'); await ticks(2, a);
  assert.deepEqual([await there.read('Lore/Old.html'), await there.read('Lore/Lone/Only here.html')], ['old', 'only here']);
  await a.write('Lore/Old.html', 'old, typed');
  // the server's folder is renamed while nobody looks, and one page is lost on the way
  const pages = [['Old.html', 'old'], ['Deep/Well.html', 'well']];
  for (const p of [...pages.map(([q]) => q), 'Lone/Only here.html']) await there.remove(`Lore/${p}`);
  for (const [p, text] of pages) await there.write(`lore/${p}`, text);
  await server.restart(ALL); server.asked.length = 0; await ticks(4, a);
  const all = [await there.read('lore/Old.html'), ...a.clashes().map(([, , text]) => text), ...Object.values(a.files())];
  assert.ok(all.includes('old, typed'));
  assert.equal([await there.read('lore/Old.html'), await there.read('lore/Old (2).html')].includes('old, typed'), true, 'and is on the server');
  assert.equal(await there.read('lore/Lone/Only here.html'), 'only here');
  assert.deepEqual([spelled(server.asked), a.sync.pending()], [[], []]);
});

// Rule: where the disk keeps the two apart they are two folders, and one is never sent as the other.
test('a folder that differs by case from a listed one, on a disk that tells them apart, stays here with its words and is named in the log', async (t) => {
  const { server, there, make } = await setup(t);
  await there.write('lore/Old.html', 'theirs');
  const a = make('a', undefined, copyWithLore(t, false));
  if (ignoresCase(a.root)) { t.skip('this disk ignores case'); return; }
  await ticks(3, a);
  assert.deepEqual([a.read('Lore/Old.html'), a.read('lore/Old.html'), await there.read('lore/Old.html'), await there.read('lore/Deep/Well.html')], ['old', 'theirs', 'theirs', null]);
  assert.deepEqual(spelled(server.asked), []);
  assert.deepEqual(a.logs.filter((l) => /\bLore\b/.test(l)).map((l) => /2 files/.test(l) && /\blore\b/.test(l)), [true], a.logs.join('\n'));
  calm(a);
});

test('a page the server refuses for a folder that differs by case, and that it does not list, is not sent under that one: its words stay here, and the log says so', async (t) => {
  for (const ignores of [true, false]) {
    if (!ignores && ignoresCase(copyWithLore(t, false))) continue; // every copy here is on a disk that ignores case
    const { server, there, make } = await setup(t);
    if (!ignores) await server.restart(undefined); // it lists nothing, and so serves all
    await there.write(ignores ? 'Lore/Theirs.html' : 'lore/Theirs.html', 'theirs');
    const a = make('a', undefined, copyWithLore(t, ignores));
    await ticks(1, a); await a.sync.upload(); await ticks(3, a);
    const sent = ignores ? 'lore' : 'Lore';
    assert.deepEqual([a.read('Lore/Old.html'), await there.read('lore/Old.html'), await there.read('Lore/Old.html')], ['old', null, null]);
    assert.deepEqual(a.clashes().filter(([, p]) => p.endsWith('Old.html')), [['refused', `${sent}/Old.html`, 'old']]);
    assert.ok(a.logs.some((l) => l.includes(`${sent}/Old.html`) && l.includes('case_clash')), a.logs.join('\n'));
    assert.deepEqual([a.sync.pending(), a.sync.status().clashes], [[], 2]);
    assert.equal(server.asked.filter((r) => r === `PUT ${sent}/Old.html`).length, 1, 'and it is not tried on every tick');
  }
});

// Rule: a name of what stays here since the first connect ends with its file, also when another program took that and nothing has looked since.
test('a note renamed in the app to the name of one that stayed and is gone is renamed everywhere', async (t) => {
  for (const online of [true, false]) {
    const { there, ran, make } = await setup(t, undefined);
    await there.write('lore/X.html', 'the x words');
    const [a, b] = [make('a'), make('b')];
    await a.write('lore/Mine.html', 'mine'); await ticks(2, a, b);
    assert.deepEqual(a.sync.staying(), [{ path: 'lore/Mine.html', files: 1 }]);
    a.online = online; await a.sync.tick();
    fs.rmSync(path.join(a.root, 'lore', 'Mine.html'));
    await a.call('pages.rename', { id: 'lore/X.html', newPath: 'Mine.html', openBookId: null });
    a.online = true; await ticks(3, a, b);
    assert.deepEqual([b.files(), a.files()], [{ 'lore/Mine.html': 'the x words' }, { 'lore/Mine.html': 'the x words' }], `online: ${online}`);
    assert.deepEqual([await there.read('lore/X.html'), a.sync.staying()], [null, []]);
    assert.ok(ran.includes('pages.rename lore/X.html'), `as an op: ${ran}`);
    calm(a); calm(b);
  }
});

// Random histories of ops and typing on two devices, one or the other offline, while the server
// starts again with and without lore/, sometimes in the middle of a tick, and requests are lost. At
// the end, with everything served, no queue holds anything, the devices and the server hold the
// same, and every word is on the server or in a kept copy. In every other history the first device's
// disk ignores case and spells the folder `Lore`.
// NEO_FOLDER_OPS_SEEDS=from-to runs other seeds; a failure prints its history.
test('random histories of ops under a changing list lose no word and leave no op waiting', async (t) => {
  const [from, to] = (process.env.NEO_FOLDER_OPS_SEEDS ?? '1-6').split('-').map(Number);
  const seen = { ran: 0, lists: 0, offline: 0, crashes: 0 };
  for (let seed = from; seed <= to; seed += 1) {
    let x = seed * 7919;
    const int = (n: number) => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return (x >>> 16) % n; };
    const pick = <T>(of: readonly T[]): T => of[int(of.length)];
    const { server, there, ran, make } = await setup(t);
    const clock = { at: Date.now() };
    const other = seed % 2 === 1;
    const devices = [make('a', clock, other ? copyWithLore(t, true) : undefined), make('b', clock)];
    const byName = (d: Faulty) => Object.fromEntries(Object.entries(d.files()).map(([p, text]) => [p.replace(/^Lore\//, 'lore/'), text]));
    const said: string[] = [];
    const typed: string[] = [];
    const word = () => { typed.push(`w${typed.length}x`); return typed[typed.length - 1]; };
    const refused = new Set<string>();
    /** An op turned away at once wrote nothing: the window still has its words. */
    const call = async (d: OpsDevice, channel: string, p: string, w: string, q: Request) => {
      const out = await d.call(channel, q).catch((err: Error) => ({ ok: false, reason: err.message })) as { ok?: boolean; reason?: string };
      if (out.ok !== false) return p;
      refused.add(w);
      return `${p}: ${out.reason}`;
    };
    const pages = (d: Faulty) => Object.keys(byName(d)).filter((p) => /^(lore|inbox)\//.test(p));
    for (const p of ['lore/a.html', 'lore/b.html', 'inbox/a.html', 'inbox/b.html']) await devices[0].write(p, `<p>${word()}</p>`);
    await ticks(2, ...devices);
    const act: Record<string, (d: OpsDevice) => Promise<unknown>> = {
      type: async (d) => { const p = pick(pages(d)); await d.write(p, `${d.read(p)!}<p>${word()}</p>`); return p; },
      edit: async (d) => { const p = pick(pages(d)); const text = d.read(p)!; const w = word(); return call(d, 'pages.edit', p, w, edit(p, text, `${text}<p>${w}</p>`)); },
      mark: async (d) => { const p = pick(pages(d)); const w = word(); return call(d, 'marks.add', p, w, { page: p, text: `on ${w}` }); },
      rename: async (d) => { const p = pick(pages(d)); const name = `${p.split('/')[0]}/${said.length}.html`; return call(d, 'pages.rename', `${p} to ${name}`, '', { id: p, path: name, links: [] }); },
      list: async () => { const list = pick([ALL, NO_LORE]); seen.lists += 1; if (int(2)) { server.restartAfter(int(8), list); return `${list} soon`; } await server.restart(list); return list; },
      line: async (d) => { d.online = !d.online; seen.offline += 1; return d.online; },
      fault: async (d) => { const f = { kind: 'drop' as const, call: pick(['get', 'get', 'put'] as const), times: 1 + int(3) }; d.faults.push(f); return `${f.call} ${f.times}`; },
      crash: async (d) => { d.sync.saveIndex(); d.crash(); seen.crashes += 1; },
      sync: async (d) => { await d.sync.tick(); return ''; },
    };
    for (let i = 0; i < 40; i += 1) {
      const d = pick(devices);
      const what = pick(['type', 'edit', 'edit', 'mark', 'mark', 'rename', 'list', 'line', 'fault', 'crash', 'sync', 'sync', 'sync']);
      said.push(`${devices.indexOf(d)} ${what} ${String(await act[what](d) ?? '')}`);
    }
    const told = `seed ${seed}:\n  ${said.join('\n  ')}\n`;
    for (const d of devices) { d.online = true; d.faults.length = 0; }
    await server.restart(ALL);
    // each op on a page changed since is given up after twenty tries and an hour, and the ones behind it wait
    for (let i = 0; i < 400 && (i < 5 || devices.some((d) => d.queued())); i += 1) { clock.at += 10 * 60_000; await ticks(1, ...devices); }
    await ticks(2, ...devices);
    for (const d of devices) assert.deepEqual([d.sync.pending(), d.queued()], [[], 0], told);
    assert.deepEqual([byName(devices[1]), spelled(server.asked)], [byName(devices[0]), []], told);
    const texts = await Promise.all(Object.keys(byName(devices[0])).map((p) => there.read(p)));
    const all = [...texts, ...devices.flatMap((d) => d.clashes().map(([, , text]) => text))].join(' ');
    assert.deepEqual(typed.filter((w) => !all.includes(w) && !refused.has(w)), [], told);
    seen.ran += ran.length;
  }
  t.diagnostic(JSON.stringify(seen));
  for (const [k, n] of Object.entries(seen)) assert.ok(n > 0, `no history had any ${k}`);
});
