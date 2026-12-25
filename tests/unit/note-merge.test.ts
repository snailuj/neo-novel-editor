// Rule: two changes to one note are both kept when they are in different places, and never
// guessed at when they are not: the answer is null, or a page that holds both changes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linesAdded, merge, pickUp, standing } from '../../src/hoard/wiki/note-merge.ts';

const BASE = '<h1>Harbour</h1>\n<p>The wall is timber.</p>\n<ul>\n<li>Boats</li>\n<li>Ropes</li>\n</ul>\n';
const swap = (from: string, to: string) => {
  assert.ok(BASE.includes(from), from);
  return BASE.replace(from, to);
};

test('changes in different places are both kept, whichever came first', () => {
  const [mine, theirs] = [swap('timber', 'stone'), swap('Ropes', 'Nets')];
  const both = mine.replace('Ropes', 'Nets');
  assert.equal(merge(BASE, mine, theirs), both);
  assert.equal(merge(BASE, theirs, mine), both);
});

test('one side unchanged, or both alike, is the other side', () => {
  const mine = swap('timber', 'stone');
  assert.equal(merge(BASE, mine, BASE), mine);
  assert.equal(merge(BASE, BASE, mine), mine);
  assert.equal(merge(BASE, mine, mine), mine);
});

test('changes in the same place, or touching, are not guessed at', () => {
  assert.equal(merge(BASE, swap('timber', 'stone'), swap('timber', 'brick')), null);
  assert.equal(merge(BASE, swap('wall is', 'wall was'), swap('The wall is timber', 'Gone')), null);
  assert.equal(merge('<p>ab</p>', '<p>aXb</p>', '<p>aYb</p>'), null, 'two insertions at one point');
  assert.equal(merge('<p>ab</p>', '<p>Xb</p>', '<p>aYb</p>'), null, 'a deletion that ends where an insertion is');
});

// Sent-Words-Are-Looked-For: a save that was sent and never answered is 'in' the file when the
//   file has the words it added, whatever else has changed there since, and 'out' only when the
//   lines it changed read as they did before it. Anything else cannot be told.
const NOTE = '<body>\n<p>Alpha.</p>\n<p>Bravo.</p>\n<p>Charlie.</p>\n</body>\n';
const SENT = NOTE.replace('Bravo.', 'Bravo. Mine.');
const wall = (words: string, rest = '') => `<body>\n<h1>Harbour</h1>\n<p>${words}</p>\n<p>The boats are new.${rest}</p>\n</body>\n`;

test('a sent change is in a file that has it, whatever was changed elsewhere in it', () => {
  assert.equal(standing(NOTE, SENT, SENT), 'in');
  assert.equal(standing(NOTE, SENT, SENT.replace('Charlie.', 'Charlie. Theirs.')), 'in');
  assert.equal(standing(NOTE, SENT, SENT.replace('Alpha.', 'Alpha. Theirs.').replace('Charlie.', 'Theirs.')), 'in');
  // all on one line
  const flat = (html: string) => html.replaceAll('\n', '');
  assert.equal(standing(flat(NOTE), flat(SENT), flat(SENT).replace('Charlie.', 'Charlie. Theirs.')), 'in');
  // words taken out, and a paragraph taken out
  assert.equal(standing(SENT, NOTE, NOTE.replace('Alpha.', 'Theirs.').replace('Charlie.', 'Theirs.')), 'in');
  assert.equal(standing(NOTE, NOTE.replace('<p>Bravo.</p>\n', ''), NOTE.replace('<p>Bravo.</p>\n', '').replace('Alpha.', 'Theirs.')), 'in');
});

test('a sent change is in a file that has its words, though their own line was changed again', () => {
  const [was, sent] = [wall('The wall is old.'), wall('The wall is old. It leans.')];
  assert.equal(standing(was, sent, wall('The long wall is old. It leans.')), 'in');
  assert.equal(standing(was, sent, wall('The wall is old. It leans. Theirs.')), 'in');
  assert.equal(standing(was, sent, wall('The long wall is old. It leans.', ' Theirs.')), 'in');
  assert.equal(standing(wall('The wall is old'), wall('The wall is old grey'), wall('The long wall is old grey')), 'in');
  // one long line with breaks in it
  const lines = 'The wall is old.<br>The boats are new.<br>The gate is shut.';
  assert.equal(standing(lines, lines.replace('new.', 'new. It leans.'), lines.replace('new.', 'new. It leans.').replace('shut.', 'shut. Theirs.')), 'in');
  // only space was put in: there are no words to look for
  assert.equal(standing(was, was.replace('</h1>\n', '</h1>\n\n'), was.replace('new.', 'new. Theirs.')), 'in');
});

test('a sent change is out of a file whose lines read as before it', () => {
  assert.equal(standing(NOTE, SENT, NOTE), 'out');
  assert.equal(standing(NOTE, SENT, NOTE.replace('Alpha.', 'Theirs.')), 'out');
  assert.equal(standing(NOTE, SENT, NOTE.replace('Charlie.', 'Theirs.')), 'out');
  assert.equal(standing(NOTE, SENT, NOTE.replace('Alpha.', 'Theirs.').replace('Charlie.', 'Theirs.')), 'out');
  // a paragraph taken out here is back, or was never taken out
  assert.equal(standing(NOTE, NOTE.replace('<p>Bravo.</p>\n', ''), NOTE.replace('Alpha.', 'Theirs.')), 'out');
  // a second paragraph the same as one there already
  const twice = NOTE.replace('<p>Bravo.</p>\n', '<p>Bravo.</p>\n<p>Bravo.</p>\n');
  assert.equal(standing(NOTE, twice, NOTE.replace('Alpha.', 'Theirs.')), 'out');
  assert.equal(standing(NOTE, twice, twice.replace('Alpha.', 'Theirs.')), 'in');
});

test('a sent change that may be in the file in part, or was written over, is not guessed at', () => {
  assert.equal(standing(NOTE, SENT, SENT.replace('Mine.', 'Theirs.')), 'unsure');
  assert.equal(standing(NOTE, SENT, '<body>\n<p>Another note.</p>\n</body>\n'), 'unsure');
  // a paragraph moved: every line is there either way
  assert.equal(standing(NOTE, NOTE.replace('<p>Alpha.</p>\n<p>Bravo.</p>', '<p>Bravo.</p>\n<p>Alpha.</p>'), NOTE.replace('Charlie.', 'Theirs.')), 'unsure');
  // its spelling put right elsewhere
  assert.equal(standing(wall('The wall is old.'), wall('The wall is old. It leens badly.'), wall('The wall is old. It leans badly.')), 'unsure');
  // a paragraph of its own, its spelling put right elsewhere, with a word left of it or none
  const own = (words: string, title = 'Harbour') => wall(`The wall is old.</p>\n<p>${words}`).replace('Harbour', title);
  assert.equal(standing(wall('The wall is old.'), own('It leens.'), own('It leans.', 'Old Harbour')), 'unsure');
  assert.equal(standing(wall('The wall is old.'), own('Leening.'), own('Leaning.')), 'unsure');
  // taken from its place, and some of it put in another
  assert.equal(standing(wall('The wall is old.'), wall('The wall is old. It leans. It hums.'), wall('The wall is old.', ' It hums.')), 'unsure');
  // one word, on a line that has another like it now
  assert.equal(standing(wall('The wall is old.'), wall('The wall is old. Grey.'), wall('The wall is old.', ' Grey.')), 'unsure');
});

// Kept-Words-Never-Double-Or-Wipe: whatever became of a note after its last save was sent, the
//   text offered has nothing twice that was typed once, and has all that was written elsewhere.
const count = (text: string, words: string) => text.split(words).length - 1;
const MINE = ' It leans. It hums.';
const EACH: Record<string, (html: string) => string> = {
  'nothing': (html) => html,
  'the start of the line': (html) => html.replace('The wall', 'THEIRS wall'),
  'the end of the line': (html) => html.replace(/(<p>.*?)<\/p>/, '$1 THEIRS</p>'),
  'the line before': (html) => html.replace('Harbour', 'THEIRS'),
  'the line after': (html) => html.replace('new.', 'new. THEIRS'),
  'the lines around': (html) => html.replace('Harbour', 'THEIRS').replace('new.', 'new. THEIRS'),
  'its line and another': (html) => html.replace('The wall', 'THEIRS wall').replace('new.', 'new. THEIRS'),
  'its words, in part': (html) => html.replace(' It leans.', ' THEIRS'),
  'its place': (html) => html.replace(' It hums.', '').replace('new.', 'new. It hums. THEIRS'),
  'all of it': () => wall('THEIRS.'),
};
for (const [how, change] of Object.entries(EACH)) {
  for (const landed of [true, false]) {
    for (const more of ['', ' It creaks.']) {
      test(`words kept as NEO closed are neither doubled nor written over others: ${how} changed, the save ${landed ? 'landed' : 'did not'}${more && ', more typed since'}`, () => {
        const base = wall('The wall is old.');
        const sent = wall(`The wall is old.${MINE}`);
        const typed = wall(`The wall is old.${MINE}${more}`);
        const file = change(landed ? sent : base);
        const got = pickUp({ base, sent, typed }, file);
        assert.equal(count(got.text, 'THEIRS'), count(file, 'THEIRS'), got.text);
        for (const words of ['It leans.', 'It hums.', 'It creaks.', 'The boats are new.']) assert.ok(count(got.text, words) <= 1, got.text);
        // nothing typed is dropped: it is in the text, or stands beside it
        const all = got.text + got.beside.join('');
        for (const words of ['It leans.', 'It hums.', ...(more ? ['It creaks.'] : [])]) assert.ok(all.includes(words), `${words} in ${all}`);
        // words that may have been in the file and gone go back only when the writer says so
        if (count(got.text, 'It leans.') > count(file, 'It leans.')) assert.ok(got.ask);
      });
    }
  }
}

test('the lines a change added are those beside the note', () => {
  assert.deepEqual(linesAdded(NOTE, SENT), ['<p>Bravo. Mine.</p>']);
  assert.deepEqual(linesAdded(NOTE, NOTE.replace('<p>Bravo.</p>\n', '')), []);
});
