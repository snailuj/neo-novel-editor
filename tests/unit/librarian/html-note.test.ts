// Rule: an ordinary HTML note reads as the page a browser would show, and as the Markdown
// note it stands for, line for line, so the checks judge it as they judge that Markdown.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appendParagraph, hrefTo, isHtmlNote, linkedText, linkTo, noteBlocks, noteMarkdown, noteProperties, replaceBlock,
} from '../../../src/librarian/html-note.ts';
import { split } from '../../../src/librarian/frontmatter.ts';
import { maskCodeSpans } from '../../../src/librarian/links.ts';
import { movedNote } from '../../../src/librarian/note-address.ts';

const NOTE = `<!doctype html>
<meta charset="utf-8">
<title>Harbour</title>
<meta name="viewport" content="width=device-width">
<meta name="type" content="lore">
<meta name="aliases" content="The Quay">
<link rel="topic" href="../projects/Tide%20Wall.html">
<meta name="provenance.author" content="Ada, librarian">
<meta name="created" content="2026-11-01">
<body>
<h1>Harbour</h1>
<blockquote data-callout="librarian">An agent wrote &quot;this&quot;.</blockquote>

<p>The wall is <strong>timber</strong>, see <a href="Storm%20Gate.html">the gate</a> and <a href="../wiki/Kelp.html">Kelp</a>.</p>
<ul>
<li>Boats
<ol>
<li>come in</li>
</ol>
</li>
</ul>
<table>
<tr><th>Tide</th><th>Hour</th></tr>
</table>
</body>
`;

test('a document is an ordinary note; NEO\'s own fragments are not', () => {
  for (const yes of [NOTE, '<html><body><p>a</p>', '\ufeff<!-- made by hand -->\n<!DOCTYPE HTML>\n<p>a</p>', '<body><p>a</p></body>']) assert.equal(isHtmlNote(yes), true, yes);
  for (const no of ['', '<p data-block="a1">A</p>', '<p>&lt;!doctype html&gt;</p>', '<blockquote><p>q</p></blockquote>', '<header>x</header>']) assert.equal(isHtmlNote(no), false, no);
});

test('every run of words is one block, with its kind and its place in the file', () => {
  const blocks = noteBlocks(NOTE);
  assert.deepEqual(blocks.map((b) => [b.kind, b.text]), [
    ['h1', 'Harbour'], ['quote', 'An agent wrote "this".'], ['p', 'The wall is timber, see the gate and Kelp.'],
    ['li', 'Boats'], ['li', 'come in'], ['cell', 'Tide'], ['cell', 'Hour'],
  ]);
  for (const b of blocks) assert.equal(NOTE.slice(b.start, b.end), b.inner);
  assert.deepEqual(blocks.slice(3, 5).map((b) => [b.depth, b.number]), [[1, null], [2, 1]]);
});

test('end tags a browser does not need, and words outside any block, are read as a browser reads them', () => {
  const html = '<!doctype html><head><title>No</title><style>p{}</style><body>Loose<ul><li>one<li>two</ul><p>three<h2>four</h2><script>"<p>no</p>"</script><!-- <p>no</p> --><hr>five <a title="a>b" href="c">six</a>';
  assert.deepEqual(noteBlocks(html).map((b) => [b.kind, b.text]), [['p', 'Loose'], ['li', 'one'], ['li', 'two'], ['p', 'three'], ['h2', 'four'], ['p', 'five six']]);
});

test('properties come from the head: lists, nested names and links to topics', () => {
  const fm = noteProperties(NOTE);
  assert.equal(fm['type'], 'lore');
  assert.deepEqual(fm['aliases'], ['The Quay']);
  assert.deepEqual(fm['topics'], ['[[Tide Wall]]']);
  assert.deepEqual(fm['provenance'], { author: 'Ada, librarian' });
  assert.equal(Object.hasOwn(fm, 'viewport'), false);
  assert.deepEqual(noteProperties('<!doctype html><p>none</p>'), {});
});

test('a property keeps awkward text exactly: quotes, colons, line breaks and words YAML would read as true', () => {
  const value = 'a: "b" #c\n- [x] {y}';
  const html = `<!doctype html>\n<meta name="provenance.legacy_frontmatter" content="${value.replaceAll('"', '&quot;')}">\n<meta name="format" content="yes">\n<body>\n<p>x</p>`;
  assert.deepEqual(noteProperties(html), { provenance: { legacy_frontmatter: value }, format: 'yes' });
});

test('the Markdown has each block on the line it has in the file', () => {
  const [lines, source] = [noteMarkdown(NOTE).split('\n'), NOTE.split('\n')];
  assert.equal(lines.length, source.length);
  const at = (words: string) => lines[source.findIndex((l) => l.includes(words))];
  assert.equal(lines[0], '---');
  assert.equal(at('<h1>'), '# Harbour');
  assert.equal(at('data-callout'), '> [!librarian] An agent wrote "this".');
  assert.equal(at('timber'), 'The wall is **timber**, see [[Storm Gate|the gate]] and [[Kelp]].');
  assert.equal(at('Boats'), '- Boats');
  assert.equal(at('come in'), '  1. come in');
  assert.equal(at('Tide</th>'), '| Tide | Hour |');
  assert.equal(at('name="type"'), 'type: "lore"');
});

test('a note with no room for its lines still reads whole', () => {
  assert.equal(noteMarkdown('<!doctype html><meta name="type" content="lore"><h1>A</h1><p>b</p>'), '---\ntype: "lore"\n---\n# A\nb\n');
});

test('a note with no words yet keeps its properties', () => {
  const head = '<!doctype html>\n<title>A</title>\n<meta name="type" content="lore">\n';
  for (const html of [`${head}<body>\n</body>\n`, `${head}<body>`, head]) {
    assert.equal(split(noteMarkdown(html)).fm?.['type'], 'lore', JSON.stringify(html));
  }
});

test('a link to a note is a [[link]]; a link to the web is only its words', () => {
  assert.equal(linkedText('<a href="A%20B.html#Tides">x</a> <a href="https://example.com/c.html">c</a> <a href="#top">d</a>'), '[[A B#Tides|x]] c d');
});

test('a link made from one page reaches the other from its folder', () => {
  assert.equal(linkTo('lore/Sea/Harbour.html', 'lore/Storm Gate.html', 'gate & all'), '<a href="../Storm%20Gate.html">gate &amp; all</a>');
  assert.equal(linkTo('lore/A.html', 'projects/B.html', 'B', '#C D'), '<a href="../projects/B.html#C%20D">B</a>');
  assert.equal(linkTo('lore/A.html', 'lore/B.html', 'B'), '<a href="B.html">B</a>');
});

test('a comma in an address stays a comma, as the converter writes it', () => {
  assert.equal(hrefTo('lore/A.html', 'lore/Bread, Salt & Rope.html', '#One, two'), 'Bread,%20Salt%20%26%20Rope.html#One,%20two');
  const moved = movedNote('<a href="B.html">b</a>', 'lore/A, or C/x.html', 'lore/y.html');
  assert.equal(moved, '<a href="A,%20or%20C/B.html">b</a>');
});

test('replacing a block and adding a paragraph leave every other byte alone', () => {
  const boats = noteBlocks(NOTE).find((b) => b.text === 'Boats')!;
  assert.equal(replaceBlock(NOTE, boats, 'Ships'), NOTE.replace('Boats', 'Ships'));
  assert.equal(appendParagraph(NOTE, 'new'), NOTE.replace('</table>\n</body>', '</table>\n<p>new</p>\n</body>'));
  assert.equal(appendParagraph('<!doctype html>\n<p>a</p>\n', 'new'), '<!doctype html>\n<p>a</p>\n<p>new</p>\n');
});

test('code keeps its words for a quotation to be found in, and a link in it is no link', () => {
  const note = '<!doctype html>\n<body>\n<pre><code class="language-md">Ask one question.\n[[Tide]]</code></pre>\n<p>as in <code>`[[Ebb]]`</code> here</p>\n</body>\n';
  const markdown = noteMarkdown(note);
  assert.match(markdown, /Ask one question\. \[\[Tide\]\]/);
  assert.match(markdown, /as in .*\[\[Ebb\]\].* here/);
  assert.doesNotMatch(maskCodeSpans(markdown), /\[\[/);
});
