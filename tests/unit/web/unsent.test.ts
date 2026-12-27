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

const quiet = (t: { mock: { method(o: object, m: string, f: () => void): unknown } }) => {
  for (const level of ['warn', 'error', 'debug'] as const) t.mock.method(console, level, () => {});
};
const long = 'w'.repeat(3000);
const chapter = (text: string, base = '') => ({ kind: 'chapter' as const, path: PATH, words: text, base });

test('with room for one revision and not two, the newest is the one the browser keeps', (t) => {
  quiet(t);
  const storage = memoryStorage();
  storage.room = 5000;
  const one = page(storage, 'one');
  for (const n of [1, 2, 3]) assert.equal(one.add(chapter(`${long} ${n}`)).durable, true, `revision ${n}`);
  assert.equal(one.hasUnstored(), false);
  assert.deepEqual(words(page(storage, 'two').list()), [`${long} 3`]);
});

test('words too long for the browser leave the older ones stored, and are said not to be kept until they are', (t) => {
  quiet(t);
  const storage = memoryStorage();
  storage.room = 5000;
  const one = page(storage, 'one');
  one.add(chapter(long));
  const tooLong = one.add(chapter(long + long));
  assert.deepEqual([tooLong.durable, one.stored(tooLong.entry), one.hasUnstored()], [false, false, true]);
  assert.deepEqual(words(page(storage, 'two').list()), [long]);
  assert.deepEqual(words(one.list()), [long + long]);
  assert.equal(one.add(chapter(`${long}!`)).durable, true);
  assert.equal(one.hasUnstored(), false);
});

test('words in the browser are said to be kept though the version sent for them found no room beside them', (t) => {
  quiet(t);
  const storage = memoryStorage();
  const one = page(storage, 'one');
  const { entry } = one.add(chapter(long));
  storage.room = Object.entries(storage.dump()).reduce((n, [key, value]) => n + key.length + value.length, 0);
  one.note(entry, 'f'.repeat(40));
  assert.deepEqual([one.stored(entry), one.hasUnstored()], [true, false]);
  assert.deepEqual(one.refreshed(entry).sent, ['f'.repeat(40)]);
  assert.deepEqual(one.list()[0]!.sent, ['f'.repeat(40)]);
});

test('a page whose browser keeps nothing holds one revision of a chapter, however many are typed', (t) => {
  quiet(t);
  const storage = memoryStorage();
  storage.full = true;
  const one = page(storage, 'one');
  const first = one.add(chapter('words 0')).entry;
  for (let n = 1; n < 50; n++) one.add(chapter(`words ${n}`));
  const tries = t.mock.method(storage, 'setItem');
  one.note(first, 'f'.repeat(40)); // reaches every revision held since
  assert.equal(tries.mock.callCount(), 1);
  assert.deepEqual(words(one.list()), ['words 49']);
});

test('what another build wrote is read when it holds words, and counted and left alone when it does not', (t) => {
  const told = t.mock.method(console, 'error', () => {});
  const storage = memoryStorage();
  const at = `neo-unsent:${PATH}`;
  storage.setItem(`${at}#old.1`, JSON.stringify({ kind: 'chapter', path: PATH, words: 'no list of versions', base: 'b', at: 1, by: 'old', n: 1 }));
  storage.setItem(`${at}#other`, JSON.stringify({ bookId: 'book-tide', chId: 'ch-harbour', html: 'other shape', expected: 'b', at: 2 }));
  storage.setItem(`${at}#torn`, '{"kind":"chap');
  storage.setItem(`${at}#new.1`, JSON.stringify({ v: 9, body: ['later shape'] }));
  const one = page(storage, 'one');
  const read = one.list();
  assert.deepEqual(read.map((e) => [e.path, e.words, e.base, e.sent, Boolean(e.adrift)]), [
    [PATH, 'no list of versions', 'b', [], false],
    [PATH, 'other shape', null, [], true],
  ]);
  assert.equal(one.unreadable(), 2);
  one.list();
  assert.equal(told.mock.callCount(), 2, 'each is logged once');
  for (const entry of read) one.drop(entry);
  assert.deepEqual(Object.keys(storage.dump()).sort(), [`${at}#new.1`, `${at}#torn`]);
  assert.equal(JSON.parse(Object.values((page(storage, 'two').add(chapter('x')), storage.dump())).at(-1)!).v, 1);
});

/** As the page's timer has it, every 15 seconds: each open page says it is there, and looks at the others. */
const round = (...pages: ReturnType<typeof page>[]) => { for (const one of pages) one.beat(); for (const one of pages) one.look(); };

test('another page\'s fresh words are left to it while it is there, for a minute at most', () => {
  const storage = memoryStorage();
  const [one, two] = [page(storage, 'one'), page(storage, 'two')];
  round(one, two);
  const { entry } = one.add(chapter('typed in one'));
  round(one, two);
  for (let looks = 0; looks < 4; looks++) {
    assert.equal(two.leftTo(entry), true, `${looks} rounds on`);
    assert.equal(one.leftTo(entry), false, 'its own are its own to send');
    round(one, two);
  }
  assert.equal(two.leftTo(entry), false, 'a minute old');
  assert.equal(two.leftTo(one.add(chapter('and more')).entry), true, 'newer words have a minute of their own');
  one.rest();
  assert.equal(two.leftTo(one.add(chapter('typed since')).entry), false, 'the page was closed');
});

test('a page that has died is found out in about a minute, and one that is only late is not', () => {
  const storage = memoryStorage();
  const [one, two] = [page(storage, 'one'), page(storage, 'two')];
  round(one, two);
  for (let looks = 0; looks < 3; looks++) round(two);
  const late = one.add(chapter('late')).entry;
  assert.equal(two.leftTo(late), true);
  round(one, two);
  for (let looks = 0; looks < 3; looks++) round(two);
  assert.equal(two.leftTo(one.add(chapter('later')).entry), true, 'it was heard from in between');
  round(two);
  assert.equal(two.leftTo(one.add(chapter('last')).entry), false);
});

test('a clock put back or forward makes no live page dead and keeps no dead one alive', async (t) => {
  quiet(t);
  const hour = 3_600_000;
  for (const jump of [-hour, hour]) {
    const storage = memoryStorage();
    let now = 10 * hour;
    const open = (session: string) => createUnsent(storage, { session, clock: () => now });
    const [one, two, dead] = [open('one'), open('two'), open('dead')];
    round(one, two, dead);
    const [live, orphan] = [one.add(chapter('live')).entry, dead.add(chapter('orphan')).entry];
    now += jump;
    assert.deepEqual([two.leftTo(live), two.leftTo(orphan)], [true, true], 'nothing is known of either yet');
    for (let looks = 0; looks < 5; looks++) round(one, two);
    assert.deepEqual([two.leftTo(one.add(chapter('live still')).entry), two.leftTo(orphan)], [true, false]);
    // a page opened now asks: the dead one says nothing, whatever the time of its last word
    const opened = open('opened');
    const fresh = dead.add(chapter('orphan too')).entry;
    await opened.rollCall(async () => one.heard({ key: 'neo-alive-ask' }));
    assert.deepEqual([opened.leftTo(one.add(chapter('live again')).entry), opened.leftTo(fresh)], [true, false]);
  }
});

test('a page just opened asks who is there, and takes the ones that do not answer for gone', async (t) => {
  quiet(t);
  const storage = memoryStorage();
  let now = 1_000_000;
  const load = (session: string) => createUnsent(storage, { session, clock: () => now });
  const [here, killed, opened] = [load('here'), load('killed'), load('opened')];
  here.beat();
  killed.beat();
  const [theirs, orphan] = [here.add(chapter('theirs')).entry, killed.add(chapter('orphan')).entry];
  now += 2_000;
  let asked = 0;
  await opened.rollCall(async () => { asked += 1; here.heard({ key: Object.keys(storage.dump()).find((k) => k.includes('ask'))! }); });
  assert.equal(asked, 1);
  assert.deepEqual([opened.leftTo(theirs), opened.leftTo(orphan)], [true, false]);
  here.rest();
  await opened.rollCall(async () => { asked += 1; });
  assert.equal(asked, 1, 'with nobody else there is no wait');
});

test('to the last character of room, the newest words are found by the next page under whatever name they fit', (t) => {
  quiet(t);
  for (let spare = 0; spare < 4; spare++) {
    const storage = memoryStorage();
    const one = page(storage, 'one');
    for (let n = 1; n <= 9; n++) one.add(chapter(`${long} ${n}`));
    storage.room = Object.entries(storage.dump()).reduce((n, [key, value]) => n + key.length + value.length, spare);
    const tenth = one.add(chapter(`${long} a`));
    const kept = page(storage, 'two').list();
    assert.deepEqual(words(kept), [tenth.durable ? `${long} a` : `${long} 9`], `${spare} to spare`);
    assert.equal(one.hasUnstored(), !tenth.durable);
    one.confirm(PATH, 10, '');
    assert.deepEqual(page(storage, 'two').list(), []);
  }
});
