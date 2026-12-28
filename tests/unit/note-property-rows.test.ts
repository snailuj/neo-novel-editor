// Rules for what the properties block of a note shows and writes (src/hoard/wiki/property-rows.ts):
// - every property the note holds stands once, in the block's order, or in its foot, and
//   legacy_frontmatter nowhere;
// - a word or a name off the library's lists is marked and never left out;
// - an edit changes the tags of its own property and `modified`, and no other byte.
// Every name here is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { KnownProperties } from '../../src/hoard/names/types.ts';
import { addable, edited, footOf, headOf, nameTyped, offersFor, offList, rowsOf, settled, step, summaryOf, withField, type Row } from '../../src/hoard/wiki/property-rows.ts';

const meta = (name: string, content: string) => `<meta name="${name}" content="${content}">`;
const note = (...tags: string[]) => `<!doctype html>\n<title>Tide tables</title>\n${tags.join('\n')}${tags.length ? '\n' : ''}<body>\n<p>${meta('type', 'in the words')}</p>\n</body>\n`;
const used = (...values: string[]) => values.map((value, i) => ({ value, count: values.length - i }));
const KNOWN: KnownProperties = {
  keys: ['type', 'project', 'setting', 'draft_status', 'pipeline', 'provenance', 'created', 'modified', 'aliases', 'topics', 'tags', 'stage'],
  fixed: { type: ['lore', 'writing'], draft_status: ['pantsing', 'updraft', 'revising', 'revised'], stage: ['baby', 'elder'] },
  used: { tags: used('harbour', 'tide', 'bells'), setting: used('Salt road', 'Harbour town') },
};
const FULL = note(meta('tags', 'tide'), meta('created', '2026-11-03'), meta('mood', 'grey'), meta('draft_status', 'second pass'), meta('type', 'lore'),
  '<link rel="topic" href="../lore/Gull%20Rock.html">', meta('topics', '[[Bell signals|the bells]]'), meta('tags', 'harbour'), meta('modified', '2026-11-14T08:00:00Z'),
  meta('pipeline.venue', 'The Quay'), meta('stage', ''), meta('legacy_frontmatter', 'x: y'), meta('provenance.author', 'Wren'), meta('provenance.origin', 'a drawer'), meta('odd.sub', 'z'));
const keys = (rows: readonly Row[]) => rows.map((row) => row.key);
const texts = (row: Row) => row.values.map((value) => value.text);
const get = (html: string, key: string, known: KnownProperties | null = KNOWN) => rowsOf(html, known).find((row) => row.key === key)!;
const NOTES = [{ title: 'Gull Rock', href: 'Gull%20Rock.html' }, { title: 'Harbour', href: 'Harbour.html', alias: 'The Haven' }];

test('each property held stands once, in the block\'s order, with what is not the block\'s to change in the foot', () => {
  assert.deepEqual(keys(rowsOf(FULL, KNOWN)), ['type', 'draft_status', 'tags', 'topics', 'pipeline.venue', 'mood', 'odd.sub']);
  assert.deepEqual(rowsOf(FULL, KNOWN).map((row) => row.label), ['Type', 'Draft status', 'Tags', 'Topics', 'Pipeline venue', 'Mood', 'Odd sub']);
  assert.deepEqual(footOf(FULL), { created: '2026-11-03', modified: '2026-11-14T08:00:00Z', from: 'Wren, a drawer' });
  assert.deepEqual([rowsOf(note(), KNOWN), footOf(note())], [[], { created: '', modified: '', from: '' }]);
  assert.ok(!JSON.stringify([rowsOf(FULL, KNOWN), footOf(FULL)]).includes('x: y'));
});

test('a value or a name off the lists is marked, and nothing is while the lists are not known', () => {
  const marked = (known: KnownProperties | null) => rowsOf(FULL, known).flatMap((row) => [...(row.odd ? [row.key] : []), ...row.strange]);
  assert.deepEqual(marked(KNOWN), ['second pass', 'mood', 'odd.sub']);
  assert.deepEqual(marked(null), []);
  assert.deepEqual(keys(rowsOf(FULL, null)), keys(rowsOf(FULL, KNOWN)));
});

test('several values are kept apart, also of a property that should have one, and a nested name NEO does not know is only read', () => {
  assert.deepEqual(rowsOf(FULL, KNOWN).filter((row) => row.many).map((row) => row.key), ['tags', 'topics']);
  assert.deepEqual(texts(get(FULL, 'tags')), ['tide', 'harbour']);
  const two = get(note(meta('type', 'lore'), meta('type', 'writing')), 'type');
  assert.deepEqual([two.many, texts(two)], [true, ['lore', 'writing']]);
  assert.deepEqual(rowsOf(FULL, KNOWN).filter((row) => row.locked).map((row) => row.key), ['odd.sub']);
});

test('a topic shows its words and leads by its address or its name; a project leads by its name', () => {
  const html = note('<link rel="topic" href="../lore/Gull%20Rock.html">', meta('topics', '[[Bell signals|the bells]]'), meta('topics', '[[The Weir]]'), meta('project', 'Low Water'), meta('type', 'lore'));
  assert.deepEqual(get(html, 'topics').values, [
    { raw: '[[Gull Rock]]', text: 'Gull Rock', to: { href: '../lore/Gull%20Rock.html' } },
    { raw: '[[Bell signals|the bells]]', text: 'the bells', to: { name: 'Bell signals' } },
    { raw: '[[The Weir]]', text: 'The Weir', to: { name: 'The Weir' } },
  ]);
  assert.deepEqual(get(html, 'project').values, [{ raw: 'Low Water', text: 'Low Water', to: { name: 'Low Water' } }]);
  assert.deepEqual(get(html, 'type').values, [{ raw: 'lore', text: 'lore', to: null }]);
});

test('folded, the block says the type, the project and the draft status', () => {
  assert.equal(summaryOf(rowsOf(note(meta('draft_status', 'updraft'), meta('tags', 'tide'), meta('project', 'Low Water'), meta('type', 'lore')), KNOWN)), 'lore, Low Water, updraft');
  assert.equal(summaryOf(rowsOf(note(meta('tags', 'tide')), KNOWN)), '');
});

const offered = (html: string, key: string, typed: string | null, known: KnownProperties | null = KNOWN) =>
  offersFor(withField(rowsOf(html, known), key, known).find((row) => row.key === key)!, typed, known, (query) => NOTES.filter(({ title }) => title.toLowerCase().includes(query.toLowerCase())));

test('a set list is offered whole in its own order, with the word held marked; typing narrows it, and a word that is on none leaves it whole', () => {
  const html = note(meta('draft_status', 'updraft'));
  const all = ['pantsing', 'updraft', 'revising', 'revised'];
  assert.deepEqual(offered(html, 'draft_status', null).map((o) => [o.value, o.now]), all.map((value) => [value, value === 'updraft']));
  assert.deepEqual(offered(html, 'draft_status', 'revi').map((o) => o.value), ['revising', 'revised']);
  assert.deepEqual(offered(html, 'draft_status', 'second pass').map((o) => o.value), all);
});

test('else the values in use are offered, the most used first, without those the note holds', () => {
  assert.deepEqual(offered(note(meta('tags', 'tide')), 'tags', null).map((o) => o.value), ['harbour', 'bells']);
  assert.deepEqual(offered(note(meta('tags', 'tide')), 'tags', 'be').map((o) => o.value), ['bells']);
  assert.deepEqual(offered(note(), 'setting', 'zz').map((o) => o.value), []);
  assert.deepEqual(offered(note(meta('mood', 'grey')), 'mood', null), []);
  assert.deepEqual(offered(note(meta('draft_status', 'updraft')), 'draft_status', null, null), []);
  // a name like one every object has is no list of values
  assert.deepEqual(offered(note(meta('constructor', 'a')), 'constructor', null), []);
});

test('notes are offered for topics, by their old names too, without those already there', () => {
  assert.deepEqual(offered(note(), 'topics', null).map((o) => [o.value, o.detail]), [['Gull Rock', ''], ['Harbour', 'Also called The Haven']]);
  assert.deepEqual(offered(note(meta('topics', '[[gull rock]]')), 'topics', null).map((o) => o.value), ['Harbour']);
});

test('the arrows reach every row and come back to the box, by columns and by rows', () => {
  for (const [count, cols] of [[8, 4], [6, 4], [5, 2], [3, 4], [1, 2], [7, 1]] as const) {
    for (const way of ['ArrowDown', 'ArrowUp'] as const) {
      const seen: number[] = [];
      let at = -1;
      do seen.push(at = step(at, way, count, cols)); while (at !== -1 && seen.length < 50);
      assert.deepEqual(seen.slice(0, -1).sort((a, b) => a - b), Array.from({ length: count }, (_, i) => i), `${way} over ${count} in ${cols}`);
    }
  }
  assert.deepEqual([step(0, 'ArrowDown', 8, 4), step(4, 'ArrowDown', 8, 4), step(2, 'ArrowRight', 8, 4), step(2, 'ArrowLeft', 8, 4), step(0, 'ArrowLeft', 8, 4), step(7, 'ArrowRight', 8, 4)], [4, 1, 3, 1, 0, 7]);
  assert.equal(step(-1, 'ArrowDown', 0, 4), -1);
});

test('what can be added is every name the note does not have, but for those NEO keeps; the three of the pipeline by themselves', () => {
  const names = (html: string, typed: string | null = null, known: KnownProperties | null = KNOWN) => addable(rowsOf(html, known), typed, known).map((o) => o.key);
  assert.deepEqual(names(note(meta('type', 'lore'))), ['project', 'setting', 'draft_status', 'pipeline.state', 'pipeline.venue', 'pipeline.date', 'aliases', 'topics', 'tags', 'stage']);
  assert.deepEqual(names(note(meta('pipeline.state', 'sent')), 'pipe'), ['pipeline.venue', 'pipeline.date']);
  // a plain value has nothing nested
  assert.deepEqual(names(note(meta('pipeline', 'sent')), 'pipe'), []);
  assert.deepEqual(names(note(), 'old names'), ['aliases']);
  assert.deepEqual(names(note(), null, null), []);
});

test('a name typed is one the note has or can have, or a new one of letters, digits, - and _', () => {
  const html = note(meta('type', 'lore'));
  const said = (typed: string) => nameTyped(typed, rowsOf(html, KNOWN), KNOWN);
  for (const [typed, key] of [['Type', 'type'], ['draft status', 'draft_status'], ['draft_status', 'draft_status'], ['Pipeline date', 'pipeline.date'], [' mood ', 'mood'], ['word-goal_2', 'word-goal_2']] as const) assert.deepEqual(said(typed), { key }, typed);
  for (const typed of ['two words', 'a.b', '"x"', '<b>', 'created', 'modified', 'provenance', 'legacy_frontmatter', 'viewport']) assert.ok('why' in said(typed), typed);
});

test('a name the library has is that name in any letter case, also while the lists are not read, and one NEO keeps is refused in any', () => {
  const html = note(meta('Mood', 'grey'), meta('mood', 'low'));
  for (const known of [KNOWN, null]) {
    const said = (typed: string) => nameTyped(typed, rowsOf(html, known), known);
    for (const [typed, key] of [['Tags', 'tags'], ['TAGS', 'tags'], ['Draft_Status', 'draft_status'], ['old names', 'aliases'], ['Pipeline State', 'pipeline.state'], ['PIPELINE.state', 'pipeline.state'],
      // the note's own are told apart by their letters
      ['Mood', 'Mood'], ['mood', 'mood'], ['MOOD', 'Mood'], ['Weather', 'Weather']] as const) assert.deepEqual(said(typed), { key }, `${typed}, ${known ? 'lists' : 'no lists'}`);
    for (const typed of ['Created', 'MODIFIED', 'Provenance', 'provenance.Origin', 'Legacy_Frontmatter', 'Pipeline']) {
      const { why } = said(typed) as { why?: string };
      assert.match(why ?? '', typed === 'Pipeline' ? /^Choose which part/ : /^NEO keeps/, typed);
    }
  }
});

test('a word that is on the set list but for its letter case is that word', () => {
  assert.deepEqual([settled(' Updraft ', KNOWN.fixed['draft_status']), settled('Second Pass', KNOWN.fixed['draft_status']), settled(' Tide ', undefined)], ['updraft', 'Second Pass', 'Tide']);
});

test('a word is off a list when none of the list holds it, and never off one that is not there', () => {
  const list = KNOWN.fixed['draft_status'];
  assert.deepEqual([offList('second', list), offList('Revi', list), offList(' ', list), offList('second', undefined)], [true, false, false, false]);
});

test('the field of a property the note does not have is empty, in the place it is to have', () => {
  const rows = rowsOf(note(meta('type', 'lore'), meta('mood', 'grey'), meta('tags', 'tide')), KNOWN);
  assert.deepEqual(keys(withField(rows, 'draft_status', KNOWN)), ['type', 'draft_status', 'tags', 'mood']);
  assert.deepEqual(keys(withField(rows, 'weather', KNOWN)), ['type', 'tags', 'mood', 'weather']);
  assert.deepEqual(withField(rows, 'tags', KNOWN), rows);
});

test('the head is what comes before the words', () => {
  assert.equal(headOf(note(meta('type', 'lore'))), `<!doctype html>\n<title>Tide tables</title>\n${meta('type', 'lore')}\n`);
  assert.equal(headOf('<p>words</p>'), '<p>words</p>');
});

const options = (find: (name: string) => string | null = () => null) => ({ today: '2026-12-28', vocabulary: KNOWN.keys, path: 'lore/Coast/Tide tables.html', find });
const DAY = meta('modified', '2026-12-28');
const became = (html: string, key: string, edit: Parameters<typeof edited>[2], find?: (name: string) => string | null) => {
  const { html: out, refused } = edited(html, key, edit, options(find));
  assert.equal(refused, null);
  return out;
};

test('one value set, or cleared, is its own tag and the day, and the rest of the file as it was', () => {
  const html = note(meta('tags', 'tide'), meta('draft_status', 'updraft'), meta('modified', '2026-11-14'), '<meta  name=mood content=grey>');
  const day = html.replace(meta('modified', '2026-11-14'), DAY);
  assert.equal(became(html, 'draft_status', { set: 'revising' }), day.replace('updraft', 'revising'));
  assert.equal(became(html, 'draft_status', { set: '' }), day.replace(`${meta('draft_status', 'updraft')}\n`, ''));
  assert.equal(became(html, 'draft_status', { set: 'updraft' }), html);
  assert.equal(became(html, 'mood', { set: 'blue' }), day.replace('<meta  name=mood content=grey>', meta('mood', 'blue')));
});

test('a value added or taken off leaves the others\' tags byte for byte, whatever they hold', () => {
  const tags = ['<link  rel=topic href="../Gull%20Rock.html">', meta('topics', 'eels'), meta('topics', '[[Bell signals|the bells]]'), meta('modified', '2026-11-14')];
  const html = note(...tags);
  const day = html.replace(tags[3]!, DAY);
  assert.equal(became(html, 'topics', { add: 'The Weir' }), day.replace(tags[2]!, `${tags[2]}\n${meta('topics', '[[The Weir]]')}`));
  assert.equal(became(html, 'topics', { add: '[[The Weir]]' }), became(html, 'topics', { add: 'The Weir' }));
  assert.equal(became(html, 'topics', { add: 'Harbour' }, (name) => (name === 'Harbour' ? 'lore/Harbour.html' : null)), day.replace(tags[2]!, `${tags[2]}\n<link rel="topic" href="../Harbour.html">`));
  assert.equal(became(html, 'topics', { off: 'eels', at: 1 }), day.replace(`${tags[1]}\n`, ''));
  // where it was is not where it is, after a change made elsewhere
  assert.equal(became(html, 'topics', { off: '[[Bell signals|the bells]]', at: 0 }), day.replace(`${tags[2]}\n`, ''));
  assert.equal(became(html, 'topics', { off: 'gone since', at: 0 }), html);
});

test('of values that read alike, the one pressed is the one taken off', () => {
  const tags = ['<link rel="topic" href="A/Harbour.html">', meta('topics', '[[The Weir]]'), '<link rel="topic" href="B/Harbour.html">', meta('topics', ' ')];
  const html = note(DAY, ...tags);
  for (const [at, left] of [[0, [tags[1], tags[2]]], [2, [tags[0], tags[1]]]] as const) {
    assert.equal(became(html, 'topics', { off: '[[Harbour]]', at }), note(DAY, ...left as string[]));
  }
  const twice = note(DAY, meta('tags', 'tide'), '<meta  name=tags content=tide>');
  assert.equal(became(twice, 'tags', { off: 'tide', at: 0 }), note(DAY, '<meta  name=tags content=tide>'));
});

test('a value already there is not added again, and the last one off takes the property', () => {
  const html = note(meta('topics', '[[Gull Rock]]'), meta('tags', 'tide'), DAY);
  const find = (name: string) => (['gull rock', 'the rock'].includes(name.toLowerCase()) ? 'lore/Gull Rock.html' : null);
  for (const again of ['Gull Rock', 'gull rock', 'The rock']) assert.equal(became(html, 'topics', { add: again }, find), html, again);
  assert.equal(became(html, 'tags', { add: 'tide' }), html);
  assert.equal(became(html, 'tags', { off: 'tide', at: 0 }), html.replace(`${meta('tags', 'tide')}\n`, ''));
  // an empty tag gives way to the first value
  assert.equal(became(note(meta('tags', ''), DAY), 'tags', { add: 'tide' }), note(meta('tags', 'tide'), DAY));
});

test('a name off the vocabulary can be written, and where a note came from cannot', () => {
  assert.equal(became(note(DAY), 'mood', { set: 'grey' }), note(DAY, meta('mood', 'grey')));
  assert.equal(became(note(DAY), 'pipeline.state', { set: 'sent' }), note(DAY, meta('pipeline.state', 'sent')));
  // also while the library's lists have not been read
  assert.equal(edited(note(DAY), 'pipeline.state', { set: 'sent' }, { ...options(), vocabulary: [] }).html, note(DAY, meta('pipeline.state', 'sent')));
  for (const key of ['provenance.origin', 'provenance', 'legacy_frontmatter', 'odd.sub', 'created', 'modified']) {
    const { html, refused } = edited(FULL, key, { set: 'x' }, options());
    assert.ok(refused, key);
    assert.equal(html, FULL, key);
  }
});
