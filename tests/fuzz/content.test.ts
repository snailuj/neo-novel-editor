// The random edits: pages as NEO and a browser's editable page write them, only new words put
// in, and every kind of block and edit reached.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { edit, editUnit, insertBeside, paragraphUnits, shift, unitCount, withBlocks } from './lib/content.ts';
import { rng } from './lib/rng.ts';

/** 800 edits of one text, each with the words it minted and what it was called, numbers aside. */
function sample(p: string, before: string | null) {
  return Array.from({ length: 800 }, (_, seed) => {
    const minted: string[] = [];
    const made = edit(rng(seed), p, before, () => { minted.push(`wB${100 + minted.length}k`); return minted.at(-1)!; });
    return { ...made, minted, kind: made.name.replace(/ \d+/g, '').replace(/ (?:title|note|blurb)$/, '') };
  });
}
const kindsOf = (made: { kind: string }[]) => [...new Set(made.map((m) => m.kind))].sort();
const WORD = /w[AB]\d+[a-z]/g;

function assertNewWordsAreMinted(before: string, made: ReturnType<typeof sample>) {
  const old = new Set(before.match(WORD));
  for (const m of made) {
    for (const word of m.after?.match(WORD) ?? []) assert.ok(old.has(word) || m.minted.includes(word), `${m.name}: ${word}`);
  }
}

const words = 'w[AB]\\d+[a-z](?: w[AB]\\d+[a-z])*';
const BLOCK = `<p>(?:<br>|\\*\\*\\*(?: ${words})?|${words})</p>|<h2>${words}</h2>|<div>${words}</div>|<ul>(?:<li>${words}</li>)+</ul>|<ol>(?:<li>${words}</li>)+</ol>|${words}`;
const PAGE = new RegExp(`^(?:${BLOCK})+$`);
const RICH = '<h2>wA1b</h2><p><br></p>wA4e<ul><li>wA2c</li><li>wA3d</li></ul><div>wA5f</div>';

test('a page stays blocks of the kinds an editable page holds, and every kind is edited', () => {
  const made = sample('wiki/Harbour.html', RICH);
  for (const m of made) {
    if (m.after === null) continue;
    assert.match(m.after, PAGE, m.name);
    assert.doesNotMatch(m.after, /[a-z]w[AB]\d/, `${m.name}: two words fused`);
  }
  assertNewWordsAreMinted(RICH, made);
  const kinds = kindsOf(made);
  for (const kind of ['p', 'h2', 'div', 'ul', 'ol', 'text']) assert.ok(kinds.includes(`insert ${kind} block`), `${kind}: ${kinds.join(', ')}`);
  for (const kind of ['p', 'h2', 'div', 'text']) {
    assert.ok(kinds.includes(`delete ${kind} block`), `delete ${kind}: ${kinds.join(', ')}`);
    assert.ok(kinds.includes(`append to ${kind} block`), `append ${kind}: ${kinds.join(', ')}`);
  }
  for (const kind of ['append to li of ul block', 'delete li of ul block', 'insert li in ul block', 'insert blank paragraph', 'insert scene break', 'delete file']) {
    assert.ok(kinds.includes(kind), `${kind}: ${kinds.join(', ')}`);
  }
  const emptied = sample('book-a/chapters/c1.html', '<h2>wA1b</h2>').find((m) => m.kind === 'delete h2 block')!;
  assert.equal(emptied.after, '<p><br></p>');
});

test('a JSON file has keys set and deleted and list items added and removed', () => {
  const before = '{\n  "title": "wA1b",\n  "tags": [\n    "wA2c",\n    "wA3d"\n  ]\n}\n';
  for (const [p, gone] of [['library.json', ['delete file']], ['book-a/book.json', []]] as const) {
    const made = sample(p, before);
    assert.deepEqual(kindsOf(made), ['add list item', ...gone, 'delete key', 'remove list item', 'set key'], p);
    for (const m of made) if (m.after !== null) JSON.parse(m.after);
    assertNewWordsAreMinted(before, made);
  }
});

test('a JSON file that no longer parses is edited by line', () => {
  const made = sample('book-a/book.json', '{ "title": "wA1b",\n');
  assert.ok(made.some((m) => m.after?.includes('wA1b') && m.after !== '{ "title": "wA1b",\n'));
});

test('a notes file is edited by line, and a missing file is created with new words', () => {
  const made = sample('notes.md', 'wA1b\nwA2c\n');
  for (const m of made) if (m.after) assert.match(m.after, /^(?:[^<\n]+\n)+$/, m.name);
  assertNewWordsAreMinted('wA1b\nwA2c\n', made);
  for (const p of ['notes.md', 'wiki/Harbour.html', 'library.json']) {
    const created = sample(p, null);
    assertNewWordsAreMinted('', created);
    for (const m of created) {
      assert.equal(m.kind, 'create');
      assert.ok(m.minted.length > 0 && m.minted.every((word) => m.after!.includes(word)), p);
    }
  }
});

/** The same unit of `before` edited on two devices: what each left. */
function both(p: string, before: string, at: number) {
  let n = 0;
  const appended = editUnit(rng(1), p, before, at, 'append', () => `wB${++n}k`).after!;
  const deleted = editUnit(rng(1), p, before, at, 'delete', () => `wB${++n}k`).after!;
  return { appended, deleted };
}

test('a clash edits the unit asked for, on a page, in a list, in loose text', () => {
  const before = '<h2>wA1b</h2><p>wA2c</p><ul><li>wA3d</li><li>wA4e</li></ul>wA5f<div>wA6g</div>';
  assert.equal(unitCount('wiki/Harbour.html', before), 6);
  const more = '(?: wB\\dk)+';
  const li = both('wiki/Harbour.html', before, 3);
  assert.match(li.appended, new RegExp(`^<h2>wA1b</h2><p>wA2c</p><ul><li>wA3d</li><li>wA4e${more}</li></ul>wA5f<div>wA6g</div>$`));
  assert.equal(li.deleted, '<h2>wA1b</h2><p>wA2c</p><ul><li>wA3d</li></ul>wA5f<div>wA6g</div>');
  const heading = both('wiki/Harbour.html', before, 0);
  assert.match(heading.appended, new RegExp(`^<h2>wA1b${more}</h2><p>wA2c</p>`));
  assert.equal(heading.deleted, '<p>wA2c</p><ul><li>wA3d</li><li>wA4e</li></ul>wA5f<div>wA6g</div>');
  const loose = both('wiki/Harbour.html', before, 4);
  assert.match(loose.appended, new RegExp(`</ul>wA5f${more}<div>`));
  assert.equal(loose.deleted, '<h2>wA1b</h2><p>wA2c</p><ul><li>wA3d</li><li>wA4e</li></ul><div>wA6g</div>');
});

test('a clash edits the unit asked for, in a JSON file and a text file', () => {
  const json = '{\n  "title": "wA1b",\n  "note": "wA2c",\n  "tags": [\n    "wA3d"\n  ]\n}\n';
  assert.equal(unitCount('library.json', json), 3);
  const note = both('library.json', json, 1);
  assert.match(JSON.parse(note.appended).note, /^wA2c(?: wB\dk)+$/);
  assert.deepEqual(JSON.parse(note.deleted), { title: 'wA1b', tags: ['wA3d'] });
  const tags = both('library.json', json, 2);
  assert.match(JSON.parse(tags.appended).tags.join(' '), /^wA3d(?: wB\dk)+$/);
  assert.equal(unitCount('notes.md', 'wA1b\nwA2c\n'), 2);
  const line = both('notes.md', 'wA1b\nwA2c\n', 1);
  assert.match(line.appended, /^wA1b\nwA2c(?: wB\dk)+\n$/);
  assert.equal(line.deleted, 'wA1b\n');
});

const blocksOf = (html: string) => html.match(new RegExp(BLOCK, 'g'))!;

test('a shift moves, swaps or copies whole blocks and mints no word', () => {
  const page = '<h2>wA1b</h2><p>wA2c wA3d</p><p><br></p><ul><li>wA4e</li><li>wA5f</li></ul><div>wA6g</div>';
  for (const how of ['move', 'swap', 'copy'] as const) {
    for (let seed = 0; seed < 200; seed += 1) {
      const made = shift(rng(seed), 'wiki/Harbour.html', page, how)!;
      const after = blocksOf(made.after!);
      if (how === 'copy') {
        const rest = [...after];
        for (const block of blocksOf(page)) rest.splice(rest.indexOf(block), 1);
        assert.equal(rest.length, 1, made.name);
        assert.ok(blocksOf(page).includes(rest[0]), made.name);
        assert.deepEqual(made.moved, [rest[0].match(WORD)], made.name);
      } else {
        assert.deepEqual([...after].sort(), blocksOf(page).sort(), made.name);
        assert.notDeepEqual(made.after!.match(WORD), page.match(WORD), made.name);
        assert.equal(made.moved.length, how === 'swap' ? 2 : 1, made.name);
      }
    }
  }
  assert.equal(shift(rng(1), 'wiki/Harbour.html', '<p><br></p><p>wA1b</p>', 'move'), null, 'one block has nothing to move past');
  assert.equal(shift(rng(1), 'wiki/Harbour.html', '<p><br></p>', 'copy'), null);
  const lines = shift(rng(3), 'notes.md', 'wA1b\nwA2c\nwA3d\n', 'swap')!;
  assert.deepEqual(lines.after!.split('\n').filter(Boolean).sort(), ['wA1b', 'wA2c', 'wA3d']);
});

test('a random edit of a page moves, swaps and copies blocks too', () => {
  const kinds = kindsOf(sample('wiki/Harbour.html', RICH));
  for (const how of ['move', 'swap', 'copy']) assert.ok(kinds.some((k) => k.startsWith(`${how} `)), `${how}: ${kinds.join(', ')}`);
});

test('a page is grown until enough blocks hold words', () => {
  let n = 0;
  const grown = withBlocks(rng(1), 'wiki/Harbour.html', '<p>wA1b</p><p><br></p>', 3, () => `wB${++n}k`).after!;
  assert.equal(blocksOf(grown).filter((b) => /w[AB]\d/.test(b)).length, 3);
  assert.equal(grown.includes('wA1b'), true);
});

test('paragraphs alone can be asked for: counted, grown to and clashed over', () => {
  const page = '<h2>wA1b</h2><p>wA2c</p><ul><li>wA3d</li><li>wA4e</li></ul><p><br></p><p>wA5f</p>';
  assert.deepEqual(paragraphUnits('wiki/Harbour.html', page), [1, 5]);
  let n = 0;
  const grown = withBlocks(rng(1), 'wiki/Harbour.html', page, 3, () => `wB${++n}k`, 'p').after!;
  assert.equal(grown.match(/<p>w[AB]\d+[a-z]/g)!.length, 3);
  assert.equal(paragraphUnits('wiki/Harbour.html', grown).length, 3);
});

test('a block, list item or tag is put right beside the one holding a word', () => {
  const page = '<p>wA1b</p><ul><li>wA2c</li><li>wA3d</li></ul><p>wA4e</p>';
  const put = (p: string, text: string, word: string, side: 0 | 1) => insertBeside(p, text, word, side, () => 'wB9z').after;
  assert.equal(put('wiki/Harbour.html', page, 'wA4e', 0), '<p>wA1b</p><ul><li>wA2c</li><li>wA3d</li></ul><p>wB9z</p><p>wA4e</p>');
  assert.equal(put('wiki/Harbour.html', page, 'wA1b', 1), '<p>wA1b</p><p>wB9z</p><ul><li>wA2c</li><li>wA3d</li></ul><p>wA4e</p>');
  assert.equal(put('wiki/Harbour.html', page, 'wA3d', 0), '<p>wA1b</p><ul><li>wA2c</li><li>wB9z</li><li>wA3d</li></ul><p>wA4e</p>');
  assert.equal(put('wiki/Harbour.html', page, 'wA7q', 0), `${page}<p>wB9z</p>`, 'the word is gone: at the end');
  assert.equal(put('notes.md', 'wA1b\nwA2c\n', 'wA2c', 0), 'wA1b\nwB9z\nwA2c\n');
  const json = '{\n  "title": "wA5f",\n  "tags": [\n    "wA1b",\n    "wA2c"\n  ]\n}\n';
  assert.deepEqual(JSON.parse(put('library.json', json, 'wA2c', 0)!), { title: 'wA5f', tags: ['wA1b', 'wB9z', 'wA2c'] });
  assert.deepEqual(JSON.parse(put('library.json', json, 'wA1b', 1)!).tags, ['wA1b', 'wB9z', 'wA2c']);
  assert.deepEqual(JSON.parse(put('library.json', '{}', 'wA1b', 0)!).tags, ['wB9z']);
});

test('a shift can keep to the blocks named, a copy going among them too', () => {
  const page = '<p>wA1b</p><p>wA2c</p><p>wA3d</p><p>wA4e</p><p>wA5f</p><p>wA6g</p>';
  const among = new Set(['wA3d', 'wA4e', 'wA5f']);
  for (const how of ['move', 'swap', 'copy'] as const) {
    for (let seed = 0; seed < 200; seed += 1) {
      const made = shift(rng(seed), 'wiki/Harbour.html', page, how, among)!;
      const words = made.after!.match(WORD)!;
      assert.deepEqual(words.slice(0, 2), ['wA1b', 'wA2c'], made.name);
      assert.equal(words.at(-1), 'wA6g', made.name);
      for (const word of made.moved.flat()) assert.ok(among.has(word), made.name);
    }
  }
});
