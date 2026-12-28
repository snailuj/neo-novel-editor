// Rules for what one read of a note gives:
// - Every-Link-Read-Once: every link a reader can follow is read once, with its kind, the name
//   or address as written, the words shown and the sentence they stand in, and `at` picks
//   exactly those words out of the sentence;
// - Code-Is-Not-A-Link: what is written as code, or leads to another site, is no link;
// - Words-Stand-Where-They-Are-Shown: whatever stands around a link, the slice of the sentence
//   at `at` is the words shown, and the block shows them there;
// - One-Link-Grammar: a [[link]] is read as the librarian's WIKILINK reads it;
// - A-Long-Note-Never-Stalls: no note of 300 KB holds the main side up;
// - Old-Names-From-The-Head: old names and topics come from the note's head;
// - Body-Words-Counted: the word count is of the words the body shows;
// - Title-Words-Do-Not-Count: the first heading is left out of the count when it says a name
//   the note goes by, and any other heading is counted.
// Every name here is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isWritten, readNote } from '../../src/hoard/names/facts.ts';
import { isStarted } from '../../src/hoard/names/types.ts';
import { WIKILINK } from '../../src/librarian/links.ts';
import { SAMPLES, type Sample } from './names-samples.ts';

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
  assert.deepEqual(note.values, { aliases: ['Slack tide', 'Neap & Ebb'], topics: ['Moon Pull', 'Tide Tables|the tables'] });
  // the heading's 2 are the title's; first paragraph 12, second 7, third 10, pre 3, embed 1
  assert.equal(note.words, 33);

  const bare = readNote('wiki/Rope.html', '<!doctype html>\n<title>Rope</title>\n<body>\n<p>Coiled twice.</p>\n');
  assert.deepEqual({ title: bare.title, folder: bare.folder, aliases: bare.aliases, words: bare.words, links: bare.links },
    { title: 'Rope', folder: 'wiki', aliases: [], words: 2, links: [] });
});

test('a first heading that says a name of the note is not counted, and any other heading is', () => {
  const words = (id: string, body: string, head = '') => readNote(id, `<!doctype html>\n<title>x</title>\n${head}<body>\n${body}\n</body>\n`).words;
  const rest = '<p>Three more words.</p>';
  const old = '<meta name="aliases" content="Slack tide">\n';
  const titles: [string, string, string, string?][] = [
    ['the title', 'lore/Low Water.html', '<h1>Low Water</h1>'],
    ['with tags, a reference and other spaces', 'lore/Neap & Ebb.html', '<h1 id="t">\n Neap  <em>&amp;</em> Ebb</h1>'],
    ['in other capitals', 'lore/Low water.html', '<h1>LOW WATER</h1>'],
    ['with the signs a file name cannot hold', 'lore/Who holds the lamp.html', '<h1>Who holds the lamp?</h1>'],
    ['without the world in brackets that ends the title', 'lore/Low Water (Tidewake).html', '<h1>Low Water</h1>'],
    ['without the number that tells its file from another\'s', 'lore/Low Water 2.html', '<h1>Low Water</h1>'],
    ['an old name', 'lore/Low Water.html', '<h1>Slack tide</h1>', old],
    ['a smaller heading, after a line', 'lore/Low Water.html', '<p></p><h2>Low Water</h2>'],
    ['a link', 'lore/Low Water.html', '<h1>[[Moon|Low Water]]</h1>'],
  ];
  for (const [what, id, heading, head] of titles) assert.equal(words(id, heading + rest, head), 3, what);
  const counted: [string, string, number][] = [
    ['one that says more', '<h1>Low Water at the quay</h1>', 5],
    ['one that says a number the file does not', '<h1>Low Water 2</h1>', 3],
    ['the title said again', '<h1>Low Water</h1><h2>Low Water</h2>', 2],
    ['one after another heading', '<h1>Watches</h1><h2>Low Water</h2>', 3],
    ['the title in a paragraph', '<p>Low Water</p>', 2],
  ];
  for (const [what, body, more] of counted) assert.equal(words('lore/Low Water.html', body + rest), 3 + more, what);
  // the links in a title are links still
  assert.deepEqual(readNote('lore/Low Water.html', '<h1>[[Moon|Low Water]]</h1>').links.map((l) => l.name), ['Moon']);
});

test('a note is said to have enough in it exactly when its count is not that of one only started', (t) => {
  const head = '<meta name="aliases" content="Slack tide">\n';
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
  const seen = [0, 0];
  for (const n of [0, 1, 38, 39, 40, 41, 300]) {
    for (const body of [`<p>${words(n)}</p>`, `<h1>Low Water</h1><p>${words(n)}</p>`, `<h1>Slack tide</h1><p>${words(n)}</p>`, `<h2>Watches kept</h2><p>${words(n)}</p>`, `${`<p>${words(1)}</p>`.repeat(n)}<p>[[Moon|a - b]]</p>`]) {
      const html = `<!doctype html>\n<title>x</title>\n${head}<body>\n${body}\n</body>\n`;
      const started = isStarted(readNote('lore/Low Water.html', html));
      assert.equal(isWritten('lore/Low Water.html', html), !started, `${n}: ${body.slice(0, 40)}`);
      seen[Number(started)]!++;
    }
  }
  assert.ok(Math.min(...seen) > 9, `${seen}`);
  // it is asked at each save, so it stops counting once it knows: how far into the note a search has found anything says so, with no clock
  const long = `<!doctype html>\n<title>x</title>\n<body>\n<p>${words(60)}</p>${`<p>[[Moon]] ${words(20)}</p>`.repeat(300)}`;
  const furthest = (run: () => unknown) => {
    const { mock } = t.mock.method(RegExp.prototype, 'exec');
    try { run(); } finally { mock.restore(); }
    return Math.max(...mock.calls.filter((c) => c.arguments[0] === long && c.result).map((c) => c.result!.index + c.result![0].length));
  };
  assert.equal(furthest(() => readNote('lore/Low Water.html', long)), long.length);
  assert.equal(furthest(() => isWritten('lore/Low Water.html', long)), long.indexOf('</p>') + '</p>'.length);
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

/** Two samples as one block, a space between them. */
const joined = (a: Sample, b: Sample): Sample => ({ html: `${a.html} ${b.html}`, shows: `${a.shows} ${b.shows}`, links: [...a.links, ...b.links] });

test('the words of a link are where the sentence says, and where the block shows them', () => {
  const blocks = [...SAMPLES, ...SAMPLES.filter((a) => !a.last).flatMap((a) => SAMPLES.map((b) => joined(a, b)))];
  let links = 0;
  for (const { html, shows, links: expected } of blocks) {
    // a bare paragraph, and one with white space at its ends that is not shown
    for (const page of [`<p>${html}</p>`, `<p> \n\t${html}\n </p>`]) {
      const note = readNote('wiki/Log.html', page);
      assert.deepEqual(note.links.map((l) => l.shown), expected, page);
      let from = 0;
      for (const l of note.links) {
        const [a, b] = l.at!;
        assert.equal(l.sentence!.slice(a, b), l.shown, page);
        // the sentence with its link stands in the block at or after the link before it
        const words = l.sentence!;
        if (!l.shown) {
          // an address with no words has a place, and nothing there to find it by
          assert.ok(shows.includes(words) && a === b && b <= words.length, page);
          continue;
        }
        const at = shows.indexOf(l.shown, from);
        assert.equal(shows.slice(at - a, at - a + words.length), words, `${page}: ${l.shown}`);
        assert.equal(words, words.trim(), page);
        from = at + l.shown.length;
        links++;
      }
    }
  }
  assert.ok(links > 500, `${links} links`);
});

test('a name keeps the spaces it is written with, and a break in it is one', () => {
  const names = (html: string) => readNote('wiki/Log.html', html).links.map((l) => [l.name, l.shown]);
  assert.deepEqual(names('<p>[[Low  Water]] [[Low\n Water#Ebb  tide]]</p>'), [['Low  Water', 'Low Water'], ['Low Water', 'Low Water#Ebb tide']]);
});

test('a [[link]] is read as the librarian reads one, but for an empty name', () => {
  const parts = ['[[', '[[', ']]', ']]', '[', ']', '|', '\\', '#', '^', '!', ' ', '/', 'tide', 'bell', '\u00a0'];
  let state = 41;
  const pick = () => parts[(state = (state * 48271) % 2147483647) % parts.length]!;
  let seen = 0;
  for (let i = 0; i < 20_000; i++) {
    const text = Array.from({ length: 12 }, pick).join('').replace(/ +/g, ' ').trim();
    const wanted = [...text.matchAll(WIKILINK)].map((m) => ({ name: m.groups!['target']!.trim(), display: m.groups!['embed'] ? '' : m.groups!['display']?.replace(/^\\?\|/, '').trim() }))
      .filter((l) => l.name);
    const topics = readNote('wiki/Log.html', `<meta name="topics" content="${text}">`).links;
    assert.deepEqual(topics.map((l) => [l.name, l.shown]), wanted.map((l) => [l.name, l.display || l.name]), text);
    const body = readNote('wiki/Log.html', `<p>${text}</p>`).links;
    assert.deepEqual(body.map((l) => l.name), wanted.map((l) => l.name), text);
    seen += wanted.length;
  }
  assert.ok(seen > 5000, `${seen} links`);
});

test('no note of 300 KB takes long to read, however its brackets and spaces fall', () => {
  const SIZE = 300_000;
  const full = (piece: string) => piece.repeat(Math.ceil(SIZE / piece.length));
  const notes = {
    brackets: `<p>${full('[')}</p>`,
    'open links': `<p>${full('[[a ')}]</p>`,
    spaces: `<p>[[${full(' ')}</p>`,
    'hard spaces': `<p>[[${full('\u00a0')}a${full('\u00a0')}|b]]</p>`,
    'links in one paragraph': `<p>${full('See [[Bell]] and <a href="Rope.html">the rope</a> now, ')}</p>`,
    'links in sentences': `<p>${full('See [[Bell]] and <a href="Rope.html">the rope</a> now. ')}</p>`,
    'links after a long lead': `<p>${'\u00a0'.repeat(SIZE / 2)}${'[[Bell]], '.repeat(SIZE / 20)}${'\u00a0'.repeat(SIZE / 4)}</p>`,
    backticks: `<p>${full('`[[')}]]</p>`,
    'a topic': `<meta name="topics" content="${full('[[')}[[${full(' ')}]]">`,
  };
  for (const [what, html] of Object.entries(notes)) {
    const start = performance.now();
    readNote('wiki/Log.html', html);
    const ms = Math.round(performance.now() - start);
    // About 100 ms at most on a machine at rest, and 1.1 s was seen on a slow Mac. The reader
    // this guards against, from before links were read in one pass, takes over two minutes.
    assert.ok(ms < 10_000, `${what}: ${ms} ms`);
  }
});
