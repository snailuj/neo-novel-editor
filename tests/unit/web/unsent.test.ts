import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnsent } from '../../../src/web/unsent.ts';
import { memoryStorage, type MemoryStorage } from './store-support.ts';

const PATH = 'book-tide/chapters/ch-harbour.html';

/** A page open on this storage; each load of a page is a session of its own. */
function page(storage: MemoryStorage | null, session: string, from = 1000) {
  let now = from;
  return createUnsent(storage, { session, clock: () => (now += 7) });
}
const words = (list: { words: string }[]) => list.map((entry) => entry.words);

test('words added stay in the browser until the server is said to hold them, and the next page finds them', () => {
  const storage = memoryStorage();
  const kept = page(storage, 'one').add({ kind: 'chapter', path: PATH, words: '<p>grey water</p>', base: '<p>grey</p>' });
  assert.equal(kept.durable, true);
  assert.equal(page(storage, 'one').stored(kept.entry), true);
  assert.deepEqual(page(storage, 'two').list().map(({ kind, path, words, base }) => ({ kind, path, words, base })), [
    { kind: 'chapter', path: PATH, words: '<p>grey water</p>', base: '<p>grey</p>' },
  ]);
  assert.deepEqual(page(storage, 'three').list('book-tide/chapters/ch-other.html'), []);
});

test('newer words from a page replace its older ones and never another page\'s', () => {
  const storage = memoryStorage();
  const one = page(storage, 'one');
  const two = page(storage, 'two', 2000);
  one.add({ kind: 'chapter', path: PATH, words: 'first from one', base: '' });
  two.add({ kind: 'chapter', path: PATH, words: 'first from two', base: '' });
  one.add({ kind: 'chapter', path: PATH, words: 'second from one', base: '' });
  one.add({ kind: 'chapter', path: 'book-tide/chapters/ch-other.html', words: 'another chapter', base: '' });
  assert.deepEqual(words(one.list(PATH)).sort(), ['first from two', 'second from one']);
  assert.deepEqual(words(two.list()).sort(), ['another chapter', 'first from two', 'second from one']);
  assert.equal(Object.keys(storage.dump()).length, 3, 'a replaced revision leaves the storage');
});

test('words built on another page\'s words take their place', () => {
  const storage = memoryStorage();
  page(storage, 'one').add({ kind: 'chapter', path: PATH, words: 'the gull', base: 'the' });
  page(storage, 'two', 2000).add({ kind: 'chapter', path: PATH, words: 'the gull lands', base: 'the gull' });
  assert.deepEqual(words(page(storage, 'three').list(PATH)), ['the gull lands']);
});

test('words built on unsent words are measured against what the server was last known to hold', () => {
  const storage = memoryStorage();
  const one = page(storage, 'one');
  one.add({ kind: 'chapter', path: PATH, words: 'ebb', base: 'held by the server' });
  assert.equal(one.add({ kind: 'chapter', path: PATH, words: 'ebb and flow', base: 'ebb' }).entry.base, 'held by the server');
  const two = page(storage, 'two', 2000);
  assert.equal(two.add({ kind: 'chapter', path: PATH, words: 'ebb, flow, slack', base: 'ebb and flow' }).entry.base, 'held by the server');
  assert.equal(two.add({ kind: 'chapter', path: PATH, words: 'all new', base: 'another device wrote this' }).entry.base, 'another device wrote this');
  assert.equal(two.add({ kind: 'chapter', path: PATH, words: 'all new', base: 'all new' }).entry.base, 'another device wrote this', 'naming waiting words as the base does not confirm them');
});

test('confirming takes away the confirmed revision and older, and any copy of the same words, never newer ones', () => {
  const storage = memoryStorage();
  const one = page(storage, 'one');
  const other = page(storage, 'two', 2000);
  const first = one.add({ kind: 'chapter', path: PATH, words: 'salt', base: '' }).entry;
  const second = one.add({ kind: 'chapter', path: PATH, words: 'salt and tar', base: '' }).entry;
  one.confirm(PATH, first.n, first.words);
  assert.deepEqual(words(one.list(PATH)), ['salt and tar']);
  other.add({ kind: 'chapter', path: PATH, words: 'salt and tar', base: 'elsewhere' });
  other.add({ kind: 'chapter', path: 'book-tide/notes.html', words: 'salt and tar', base: '' });
  one.confirm(PATH, second.n, second.words);
  assert.deepEqual(one.list().map((entry) => entry.path), ['book-tide/notes.html']);
});

test('dropping an entry another page has read never takes that page\'s newer words', () => {
  const storage = memoryStorage();
  const one = page(storage, 'one');
  const two = page(storage, 'two', 2000);
  one.add({ kind: 'chapter', path: PATH, words: 'old tide', base: '' });
  const [stale] = two.list(PATH);
  one.add({ kind: 'chapter', path: PATH, words: 'old tide, new moon', base: '' });
  two.drop(stale);
  assert.deepEqual(words(two.list(PATH)), ['old tide, new moon']);
});

test('the versions already sent are remembered, and go with the words that replace them', () => {
  const storage = memoryStorage();
  const one = page(storage, 'one');
  const first = one.add({ kind: 'chapter', path: PATH, words: 'keel', base: '' }).entry;
  one.note(first, 'aaa111');
  assert.deepEqual(page(storage, 'two').list(PATH)[0].sent, ['aaa111']);
  const second = one.add({ kind: 'chapter', path: PATH, words: 'keel and mast', base: '' }).entry;
  assert.deepEqual(second.sent, ['aaa111']);
  for (let i = 0; i < 12; i += 1) one.note(second, `v${i}`);
  assert.equal(one.list(PATH)[0].sent.length, 8);
  assert.equal(one.list(PATH)[0].sent.at(-1), 'v11');
});

test('words the storage refuses are still held while the page is open and are said not to be kept', () => {
  const storage = memoryStorage();
  const one = page(storage, 'one');
  one.add({ kind: 'chapter', path: PATH, words: 'stored', base: '' });
  assert.equal(one.hasUnstored(), false);
  storage.full = true;
  const kept = one.add({ kind: 'chapter', path: PATH, words: 'stored and more', base: '' });
  assert.equal(kept.durable, false);
  assert.equal(one.stored(kept.entry), false);
  assert.equal(one.hasUnstored(), true);
  assert.deepEqual(words(one.list(PATH)), ['stored and more']);
  assert.deepEqual(words(page(storage, 'two').list(PATH)), ['stored'], 'what was stored before stays');
  one.confirm(PATH, kept.entry.n, 'stored and more');
  assert.equal(one.hasUnstored(), false);
  assert.deepEqual(one.list(), []);
});

test('a browser with no storage at all holds the words in the page', () => {
  const one = page(null, 'one');
  assert.equal(one.add({ kind: 'aux', path: 'book-tide/notes.html', words: 'a note', base: null }).durable, false);
  assert.deepEqual(words(one.list()), ['a note']);
});

test('a stored value that cannot be read is left where it is and is not offered', (t) => {
  t.mock.method(console, 'error', () => {});
  const storage = memoryStorage();
  storage.setItem('neo-unsent:book-tide/notes.html#x.1', '{"words": "half');
  storage.setItem('neo-device', 'browser-1');
  const one = page(storage, 'one');
  assert.deepEqual(one.list(), []);
  one.confirm('book-tide/notes.html', 9, 'half');
  assert.equal(storage.getItem('neo-unsent:book-tide/notes.html#x.1'), '{"words": "half');
});
