// What a capture becomes: its title, its file name and the page it is written as.
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPath } from '../../../server/paths.ts';
import { compose, fileName, numbered, stamped } from '../../../src/web/capture-page.ts';
import { addItem, readCapture, tick } from '../../../src/web/capture-read.ts';
import { isHtmlNote, noteBlocks, noteProperties } from '../../../src/librarian/html-note.ts';

const at = new Date(2026, 11, 24, 22, 47);
const note = (text: string) => compose(text, false, at)!;
const list = (text: string) => compose(text, true, at)!;

test('a note is one paragraph per line that holds words, in the agreed shape', () => {
  assert.equal(note('First paragraph.\n\n  Second & last <b>.  \n   \n').html, [
    '<!doctype html>', '<meta charset="utf-8">', '<title>First paragraph.</title>', '<meta name="created" content="2026-12-24">', '<body>',
    '<p>First paragraph.</p>', '<p>Second &amp; last &lt;b&gt;.</p>', '',
  ].join('\n'));
});

test('a list is one box per line that holds words, in the agreed shape', () => {
  assert.equal(list('Shopping:\nMilk\n[x] Bread\n').html, [
    '<!doctype html>', '<meta charset="utf-8">', '<title>Shopping</title>', '<meta name="created" content="2026-12-24">', '<body>',
    '<ul>', '<li><input type="checkbox"> Milk</li>', '<li><input type="checkbox" checked> Bread</li>', '</ul>', '',
  ].join('\n'));
});

test('a page carries its id on a last line of its own, which no reader takes for a word or a property', () => {
  for (const [plain, words] of [[note('Call Bob\nabout tea').html, ['Call Bob', 'about tea']], [list('Shopping:\nMilk\nBread').html, ['Milk', 'Bread']]] as const) {
    const html = stamped(plain, 'ab12');
    assert.equal(html, `${plain}<!-- capture ab12 -->\n`);
    assert.deepEqual(readCapture(html), readCapture(plain), 'the phone reads the same page');
    assert.deepEqual(readCapture(html)!.lines.map((line) => line.text), words);
    assert.equal(isHtmlNote(html), true);
    assert.deepEqual(noteProperties(html), noteProperties(plain), 'and so does the desktop');
    assert.deepEqual(noteBlocks(html), noteBlocks(plain));
  }
  const html = list('Shopping:\nMilk').html;
  assert.equal(tick(stamped(html, 'ab12'), 0, true), stamped(tick(html, 0, true)!, 'ab12'));
  assert.equal(addItem(stamped(html, 'ab12'), 'Tea'), stamped(addItem(html, 'Tea')!, 'ab12'));
});

test('a list is named by a first line ending in a colon, and by the day when there is none', () => {
  const items = (text: string) => [...list(text).html.matchAll(/<li><input[^>]*> (.*)<\/li>/g)].map((m) => m[1]);
  assert.equal(list('Shopping:\nMilk').title, 'Shopping');
  assert.deepEqual(items('Shopping:\nMilk'), ['Milk']);
  assert.equal(list('Milk\nEggs:\nTea').title, 'List Thursday 24 December');
  assert.deepEqual(items('Milk\nEggs:\nTea'), ['Milk', 'Eggs:', 'Tea'], 'only the first line can be the title');
  assert.equal(list('\n - Shopping :\nMilk').title, 'Shopping');
  assert.equal(list(':\nMilk').title, 'List Thursday 24 December', 'a colon alone names nothing');
  assert.deepEqual(items(':\nMilk'), ['Milk']);
  assert.deepEqual(items('Shopping:'), [], 'a list may start empty and be filled in the shop');
});

test('a list marker is dropped wherever a line starts with one, and a line that is only a marker is no item', () => {
  const items = (text: string) => [...list(text).html.matchAll(/<li><input type="checkbox"( checked)?> (.*)<\/li>/g)].map((m) => (m[1] ? '+' : '') + m[2]);
  assert.deepEqual(items('- Milk\n* Bread\n\u2022 Tea\n[ ] Eggs\n[] Oats\n- [ ] Rice\n- [x] Salt\n[X] Oil'), ['Milk', 'Bread', 'Tea', 'Eggs', 'Oats', 'Rice', '+Salt', '+Oil']);
  assert.deepEqual(items('-\n- \n[ ]\n- [ ] \nMilk'), ['Milk']);
  assert.deepEqual(items('-5 bulbs\n*nice* tea\n[big] pot'), ['-5 bulbs', '*nice* tea', '[big] pot'], 'only a marker followed by a space is one');
  assert.match(note('- Milk').html, /<p>- Milk<\/p>/, 'a note keeps every character');
});

test('text with no words in it is nothing to save', () => {
  for (const text of ['', ' \n\t\n ']) for (const asList of [false, true]) assert.equal(compose(text, asList, at), null);
  assert.equal(compose('- \n[ ]', true, at), null);
});

test('the title of a note is its first line, cut at a word', () => {
  assert.equal(note('Call the vet\nabout Rosie').title, 'Call the vet');
  const long = 'The lighthouse keeper counts the boats out at dusk and counts them in again at dawn';
  assert.equal(note(long).title, 'The lighthouse keeper counts the boats out at dusk and');
  assert.match(note(long).html, new RegExp(`<p>${long}</p>`), 'the words themselves are whole');
});

test('a file name keeps the words and loses only what a disk refuses', () => {
  const name = (first: string) => fileName(first, at);
  assert.equal(name('Ideas: what / if? "Yes" <b>*|\\'), 'Ideas what if Yes b');
  assert.equal(name('...and then.  '), 'and then');
  assert.equal(name('Tea\tand\u00a0  cake'), 'Tea and cake');
  assert.equal(name('Novin\u2019a caf\u0065\u0301'), 'Novin\u2019a caf\u00e9', 'one spelling of an accent');
  assert.equal(name('x'.repeat(80)), 'x'.repeat(60), 'one long word is cut where it must be');
  assert.equal(name('\u{1f34e}'.repeat(80)), '\u{1f34e}'.repeat(60), 'never through the middle of a character');
  for (const empty of ['???', '...', '\u200b', '/']) assert.equal(name(empty), 'Note 2026-12-24 22.47', JSON.stringify(empty));
  assert.equal(numbered('Shopping', 1), 'inbox/Shopping.html');
  assert.equal(numbered('Shopping', 2), 'inbox/Shopping 2.html');
});

test('the server takes the name of any capture whatever its first line holds', () => {
  const awkward = ['con', 'AUX', 'nul.txt', 'com1. notes', 'about ~5 eggs', 'CHAPTE~1', '.git', '.neo-tmp-x', '..', ' . ', 'a\u0301?\u0301', 'e?\u0301', 'end.', '\ud800lone', 'x\udc00', '\u202egnp.exe', '\u0000\u0007', 'LPT\u00b9', 'a'.repeat(59) + ' ~1', `${'b'.repeat(59)}.`];
  const alphabet = [...'aZ 9.~/\\:*?"<>|-_\t\u0301\u00a0\u200d\u202e\u{1f34e}\ud800\udc00\u0000', 'con', 'git', '~1'];
  let seed = 7;
  const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let i = 0; i < 4000; i++) awkward.push(Array.from({ length: 1 + next(70) }, () => alphabet[next(alphabet.length)]).join(''));
  for (const line of awkward) {
    for (const n of [1, 2, 99]) {
      const path = numbered(fileName(line, at), n);
      assert.equal(checkPath(path), path, JSON.stringify(line));
      assert.equal(path.split('/').length, 2, JSON.stringify(line));
      assert.ok(encodeURIComponent(path), 'it can go in an address');
    }
    assert.ok([...fileName(line, at)].length <= 65, JSON.stringify(line));
  }
});
