// Rule: writing one property of an HTML note changes that property and the day the note
// was changed, and no other byte of the file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteProperties } from '../../../src/librarian/html-note.ts';
import { appendProperty, setProperty } from '../../../src/librarian/note-props.ts';
import { DEFAULT_SCHEME } from '../../../src/librarian/scheme.ts';

const NOTE = `<!doctype html>
<meta charset="utf-8">
<title>Harbour</title>
<meta name="viewport" content="width=device-width">
<meta name="type" content="lore">
<meta name="tags" content="sea">
<meta name="tags" content="wall">
<link rel="topic" href="Tide%20Table.html">
<meta name="provenance.legacy_frontmatter" content="---
mood: grim
---">
<meta name="modified" content="2026-01-02">
<body>
<h1>Harbour</h1>
<p>Its <meta name="type" content="x"> stays &amp; is his.</p>
</body>
`;
const at = { today: '2026-03-04', vocabulary: DEFAULT_SCHEME.vocabulary, path: 'lore/Harbour.html', find: (name: string) => (name === 'The Gate' ? 'projects/The Gate.html' : null) };
const lines = (text: string) => text.split('\n');

/** The lines of `after` that are not in `before`, and the other way round. */
function changed(before: string, after: string): { gone: string[]; came: string[] } {
  return { gone: lines(before).filter((l) => !lines(after).includes(l)), came: lines(after).filter((l) => !lines(before).includes(l)).sort() };
}

const TODAY = '<meta name="modified" content="2026-03-04">';
const WAS = '<meta name="modified" content="2026-01-02">';
const CASES: [what: string, key: string, value: string | string[], gone: string[], came: string[]][] = [
  ['a value replaced', 'type', 'subject', ['<meta name="type" content="lore">'], ['<meta name="type" content="subject">']],
  ['a value the note did not have', 'stage', 'baby', [], ['<meta name="stage" content="baby">']],
  ['a list made shorter', 'tags', ['sea'], ['<meta name="tags" content="wall">'], []],
  ['a list made longer', 'tags', ['sea', 'wall', 'a "b" & c'], [], ['<meta name="tags" content="a &quot;b&quot; &amp; c">']],
  ['topics, one that has a page and one that has none', 'topics', ['[[The Gate]]', '[[Nobody]]'], ['<link rel="topic" href="Tide%20Table.html">'],
    ['<link rel="topic" href="../projects/The%20Gate.html">', '<meta name="topics" content="[[Nobody]]">']],
];
for (const [what, key, value, gone, came] of CASES) {
  test(what, () => {
    const got = setProperty(NOTE, key, value, at);
    assert.equal(got.refused, null);
    assert.equal(got.wrote, true);
    assert.deepEqual(changed(NOTE, got.html), { gone: [...gone, WAS], came: [...came, TODAY].sort() });
    assert.deepEqual(noteProperties(got.html)[key], value);
    assert.equal(setProperty(got.html, key, value, at).wrote, false);
  });
}

test('a property is put where the note had it, and a new one after the others', () => {
  const heads = lines(setProperty(setProperty(NOTE, 'tags', ['x', 'y'], at).html, 'stage', 'baby', at).html);
  assert.equal(heads.indexOf('<meta name="tags" content="x">'), 5);
  assert.equal(heads.indexOf('<meta name="tags" content="y">'), 6);
  assert.equal(heads.indexOf('<meta name="stage" content="baby">'), heads.indexOf(TODAY) + 1);
});

test('a note that does not say when it was changed says so after a write', () => {
  const bare = '<title>A</title><body><p>words</p></body>';
  const got = setProperty(bare, 'type', 'lore', at).html;
  assert.equal(got, `<title>A</title>\n<meta name="type" content="lore">\n${TODAY}\n<body><p>words</p></body>`);
});

test('a value the note holds already writes nothing, not even the day', () => {
  for (const [key, value] of [['type', 'lore'], ['tags', ['sea', 'wall']], ['topics', ['[[Tide Table]]']], ['modified', '2026-01-02']] as const) {
    assert.deepEqual(setProperty(NOTE, key, value as string | string[], at), { html: NOTE, wrote: false, refused: null });
  }
});

test('what may not be written is refused, and says why', () => {
  const refused: [string, string | string[], RegExp][] = [
    ['provenance.legacy_frontmatter', 'x', /protected/], ['legacy_frontmatter', 'x', /protected/], ['mood', 'grim', /outside the/],
    ['provenance', 'x', /nested/], ['type', 'two\nlines', /one line/],
  ];
  for (const [key, value, why] of refused) {
    const got = setProperty(NOTE, key, value, at);
    assert.equal(got.html, NOTE);
    assert.equal(got.wrote, false);
    assert.match(got.refused ?? '', why);
  }
  assert.match(setProperty('<p>a chapter</p>', 'type', 'lore', at).refused ?? '', /not an HTML note/);
});

test('adding to a list keeps what it has and the day', () => {
  const got = appendProperty(NOTE, 'project', 'harbour-(project)', at);
  assert.deepEqual(changed(NOTE, got.html), { gone: [], came: ['<meta name="project" content="harbour-(project)">'] });
  const two = appendProperty(got.html, 'project', 'tides-(project)', at).html;
  assert.deepEqual(noteProperties(two)['project'], ['harbour-(project)', 'tides-(project)']);
  assert.equal(appendProperty(two, 'project', 'tides-(project)', at).wrote, false);
  assert.match(appendProperty(NOTE, 'type', 'lore', at).refused ?? '', /no list/);
});

test('a topic given in another letter case is the same topic', () => {
  const find = () => 'lore/Tide Table.html';
  assert.equal(setProperty(NOTE, 'topics', ['[[tide table]]'], { ...at, find }).wrote, false);
});

test('a tag for a value the note keeps stays byte for byte, and only the values decide which page', () => {
  const held = "<link  rel='topic' href='../writing/Gate.html'>";
  const note = `<title>A</title>\r\n${held}\r\n<meta name=tags content=sea>\r\n<body>\r\n<p>x</p>\r\n</body>\r\n`;
  const find = (name: string) => (name === 'lore/Gate' ? 'lore/Gate.html' : name.toLowerCase() === 'gate' ? 'projects/Gate.html' : null);
  const options = { ...at, find };
  // the same names, in another case, are what the note holds: nothing to write
  for (const name of ['[[Gate]]', '[[gate]]']) assert.equal(setProperty(note, 'topics', [name], { ...options, find: () => 'writing/Gate.html' }).wrote, false);
  const more = setProperty(note, 'topics', ['[[Gate]]', '[[Nobody]]'], options).html;
  assert.ok(more.includes(`${held}\r\n<meta name="topics" content="[[Nobody]]">\r\n<meta name=tags content=sea>`), more);
  const tags = appendProperty(note, 'tags', 'wall', options).html;
  assert.ok(tags.includes('<meta name=tags content=sea>\r\n<meta name="tags" content="wall">\r\n<body>'), tags);
  // another page of the same name is another value: it is written
  const moved = setProperty(note, 'topics', ['[[lore/Gate]]'], options);
  assert.equal(moved.wrote, true);
  assert.ok(moved.html.includes('<link rel="topic" href="Gate.html">') && !moved.html.includes(held), moved.html);
});
