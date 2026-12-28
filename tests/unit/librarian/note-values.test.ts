// Rule: noteValues gives every property of an HTML note as a list of strings, as the
// librarian's reader takes it, and throws on no head at all. Every name here is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteValues } from '../../../src/librarian/note-values.ts';

const head = (...tags: string[]) => `<!doctype html>\n<title>Lamp Room</title>\n${tags.join('\n')}\n<body>\n<p><meta name="type" content="in the words"></p>\n</body>\n`;
const meta = (name: string, content: string) => `<meta name="${name}" content="${content}">`;
/** Keys and values both in order, which deepEqual alone does not judge. */
const holds = (html: string, expected: [string, string[]][]) => assert.deepEqual(Object.entries(noteValues(html)), expected);

test('each property is a list of its values, in file order', () => {
  holds(head('<meta name="viewport" content="width=device-width">', meta('tags', 'salt'), meta('type', 'lore'),
    meta('tags', 'rope &amp; tar'), meta('wg-word-goal', '007'), meta('modified', '2026-01-02'), meta('tags', 'brine')), [
    ['tags', ['salt', 'rope & tar', 'brine']], ['type', ['lore']], ['wg-word-goal', ['007']], ['modified', ['2026-01-02']],
  ]);
});

test('an empty value gives an empty list, and adds nothing among others', () => {
  holds(head(meta('stage', ''), meta('tags', ''), meta('tags', 'kelp'), '<meta name="setting">'), [['stage', []], ['tags', ['kelp']], ['setting', []]]);
});

test('a nested property has a dotted key, hides a plain value of its name, and the last of two wins', () => {
  holds(head(meta('pipeline', 'by hand'), meta('pipeline.state', 'sent'), meta('type', 'writing'), meta('pipeline.venue', 'The Quay'),
    meta('pipeline.state', 'held'), meta('pipeline.date', '')), [
    ['pipeline.state', ['held']], ['type', ['writing']], ['pipeline.venue', ['The Quay']], ['pipeline.date', []],
  ]);
});

test('a topic is its bare name, linked or not', () => {
  holds(head('<link rel="topic" href="../wiki/Gull%20Rock.html">', meta('topics', '[[The Weir]]'), meta('topics', 'eels'),
    meta('topics', '[[Ebb]] and [[Flow]]'), '<link rel="topic" href="Chart%20%5Bold%5D.html">'), [
    ['topics', ['Gull Rock', 'The Weir', 'eels', '[[Ebb]] and [[Flow]]', 'Chart [old]']],
  ]);
});

test('brackets are part of the value of any other property', () => {
  holds(head(meta('project', '[[The Weir]]')), [['project', ['[[The Weir]]']]]);
});

test('the frontmatter a note came with is left out, at the top and under provenance', () => {
  holds(head(meta('legacy_frontmatter', 'mood: grim'), meta('provenance.legacy_frontmatter', 'mood: dour'), meta('provenance.origin', 'a drawer')),
    [['provenance.origin', ['a drawer']]]);
});

test('a property named like what every object has is a property like any other', () => {
  holds(head(meta('constructor', 'a'), meta('__proto__', 'b'), meta('toString', 'c')), [['constructor', ['a']], ['__proto__', ['b']], ['toString', ['c']]]);
});

test('a broken head gives the tags it can read and never throws', () => {
  const broken: [string, [string, string[]][]][] = [
    [`<title>A</title>\n${meta('type', 'lore')}\n<meta name="tags" content="cut off`, [['type', ['lore']]]],
    [`${meta('type', 'lore')}\n<!-- never closed, ebb > flow ${meta('stage', 'baby')}`, [['type', ['lore']]]],
    [`${meta('tags', '&#x110000; &nothing;')}\n<link rel="topic" href="100%.html">\n<p <body`, [['tags', ['&#x110000; &nothing;']], ['topics', ['100%']]]],
    ['', []],
    ['<p>words alone</p>', []],
  ];
  for (const [html, expected] of broken) holds(html, expected);
});
