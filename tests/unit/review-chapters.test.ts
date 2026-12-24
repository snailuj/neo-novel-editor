// Rules for the Accept and Reject of a chapter's suggestions, over a stub of the host:
// - Accept-Once: however often Accept is pressed, the change is made once, and a card
//   whose change is on the page can always be closed;
// - Only-What-Differs: the words a suggestion leaves alone are not rewritten;
// - Card-Follows-The-Page: an accepted change that an undo takes out of the page opens its
//   card again, and a redo that puts it back closes it;
// - Answers-What-Was-Shown: an answer is for the words the card showed, and other words that
//   came since stay open, with nothing of the change left on the page;
// - Refusal-Keeps-The-Card: when the page is not changed the card stays open and the
//   section says why and what to do;
// - Home-File: a decision goes to the marks file the suggestion is in, wherever its words are.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mark, MarkState } from '../../src/generated/hoard-marks-v1.js';
import { anchorAt, anchorPoint } from '../../src/hoard/marks/anchor.ts';
import { asksSame, newMark, transition, type Asked } from '../../src/hoard/marks/model.ts';
import type { CardAction, MarksExtension } from '../../src/hoard/marks/window.ts';
import { narrow, reviewChapters, runs } from '../../src/hoard/review/chapters.ts';

const at = '2026-10-15T21:00:00.000Z';
const LINE = 'The tide came in at dusk, and Mara counted the boats.';

const suggestion = (kind: 'substitution' | 'insertion' | 'deletion', proposed?: string, off = 0, len = LINE.length) => newMark({
  id: 'm-1', kind, proposed, who: 'author', at,
  anchor: kind === 'insertion' ? anchorPoint([LINE], { pIdx: 0, off }) : anchorAt([LINE], { pIdx: 0, off, len }),
});

interface Setup { home?: string; words?: string; refuse?: NeoReplaceRefusal; refuseAt?: number; failState?: number; page?: string[] }

function setup(mark: Mark, o: Setup = {}) {
  const home = o.home ?? 'c1';
  const page: Record<string, string[]> = { c1: [...(o.page ?? [LINE])] };
  // the marks files, and what the window last read of them
  const files: Record<string, Mark[]> = { [home]: [mark] };
  let held = structuredClone(files);
  const said = { warn: '', tell: '' };
  const sent: { channel: string; payload: Record<string, unknown> }[] = [];
  const edits: string[] = [];
  let [failures, relisted, calls] = [o.failState ?? 0, 0, 0];
  let extension: MarksExtension = {};
  let duringState = () => {};
  let gate: Promise<void> = Promise.resolve();
  const listeners = new Map<string, () => unknown>();

  // the editor's undo: the page before each edit, newest last
  const [undos, redos]: [string[], string[]] = [[], []];
  let heard: (way: 'undo' | 'redo') => void = () => {};
  const step = (way: 'undo' | 'redo') => {
    const [from, to] = way === 'undo' ? [undos, redos] : [redos, undos];
    const was = from.pop();
    if (was === undefined) return;
    to.push(JSON.stringify(page));
    for (const chId of Object.keys(page)) delete page[chId];
    Object.assign(page, JSON.parse(was));
    heard(way);
  };
  const settled = () => new Promise((resolve) => { setTimeout(resolve, 5); });

  const neo = {
    chapter: (chId: string) => (page[chId] ? { paragraphs: page[chId] } : null),
    book: () => ({ id: 'book-fox-1', chapterOrder: Object.keys(page) }),
    on: (event: string, fn: () => unknown) => { listeners.set(event, fn); return () => {}; },
    replace: async (place: NeoPlace, expected: string, text: string) => {
      calls += 1;
      if (o.refuse && calls === (o.refuseAt ?? 1)) return { ok: false, reason: o.refuse };
      const was = page[place.chId][place.pIdx];
      assert.equal(was.slice(place.off, place.off + place.len), expected);
      undos.push(JSON.stringify(page));
      page[place.chId][place.pIdx] = was.slice(0, place.off) + text + was.slice(place.off + place.len);
      edits.push(`${place.chId}: ${expected} > ${text}`);
      return { ok: true };
    },
    invoke: async (channel: string, payload: unknown) => {
      const p = payload as { markId: string; state: MarkState; chId: string; shown?: Asked };
      sent.push({ channel, payload: { ...p } });
      if (failures > 0) { failures -= 1; throw new Error('the disk is full'); }
      await gate;
      duringState();
      const now = files[p.chId].find((m) => m.id === p.markId)!;
      if (p.shown && !asksSame(now, p.shown)) return { marks: structuredClone(files[p.chId]), changed: true };
      files[p.chId] = files[p.chId].map((m) => (m === now ? transition(m, p.state, 'author', at) : m));
      return { marks: structuredClone(files[p.chId]) };
    },
  };
  reviewChapters(neo as never, {
    where: () => ({ bookId: 'book-fox-1', chId: 'c1', pIdx: 0, off: 0, len: 0 }),
    marksOf: (chId: string) => held[chId] ?? [],
    placeOf: () => (o.words ? { chId: o.words, pIdx: 0, off: 0, len: 0 } : null),
    settle: (chId: string, answer: { marks: Mark[] }) => { held[chId] = answer.marks; },
    look: async () => { held = structuredClone(files); },
    relist: async () => { relisted += 1; },
    tell: (text: string) => { said.tell = text; },
    warn: (text: string) => { said.warn = text; },
    extend: (x: MarksExtension) => { extension = x; },
  }, { heard: (fn) => { heard = fn; }, again: (way) => { setTimeout(() => step(way), 0); } });
  const actions = () => extension.cardActions!(held[home][0], home) as CardAction[];
  const button = (name: string) => {
    const action = actions().find((a) => a.label === name);
    assert.ok(action, `no ${name} among ${actions().map((a) => a.label).join(', ')}`);
    return action.run;
  };
  return {
    page, files, said, sent, edits, button,
    press: (name: string) => button(name)(),
    labels: () => actions().map((a) => a.label),
    relisted: () => relisted,
    state: () => files[home][0].state,
    write: (chId: string, pIdx: number, text: string) => { undos.push(JSON.stringify(page)); page[chId][pIdx] = text; },
    undo: async () => { step('undo'); await settled(); },
    redo: async () => { step('redo'); await settled(); },
    /** Keeps answers waiting until what it returns is called. */
    hold: () => { let open = () => {}; gate = new Promise((resolve) => { open = resolve; }); return open; },
    fail: (n: number) => { failures = n; },
    /** Another device's words come into the marks file: now, or while the next answer is on its way to it. */
    grows: (proposed: string, when: 'now' | 'meanwhile' = 'now') => {
      const grow = () => { files[home][0] = { ...files[home][0], proposed }; duringState = () => {}; };
      if (when === 'now') grow(); else duringState = grow;
    },
    heard: async (event: string) => { await listeners.get(event)!(); await settled(); },
  };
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

test('Only-What-Differs: a change in several places leaves the words between them alone, and joins up to the same text', () => {
  assert.deepEqual(runs('The big boat was slow.', 'The small boat was quick.').map((r) => r.off), [4, 17]);
  const words = ['a', 'b', ' ', '  ', 'boat', 'boats', '\u{1F98A}', '.'];
  let seed = 7;
  const random = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const line = () => Array.from({ length: random(9) }, () => words[random(words.length)]).join('');
  for (let i = 0; i < 2000; i += 1) {
    const [before, after] = [line(), line()];
    let text = before;
    for (const run of runs(before, after).reverse()) {
      assert.equal(text.slice(run.off, run.off + run.before.length), run.before);
      text = text.slice(0, run.off) + run.after + text.slice(run.off + run.before.length);
    }
    assert.equal(text, after);
  }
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

test('Refusal-Keeps-The-Card: a change of which only a part was taken is taken off the page again', async () => {
  const both = LINE.replace('tide', 'fog').replace('boats', 'sails');
  const s = setup(suggestion('substitution', both), { refuse: 'busy', refuseAt: 2 });
  await s.press('Accept');
  assert.equal(s.edits.length, 2);
  assert.match(s.said.warn, /being typed/);
  assert.deepEqual([s.page.c1, s.sent, s.state()], [[LINE], [], 'open']);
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
  assert.deepEqual(s.sent.map((x) => x.payload), [{ bookId: 'book-fox-1', chId: 'c9', markId: 'm-1', state: 'accepted', shown: { exact: LINE, proposed: LINE.replace('dusk', 'dawn') } }]);
});

test('Home-File: with its words nowhere in the book it cannot be accepted, and can be rejected', async () => {
  const s = setup(suggestion('deletion'), { home: 'c9' });
  await s.press('Accept');
  assert.match(s.said.warn, /no longer on the page/);
  await s.press('Reject');
  assert.deepEqual([s.state(), s.sent[0].payload.chId, s.page.c1], ['rejected', 'c9', [LINE]]);
});

const TWICE = LINE.replace('tide', 'fog').replace('boats', 'sails');

test('Card-Follows-The-Page: one undo takes the whole change out and opens the card; one redo puts it back and closes it', async () => {
  const cases: [string, Mark, string][] = [
    ['one part', suggestion('substitution', LINE.replace('dusk', 'dawn')), LINE.replace('dusk', 'dawn')],
    ['two parts', suggestion('substitution', TWICE), TWICE],
    ['words added', suggestion('insertion', ' She slept.', LINE.length), `${LINE} She slept.`],
    ['taken out', suggestion('deletion'), ''],
  ];
  for (const [name, mark, after] of cases) {
    const s = setup(mark);
    s.write('c1', 0, LINE); // something of the writer's own before it, which no undo of the change may touch
    await s.press('Accept');
    for (let round = 0; round < 2; round += 1) {
      assert.deepEqual([s.page.c1, s.state(), s.labels()], [[after], 'accepted', []], name);
      await s.undo();
      assert.deepEqual([s.page.c1, s.state(), s.labels(), s.said.warn], [[LINE], 'open', ['Accept', 'Reject'], ''], name);
      assert.match(s.said.tell, /undone/);
      await s.redo();
    }
    assert.deepEqual([s.page.c1, s.state()], [[after], 'accepted'], name);
    await s.undo();
    await s.press('Accept');
    assert.deepEqual([s.page.c1, s.state()], [[after], 'accepted'], `${name}, accepted again`);
  }
});

test('Card-Follows-The-Page: undoing the writer\'s own typing after an accept leaves the card closed', async () => {
  const s = setup(suggestion('insertion', ' She slept.', LINE.length), { page: [LINE, 'Another line.'] });
  await s.press('Accept');
  s.write('c1', 1, 'Another line, longer.');
  s.write('c1', 0, `${LINE} She slept. He did not.`);
  await s.undo();
  await s.undo();
  assert.deepEqual([s.page.c1, s.state(), s.sent.length], [[`${LINE} She slept.`, 'Another line.'], 'accepted', 1]);
  await s.undo();
  assert.deepEqual([s.page.c1[0], s.state()], [LINE, 'open']);
});

test('Card-Follows-The-Page: paragraphs that read the same are told apart by how many there are', async () => {
  const s = setup(suggestion('substitution', 'Yes.'), { page: [LINE, 'Yes.', LINE] });
  await s.press('Accept');
  assert.deepEqual([s.page.c1, s.state()], [['Yes.', 'Yes.', LINE], 'accepted']);
  await s.undo();
  assert.deepEqual([s.page.c1, s.state()], [[LINE, 'Yes.', LINE], 'open']);
});

test('Card-Follows-The-Page: undoing something bigger that takes the change out opens the card too, in its own file', async () => {
  const s = setup(suggestion('substitution', TWICE), { home: 'c9', words: 'c1' });
  await s.press('Accept');
  assert.equal(s.state(), 'accepted');
  s.page.c1 = ['Something else.'];
  s.page.c9 = [LINE];
  await s.heard('rendered');
  assert.deepEqual([s.state(), s.sent.at(-1)!.payload.chId], ['open', 'c9']);
});

test('Card-Follows-The-Page: an undo while the accept is being written still opens the card', async () => {
  const s = setup(suggestion('substitution', TWICE));
  const answer = s.hold();
  const accepting = s.press('Accept');
  while (s.sent.length === 0) await Promise.resolve();
  await s.undo();
  assert.deepEqual([s.page.c1, s.state()], [[LINE], 'open'], 'undone before the answer');
  answer();
  await accepting;
  await s.undo();
  assert.deepEqual([s.page.c1, s.state()], [[LINE], 'open']);
});

test('Card-Follows-The-Page: a card that cannot be opened again is said to be tried again, and is, when the book closes at the latest', async () => {
  const s = setup(suggestion('deletion'));
  await s.press('Accept');
  s.fail(1);
  await s.undo();
  assert.match(s.said.warn, /off the page.*disk is full.*tries again/);
  assert.equal(s.state(), 'accepted');
  await s.heard('book-close');
  assert.equal(s.state(), 'open');
});

test('Accept-Once: after a failure to close the card, an undo and Accept make the change again; a window opened since only closes it', async () => {
  const s = setup(suggestion('insertion', ' She slept.', LINE.length), { failState: 1 });
  await s.press('Accept');
  await s.undo();
  assert.deepEqual([s.page.c1, s.state()], [[LINE], 'open']);
  await s.press('Accept');
  assert.deepEqual([s.page.c1, s.state()], [[`${LINE} She slept.`], 'accepted']);

  const twice = setup(suggestion('substitution', TWICE), { failState: 1 });
  await twice.press('Accept');
  await twice.press('Accept');
  assert.deepEqual([twice.page.c1, twice.state()], [[TWICE], 'accepted']);
  await twice.undo();
  assert.deepEqual([twice.page.c1, twice.state()], [[LINE], 'open'], 'an undo is heard after the second try too');

  for (const home of ['c1', 'c9']) {
    const reopened = setup(suggestion('insertion', ' She slept.', LINE.length), { page: [`${LINE} She slept.`], home });
    await reopened.press('Accept');
    assert.deepEqual([reopened.page.c1, reopened.edits, reopened.state()], [[`${LINE} She slept.`], [], 'accepted'], home);
    assert.match(reopened.said.tell, /had this change already/);
  }
});

test('Card-Follows-The-Page: words the page had already, that the page from the other device then lacks, are asked for again', async () => {
  // Its own typing, whose save came back as a suggestion before the page was drawn anew without it.
  const typed = `${LINE} She slept.`;
  for (const [mark, before, after] of [
    [suggestion('insertion', ' She slept.', LINE.length), LINE, typed],
    [suggestion('substitution', TWICE), LINE, TWICE],
    [suggestion('deletion', undefined, 0, 4), LINE, LINE.slice(4)],
  ] as const) {
    const s = setup(mark, { page: [after] });
    await s.press('Accept');
    assert.deepEqual([s.page.c1, s.edits, s.state()], [[after], [], 'accepted'], mark.kind);
    await s.heard('rendered');
    assert.equal(s.state(), 'accepted', 'drawn with them still there');
    s.page.c1 = [before];
    await s.heard('rendered');
    assert.deepEqual([s.state(), s.labels()], ['open', ['Accept', 'Reject']], mark.kind);
  }
});

test('Answers-What-Was-Shown: words that came after the card was drawn are not answered with it', async () => {
  const more = `${LINE} And then they were gone.`;
  for (const when of ['now', 'meanwhile'] as const) {
    for (const name of ['Accept', 'Reject']) {
      const s = setup(suggestion('substitution', TWICE));
      const press = s.button(name);
      s.grows(more, when);
      await press();
      assert.deepEqual([s.page.c1, s.state(), s.files.c1[0].proposed], [[LINE], 'open', more], `${name} ${when}`);
      assert.match(s.said.warn, name === 'Accept' ? /other words.*not accepted.*Read it again/ : /other words.*not rejected.*Read it again/);
      await s.press(name);
      assert.deepEqual([s.page.c1, s.state(), s.said.warn], [[name === 'Accept' ? more : LINE], name === 'Accept' ? 'accepted' : 'rejected', ''], `${name} ${when}, read again`);
    }
  }
});

test('Answers-What-Was-Shown: a suggestion another device answered meanwhile is not answered again', async () => {
  const s = setup(suggestion('substitution', TWICE));
  const accept = s.button('Accept');
  s.files.c1[0] = transition(s.files.c1[0], 'rejected', 'author', at);
  await accept();
  assert.deepEqual([s.page.c1, s.state(), s.sent], [[LINE], 'rejected', []]);
  assert.match(s.said.tell, /rejected already/);
});

test('Refusal-Keeps-The-Card: a line that only reads the same elsewhere is left alone', async () => {
  const page = ['"Did you see them go?" she asked.', 'Yes.', 'He wrote it down.', '"And was it you who told them?"', 'Yes.', 'Nobody spoke after that.'];
  const mark = newMark({ id: 'm-1', kind: 'substitution', proposed: 'Yes, both.', who: 'author', at, anchor: anchorAt(page, { pIdx: 1, off: 0, len: 0 }) });
  const gone = page.filter((_, i) => i !== 1);
  const s = setup(mark, { page: gone });
  await s.press('Accept');
  assert.match(s.said.warn, /no longer on the page/);
  assert.deepEqual([s.page.c1, s.state()], [gone, 'open']);
});
