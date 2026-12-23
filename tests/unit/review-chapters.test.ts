// Rules for the Accept and Reject of a chapter's suggestions, over a stub of the host:
// - Accept-Once: however often Accept is pressed, the change is made once, and a card
//   whose change is on the page can always be closed;
// - Only-What-Differs: the words a suggestion leaves alone are not rewritten;
// - Refusal-Keeps-The-Card: when the page is not changed the card stays open and the
//   section says why and what to do;
// - Home-File: a decision goes to the marks file the suggestion is in, wherever its words are.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mark } from '../../src/generated/hoard-marks-v1.js';
import { anchorAt, anchorPoint } from '../../src/hoard/marks/anchor.ts';
import { newMark, transition } from '../../src/hoard/marks/model.ts';
import type { CardAction, MarksExtension } from '../../src/hoard/marks/window.ts';
import { narrow, reviewChapters } from '../../src/hoard/review/chapters.ts';

const at = '2026-10-15T21:00:00.000Z';
const LINE = 'The tide came in at dusk, and Mara counted the boats.';

const suggestion = (kind: 'substitution' | 'insertion' | 'deletion', proposed?: string, off = 0, len = LINE.length) => newMark({
  id: 'm-1', kind, proposed, who: 'author', at,
  anchor: kind === 'insertion' ? anchorPoint([LINE], { pIdx: 0, off }) : anchorAt([LINE], { pIdx: 0, off, len }),
});

function setup(mark: Mark, o: { home?: string; words?: string; refuse?: NeoReplaceRefusal; failState?: number } = {}) {
  const home = o.home ?? 'c1';
  const page: Record<string, string[]> = { c1: [LINE] };
  const held: Record<string, Mark[]> = { [home]: [mark] };
  const said = { warn: '', tell: '' };
  const sent: { channel: string; payload: Record<string, unknown> }[] = [];
  const edits: string[] = [];
  let [failures, relisted] = [o.failState ?? 0, 0];
  let extension: MarksExtension = {};
  const neo = {
    chapter: (chId: string) => (page[chId] ? { paragraphs: page[chId] } : null),
    replace: async (place: NeoPlace, expected: string, text: string) => {
      if (o.refuse) return { ok: false, reason: o.refuse };
      const was = page[place.chId][place.pIdx];
      assert.equal(was.slice(place.off, place.off + place.len), expected);
      page[place.chId][place.pIdx] = was.slice(0, place.off) + text + was.slice(place.off + place.len);
      edits.push(`${place.chId}: ${expected} > ${text}`);
      return { ok: true };
    },
    invoke: async (channel: string, payload: unknown) => {
      const p = payload as { markId: string; state: 'accepted' | 'rejected'; chId: string };
      sent.push({ channel, payload: { ...p } });
      if (failures > 0) { failures -= 1; throw new Error('the disk is full'); }
      return { marks: held[p.chId].map((m) => (m.id === p.markId ? transition(m, p.state, 'author', at) : m)) };
    },
  };
  reviewChapters(neo as never, {
    where: () => ({ bookId: 'book-fox-1', chId: 'c1', pIdx: 0, off: 0, len: 0 }),
    marksOf: (chId: string) => held[chId] ?? [],
    placeOf: () => (o.words ? { chId: o.words, pIdx: 0, off: 0, len: 0 } : null),
    settle: (chId: string, answer: { marks: Mark[] }) => { held[chId] = answer.marks; },
    relist: async () => { relisted += 1; },
    tell: (text: string) => { said.tell = text; },
    warn: (text: string) => { said.warn = text; },
    extend: (x: MarksExtension) => { extension = x; },
  });
  const actions = () => extension.cardActions!(held[home][0], home) as CardAction[];
  const press = async (name: string) => {
    const action = actions().find((a) => a.label === name);
    assert.ok(action, `no ${name} among ${actions().map((a) => a.label).join(', ')}`);
    await action.run();
  };
  return { page, held, said, sent, edits, press, labels: () => actions().map((a) => a.label), relisted: () => relisted, state: () => held[home][0].state };
}

test('a waiting suggestion offers Accept and Reject; a comment and a settled suggestion offer neither', async () => {
  const s = setup(suggestion('deletion'));
  assert.deepEqual(s.labels(), ['Accept', 'Reject']);
  await s.press('Reject');
  assert.deepEqual([s.state(), s.labels(), s.page.c1, s.edits], ['rejected', [], [LINE], []]);
  assert.match(s.said.tell, /rejected/);
  assert.deepEqual(setup(newMark({ id: 'm-1', kind: 'comment', body: 'Hm.', anchor: anchorAt([LINE], { pIdx: 0, off: 0, len: 3 }), who: 'author', at })).labels(), []);
});

test('Only-What-Differs: accepting each kind changes the page as asked and rewrites only the words that differ', async () => {
  const cases: [Mark, string, string][] = [
    [suggestion('substitution', LINE.replace('dusk', 'dawn')), LINE.replace('dusk', 'dawn'), 'c1: usk > awn'],
    [suggestion('insertion', ' She slept.', LINE.length), `${LINE} She slept.`, 'c1:  >  She slept.'],
    [suggestion('deletion'), '', `c1: ${LINE} > `],
  ];
  for (const [mark, after, edit] of cases) {
    const s = setup(mark);
    await s.press('Accept');
    assert.deepEqual([s.page.c1, s.edits, s.state(), s.said.warn], [[after], [edit], 'accepted', ''], mark.kind);
  }
});

test('Only-What-Differs: the narrowed change makes the same text and never cuts a character in half', () => {
  const words = ['', 'a', 'aa', 'aba', 'a b', '\u{1F98A}', '\u{1F98B}', '\u{1F98A}\u{1F98B}', 'x\u{1F98A}y', 'x\u{1F98B}y'];
  for (const [before, after] of words.flatMap((a) => words.map((b) => [a, b]))) {
    const n = narrow(7, before, after);
    const from = n.off - 7;
    assert.equal(before.slice(from, from + n.before.length), n.before);
    assert.equal(before.slice(0, from) + n.after + before.slice(from + n.before.length), after);
    for (const part of [n.before, n.after]) assert.ok(part.isWellFormed(), JSON.stringify([before, after, part]));
  }
  assert.deepEqual(narrow(0, 'x\u{1F98A}y', 'x\u{1F98B}y'), { off: 1, before: '\u{1F98A}', after: '\u{1F98B}' });
});

test('Accept-Once: when the card could not be closed, Accept again closes it and changes nothing more', async () => {
  const s = setup(suggestion('insertion', ' She slept.', LINE.length), { failState: 2 });
  await s.press('Accept');
  assert.match(s.said.warn, /on the page.*disk is full.*Accept it again/);
  assert.equal(s.relisted(), 1);
  await s.press('Accept');
  await s.press('Accept');
  assert.deepEqual([s.page.c1, s.edits.length, s.state(), s.said.warn], [[`${LINE} She slept.`], 1, 'accepted', '']);
});

test('Refusal-Keeps-The-Card: a change the page does not take leaves the card open and says why', async () => {
  const refusals: [NeoReplaceRefusal, RegExp][] = [
    ['busy', /being typed/], ['hidden', /not showing/], ['missing', /not on the page/], ['stale', /changed meanwhile/], ['blocked', /cannot be typed in/],
  ];
  for (const [refuse, says] of refusals) {
    const s = setup(suggestion('deletion'), { refuse });
    await s.press('Accept');
    assert.match(s.said.warn, says);
    assert.deepEqual([s.sent, s.state()], [[], 'open'], refuse);
  }
  const twoLines = setup(suggestion('substitution', 'One.\nTwo.'));
  await twoLines.press('Accept');
  assert.match(twoLines.said.warn, /copy them from the card/);
  assert.equal(twoLines.state(), 'open');
});

test('Refusal-Keeps-The-Card: words that are gone from the page are said to be gone, with the way out', async () => {
  const s = setup(suggestion('deletion'));
  s.page.c1[0] = 'Something else.';
  await s.press('Accept');
  assert.match(s.said.warn, /no longer on the page.*Copy.*reject it/);
  assert.deepEqual([s.page.c1, s.sent, s.state()], [['Something else.'], [], 'open']);
});

test('Home-File: a suggestion of a chapter that is gone is made where its words are now and closed in its own file', async () => {
  const s = setup(suggestion('substitution', LINE.replace('dusk', 'dawn')), { home: 'c9', words: 'c1' });
  await s.press('Accept');
  assert.deepEqual(s.page.c1, [LINE.replace('dusk', 'dawn')]);
  assert.deepEqual(s.sent.map((x) => x.payload), [{ bookId: 'book-fox-1', chId: 'c9', markId: 'm-1', state: 'accepted' }]);
});

test('Home-File: with its words nowhere in the book it cannot be accepted, and can be rejected', async () => {
  const s = setup(suggestion('deletion'), { home: 'c9' });
  await s.press('Accept');
  assert.match(s.said.warn, /no longer on the page/);
  await s.press('Reject');
  assert.deepEqual([s.state(), s.sent[0].payload.chId, s.page.c1], ['rejected', 'c9', [LINE]]);
});
