import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { startServer, tempHoard } from '../server/support.ts';
import { faulty, lister, type Faulty, type Lister } from './sync-support.ts';

// A server can serve only the folders it lists (its --folders), and says which. What is outside
// the list is this device's own: never sent, never taken away. A name can come off the list and
// return, and no words are lost on the way.

interface Cleanup { after(fn: () => void | Promise<void>): void }
const LORE = ['INDEX.html', 'book-*/', 'library.json', 'lore/'];
const NO_LORE = ['INDEX.html', 'book-*/', 'library.json'];

async function setup(t: Cleanup, folders?: unknown) {
  const { client } = await startServer(t, tempHoard(t));
  const server = lister(client.url, folders);
  const [a, b] = ['a', 'b'].map((name) => faulty(t, client.url, { remote: server.remote(name) }));
  const onServer = async (p: string) => { const got = await client.get(p); return got.status === 200 ? got.body.toString('utf8') : null; };
  /** Another program, or a device the list does not hold back, writes on the server. */
  const other = async (p: string, text: string | null) => {
    const etag = (await client.get(p)).headers.etag;
    const out = text === null ? await client.del(p, String(etag).replace(/"/g, '')) : await client.put(p, text, etag ? { 'If-Match': String(etag) } : { 'If-None-Match': '*' });
    assert.ok(out.status < 300, String(out.status));
  };
  return { a, b, server, client, onServer, other };
}
const ticks = async (n: number, ...ds: Faulty[]) => { for (let i = 0; i < n; i += 1) for (const d of ds) await d.sync.tick(); };
const outside = (server: Lister, name: string) => server.asked.filter((r) => r.includes(` ${name}`));
const traced = (d: Faulty) => fs.readFileSync(path.join(d.root, '.neo-sync', 'sync.log'), 'utf8');
const calm = (...ds: Faulty[]) => { for (const d of ds) assert.deepEqual([d.sync.pending(), d.clashes(), d.sync.status().online], [[], [], true]); };

// Rule: nothing outside the list is ever sent, not even at the first connect, and it stays as it is.
test('a first connect sends the listed files, and leaves the others here and unasked about', async (t) => {
  const { a, b, server, onServer } = await setup(t, LORE);
  const mine = { 'private/diary.html': 'mine', 'stray.html': 'stray' };
  const shared = { 'INDEX.html': 'index', 'book-a/notes.html': 'n', 'lore/deep/a.html': 'a' };
  for (const [p, text] of Object.entries({ ...mine, ...shared })) await a.write(p, text);
  await ticks(3, a, b);
  assert.deepEqual(a.files(), { ...mine, ...shared });
  assert.deepEqual(b.files(), shared);
  assert.equal(await onServer('private/diary.html'), null);
  assert.deepEqual([outside(server, 'private'), outside(server, 'stray')], [[], []]);
  calm(a, b);
});

// Rule: words that stay on this device are not kept here in silence: the log names their folder, once, whether they are new or were in step before.
test('the log names a folder outside the list once, with how many files there hold words the server does not have, and says nothing of one in step', async (t) => {
  const { a, server } = await setup(t, LORE);
  const said = () => a.logs.filter((l) => /private|lore/.test(l));
  await a.write('lore/a.html', 'one'); await a.write('lore/b.html', 'b'); await ticks(1, a);
  await a.write('private/diary.html', 'one'); await a.write('private/deep/more.html', 'more');
  for (let i = 0; i < 3; i += 1) { await a.write('private/diary.html', `edit ${i}`); await ticks(1, a); }
  // as the store writes: one file named, not the whole copy
  await a.sync.write(['private/diary.html'], () => fs.writeFileSync(path.join(a.root, 'private', 'diary.html'), 'by the store'));
  await a.remove('private/diary.html'); await ticks(1, a);
  assert.equal(said().length, 1, said().join('\n'));
  assert.match(said()[0], /private .*\b1 file /);
  assert.deepEqual(outside(server, 'private'), []);

  await server.restart(NO_LORE); await ticks(2, a);
  assert.deepEqual(said().filter((l) => /lore/.test(l)), [], 'all of lore/ is on the server');
  await a.write('lore/a.html', 'one more word'); await a.write('.neo/marks/lore/b.html.json', '["a comment"]'); await ticks(3, a);
  assert.deepEqual(said().filter((l) => /lore/.test(l)).map((l) => /lore .*\b1 file /.test(l)), [true], said().join('\n'));
  // the program starts again
  a.crash(); await ticks(2, a);
  assert.deepEqual(said().filter((l) => /lore/.test(l)).map((l) => /\b([12]) files? /.exec(l)?.[1]), ['1', '2'], said().join('\n'));
  calm(a);
});

test('a server with no list gets everything, as before', async (t) => {
  const { a, b } = await setup(t);
  await a.write('private/diary.html', 'mine'); await a.write('stray.html', 's');
  await ticks(2, a, b);
  assert.deepEqual(b.files(), { 'private/diary.html': 'mine', 'stray.html': 's' });
  calm(a, b);
});

// Rule: a list that cannot be read is never taken for everything: it is logged once and nothing is sent or fetched until it can be.
test('a list this version cannot read stops the sync, with the edits waiting, until it can be read', async (t) => {
  for (const bad of [[], 'lore/', null, ['lore/deep/']]) {
    const { a, server, onServer, other } = await setup(t, bad);
    await other('lore/theirs.html', 'theirs');
    await a.write('lore/a.html', 'words');
    await ticks(3, a);
    assert.deepEqual(server.asked, [], JSON.stringify(bad));
    assert.deepEqual([a.sync.pending(), a.sync.status().online], [['lore/a.html'], false]);
    assert.equal(a.logs.filter((l) => /list of folders/.test(l)).length, 1, a.logs.join('\n'));
    await server.restart(LORE);
    await ticks(1, a); await a.sync.upload(); await ticks(1, a); // its first connect, to a server with files
    assert.equal(await onServer('lore/a.html'), 'words');
    assert.equal(a.read('lore/theirs.html'), 'theirs');
    calm(a);
  }
});

test('a list that stops being readable leaves the last one standing here', async (t) => {
  const { a, server } = await setup(t, LORE);
  await ticks(1, a);
  await server.restart([]);
  await a.write('private/diary.html', 'mine'); await a.write('lore/a.html', 'words');
  await ticks(2, a);
  assert.deepEqual(a.sync.pending(), ['lore/a.html']);
  assert.deepEqual(server.asked, []);
});

// Rule: a device that starts with no server there goes by the last list it knew.
test('an offline start keeps to the last list, also after a crash', async (t) => {
  const { a, server, client } = await setup(t, LORE);
  await a.write('lore/a.html', 'one'); await ticks(1, a);
  a.crash();
  const off = faulty(t, 'http://127.0.0.1:9', { root: a.root });
  await off.write('private/diary.html', 'mine'); await off.write('lore/a.html', 'two');
  await ticks(2, off);
  assert.deepEqual([off.sync.pending(), off.sync.status().online], [['lore/a.html'], false]);
  await off.sync.stop();
  const again = faulty(t, client.url, { root: a.root, remote: server.remote('a') });
  await ticks(2, again);
  assert.deepEqual(outside(server, 'private'), []);
  assert.deepEqual(again.files(), { 'lore/a.html': 'two', 'private/diary.html': 'mine' });
  calm(again);
});

// Rule: a name that comes off the list takes nothing with it, here or on the server, and its waiting edits hold nothing up.
test('a name off the list leaves its files on both sides, and its waiting edit neither goes nor holds up the rest', async (t) => {
  for (const crash of [false, true]) {
    const { a, b, server, onServer } = await setup(t, LORE);
    await a.write('lore/a.html', 'one'); await a.write('lore/b.html', 'b'); await a.write('book-a/n.html', 'n');
    await ticks(2, a, b);
    await a.write('lore/a.html', 'one and more');
    await server.restart(NO_LORE);
    server.asked.length = 0;
    for (let i = 0; i < 3; i += 1) { await a.write('book-a/n.html', `n${i}`); await ticks(1, a); if (crash) a.crash(); }
    await ticks(2, a, b);
    assert.deepEqual(a.files(), { 'lore/a.html': 'one and more', 'lore/b.html': 'b', 'book-a/n.html': 'n2' });
    assert.deepEqual(b.files(), { 'lore/a.html': 'one', 'lore/b.html': 'b', 'book-a/n.html': 'n2' });
    assert.deepEqual([await onServer('lore/a.html'), await onServer('lore/b.html')], ['one', 'b']);
    assert.deepEqual(outside(server, 'lore'), []);
    assert.doesNotMatch(traced(a), /delete lore/);
    calm(a, b);
  }
});

test('the number of edits that wait counts those the server lists, before and after the name of the others returns', async (t) => {
  const { a, server } = await setup(t, LORE);
  await ticks(1, a);
  await a.write('lore/a.html', 'a'); await a.write('lore/b.html', 'b'); await a.write('book-a/x.html', 'x');
  assert.equal(a.sync.status().pending, 3);
  await server.restart(NO_LORE);
  a.faults.push({ kind: 'drop', call: 'put', path: 'book-a/x.html', times: 2 }); await ticks(1, a);
  assert.deepEqual([a.sync.status().pending, a.sync.pending()], [1, ['book-a/x.html']]);
  await ticks(1, a);
  assert.equal(a.sync.status().pending, 0);
  await server.restart(LORE);
  a.faults.push({ kind: 'drop', call: 'put', times: 9 }); await a.sync.push();
  assert.equal(a.sync.status().pending, 2);
});

test('an edit that waited while its name was off the list goes up when the name returns, on the version it was made on', async (t) => {
  for (const crash of [false, true]) {
    const { a, b, server, onServer } = await setup(t, LORE);
    await a.write('lore/a.html', 'one'); await a.write('lore/b.html', 'b'); await ticks(2, a, b);
    await a.write('lore/a.html', 'one and more');
    await server.restart(NO_LORE); await ticks(2, a, b);
    if (crash) a.crash();
    await a.write('lore/b.html', 'b, edited while off'); await a.write('lore/new.html', 'new while off');
    await server.restart(LORE); await ticks(3, a, b);
    assert.deepEqual(a.files(), { 'lore/a.html': 'one and more', 'lore/b.html': 'b, edited while off', 'lore/new.html': 'new while off' });
    assert.deepEqual(b.files(), a.files());
    assert.equal(await onServer('lore/a.html'), 'one and more');
    calm(a, b);
  }
});

test('what the server changed, added and deleted while a name was off the list meets the copy here by the usual rules', async (t) => {
  const { a, server, onServer, other } = await setup(t, LORE);
  for (const p of ['both', 'theirs', 'same', 'dropped']) await a.write(`lore/${p}.html`, p);
  await ticks(2, a);
  await server.restart(NO_LORE); await ticks(1, a);
  await a.write('lore/both.html', 'mine'); await a.write('lore/met.html', 'met here');
  await other('lore/both.html', 'theirs'); await other('lore/theirs.html', 'theirs, newer'); await other('lore/added.html', 'added'); await other('lore/met.html', 'met there'); await other('lore/dropped.html', null);
  await server.restart(LORE); await ticks(3, a);
  assert.deepEqual(a.files(), {
    'lore/both.html': 'theirs', 'lore/theirs.html': 'theirs, newer', 'lore/same.html': 'same', 'lore/added.html': 'added', 'lore/met.html': 'met there',
    'lore/met (2).html': 'met here', // two notes of one name
    'lore/dropped.html': 'dropped', // a new index has no deletes, so it goes up again rather than away
  });
  assert.equal(await onServer('lore/dropped.html'), 'dropped');
  assert.deepEqual(a.clashes().sort(), [['stale', 'lore/both.html', 'mine'], ['stale', 'lore/met.html', 'met here']]);
  assert.deepEqual(a.sync.pending(), []);
});

// Rule: only the deletes from before the server started again are unknown to it.
test('a file deleted on the server after it started again goes here too, also one of a name deleted there before', async (t) => {
  const { a, server, other } = await setup(t, LORE);
  await other('lore/a.html', 'one'); await other('lore/a.html', null); await other('lore/b.html', 'b');
  await server.restart(NO_LORE); await server.restart(LORE);
  await other('lore/a.html', 'two'); await ticks(1, a);
  assert.deepEqual(a.files(), { 'lore/a.html': 'two', 'lore/b.html': 'b' });
  await other('lore/a.html', null); await ticks(1, a);
  assert.deepEqual(a.files(), { 'lore/b.html': 'b' });
  calm(a);
});

// Rule: a file taken away here while its name was off the list was taken away on this device only.
test('a file deleted here while its name was off the list comes back from the server, which keeps it', async (t) => {
  for (const crash of [false, true]) {
    const { a, server, onServer } = await setup(t, LORE);
    await a.write('lore/a.html', 'a'); await a.write('lore/b.html', 'b'); await ticks(1, a);
    a.faults.push({ kind: 'drop', call: 'put', path: 'lore/c.html' });
    await a.write('lore/c.html', 'c, sent once'); await a.sync.push();
    await a.write('lore/b.html', 'b, never sent');
    await server.restart(NO_LORE); await ticks(1, a);
    for (const p of ['a', 'b', 'c']) await a.remove(`lore/${p}.html`);
    await ticks(1, a);
    if (crash) a.crash();
    await server.restart(LORE); await ticks(3, a);
    // of the edits that waited, one that was on its way already is sent again as it was
    assert.deepEqual(a.files(), { 'lore/a.html': 'a', 'lore/b.html': 'b', 'lore/c.html': 'c, sent once' });
    for (const [p, text] of Object.entries(a.files())) assert.equal(await onServer(p), text);
    calm(a);
  }
});

test('a delete made while its name was listed waits, and goes when the name returns only if nobody wrote in the file since', async (t) => {
  const { a, server, onServer, other } = await setup(t, LORE);
  await a.write('lore/a.html', 'a'); await a.write('lore/b.html', 'b'); await ticks(1, a);
  await a.remove('lore/a.html'); await a.remove('lore/b.html');
  await server.restart(NO_LORE); await ticks(2, a);
  calm(a);
  assert.deepEqual([await onServer('lore/a.html'), await onServer('lore/b.html')], ['a', 'b']);
  await other('lore/b.html', 'b, and theirs');
  await server.restart(LORE); await ticks(3, a);
  assert.deepEqual([await onServer('lore/a.html'), await onServer('lore/b.html')], [null, 'b, and theirs']);
  assert.deepEqual(a.files(), { 'lore/b.html': 'b, and theirs' });
});

test('a save whose answer was lost before its name came off ends well when the name returns, whether it landed or not', async (t) => {
  for (const kind of ['lost', 'drop'] as const) {
    const { a, server, onServer } = await setup(t, LORE);
    await a.write('lore/a.html', 'one'); await ticks(1, a);
    a.faults.push({ kind, call: 'put', path: 'lore/a.html' });
    await a.write('lore/a.html', 'two'); await a.sync.push();
    await server.restart(NO_LORE); await ticks(2, a);
    await a.write('lore/a.html', 'three');
    a.sync.saveIndex(); a.crash();
    await server.restart(LORE); await ticks(3, a);
    assert.deepEqual([a.read('lore/a.html'), await onServer('lore/a.html')], ['three', 'three'], kind);
    // as after any new epoch, nobody can say when the server's copy was written, so one the save goes over is kept
    assert.deepEqual([a.sync.pending(), a.clashes()], [[], kind === 'drop' ? [['stale', 'lore/a.html', 'one']] : []]);
  }
});

test('a fetch that was still to be tried again is not taken for a delete when its name returns', async (t) => {
  const { a, server, other } = await setup(t, LORE);
  await a.write('lore/a.html', 'one'); await ticks(1, a);
  await other('lore/a.html', 'two');
  a.faults.push({ kind: 'drop', call: 'get', path: 'lore/a.html' }); await a.sync.pull();
  await server.restart(NO_LORE); server.asked.length = 0; await ticks(2, a);
  assert.deepEqual(outside(server, 'lore'), []);
  await other('lore/a.html', null);
  await server.restart(LORE); await ticks(2, a);
  assert.equal(a.read('lore/a.html'), 'one');
});

// Rule: the list that counts is the one of the epoch the answers come from, whenever the server starts again.
test('a server that starts again with another list in the middle of a tick loses nothing and is sent nothing it does not list', async (t) => {
  for (let after = 0; after < 10; after += 1) {
    const { a, server, onServer, other } = await setup(t, NO_LORE);
    await ticks(1, a); // connected first: what is outside the list before that stays
    await a.write('lore/a.html', 'mine'); await a.write('book-a/n.html', 'n'); await ticks(1, a);
    await other('lore/theirs.html', 'theirs');
    await a.write('book-a/n.html', 'n2');
    server.restartAfter(after, LORE);
    await ticks(7, a);
    assert.deepEqual(a.files(), { 'lore/a.html': 'mine', 'lore/theirs.html': 'theirs', 'book-a/n.html': 'n2' }, `after ${after}`);
    assert.equal(await onServer('lore/a.html'), 'mine');
    calm(a);

    for (const p of ['lore/a.html', 'lore/b.html', 'lore/c.html', 'lore/d.html', 'book-a/n.html']) await a.write(p, `${p}, edited`);
    server.restartAfter(after, NO_LORE);
    await ticks(7, a);
    assert.equal(await onServer('book-a/n.html'), 'book-a/n.html, edited', `held up after ${after}`);
    assert.equal(a.read('lore/a.html'), 'lore/a.html, edited');
    calm(a);
  }
});

// Rule: whatever epoch a new list comes with, the next pull reads everything under it, and only under it.
test('a list that changes back together with the epoch, before a pull was done under the other, still brings back what went here meanwhile', async (t) => {
  const { a, server, other } = await setup(t, LORE);
  await a.write('lore/a.html', 'a'); await a.write('lore/b.html', 'b'); await ticks(1, a);
  await server.restart(NO_LORE);
  a.faults.push({ kind: 'drop', call: 'changes' }); await ticks(1, a);
  await a.remove('lore/a.html'); await other('lore/b.html', 'b, and theirs');
  await server.restart(LORE, 0); await ticks(1, a);
  assert.deepEqual(a.files(), { 'lore/a.html': 'a', 'lore/b.html': 'b, and theirs' });
  calm(a);
});

test('a new note whose name another device took is still kept beside it when the list changes before it goes up', async (t) => {
  const { a, server, other } = await setup(t, LORE);
  await other('lore/x.html', 'x'); await ticks(1, a);
  await a.write('lore/a.html', 'mine'); await other('lore/a.html', 'theirs');
  await server.restart([...LORE, 'inbox/']); await ticks(2, a);
  assert.deepEqual(a.files(), { 'lore/a.html': 'theirs', 'lore/a (2).html': 'mine', 'lore/x.html': 'x' });
});

test('a list learned in the middle of a pull does not take the files it brings back for ones the server lost', async (t) => {
  for (const as of [undefined, 2]) {
    const { a, server, other } = await setup(t, LORE);
    await a.write('lore/a.html', 'a'); await ticks(1, a);
    await server.restart(NO_LORE); await ticks(1, a);
    await other('lore/a.html', 'theirs'); await other('book-a/x.html', 'x');
    await server.restart(NO_LORE);
    // an op turned away asks for the list while the pull is on its way
    a.faults.push({ kind: 'during', call: 'get', path: 'book-a/x.html', run: async () => { await server.restart(LORE, as); await a.sync.askList(server.remote('a')); } });
    await a.sync.pull();
    assert.deepEqual(a.sync.pending(), []);
    await ticks(2, a);
    assert.deepEqual(a.files(), { 'lore/a.html': 'theirs', 'book-a/x.html': 'x' });
    calm(a);
  }
});

// Rule: a server that never settles ends the pull; the next one starts afresh.
test('a server that goes to and fro between two epochs ends the pull, and is read when it settles', async (t) => {
  // it changes with each question, or only once it has answered for its state and one page of changes
  for (const how of ['each question', 'each page'] as const) {
    const { a, server, other } = await setup(t, LORE);
    for (const p of ['a', 'b', 'c']) await other(`lore/${p}.html`, p);
    const real = server.remote('a');
    let [to, asked, known, on] = [0, 0, false, true];
    const flips = (): string => { if (how === 'each question') to = 1 - to; return on ? `e${to}` : 'e'; };
    a.sync.setRemote({
      ...real,
      state: async () => { asked += 1; known = true; return { ...await real.state(), epoch: flips() }; },
      changes: async (since) => {
        asked += 1;
        const page = { ...await real.changes(since, 1), epoch: flips() };
        if (how === 'each page' && known) { to = 1 - to; known = false; }
        return page;
      },
    });
    await a.sync.pull();
    assert.ok(asked < 40, `${how}: asked ${asked} times`);
    assert.equal(a.sync.status().online, false, how);
    on = false; await a.sync.pull();
    assert.deepEqual([a.files(), a.sync.status().online], [{ 'lore/a.html': 'a', 'lore/b.html': 'b', 'lore/c.html': 'c' }, true], how);
  }
});

// Rule: a server that turns a file away as one it does not serve is asked for its list before another file goes.
test('a name that comes off the list in the middle of a push has one file turned away there, and the push goes on with the others', async (t) => {
  const { a, server, onServer } = await setup(t, LORE);
  await ticks(1, a);
  for (const p of ['a', 'b', 'c', 'd', 'e']) await a.write(`lore/${p}.html`, p);
  for (const p of ['x', 'y']) await a.write(`book-a/${p}.html`, p);
  server.restartAfter(2, NO_LORE); // the list, and the first save
  await a.sync.push();
  assert.deepEqual(server.refused, ['PUT lore/b.html']);
  assert.deepEqual([await onServer('lore/a.html'), await onServer('book-a/x.html'), await onServer('book-a/y.html')], ['a', 'x', 'y']);
  calm(a);
  await server.restart(LORE); await ticks(2, a);
  assert.equal(await onServer('lore/e.html'), 'e');
  calm(a);
});

test('listed files that go through a link on the server hold up no other, and the list is asked for once in each push', async (t) => {
  const { a, server, onServer } = await setup(t, LORE);
  await ticks(1, a);
  for (const p of ['a', 'b', 'c', 'd', 'e']) { await a.write(`lore/${p}.html`, p); server.linked.add(`lore/${p}.html`); }
  await a.write('lore/z.html', 'z');
  const states = server.states;
  await a.sync.push();
  assert.equal(await onServer('lore/z.html'), 'z');
  assert.equal(server.states - states, 2, 'at the start, and when the first was turned away');
  assert.equal(a.sync.status().online, true);
  for (let i = 0; i < 3; i += 1) {
    const [asked, puts] = [server.states, server.asked.length];
    await a.sync.push();
    assert.deepEqual([server.states - asked, server.asked.length - puts], [1, 3], 'no more questions, and they are not all sent each time');
  }
  assert.equal(a.sync.pending().length, 5);
  server.linked.clear(); await ticks(3, a);
  assert.equal(await onServer('lore/e.html'), 'e');
  calm(a);
});

// Rule: across the edge of the list a move is a delete on one side and a new file on the other, and the words are in one of them at least.
test('a file moved out of the list goes from the server and stays here, and moved back it is there again', async (t) => {
  const { a, b, server, onServer } = await setup(t, LORE);
  const move = (from: string, to: string) => a.sync.write([''], () => { fs.mkdirSync(path.dirname(path.join(a.root, to)), { recursive: true }); fs.renameSync(path.join(a.root, from), path.join(a.root, to)); });
  await a.write('lore/a.html', 'words'); await ticks(2, a, b);
  await move('lore/a.html', 'private/a.html'); await ticks(2, a, b);
  assert.deepEqual([a.files(), b.files(), await onServer('lore/a.html')], [{ 'private/a.html': 'words' }, {}, null]);
  await move('private/a.html', 'lore/a.html'); await ticks(2, a, b);
  assert.deepEqual([a.files(), b.files(), await onServer('lore/a.html')], [{ 'lore/a.html': 'words' }, { 'lore/a.html': 'words' }, 'words']);
  assert.deepEqual(outside(server, 'private'), []);
  calm(a, b);
});

test('a server that begins to list, and one that stops, take nothing away', async (t) => {
  const { a, b, server, onServer } = await setup(t);
  await a.write('private/x.html', 'x'); await a.write('lore/a.html', 'a'); await ticks(2, a, b);
  await a.write('private/x.html', 'x, edited');
  await server.restart(LORE); server.asked.length = 0; await ticks(2, a, b);
  await a.write('lore/a.html', 'a, edited'); await a.write('private/y.html', 'y'); await ticks(2, a, b);
  assert.deepEqual(outside(server, 'private'), []);
  assert.deepEqual(b.files(), { 'private/x.html': 'x', 'lore/a.html': 'a, edited' });
  assert.equal(await onServer('private/x.html'), 'x');
  await server.restart(undefined); await ticks(3, a, b);
  assert.deepEqual(a.files(), { 'private/x.html': 'x, edited', 'private/y.html': 'y', 'lore/a.html': 'a, edited' });
  assert.deepEqual(b.files(), a.files());
  calm(a, b);
});

test('a change the server names outside its own list touches nothing here', async (t) => {
  const { a, server } = await setup(t);
  await a.write('private/x.html', 'x'); await a.write('private/y.html', 'y'); await ticks(1, a);
  await server.restart(LORE); await ticks(1, a);
  const real = server.remote('a');
  a.sync.setRemote({ ...real, changes: async (since) => { const page = await real.changes(since); return { ...page, seq: page.seq + 1, changes: [{ path: 'private/x.html', version: null }, { path: 'private/y.html', version: 'other' }] }; } });
  server.asked.length = 0;
  await ticks(2, a);
  assert.deepEqual([a.files(), server.asked], [{ 'private/x.html': 'x', 'private/y.html': 'y' }, []]);
  calm(a);
});

// Rule: list work (lists.ts) is sync's own writing, so it keeps to the list too.
test('a book folder outside the list has no chapter put in its list', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  let clock = Date.now();
  const server = lister(client.url);
  const a = faulty(t, client.url, { remote: server.remote('a'), now: () => clock });
  await ticks(1, a);
  const list = JSON.stringify({ id: 'x', chapterOrder: ['c1', 'c9'] });
  assert.equal((await client.put('tales/book.json', list, { 'If-None-Match': '*' })).status, 200); await a.write('tales/chapters/c1.html', '1'); await a.write('tales/chapters/c2.html', '2');
  await ticks(1, a);
  assert.equal(await a.sync.onItsWay('tales/chapters/c9.html'), true, 'another device named it');
  await server.restart(LORE); await ticks(1, a);
  assert.equal(await a.sync.onItsWay('tales/chapters/c9.html'), false, 'nothing of this folder comes now');
  for (let i = 0; i < 3; i += 1) { clock += 11 * 60_000; await ticks(1, a); }
  assert.equal(a.read('tales/book.json'), list);
  await server.restart(undefined);
  for (let i = 0; i < 3; i += 1) { clock += 11 * 60_000; await ticks(1, a); }
  assert.deepEqual(JSON.parse(a.read('tales/book.json')!).chapterOrder, ['c1', 'c9', 'c2'], 'and has once it is served');
});
