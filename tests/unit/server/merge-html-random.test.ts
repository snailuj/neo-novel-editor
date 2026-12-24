// Rules, checked on every small page and on random pages of short, repetitive prose, where
// whole paragraphs, sentences and words turn up again and again:
// - Page-Or-One-Card: every paragraph the device put in stands in the page or on a card, and
//   none more often than the two sides made it;
// - Server-Stands: every paragraph the server put in stands in the page;
// - Card-Is-The-Paragraph: a card holds whole paragraphs of the device, letter for letter, and
//   the paragraphs it would replace are on the page, and on no other card;
// - Accept-Swaps-Only: accepting every card, in any order, takes out the paragraphs shown and
//   puts in the card's, and changes no other.
// They count words and know nothing of how the merge finds changes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeHtml } from '../../../server/merge/html.ts';
import { letters } from '../../../src/hoard/html.ts';
import { aim } from '../../../src/hoard/marks/swap.ts';
import { asPage, acceptAll, lettersOf } from './accept.ts';
import { change, prose, random } from './prose.ts';

/** MERGE_PAGES=200000 runs more of them. */
const PAGES = Number(process.env.MERGE_PAGES ?? 20000);
const page = (list: readonly string[]) => list.map((t) => (t.startsWith('#') ? `<h2>${t}</h2>` : `<p>${t}</p>`)).join('');
const count = (list: readonly string[]) => { const m = new Map<string, number>(); for (const x of list) m.set(x, (m.get(x) ?? 0) + 1); return (x: string) => m.get(x) ?? 0; };
const wordsIn = (list: readonly string[]) => list.flatMap((t) => t.split(/\s+/).filter((w) => w !== ''));

interface Seen { clean: number; carded: number; refused: number; left: number; twice: number }
const none = (): Seen => ({ clean: 0, carded: 0, refused: 0, left: 0, twice: 0 });

export function check(base: string[], server: string[], offline: string[], seen: Seen, label = ''): void {
  const [bh, sh, oh] = [base, server, offline].map(page);
  const r = mergeHtml(Buffer.from(bh), Buffer.from(sh), Buffer.from(oh));
  const sides = `${label}\n base    ${JSON.stringify(base)}\n server  ${JSON.stringify(server)}\n offline ${JSON.stringify(offline)}`;
  if (r === null) {
    seen.refused += 1;
    const [had, has] = [count(base), count(offline)];
    const emptied = server.every((t) => t === '' || has(t) < had(t)); // no paragraph left to put a card on
    assert.ok(emptied || [...base, ...server, ...offline].some((t) => /^#|<i>/.test(t)), `${sides}\n plain paragraphs refused`);
    return;
  }
  seen[r.suggestions.length > 0 ? 'carded' : 'clean'] += 1;
  const html = r.bytes.toString();
  const now = lettersOf(html);
  const merged = [...html.matchAll(/<(p|h2)>(.*?)<\/\1>/g)].map((m) => letters(m[2]));
  const cards = r.suggestions.map((x) => x.swap.card.map(letters));
  const all = `${sides}\n page    ${JSON.stringify(merged)}\n${r.suggestions.map((x) => `  ${x.kind} on ${x.pIdx}: ${JSON.stringify(x.swap)}`).join('\n')}`;
  const [b, s, o] = [base, server, offline].map((l) => l.map((t) => letters(t)));
  const [B, S, O, M, C] = [b, s, o, merged, cards.flat()].map(count);
  for (const t of new Set([...b, ...s, ...o])) {
    if (t === '') continue;
    assert.ok(M(t) >= S(t) - Math.max(0, B(t) - O(t)), `${all}\n the server's "${t}" is not in the page`);
    assert.ok(M(t) + C(t) >= O(t) - Math.max(0, B(t) - S(t)), `${all}\n the device's "${t}" is lost`);
    assert.ok(M(t) <= Math.max(B(t), S(t), O(t), S(t) + O(t) - B(t)), `${all}\n "${t}" is doubled in the page`);
  }
  const used = new Set<number>();
  for (const x of r.suggestions) {
    const at = aim(asPage(now), x);
    if (x.swap.page.length > 0) {
      assert.deepEqual(now.slice(x.pIdx, x.pIdx + x.swap.page.length), x.swap.page.map(letters), all);
      assert.deepEqual([at?.how, at?.count], ['same', x.swap.page.length], all);
      for (let i = x.pIdx; i < x.pIdx + x.swap.page.length; i += 1) { assert.ok(!used.has(i), `${all}\n two cards on paragraph ${i}`); used.add(i); }
    } else assert.ok(at !== null, all);
    for (const t of x.swap.card.map(letters)) assert.ok(O(t) > 0, `${all}\n the device has no paragraph "${t}"`);
  }
  const [Bw, Sw, Ow] = [b, s, o].map((l) => count(wordsIn(l)));
  const headings = merged.filter((t) => t.startsWith('#'));
  for (const order of [r.suggestions, [...r.suggestions].reverse()]) {
    const done = acceptAll(now, order);
    seen.left += done.left.length;
    const taken = order.filter((x) => !done.left.includes(x));
    const [gone, come] = [taken.flatMap((x) => x.swap.page), taken.flatMap((x) => x.swap.card)].map((l) => count(l.map(letters)));
    const [before, after] = [now, done.paragraphs].map(count);
    for (const t of new Set([...now, ...done.paragraphs])) assert.equal(after(t), before(t) - gone(t) + come(t), `${all}\n accepted ${JSON.stringify(done.paragraphs)}\n "${t}"`);
    const T = count(wordsIn([...done.paragraphs, ...headings, ...done.left.flatMap((x) => x.swap.card.map(letters))]));
    // Rare: a paragraph moved on one side and split or joined on the other can come twice.
    if (wordsIn([...b, ...s, ...o]).some((w) => T(w) > Bw(w) + Math.max(0, Sw(w) - Bw(w)) + Math.max(0, Ow(w) - Bw(w)))) seen.twice += 1;
  }
}

function lists(alphabet: string[], max: number): string[][] {
  let last: string[][] = [[]];
  const out: string[][] = [[]];
  for (let n = 0; n < max; n += 1) { last = last.flatMap((l) => alphabet.map((c) => [...l, c])); out.push(...last); }
  return out;
}

test('on every small page', () => {
  const seen = none();
  const all = lists(['Yes.', 'Yes. He nodded.', 'No.'], 3);
  for (const b of all) for (const s of all) for (const o of all) check(b, s, o, seen);
  assert.ok(seen.carded > 10000 && seen.clean > 2000, JSON.stringify(seen));
});

for (const edits of [1, 4]) {
  test(`on random pages of prose, up to ${edits} edit(s) on each side`, () => {
    const seen = none();
    for (let seed = 1; seed <= PAGES; seed += 1) {
      const r = random(seed * 7919 + edits);
      const base = prose(r, 1 + Math.floor(r() * 8));
      const shared = r() < 0.2 ? change(r, base, 1) : base;
      check(base, change(r, shared, edits), change(r, shared, edits), seen, `seed ${seed}`);
    }
    if (process.env.MERGE_PAGES) console.log(edits, JSON.stringify(seen));
    assert.ok(seen.clean > PAGES / 20 && seen.carded > PAGES / 10 && seen.refused > PAGES / 1000 && seen.refused < PAGES / 10 && seen.twice < PAGES / 10, JSON.stringify(seen));
  });
}
