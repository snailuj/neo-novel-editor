// Rule: every suggestion of a save is in the sidecar once, whatever else was there stays, one
// that takes the place of others leaves a single open mark, and a sidecar that is not one is
// never written over. What one act of the writer left on both sides
// under two ids is there once after a merge.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateHoardMarksV1 } from '../../../src/generated/validators.cjs';
import type { Suggestion } from '../../../server/merge/html.ts';
import { mergeJsonText } from '../../../server/merge/json.ts';
import { addSuggestions, heldMarks, isMarksPath, joinRepeats, marksPathFor, settleAnswers, waits } from '../../../server/merge/marks.ts';
import type { Mark } from '../../../src/generated/hoard-marks-v1.js';
import { newMark, reply, transition } from '../../../src/hoard/marks/model.ts';

const anchor = { exact: '', prefix: 'One.', suffix: '', pIdx: 0, off: 4, commit: null };
const insert = (proposed: string, pIdx = 0, replaces: string[] = []): Suggestion => ({ kind: 'insertion', pIdx, anchor: { ...anchor, pIdx }, proposed, swap: { page: [], card: [`<p>${proposed}</p>`], after: '<p>One.</p>' }, replaces });
const removal = (replaces: string[] = []): Suggestion => ({ kind: 'deletion', pIdx: 0, anchor: { ...anchor, exact: 'One.', prefix: '', off: 0 }, swap: { page: ['<p>One.</p>'], card: [] }, replaces });
const add = (to: Buffer | null, suggestions: Suggestion[], by = ctx, settled: string[] = []) => addSuggestions(to, { suggestions, settled }, by);
const ctx = { path: 'book-b1/chapters/c1.html', id: 's1', device: 'laptop', head: 'b'.repeat(40), at: '2026-12-24T10:00:00.000Z' };
const ids = (r: { bytes: Buffer } | null) => JSON.parse(r!.bytes.toString()).marks.map((m: { id: string }) => m.id);

test('a chapter, a wiki page and a sources page each name their sidecar, and other files have none', () => {
  const pairs = { 'book-x1/chapters/ch-2.html': '.neo/book-x1/chapters/ch-2.json', 'wiki/places/Harbour.html': '.neo/marks/wiki/places/Harbour.html.json', 'sources/talk.html': '.neo/marks/sources/talk.html.json' };
  for (const [p, marks] of Object.entries(pairs)) { assert.equal(marksPathFor(p), marks); assert.ok(isMarksPath(marks)); }
  for (const p of ['book-x1/notes.html', 'book-x1/chapters/deep/ch.html', 'wiki/page.json']) assert.equal(marksPathFor(p), null);
  for (const p of ['book-x1/book.json', '.neo/wiki.json', '.neo/sync-report.json']) assert.equal(isMarksPath(p), false);
});

test('suggestions become open marks of the author, and the same words proposed twice are two', () => {
  const r = add(null, [insert(' * * *'), insert(' * * *'), removal()]);
  const data = JSON.parse(r!.bytes.toString());
  assert.ok(validateHoardMarksV1(data));
  assert.equal(new Set(r!.ids).size, 3);
  assert.deepEqual(ids(r), r!.ids);
  assert.deepEqual(data.marks.map((m: any) => [m.kind, m.state, m.created.who, m.anchor.commit, m.proposed]), [['insertion', 'open', 'author', ctx.head, ' * * *'], ['insertion', 'open', 'author', ctx.head, ' * * *'], ['deletion', 'open', 'author', ctx.head, undefined]]);
});

test('the same save adds nothing twice, and another save of the same words adds its own', () => {
  const one = add(null, [insert('Two.')])!;
  assert.equal(add(one.bytes, [insert('Two.')])!.bytes, one.bytes, 'byte for byte, so nothing is written');
  assert.equal(add(one.bytes, [])!.made.length, 0);
  assert.equal(ids(add(one.bytes, [insert('Two.'), insert('Three.')])).length, 2);
  assert.equal(ids(add(one.bytes, [insert('Two.')], { ...ctx, id: 's2' })).length, 2);
  // Stopped between the sidecar and the page, and by the time it is sent again the page has moved.
  const moved = add(one.bytes, [insert(' Two.', 3)])!;
  assert.deepEqual(open(moved), [[one.ids[0], ' Two.', 3]]);
});

const states = (r: { bytes: Buffer } | null) => (JSON.parse(r!.bytes.toString()).marks as Mark[]).map((m) => [m.id, m.state]);
const open = (r: { bytes: Buffer } | null) => (JSON.parse(r!.bytes.toString()).marks as Mark[]).filter((m) => m.state === 'open').map((m) => [m.id, m.proposed, m.anchor.pIdx]);
test('a suggestion that takes the place of others goes into the first of them, with what was said about it, and closes the rest', () => {
  const two = add(null, [insert(' Two.'), insert(' Three.')])!;
  const [first, second] = two.ids;
  const data = JSON.parse(two.bytes.toString());
  data.marks[0] = reply(data.marks[0], { id: 'e-said', who: 'librarian', at: ctx.at, body: 'Really?' });
  const said = Buffer.from(JSON.stringify(data));
  const next = add(said, [insert(' Two and three.', 2, two.ids)], { ...ctx, id: 's2' })!;
  assert.deepEqual([next.ids, next.made], [[first], []]);
  assert.deepEqual(states(next), [[first, 'open'], [second, 'rejected']]);
  assert.deepEqual(open(next), [[first, ' Two and three.', 2]]);
  assert.deepEqual(JSON.parse(next.bytes.toString()).marks[0].thread, data.marks[0].thread);
  assert.deepEqual(states(add(said, [], { ...ctx, id: 's2' }, [first])), [[first, 'rejected'], [second, 'open']], 'settled');
  const mark = JSON.parse(add(said, [removal([first])], { ...ctx, id: 's2' })!.bytes.toString()).marks[0];
  assert.deepEqual(['proposed' in mark, mark.swap], [false, removal().swap]);
});

test('the marks a device has are found whether or not they were answered', () => {
  const two = add(null, [insert(' Two.'), insert(' Three.')])!;
  const data = JSON.parse(two.bytes.toString());
  data.marks[0] = transition(data.marks[0], 'accepted', 'author', ctx.at);
  assert.deepEqual(heldMarks(Buffer.from(JSON.stringify(data)), [...two.ids, 'm-none']).map((m) => [m.id, waits(m)]), [[two.ids[0], false], [two.ids[1], true]]);
  assert.deepEqual(heldMarks(two.bytes, [two.ids[0]]).map((m) => m.id), [two.ids[0]]);
  assert.deepEqual([null, Buffer.from('{oops')].flatMap((x) => heldMarks(x, two.ids)), []);
});

test('a sidecar that does not read as one, or words too long for a mark, are refused', () => {
  for (const bad of ['{oops', '{"version":1}', '{"version":2,"marks":[]}']) assert.equal(add(Buffer.from(bad), [insert('Two.')]), null);
  assert.equal(add(null, [insert('x'.repeat(20001))]), null);
});

// A librarian op made offline runs twice, once on the device and once on the server, and each
// run makes its own ids and times. The device may still send the sidecar as a file.
const T = (n: number) => `2026-12-24T10:00:0${n}.000Z`;
const comment = (id: string, body: string, at = T(0), commit: string | null = null): Mark =>
  newMark({ id, kind: 'comment', anchor: { ...anchor, exact: 'One.', prefix: '', off: 0, commit }, body, who: 'author', at });
const said = (m: Mark, id: string, body: string, at = T(1)) => reply(m, { id, who: 'author', at, body });
const sidecar = (...marks: Mark[]) => JSON.stringify({ version: 1, marks });
const merged = (base: string, server: string, offline: string): Mark[] | null => {
  const r = mergeJsonText(base, server, offline, { prepare: joinRepeats });
  if (r !== null) assert.ok(validateHoardMarksV1(JSON.parse(r.text)), r.text);
  return r && JSON.parse(r.text).marks;
};
const told = (marks: Mark[] | null) => marks?.map((m) => [m.id, m.state, ...m.thread.map((e) => e.body)]);
const NONE = sidecar();

test('a comment made here and again on the server is one comment, under the server\'s id', () => {
  const [here, there] = [comment('m-local1', 'Why?'), comment('m-k111', 'Why?', T(5), 'c'.repeat(40))];
  const other = comment('m-other', 'Else?');
  assert.deepEqual(merged(NONE, sidecar(there), sidecar(here, other)), [there, other]);
  assert.deepEqual(merged(sidecar(other), sidecar(other, there), sidecar(other, here)), [other, there]);
});

test('what either side did to that comment since is kept, once', () => {
  const [here, there] = [comment('m-local1', 'Why?'), comment('m-k111', 'Why?', T(5))];
  assert.deepEqual(told(merged(NONE, sidecar(there), sidecar(said(here, 'e-here', 'Because.')))), [['m-k111', 'open', 'Why?', 'Because.']]);
  assert.deepEqual(told(merged(NONE, sidecar(said(there, 'e-there', 'Because.', T(6))), sidecar(said(here, 'e-here', 'Because.')))), [['m-k111', 'open', 'Why?', 'Because.']]);
  assert.deepEqual(told(merged(NONE, sidecar(said(there, 'e-there', 'No.')), sidecar(said(here, 'e-here', 'Yes.')))), [['m-k111', 'open', 'Why?', 'No.', 'Yes.']]);
  assert.deepEqual(told(merged(NONE, sidecar(there), sidecar(transition(here, 'resolved', 'author', T(2))))), [['m-k111', 'resolved', 'Why?']]);
});

test('a reply or a change of state that ran in both places counts once', () => {
  const m = comment('m-one1', 'Why?');
  const [s, o] = [[T(6), 'e-there'], [T(1), 'e-here']].map(([at, id]) => transition(said(m, id, 'Because.', at), 'resolved', 'author', at));
  assert.deepEqual(merged(sidecar(m), sidecar(s), sidecar(o)), [s]);
  assert.deepEqual(told(merged(sidecar(m), sidecar(s), sidecar(said(o, 'e-more', 'Because.')))), [['m-one1', 'resolved', 'Why?', 'Because.', 'Because.']], 'said twice here, once there');
  const once = said(m, 'e-first', 'Because.');
  assert.deepEqual(told(merged(sidecar(once), sidecar(said(once, 'e-there', 'Oh.')), sidecar(said(once, 'e-here', 'Because.')))), [['m-one1', 'open', 'Why?', 'Because.', 'Oh.', 'Because.']], 'the same words as an old reply are a new one');
});

test('comments that are not the same one both stay', () => {
  const here = comment('m-local1', 'Why?');
  const others = [comment('m-k111', 'Who?'), { ...comment('m-k111', 'Why?'), anchor: { ...here.anchor, pIdx: 3 } }, { ...comment('m-k111', 'Why?'), created: { who: 'librarian' as const, at: T(0) } }];
  for (const there of others) assert.equal(merged(NONE, sidecar(there), sidecar(here))!.length, 2);
  assert.equal(merged(NONE, sidecar(comment('m-k111', 'Why?')), sidecar(here, comment('m-local2', 'Why?')))!.length, 2, 'one there answers for one here');
  const old = comment('m-old1', 'Why?');
  assert.equal(merged(sidecar(old), sidecar(old), sidecar(old, here))!.length, 2, 'the same words said again later are a new comment');
});

test('a file that is not a marks sidecar merges as any JSON does', () => {
  const bad = [{ version: 1 }, { version: 1, a: 1 }, { version: 1, b: 2 }].map((v) => JSON.stringify(v));
  assert.equal(mergeJsonText(bad[0], bad[1], bad[2], { prepare: joinRepeats })!.text, '{"version":1,"a":1,"b":2}');
});

// Rule: an answered suggestion keeps the words it was answered with, and words the writer had
// not seen then wait in a suggestion of their own, whichever side of the merge the answer is on.
const asked = (card: string): Mark => ({ ...newMark({ id: 'm-merge-1', kind: 'substitution', anchor: { exact: 'Two is now.', prefix: '', suffix: '\nEnd.', pIdx: 0, off: 0, commit: null }, proposed: card, who: 'author', at: T(0) }), swap: { page: ['<p>Two is now.</p>'], card: [`<p>${card}</p>`] } });
const answers = (base: Mark, server: Mark, offline: Mark): Mark[] => {
  const r = mergeJsonText(sidecar(base), sidecar(server), sidecar(offline), { prepare: (sides) => settleAnswers(joinRepeats(sides), { head: null, at: T(9) }) });
  assert.ok(r !== null, 'an answer never refuses the file');
  assert.ok(validateHoardMarksV1(JSON.parse(r.text)), r.text);
  return JSON.parse(r.text).marks;
};

test('what the device typed after its suggestion was answered becomes one of its own, with the whole paragraph', () => {
  const [old, more] = [asked('Two is it.'), asked('Two is it. Yes.')];
  for (const state of ['accepted', 'rejected'] as const) {
    const done = transition(old, state, 'author', T(2));
    for (const [server, offline] of [[more, done], [done, more]]) {
      const [first, later, ...rest] = answers(old, server, offline);
      assert.deepEqual([first.state, first.swap, first.history, rest], [state, old.swap, done.history, []]);
      assert.deepEqual([later.state, later.proposed, later.swap], ['open', 'Two is it. Yes.', more.swap]);
      assert.deepEqual(heldMarks(Buffer.from(sidecar(first, later)), [old.id]).map((m) => m.id), [old.id, later.id], 'the device that typed them has both');
    }
    const elsewhere = { ...old, anchor: { ...old.anchor, pIdx: 4, exact: 'Two was then.' }, swap: { ...old.swap!, page: ['<p>Two was then.</p>'] } };
    assert.equal(answers(old, elsewhere, done).length, 1, 'only the paragraph on the page changed: the writer has answered these words');
  }
});

test('a suggestion accepted on both sides keeps the words the writer had seen', () => {
  const mark = asked('Two is it.');
  const [here, there] = [mark, asked('Two is it. Yes.')].map((m) => transition(m, 'accepted', 'author', T(2)));
  for (const [server, offline] of [[there, here], [here, there]]) assert.deepEqual(answers(mark, server, offline).map((m) => [m.state, m.proposed]), [['accepted', 'Two is it.']]);
});

test('whatever was done to a mark on both sides, there is one state: accepted, then rejected, then open', () => {
  const old = asked('Two is it.');
  const walk = (from: Mark, ...to: Mark['state'][]) => to.reduce((m, state, i) => transition(m, state, 'author', T(2 + i)), from);
  const [yes, no] = [walk(old, 'accepted'), walk(old, 'rejected')];
  const cases: Array<[Mark, Mark, Mark, string]> = [
    [old, yes, no, 'accepted'],
    [yes, walk(yes, 'open'), walk(yes, 'open', 'rejected'), 'rejected'],
    [no, walk(no, 'open'), walk(no, 'open', 'accepted'), 'accepted'],
    [yes, walk(yes, 'open', 'flagged'), walk(yes, 'open'), 'flagged'],
    [yes, walk(yes, 'open', 'accepted'), walk(yes, 'open', 'rejected'), 'accepted'],
  ];
  for (const [base, a, b, state] of cases) for (const [server, offline] of [[a, b], [b, a]]) assert.deepEqual(answers(base, server, offline).map((m) => [m.state, m.history.at(-1)!.state]), [[state, state]]);
  const resolved = transition(comment('m-one1', 'Why?'), 'resolved', 'author', T(1));
  assert.equal(answers(resolved, transition(resolved, 'open', 'author', T(2)), said(resolved, 'e-more', 'So.'))[0].state, 'open');
});

test('a suggestion opened again on one device opens on the other, whatever was said about it there', () => {
  for (const state of ['accepted', 'rejected'] as const) {
    const done = transition(asked('Two is it.'), state, 'author', T(1));
    const again = transition(done, 'open', 'author', T(2));
    for (const [server, offline] of [[again, said(done, 'e-more', 'Yes.')], [said(done, 'e-more', 'Yes.'), again]]) {
      const [mark, ...more] = answers(done, server, offline);
      assert.deepEqual([mark.state, mark.thread.at(-1)?.body, mark.history, more], ['open', 'Yes.', again.history, []]);
    }
  }
});
