// Rule: when the library search fails, the status line names what was not searched for the
// scope asked: the pages for 'pages', the pages and the other books for 'all'; and a library that
// was not searched is not said to have nothing. Nothing found says what was asked: the
// words, the filters, or a key no note has. A search by filters says that books were left
// out. On this book alone all that is typed is words. The two letters rule counts words only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { parseQuery } from '../../src/hoard/search/query.ts';
import { asWords, notSearched, notYet, outcome, plainName, queryFor, startSearch } from '../../src/hoard/search/window.ts';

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

test('a key no note has is said so in place of nothing found', () => {
  const unknown = { ...none, unknown: ['drat_status'] };
  assert.equal(outcome('pages', parseQuery('drat_status:x'), [], unknown, ''), 'No note has a property called “drat_status”. Put quotes round the words to look for them as typed.');
  assert.equal(outcome('pages', parseQuery('aa:x bb:y'), [], { ...none, unknown: ['aa', 'bb'] }, ''), 'No note has a property called “aa” or “bb”. Put quotes round the words to look for them as typed.');
});

test('a turned filter whose key no note has is said to have left nothing out, whether or not there are matches', () => {
  const unknown = (...keys: string[]) => ({ ...none, unknown: keys });
  const left = 'No note has a property called “tgas”, so -tgas:marsh left nothing out.';
  const some = '2 matches in 1 group. The first 0 are shown.';
  assert.equal(outcome('pages', parseQuery('-tgas:marsh'), two, unknown('tgas'), ''), `${some} ${left}`);
  assert.equal(outcome('pages', parseQuery('harbour -tgas:marsh'), [], unknown('tgas'), ''), `No note that matches -tgas:marsh has “harbour”. ${left}`);
  assert.equal(outcome('pages', parseQuery('-[tgas]'), two, unknown('tgas'), ''), `${some} No note has a property called “tgas”, so -[tgas] left nothing out.`);
  // beside a key that did keep every note out, each is said of its own filter
  assert.equal(outcome('all', parseQuery('drat:x -tgas:marsh'), [], unknown('drat', 'tgas'), ''),
    `No note has a property called “drat”. Put quotes round the words to look for them as typed. ${left} ${BOOKS}`);
  // a turned filter whose key some note has says nothing more, nor does one that is not turned
  assert.equal(outcome('pages', parseQuery('-tags:marsh tgas:x'), two, unknown('tgas'), ''), some);
  assert.equal(outcome('pages', parseQuery('-tags:marsh'), two, none, ''), some);
});

test('a search of everything by filters says books were left out, and one without filters or of pages does not', () => {
  assert.equal(outcome('all', parseQuery('tag:sea'), [], none, ''), `No note matches tag:sea. ${BOOKS}`);
  assert.equal(outcome('all', parseQuery('tag:sea'), two, none, ''), `2 matches in 1 group. The first 0 are shown. ${BOOKS}`);
  assert.equal(outcome('pages', parseQuery('tag:sea'), two, none, ''), '2 matches in 1 group. The first 0 are shown.');
  assert.equal(outcome('all', parseQuery('sea'), two, none, ''), '2 matches in 1 group. The first 0 are shown.');
});

test('a book has no properties, so on this book all that is typed is words, and nothing found says where properties are', () => {
  assert.deepEqual(['tag:sea harbour', '"note:this"', '[sic], he said'].map((text) => queryFor('book', text).words), ['tag:sea harbour', 'note:this', '[sic], he said']);
  assert.deepEqual(['all', 'pages'].map((s) => queryFor(s as 'all', 'tag:sea harbour').words), ['harbour', 'harbour']);
  const said = (text: string, groups: Parameters<typeof outcome>[2] = []) => outcome('book', queryFor('book', text), groups, null, '');
  assert.equal(said('tag:sea harbour'), 'Nothing in this book has “tag:sea harbour”. Only notes have properties. Choose Pages or Everything to search them.');
  assert.equal(said('harbour'), 'Nothing in this book has “harbour”.');
  assert.equal(said('"tag:sea"'), 'Nothing in this book has “tag:sea”.');
  assert.equal(said('tag:sea', [{ bookId: 'b', bookTitle: 'B', hits: [], total: 2 }]), '2 matches in 1 group. The first 0 are shown.');
});

/** The Search section in jsdom beside an open book of one chapter, whose main half finds nothing. */
function section(paragraphs: string[]) {
  const { window } = new JSDOM('<!doctype html><body></body>');
  Object.assign(globalThis, { document: window.document, matchMedia: () => ({ matches: true }) });
  const element = window.document.body.appendChild(window.document.createElement('div'));
  const sent: unknown[] = [];
  const search = startSearch({
    addPane: () => ({ element, show: () => true }),
    addCommand: () => {},
    book: () => ({ id: 'book-a', title: 'Novel', chapterOrder: ['c1'] }),
    chapter: () => ({ paragraphs }),
    invoke: async (_channel: string, payload: unknown) => { sent.push(payload); return none; },
  } as never, { open: async () => {} });
  const shown = () => ({
    said: element.querySelector('.hoard-status')!.textContent,
    hits: [...element.querySelectorAll('.hoard-search-hit mark')].map((mark) => mark.textContent),
  });
  const typed = async (scope: string, text: string) => {
    search.scope.value = scope;
    search.field.value = text;
    await search.run();
    return shown();
  };
  return { search, sent, typed, shown };
}

test('this book is searched for what looks like a filter as it is typed, and only the open book', async () => {
  const s = section(['Set tag:sea on it.']);
  assert.deepEqual(await s.typed('book', 'tag:sea'), { said: '1 match in 1 group.', hits: ['tag:sea'] });
  assert.deepEqual(await s.typed('book', 'tag:land'), { said: 'Nothing in this book has “tag:land”. Only notes have properties. Choose Pages or Everything to search them.', hits: [] });
  assert.deepEqual(s.sent, []);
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

test('a search opened on a property\'s value is of Pages, though This Book was chosen before', async () => {
  const s = section(['Set tags:"sea" on it.']);
  await s.typed('book', 'on it');
  s.search.openFilter({ property: 'tags', value: 'sea' });
  await new Promise(setImmediate);
  assert.equal(s.search.scope.value, 'pages');
  assert.deepEqual(s.sent, [{ text: 'tags:"sea"', scope: 'pages', open: 'book-a', limit: 200, cap: 1000 }]);
  assert.deepEqual(s.shown(), { said: 'No note matches tags:"sea".', hits: [] });
});

test('a search opened on a value has the keyboard in its field, but for a finger, whose keyboard would come up over what is found', async () => {
  for (const fine of [true, false]) {
    const s = section(['Set tags:"sea" on it.']);
    Object.assign(globalThis, { matchMedia: () => ({ matches: fine }) });
    s.search.openFilter({ property: 'tags', value: 'sea' });
    await new Promise(setImmediate);
    assert.equal(s.search.field.value, 'tags:"sea"');
    assert.equal(document.activeElement === s.search.field, fine);
    assert.equal(s.sent.length, 1);
  }
});
