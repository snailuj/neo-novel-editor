// Rule: of the notes handed in, every one that fits what is typed is in the list and no other is; the
// likely one is first until letters say otherwise, and the row that makes a note is there, and last.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { choicesFor } from '../../src/palette/choose-list.ts';

const row = (title: string, folder = 'projects', aliases: string[] = []) => ({ id: `${folder}/${title}.html`, title, folder, aliases, words: 100, mtime: 0 });
const rows = [row('Salt road'), row('Low Water'), row('Harbour guide', 'projects/Town'), row('Ferry timetable', 'projects', ['Boat times'])];
const make = 'Make a new hub named “Low Water”';
const list = (typed: string, more: object = {}) => choicesFor({ rows, first: null, now: null, make, ...more }, typed).map(({ words, place }) => [words, place].filter(Boolean).join(' | '));

test('with nothing typed the likely note is first with why, the others by name, and the row that makes one last', () => {
  assert.deepEqual(list(''), ['Ferry timetable', 'Harbour guide | Projects / Town', 'Low Water', 'Salt road', make]);
  assert.deepEqual(list('', { first: { id: 'projects/Salt road.html', why: 'Has the book’s name' } }), ['Salt road | Has the book’s name', 'Ferry timetable', 'Harbour guide | Projects / Town', 'Low Water', make]);
  assert.deepEqual(list('', { now: { id: 'projects/Low Water.html', why: 'The hub now' } })[2], 'Low Water | The hub now');
  assert.deepEqual(list('', { first: { id: 'projects/no-such.html', why: 'x' } }), list(''), 'one that is not there is not made up');
});

test('letters choose among them by the name, an old one too, and the best is first whatever was likely', () => {
  const first = { id: 'projects/Salt road.html', why: 'Has the book’s name' };
  assert.deepEqual(list('low', { first }), ['Low Water', make]);
  assert.deepEqual(list('boat', { first }), ['Boat times | Old name, in Ferry timetable', make]);
  assert.deepEqual(list('sal', { first }), ['Salt road | Has the book’s name', make]);
  assert.deepEqual(list('zzz', { first }), [make]);
});

test('the letters found are marked, and each row says what it is', () => {
  const [found, last] = choicesFor({ rows, first: null, now: null, make }, 'water');
  assert.deepEqual([found!.id, found!.ranges], ['projects/Low Water.html', [[4, 9]]]);
  assert.deepEqual([last!.id, last!.ranges], [null, []]);
});
