// Rule: a sweep reads every book's chapters and own notes, wherever the book's folder is. A
// chapter's tag gets a comment card of the deletion kind in the chapter's marks file, as the
// app keeps them, and the chapter's bytes stay; a book's own notes take no card.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateHoardMarksV1 } from '../../../src/generated/validators.cjs';
import { locate } from '../../../src/hoard/marks/anchor.ts';
import { paragraphTexts } from '../../../src/hoard/html.ts';
import { OPEN, sweepVault } from './sweep-support.ts';

const chapter = '<p>Rain all week.</p>\n<p>Name the ferry #todo</p>\n';
const book = JSON.stringify({ id: 'book-tide-x1', title: 'The Tide Clock', chapterOrder: ['ch-one'] });
const BOOK = 'book-tide-x1';
const CHAPTER = `${BOOK}/chapters/ch-one.html`;
const MARKS = `.neo/${BOOK}/chapters/ch-one.json`;
const files = { [`${BOOK}/book.json`]: book, [CHAPTER]: chapter };

const marksIn = (text: string) => {
  const data: unknown = JSON.parse(text);
  assert.ok(validateHoardMarksV1(data), JSON.stringify(validateHoardMarksV1.errors));
  return data.marks;
};

test('a chapter\'s tag is a task from its book, and a card in the chapter\'s marks file', (t) => {
  const v = sweepVault(t, files);
  const got = v.sweep();
  assert.match(got.out, /^\S+ Name the ferry \[book-tide-x1\/chapters\/ch-one\.html\]\n$/);
  assert.match(v.tasks(), /added:2027-03-05 from:the-tide-clock [a-z0-9]{5}</);
  assert.equal(v.read(CHAPTER), chapter);
  const [mark, ...others] = marksIn(v.read(MARKS));
  assert.equal(others.length, 0);
  const { id, anchor, ...rest } = mark!;
  assert.match(id, /^m-/);
  assert.deepEqual(rest, { kind: 'deletion', state: 'open', created: { who: 'librarian', at: '2027-03-04T23:00:00.000Z' }, thread: [], history: [] });
  // the app finds the words to take out where the card says they are
  assert.deepEqual(locate(paragraphTexts(chapter), anchor), { pIdx: 1, off: 14, len: 6 });
});

for (const state of ['open', 'rejected']) {
  test(`a chapter with its card ${state} is left alone by the next run`, (t) => {
    const v = sweepVault(t, files);
    v.sweep();
    v.put(MARKS, v.read(MARKS).replace('"state": "open"', `"state": "${state}"`));
    const was = v.all();
    assert.deepEqual([v.sweep().out, v.all()], ['', was]);
  });
}

test('a card joins the marks a chapter has, and a run cut short after it makes no second one', (t) => {
  const held = { id: 'm-held', kind: 'comment', anchor: { exact: 'Rain', prefix: '', suffix: '', pIdx: 0, off: 0, commit: null }, state: 'open', created: { who: 'author', at: '2027-01-01T00:00:00Z' }, thread: [], history: [] };
  const v = sweepVault(t, { ...files, [MARKS]: JSON.stringify({ version: 1, marks: [held] }) });
  assert.equal(v.sweepFailing(3).code, 3);
  assert.deepEqual(marksIn(v.read(MARKS)).map((m) => m.kind), ['comment', 'deletion']);
  const was = v.read(MARKS);
  assert.equal(v.sweep().code, 0);
  assert.equal(v.read(MARKS), was);
  assert.doesNotMatch(v.tasks(), /card:/);
});

test('a marks file that does not read is left as it is, and the tag is reported left', (t) => {
  const v = sweepVault(t, { ...files, [MARKS]: '{"version":1,"marks":[{}]}' });
  assert.match(v.sweep().out, /; tag left: its comments file does not read\]\n$/);
  assert.equal(v.read(MARKS), '{"version":1,"marks":[{}]}');
  assert.doesNotMatch(v.tasks(), /card:/);
});

test('books are read wherever their folders are, and their own notes take no cards', (t) => {
  const deep = 'writing/novels/book-reef';
  const v = sweepVault(t, {
    [`${deep}/chapters/ch-a.html`]: '<p>#todo chart the reef</p>\n',
    [`${deep}/notes.html`]: '<p>#todo reef notes</p>\n',
    [`${deep}/outline.html`]: '<p>Rain.</p>\n',
    [`${deep}/stickies.json`]: '[{"text":"#todo sticky"}]',
    // a note in a folder that only happens to be named like a book is a note like any other
    'inbox/book-list/one.html': '<!doctype html>\n<body>\n<p>#todo return the atlas</p>\n</body>\n',
  });
  const out = v.sweep().out;
  assert.match(out, /^\S+ return the atlas \[inbox\/book-list\/one\.html\]$/m);
  assert.match(out, /^\S+ chart the reef \[writing\/novels\/book-reef\/chapters\/ch-a\.html\]$/m);
  assert.match(out, /^\S+ reef notes \[writing\/novels\/book-reef\/notes\.html; tag left: a book's own notes take no cards\]$/m);
  assert.equal(out.split('\n').length, 4);
  assert.match(v.tasks(), /from:reef /);
  assert.equal(marksIn(v.read('writing/novels/.neo/book-reef/chapters/ch-a.json')).length, 1);
  assert.match(v.read('inbox/book-list/one.html'), new RegExp(OPEN.replace(/[{}]/g, '\\$&')));
});
