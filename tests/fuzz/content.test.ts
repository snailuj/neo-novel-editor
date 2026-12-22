// The random edits: pages as NEO writes them, only new words put in, and every kind reached.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { edit } from './lib/content.ts';
import { rng } from './lib/rng.ts';

/** 400 edits of one text, each with the words it minted and what it was called, numbers aside. */
function sample(p: string, before: string | null) {
  return Array.from({ length: 400 }, (_, seed) => {
    const minted: string[] = [];
    const made = edit(rng(seed), p, before, () => { minted.push(`wB${100 + minted.length}k`); return minted.at(-1)!; });
    return { ...made, minted, kind: made.name.replace(/ \d+$| (?:title|note|blurb)$/, '') };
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

test('a page stays compact paragraphs, blank ones as NEO writes them', () => {
  const before = '<p>wA1b</p><p><br></p><p>wA2c wA3d</p>';
  const made = sample('wiki/Harbour.html', before);
  assert.deepEqual(kindsOf(made), ['append to paragraph', 'delete file', 'delete paragraph', 'insert blank paragraph', 'insert paragraph']);
  const page = /^(?:<p>(?:<br>|w[AB]\d+[a-z](?: w[AB]\d+[a-z])*)<\/p>)+$/;
  for (const m of made) if (m.after !== null) assert.match(m.after, page, m.name);
  assertNewWordsAreMinted(before, made);
  const emptied = sample('book-a/chapters/c1.html', '<p>wA1b</p>').find((m) => m.kind === 'delete paragraph')!;
  assert.equal(emptied.after, '<p><br></p>');
});

test('a JSON file has keys set and deleted and list items added and removed', () => {
  const before = '{\n  "title": "wA1b",\n  "tags": [\n    "wA2c",\n    "wA3d"\n  ]\n}\n';
  const made = sample('book-a/book.json', before);
  assert.deepEqual(kindsOf(made), ['add list item', 'delete file', 'delete key', 'remove list item', 'set key']);
  for (const m of made) if (m.after !== null) JSON.parse(m.after);
  assertNewWordsAreMinted(before, made);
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
