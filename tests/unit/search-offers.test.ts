// Rules for the property names and values the Search field offers (search/offers.ts), each asked of
// a real library on disk: the values and counts come from the note index, and what a taken offer
// finds from the library search itself.
// - Taken-Finds-What-Was-Counted: whatever is offered for a value, taken it is one filter and no
//   words, and finds as many notes as were counted; where two spellings of a value are counted
//   together, which one note may hold both of, at most as many;
// - Every-Value-Can-Be-Taken: each value a note holds is found by something offered for it;
// - Only-The-Piece-Changes: taking an offer leaves all before and after the piece as it stood;
// - A-Name-Leads-To-Its-Values: a name taken stands with its colon, the caret after that;
// - Plain-Letters-Ask-For-Nothing: words open no list, whatever they begin; a sign of a filter does;
// - No-Notes-Yet-Is-True: a name or value said to be in no note is in none.
// Every name here is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NoteIndex } from '../../src/hoard/names/note-index.ts';
import type { KnownProperties } from '../../src/hoard/names/types.ts';
import { LibraryIndex } from '../../src/hoard/search/library.ts';
import { asksFor, emptyPiece, hintsFor, knownFrom, offersFor, pieceAt, rowsFor, spotFor, type Known, type Offer, type Piece } from '../../src/hoard/search/offers.ts';
import { parseQuery } from '../../src/hoard/search/query.ts';
import { DEFAULT_SCHEME } from '../../src/librarian/scheme.ts';
import { pagesLibrary } from './pages-support.ts';

type T = Parameters<typeof pagesLibrary>[0];
type Head = Record<string, string | string[]>;

const escaped = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const page = (head: Head) => `<!doctype html>\n<meta charset="utf-8">\n${Object.entries(head)
  .flatMap(([name, held]) => [held].flat().map((value) => `<meta name="${escaped(name)}" content="${escaped(value)}">\n`)).join('')}<body>\n<p>Shingle.</p>\n</body>\n`;

/** Notes with these heads: what pages.properties would answer of them, and how many a search finds. */
async function library(t: T, heads: Head[]) {
  const { put, store, log, library: root } = pagesLibrary(t);
  heads.forEach((head, i) => { put(`lore/Note ${i + 1}.html`, page(head)); });
  const { vocabulary: keys, types: type, draftStatuses: draft_status, stages: stage } = DEFAULT_SCHEME;
  const answer: KnownProperties = { keys, fixed: { type, draft_status, stage }, used: await new NoteIndex(store, log).values() };
  const index = new LibraryIndex();
  const finds = async (text: string) => (await index.search(root, { text, scope: 'pages', open: null, limit: 999, cap: 999 })).total;
  return { known: knownFrom(answer), answer, finds };
}

/** What is offered at the `^` in a text, asked for or not. */
function at(marked: string, known: Known, asked = false): { text: string; piece: Piece; offers: Offer[] } {
  const caret = marked.indexOf('^');
  const text = marked.replace('^', '');
  const piece = pieceAt(text, caret);
  assert.ok(piece, `a piece at ${marked}`);
  return { text, piece, offers: asked || asksFor(piece) ? offersFor(piece, known) : [] };
}
const taken = (text: string, { start, end }: Piece, { words, caret }: Offer) =>
  `${text.slice(0, start)}${words.slice(0, caret)}^${words.slice(caret)}${text.slice(end)}`;
const shown = (offers: readonly Offer[]) => offers.map(({ text }) => text);
const take = (marked: string, known: Known, text: string) => {
  const here = at(marked, known);
  const offer = here.offers.find((one) => one.text === text);
  assert.ok(offer, `${text} is offered at ${marked}: ${shown(here.offers).join(', ')}`);
  return taken(here.text, here.piece, offer);
};

const VALUES = [
  'revising', 'revis', 'revised draft', 'Revised Draft', 'sea-glass', 'sea glass', 'tilted earth', 'two  spaces', ' padded ', 'tag:sea', 'https://example.org/a',
  ':colon', '/slash', '-dash', '#sea', '[[Low Water]]', '[[Low Water|the book]]', 'a] b', 'see [1]', '] first', 'The "Tide" Review', 'The "Tide"', '"Tide"', '12"',
  'it’s “here”', 'see] "x"', 'a, b (c)', 'one|two', 'Ébène', 'мокрый песок', '潮汐', '2026-12-05', "Novin'a", '…', 'x',
];
const NAMES = ['tags', 'draft_status', 'pipeline.state', 'wg-word-goal', 'word goal', 'Écrit le', 'topics', 'project', 'x'];
/** Each name with every value, two to a note, no note having them all; some values are in several notes. */
const AWKWARD: Head[] = VALUES.flatMap((value, i) => [
  Object.fromEntries(NAMES.map((name) => [name, [value, VALUES[(i + 3) % VALUES.length]!]])),
  ...(i % 4 ? [] : [Object.fromEntries(NAMES.map((name) => [name, value]))]),
]);

test('whatever value is offered, taken it is one filter that finds the notes counted', async (t) => {
  const { known, finds } = await library(t, AWKWARD);
  let [exact, most] = [0, 0];
  for (const name of NAMES) {
    for (const marked of [`[${name}:^`, `-[${name}: ^`, `[${name}:"^`, ...(name.includes(' ') ? [] : [`${name}:^`, `-${name}:"^`])]) {
      const { text, piece, offers } = at(marked, known);
      assert.ok(offers.length > 20, `${marked} offers ${offers.length}`);
      for (const offer of offers) {
        const query = parseQuery(taken(text, piece, offer).replace('^', ''));
        assert.deepEqual([query.filters.length, query.words, query.filters[0]!.not], [1, '', marked.startsWith('-')], offer.words);
        const found = marked.startsWith('-') ? AWKWARD.length - await finds(offer.words) : await finds(offer.words);
        if (offer.sure) assert.equal(found, offer.count, `${offer.words} for ${offer.text}`);
        else assert.ok(found > 0 && found <= offer.count, `${offer.words} finds ${found} of at most ${offer.count}`);
        if (offer.sure) exact += 1;
        else most += 1;
      }
    }
  }
  assert.ok(exact > 500 && most > 50, `both kinds were asked for: ${exact}, ${most}`);
});

test('every value that a note holds is found by something offered for its property', async (t) => {
  const { known, answer, finds } = await library(t, AWKWARD);
  for (const name of NAMES) {
    const { offers } = at(`[${name}:^`, known);
    for (const { value } of answer.used[name]!) {
      // a note of its own with this value alone tells which of the offers find it
      const { finds: alone } = await library(t, [{ [name]: value }]);
      const by = [];
      for (const { words } of offers) if (await alone(words)) by.push(words);
      assert.ok(by.length, `${name}: ${value}`);
    }
  }
  assert.equal(await finds('[tags:nothing such]'), 0);
});

test('a value is put as plainly as finds it and no other, in the form it is typed in', async (t) => {
  const { known } = await library(t, [
    { tags: ['revising', 'revis', 'tilted earth', 'tag:sea'], 'word goal': ['ten', 'ten pages'], venue: 'The "Tide" Review', 'pipeline.state': 'waiting', project: '[[Low Water|the book]]' },
    { tags: 'tilted earth', topics: ['Salt Road|the road', 'Salt Road|roads'], project: '../projects/Bell%20Rock.html' }, { tags: 'Tilted-Earth' },
  ]);
  const wants: [string, string, string][] = [
    ['tags:^', 'revising', 'tags:revising^'],
    // a start that finds a longer value too is made the whole of it
    ['tags:^', 'revis', 'tags:"revis"^'],
    ['[tags:^', 'revis', '[tags:"revis"]^'],
    ['tags:^', 'tilted earth', 'tags:"tilted earth"^'],
    ['[tags:til^', 'tilted earth', '[tags:tilted earth]^'],
    ['-tags:"til^', 'tilted earth', '-tags:"tilted earth"^'],
    ['tags:^', 'tag:sea', 'tags:tag:sea^'],
    ['[word goal:^', 'ten', '[word goal:"ten"]^'],
    ['venue:^', 'The "Tide" Review', '[venue:The "Tide" Review]^'],
    // the last part of a name is made the whole of it, and the case of one typed in full is left
    ['state:^', 'waiting', 'pipeline.state:waiting^'],
    ['Pipeline.State:w^', 'waiting', 'Pipeline.State:waiting^'],
    ['topic:^', 'Salt Road', 'topics:"Salt Road"^'],
    ['project:^', 'the book', 'project:[[Low Water|the book]]^'],
    ['project:^', 'Bell Rock', 'project:../projects/Bell%20Rock.html^'],
  ];
  assert.deepEqual(wants.map(([marked, text]) => take(marked, known, text)), wants.map(([, , out]) => out));
});

test('each value says how many notes hold it, the most first, and at most how many where one note may hold two spellings', async (t) => {
  const { known } = await library(t, [
    { draft_status: 'revising', tags: ['sea glass', 'sea-glass', 'storm'] }, { draft_status: 'revising', tags: 'storm' }, { draft_status: 'downdraft', tags: ['Sea Glass'] },
    { 'pipeline.status': 'sent' },
  ]);
  const said = (marked: string) => at(marked, known).offers.map(({ text, detail }) => [text, detail]);
  assert.deepEqual(said('tags:^'), [['Sea Glass', 'up to 3 notes'], ['storm', '2 notes']]);
  // the values that notes may have and none does come last, and say so
  assert.deepEqual(said('draft_status:^'), [['revising', '2 notes'], ['downdraft', '1 note'],
    ...['pantsing', 'updraft', 'revised', 'submitted', 'published', 'evergreen'].map((value) => [value, 'no notes yet'])]);
  // a name that means two properties says which each value is of
  assert.deepEqual(said('status:^').slice(0, 3), [['revising', 'draft_status · 2 notes'], ['downdraft', 'draft_status · 1 note'], ['sent', 'pipeline.status · 1 note']]);
  assert.deepEqual(said('-draft_status:rev^'), [['revising', '2 notes'], ['revised', 'no notes yet']]);
  // the letters typed are found where search finds them: at the start of a value, and then of a word in it
  assert.deepEqual(said('tags:gl^'), [['Sea Glass', 'up to 3 notes']]);
  assert.deepEqual(said('tags:ea^'), []);
  const marked = (piece: string) => at(piece, known).offers.map(({ text, letters }) => letters && text.slice(...letters));
  assert.deepEqual([marked('tags:gl^'), marked('[STAT^').slice(0, 2), marked('tags:^')], [['Gl'], ['stat', 'stat'], [null, null]]);
});

test('a value typed in full is not offered by itself, and is with a longer one', async (t) => {
  const { known } = await library(t, [{ tags: ['revis', 'revising', 'storm'] }]);
  assert.deepEqual(['tags:storm^', '[tags:sto^rm]', 'tags:Storm^', 'tags:revis^', 'tags:"storm^', '[tags:storm^'].map((marked) => shown(at(marked, known).offers)),
    [[], [], [], ['revis', 'revising'], ['storm'], ['storm']]);
});

/** What may stand around a piece, and pieces with the caret in each place of them. */
const BEFORE = ['', 'dusk ', '"a tags:b" ', '[deadline] ', '-tags:"a b" the  ', '12" '];
const AFTER = ['', ' wall', '  -tags:"a b"', ' "tags:c d"', ' [deadline]'];
const PIECES = ['draft_status:revising', '-[draft_status:revising]', '[draft_status: ]', 'tags:"a b"', '[tags:"a b"]', 'tags:', '-tags:"a', '[', '[ta', '[tags:', '[tags:a', '[word goal:x]', 'draft_', 'pipeline.state'];

test('taking an offer changes the piece at the caret and nothing before or after it, wherever in the piece the caret is', async (t) => {
  const { known, finds } = await library(t, [{ draft_status: 'revising', tags: ['a b', 'a b c', 'fox'], 'word goal': 'x', 'pipeline.state': 'sent' }]);
  await finds('fox');
  let looked = 0;
  for (const [before, after] of BEFORE.flatMap((one) => AFTER.map((other) => [one, other] as const))) {
    for (const whole of PIECES) {
      for (let i = 1; i <= whole.length; i++) {
        const text = before + whole + after;
        const piece = pieceAt(text, before.length + i);
        if (!piece || !asksFor(piece)) continue;
        assert.equal(piece.start, before.length, `${text} at ${i}`);
        for (const offer of offersFor(piece, known)) {
          const now: string = taken(text, piece, offer).replace('^', '');
          assert.ok(now.startsWith(before) && now.endsWith(after), `${text} at ${i} became ${now}`);
          looked += 1;
          if (piece.value === null) continue;
          // with a value there it is one filter more, and what stood around it reads as it did
          const filters = (words: string): string[] => parseQuery(words).filters.map(({ typed }) => typed);
          assert.deepEqual(filters(now), filters(`${before}${after}`).toSpliced(parseQuery(before).filters.length, 0, offer.words), now);
        }
      }
    }
  }
  assert.ok(looked > 3000, `${looked} were taken`);
});

test('a name is put with its colon and the caret after that, and its values are what is offered next', async (t) => {
  const { known } = await library(t, [{ draft_status: 'revising', tags: 'fox', 'word goal': 'x', 'pipeline.state': 'sent' }]);
  const wants: [string, string, string][] = [
    ['draft_^', 'draft_status', 'draft_status:^'],
    ['the -[dr^ wall', 'draft_status', 'the -[draft_status:^ wall'],
    ['[^', 'tags', '[tags:^'],
    ['[wo^]', 'word goal', '[word goal:^]'],
    // the value that stands there stays
    ['dra^ft_status:revising', 'draft_status', ''],
    ['ta^gs:fox wall', 'tags', ''],
    ['[ta^gs: fox] wall', 'tags', ''],
    ['pipeline.^', 'pipeline.state', 'pipeline.state:^'],
    ['draft_^status:revising', 'draft_status', ''],
  ];
  for (const [marked, text, out] of wants) if (out) assert.equal(take(marked, known, text), out);
  // a name that stands there already is not offered in its own place
  for (const [marked, , out] of wants) if (!out) assert.deepEqual(shown(at(marked, known).offers), [], marked);
  assert.equal(take('[p^:fox]', known, 'pipeline.state'), '[pipeline.state:^fox]');
  assert.equal(take('t_^:fox wall', knownFrom({ keys: [], fixed: {}, used: { 't_a': [{ value: 'x', count: 1 }], 't_b c': [{ value: 'x', count: 1 }] } }), 't_b c'), '[t_b c:^fox] wall');
  const next = at('draft_status:^', known);
  assert.equal(next.offers[0]!.text, 'revising');
});

/** Names in the order an alphabet has them, whatever their case, written out by hand. */
const IN_ORDER = [
  'aardvark', 'aliases', 'Battle', 'created', 'draft_status', 'Écrit le', 'eel', 'format', 'modified', 'mood', 'Öre', 'Pipeline.State',
  'project', 'provenance.author', 'provenance.published', 'provenance.url', 'provinces', 'role', 'setting', 'Ship', 'stern', 'tags',
  'topics', 'type', 'wg-word-goal', 'word goal', 'zebra',
];
/** Those the scheme gives, which are offered whether or not a note has them. */
const GIVEN = ['created', 'format', 'modified', 'provenance.author', 'provenance.published', 'provenance.url', 'role', 'setting', 'tags', 'topics'];
const BY_SCHEME = ['tags', 'topics', 'setting', 'format', 'role', 'created', 'modified', 'provenance'];
const notesWith = (counts: readonly (readonly [string, number])[], keys: string[] = []): KnownProperties =>
  ({ keys, fixed: {}, used: Object.fromEntries(counts.map(([name, count]) => [name, [{ value: 'x', count }]])) });

test('whatever names a library has and however much each is used, they are offered alphabetically, and those that begin with the letters typed first', () => {
  let seed = 7;
  const below = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  let narrowed = 0;
  for (let round = 0; round < 60; round++) {
    // pages.properties gives no values of the dates and the provenance
    const counts = IN_ORDER.filter((name) => !/^(?:created|modified|aliases|provenance)\b/.test(name) && below(3))
      .map((name): [string, number] => [name, 1 + below(40)]);
    const has = new Set([...GIVEN, ...counts.map(([name]) => name)]);
    const shuffled = counts.map((one) => [below(1000), one] as const).sort((a, b) => a[0] - b[0]).map(([, one]) => one);
    const known = knownFrom(notesWith(shuffled, BY_SCHEME));
    const all = IN_ORDER.filter((name) => has.has(name));
    assert.deepEqual(shown(at('[^', known).offers), all, `round ${round}`);
    for (const typed of ['p', 'pro', 's', 'st', 't', 'w', 'e', 'go']) {
      const starts = all.filter((name) => name.toLowerCase().startsWith(typed));
      const later = all.filter((name) => !starts.includes(name) && name.toLowerCase().split(/[._ -]/).slice(1).some((part) => part.startsWith(typed)));
      assert.deepEqual(shown(at(`[${typed}^`, known).offers), [...starts, ...later], `round ${round}: ${typed}`);
      if (starts.length && later.length) narrowed += 1;
    }
  }
  assert.ok(narrowed > 60, `both kinds were found together: ${narrowed}`);
});

test('every name is listed however many there are, and only values are cut to the rows a list has', () => {
  const many = Array.from({ length: 70 }, (_, i) => `mark_${String(i).padStart(2, '0')}`);
  const known = knownFrom({ keys: [], fixed: {}, used: {
    ...notesWith(many.map((name, i) => [name, 100 - i])).used,
    zebra: Array.from({ length: 70 }, (_, i) => ({ value: `stripe ${i}`, count: 900 })),
  } });
  const names = at('[^', known);
  assert.deepEqual(shown(names.offers), [...many, 'zebra']);
  assert.ok(rowsFor(names.piece) >= 71, `${rowsFor(names.piece)} rows of names`);
  const values = at('[zebra:^', known);
  assert.deepEqual([rowsFor(values.piece), values.offers.length], [50, 51]);
});

test('the few names hinted are those most used, what the librarian keeps coming last, and stand alphabetically', () => {
  const hints = (counts: [string, number][], typed: string) => {
    const known = knownFrom(notesWith(counts));
    return shown(hintsFor(at(`${typed}^`, known).piece, known));
  };
  // the most used are late in the alphabet, and one that only holds the letters is used more than any
  assert.deepEqual(hints([['stable', 1], ['stack', 2], ['state', 4], ['status_note', 7], ['station', 9], ['cargo.stack', 50]], 'sta'), ['state', 'station', 'status_note']);
  assert.deepEqual(hints([['cargo.stern', 50], ['anchor.stern', 2], ['stern', 1]], 'ste'), ['stern', 'anchor.stern', 'cargo.stern']);
  assert.deepEqual(hints([['type', 90], ['typo', 3], ['typeset', 2], ['typhoon', 1]], 'typ'), ['typeset', 'typhoon', 'typo']);
  assert.deepEqual(hints([['type', 90], ['typo', 3]], 'typ'), ['type', 'typo']);
});

test('a name no note has says so, and letters find a name by its start or that of a later part', async (t) => {
  const { known } = await library(t, [
    { type: 'lore', draft_status: 'revising', tags: ['fox', 'sea'], modified: '2026-12-05', 'pipeline.state': 'sent' }, { type: 'lore', tags: 'fox' }, { type: 'lore' },
  ]);
  const unused = ['stage', 'project', 'setting', 'topics', 'role', 'format', 'wg-word-goal', 'wg-daily-word-goal', 'pipeline.venue', 'pipeline.date'];
  const had = ['tags', 'draft_status', 'pipeline.state', 'aliases', 'type', 'created', 'modified', 'provenance.author', 'provenance.published', 'provenance.url'];
  const names = at('[^', known).offers.map(({ text, detail }) => [text, detail]);
  assert.deepEqual(names.map(([name]) => name).sort(), [...unused, ...had].sort());
  for (const [name, detail] of names) assert.equal(detail, unused.includes(name!) ? 'no notes yet' : '', name);
  // in brackets a space is a _
  assert.deepEqual(['[sta^', '[draft st^', '[TAG^', '[raft^', '[.^'].map((marked) => (pieceAt(marked.replace('^', ''), marked.indexOf('^')) ? shown(at(marked, known).offers) : null)),
    [['stage', 'draft_status', 'pipeline.state'], ['draft_status'], ['tags'], [], null]);
});

test('no name or value is said to be in no note while one has it', async (t) => {
  const names = [...DEFAULT_SCHEME.vocabulary.flatMap((name) => (name === 'pipeline' ? ['pipeline.state', 'pipeline.venue', 'pipeline.date'] : name === 'provenance' ? ['provenance.author'] : [name])), 'title', 'x'];
  const { known, finds } = await library(t, [Object.fromEntries(names.map((name) => [name, 'evergreen']))]);
  const { offers } = at('[^', known);
  for (const name of names) assert.equal(await finds(`[${name}]`), 1, name);
  assert.deepEqual(offers.filter(({ detail }) => detail).map(({ text }) => text), []);
  const values = at('stage:^', known).offers.filter(({ detail }) => detail === 'no notes yet').map(({ words }) => words);
  assert.equal(values.length, 4);
  for (const words of values) assert.equal(await finds(words), 0, words);
});

test('plain letters open no list, whatever they begin, and a sign of a filter does', async (t) => {
  const { known } = await library(t, [{ draft_status: 'revising', tags: 'fox', 'pipeline.state': 'sent' }]);
  const asks = (marked: string) => { const piece = pieceAt(marked.replace('^', ''), marked.indexOf('^')); return !!piece && asksFor(piece); };
  for (const words of ['draft^', 'tags^', '-tags^', 'the tag^', 'draft-^', 'the king^', 'dr^aft the']) assert.equal(asks(words), false, words);
  for (const signed of ['[^', '-[^', '[t^', 'draft_^', 'pipeline.^', 'tags:^', 'ta^gs:fox', '-tags:^', 'tags:"^', 'the [^ king']) assert.equal(asks(signed), true, signed);
  // and what is no filter, or is one that is whole, is no place for one
  for (const other of ['^', 'the ^', '"tags:^', '"the tags:^', 'x:y "the tags:^', '10:3^', 'https:/^', 'https:^//x', 'tags:"fox"^', '[tags]^', '[tags:^]fox', '[[Low^', 'tags:fox ^', '- ^', 'a,b^', '“the tags:^', 'ta^,gs']) {
    assert.equal(pieceAt(other.replace('^', ''), other.indexOf('^')), null, other);
  }
  const hints = (marked: string) => hintsFor(at(marked, known).piece, known).map(({ text, words }) => [text, words]);
  assert.deepEqual(hints('dra^'), [['draft_status', 'draft_status:']]);
  assert.deepEqual(hints('the -sta^'), [['draft_status', '-draft_status:'], ['pipeline.state', '-pipeline.state:']]);
  // two letters begin too many words, and a name no note has is no hint; nor is one where the list is
  assert.deepEqual(['dr^', 'mod^', 'set^', 'raft^', 'tags:^', '[tag^'].map(hints), [[], [], [], [], [], []]);
});

test('a filter asked for is begun beside what is typed, and never in place of it', () => {
  const spots: [string, { at: number; space: boolean }][] = [
    ['^', { at: 0, space: false }], ['the ^', { at: 4, space: false }], ['the^', { at: 3, space: true }], ['t^he king', { at: 3, space: true }], ['the ^king', { at: 8, space: true }],
    ['"the la^mp" x', { at: 10, space: true }], ['tags:"a ^b" x', { at: 10, space: true }], ['the ^ king', { at: 4, space: false }],
  ];
  for (const [marked, spot] of spots) {
    const text = marked.replace('^', '');
    assert.deepEqual(spotFor(text, marked.indexOf('^')), spot, marked);
    const now = spot.space ? `${text.slice(0, spot.at)} ${text.slice(spot.at)}` : text;
    assert.ok(emptyPiece(now, spot.at + Number(spot.space)), marked);
  }
  assert.equal(emptyPiece('the', 1), null);
  assert.equal(emptyPiece('the', 3), null);
});

test('a library with nothing to offer offers nothing', () => {
  const known = knownFrom({ keys: [], fixed: {}, used: {} });
  assert.deepEqual(['[^', 'tags:^', 'draft_^'].map((marked) => at(marked, known).offers), [[], [], []]);
});
