// Rules for the answers to a chapter's suggestions, over a stub of the host:
// - Only-What-Is-Shown: Accept replaces the paragraphs its card shows and nothing else, and
//   only while the page has them letter for letter; else the card stays open;
// - Page-Alone-Decides: what a card offers never depends on what this window did before, so
//   Close card is offered only over a page that reads as the card asks;
// - Says-What-A-Second-Press-Does: when the change is on the page and its card could not be
//   closed, the section says which button clears the card, and whether another would put the
//   words in twice;
// - Answers-What-Was-Shown: an answer is for the words the card showed, and other words that
//   came since stay open;
// - Always-Open-Again: an answered card can be opened again, which leaves the page alone,
//   and whatever the writer's undo did to the page the card then offers what fits it;
// - Refusal-Keeps-The-Card: when the page is not changed the card stays open and the
//   section says why and what to do;
// - Page-Before-Card: the page is in its file before its card is closed, and Close card says
//   which page the writer read, so one whose file reads otherwise keeps its card open;
// - Home-File: a decision goes to the marks file the suggestion is in, wherever its words are.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mark, MarkState } from '../../src/generated/hoard-marks-v1.js';
import { letters } from '../../src/hoard/html.ts';
import { anchorAt, anchorPoint } from '../../src/hoard/marks/anchor.ts';
import { asksSame, newMark, transition, type Asked } from '../../src/hoard/marks/model.ts';
import { pageLetters } from '../../src/hoard/marks/swap.ts';
import type { CardAction, MarksExtension } from '../../src/hoard/marks/window.ts';
import { reviewChapters } from '../../src/hoard/review/chapters.ts';

const at = '2026-10-15T21:00:00.000Z';
const PAGE = ['The tide came in at dusk, and Mara counted the boats.', 'Yes.', 'He wrote it down in the long book.', 'Yes.', 'Nobody spoke after that.'];
const p = (text: string) => `<p>${text}</p>`;
const without = (...gone: number[]) => PAGE.filter((_, i) => !gone.includes(i));

/** A card of a clash, made on PAGE: `count` of its paragraphs from pIdx on for `put`; with a count of 0 `put` goes in after pIdx. */
const swap = (pIdx: number, count: number, put: string[]): Mark => ({
  ...newMark({
    id: 'm-1', who: 'author', at,
    kind: count === 0 ? 'insertion' : put.length === 0 ? 'deletion' : 'substitution',
    anchor: count === 0 ? anchorPoint(PAGE, { pIdx, off: PAGE[pIdx].length }) : anchorAt(PAGE, { pIdx, off: 0, len: 0 }),
    proposed: put.length === 0 ? undefined : put.map(letters).join('\n'),
  }),
  swap: { page: PAGE.slice(pIdx, pIdx + count).map(p), card: put.map(p), ...(count === 0 ? { after: p(PAGE[pIdx]) } : {}) },
});
/** A suggestion of words inside a paragraph, as an import makes them. */
const words = (kind: 'substitution' | 'insertion' | 'deletion', proposed?: string) => newMark({
  id: 'm-1', kind, proposed, who: 'author', at,
  anchor: kind === 'insertion' ? anchorPoint(PAGE, { pIdx: 0, off: 24 }) : anchorAt(PAGE, { pIdx: 0, off: 20, len: 4 }),
});

interface Setup { home?: string; page?: string[]; caret?: number }

function setup(mark: Mark, o: Setup = {}) {
  const home = o.home ?? 'c1';
  let page: Record<string, string[]> = { c1: [...(o.page ?? PAGE)] };
  // the marks files, and what the window last read of them
  const files: Record<string, Mark[]> = { [home]: [mark] };
  let held = structuredClone(files);
  const said = { warn: '', tell: '' };
  const sent: Record<string, unknown>[] = [];
  let [edits, failures, relisted] = [0, 0, 0];
  let refuse: NeoReplaceRefusal | undefined;
  let duringState = () => {};
  // what the chapters' files hold, which is what the page shows once it is saved
  const filed = structuredClone(page);
  let [saveFails, unread] = [false, false];
  let extension: MarksExtension = {};
  const undos: string[] = [];

  const edit = (chId: string, change: (list: string[]) => string[]): NeoReplaceResult => {
    if (refuse) return { ok: false, reason: refuse };
    undos.push(JSON.stringify(page));
    page[chId] = change([...page[chId]]);
    edits += 1;
    return { ok: true };
  };
  const neo = {
    book: () => ({ id: 'book-fox-1', chapterOrder: Object.keys(page) }),
    paragraphHTML: (chId: string) => page[chId] ?? null,
    replace: async (place: NeoPlace, expected: string, text: string) => edit(place.chId, (list) => {
      assert.deepEqual(Object.keys(place).sort(), ['chId', 'len', 'off', 'pIdx'], 'the host takes a place and nothing more');
      const was = list[place.pIdx];
      assert.equal(was.slice(place.off, place.off + place.len), expected);
      return list.toSpliced(place.pIdx, 1, was.slice(0, place.off) + text + was.slice(place.off + place.len));
    }),
    replaceParagraphs: async ({ chId, pIdx, count }: NeoParagraphs, expected: string[], put: string[]) => edit(chId, (list) => {
      assert.deepEqual(list.slice(pIdx, pIdx + count), expected);
      return list.toSpliced(pIdx, count, ...put.map((html) => html.slice(3, -4)));
    }),
    saveChapter: async (chId: string) => {
      if (saveFails) throw new Error('the disk is full');
      filed[chId] = [...page[chId]];
    },
    invoke: async (channel: string, payload: unknown) => {
      const q = payload as { markId: string; state: MarkState; chId: string; shown?: Asked };
      assert.equal(channel, 'marks.state');
      sent.push({ ...q });
      if (q.state === 'accepted') assert.deepEqual(filed, page, 'the page is in its file first');
      if (failures > 0) { failures -= 1; throw new Error('the disk is full'); }
      duringState();
      const now = files[q.chId].find((m) => m.id === q.markId)!;
      if (q.shown && !asksSame(now, q.shown)) return { marks: structuredClone(files[q.chId]), changed: true };
      if (unread) return { marks: structuredClone(files[q.chId]), unread };
      files[q.chId] = files[q.chId].map((m) => (m === now ? transition(m, q.state, 'author', at) : m));
      return { marks: structuredClone(files[q.chId]) };
    },
  };
  reviewChapters(neo as never, {
    where: () => ({ bookId: 'book-fox-1', chId: 'c1', pIdx: o.caret ?? 0, off: 0, len: 0 }),
    marksOf: (chId: string) => held[chId] ?? [],
    textOf: (chId: string) => ({ paragraphs: () => (page[chId] ?? []).map(letters), letters: () => pageLetters(page[chId] ?? []) }),
    settle: (chId: string, answer: { marks: Mark[] }) => { held[chId] = answer.marks; },
    look: async () => { held = structuredClone(files); },
    relist: async () => { relisted += 1; },
    tell: (text: string) => { said.tell = text; },
    warn: (text: string) => { said.warn = text; },
    extend: (x: MarksExtension) => { extension = x; },
  });
  const actions = () => extension.cardActions!(held[home][0], home) as CardAction[];
  const button = (name: string) => {
    const action = actions().find((a) => a.label === name);
    assert.ok(action, `no ${name} among ${actions().map((a) => a.label).join(', ')}`);
    return action.run;
  };
  return {
    files, said, sent, button,
    press: (name: string) => button(name)(),
    labels: () => actions().map((a) => a.label),
    note: () => extension.cardNote!(held[home][0], home),
    page: () => page.c1,
    become: (list: string[]) => { page.c1 = [...list]; },
    edits: () => edits,
    relisted: () => relisted,
    state: () => files[home][0].state,
    undo: () => { page = JSON.parse(undos.pop()!); },
    fail: (n: number) => { failures = n; },
    cannotSave: (is: boolean) => { saveFails = is; },
    fileReadsOtherwise: (is: boolean) => { unread = is; },
    refuse: (reason?: NeoReplaceRefusal) => { refuse = reason; },
    /** Another device's words come into the marks file: now, or while the next answer is on its way to it. */
    grows: (mark: Mark, when: 'now' | 'meanwhile') => {
      const grow = () => { files[home][0] = mark; duringState = () => {}; };
      if (when === 'now') grow(); else duringState = grow;
    },
  };
}

test('what a card offers follows from its mark and the page', async () => {
  const rewrite = swap(2, 1, ['He wrote <i>nothing</i> down.']);
  const add = swap(2, 0, ['She waited.', 'He did not look up.']);
  const cases: [string, Mark, string[], string[], RegExp][] = [
    ['as shown', rewrite, PAGE, ['Accept', 'Reject'], /^$/],
    ['changed', rewrite, [...PAGE.slice(0, 2), 'He wrote it down.', ...PAGE.slice(3)], ['Add as new paragraph', 'Reject'], /paragraph this would replace has changed.*nothing will be replaced.*after the paragraph your caret is in/],
    ['gone', rewrite, without(2), ['Add as new paragraph', 'Reject'], /no longer there/],
    ['made already', rewrite, [...PAGE.slice(0, 2), 'He wrote nothing down.', ...PAGE.slice(3)], ['Close card'], /reads like this already/],
    ['to put in', add, PAGE, ['Accept', 'Reject'], /^$/],
    ['to put in after one that is gone', add, without(2), ['Add as new paragraphs', 'Reject'], /would go after has changed/],
    ['to delete', swap(2, 1, []), PAGE, ['Accept', 'Reject'], /^$/],
    ['to delete, gone', swap(2, 1, []), without(2), ['Reject'], /would delete has changed.*nothing will be deleted\.$/],
    ['two of them, one changed', swap(1, 2, ['x']), [...PAGE.slice(0, 2), 'y', ...PAGE.slice(3)], ['Add as new paragraph', 'Reject'], /paragraphs this would replace have changed or are/],
    ['words in a paragraph', words('deletion'), PAGE, ['Accept', 'Reject'], /^$/],
    ['a comment', newMark({ id: 'm-1', kind: 'comment', body: 'Hm.', anchor: anchorAt(PAGE, { pIdx: 0, off: 0, len: 3 }), who: 'author', at }), PAGE, [], /^$/],
  ];
  for (const [name, mark, page, labels, note] of cases) {
    const s = setup(mark, { page });
    assert.deepEqual(s.labels(), labels, name);
    assert.match(s.note(), note, name);
    for (const state of ['accepted', 'rejected'] as const) {
      if (mark.kind === 'comment') continue;
      const closed = setup(transition(mark, state, 'author', at), { page });
      assert.deepEqual([closed.labels(), closed.note()], [['Open again'], ''], `${name}, ${state}`);
    }
  }
});

test('Only-What-Is-Shown: Accept puts the card\'s paragraphs, formatting and all, in the place of those it shows', async () => {
  const cases: [Mark, string[]][] = [
    [swap(2, 1, ['He wrote <i>nothing</i> down.']), [...PAGE.slice(0, 2), 'He wrote <i>nothing</i> down.', ...PAGE.slice(3)]],
    [swap(0, 3, ['One.', 'Two.']), ['One.', 'Two.', ...PAGE.slice(3)]],
    [swap(2, 0, ['She waited.', 'He did not.']), [...PAGE.slice(0, 3), 'She waited.', 'He did not.', ...PAGE.slice(3)]],
    [swap(3, 1, []), without(3)],
    [words('substitution', 'dawn'), [PAGE[0].replace('dusk', 'dawn'), ...PAGE.slice(1)]],
    [words('insertion', ' sharp'), [PAGE[0].replace('dusk', 'dusk sharp'), ...PAGE.slice(1)]],
    [words('deletion'), [PAGE[0].replace('dusk', ''), ...PAGE.slice(1)]],
  ];
  for (const [mark, after] of cases) {
    const s = setup(mark);
    await s.press('Accept');
    assert.deepEqual([s.page(), s.state(), s.edits(), s.said.warn], [after, 'accepted', 1, ''], mark.kind);
    assert.match(s.said.tell, /Undo takes it off the page; Open again brings the card back/);
  }
});

test('Only-What-Is-Shown: a page that changed since the card was drawn is left alone, and the card stays open', async () => {
  const pages = { 'one letter': [...PAGE.slice(0, 1), 'Yes!', ...PAGE.slice(2)], gone: without(1), 'all gone': ['Something else.'] };
  for (const [name, page] of Object.entries(pages)) {
    const s = setup(swap(1, 1, ['Yes, both.']));
    const accept = s.button('Accept');
    s.become(page);
    await accept();
    assert.deepEqual([s.page(), s.state(), s.sent, s.edits()], [page, 'open', [], 0], name);
    assert.match(s.said.warn, /nothing was replaced/, name);
  }
});

test('Only-What-Is-Shown: Add puts the words in after the caret\'s paragraph, takes none out, and does nothing once the page fits the card again', async () => {
  const changed = [...PAGE.slice(0, 2), 'He wrote it down.', ...PAGE.slice(3)];
  const s = setup(swap(2, 1, ['He wrote nothing.', 'Nothing at all.']), { page: changed, caret: 2 });
  await s.press('Add as new paragraphs');
  assert.deepEqual([s.page(), s.state()], [[...changed.slice(0, 3), 'He wrote nothing.', 'Nothing at all.', ...changed.slice(3)], 'accepted']);

  const back = setup(swap(2, 1, ['He wrote nothing.']), { page: changed });
  const add = back.button('Add as new paragraph');
  back.become(PAGE);
  await add();
  assert.deepEqual([back.page(), back.state()], [PAGE, 'open']);
  assert.match(back.said.warn, /nothing was added/);

  const lost = setup(swap(2, 1, ['He wrote nothing.']), { page: changed, caret: 99 });
  await lost.press('Add as new paragraph');
  assert.match(lost.said.warn, /no caret.*put it in the paragraph/);
  assert.deepEqual([lost.page(), lost.state()], [changed, 'open']);
});

/** A mark, the page, the button that makes its change, what its card offers over the page that has the change, and where the caret is. */
const CHANGES: [Mark, string[], string, string[], number?][] = [
  [swap(1, 1, ['Yes, both.']), PAGE, 'Accept', ['Close card']],
  [swap(1, 0, ['She waited.']), PAGE, 'Accept', ['Close card']],
  [swap(1, 1, []), PAGE, 'Accept', ['Reject']],
  [swap(1, 1, ['Yes, both.']), without(1), 'Add as new paragraph', ['Close card']],
  [swap(1, 1, ['Yes, both.']), without(1), 'Add as new paragraph', ['Add as new paragraph', 'Reject'], 2],
  [words('insertion', ' sharp'), PAGE, 'Accept', ['Accept', 'Reject']],
  [words('substitution', 'dawn'), PAGE, 'Accept', ['Accept', 'Reject']],
];

test('Page-Alone-Decides: after a failed close, a card offers what it would in a window that had pressed nothing', async () => {
  const typed = (list: string[]) => list.map((t, i) => (i === 0 ? t : `${t} More.`));
  for (const [mark, page, name, offers, caret] of CHANGES) {
    for (const cannot of ['save', 'close'] as const) {
      const s = setup(mark, { page: [...page], caret });
      if (cannot === 'save') s.cannotSave(true); else s.fail(1);
      await s.press(name);
      s.cannotSave(false);
      assert.deepEqual([s.edits(), s.state(), s.labels()], [1, 'open', offers], `${mark.kind}, ${cannot}`);
      const has = s.page();
      // the change as it was made, typed on in, undone, and undone and then typed in
      for (const now of [has, typed(has), page, typed(page)]) {
        s.become(now);
        const other = setup(mark, { page: [...now], caret });
        assert.deepEqual([s.labels(), s.note()], [other.labels(), other.note()], `${mark.kind}, ${cannot}, ${now.join(' / ')}`);
      }
    }
  }
});

test('Page-Alone-Decides: a Close card drawn before the change went off the page closes nothing', async () => {
  for (const [mark, page, name, offers, caret] of CHANGES.filter(([, , , o]) => o[0] === 'Close card')) {
    const s = setup(mark, { page: [...page], caret });
    s.fail(1);
    await s.press(name);
    const close = s.button(offers[0]);
    s.become([...page]);
    await close();
    assert.deepEqual([s.state(), s.page(), s.edits()], ['open', page, 1]);
    assert.match(s.said.warn, /no longer on the page.*stays open/);
    await s.press(name);
    assert.deepEqual([s.state(), s.edits()], ['accepted', 2]);
  }
});

test('Says-What-A-Second-Press-Does: when the card could not be closed, the section names the button that clears it', async () => {
  for (const [mark, page, name, offers, caret] of CHANGES) {
    const s = setup(mark, { page: [...page], caret });
    s.fail(1);
    await s.press(name);
    const after = s.page();
    const clears = offers.at(-1)!;
    assert.match(s.said.warn, /^The change is on the page, but its card could not be closed: the disk is full\./);
    assert.match(s.said.warn, new RegExp(clears === 'Reject' ? 'While it is there, press Reject' : 'Press Close card'));
    assert.equal(s.relisted(), 1);
    // Said wherever the card's other button would do it, now or once the writer wrote on in the new words, which this finds out by pressing it.
    let twice = false;
    for (const now of [after, after.map((t) => (page.includes(t) ? t : `${t} More.`))]) {
      const next = setup(mark, { page: [...now], caret });
      if (['Close card', 'Reject'].includes(next.labels()[0])) continue;
      await next.press(next.labels()[0]);
      twice ||= next.edits() > 0;
    }
    assert.equal(/twice/.test(s.said.warn), twice, `${mark.kind}: ${s.said.warn}`);
    await s.press(clears);
    assert.deepEqual([s.page(), s.edits(), s.state(), s.said.warn], [after, 1, clears === 'Reject' ? 'rejected' : 'accepted', '']);
  }
});

test('Answers-What-Was-Shown: words that came after the card was drawn are not answered with it', async () => {
  const more = swap(2, 1, ['He wrote nothing down.', 'And then they were gone.']);
  const was = swap(2, 1, ['He wrote nothing down.']);
  for (const other of [more, { ...was, swap: { ...was.swap!, card: ['<p>He wrote <i>nothing</i> down.</p>'] } }]) {
    for (const name of ['Accept', 'Reject']) {
      const s = setup(was);
      const press = s.button(name);
      s.grows(other, 'now');
      await press();
      assert.deepEqual([s.page(), s.state(), s.files.c1[0].swap], [PAGE, 'open', other.swap], name);
      assert.match(s.said.warn, name === 'Accept' ? /other words.*not accepted.*Read it again/ : /other words.*not rejected.*Read it again/);
      await s.press(name);
      assert.deepEqual([s.state(), s.said.warn], [name === 'Accept' ? 'accepted' : 'rejected', ''], `${name}, read again`);

      const late = setup(was);
      const pressed = late.button(name);
      late.grows(other, 'meanwhile');
      await pressed();
      assert.deepEqual([late.state(), late.files.c1[0].swap], ['open', other.swap], `${name}, in the last moment`);
      assert.match(late.said.warn, name === 'Accept' ? /What it said before is on the page/ : /not rejected/);
    }
  }
});

test('Answers-What-Was-Shown: a suggestion another device answered or opened meanwhile is not answered again', async () => {
  const s = setup(swap(1, 1, ['No.']));
  const accept = s.button('Accept');
  s.files.c1[0] = transition(s.files.c1[0], 'rejected', 'author', at);
  await accept();
  assert.deepEqual([s.page(), s.state(), s.sent], [PAGE, 'rejected', []]);
  assert.match(s.said.tell, /rejected already/);
  const again = s.button('Open again');
  s.files.c1[0] = transition(s.files.c1[0], 'open', 'author', at);
  await again();
  assert.deepEqual([s.state(), s.sent], ['open', []]);
  assert.match(s.said.tell, /open already/);
});

test('Always-Open-Again: after an undo, a card opened again takes the change once more; without one it only closes', async () => {
  const s = setup(swap(1, 1, ['Yes, both.', 'All of them.']));
  for (let round = 0; round < 2; round += 1) {
    await s.press('Accept');
    assert.deepEqual([s.page().length, s.state(), s.labels()], [PAGE.length + 1, 'accepted', ['Open again']]);
    s.undo();
    assert.deepEqual([s.page(), s.state()], [PAGE, 'accepted'], 'nothing watches the undo');
    await s.press('Open again');
    assert.deepEqual([s.page(), s.state(), s.labels()], [PAGE, 'open', ['Accept', 'Reject']]);
    assert.match(s.said.tell, /open again; the page was not changed/);
  }
  await s.press('Accept');
  await s.press('Open again');
  assert.deepEqual(s.labels(), ['Close card'], 'its change is still on the page');
  await s.press('Close card');
  assert.deepEqual([s.page().length, s.state()], [PAGE.length + 1, 'accepted']);
  const no = setup(swap(1, 1, ['No.']));
  await no.press('Reject');
  assert.deepEqual([no.page(), no.state()], [PAGE, 'rejected']);
  no.fail(1);
  await no.press('Open again');
  assert.match(no.said.warn, /not opened again.*disk is full/);
  await no.press('Open again');
  assert.deepEqual([no.state(), no.labels(), no.page()], ['open', ['Accept', 'Reject'], PAGE]);
});

test('Refusal-Keeps-The-Card: a change the page does not take leaves the card open and says why', async () => {
  const refusals: [NeoReplaceRefusal, RegExp][] = [
    ['busy', /being typed/], ['hidden', /not showing/], ['missing', /not on the page/], ['stale', /changed meanwhile/], ['blocked', /cannot be typed in/],
  ];
  for (const [reason, says] of refusals) {
    for (const mark of [swap(1, 1, ['No.']), words('deletion')]) {
      const s = setup(mark);
      s.refuse(reason);
      await s.press('Accept');
      assert.match(s.said.warn, says);
      assert.deepEqual([s.sent, s.state(), s.labels()], [[], 'open', ['Accept', 'Reject']], reason);
      s.refuse();
      await s.press('Accept');
      assert.deepEqual([s.state(), s.edits()], ['accepted', 1]);
    }
  }
  const twoLines = setup(words('substitution', 'One.\nTwo.'));
  await twoLines.press('Accept');
  assert.match(twoLines.said.warn, /copy them from the card/);
  assert.equal(twoLines.state(), 'open');
});

test('Page-Before-Card: while the page cannot be saved its card stays open, and the section says to wait for the save', async () => {
  for (const [mark, page, name, offers, caret] of CHANGES) {
    const s = setup(mark, { page: [...page], caret });
    s.cannotSave(true);
    await s.press(name);
    assert.deepEqual([s.edits(), s.state(), s.sent, s.labels()], [1, 'open', [], offers]);
    assert.match(s.said.warn, /^The change is on the page, but the page could not be saved: the disk is full\. Its card stays open\./);
    assert.match(s.said.warn, new RegExp(`Once the page is saved,.* press ${offers.at(-1)}`));
    s.cannotSave(false);
    if (offers[0] !== 'Close card') continue;
    await s.press('Close card');
    assert.deepEqual([s.edits(), s.state()], [1, 'accepted']);
  }
});

test('Page-Before-Card: Close card names the page it was read on, and where that file reads otherwise the card stays open', async () => {
  const mark = swap(2, 1, ['He wrote nothing down.']);
  for (const home of ['c1', 'c9']) {
    const s = setup(mark, { home, page: [...PAGE.slice(0, 2), 'He wrote nothing down.', ...PAGE.slice(3)] });
    s.fileReadsOtherwise(true);
    await s.press('Close card');
    assert.deepEqual([s.sent[0].on, s.sent[0].chId, s.state(), s.labels(), s.edits()], ['c1', home, 'open', ['Close card'], 0]);
    assert.match(s.said.warn, /stays open.*Look at it again/);
    s.fileReadsOtherwise(false);
    await s.press('Close card');
    assert.deepEqual([s.state(), s.said.warn], ['accepted', '']);
  }
  for (const name of ['Accept', 'Reject']) {
    const s = setup(mark);
    await s.press(name);
    assert.equal('on' in s.sent[0], false, `${name} does not close a card for what the page reads`);
  }
});

test('Home-File: a suggestion of a chapter that is gone is made where its words are now and closed in its own file', async () => {
  const mark = swap(2, 1, ['He wrote nothing.']);
  const s = setup(mark, { home: 'c9' });
  await s.press('Accept');
  assert.equal(s.page()[2], 'He wrote nothing.');
  assert.deepEqual(s.sent, [{ bookId: 'book-fox-1', chId: 'c9', markId: 'm-1', state: 'accepted', shown: { exact: PAGE[2], proposed: 'He wrote nothing.', swap: mark.swap } }]);
  // a short line that reads the same is not its own
  const short = setup(swap(1, 1, ['No.']), { home: 'c9', page: ['Another chapter.', 'Yes.'] });
  assert.deepEqual(short.labels(), ['Add as new paragraph', 'Reject']);
  await short.press('Reject');
  assert.deepEqual([short.state(), short.sent[0].chId, short.page()], ['rejected', 'c9', ['Another chapter.', 'Yes.']]);
});
