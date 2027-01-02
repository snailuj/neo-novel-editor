// Rules for the list of notes that have suggestions typed in them (pages/typed.ts):
// - every ordinary HTML note of every tree with a typed mark is listed, with how many it
//   holds, in the order the pages list; a note with none, and NEO's own pages, are not;
// - a note is read again only when its file has changed, so asking often costs no reading;
// - a note that does not read is logged and left out, and the rest are still listed.
import assert from 'node:assert/strict';
import { rmSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { noteAfter, typedNotes } from '../../src/hoard/pages/typed.ts';
import { pagesLibrary } from './pages-support.ts';

const note = (body: string) => `<!doctype html>\n<title>x</title>\n<body>\n${body}\n</body>\n`;
const WET = note('<p>{++wet++} and {--dry--}</p>');

function counted(t: { after(fn: () => void): void }) {
  const lib = pagesLibrary(t);
  const reads: string[] = [];
  const list = typedNotes({
    list: () => lib.store.list(),
    read: async (id) => {
      reads.push(id);
      if (id.includes('Broken')) throw new Error('it is locked');
      return lib.store.read(id);
    },
  }, lib.log as never);
  return { ...lib, reads, list };
}

test('notes with typed suggestions are listed with their counts, whatever tree they are in', async (t) => {
  const { put, list } = counted(t);
  for (const tree of ['wiki', 'lore', 'projects', 'sources', 'writing', 'inbox']) put(`${tree}/Deep/Tide.html`, WET);
  put('lore/Calm.html', note('<p>Nothing {here}.</p>'));
  put('lore/Code.html', note('<p><code>{++x++}</code></p>'));
  put('wiki/Own.html', '<p>{++a page of NEO\'s own++}</p>');
  assert.deepEqual(await list(), ['inbox', 'lore', 'projects', 'sources', 'wiki', 'writing'].map((tree) => ({ id: `${tree}/Deep/Tide.html`, title: 'Tide', count: 2 })));
});

test('a note is read once until its file changes, and one that is gone leaves the list', async (t) => {
  const { library, put, list, reads } = counted(t);
  put('lore/A.html', WET);
  put('lore/B.html', WET);
  await list();
  assert.equal((await list()).length, 2);
  assert.deepEqual(reads, ['lore/A.html', 'lore/B.html']);
  // the same length, at another time
  put('lore/A.html', WET.replace('{--dry--}', '{==dry=}!'));
  utimesSync(path.join(library, 'lore/A.html'), 1, 1);
  rmSync(path.join(library, 'lore/B.html'));
  assert.deepEqual(await list(), [{ id: 'lore/A.html', title: 'A', count: 1 }]);
  assert.deepEqual(reads.slice(2), ['lore/A.html']);
});

test('a note that does not read is logged and the rest are listed', async (t) => {
  const { put, list, logged } = counted(t);
  put('lore/Broken.html', WET);
  put('lore/Whole.html', WET);
  assert.deepEqual((await list()).map((n) => n.id), ['lore/Whole.html']);
  assert.equal(logged('pages.typed: a note does not read, so its suggestions are not counted').length, 1);
});

test('the note after one is the next in the list, round to the first, and never the same one', () => {
  const [a, b, c] = ['lore/A.html', 'lore/B.html', 'lore/C.html'].map((id) => ({ id, title: id, count: 1 }));
  assert.equal(noteAfter([a!, b!, c!], 'lore/A.html'), b);
  assert.equal(noteAfter([a!, c!], 'lore/B.html'), c);
  assert.equal(noteAfter([a!, b!], 'lore/C.html'), a);
  assert.equal(noteAfter([a!], 'lore/A.html'), null);
  assert.equal(noteAfter([], 'lore/A.html'), null);
});
