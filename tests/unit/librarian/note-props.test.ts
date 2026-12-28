// Rule: writing or removing one property of an HTML note changes that property and the day
// the note was changed, and no other byte of the file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteProperties } from '../../../src/librarian/html-note.ts';
import { appendProperty, removeProperty, setProperty } from '../../../src/librarian/note-props.ts';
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

// ---- nested keys ---------------------------------------------------------------------------

const PIECE = `<!doctype html>
<title>Ferry</title>
<meta name="type" content="writing">
<meta name="pipeline.state" content="sent">
<meta name="tags" content="river">
<meta name="pipeline.venue" content="The Quay">
<meta name="provenance.origin" content="a drawer">
<meta name="modified" content="2026-01-02">
<body>
<p>Ropes.</p>
</body>
`;

test('a nested property of the pipeline is replaced where it stands, and a new one added', () => {
  const held = setProperty(PIECE, 'pipeline.state', 'held', at);
  assert.equal(held.refused, null);
  assert.equal(held.html, PIECE.replace('content="sent"', 'content="held"').replace('2026-01-02', '2026-03-04'));
  assert.equal(setProperty(held.html, 'pipeline.state', 'held', at).wrote, false);
  const dated = setProperty(PIECE, 'pipeline.date', '2026-02-03', at).html;
  assert.equal(dated, PIECE.replace(`${WAS}\n`, `${TODAY}\n<meta name="pipeline.date" content="2026-02-03">\n`));
});

test('a nested key is refused beside a plain value, outside the vocabulary, under provenance, as a list and where asked', () => {
  const plain = PIECE.replace('<meta name="tags"', '<meta name="pipeline" content="by hand">\n<meta name="tags"');
  const refused: [string, string, string | string[], Partial<typeof at> & { topKeysOnly?: boolean }, RegExp][] = [
    [plain, 'pipeline.state', 'held', {}, /plain value/],
    [PIECE, 'pipeline.state', 'held', { vocabulary: ['type', 'tags'] }, /outside the/],
    [PIECE, 'provenance.origin', 'a shelf', {}, /outside the/],
    [PIECE, 'provenance.legacy_frontmatter', 'x', {}, /protected/],
    [PIECE, 'pipeline.mood', 'grim', {}, /outside the/],
    [PIECE, 'type.kind', 'x', {}, /outside the/],
    [PIECE, 'pipeline.venue', ['The Quay', 'The Weir'], {}, /one value/],
    [PIECE, 'pipeline.venue', 'The Weir', { topKeysOnly: true }, /outside the/],
  ];
  for (const [note, key, value, more, why] of refused) {
    const got = setProperty(note, key, value, { ...at, ...more });
    assert.deepEqual([got.html, got.wrote], [note, false], key);
    assert.match(got.refused ?? '', why, key);
  }
  // an empty plain tag is no value
  const empty = PIECE.replace('<meta name="tags"', '<meta name="pipeline" content="">\n<meta name="tags"');
  assert.equal(setProperty(empty, 'pipeline.state', 'held', at).wrote, true);
});

// ---- removing ------------------------------------------------------------------------------

const SPLIT = [
  '<!doctype html>', '<title>Ferry</title>', '<meta name="tags" content="river">', '<meta name="type" content="writing">',
  '  <meta name="tags" content="rope">  ', '<link rel="topic" href="Weir.html">', '<meta name="stage" content="baby"><meta name="tags" content="oar">',
  '<meta name="modified" content="2026-01-02">', '<body>', '<p><meta name="tags" content="in the words"></p>', '</body>', '',
];

for (const [ends, eol] of [['LF', '\n'], ['CRLF', '\r\n']] as const) {
  test(`removing a property takes each of its tags out with its line, ${ends}`, () => {
    const got = removeProperty(SPLIT.join(eol), 'tags', at);
    assert.equal(got.refused, null);
    assert.equal(got.wrote, true);
    assert.equal(got.html, [
      '<!doctype html>', '<title>Ferry</title>', '<meta name="type" content="writing">', '<link rel="topic" href="Weir.html">',
      '<meta name="stage" content="baby">', TODAY, '<body>', '<p><meta name="tags" content="in the words"></p>', '</body>', '',
    ].join(eol));
    assert.deepEqual(removeProperty(got.html, 'tags', at), { html: got.html, wrote: false, refused: null });
  });

  test(`a new property and a shorter list keep the line ends, ${ends}`, () => {
    const note = ['<!doctype html>', '<title>A</title>', '<meta name="tags" content="a">', '<meta name="tags" content="b">', '<meta name="modified" content="2026-01-02">', '<body>', ''].join(eol);
    assert.equal(setProperty(note, 'stage', 'baby', at).html,
      ['<!doctype html>', '<title>A</title>', '<meta name="tags" content="a">', '<meta name="tags" content="b">', TODAY, '<meta name="stage" content="baby">', '<body>', ''].join(eol));
    assert.equal(setProperty(note, 'tags', ['b'], at).html,
      ['<!doctype html>', '<title>A</title>', '<meta name="tags" content="b">', TODAY, '<body>', ''].join(eol));
  });
}

test('topics go, linked or not, and so does a nested key, from a note that ends at its head', () => {
  // the line end at the last is the one the file has, and it gets none it lacked
  for (const eol of ['\n', '\r\n']) {
    const linked = ['<title>A</title>', '<link rel="topic" href="Weir.html">', '<meta name="topics" content="[[Eels]]">'].join(eol);
    assert.equal(removeProperty(linked, 'topics', at).html, `<title>A</title>${eol}${TODAY}`, JSON.stringify(eol));
    assert.equal(removeProperty(`${linked}${eol}`, 'topics', at).html, `<title>A</title>${eol}${TODAY}${eol}`, JSON.stringify(eol));
  }
  assert.equal(removeProperty(PIECE, 'pipeline.venue', at).html,
    PIECE.replace('<meta name="pipeline.venue" content="The Quay">\n', '').replace('2026-01-02', '2026-03-04'));
});

test('removing is refused where writing is, and removing what is not there writes nothing', () => {
  const refused: [string, string, RegExp][] = [
    [NOTE, 'provenance.legacy_frontmatter', /protected/], [NOTE, 'legacy_frontmatter', /protected/], [NOTE, 'mood', /outside the/],
    [NOTE, 'provenance', /nested/], [PIECE, 'provenance.origin', /outside the/], [PIECE, 'pipeline', /nested/],
    ['<p><meta name="tags" content="x"></p>', 'tags', /not an HTML note/],
    [PIECE.replace('<meta name="tags"', '<meta name="pipeline" content="by hand">\n<meta name="tags"'), 'pipeline.state', /plain value/],
  ];
  for (const [note, key, why] of refused) {
    const got = removeProperty(note, key, at);
    assert.deepEqual([got.html, got.wrote], [note, false], key);
    assert.match(got.refused ?? '', why, key);
  }
  for (const key of ['stage', 'pipeline.date']) assert.deepEqual(removeProperty(PIECE, key, at), { html: PIECE, wrote: false, refused: null });
});

// ---- random notes --------------------------------------------------------------------------

/** A seeded stream of numbers below n, so a failure can be run again. */
function dice(seed: number): (n: number) => number {
  let s = seed;
  return (n) => {
    // mulberry32: near seeds give unlike streams from the first number
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), s | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return Math.floor((((x ^ (x >>> 14)) >>> 0) / 2 ** 32) * n);
  };
}

const RANDOM_KEYS = ['type', 'setting', 'tags', 'topics', 'aliases', 'stage', 'pipeline.state', 'pipeline.venue'];
const MANY = new Set(['setting', 'tags', 'topics', 'aliases']);
const WORDS = ['ebb', 'flow', 'weir', 'kelp', 'silt', 'gull', 'skiff', 'quay'];
const tagFor = (key: string, word: string) => (key === 'topics' ? `<meta name="topics" content="[[${word}]]">` : `<meta name="${key}" content="${word}">`);

function randomNote(roll: (n: number) => number) {
  const eol = roll(2) ? '\r\n' : '\n';
  const tags: string[] = [];
  if (roll(6)) {
    for (const key of RANDOM_KEYS) {
      for (let n = roll(2) * (MANY.has(key) ? 1 + roll(3) : 1); n > 0; n--) tags.push(tagFor(key, WORDS[roll(WORDS.length)]!));
    }
    if (roll(2)) tags.push('<meta name="provenance.origin" content="a drawer">', '<!-- kept -->');
    if (roll(2)) tags.push('<meta name="modified" content="2026-01-02">');
    if (roll(3) === 0) tags.push('<link rel="topic" href="Weir.html">');
    for (let i = tags.length - 1; i > 0; i--) {
      const j = roll(i + 1);
      [tags[i], tags[j]] = [tags[j]!, tags[i]!];
    }
  }
  const title = tags.length || roll(4) ? ['<title>Ferry &amp; rope</title>'] : [];
  const head = ['<!doctype html>', ...title, '<meta name="viewport" content="width=device-width">', ...tags.map((t) => `${roll(3) ? '' : '  '}${t}`)];
  return { start: [...head, '<body>', '<h1>Ferry</h1>', '<p><meta name="tags" content="in the words"></p>', '</body>', ''].join(eol), bare: !tags.length };
}

/** The note's lines, with their ends, parted into those that are tags of a property and the rest; read by hand, not by the code under test. */
function parted(note: string, key: string): { own: string[]; lines: number[]; rest: string } {
  const tag = key === 'topics' ? /^(?:<meta name="topics" content="[^"]*">|<link rel="topic" href="[^"]*">)$/ : new RegExp(`^<meta name="${key.replace('.', '\\.')}" content="[^"]*">$`);
  const body = note.indexOf('<body>');
  const own: string[] = [];
  const lines: number[] = [];
  const kept = note.slice(0, body).match(/[^\n]*\n|[^\n]+$/g)!.filter((line, i) => {
    if (!tag.test(line.trim())) return true;
    own.push(line.trim());
    lines.push(i);
    return false;
  });
  return { own, lines, rest: kept.join('') + note.slice(body) };
}
/** Every byte that is neither the property's nor the day's. */
const untouched = (note: string, key: string) => parted(parted(note, key).rest, 'modified').rest;

test('over random notes, a write changes no byte outside the property\'s tags and modified', () => {
  const reached = { crlf: 0, split: 0, nested: 0, bare: 0, added: 0, removed: 0, shorter: 0 };
  for (let seed = 1; seed <= 600; seed++) {
    const roll = dice(seed);
    const { start, bare } = randomNote(roll);
    const key = RANDOM_KEYS[roll(RANDOM_KEYS.length)]!;
    let note = start;
    for (let step = 0; step < 3; step++) {
      const remove = step > 0 && roll(2) === 0;
      const chosen = Array.from({ length: MANY.has(key) ? roll(4) : 1 }, () => WORDS[roll(WORDS.length)]!);
      const given = chosen.map((w) => (key === 'topics' ? `[[${w}]]` : w));
      const got = remove ? removeProperty(note, key, at) : setProperty(note, key, MANY.has(key) ? given : given[0]!, at);
      const why = `seed ${seed}, step ${step}, ${key}\n${JSON.stringify(note)}\n${JSON.stringify(got.html)}`;
      assert.equal(got.refused, null, why);
      assert.equal(untouched(got.html, key), untouched(note, key), why);
      const [before, after] = [parted(note, key), parted(got.html, key)];
      // an empty list stays as one empty tag
      const empty = `<meta name="${key}" content="">`;
      assert.deepEqual(after.own, remove ? [] : chosen.length ? chosen.map((w) => tagFor(key, w)) : [empty], why);
      reached.crlf += Number(note.includes('\r\n'));
      reached.split += Number(before.lines.some((line, i) => i > 0 && line - before.lines[i - 1]! > 1));
      reached.nested += Number(key.includes('.'));
      reached.bare += Number(bare && step === 0);
      reached.added += Number(!before.own.length && after.own.length > 0);
      reached.removed += Number(remove && before.own.length > 0);
      reached.shorter += Number(!remove && after.own.length < before.own.length);
      note = got.html;
    }
  }
  for (const [what, count] of Object.entries(reached)) assert.ok(count > 10, `${what}: ${count}`);
});
