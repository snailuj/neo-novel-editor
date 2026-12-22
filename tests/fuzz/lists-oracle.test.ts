// The oracle's rules for chapter lists and for words put back, on hand-made trees: each fault
// planted beside a clean twin.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classify, hiddenWords, listFaults, newLedger, note, settleLedger, type Files } from './lib/oracle.ts';
import { classOf, listViolations } from './lib/violations.ts';

const files = (of: Record<string, string>): Files => new Map(Object.entries(of).map(([p, text]) => [p, Buffer.from(text)]));
const book = (order: unknown) => JSON.stringify({ id: 'book-a', title: 'A', chapterOrder: order });
const CLEAN = { 'book-a/book.json': book(['c1', 'c2']), 'book-a/chapters/c1.html': '<p>x</p>', 'book-a/chapters/c2.html': '<p>y</p>', 'wiki/Harbour.html': '<p>z</p>' };
const lacking = (p: string) => files(Object.fromEntries(Object.entries(CLEAN).filter(([at]) => at !== p)));

test('every chapter file is listed once and every listed chapter has a file', () => {
  const faults = (over: Record<string, string>) => listFaults(files({ ...CLEAN, ...over })).map((f) => `${f.name} ${f.book} ${f.chapter}`);
  assert.deepEqual(faults({}), []);
  assert.deepEqual(faults({ 'book-a/book.json': book(['c1']) }), ['Unlisted-Chapter book-a c2']);
  assert.deepEqual(faults({ 'book-a/book.json': book(['c1', 'c2', 'c3']) }), ['Missing-Chapter book-a c3']);
  assert.deepEqual(faults({ 'book-a/book.json': book(['c1', 'c2', 'c1']) }), ['Chapter-Listed-Twice book-a c1']);
  assert.deepEqual(faults({ 'book-b/book.json': book([]), 'book-b/chapters/c1.html': '' }), ['Unlisted-Chapter book-b c1'], 'each book by its own list');
});

test('a book whose list cannot be read is a fault, a folder that is no book is not', () => {
  const names = (tree: Files) => listFaults(tree).map((f) => `${f.name} ${f.book}`);
  assert.deepEqual(names(lacking('book-a/book.json')), ['Unreadable-Book book-a'], 'chapters and no book.json');
  for (const text of ['{"id":', 'null', book(null), book(['c1', 7])]) {
    assert.deepEqual(names(files({ ...CLEAN, 'book-a/book.json': text })), ['Unreadable-Book book-a'], text);
  }
  assert.deepEqual(names(files({ ...CLEAN, '.neo/book-a/chapters/c9.json': '{}', '.neo/x/chapters/c9.html': '' })), [], 'the sidecars are no books');
});

test('a list fault is said when it starts, not at each settle, and again if it comes back', () => {
  const found = { violations: [] as string[], lists: new Set<string>() };
  const bad = files({ ...CLEAN, 'book-a/book.json': book(['c1']) });
  listViolations(found, 3, listFaults(bad));
  listViolations(found, 9, listFaults(bad));
  assert.deepEqual(found.violations, ['Unlisted-Chapter step 3: c2 of book-a has a file and is in no list']);
  assert.equal(classOf(found.violations[0]), 'Unlisted-Chapter');
  listViolations(found, 12, listFaults(files(CLEAN)));
  listViolations(found, 15, listFaults(bad));
  assert.equal(found.violations.length, 2);
});

const lost = (ledger: ReturnType<typeof newLedger>, text = '') => classify(ledger, files({ 'notes.md': text }), []).lost.map((l) => l.token);

test('a word put back is owed again, and taken out again it is not', () => {
  const ledger = newLedger();
  note(ledger, 'notes.md', null, 'wA1q wA2r', 'A');
  note(ledger, 'notes.md', 'wA1q wA2r', 'wA2r', 'A');
  assert.deepEqual(lost(ledger, 'wA2r'), []);
  note(ledger, 'notes.md', 'wA2r', 'wA2r wA1q', 'B');
  assert.deepEqual(lost(ledger, 'wA2r'), ['wA1q']);
  assert.deepEqual(lost(ledger, 'wA2r wA1q'), []);
  note(ledger, 'notes.md', 'wA2r wA1q', 'wA2r', 'B');
  assert.deepEqual(lost(ledger, 'wA2r'), []);
});

test('with two devices each taking a word out, one putting it back owes it only once all has settled', () => {
  const both = () => {
    const ledger = newLedger();
    note(ledger, 'notes.md', null, 'wA1q', 'A');
    for (const who of ['A', 'B']) note(ledger, 'notes.md', 'wA1q', '', who);
    return ledger;
  };
  const apart = both();
  note(apart, 'notes.md', '', 'wA1q', 'A');
  assert.deepEqual(lost(apart), [], 'the other removal may still arrive');
  const settled = both();
  settleLedger(settled, files({}));
  assert.deepEqual(lost(settled), []);
  note(settled, 'notes.md', '', 'wA1q', 'A');
  assert.deepEqual(lost(settled), ['wA1q']);
});

test('a word whose copy never arrived is out once the instances that settled are taken out', () => {
  const p = 'notes.md';
  const copied = () => {
    const ledger = newLedger();
    note(ledger, p, null, 'wA1q', 'A');
    note(ledger, p, 'wA1q', 'wA1q wA1q', 'O');
    return ledger;
  };
  const dropped = copied();
  settleLedger(dropped, files({ [p]: 'wA1q' }));
  assert.deepEqual(lost(dropped), ['wA1q'], 'nobody took it out yet');
  note(dropped, p, 'wA1q', '', 'B');
  assert.deepEqual(lost(dropped), []);
  const both = copied();
  settleLedger(both, files({ [p]: 'wA1q wA1q' }));
  note(both, p, 'wA1q wA1q', 'wA1q', 'B');
  assert.deepEqual(lost(both), ['wA1q'], 'the other instance is still owed');
});

test('a chapter put back while its file is still there owes its words', () => {
  const ledger = newLedger();
  const p = 'book-a/chapters/c2.html';
  note(ledger, p, null, '<p>wA1q</p>', 'A');
  note(ledger, p, '<p>wA1q</p>', null, 'B');
  const owed = () => classify(ledger, files({}), []).lost.map((l) => l.token);
  note(ledger, p, '<p>wA1q</p>', '<p>wA1q</p>', 'A');
  assert.deepEqual(owed(), [], 'the same bytes written again put nothing back');
  note(ledger, p, '<p>wA1q</p>', '<p>wA1q</p>', 'A', true);
  assert.deepEqual(owed(), ['wA1q']);
});

test('words owed that stand only in a chapter no list names are hidden: Darlings, a clash folder or another page keeps them, a removal ends it', () => {
  const ledger = newLedger();
  const p = 'book-a/chapters/c2.html';
  note(ledger, p, null, '<p>wA1q</p><p>wB2q</p>', 'A');
  const hidden = (over: Record<string, string> = {}, kept: Files[] = []) =>
    hiddenWords(ledger, files({ ...CLEAN, [p]: '<p>wA1q</p><p>wB2q</p>', 'book-a/book.json': book(['c1']), ...over }), kept).map((o) => `${o.token} ${o.path}`);
  assert.deepEqual(hidden(), [`wA1q ${p}`, `wB2q ${p}`]);
  assert.deepEqual(hidden({ 'book-a/book.json': book(['c1', 'c2']) }), [], 'clean twin: the list names it');
  assert.deepEqual(hidden({ 'book-a/darlings.json': '[{"html":"wA1q"}]' }), [`wB2q ${p}`]);
  assert.deepEqual(hidden({}, [files({ 'x/book-a/chapters/c2.html': 'wB2q' })]), [`wA1q ${p}`]);
  assert.deepEqual(hidden({ '.neo/book-a/chapters/c2.json': '{"marks":[{"anchor":{"prefix":"wA1q","exact":"wB2q"}}]}' }), [`wA1q ${p}`], 'the text around a mark keeps nothing');
  assert.deepEqual(hidden({ 'book-a/book.json': '{"id":' }), [], 'a list that cannot be read is a fault of its own');
  note(ledger, p, '<p>wA1q</p><p>wB2q</p>', '<p>wB2q</p>', 'B');
  assert.deepEqual(hidden(), [`wB2q ${p}`]);
});
