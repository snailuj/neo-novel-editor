// The changes made to meet in a merge or to be refused by it, judged by the server's own two
// merges on the bytes alone: the harness code under test only makes the changes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsMerges, server } from './lib/asks.ts';
import type { ClashHow } from './lib/content.ts';
import { changeAt, makeRoom, tailOf, twoChanges, type Meet } from './lib/meet.ts';
import { wordsIn } from './lib/oracle.ts';
import { rng } from './lib/rng.ts';

// not there to import in a server that merges nothing
const { BOOK_RULES, mergeHtml, mergeJsonText } = server.merges
  ? { ...await import('../../server/merge/book.ts'), ...await import('../../server/merge/html.ts'), ...await import('../../server/merge/json.ts') }
  : {} as never;

let words = 0;
const mint = () => `wA${++words}b`;

const PAGE = 'wiki/Harbour.html';
/** A list and loose text ahead, which the server holds in one block with the paragraph after. */
const pageBase = () => '<p>wA9001b</p><ul><li>wA9002b</li></ul>wA9003b';
const jsonBase = () => `${JSON.stringify({ title: 'wA9004b', tags: ['wA9005b'] }, null, 2)}\n`;

const merged = (p: string, base: string, a: string, b: string): string | null => (p.endsWith('.html')
  ? mergeHtml(Buffer.from(base), Buffer.from(a), Buffer.from(b))?.toString('utf8') ?? null
  : mergeJsonText(base, a, b, BOOK_RULES)?.text ?? null);

const HOWS: [ClashHow, ClashHow][] = [['append', 'append'], ['append', 'delete'], ['delete', 'append']];

/** The words a change put in. */
const added = (base: string, after: string) => wordsIn(after).filter((w) => !wordsIn(base).includes(w));

for (const [p, start] of [[PAGE, pageBase()], ['library.json', jsonBase()]] as const) {
  test(`changes made apart merge, with both sides' words, in ${p}`, needsMerges, () => {
    const base = makeRoom(p, start, mint).after!;
    for (let seed = 1; seed <= 200; seed += 1) {
      const changes = twoChanges(rng(seed), p, base, 'apart');
      const hows = HOWS[seed % HOWS.length];
      const [a, b] = changes.map((change, i) => change(base, hows[i], mint).after!);
      assert.ok(a !== base && b !== base, `seed ${seed}: each side changed the file`);
      const out = merged(p, base, a, b);
      assert.ok(out !== null, `seed ${seed} ${hows}: refused\n${a}\n${b}`);
      for (const word of [...added(base, a), ...added(base, b)]) assert.ok(out.includes(word), `seed ${seed}: ${word}`);
    }
  });

  test(`changes that touch are refused, in ${p}`, needsMerges, () => {
    const base = makeRoom(p, start, mint).after!;
    for (const meet of ['same', 'beside'] as Meet[]) {
      for (let seed = 1; seed <= 200; seed += 1) {
        const changes = twoChanges(rng(seed), p, base, meet);
        const hows = HOWS[seed % HOWS.length];
        const [a, b] = changes.map((change, i) => change(base, hows[i], mint).after!);
        assert.ok(a !== base && b !== base, `seed ${seed}: each side changed the file`);
        assert.equal(merged(p, base, a, b), null, `seed ${seed} ${meet} ${hows}: merged\n${a}\n${b}`);
      }
    }
  });
}

test('a file has a tail to change only when it ends in enough distinct units', () => {
  const page = makeRoom(PAGE, pageBase(), mint).after!;
  const tail = tailOf(PAGE, page)!;
  assert.equal(tail.length, 10);
  assert.deepEqual(tail, wordsIn(page).slice(3).filter((_, i) => i % 2 === 0));
  assert.equal(tailOf(PAGE, pageBase()), null, 'three units');
  assert.equal(tailOf(PAGE, `${page}<p><br></p>`), null, 'a blank paragraph at the end');
  assert.equal(tailOf(PAGE, `${page}${page.slice(page.lastIndexOf('<p>'))}`), null, 'a paragraph that stands twice');
  const json = makeRoom('library.json', jsonBase(), mint).after!;
  assert.equal(tailOf('library.json', json)!.length, 10);
  const { note, ...without } = JSON.parse(json) as { note: string };
  assert.ok(note);
  assert.equal(tailOf('library.json', JSON.stringify(without)), null, 'a key is missing');
});

test('a change of a tag list puts a tag in ahead of the one named or takes that one out, rewording none', () => {
  const base = makeRoom('library.json', jsonBase(), mint).after!;
  const tags = (text: string) => (JSON.parse(text) as { tags: string[] }).tags;
  const word = tailOf('library.json', base)![4];
  const at = tags(base).indexOf(word);
  const change = changeAt(rng(1), 'library.json', word);
  const put = tags(change(base, 'append', mint).after!);
  assert.deepEqual([put.length, put.toSpliced(at, 1)], [tags(base).length + 1, tags(base)]);
  assert.deepEqual(tags(change(base, 'delete', mint).after!), tags(base).toSpliced(at, 1));
});
