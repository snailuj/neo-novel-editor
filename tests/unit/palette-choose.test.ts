// Rules for choosing one note of a few (palette/choose-list.ts):
// - every note handed in that fits what is typed is in the list and no other is; the likely one is
//   first until letters say otherwise; and the row that makes a note is there, and last;
// - a row reads as it does in "Go to a note or book" (go-list.ts), the open book's hub in both.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { choicesFor, type NoteChoice } from '../../src/palette/choose-list.ts';
import { all, listed, type Item } from '../../src/palette/go-list.ts';

const row = (title: string, folder = 'projects', aliases: string[] = []) => ({ id: `${folder}/${title}.html`, title, folder, aliases, words: 100, mtime: 0 });
const rows = [row('Salt road'), row('Low Water'), row('Harbour guide', 'projects/Town'), row('Ferry timetable', 'projects', ['Boat times'])];
const make = { words: 'Make a new hub named “Low Water”', place: 'In Projects' };
const says = ({ name, under, place }: Item) => [name, under, place].filter(Boolean).join(' | ');
const list = (typed: string, more: Partial<NoteChoice> = {}) => choicesFor({ rows, first: null, hub: null, make, ...more }, typed).map(says);
const MAKE = 'Make a new hub named “Low Water” | In Projects';
const likely = (id: string) => ({ first: { id, place: (folder: string) => `Has the book’s name, in ${folder}` } });

test('with nothing typed the likely note is first with why, the others by name, and the row that makes one last', () => {
  assert.deepEqual(list(''), ['Ferry timetable | Projects', 'Harbour guide | Projects / Town', 'Low Water | Projects', 'Salt road | Projects', MAKE]);
  assert.deepEqual(list('', likely('projects/Salt road.html')), ['Salt road | Has the book’s name, in Projects', 'Ferry timetable | Projects', 'Harbour guide | Projects / Town', 'Low Water | Projects', MAKE]);
  assert.deepEqual(list('', likely('projects/no-such.html')), list(''), 'one that is not there is not made up');
  assert.deepEqual(list('', { rows: [] }), [MAKE]);
});

test('letters choose among them by the name, an old one too, and the best is first whatever was likely', () => {
  const first = likely('projects/Salt road.html');
  assert.deepEqual(list('low', first), ['Low Water | Projects', MAKE]);
  assert.deepEqual(list('boat', first), ['Boat times | Old name, in Ferry timetable | Projects', MAKE]);
  assert.deepEqual(list('sal', first), ['Salt road | Has the book’s name, in Projects', MAKE]);
  assert.deepEqual(list('zzz', first), [MAKE]);
});

test('the letters found are marked, and each row says what it is', () => {
  const [found, last] = choicesFor({ rows, first: null, hub: null, make }, 'water');
  assert.deepEqual([found!.kind, found!.id, found!.ranges], ['note', 'projects/Low Water.html', [[4, 9]]]);
  assert.deepEqual([last!.kind, last!.ranges], ['make', []]);
});

test('the open book\'s hub says so with its folder, by whatever name it is found, the same here as in "Go to a note or book"; no other note does', () => {
  const library = all(rows, [{ id: 'book-low', title: 'Low Water' }], [], String);
  const both = (typed: string, hub: string | null) => [
    choicesFor({ rows, first: null, hub, make }, typed), listed(library, typed, [], [], hub),
  ].map((items) => items.filter(({ kind }) => kind === 'note').map(says));
  for (const [typed, id, said] of [
    ['low water', 'projects/Low Water.html', 'Low Water | The book’s hub, in Projects'],
    ['harb', 'projects/Town/Harbour guide.html', 'Harbour guide | The book’s hub, in Projects / Town'],
    ['boat', 'projects/Ferry timetable.html', 'Boat times | Old name, in Ferry timetable | The book’s hub, in Projects'],
  ] as const) {
    assert.deepEqual(both(typed, id), [[said], [said]], typed);
    for (const other of [null, 'projects/Salt road.html']) assert.ok(both(typed, other).flat().every((words) => !words.includes('hub')), `${typed}, hub ${other}`);
  }
  assert.equal(listed(library, 'low water', [], [], 'projects/Low Water.html').filter((item) => says(item).includes('hub')).length, 1, 'the book itself is no hub');
});
