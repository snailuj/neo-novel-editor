// Rules for what one read of a note gives:
// - Every-Link-Read-Once: every link a reader can follow is read once, with its kind, the name
//   or address as written, the words shown and the sentence they stand in, and `at` picks
//   exactly those words out of the sentence;
// - Code-Is-Not-A-Link: what is written as code, or leads to another site, is no link;
// - Old-Names-From-The-Head: old names and topics come from the note's head;
// - Body-Words-Counted: the word count is of the words the body shows.
// Every name here is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readNote } from '../../src/hoard/names/facts.ts';

const NOTE = `<!doctype html>
<meta charset="utf-8">
<title>Low Water</title>
<meta name="aliases" content="Slack tide">
<meta name="aliases" content="Neap &amp; Ebb">
<link rel="topic" href="../../lore/Moon%20Pull.html">
<meta name="topics" content="[[Tide Tables|the tables]]">
<body>
<h1>Low Water</h1>
<p>The boats rest. At <a href="../Quay.html#steps">the <b>old</b> quay</a> the mud shows! Nobody sails.</p>
<p>Ask [[Harbour Master|the master]] about   [[Bell]] &amp; the <!-- a comment --> rope.</p>
<p>See <code>[[Not A Link]]</code> and \`[[Nor This]]\` or <a href="https://example.org/x.html">a [[Site]]</a>.</p>
<pre>[[Nor In Pre]]</pre>
<p>![[Chart.png|300]]</p>
</body>
`;

const link = (kind: string, name: string, path: string | null, shown: string, sentence: string | null, at: [number, number] | null) =>
  ({ kind, name, path, shown, sentence, at });

test('every link is read once, with its words and the sentence around them', () => {
  const note = readNote('wiki/Harbour/Low Water.html', NOTE);
  const asked = 'Ask the master about Bell & the rope.';
  assert.deepEqual(note.links, [
    link('topic', '../../lore/Moon%20Pull.html', 'lore/Moon Pull.html', 'Moon Pull', null, null),
    link('topic', 'Tide Tables', null, 'the tables', null, null),
    link('href', '../Quay.html#steps', 'wiki/Quay.html', 'the old quay', 'At the old quay the mud shows!', [3, 15]),
    link('typed', 'Harbour Master', null, 'the master', asked, [4, 14]),
    link('typed', 'Bell', null, 'Bell', asked, [21, 25]),
    link('typed', 'Chart.png', null, 'Chart.png', 'Chart.png', [0, 9]),
  ]);
});

test('the title, folder, old names and body words come with the links, and a note with none has none', () => {
  const note = readNote('wiki/Harbour/Low Water.html', NOTE);
  assert.equal(note.title, 'Low Water');
  assert.equal(note.folder, 'wiki/Harbour');
  assert.deepEqual(note.aliases, ['Slack tide', 'Neap & Ebb']);
  // heading 2, first paragraph 12, second 7, third 10, pre 3, embed 1
  assert.equal(note.words, 35);

  const bare = readNote('wiki/Rope.html', '<!doctype html>\n<title>Rope</title>\n<body>\n<p>Coiled twice.</p>\n');
  assert.deepEqual({ title: bare.title, folder: bare.folder, aliases: bare.aliases, words: bare.words, links: bare.links },
    { title: 'Rope', folder: 'wiki', aliases: [], words: 2, links: [] });
});

test('a page of bare paragraphs is read as a note is, and its fenced paragraphs hold no link', () => {
  const page = '<p data-block="b1">The [[Bell]] rings.</p><p class="wiki-code">[[Code Only]]</p><p>[[Tide#Ebb]] turns<br>twice.</p>';
  const note = readNote('sources/Log.html', page);
  assert.deepEqual(note.links, [
    link('typed', 'Bell', null, 'Bell', 'The Bell rings.', [4, 8]),
    link('typed', 'Tide', null, 'Tide#Ebb', 'Tide#Ebb turns twice.', [0, 8]),
  ]);
  assert.equal(note.words, 8);
});

test('at picks the shown words out of the sentence wherever they sit', () => {
  const page = '<p>  Go past [[St. Bride. Light]] at dusk. <a href="Gull.html"> The gull </a> waits.</p>'
    + '<p><a href="Chart.html"><img src="c.png"></a></p><table><tr><td>[[Rope]]</td><td>spare</td></tr></table>';
  const note = readNote('wiki/Route.html', page);
  assert.deepEqual(note.links.map((l) => [l.shown, l.sentence?.slice(...l.at!)]), [
    ['St. Bride. Light', 'St. Bride. Light'], ['The gull', 'The gull'], ['', ''], ['Rope', 'Rope'],
  ]);
  // a sentence break inside the words leaves both its halves in the sentence
  assert.equal(note.links[0]!.sentence, 'Go past St. Bride. Light at dusk.');
  assert.equal(note.links[1]!.sentence, 'The gull waits.');
  assert.equal(note.links[3]!.sentence, 'Rope', 'a table cell is a block of its own');
  // white space inside a link is not part of its words
  const spaced = readNote('wiki/Route.html', '<p>Past the<a href="Gull.html"> gull </a>rock.</p>').links[0]!;
  assert.deepEqual([spaced.shown, spaced.sentence, spaced.at], ['gull', 'Past the gull rock.', [9, 13]]);
});
