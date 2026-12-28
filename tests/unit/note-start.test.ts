// Rules, for a note before it has a file (wiki/note-start.ts):
// - Both-Names-Show: whatever name is asked for, a link by that name reaches the note once its file is
//   there, and the note says the name as it was asked for;
// - Never-Another's-Name: its file is never called as a note there is;
// - Title-Words-Do-Not-Count: a note's name is no part of its words;
// - Blank-Is-Nothing: spaces, empty lines and emptied blocks are no words, and all else is.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textOf } from '../../src/librarian/html-note.ts';
import { key } from '../../src/librarian/links.ts';
import { readNote, wordsIn } from '../../src/hoard/names/facts.ts';
import { removeProperty, setProperty } from '../../src/librarian/note-props.ts';
import { namedBy, startOf, startLine, typedOver } from '../../src/hoard/wiki/note-start.ts';

const NOW = new Date(2026, 11, 24, 22, 47);
const none = () => false;
const heading = (html: string) => textOf(/<h1>([\s\S]*?)<\/h1>/.exec(html)![1]!);

test('whatever name is asked for, a link by it reaches the note, which says it as asked for and takes no note\'s name', () => {
  const names = ['Night Ferry', 'Who holds the lamp?', 'Salt & "Stone" <1>', 'Mr.', 'caf\u0065\u0301', 'two  spaces', 'con', '???', `${'a long name '.repeat(30)}end`];
  for (const name of names) {
    for (const others of [[], ['night ferry', 'who holds the lamp', 'who holds the lamp 2', 'con', 'note con', 'mr']]) {
      const taken = (title: string) => others.includes(key(title));
      const { id, title, html, unmade } = startOf({ title: name }, taken, NOW);
      const facts = readNote(id, html);
      assert.equal(id, `inbox/${title}.html`);
      assert.equal(facts.title, title);
      assert.ok(!taken(title), title);
      assert.ok([title, ...facts.aliases].some((known) => key(known) === key(name)), JSON.stringify([name, title, facts.aliases]));
      assert.equal(heading(html), name.normalize('NFC'));
      assert.equal(unmade.name, name.normalize('NFC'));
      assert.equal(wordsIn(id, html), 0);
      assert.match(html, /<meta name="created" content="2026-12-24">/);
    }
  }
  assert.deepEqual(readNote('', startOf({ title: 'Night Ferry' }, none, NOW).html).aliases, [], 'a name the file has is not kept twice');
  assert.equal(startOf({ title: 'Who holds the lamp?' }, (t) => t === 'Who holds the lamp', NOW).title, 'Who holds the lamp 2');
  assert.equal(startOf({ title: 'Night Ferry', folder: 'lore/Harbours' }, none, NOW).id, 'lore/Harbours/Night Ferry.html');
  assert.equal(startOf({ title: '???' }, none, NOW).title, 'Note 2026-12-24 22.47');
  const hub = startOf({ title: 'Low Water', folder: 'projects', type: 'project' }, none, NOW);
  assert.equal(hub.id, 'projects/Low Water.html');
  assert.match(hub.html, /<title>Low Water<\/title>\n<meta name="type" content="project">\n<meta name="created" content="2026-12-24">\n<body>/);
  assert.equal(typedOver(hub.html, hub.html), false, 'the type it began with is nothing the writer set');
});

test('a note begun with no name is named by its heading once it has one, and like a Quick note while it has none', () => {
  const start = startOf({}, none, NOW);
  assert.deepEqual([start.unmade.name, heading(start.html)], ['', '']);
  const typed = start.html.replace('<h1></h1>', '<h1>Who holds the <i>lamp</i>?</h1>').replace('<p></p>', '<p>Nobody.</p>');
  const named = namedBy(typed, (t) => t === 'Who holds the lamp', NOW);
  assert.equal(named.title, 'Who holds the lamp 2');
  assert.equal(named.html, typed.replace('<title></title>', '<title>Who holds the lamp?</title>\n<meta name="aliases" content="Who holds the lamp?">'));
  assert.deepEqual(namedBy(start.html, none, NOW), { title: 'Note 2026-12-24 22.47', html: start.html });
  const quay = start.html.replace('<h1></h1>', '<h1>Quay</h1>');
  for (const [taken, title] of [[none, 'Quay'], [(t: string) => t === 'Quay', 'Quay 2']] as const) {
    const plain = namedBy(quay, taken, NOW);
    assert.deepEqual([plain.title, readNote('', plain.html).aliases], [title, []]);
  }
});

test('spaces, empty lines and emptied blocks are nothing typed, and any letter, sign or picture is', () => {
  const { html } = startOf({ title: 'Night Ferry' }, none, NOW);
  const made = (body: string) => html.replace('<p></p>', body);
  for (const blank of ['<p></p>', '<p> </p>', '<p>&nbsp;</p>', '<p></p>\n<p></p>', '<p><br></p>', '<h2></h2>', '<p><b></b></p>']) assert.ok(!typedOver(html, made(blank)), blank);
  for (const typed of ['<p>a</p>', '<p>-</p>', '<p>&amp;</p>', '<hr>', '<p><img src="a.png"></p>', '<!-- x -->']) assert.ok(typedOver(html, made(typed)), typed);
  assert.ok(typedOver(html, html.replace('<h1>Night Ferry</h1>', '<h1></h1>')), 'a heading taken out is a change');
});

test('a property put in the head is something put in the note, and one that was there all along is not', () => {
  const { html } = startOf({ title: 'Night Ferry' }, none, NOW);
  const tagged = html.replace('<body>', '<meta name="tags" content="travel">\n<body>');
  assert.ok(typedOver(html, tagged));
  assert.ok(typedOver(html, html.replace('<body>', '<link rel="topic" href="../lore/Harbour.html">\n<body>')));
  assert.ok(!typedOver(tagged, tagged.replace('<p></p>', '<p> </p>')));
});

test('a property set on a note with no file is something to save; one taken off again leaves nothing but the day', () => {
  const { html } = startOf({ title: 'Night Ferry' }, () => false);
  const options = { today: '2026-12-29', vocabulary: ['tags'], path: 'inbox/Night Ferry.html' };
  const tagged = setProperty(html, 'tags', ['tide'], options).html;
  assert.ok(typedOver(html, tagged));
  const taken = removeProperty(tagged, 'tags', options).html;
  assert.notEqual(taken, html, 'the baseline: the day it was changed stays');
  assert.ok(!typedOver(html, taken));
});

test('each state has its own words, and only the line of a short note counts', () => {
  const note = { id: 'inbox/Who holds the lamp.html', title: 'Who holds the lamp', unmade: { name: 'Who holds the lamp?' }, typed: false, failed: false, kept: true, twin: false, words: null };
  const line = (change: object) => startLine({ ...note, ...change });
  assert.deepEqual(line({}), { state: 'empty', text: 'This note isn\'t made yet. Nothing is saved until you type, and then it goes in inbox. A file name can\'t hold ?, so the file is called Who holds the lamp.' });
  assert.deepEqual(line({ typed: true }), { state: 'making', text: 'Making this note in inbox…' });
  assert.deepEqual(line({ typed: true, failed: true }), { state: 'failed', text: 'This note isn\'t made yet. What you typed is kept.' });
  assert.doesNotMatch(line({ typed: true, failed: true, kept: false }).text, /is kept/);
  assert.equal(line({ typed: true, twin: true }).text, 'This note was made somewhere else while you were typing. Nothing has been written over. Choose which text to keep.');
  assert.equal(line({ unmade: { name: 'x', gone: true } }).text, 'This note was deleted or moved somewhere else. This is the last text NEO read, with anything you typed since. None of it is saved until you choose Save as a new note.');
  const made = { id: 'lore/Harbours/Quay.html', unmade: undefined };
  assert.deepEqual(line({ ...made, words: 12 }), { state: 'short', text: 'In lore / Harbours, only started: 12 of 40 words.' });
  assert.deepEqual(line({ ...made, words: 40 }), { state: 'written', text: 'In lore / Harbours, written: 40 words.' });
  assert.deepEqual(line({ ...made, words: null }), { state: '', text: '' });
  assert.equal(line({ unmade: { name: 'Night Ferry' }, title: 'Night Ferry' }).text, 'This note isn\'t made yet. Nothing is saved until you type, and then it goes in inbox.');
  assert.match(line({ unmade: { name: 'a:b?' }, title: 'ab' }).text, /can't hold : or \?, so the file is called ab\.$/);
  assert.match(line({ unmade: { name: 'con' }, title: 'Note con' }).text, / Its file is called Note con\.$/);
});
