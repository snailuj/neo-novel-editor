// Rule: every suggestion of a save is in the sidecar once, whatever else was there stays, one
// that takes the place of others leaves a single open mark, and a sidecar that is not one is
// never written over. What one act of the writer left on both sides
// under two ids is there once after a merge.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateHoardMarksV1 } from '../../../src/generated/validators.cjs';
import type { Suggestion } from '../../../server/merge/html.ts';
import { mergeJsonText } from '../../../server/merge/json.ts';
import { addSuggestions, heldMarks, isMarksPath, joinRepeats, markedPathFor, marksPathFor, settleAnswers } from '../../../server/merge/marks.ts';
import type { Mark } from '../../../src/generated/hoard-marks-v1.js';
import { newMark, reply, transition } from '../../../src/hoard/marks/model.ts';

const anchor = { exact: '', prefix: 'One.', suffix: '', pIdx: 0, off: 4, commit: null };
const insert = (proposed: string, pIdx = 0, replaces: string[] = []): Suggestion => ({ kind: 'insertion', pIdx, anchor: { ...anchor, pIdx }, proposed, replaces });
const add = (to: Buffer | null, suggestions: Suggestion[], by = ctx, settled: string[] = []) => addSuggestions(to, { suggestions, settled, taken: [] }, by);
const ctx = { path: 'book-b1/chapters/c1.html', id: 's1', device: 'laptop', head: 'b'.repeat(40), at: '2026-12-24T10:00:00.000Z' };
const ids = (r: { bytes: Buffer } | null) => JSON.parse(r!.bytes.toString()).marks.map((m: { id: string }) => m.id);

test('a chapter, a wiki page and a sources page each name their sidecar, and other files have none', () => {
  const pairs = { 'book-x1/chapters/ch-2.html': '.neo/book-x1/chapters/ch-2.json', 'wiki/places/Harbour.html': '.neo/marks/wiki/places/Harbour.html.json', 'sources/talk.html': '.neo/marks/sources/talk.html.json' };
  for (const [p, marks] of Object.entries(pairs)) { assert.equal(marksPathFor(p), marks); assert.ok(isMarksPath(marks)); }
  for (const p of ['book-x1/notes.html', 'book-x1/chapters/deep/ch.html', 'wiki/page.json']) assert.equal(marksPathFor(p), null);
  for (const p of ['book-x1/book.json', '.neo/wiki.json', '.neo/sync-report.json']) assert.equal(isMarksPath(p), false);
});

test('suggestions become open marks of the author, and the same words proposed twice are two', () => {
  const r = add(null, [insert(' * * *'), insert(' * * *'), { kind: 'deletion', pIdx: 0, anchor: { ...anchor, exact: 'One.', prefix: '', off: 0 }, replaces: [] }]);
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
  const deleted: Suggestion = { kind: 'deletion', pIdx: 0, anchor: { ...anchor, exact: 'One.', prefix: '', off: 0 }, replaces: [first] };
  assert.equal('proposed' in JSON.parse(add(said, [deleted], { ...ctx, id: 's2' })!.bytes.toString()).marks[0], false);
});

test('the marks a device has are those that wait and those accepted, for their words may be on their way to the page', () => {
  const two = add(null, [insert(' Two.'), insert(' Three.')])!;
  const data = JSON.parse(two.bytes.toString());
  data.marks[0] = transition(data.marks[0], 'accepted', 'author', ctx.at);
  assert.deepEqual(heldMarks(Buffer.from(JSON.stringify(data)), [...two.ids, 'm-none']).map((m) => m.id), two.ids);
  data.marks[0] = { ...data.marks[0], state: 'rejected' };
  assert.deepEqual(heldMarks(Buffer.from(JSON.stringify(data)), two.ids).map((m) => m.id), [two.ids[1]]);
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
const para = (...list: string[]) => Buffer.from(list.map((p) => `<p>${p}</p>`).join(''));
const asked = (id: string, proposed: string, exact = ''): Mark => newMark({ id, kind: exact ? 'substitution' : 'insertion', anchor: { exact, prefix: exact ? '' : 'Two is now.', suffix: '\nEnd.', pIdx: 0, off: exact ? 0 : 11, commit: null }, proposed, who: 'author', at: T(0) });
const answers = (page: Buffer | null, base: Mark, server: Mark, offline: Mark): Mark[] => {
  const r = mergeJsonText(sidecar(base), sidecar(server), sidecar(offline), { prepare: (sides) => settleAnswers(joinRepeats(sides), page, { head: null, at: T(9) }) });
  assert.ok(r !== null, 'an answer never refuses the file');
  assert.ok(validateHoardMarksV1(JSON.parse(r.text)), r.text);
  return JSON.parse(r.text).marks;
};
const brief = (marks: Mark[]) => marks.map((m) => [m.state, m.proposed]);

test('words added to a suggestion after it was answered become one of their own', () => {
  const [old, more] = [asked('m-merge-1', ' q1'), asked('m-merge-1', ' q1 q2')];
  for (const state of ['accepted', 'rejected'] as const) {
    const done = transition(old, state, 'author', T(2));
    for (const [server, offline] of [[more, done], [done, more]]) {
      const pages = state === 'accepted' ? [para('Two is now.', 'End.'), para('Two is now. q1', 'End.')] : [para('Two is now.', 'End.')];
      for (const page of pages) {
        const [first, later, ...rest] = answers(page, old, server, offline);
        assert.deepEqual([first.state, first.proposed, first.history], [state, ' q1', done.history]);
        assert.deepEqual([later.state, later.proposed, later.anchor.prefix, rest], ['open', ' q2', state === 'accepted' ? 'Two is now. q1' : 'Two is now.', []]);
        assert.deepEqual(heldMarks(Buffer.from(sidecar(first, later)), [old.id]).map((m) => m.id), state === 'accepted' ? [old.id, later.id] : [later.id], 'the device that typed them has both');
      }
    }
    assert.deepEqual(brief(answers(null, old, more, done)), [[state, ' q1'], ['open', ' q1 q2']], 'with no page to go by, all of them');
    assert.deepEqual(brief(answers(para('Two is now.', 'End.'), old, { ...more, proposed: ' q1' }, done)), [[state, ' q1']], 'nothing was added');
  }
  const whole = [asked('m-merge-1', 'Two is it.', 'Two is now.'), asked('m-merge-1', 'Two is it. q2', 'Two is now.')];
  const done = transition(whole[0], 'accepted', 'author', T(2));
  for (const page of [para('Two is now.', 'End.'), para('Two is it.', 'End.')]) assert.deepEqual(brief(answers(page, whole[0], whole[1], done)), [['accepted', 'Two is it.'], ['open', ' q2']]);
});

test('words typed inside a rewritten paragraph after it was accepted are asked for once, with the page there first or not', () => {
  const [old, taken, more] = ['Two was here.', 'So Two was here. Three and four.', 'So Two was here. Not three. Three and four.'];
  const mark = asked('m-merge-1', taken, old);
  const done = transition(mark, 'accepted', 'author', T(2));
  for (const line of [old, taken]) {
    assert.deepEqual(brief(answers(para(line, 'End.'), mark, { ...mark, proposed: more }, done)), [['accepted', taken], ['open', more]], line);
  }
});

test('words asked of another paragraph after the answer stay there, without those that were answered', () => {
  const mark = asked('m-merge-1', ' q1 q2');
  const page = [para('Two is now. q1 q2', 'The end of it all.'), para('Two is now.', 'The end of it all.')];
  const moved: Mark = { ...mark, kind: 'substitution', proposed: 'q1 q2 The very end of it all.', anchor: { exact: 'The end of it all.', prefix: 'Two is now. q1 q2\n', suffix: '', pIdx: 1, off: 0, commit: null } };
  for (const [i, state] of (['accepted', 'rejected'] as const).entries()) {
    const [first, later, ...rest] = answers(page[i], mark, moved, transition(mark, state, 'author', T(2)));
    assert.deepEqual([first.state, first.proposed, rest], [state, ' q1 q2', []]);
    assert.deepEqual([later.anchor.pIdx, later.anchor.exact, later.proposed], [1, 'The end of it all.', 'The very end of it all.'], state);
  }
});

test('an ask whose other words the page has by now leaves nothing to ask for', () => {
  const mark = asked('m-merge-1', ' q1');
  const done = transition(mark, 'accepted', 'author', T(2));
  assert.deepEqual(brief(answers(para('Two is now. q1 q2', 'End.'), mark, { ...mark, proposed: ' q1 q2' }, done)), [['accepted', ' q1']]);
});

test('a suggestion accepted on a device keeps the words it had there, though the server closed it with fewer', () => {
  const mark = asked('m-merge-1', ' q1 q2');
  const [here, there] = [mark, { ...mark, proposed: ' q1' }].map((m) => transition(m, 'accepted', 'author', T(2)));
  for (const [server, offline] of [[there, here], [here, there]]) assert.deepEqual(brief(answers(para('Two is now. q1 q2', 'End.'), mark, server, offline)), [['accepted', ' q1 q2']]);
});

test('of two answers to one suggestion accepted stands, and a comment opened again stays open', () => {
  const old = asked('m-merge-1', ' q1');
  const [yes, no] = (['accepted', 'rejected'] as const).map((state, i) => transition(old, state, 'author', T(2 + i)));
  for (const [server, offline] of [[yes, no], [no, yes]]) {
    const [m, ...rest] = answers(para('Two is now.', 'End.'), old, server, offline);
    assert.deepEqual([m.state, m.history.map((e) => e.state), rest], ['accepted', ['rejected', 'accepted'], []]);
  }
  const resolved = transition(comment('m-one1', 'Why?'), 'resolved', 'author', T(1));
  const again = transition(resolved, 'open', 'author', T(2));
  assert.equal(answers(null, resolved, again, said(resolved, 'e-more', 'So.'))[0].state, 'open');
});

test('a suggestion the page has the words of is closed as accepted', () => {
  const one = add(null, [insert(' Two.')])!;
  const r = addSuggestions(one.bytes, { suggestions: [], settled: [], taken: one.ids }, ctx)!;
  assert.deepEqual(states(r), [[one.ids[0], 'accepted']]);
});

test('an accept that was undone is not made again for the words, which leave the page after the mark says so', () => {
  const one = add(null, [insert(' Two.')])!;
  const data = JSON.parse(one.bytes.toString()) as { marks: Mark[] };
  data.marks[0] = transition(transition(data.marks[0], 'accepted', 'author', T(1)), 'open', 'author', T(2));
  const undone = Buffer.from(JSON.stringify(data));
  assert.equal(addSuggestions(undone, { suggestions: [], settled: [], taken: one.ids }, { ...ctx, id: 's2' })!.bytes, undone);
});

test('an accept that was undone on one device opens the suggestion on the other, whatever was said about it there', () => {
  const taken = transition(asked('m-merge-1', ' q1'), 'accepted', 'author', T(1));
  const undone = transition(taken, 'open', 'author', T(2));
  for (const [server, offline] of [[undone, said(taken, 'e-more', 'Yes.')], [said(taken, 'e-more', 'Yes.'), undone]]) {
    const [mark, ...more] = answers(para('Two is now.', 'End.'), taken, server, offline);
    assert.deepEqual([mark.state, mark.thread.at(-1)?.body, mark.history, more], ['open', 'Yes.', undone.history, []]);
  }
});

test('each page with a sidecar is found again from it', () => {
  for (const p of ['book-x1/chapters/ch-2.html', 'wiki/places/Harbour.html', 'sources/talk.html']) assert.equal(markedPathFor(marksPathFor(p)!), p);
  for (const p of ['.neo/wiki.json', '.neo/sync-report.json', 'book-x1/book.json']) assert.equal(markedPathFor(p), null);
});
