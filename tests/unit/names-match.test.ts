// Rules for the note matcher:
// - Best-Match-First: exact, a title before an old name; then starts with, then every query word
//   starts a word, then contains, then letters in order, whatever order the rows came in;
// - Written-Before-Started: among the names that are the query or start with it, notes with words
//   in them come before those only started, and then the alphabet of their titles decides;
// - Recent-Before-Other: among the rest the most recently opened, then a title before an old
//   name, then the shorter, then the alphabet;
// - Once-Per-Note: a note is listed once, by its best match;
// - Underline-What-Was-Typed: ranges are offsets in the name as written, on word starts and
//   runs before scattered letters;
// - Ranges-Spell-The-Query: the letters under the ranges, folded, are the query's, whatever
//   letters of two units, marks or spaces the name holds, and no range parts such a letter;
// - Small-Words-Aside: a leading the, a or an of a name counts only when the query begins
//   with it, but a name without its own is not the whole of it; and punctuation at the head
//   of a query word counts for nothing;
// - Empty-Query-Lists-The-Recent: recently opened first, then the most recently changed.
// Every name here is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { match, type MatchOptions } from '../../src/hoard/names/match.ts';
import { WRITTEN, type NameRow } from '../../src/hoard/names/types.ts';
import { foldQuery } from '../../src/hoard/search/fold.ts';

const row = (title: string, aliases: string[] = [], mtime = 1000): NameRow => ({ id: `wiki/${title}.html`, title, folder: 'wiki', aliases, words: 3, mtime });
const rows = (...titles: string[]) => titles.map((t) => row(t));
const found = (list: NameRow[], query: string, options?: MatchOptions) => match(list, query, options).map((m) => m.alias ?? m.row.title);
/** The matched name with each range in brackets. */
const marked = (list: NameRow[], query: string) => match(list, query).map((m) => {
  let out = m.alias ?? m.row.title;
  for (const [from, to] of [...m.ranges].reverse()) out = `${out.slice(0, from)}[${out.slice(from, to)}]${out.slice(to)}`;
  return out;
});

const HARBOUR = [
  row("The lighthouse keeper's almanac of unusual winds, weather and other signs"),
  row('Swallows at the water gate'),
  row('Gull'),
  row('Tide tables', ['Low water times']),
  row('Low Water'),
];

test('low wat finds the title, then the old name, then the scattered letters, shorter first', () => {
  const got = match(HARBOUR, 'low wat');
  assert.deepEqual(got.map((m) => [m.row.title, m.alias]), [
    ['Low Water', null],
    ['Tide tables', 'Low water times'],
    ['Swallows at the water gate', null],
    ["The lighthouse keeper's almanac of unusual winds, weather and other signs", null],
  ]);
  assert.deepEqual(marked(HARBOUR, 'low wat').slice(0, 3), ['[Low Wat]er', '[Low wat]er times', 'Swal[low]s at the [wat]er gate']);
  assert.deepEqual(found(HARBOUR, 'taw low'), [], 'letters out of order match nothing');
});

test('each level outranks the next', () => {
  const list = rows('a r o p e', 'Tether rope', 'Europe', 'Rope walk', 'Rope');
  assert.deepEqual(found(list, 'rope'), ['Rope', 'Rope walk', 'Tether rope', 'Europe', 'a r o p e']);
  assert.deepEqual(found([...list].reverse(), 'rope'), ['Rope', 'Rope walk', 'Tether rope', 'Europe', 'a r o p e']);
  // having opened the worse matches lately lifts none of them over a better level
  const recent = ['a r o p e', 'Europe', 'Tether rope', 'Rope walk'].map((title) => `wiki/${title}.html`);
  assert.deepEqual(found(list, 'rope', { recent }), ['Rope', 'Rope walk', 'Tether rope', 'Europe', 'a r o p e']);
  // every query word starting a word, in either order, beats the same letters inside one
  assert.deepEqual(found(rows('Allow waiting', 'Water, low'), 'low wa'), ['Water, low', 'Allow waiting']);
  // two query words want two words of the name
  assert.deepEqual(marked(rows('Water wheel'), 'w wa'), ['[Wa]ter [w]heel']);
  assert.deepEqual(marked(rows('Water'), 'w wa'), []);
  assert.deepEqual(marked(rows('Neap-ebb rope'), 'neap-ebb e'), ['[Neap-ebb] rop[e]'], 'and share no letter of it');
});

test('among names that are what was typed a title comes before an old name, and written notes before started ones', () => {
  const of = (words: number | null, title: string, ...aliases: string[]): NameRow => ({ ...row(title, aliases), id: `wiki/${title} ${words}.html`, words });
  const list = [of(WRITTEN, 'Buoy', 'Bell'), of(WRITTEN - 1, 'Bell'), of(WRITTEN, 'Bell'), of(0, 'Gong', 'Bell')];
  for (const rowsIn of [list, list.toReversed()]) {
    assert.deepEqual(match(rowsIn, 'bell').map((m) => [m.row.title, m.row.words]), [['Bell', 40], ['Bell', 39], ['Buoy', 40], ['Gong', 0]]);
  }
});

test('among names that start with it written notes come first, and then titles by the alphabet without the, a or an', () => {
  const of = (words: number | null, title: string, ...aliases: string[]): NameRow => ({ ...row(title, aliases), words });
  const list = [of(12, 'Bell boat'), of(900, 'The bell yard'), of(WRITTEN, 'Bell tower'), of(39, 'A bell'), of(WRITTEN, 'Mast', 'Bell post'), of(900, 'Bellows of the old forge')];
  const wanted = ['Bell tower', 'The bell yard', 'Bellows of the old forge', 'Bell post', 'A bell', 'Bell boat'];
  // having opened the others lately changes nothing here
  for (const recent of [[], ['wiki/Bell boat.html', 'wiki/Mast.html']]) assert.deepEqual(found(list, 'bell', { recent }), wanted);
  // a note whose words are not counted yet is not said to be only started
  assert.deepEqual(found([of(39, 'Bell a'), of(null, 'Bell c'), of(WRITTEN, 'Bell b')], 'bel'), ['Bell b', 'Bell c', 'Bell a']);
});

test('among the other names the recent come first, then a title before an old name, the shorter and the alphabet', () => {
  const list = [row('Old bell tower'), row('Old bell rope'), row('Old bell boat'), { ...row('Buoy', ['Old bell']), words: 900 }];
  assert.deepEqual(found(list, 'bel'), ['Old bell boat', 'Old bell rope', 'Old bell tower', 'Old bell']);
  assert.deepEqual(found(list, 'bel', { recent: ['wiki/Buoy.html', 'wiki/Old bell tower.html', 'wiki/Old bell rope.html'] }),
    ['Old bell', 'Old bell tower', 'Old bell rope', 'Old bell boat']);
  assert.deepEqual(found([...list, row('Labelled')], 'bel', { recent: ['wiki/Labelled.html'] }).at(-1), 'Labelled', 'recency never lifts a level');
});

test('a note is listed once, by its best match', () => {
  const list = [row('Quay', ['Harbour quay', 'Quay', 'Stone quay steps']), row('Old steps by the quay', ['Quay stair', 'Quay'])];
  assert.deepEqual(match(list, 'quay').map((m) => [m.row.title, m.alias]), [['Quay', null], ['Old steps by the quay', 'Quay']]);
  assert.deepEqual(match(list, 'stone').map((m) => [m.row.title, m.alias]), [['Quay', 'Stone quay steps']]);
});

test('ranges sit on word starts and runs before scattered letters', () => {
  assert.deepEqual(marked(rows('Cabot bell tower'), 'bt'), ['Cabot [b]ell [t]ower']);
  assert.deepEqual(marked(rows('On top nets'), 'nts'), ['On top [n]e[ts]']);
  assert.deepEqual(marked(rows('Swan water'), 'wa'), ['Swan [wa]ter']);
  assert.deepEqual(marked(rows('Watergate'), 'ate'), ['W[ate]rgate']);
  assert.deepEqual(marked(rows('Low water'), 'lowwat'), ['[Low] [wat]er']);
  // a space in the query parts its words and is no letter to find
  assert.deepEqual(marked(rows('Lowwater'), 'low wat'), ['[Lowwat]er']);
  assert.deepEqual(marked(rows('Bat tower'), 'bt'), ['[B]at [t]ower']);
  // a run of letters beats the same letters scattered before it
  assert.deepEqual(marked(rows('Faxby Oxyden key'), 'xyk'), ['Faxby O[xy]den [k]ey']);
  // the s after an apostrophe starts no word, so a name with a word in s comes first
  assert.deepEqual(marked(rows("Tom's", 'Old sail'), 's'), ['Old [s]ail', "Tom'[s]"]);
});

test('a name is matched through capitals, accents and curly quotes, and ranges stay in the written text', () => {
  assert.deepEqual(marked(rows('Café au lait'), 'cafe'), ['[Café] au lait']);
  assert.deepEqual(marked(rows('Cafe\u0301 au lait'), 'CAFÉ'), ['[Cafe\u0301] au lait']);
  assert.deepEqual(marked(rows('The keeper’s log'), "keeper's"), ['The [keeper’s] log']);
  assert.deepEqual(marked(rows('ﬁsh   quay'), 'fish quay'), ['[ﬁsh   quay]']);
});

test('an empty query lists the recent first, then the most recently changed, with nothing underlined', () => {
  const list = [row('Anchor', [], 10), row('Buoy', [], 30), row('Cleat', [], 20), row('Dory', [], 5)];
  const got = match(list, '  ', { recent: ['wiki/Dory.html', 'wiki/Gone.html', 'wiki/Anchor.html'] });
  assert.deepEqual(got.map((m) => [m.row.title, m.alias, m.ranges]), [['Dory', null, []], ['Anchor', null, []], ['Buoy', null, []], ['Cleat', null, []]]);
  assert.deepEqual(found(list, ''), ['Buoy', 'Cleat', 'Anchor', 'Dory']);
});

test('the limit keeps the best', () => {
  const list = rows('Europe', 'Rope walk', 'Rope');
  assert.deepEqual(found(list, 'rope', { limit: 2 }), ['Rope', 'Rope walk']);
  assert.deepEqual(found(list, '', { limit: 1 }).length, 1);
  assert.equal(found(Array.from({ length: 60 }, (_, i) => row(`Rope ${i}`)), 'rope').length, 50);
});

const [WAVE, BOAT] = ['\u{1F30A}', '\u{1F6A3}'];

test('letters of two units shift nothing: words start where they stand and ranges hold whole letters', () => {
  assert.deepEqual(found(rows('Prologue', `${WAVE}${WAVE}${WAVE} Log`), 'log'), [`${WAVE}${WAVE}${WAVE} Log`, 'Prologue']);
  assert.deepEqual(marked(rows(`${WAVE}${WAVE}${WAVE}${WAVE} low tide`), 'tide low'), [`${WAVE}${WAVE}${WAVE}${WAVE} [low] [tide]`]);
  assert.deepEqual(marked(rows(`${WAVE}${BOAT} tide`), 'td'), [`${WAVE}${BOAT} [t]i[d]e`]);
  assert.deepEqual(marked(rows(`${BOAT}x${WAVE}y`), `${WAVE}y`), [`${BOAT}x[${WAVE}y]`]);
  assert.deepEqual(marked(rows(`${BOAT}x${WAVE}yz`), `${BOAT}${WAVE}z`), [`[${BOAT}]x[${WAVE}]y[z]`]);
  // the first unit of one letter and the second of another are no letter of the name
  assert.deepEqual(found(rows('\u{1F30A}\u{1F6A3}'), '\u{1F2A3}'), []);
  assert.deepEqual(found(rows(`Low ${WAVE}`), '\ud83c'), [], 'half a letter is in no name');
});

/** Every order of a list. */
const orders = <T>(list: readonly T[]): T[][] => (list.length < 2 ? [[...list]]
  : list.flatMap((x, i) => orders(list.filter((_, j) => j !== i)).map((rest) => [x, ...rest])));

test('the letters under the ranges are the query, in random names of awkward letters', () => {
  const pieces = ['The', 'A', 'an', 'Tide', `${WAVE}`, `Lo${WAVE}w`, `${BOAT}Bell`, 'Cafe\u0301', 'a\u0300', '\u00c9tale', 'keeper\u2019s', '&', '(wet)', '\u3000Rope', '\u00a0Quay', 'neap-ebb', '  low', '\u{1D166}Clef\u{1D167}'];
  let state = 97;
  const below = (n: number) => (state = (state * 48271) % 2147483647) % n;
  const name = () => Array.from({ length: 1 + below(4) }, () => pieces[below(pieces.length)]).join(' ');
  const queryFrom = (text: string) => {
    const kind = below(3);
    if (kind === 0) return text.slice(below(3), 3 + below(text.length)).toWellFormed().replaceAll('\ufffd', '');
    if (kind === 1) return Array.from(text).filter(() => below(3) === 0).join('');
    return orders(text.split(/\s+/).slice(0, 3)).at(-1)!.map((w) => Array.from(w).slice(0, 1 + below(4)).join('')).join(' ');
  };
  const levels = new Map<string, number>();
  for (let i = 0; i < 6000; i++) {
    const list = [row(name(), [name()])];
    const query = queryFrom(list[0]!.title);
    const text = foldQuery(query);
    if (!text) continue;
    for (const m of match(list, query)) {
      const written = m.alias ?? m.row.title;
      const at = `${JSON.stringify(query)} in ${JSON.stringify(written)}: ${JSON.stringify(m.ranges)}`;
      let end = 0;
      for (const [from, to] of m.ranges) {
        assert.ok(from >= end && to > from && to <= written.length, at);
        assert.ok(written.slice(from, to).isWellFormed(), at);
        end = to;
      }
      const picked = m.ranges.map(([from, to]) => foldQuery(written.slice(from, to))).join('').replaceAll(' ', '');
      const words = text.split(' ').map((w) => w.replace(/^[^\p{L}\p{N}\p{So}]+|[^\p{L}\p{N}\p{So}\p{M}]+$/gu, '')).filter(Boolean);
      const kind = picked === text.replaceAll(' ', '') ? 'letters' : orders(words).some((o) => o.join('') === picked) ? 'words' : 'neither';
      assert.notEqual(kind, 'neither', at);
      levels.set(kind, (levels.get(kind) ?? 0) + 1);
    }
  }
  assert.ok(levels.get('letters')! > 1000 && levels.get('words')! > 100, JSON.stringify([...levels]));
});

test('punctuation round a query word is passed over, and a word of nothing else', () => {
  assert.deepEqual(marked(rows('Neap & Ebb'), 'ebb & neap'), ['[Neap] & [Ebb]']);
  assert.deepEqual(marked(rows('Neap and Ebb'), 'neap & ebb'), ['[Neap] and [Ebb]']);
  assert.deepEqual(marked(rows('Roads (wet)'), '(wet) roads'), ['[Roads] ([wet])']);
  assert.deepEqual(marked(rows('Tide Low'), '"low \u2019tide'), ['[Tide] [Low]']);
  for (const typed of ['"low tide"', 'low tide.', 'low, tide', '(low) tide?']) assert.deepEqual(marked(rows('Tide, low', 'Slow tide'), typed), ['[Tide], [low]'], typed);
  // inside a word it is still a letter to find
  assert.deepEqual(marked(rows('Half-light', 'Half light'), 'half-l'), ['[Half-l]ight']);
  // a query of punctuation alone looks for it, and finds no name without it
  assert.deepEqual(marked(rows('Neap & Ebb', 'Tide'), '&'), ['Neap [&] Ebb']);
  assert.deepEqual(marked(rows('Neap & (Ebb)', 'Tide'), '& ('), ['Neap [& (]Ebb)']);
});

test('a leading the, a or an is passed over, unless the query begins with it', () => {
  const list = [row('Old lighthouse'), row('The lighthouse keeper'), row('Lighthouse glass'), row('Delight', ['An  Lighthouse'])];
  assert.deepEqual(marked(list, 'lighthouse'), ['An  [Lighthouse]', '[Lighthouse] glass', 'The [lighthouse] keeper', 'Old [lighthouse]']);
  assert.deepEqual(marked(rows('Bell', 'The Bell', 'Bell rope'), 'the bell'), ['[The Bell]']);
  assert.deepEqual(marked(rows('Over the sea', 'The sea', 'Theatre'), 'the'), ['[The] sea', '[The]atre', 'Over [the] sea']);
  // typing the article keeps the row in its place at every letter
  for (const typed of ['t', 'th', 'the', 'the ', 'the l']) assert.equal(found(rows('Go there', 'The lighthouse'), typed)[0], 'The lighthouse', typed);
  assert.deepEqual(marked(rows('A rope', 'Anchor'), 'a'), ['[A]nchor', '[A] rope']);
  // no more than the one word goes, and never the whole name
  assert.deepEqual(found(rows('The', 'The A road'), 'road'), ['The A road']);
  assert.deepEqual(marked(rows('The A road', 'A road'), 'a road'), ['[A road]', 'The [A road]']);
  // a name is the whole of what was typed only with its small word typed too
  assert.deepEqual(found([{ ...row('The bell'), words: WRITTEN }, row('Bell')], 'bell'), ['Bell', 'The bell']);
  // the alphabet decides without the small word
  assert.deepEqual(found(rows('Bell zinc', 'The bell a', 'A bell cup', 'Bell boat'), 'bell'), ['The bell a', 'Bell boat', 'A bell cup', 'Bell zinc']);
  assert.deepEqual(found(rows('Old bell zinc', 'The old bell a', 'An old bell cup', 'Old bell quay'), 'bell'), ['Old bell quay', 'Old bell zinc', 'The old bell a', 'An old bell cup']);
});

test('the first place of a note opened twice is the one that counts', () => {
  const list = rows('Old bell a', 'Old bell b', 'Old bell c');
  const recent = ['c', 'b', 'b', 'c', 'c'].map((end) => `wiki/Old bell ${end}.html`);
  assert.deepEqual(found(list, 'bell', { recent }), ['Old bell c', 'Old bell b', 'Old bell a']);
  assert.deepEqual(found(list, '', { recent }), ['Old bell c', 'Old bell b', 'Old bell a']);
});

test('a name of any length is matched', () => {
  assert.equal(match([row('Tide', [`b${' ab'.repeat(70_000)}`])], 'bbb').length, 1);
});

test('notes of one title in different folders come in one order, whatever order the rows came in', () => {
  const list = ['wiki/Ports/Log.html', 'wiki/Log.html', 'lore/Log.html', 'wiki/Ashore/Log.html'].map((id) => ({ ...row('Log', ['Diary']), id }));
  const wanted = ['lore/Log.html', 'wiki/Ashore/Log.html', 'wiki/Log.html', 'wiki/Ports/Log.html'];
  for (const rowsIn of [list, list.toReversed()]) {
    for (const query of ['', 'log', 'diary']) assert.deepEqual(match(rowsIn, query).map((m) => m.row.id), wanted, query);
  }
});
