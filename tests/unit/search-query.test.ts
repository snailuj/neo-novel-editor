// Rules for what is typed in the Search section: a key, a colon and a value with no space
// between, or either in square brackets, asks about a note's properties; everything else
// is words, looked for as one phrase. A key finds a property by its whole name or its
// last part; a value is found at the start of a property's value or of a word in it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bind, filterFor, foldProperties, holds, parseQuery, saying, showing } from '../../src/hoard/search/query.ts';

// [the key as typed, the value looked for, quoted, turned round]
const filters = (text: string) => parseQuery(text).filters.map((f) => [f.name, f.value, f.whole, f.not]);
const words = (text: string) => parseQuery(text).words;

test('a key, a colon and a value is a filter, in brackets too, and a dash before either turns it round', () => {
  assert.deepEqual(filters('draft_status:revising'), [['draft_status', 'revising', false, false]]);
  assert.deepEqual(filters('[draft_status:revising]'), [['draft_status', 'revising', false, false]]);
  assert.deepEqual(filters('[deadline]'), [['deadline', null, false, false]]);
  assert.deepEqual(filters('-draft_status:published -[deadline]'), [['draft_status', 'published', false, true], ['deadline', null, false, true]]);
  assert.equal(words('draft_status:revising -[deadline]'), '');
  assert.deepEqual([filters('-harbour deadline'), words('-harbour deadline')], [[], '-harbour deadline']);
});

test('a quoted value may hold spaces and must be the whole value, and in brackets it may hold them unquoted', () => {
  assert.deepEqual(filters('setting:"tilted earth"'), [['setting', 'tilted earth', true, false]]);
  assert.deepEqual(filters('[setting:tilted earth]'), [['setting', 'tilted earth', false, false]]);
  assert.deepEqual(filters('[setting:"tilted earth"]'), [['setting', 'tilted earth', true, false]]);
  assert.deepEqual(filters('[draft status: revising]'), [['draft status', 'revising', false, false]]);
  // a phone's keyboard curls the quotes
  assert.deepEqual(filters('setting:“tilted earth”'), [['setting', 'tilted earth', true, false]]);
  assert.deepEqual([filters('setting:tilted earth'), words('setting:tilted earth')], [[['setting', 'tilted', false, false]], 'earth']);
  assert.deepEqual([filters('setting:"tilted earth'), words('setting:"tilted earth')], [[['setting', '"tilted', false, false]], 'earth']);
});

test('a typed value is read without its link brackets or leading hash, folded as words are', () => {
  assert.deepEqual(filters('topic:[[Fox-Clan (Time and Bell)]]'), [['topic', 'fox clan (time and bell)', false, false]]);
  assert.deepEqual(filters('tag:#Sea_Glass'), [['tag', 'sea glass', false, false]]);
  assert.deepEqual(filters('topic:Ébène'), [['topic', 'ebene', false, false]]);
});

test('what only looks like a filter stays words', () => {
  for (const text of ['Chapter: one', 'deadline:', '10:30', 'https://example.org/a', 'a::b', '[[Novin\'a]]', '[sic], he said', 'a harbour']) {
    assert.deepEqual([filters(text), words(text)], [[], text], text);
  }
});

test('what is left once the filters are out is one phrase, and quotes round all of it are not looked for', () => {
  assert.equal(words('harbour tag:sea   wall'), 'harbour wall');
  assert.equal(words('  the harbour '), 'the harbour');
  assert.deepEqual([filters('"note:this"'), words('"note:this"')], [[], 'note:this']);
  assert.deepEqual([filters('tag:sea "note:this"'), words('tag:sea "note:this"')], [[['tag', 'sea', false, false]], 'note:this']);
  assert.equal(words('“note:this”'), 'note:this');
  // quotes round a part of the words are words
  assert.equal(words('the "note:this" thing'), 'the "note:this" thing');
  assert.equal(words('"a" or "b"'), '"a" or "b"');
  // a lone quote is an ordinary character
  assert.deepEqual([filters('12" tag:sea'), words('12" tag:sea')], [[['tag', 'sea', false, false]], '12"']);
  assert.equal(words('"'), '"');
});

test('each filter is kept as typed, for the messages', () => {
  assert.equal(saying(parseQuery('-[deadline] harbour setting:"tilted earth"').filters), '-[deadline] setting:"tilted earth"');
});

const note = foldProperties({
  type: ['lore'],
  draft_status: ['revising'],
  'pipeline.state': ['with the editor'],
  tags: ['sea-glass', 'storm'],
  topics: ['Tide Table'],
  aliases: ['The Quay'],
  setting: ['tilted-earth'],
  created: ['2026-12-05'],
  other: ['downdraft'],
});
const known = (props: typeof note) => new Set(props.map((p) => p.name));
const met = (text: string, props = note, names = known(props)) => holds(props, bind(parseQuery(text).filters, names));

test('a key finds a property by its whole name or its last part, in the singular or the plural, however it is written', () => {
  for (const key of ['draft_status', 'Draft-Status', 'status', '[draft status]']) {
    assert.equal(met(key.startsWith('[') ? key.replace(']', ':revising]') : `${key}:revising`), true, key);
  }
  assert.equal(met('state:with'), true);
  assert.equal(met('pipeline.state:editor'), true);
  assert.equal(met('tag:storm topic:tide alias:quay'), true);
  // not the first part, nor a piece of a part
  assert.equal(met('[draft]'), false);
  assert.equal(met('[pipeline]'), false);
  assert.equal(met('[tus]'), false);
});

test('a key that is a property\'s whole name in any note means that property and no other', () => {
  const props = foldProperties({ draft_status: ['revising'] });
  assert.equal(met('status:revising', props), true);
  assert.equal(met('status:revising', props, new Set(['draft_status', 'status'])), false);
});

test('a value is found at the start of the value or of a word in it, and a quoted one is the whole value', () => {
  assert.equal(met('draft_status:revis'), true);
  assert.equal(met('draft_status:vising'), false);
  assert.equal(met('other:draft'), false);
  assert.equal(met('created:2026-12'), true);
  assert.equal(met('created:12-05'), true);
  assert.equal(met('created:026'), false);
  assert.equal(met('tag:glass'), true);
  assert.equal(met('setting:"tilted earth"'), true);
  assert.equal(met('setting:"tilted"'), false);
  assert.equal(met('state:"the editor"'), false);
});

test('every filter must hold, the same key twice included, and a turned one holds when the other does not', () => {
  assert.equal(met('tag:sea tag:storm'), true);
  assert.equal(met('tag:sea tag:calm'), false);
  assert.equal(met('-draft_status:published'), true);
  assert.equal(met('-draft_status:revising'), false);
  assert.equal(met('-[deadline] [setting]'), true);
  assert.equal(met('[deadline]'), false);
  assert.equal(met('-[setting]'), false);
});

test('the value shown for a filter is the first that matched, as the note has it, with the words marked', () => {
  const shown = (text: string) => showing(note, bind(parseQuery(text).filters, known(note)));
  assert.deepEqual(shown('tag:glass'), { key: 'tags', text: 'sea-glass', off: 4, len: 5 });
  assert.deepEqual(shown('-[deadline] [setting] tag:sto'), { key: 'tags', text: 'storm', off: 0, len: 3 });
  assert.deepEqual(shown('setting:"Tilted Earth"'), { key: 'setting', text: 'tilted-earth', off: 0, len: 12 });
  // nothing to show for a filter that only asks that a property is there, or is not
  assert.equal(shown('[setting] -tag:calm'), null);
});

test('a filter written for a property and a value finds that whole value and no longer one', () => {
  const found = (note: Record<string, string[]>, property: string, value: string) => {
    const kept = foldProperties(note);
    const { filters: asked, words: left } = parseQuery(filterFor({ property, value }));
    assert.deepEqual([asked.length, left], [1, '']);
    return holds(kept, bind(asked, new Set(kept.map((p) => p.name))));
  };
  assert.equal(found({ tags: ['ai'] }, 'tags', 'ai'), true);
  assert.equal(found({ tags: ['ai-agents'] }, 'tags', 'ai'), false);
  assert.equal(found({ setting: ['tnb/tilted earth'] }, 'setting', 'tnb/tilted earth'), true);
  // a quote mark of the value's own ends nothing, straight or curly, wherever it stands
  for (const quoted of ['The "Tide" Review', 'The “Tide” Review', '"Tide"', '12"', 'see] "x"']) {
    assert.equal(found({ venue: [quoted] }, 'venue', quoted), true, quoted);
    assert.equal(found({ venue: [`${quoted} again`] }, 'venue', quoted), false, `${quoted}, and more after it`);
    assert.equal(found({ venue: [quoted.replaceAll(/["“”]/g, '')] }, 'venue', quoted), false, `${quoted}, without its marks`);
  }
  assert.equal(found({ venue: ['The “Tide” Review'] }, 'venue', 'the "tide" review'), true, 'a curly mark is a straight one');
  assert.equal(found({ 'word goal': ['ai-agents'] }, 'word goal', 'ai'), false);
});

test('a filter is written as it can be typed: brackets for a name with spaces, and a double quote of the value\'s own as the mark for inches', () => {
  const written = ([property, value]: string[]) => filterFor({ property: property!, value: value! });
  assert.deepEqual([['tags', 'ai'], ['word goal', 'two words'], ['venue', 'The "Tide" Review'], ['venue', 'see] "Tide"'], ['word goal', 'the “old” one'], ['venue', '"Tide" Review']].map(written),
    ['tags:"ai"', '[word goal:"two words"]', 'venue:"The ″Tide″ Review"', 'venue:"see] ″Tide″"', '[word goal:"the ″old″ one"]', 'venue:"″Tide″ Review"']);
});

test('the filter written for any property and value is one filter and no words, and holds for a note that has them', () => {
  const names = ['tags', 'draft_status', 'wg-word-goal', 'pipeline.state', 'word goal', 'Écrit le', 'x'];
  const values = [
    'ai', 'tnb/tilted earth', 'two  spaces', ' padded ', 'tag:sea', 'https://example.org/a', ':colon', '/slash', '-dash', '#sea', "[[Novin'a]]", 'a] b', 'see [1]', '] first',
    'The "Tide" Review', '"Tide"', '12"', 'it’s “here”', 'see] "x"', '[[Tide]] "x"', '#sea "x"', 'a, b (c)',
  ];
  for (const name of names) {
    for (const value of values) {
      const typed = filterFor({ property: name, value });
      const { filters: asked, words: left } = parseQuery(typed);
      assert.deepEqual([asked.length, left], [1, ''], typed);
      const kept = foldProperties({ [name]: [value] });
      assert.equal(holds(kept, bind(asked, new Set(kept.map((p) => p.name)))), true, `${typed} for ${name}: ${value}`);
    }
  }
});

test('a topic typed with words of its own is found by its name', () => {
  const kept = foldProperties({ topics: ['Tide Tables|the tables'] });
  const known = new Set(['topics']);
  assert.equal(holds(kept, bind(parseQuery('topic:"Tide Tables"').filters, known)), true);
  assert.equal(holds(kept, bind(parseQuery('topic:"the tables"').filters, known)), false);
});

test('a filter written for a value of two lines is on one line, as the field is, and still finds it', () => {
  const kept = foldProperties({ note: ['two\nlines'], other: ['twolines'] });
  const typed = filterFor({ property: 'note', value: 'two\nlines' });
  assert.doesNotMatch(typed, /\n/);
  assert.equal(holds(kept, bind(parseQuery(typed).filters, new Set(['note', 'other']))), true);
});
