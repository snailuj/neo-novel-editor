// Rule: a save against a stale base is merged whole or refused as stale with nothing moved,
// and a save sent again under its id is never applied twice.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeFileDurable, type WriteDurable } from '../../../server/durable.ts';
import type { Mark } from '../../../src/generated/hoard-marks-v1.js';
import { newMark, transition } from '../../../src/hoard/marks/model.ts';
import { TREES } from '../../../src/hoard/pages/identity.ts';
import { openTestTree, refused, tempHoard, type Hoard } from './hoard.ts';
import { clientFor, startServer } from './support.ts';

const NEW = { ifNoneMatch: '*' } as const;
const CH = 'book-b1/chapters/c1.html';
const base = '<p>One.</p><p>Two.</p><p>Three.</p><p>Four.</p>';
const server = base.replace('One', 'One, server');
const offline = base.replace('Four', 'Four, offline');
const both = server.replace('Four', 'Four, offline');
const onDisk = (h: Hoard, p: string) => readFileSync(path.join(h.repo, 'library', p), 'utf8');
const blob = (repo: string, text: string) => execFileSync('git', ['hash-object', '--no-filters', '--stdin'], { cwd: repo, input: text }).toString().trim();

async function twoSides(h: Hoard, p = CH, baseText = base, serverText = server) {
  const { tree, lines } = await openTestTree(h);
  const v0 = (await tree.put(p, Buffer.from(baseText), NEW)).version;
  await tree.put(p, Buffer.from(serverText), { ifMatch: v0 });
  return { tree, lines, v0 };
}

const plainWrite: WriteDurable = (file, bytes) => writeFileDurable(file, bytes, async () => {});

test('a stale save with an id, clearly apart from the server\'s change, merges and writes no other file', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h);
  const r = await tree.put(CH, Buffer.from(offline), { ifMatch: v0, saveId: 'a' });
  assert.deepEqual(r, { version: blob(h.repo, both), seq: 3, sent: blob(h.repo, offline), merged: true });
  assert.equal(onDisk(h, CH), both);
  assert.equal(existsSync(path.join(h.repo, 'library/.neo')), false);
  await tree.close();
});

test('a stale save is refused with nothing moved when it has no id, cannot be read, or clashes where no suggestion can sit', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h);
  const seq = () => tree.currentSeq();
  const refuse = async (p: string, bytes: string, ifMatch: string, saveId?: string) => {
    const [before, text] = [seq(), onDisk(h, p)];
    const e = await refused(tree.put(p, Buffer.from(bytes), { ifMatch, ...(saveId ? { saveId } : {}) }), 'stale', 412);
    assert.equal(e.extra.version, blob(h.repo, text), 'names the version there now');
    assert.equal(seq(), before);
    assert.equal(onDisk(h, p), text);
  };
  await refuse(CH, offline, v0);
  await refuse(CH, base.replace('<p>One.</p>', '<h2>One.</h2>'), v0, 'a heading');
  const notes = 'book-b1/notes.html';
  await tree.put(notes, Buffer.from(base), NEW);
  await tree.put(notes, Buffer.from(server), { ifMatch: v0 });
  await refuse(notes, base.replace('One', 'One, offline'), v0, 'a page with no marks');
  const MARKS = '.neo/book-b1/chapters/c1.json';
  const broken = (await tree.put(MARKS, Buffer.from('{"version":1}'), NEW)).version;
  await refuse(CH, base.replace('One', 'One, offline'), v0, 'broken marks');
  assert.equal(onDisk(h, MARKS), '{"version":1}');
  await tree.remove(MARKS, broken);
  await refuse(CH, offline, '0'.repeat(40), 'no such base');
  const txt = (await tree.put('wiki/a.txt', Buffer.from('a'), NEW)).version;
  await tree.put('wiki/a.txt', Buffer.from('b'), { ifMatch: txt });
  await refuse('wiki/a.txt', 'c', txt, 'text');
  const json = (await tree.put('wiki/a.json', Buffer.from('{}'), NEW)).version;
  await tree.put('wiki/a.json', Buffer.from('{"a":1}'), { ifMatch: json });
  await refuse('wiki/a.json', '{"b":', json, 'broken');
  await tree.close();
});

const MARKS = '.neo/book-b1/chapters/c1.json';
const REPORT = '.neo/sync-report.json';
const marksOnDisk = (h: Hoard): Mark[] => JSON.parse(onDisk(h, MARKS)).marks;
const clashing = offline.replace('One', 'One, offline');
const comment = (id: string) => ({ id, kind: 'comment', anchor: { exact: 'Two.', prefix: '', suffix: '', pIdx: 1, off: 0, commit: null }, state: 'open', created: { who: 'author', at: '2026-12-24T00:00:00Z' }, thread: [{ id: `${id}-0`, who: 'author', at: '2026-12-24T00:00:00Z', body: 'Why?' }], history: [] });
const marksFile = (...ids: string[]) => Buffer.from(JSON.stringify({ version: 1, marks: ids.map(comment) }));

test('a clash keeps the server words and makes the offline ones a suggestion, listed in the report, once however often it is sent', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h);
  await tree.put(MARKS, marksFile('c-first'), NEW);
  const save = { ifMatch: v0, saveId: 'a', device: 'laptop' };
  const r = await tree.put(CH, Buffer.from(clashing), save);
  assert.deepEqual(r, { version: blob(h.repo, both), seq: 6, sent: blob(h.repo, clashing), merged: true });
  assert.equal(onDisk(h, CH), both, 'the other offline edit goes in');
  const [first, mark, ...rest] = marksOnDisk(h);
  assert.deepEqual([first, rest], [comment('c-first'), []]);
  assert.deepEqual([mark.kind, mark.state, mark.anchor.exact, mark.proposed, mark.created.who], ['substitution', 'open', 'One, server.', 'One, offline.', 'author']);
  assert.match(mark.thread[0].body, / on laptop /);
  const entry = JSON.parse(onDisk(h, REPORT)).entries[0];
  assert.deepEqual([entry.path, entry.device, entry.id, entry.kept], [CH, 'laptop', 'a', [{ kind: 'suggestion', marks: MARKS, id: mark.id, pIdx: 0 }]]);
  assert.deepEqual(tree.changes(3, 9).changes.map((c) => c.path).sort(), [MARKS, REPORT, CH], 'devices fetch all three');
  assert.deepEqual(await tree.put(CH, Buffer.from(clashing), save), r);
  assert.equal(marksOnDisk(h).length, 2);
  await tree.close();
});

test('a clash in an ordinary note of any of the library\'s trees goes in the note\'s marks, and a card is closed over it only when the server\'s note has its words', async (t) => {
  const note = (one: string, two: string) => `<!doctype html>\n<meta charset="utf-8">\n<title>Tide</title>\n<body>\n<p>${one}</p>\n<ul>\n<li>${two}</li>\n<li>Lamp</li>\n</ul>\n</body>\n`;
  for (const tree_ of TREES) {
    const h = tempHoard(t);
    const p = `${tree_}/a/Tide.html`;
    const sidecar = `.neo/marks/${p}.json`;
    const theirs = note('Low, server.', 'Rope, server');
    const { tree, v0 } = await twoSides(h, p, note('Low.', 'Rope'), theirs);
    const mine = note('Low, offline.', 'Rope, offline').replace('Lamp', 'Oil lamp');
    const save = { ifMatch: v0, saveId: 'a', device: 'laptop' };
    const r = await tree.put(p, Buffer.from(mine), save);
    assert.equal(onDisk(h, p), theirs.replace('Lamp', 'Oil lamp'), p);
    const marks = (): Mark[] => JSON.parse(onDisk(h, sidecar)).marks;
    assert.deepEqual(marks().map((m) => [m.state, m.swap]), [
      ['open', { page: ['<p>Low, server.</p>'], card: ['<p>Low, offline.</p>'] }],
      ['open', { page: ['<li>Rope, server</li>'], card: ['<li>Rope, offline</li>'] }],
    ]);
    assert.deepEqual(await tree.put(p, Buffer.from(mine), save), r, 'sent again, it changes nothing');

    // The device closes the item's card over its own copy, which the server's does not match yet.
    const closed = Buffer.from(JSON.stringify({ version: 1, marks: marks().map((m, i) => (i === 1 ? transition(m, 'accepted', 'author', '2026-12-04T00:00:00.000Z', p) : m)) }));
    const states = async (saveId: string) => { await tree.put(sidecar, closed, { device: 'laptop', saveId, ifMatch: blob(h.repo, onDisk(h, sidecar)) }); return marks().map((m) => m.state); };
    assert.deepEqual(await states('b'), ['open', 'open']);
    await tree.put(p, Buffer.from(onDisk(h, p).replace('Rope, server', 'Rope, offline')), { ifMatch: r.version! });
    assert.deepEqual(await states('c'), ['open', 'accepted']);
    await tree.close();
  }
});

test('saves of one device that types on after a clash keep to one suggestion for a paragraph, whatever happened to it meanwhile', async (t) => {
  const says = (one: string) => base.replace('One.', `One. ${one}`);
  const inbox = (h: Hoard) => marksOnDisk(h).map((m) => [m.state, m.proposed]);
  const start = async () => {
    const h = tempHoard(t);
    const { tree, v0 } = await twoSides(h);
    let version = v0;
    let n = 0;
    const type = async (text: string, device = 'laptop') => { version = (await tree.put(CH, Buffer.from(text), { ifMatch: version, saveId: `${device}-${n += 1}`, device })).sent!; };
    const answer = async (state: 'accepted' | 'rejected', page?: string) => {
      const { version: at, bytes } = await tree.read(MARKS);
      const data = JSON.parse(bytes.toString());
      data.marks[0] = transition(data.marks[0], state, 'author', '2026-12-24T00:00:00.000Z');
      await tree.put(MARKS, Buffer.from(JSON.stringify(data)), { ifMatch: at });
      if (page !== undefined) await tree.put(CH, Buffer.from(page), { ifMatch: (await tree.read(CH)).version });
    };
    return { h, tree, type, answer };
  };

  const a = await start();
  for (const text of ['It', 'It rained', 'It rained all', 'It rained all day.']) await a.type(says(text));
  assert.deepEqual(inbox(a.h), [['open', 'One. It rained all day.']]);
  assert.equal(onDisk(a.h, CH), server);
  assert.equal(JSON.parse(onDisk(a.h, REPORT)).entries.length, 1, 'the report lists it when it is made');
  await a.type(`${says('It rained all day.')}<p>Five.</p>`);
  assert.deepEqual([inbox(a.h), onDisk(a.h, CH)], [[['open', 'One. It rained all day.']], `${server}<p>Five.</p>`], 'typed elsewhere, it stays');
  await a.type(`${base}<p>Five.</p>`);
  assert.deepEqual([inbox(a.h), onDisk(a.h, CH)], [[['open', 'One.']], `${server}<p>Five.</p>`], 'taken out again, the paragraph is still not the page\'s');
  await a.type(`${server}<p>Five.</p>`);
  assert.deepEqual(inbox(a.h), [['rejected', 'One.']], 'nothing is left to ask');
  await a.tree.close();

  const b = await start();
  await b.type(says('It rained.'));
  const taken = server.replace('One, server.', 'One. It rained.');
  await b.answer('accepted', taken);
  await b.type(says('It rained. Hard.'));
  assert.deepEqual([inbox(b.h), onDisk(b.h, CH)], [[['accepted', 'One. It rained.']], taken.replace('rained.', 'rained. Hard.')], 'accepted on another device meanwhile, the page has the paragraph and takes what comes next');
  await b.tree.close();

  const c = await start();
  await c.type(says('It rained.'));
  await c.answer('rejected');
  await c.type(`${says('It rained.')}<p>Five.</p>`);
  assert.deepEqual([inbox(c.h), onDisk(c.h, CH)], [[['rejected', 'One. It rained.']], `${server}<p>Five.</p>`], 'turned down, it does not come back');
  await c.tree.close();

  const d = await start();
  await d.type(says('It rained.'));
  const v0 = (await d.tree.read(CH)).version;
  const wet = Buffer.from(says('It rained.'));
  await d.tree.put(CH, wet, { ifMatch: blob(d.h.repo, base), saveId: 'tablet-1', device: 'tablet' });
  await d.type(says('It rained. Hard.'));
  assert.deepEqual(inbox(d.h), [['open', 'One. It rained. Hard.'], ['open', 'One. It rained.']], 'each device changes its own');
  // The words the laptop once had in a suggestion are now the page itself, so a later clash is a new one.
  const { version: wetVersion } = await d.tree.put(CH, wet, { ifMatch: v0!, saveId: 'laptop-9', device: 'laptop' });
  await d.tree.put(CH, Buffer.from(says('It rained. Snow, too.')), { ifMatch: wetVersion! });
  await d.tree.put(CH, Buffer.from(says('It rained. Hail.')), { ifMatch: wetVersion!, saveId: 'laptop-10', device: 'laptop' });
  assert.deepEqual(inbox(d.h), [['open', 'One. It rained. Hard.'], ['open', 'One. It rained.'], ['open', 'One. It rained. Hail.']]);
  await d.tree.close();
});

test('a card closed because the page reads as it asks stays open until the server\'s page does', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h);
  const laptop = { device: 'laptop' };
  const clash = await tree.put(CH, Buffer.from(clashing), { ...laptop, ifMatch: v0, saveId: 'a' });
  const [card] = marksOnDisk(h);
  const version = () => blob(h.repo, onDisk(h, MARKS));
  // The laptop's page is still its own, so its card says the page reads like this already.
  const closed = Buffer.from(JSON.stringify({ version: 1, marks: [transition(card, 'accepted', 'author', '2026-12-04T00:00:00.000Z', 'c1'), comment('c-newer')] }));
  const save = { ...laptop, ifMatch: version(), saveId: 'b' };
  const r = await tree.put(MARKS, closed, save);
  assert.equal(r.merged, true, 'the laptop fetches what the server made of it');
  assert.deepEqual(marksOnDisk(h).map((m) => [m.id, m.state, m.history]), [[card.id, 'open', []], ['c-newer', 'open', []]], 'the comment is in');
  assert.deepEqual(await tree.put(MARKS, closed, save), r, 'and gets the same answer when it sends it again');
  // Once the server's page has the words, it closes.
  await tree.put(CH, Buffer.from(onDisk(h, CH).replace('One, server.', 'One, offline.')), { ...laptop, ifMatch: clash.version!, saveId: 'c' });
  const again = await tree.put(MARKS, closed, { ...laptop, ifMatch: version(), saveId: 'd' });
  assert.deepEqual([marksOnDisk(h)[0].state, again.merged], ['accepted', undefined]);
  await tree.close();
});

test('a library that comes to an empty server keeps its closed cards closed, whichever file lands first', async (t) => {
  const h = tempHoard(t);
  const { tree } = await twoSides(h, 'book-b2/chapters/c1.html');
  const card = newMark({ id: 'm-older1', kind: 'substitution', anchor: { exact: 'One.', prefix: '', suffix: '\nTwo.', pIdx: 0, off: 0, commit: null }, proposed: 'One, mine.', who: 'author', at: '2026-12-04T00:00:00.000Z' });
  const closed = transition({ ...card, swap: { page: ['<p>One.</p>'], card: ['<p>One, mine.</p>'] } }, 'accepted', 'author', '2026-12-04T00:00:00.000Z', 'c1');
  const r = await tree.put(MARKS, Buffer.from(JSON.stringify({ version: 1, marks: [closed] })), { ...NEW, device: 'laptop', saveId: 'first' });
  assert.deepEqual([r.merged, marksOnDisk(h)[0].state], [undefined, 'accepted']);
  await tree.close();
});

test('an answer from another device and the words typed meanwhile are both kept, whichever saves land first', async (t) => {
  const line = (two: string, ...more: string[]) => [`One is here.`, two, 'Three ends.', ...more].map((x) => `<p>${x}</p>`).join('');
  for (const state of ['accepted', 'rejected'] as const) {
    // A: the laptop types on; M and P: the phone's marks file and its page.
    for (const order of state === 'accepted' ? ['PAM', 'MAP', 'AMP', 'APM', 'PMA', 'MPA'] : ['AM', 'MA']) {
      const h = tempHoard(t);
      const { tree, v0 } = await twoSides(h, CH, line('Two is there.'), line('Two is there now.'));
      let base = v0;
      const laptop = async (id: string, text: string) => { base = (await tree.put(CH, Buffer.from(text), { ifMatch: base, device: 'laptop', saveId: id })).sent; };
      await laptop('l1', line('Two is there. q1'));
      const [page, marks] = [await tree.read(CH), await tree.read(MARKS)];
      const [mark] = marksOnDisk(h);
      const answered = Buffer.from(JSON.stringify({ version: 1, marks: [transition(mark, state, 'author', '2026-12-24T12:00:00.000Z')] }));
      const step = {
        A: () => laptop('l2', line('Two is there. q1 q2')),
        M: () => tree.put(MARKS, answered, { ifMatch: marks.version, device: 'phone', saveId: 'pm' }),
        P: () => tree.put(CH, Buffer.from(line('Two is there. q1')), { ifMatch: page.version, device: 'phone', saveId: 'pp' }),
      };
      for (const s of order) await step[s as keyof typeof step]();
      await laptop('l3', line('Two is there. q1 q2', 'Four. q7'));
      const now = marksOnDisk(h).map((m) => [m.state, m.proposed]);
      // With the accepted paragraph on the page before the laptop writes on, there is nothing to ask.
      const straightIn = order.indexOf('P') !== -1 && order.indexOf('P') < order.indexOf('A');
      const asked = [[state, 'Two is there. q1'], ['open', 'Two is there. q1 q2']];
      assert.deepEqual(now, straightIn ? asked.slice(0, 1) : asked, `${state} ${order}`);
      const two = straightIn ? 'Two is there. q1 q2' : state === 'accepted' ? 'Two is there. q1' : 'Two is there now.';
      assert.equal(onDisk(h, CH), line(two, 'Four. q7'), `${state} ${order}`);
      await tree.close();
    }
  }
});

test('a suggestion closes when the device takes its words out and comes to the page the server has', async (t) => {
  const h = tempHoard(t);
  const without = '<p>One.</p><p>Three.</p>';
  const { tree, lines, v0 } = await twoSides(h, CH, '<p>One.</p><p>Two is here.</p><p>Three.</p>', without);
  const one = await tree.put(CH, Buffer.from('<p>One.</p><p>Two is here. q1</p><p>Three.</p>'), { ifMatch: v0, device: 'laptop', saveId: 'a' });
  assert.deepEqual(marksOnDisk(h).map((m) => m.state), ['open']);
  const seq = tree.currentSeq();
  const two = await tree.put(CH, Buffer.from(without), { ifMatch: one.sent, device: 'laptop', saveId: 'b' });
  assert.deepEqual([two.version, two.merged, onDisk(h, CH)], [one.version, undefined, without]);
  assert.deepEqual(marksOnDisk(h).map((m) => m.state), ['rejected']);
  assert.equal(tree.currentSeq(), seq + 1, 'the marks file alone was written');
  await tree.put(CH, Buffer.from(without), { ifMatch: one.sent, device: 'laptop', saveId: 'b' });
  assert.equal(tree.currentSeq(), seq + 1, 'and not again');
  // Broken marks cannot be read, but the page is what was sent, so the save is in.
  await tree.put(CH, Buffer.from('<p>One, server.</p><p>Three.</p>'), { ifMatch: two.version! });
  const three = await tree.put(CH, Buffer.from('<p>One, offline.</p><p>Three.</p>'), { ifMatch: two.version!, device: 'laptop', saveId: 'c' });
  await tree.put(MARKS, Buffer.from('{"version":1}'), { ifMatch: (await tree.read(MARKS)).version });
  assert.equal((await tree.put(CH, Buffer.from('<p>One, server.</p><p>Three.</p>'), { ifMatch: three.sent, device: 'laptop', saveId: 'd' })).version, three.version);
  assert.ok(lines.every((l) => l.level !== 'error'));
  await tree.close();
});

test('a move that a clash leaves out is in the report, once', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h);
  const save = { ifMatch: v0, saveId: 'a', device: 'laptop' };
  const bytes = Buffer.from('<p>Two.</p><p>Three.</p><p>One.</p><p>Four.</p>');
  await tree.put(CH, bytes, save);
  await tree.put(CH, bytes, save);
  assert.equal(onDisk(h, CH), server);
  assert.deepEqual(JSON.parse(onDisk(h, REPORT)).entries.map((e: { kept: unknown }) => e.kept), [[{ kind: 'move', pIdx: 0, text: 'One, server.' }]]);
  await tree.close();
});

test('formatting that a clash leaves out is in the report, once, and the rest of the save goes in', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h, CH, base, base.replace('One.', '<b>One.</b>'));
  const save = { ifMatch: v0, saveId: 'a', device: 'laptop' };
  const sent = Buffer.from(offline.replace('One.', '<i>One.</i>'));
  const r = await tree.put(CH, sent, save);
  assert.equal(onDisk(h, CH), offline.replace('One.', '<b>One.</b>'));
  assert.deepEqual(await tree.put(CH, sent, save), r);
  assert.deepEqual(JSON.parse(onDisk(h, REPORT)).entries.map((e: { kept: unknown }) => e.kept), [[{ kind: 'formatting', pIdx: 0, offline: '<p><i>One.</i></p>' }]]);
  await tree.close();
});

test('a clash that changes no words of the page is still in, and its id is remembered', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h);
  const save = { ifMatch: v0, saveId: 'a' };
  const mine = Buffer.from(base.replace('One', 'One, offline'));
  assert.equal((await tree.put(CH, mine, save)).version, blob(h.repo, server));
  const { version } = await tree.put(CH, Buffer.from(base), { ifMatch: blob(h.repo, server) });
  await tree.remove(MARKS, (await tree.read(MARKS)).version);
  assert.equal((await tree.put(CH, mine, save)).version, version);
  assert.equal(existsSync(path.join(h.repo, 'library', MARKS)), false, 'sent again, it makes no mark');
  await tree.close();
});

test('a clash whose marks or report have no room beside another file is refused, and so is a page made twice', async (t) => {
  for (const other of ['.neo/book-b1/chapters/C1.json', '.neo/Sync-Report.json']) {
    const h = tempHoard(t);
    const { tree, v0 } = await twoSides(h);
    await tree.put(other, Buffer.from('{}'), NEW);
    const seq = tree.currentSeq();
    await refused(tree.put(CH, Buffer.from(clashing), { ifMatch: v0, saveId: 'a' }), 'stale', 412);
    await refused(tree.put(CH, Buffer.from(clashing), { ...NEW, saveId: 'b' }), 'stale', 412);
    assert.equal(tree.currentSeq(), seq, `nothing is written beside ${other}`);
    await tree.put('book-b1/book.json', Buffer.from('{"title":"A"}'), NEW);
    await refused(tree.put('book-b1/book.json', Buffer.from('{"title":"A","n":1}'), { ...NEW, saveId: 'c' }), 'stale', 412);
    await tree.close();
  }
});

test('comments a device made while a clash added suggestions are all kept, a page\'s first marks included', async (t) => {
  for (const first of [true, false]) {
    const h = tempHoard(t);
    const { tree, v0 } = await twoSides(h);
    const m0 = first ? null : (await tree.put(MARKS, marksFile('c-first'), NEW)).version;
    await tree.put(CH, Buffer.from(clashing), { ifMatch: v0, saveId: 'a' });
    const mine = marksFile(...(first ? [] : ['c-first']), 'c-mine');
    const pre = m0 === null ? NEW : { ifMatch: m0 };
    await refused(tree.put(MARKS, mine, pre), 'stale', 412);
    assert.equal((await tree.put(MARKS, mine, { ...pre, saveId: 'b' })).merged, true);
    assert.deepEqual(marksOnDisk(h).map((m) => m.id.replace(/^m-merge-.*/, 'suggestion')), [...(first ? [] : ['c-first']), 'suggestion', 'c-mine']);
    await tree.close();
  }
});

test('a sidecar sent as a file does not add again the comment its queued op made on the server', async (t) => {
  const h = tempHoard(t);
  const { tree } = await openTestTree(h);
  const make = (...ids: string[]) => Buffer.from(JSON.stringify({ version: 1, marks: ids.map((id) => newMark({ id, kind: 'comment', who: 'author', at: '2026-12-24T10:00:00.000Z', body: id === 'm-other' ? 'Else?' : 'Why?', anchor: { exact: 'One.', prefix: '', suffix: '', pIdx: 0, off: 0, commit: null } })) }));
  await tree.put(MARKS, make('m-server'), NEW);
  await tree.put(MARKS, make('m-local', 'm-other'), { ...NEW, saveId: 'a' });
  assert.deepEqual(marksOnDisk(h).map((m) => m.id), ['m-server', 'm-other']);
  await tree.close();
});

test('a value of book.json both sides changed keeps the server\'s, and the report holds the offline one', async (t) => {
  const h = tempHoard(t);
  const make = (title: string, titles: object, ...chapterOrder: string[]) => JSON.stringify({ title, chapterTitles: titles, chapterOrder });
  const { tree, v0 } = await twoSides(h, 'book-b1/book.json', make('A', { 1: 'x' }, '1'), make('B', { 1: 'y' }, '1', '2'));
  await tree.put('book-b1/book.json', Buffer.from(make('C', { 1: 'z', 9: 'new' }, '1', '9')), { ifMatch: v0, saveId: 'a' });
  assert.deepEqual(JSON.parse(onDisk(h, 'book-b1/book.json')), JSON.parse(make('B', { 1: 'y', 9: 'new' }, '1', '2', '9')));
  assert.deepEqual(JSON.parse(onDisk(h, REPORT)).entries[0].kept, [
    { kind: 'value', key: ['title'], server: 'B', offline: 'C' },
    { kind: 'value', key: ['chapterTitles', '1'], server: 'y', offline: 'z' },
  ]);
  await tree.close();
});

test('book.json merges by its own rules, and another JSON file does not', async (t) => {
  const h = tempHoard(t);
  const make = (n: number, ...added: string[]) => JSON.stringify({ title: 'A', modified: n, chapterOrder: ['c1', ...added] });
  const { tree, v0 } = await twoSides(h, 'book-b1/book.json', make(1), make(2, 'c2'));
  assert.equal((await tree.put('book-b1/book.json', Buffer.from(make(3, 'c9')), { ifMatch: v0, saveId: 'a' })).merged, true);
  assert.equal(onDisk(h, 'book-b1/book.json'), make(2, 'c2', 'c9'));
  assert.equal(existsSync(path.join(h.repo, 'library/.neo')), false, 'nothing was dropped, so there is no report');
  await tree.put('wiki/x.json', Buffer.from(make(1)), NEW);
  await tree.put('wiki/x.json', Buffer.from(make(2, 'c2')), { ifMatch: v0 });
  await refused(tree.put('wiki/x.json', Buffer.from(make(3, 'c9')), { ifMatch: v0, saveId: 'b' }), 'stale', 412);
  await tree.close();
});

test('a chapter order the merge drops is in the sync report, once however often the save is sent, even where the report landed and the book did not', async (t) => {
  const h = tempHoard(t);
  const BOOK = 'book-b1/book.json';
  const make = (...chapterOrder: string[]) => JSON.stringify({ title: 'A', chapterOrder });
  let failing = false;
  const writeFile: WriteDurable = async (file, bytes) => {
    if (failing && file.endsWith('book.json')) throw new Error('disk full');
    return plainWrite(file, bytes);
  };
  const { tree } = await openTestTree(h, undefined, { writeFile });
  const v0 = (await tree.put(BOOK, Buffer.from(make('1', '2', '3')), NEW)).version;
  await tree.put(BOOK, Buffer.from(make('2', '3', '1')), { ifMatch: v0 });
  const save = { ifMatch: v0, saveId: 'a', device: 'laptop' };
  const mine = Buffer.from(make('2', '1', '3', '9'));
  failing = true;
  await assert.rejects(tree.put(BOOK, mine, save), /disk full/);
  failing = false;
  assert.equal((await tree.put(BOOK, mine, save)).merged, true);
  assert.equal((await tree.put(BOOK, mine, save)).merged, true);
  assert.equal(onDisk(h, BOOK), make('2', '3', '9', '1'));
  const { entries } = JSON.parse(onDisk(h, '.neo/sync-report.json'));
  assert.deepEqual(entries.map(({ at, ...e }: { at: string }) => e), [{ path: BOOK, device: 'laptop', id: 'a', kept: [{ kind: 'value', key: ['chapterOrder'], server: ['2', '3', '1'], offline: ['2', '1', '3', '9'] }] }]);
  assert.ok(tree.changes(0, 500).changes.some((c) => c.path === '.neo/sync-report.json'), 'devices fetch the report');
  await tree.close();
});

test('the sync report never reads as new bytes under an old version while a merge adds to it', async (t) => {
  const h = tempHoard(t);
  const make = (...chapterOrder: string[]) => Buffer.from(JSON.stringify({ chapterOrder }));
  let reading: Promise<{ bytes: Buffer; version: string }> | null = null;
  let watch = false;
  const writeFile: WriteDurable = async (file, bytes) => {
    await plainWrite(file, bytes);
    if (!watch || !file.endsWith('sync-report.json')) return;
    reading = tree.read(REPORT);
    await sleep(50);
  };
  const { tree } = await openTestTree(h, undefined, { writeFile });
  for (const n of [1, 2]) {
    const p = `book-b${n}/book.json`;
    const v0 = (await tree.put(p, make('1', '2', '3'), NEW)).version;
    await tree.put(p, make('2', '3', '1'), { ifMatch: v0 });
    watch = n === 2;
    await tree.put(p, make('2', '1', '3', '9'), { ifMatch: v0, saveId: 'a' });
  }
  assert.ok(reading !== null);
  const { bytes, version } = await (reading as Promise<{ bytes: Buffer; version: string }>);
  assert.equal(blob(h.repo, bytes.toString()), version);
  await tree.close();
});

test('a save sent again under its id changes nothing, even after the file came back to its base and across a restart', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h);
  const save = { ifMatch: v0, saveId: 'a', device: 'laptop' };
  const first = await tree.put(CH, Buffer.from(offline), save);
  assert.deepEqual(await tree.put(CH, Buffer.from(offline), save), first);
  // Another device puts the base's text back: only the id tells the repeat from a new save.
  await tree.put(CH, Buffer.from(base), { ifMatch: first.version! });
  await tree.close();
  const { tree: again } = await openTestTree(h);
  const seq = again.currentSeq();
  assert.deepEqual(await again.put(CH, Buffer.from(offline), save), { version: v0, seq, sent: blob(h.repo, offline), merged: true });
  assert.equal(onDisk(h, CH), base);
  // The same edit made afresh has a new id, and is saved.
  assert.deepEqual(await again.put(CH, Buffer.from(offline), { ...save, saveId: 'b' }), { version: blob(h.repo, offline), seq: seq + 1, sent: blob(h.repo, offline) });
  await again.close();
});

test('an id also covers a create and a save that needed no merge', async (t) => {
  const h = tempHoard(t);
  const { tree } = await openTestTree(h);
  const create = { ...NEW, saveId: 'a' };
  const v0 = (await tree.put(CH, Buffer.from(base), create)).sent;
  const v1 = (await tree.put(CH, Buffer.from(server), { ifMatch: v0, saveId: 'b' })).sent;
  const v2 = (await tree.put(CH, Buffer.from(base), { ifMatch: v1, saveId: 'c' })).sent;
  assert.equal((await tree.put(CH, Buffer.from(server), { ifMatch: v0, saveId: 'b' })).version, v2);
  assert.equal(onDisk(h, CH), base, 'the plain save was not applied again');
  const v3 = (await tree.put(CH, Buffer.from(server), { ifMatch: v2 })).version;
  assert.deepEqual(await tree.put(CH, Buffer.from(base), create), { version: v3, seq: tree.currentSeq(), sent: v0, merged: true });
  // Deleted or renamed since: still in, and never made again.
  await tree.move(CH, 'book-b1/chapters/c2.html', v3);
  assert.deepEqual(await tree.put(CH, Buffer.from(base), create), { version: null, seq: tree.currentSeq(), sent: v0, merged: true });
  assert.equal(existsSync(path.join(h.repo, 'library', CH)), false);
  await tree.close();
});

test('a save that finds its own words already there is remembered, and so is one whose record could not be filed', async (t) => {
  const h = tempHoard(t);
  let failing = false;
  const writeFile: WriteDurable = async (file, bytes) => {
    if (failing && file.includes(`${path.sep}saves${path.sep}`)) throw new Error('disk full');
    return plainWrite(file, bytes);
  };
  const { tree } = await openTestTree(h, undefined, { writeFile });
  const v0 = (await tree.put(CH, Buffer.from(base), NEW)).version;
  const v1 = (await tree.put(CH, Buffer.from(server), { ifMatch: v0 })).version;
  const nothingToDo = { ifMatch: v0, saveId: 'a' };
  assert.equal((await tree.put(CH, Buffer.from(server), nothingToDo)).version, v1);
  const v2 = (await tree.put(CH, Buffer.from(base), { ifMatch: v1 })).version;
  assert.equal((await tree.put(CH, Buffer.from(server), nothingToDo)).version, v2);
  failing = true;
  const unfiled = { ifMatch: v2, saveId: 'b' };
  await assert.rejects(tree.put(CH, Buffer.from(server), unfiled), /disk full/);
  assert.equal(onDisk(h, CH), server, 'the save itself landed');
  await assert.rejects(tree.put(CH, Buffer.from(base), { ifMatch: v1 }), /disk full/, 'nothing is written until the record is filed');
  failing = false;
  await tree.put(CH, Buffer.from(base), { ifMatch: v1 });
  assert.equal((await tree.put(CH, Buffer.from(server), unfiled)).version, v0);
  assert.equal(onDisk(h, CH), base);
  await tree.close();
});

test('an id used for another base or other bytes is refused, and is free for another file', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h);
  const v1 = (await tree.put(CH, Buffer.from(offline), { ifMatch: v0, saveId: 'a' })).version!;
  await refused(tree.put(CH, Buffer.from(base), { ifMatch: v0, saveId: 'a' }), 'key_reused', 422);
  await refused(tree.put(CH, Buffer.from(offline), { ifMatch: v1, saveId: 'a' }), 'key_reused', 422);
  assert.equal(onDisk(h, CH), both);
  await tree.put('wiki/a.html', Buffer.from(base), { ...NEW, saveId: 'a' });
  await tree.close();
});

test('text typed on top of a merged save, sent on that save\'s own version, merges and doubles nothing', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h);
  const first = await tree.put(CH, Buffer.from(offline), { ifMatch: v0, saveId: 'a' });
  const newer = `${offline}<p>Five.</p>`;
  const second = await tree.put(CH, Buffer.from(newer), { ifMatch: first.sent, saveId: 'b' });
  assert.equal(second.merged, true);
  assert.equal(onDisk(h, CH), `${both}<p>Five.</p>`);
  await tree.close();
});

test('other devices\' saves never push a device\'s newest ids out, and its own old ones go', async (t) => {
  const h = tempHoard(t);
  const { tree } = await openTestTree(h);
  let version = (await tree.put(CH, Buffer.from(base), { ...NEW, saveId: 'mine', device: 'laptop' })).sent;
  for (let i = 0; i < 40; i += 1) version = (await tree.put(CH, Buffer.from(`<p>${i}</p>`), { ifMatch: version, saveId: `d${i}`, device: 'desk' })).sent;
  assert.equal((await tree.put(CH, Buffer.from(base), { ...NEW, saveId: 'mine', device: 'laptop' })).version, version);
  const [file] = execFileSync('ls', [path.join(h.state, 'saves')]).toString().trim().split('\n');
  assert.equal(JSON.parse(readFileSync(path.join(h.state, 'saves', file), 'utf8')).records.length, 17);
  await tree.close();
});

test('a save whose file write failed is saved when sent again, never answered as in', async (t) => {
  const h = tempHoard(t);
  let failing = false;
  const writeFile: WriteDurable = async (file, bytes) => {
    if (failing && file.endsWith('c1.html')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    return plainWrite(file, bytes);
  };
  const { tree } = await openTestTree(h, undefined, { writeFile });
  const v0 = (await tree.put(CH, Buffer.from(base), NEW)).version;
  await tree.put(CH, Buffer.from(server), { ifMatch: v0 });
  failing = true;
  await assert.rejects(tree.put(CH, Buffer.from(offline), { ifMatch: v0, saveId: 'a' }), /EPERM/);
  failing = false;
  assert.equal(onDisk(h, CH), server);
  assert.equal((await tree.put(CH, Buffer.from(offline), { ifMatch: v0, saveId: 'a' })).merged, true);
  assert.equal(onDisk(h, CH), both);
  await tree.close();
});

// The server is stopped before and after each durable write a save makes, in turn, until one
// run finishes with no stop. Then it restarts, another device deletes the offline words (which
// brings a plain save back to its base), and the save is sent again.
test('a stop at any step of a save loses nothing and applies nothing twice when it is sent again', async (t) => {
  for (const kind of ['merged', 'clash', 'typed on', 'plain'] as const) {
    const seen = { landed: 0, notLanded: 0 };
    let finished = false;
    for (let stop = 1; !finished; stop += 1) {
      for (const when of ['before', 'after'] as const) {
        const h = tempHoard(t);
        let writes = -1; // counting starts at the save under test
        let dead = false;
        const writeFile: WriteDurable = async (file, bytes) => {
          if (dead) throw new Error('server stopped');
          if (writes >= 0) writes += 1;
          if (writes === stop && when === 'before') { dead = true; throw new Error('server stopped'); }
          await plainWrite(file, bytes);
          if (writes === stop) { dead = true; throw new Error('server stopped'); }
        };
        const { tree } = await openTestTree(h, undefined, { writeFile });
        const v0 = (await tree.put(CH, Buffer.from(base), NEW)).version;
        if (kind !== 'plain') await tree.put(CH, Buffer.from(server), { ifMatch: v0 });
        let mine = kind === 'plain' || kind === 'merged' ? offline : clashing;
        let save = { ifMatch: v0, saveId: 'a' };
        if (kind === 'typed on') {
          const first = await tree.put(CH, Buffer.from(mine), save);
          mine = clashing.replace('One, offline', 'One, offline and on').replace('Four, offline', 'Four, offline too');
          save = { ifMatch: first.sent!, saveId: 'b' };
        }
        writes = 0;
        finished = await tree.put(CH, Buffer.from(mine), save).then(() => true, (e: Error) => { assert.equal(e.message, 'server stopped'); return false; });
        const { tree: reopened } = await openTestTree(h);
        const label = `${kind}, stopped ${when} write ${stop}`;
        const now = onDisk(h, CH);
        const want = kind === 'plain' ? offline : kind === 'typed on' ? both.replace('Four, offline', 'Four, offline too') : both;
        if (now === want) {
          seen.landed += 1;
          const undone = now.replace(/Four, offline( too)?/, 'Four');
          await reopened.put(CH, Buffer.from(undone), { ifMatch: (await reopened.read(CH)).version });
          await reopened.put(CH, Buffer.from(mine), save);
          assert.equal(onDisk(h, CH), undone, `${label}: the other device's delete stands`);
        } else {
          seen.notLanded += 1;
          await reopened.put(CH, Buffer.from(mine), save);
          assert.equal(onDisk(h, CH), want, `${label}: the save is in`);
        }
        if (kind === 'clash' || kind === 'typed on') {
          assert.deepEqual(marksOnDisk(h).map((m) => m.proposed), [kind === 'clash' ? 'One, offline.' : 'One, offline and on.'], `${label}: one suggestion`);
          assert.equal(JSON.parse(onDisk(h, REPORT)).entries.length, 1, `${label}: one line in the report`);
        }
        await reopened.close();
        if (finished) break;
      }
    }
    assert.ok(seen.landed > 2 && seen.notLanded > 1, `${kind}: ${JSON.stringify(seen)}`);
  }
});

test('over HTTP the id travels as Idempotency-Key, a merged save answers merged, sent and the new ETag, and a bad id is refused', async (t) => {
  const h = tempHoard(t);
  const { server: http } = await startServer(t, h);
  const c = clientFor(http, 'desk-2');
  const v0 = (await c.put(CH, base, { 'If-None-Match': '*' })).json.version;
  await c.put(CH, server, { 'If-Match': `"${v0}"` });
  const none = await c.put(CH, offline, { 'If-Match': `"${v0}"` });
  assert.deepEqual([none.status, none.json.code], [412, 'stale']);
  const bad = await c.put(CH, offline, { 'If-Match': `"${v0}"`, 'Idempotency-Key': 'a b' });
  assert.deepEqual([bad.status, bad.json.code], [400, 'bad_header']);
  const save = { 'If-Match': `"${v0}"`, 'Idempotency-Key': 'save:1' };
  const r = await c.put(CH, offline, save);
  assert.deepEqual([r.status, r.json], [200, { version: blob(h.repo, both), seq: 3, sent: blob(h.repo, offline), merged: true }]);
  assert.equal(r.headers.etag, `"${r.json.version}"`);
  assert.deepEqual((await c.put(CH, offline, save)).json, r.json);
  const reused = await c.put(CH, base, save);
  assert.deepEqual([reused.status, reused.json.code], [422, 'key_reused']);
  await c.del(CH, r.json.version);
  const gone = await c.put(CH, offline, save);
  assert.deepEqual([gone.status, gone.json, gone.headers.etag], [200, { version: null, seq: 4, sent: blob(h.repo, offline), merged: true }, undefined]);
});
