// Rules for the note matcher:
// - Best-Match-First: exact, then starts with, then every query word starts a word, then
//   contains, then letters in order; a title before an old name at the same level; then the
//   most recently opened, then the shorter, then the alphabet, whatever order the rows came in;
// - Once-Per-Note: a note is listed once, by its best match;
// - Underline-What-Was-Typed: ranges are offsets in the name as written, on word starts and
//   runs before scattered letters;
// - Empty-Query-Lists-The-Recent: recently opened first, then the most recently changed.
// Every name here is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { match, type MatchOptions } from '../../src/hoard/names/match.ts';
import type { NameRow } from '../../src/hoard/names/types.ts';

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
});

test('at one level a title comes before an old name, then the recent, the shorter and the alphabet', () => {
  const list = [row('Bell tower'), row('Bell rope'), row('Bell boat'), row('Buoy', ['Bell'])];
  assert.deepEqual(found(list, 'bel'), ['Bell boat', 'Bell rope', 'Bell tower', 'Bell']);
  assert.deepEqual(found(list, 'bel', { recent: ['wiki/Buoy.html', 'wiki/Bell tower.html', 'wiki/Bell rope.html'] }),
    ['Bell tower', 'Bell rope', 'Bell boat', 'Bell']);
  assert.deepEqual(found(list, 'bell', { recent: ['wiki/Bell tower.html'] }), ['Bell', 'Bell tower', 'Bell boat', 'Bell rope'], 'recency never lifts a level');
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
