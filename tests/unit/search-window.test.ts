// Rule: when the library search fails, the status line names what was not searched for the
// scope asked: the pages for 'pages', the pages and the other books for 'all'; and a library that
// was not searched is not said to have nothing. Nothing found says what was asked: the
// words, the filters, or a key no note has. A search by filters says that books were left
// out, and is not made of a book alone. The two letters rule counts words only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseQuery } from '../../src/hoard/search/query.ts';
import { asWords, notSearched, notYet, outcome, plainName } from '../../src/hoard/search/window.ts';

const none = { groups: [], total: 0, capped: false, cloud: 0, unreadable: 0, unknown: [] as string[] };
const two = [{ tree: 'lore' as const, title: 'Lore', hits: [], total: 2 }];
const BOOKS = 'Books have no properties, so only notes were searched.';

test('a failed library search names the pages for the pages scope and the pages and other books for everything', () => {
  assert.equal(notSearched('pages', 'worker died'), 'Your pages were not searched: worker died. Search again to retry.');
  assert.equal(notSearched('all', 'worker died'), 'Your pages and other books were not searched: worker died. Search again to retry.');
});

test('nothing found is said only of a library that was searched', () => {
  assert.equal(outcome('all', parseQuery('dusk'), [], none, ''), 'Nothing in the library has “dusk”.');
  assert.equal(outcome('all', parseQuery('dusk'), [], null, 'no answer'), notSearched('all', 'no answer'));
  const live = [{ bookId: 'b', bookTitle: 'B', hits: [], total: 2 }];
  assert.equal(outcome('all', parseQuery('dusk'), live, null, 'no answer'), `2 matches in 1 group. The first 0 are shown. ${notSearched('all', 'no answer')}`);
  // a failed search by filters says neither that nothing matched nor that notes were searched
  assert.equal(outcome('all', parseQuery('tag:sea'), [], null, 'no answer'), notSearched('all', 'no answer'));
});

test('nothing found with filters names them, and the words where there are some', () => {
  assert.equal(outcome('pages', parseQuery('draft_status:revising'), [], none, ''), 'No note matches draft_status:revising.');
  assert.equal(outcome('pages', parseQuery('harbour -[deadline] tag:sea'), [], none, ''), 'No note that matches -[deadline] tag:sea has “harbour”.');
  assert.equal(outcome('pages', parseQuery('"note:this"'), [], none, ''), 'Nothing in your pages has “note:this”.');
});

test('a key no note has is said so in place of nothing found, and only when nothing was found', () => {
  const unknown = { ...none, unknown: ['drat_status'] };
  assert.equal(outcome('pages', parseQuery('drat_status:x'), [], unknown, ''), 'No note has a property called “drat_status”. Put quotes round the words to look for them as typed.');
  assert.equal(outcome('pages', parseQuery('aa:x bb:y'), [], { ...none, unknown: ['aa', 'bb'] }, ''), 'No note has a property called “aa” or “bb”. Put quotes round the words to look for them as typed.');
  assert.equal(outcome('pages', parseQuery('-drat_status:x'), two, unknown, ''), '2 matches in 1 group. The first 0 are shown.');
});

test('a search of everything by filters says books were left out, and one without filters or of pages does not', () => {
  assert.equal(outcome('all', parseQuery('tag:sea'), [], none, ''), `No note matches tag:sea. ${BOOKS}`);
  assert.equal(outcome('all', parseQuery('tag:sea'), two, none, ''), `2 matches in 1 group. The first 0 are shown. ${BOOKS}`);
  assert.equal(outcome('pages', parseQuery('tag:sea'), two, none, ''), '2 matches in 1 group. The first 0 are shown.');
  assert.equal(outcome('all', parseQuery('sea'), two, none, ''), '2 matches in 1 group. The first 0 are shown.');
});

test('a book has no properties, so filters on this book alone are not searched', () => {
  assert.equal(outcome('book', parseQuery('tag:sea harbour'), [], null, ''), 'This book has no properties to search. Choose Pages or Everything.');
  assert.equal(outcome('book', parseQuery('harbour'), [], null, ''), 'Nothing in this book has “harbour”.');
});

test('words wait for a second letter, and a filter alone does not', () => {
  const waits = (text: string) => notYet(parseQuery(text));
  assert.equal(waits(''), 'Type words, or a property such as draft_status:revising.');
  assert.equal(waits('""'), null);
  assert.equal(waits('a'), 'Type two letters or more.');
  assert.equal(waits('tag:sea a'), 'Type two letters or more.');
  assert.equal(waits('ab'), null);
  assert.equal(waits('[a]'), null);
  assert.equal(waits('t:a'), null);
});

test('a property is named in plain words', () => {
  assert.deepEqual(['draft_status', 'pipeline.state', 'wg-word-goal', 'tags'].map(plainName), ['draft status', 'pipeline state', 'wg word goal', 'tags']);
});

test('words selected on the page are searched as words, even where they look like a filter', () => {
  assert.equal(asWords('[sic]'), '"[sic]"');
  assert.equal(asWords('note:this'), '"note:this"');
  assert.equal(asWords('the harbour'), 'the harbour');
});
