// Rules for the Tags list's rows (names/tags.ts, NoteIndex.tags):
// - Count-Is-What-You-Get: the number beside a tag is the number of notes Search shows when it is
//   pressed, and every tag a note has is in the notes of one row and no more;
// - One-Row-A-Tag: spellings that Search takes for one are one row, by the spelling most notes use;
// - Tags-In-Properties-Only and Templates-Not-Counted.
// The notes are made up, by a seed that is said when a case fails.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NoteIndex } from '../../src/hoard/names/note-index.ts';
import { LibraryIndex } from '../../src/hoard/search/library.ts';
import { bind, filterFor, foldProperties, holds, parseQuery } from '../../src/hoard/search/query.ts';
import { pagesLibrary } from './pages-support.ts';

const attr = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const note = (tags: readonly string[], { key = 'tags', body = '<p>Low water.</p>' } = {}) =>
  `<!doctype html>\n<meta charset="utf-8">\n${tags.map((tag) => `<meta name="${key}" content="${attr(tag)}">\n`).join('')}<body>\n${body}\n</body>\n`;

/** Numbers that look random and are the same for the same seed. */
function dice(seed: number) {
  let at = seed;
  const next = () => {
    at = (at + 0x6d2b79f5) | 0;
    let x = Math.imul(at ^ (at >>> 15), 1 | at);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32;
  };
  const below = (n: number) => Math.floor(next() * n);
  const one = <T>(all: readonly T[]): T => all[below(all.length)]!;
  return { below, one };
}

const WORDS = ['tide', 'sea', 'glass', 'café', 'Ærø', 'naïve', 'rope', 'don’t', "o'clock", 'ﬁne', 'a', 'ab', '12', 'x:y', 'to/do', '#one', '[[Ebb]]', 'b]c', '海', '-', '_', 'C++', '&amp;'];
const BETWEEN = [' ', '-', '_', '  ', ' - ', '', '/', '\u00a0', ' “', '" ', '”', ': '];

/** A tag of one to three words, and any other way of writing it that folding takes for the same. */
function tagOf({ below, one }: ReturnType<typeof dice>): string {
  return Array.from({ length: 1 + below(3) }, () => one(WORDS)).reduce((all, word) => all + one(BETWEEN) + word);
}
function respelt(tag: string, { one }: ReturnType<typeof dice>): string {
  const ways: ((text: string) => string)[] = [
    (text) => text, (text) => text.toUpperCase(), (text) => text.normalize('NFD'), (text) => text.normalize('NFD').replace(/\p{M}/gu, ''),
    (text) => text.replaceAll(/[-_ ]/g, () => one([' ', '-', '_'])), (text) => text.replaceAll(/["“”]/g, () => one(['"', '“', '”'])), (text) => ` ${text}  `,
  ];
  return one(ways)(one(ways)(tag));
}

/** What Search shows for the press of a row. */
const press = (search: LibraryIndex, library: string, tag: string) =>
  search.search(library, { text: filterFor({ property: 'tags', value: tag }), scope: 'pages', open: null, limit: 10_000, cap: 10_000 });
/** Whether that press finds a note with this one tag. */
const finds = (row: string, tag: string) => holds(foldProperties({ tags: [tag] }), bind(parseQuery(filterFor({ property: 'tags', value: row })).filters, new Set(['tags'])));
const blank = (tag: string) => /^[\s_-]*$/.test(tag);

test('the number beside every tag is the number of notes that a press of it shows, and every tag of every note is in one row, whatever the tags are', async (t) => {
  let folded = 0;
  let blanks = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const { library, store, log, put } = pagesLibrary(t);
    const at = dice(seed);
    const pool = Array.from({ length: 14 }, () => tagOf(at));
    const written = new Set<string>();
    for (let n = 0; n < 40; n++) {
      const tags = Array.from({ length: at.below(5) }, () => respelt(at.one(pool), at));
      const tree = at.one(['wiki', 'lore/Coast', 'writing', 'inbox', 'templates']);
      put(`${tree}/Note ${n}.html`, note(tags, { key: at.one(['tags', 'tags', 'Tags']), body: `<p>${attr(at.one(pool))} #loose</p>` }));
      if (tree !== 'templates') for (const tag of tags) written.add(tag);
    }
    const rows = await new NoteIndex(store, log).tags();
    const search = new LibraryIndex();
    for (const { value, count } of rows) {
      assert.ok(count > 0);
      assert.equal((await press(search, library, value)).total, count, `seed ${seed}: ${JSON.stringify(value)}`);
    }
    for (const tag of written) {
      assert.equal(rows.filter(({ value }) => finds(value, tag)).length, blank(tag) ? 0 : 1, `seed ${seed}: the rows of ${JSON.stringify(tag)}`);
      if (blank(tag)) blanks++;
    }
    folded += written.size - rows.length;
  }
  assert.ok(folded > 100 && blanks > 0, `${folded} spellings were folded into another's row, and ${blanks} were blank`);
});

test('spellings that a search takes for one are one row, by the spelling most notes use, and a note with two of them counts once', async (t) => {
  const { store, log, put } = pagesLibrary(t);
  const tags = async () => new NoteIndex(store, log).tags();
  put('wiki/Ebb.html', note(['Sea Glass', 'sea-glass', 'sea-glass', 'rope']));
  put('wiki/Flow.html', note(['sea-glass']));
  put('lore/Quay.html', note(['Séa_glass', ' ', '-']));
  assert.deepEqual(await tags(), [{ value: 'sea-glass', count: 3 }, { value: 'rope', count: 1 }]);
  // with as many of each, whichever is first by its text, so that it does not change by itself
  put('wiki/Flow.html', note(['Sea  Glass']));
  put('lore/Quay.html', note([' sea-glass ']));
  assert.deepEqual(await tags(), [{ value: 'Sea Glass', count: 3 }, { value: 'rope', count: 1 }]);
});

test('a tag is the tags property\'s alone: not a word of the text, not a value of another property, and not a template\'s', async (t) => {
  const { store, log, put } = pagesLibrary(t);
  put('wiki/Ebb.html', note(['rope'], { body: '<p>#tide and tags: storm</p>' }));
  put('wiki/Flow.html', note(['wind'], { key: 'topics' }).replace('<body>', '<meta name="tagged" content="fog">\n<body>'));
  put('templates/Person.html', note(['character', 'rope']));
  const index = new NoteIndex(store, log);
  assert.deepEqual(await index.tags(), [{ value: 'rope', count: 1 }]);
  // and one that a note is given shows in the next answer
  await store.create('wiki', 'Moon.html', note(['wind']));
  assert.deepEqual(await index.tags(), [{ value: 'rope', count: 1 }, { value: 'wind', count: 1 }]);
});
