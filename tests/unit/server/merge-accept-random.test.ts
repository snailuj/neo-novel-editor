// Rule: when the writer accepts every suggestion, in any order, each word the offline side
// added stands once, no word doubles, and no paragraph the device never saw is gone. A word
// the server added may only give way where the offline side rewrote the same words. Checked on
// random pages of common words with one unique word in each paragraph and in each edit.
//
// There is one exception. A paragraph rewritten until hardly a word is left cannot be told
// from a new one, so it is proposed beside the old one, and an old word it kept stands twice.
// That must stay rare.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeHtml } from '../../../server/merge/html.ts';
import { paragraphTexts } from '../../../src/hoard/html.ts';
import { acceptAll } from './accept.ts';

/** MERGE_PAGES=100000 runs more of them. */
const PAGES = Number(process.env.MERGE_PAGES ?? 6000);
const COMMON = 'the the the a a and of to in was he she it her his that on with had for at but not they then storm harbour night door light old window hand face eyes sea road house'.split(' ');
interface Para { words: string[] }

function random(seed: number): () => number {
  let a = seed;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const unique = (text: string) => { const m = new Map<string, number>(); for (const x of text.match(/\bq\d+\b/g) ?? []) m.set(x, (m.get(x) ?? 0) + 1); return (x: string) => m.get(x) ?? 0; };

for (const edits of [1, 3]) {
  test(`up to ${edits} edit(s) on each side`, () => {
    const seen = { clean: 0, suggested: 0, refused: 0, stranded: 0, gaveWay: 0, keptTwice: 0 };
    for (let seed = 1; seed <= PAGES; seed += 1) {
      const r = random(seed * 7919 + edits);
      const pick = (n: number) => Math.floor(r() * n);
      let last = 0;
      const fresh = () => { last += 1; return `q${last}`; };
      const common = (n: number) => Array.from({ length: n }, () => COMMON[pick(COMMON.length)]);
      const make = (): Para => ({ words: [...common(1 + pick(9)), fresh()] });
      const base = Array.from({ length: 2 + pick(7) }, make);
      const change = () => {
        const l = base.map((p) => ({ words: [...p.words] }));
        for (let n = 1 + pick(edits); n > 0; n -= 1) {
          const x = r();
          const i = pick(l.length);
          if (l.length === 0 || x < 0.25) l.splice(pick(l.length + 1), 0, make());
          else if (x < 0.6) l[i].words.splice(pick(l[i].words.length + 1), r() < 0.4 ? 1 + pick(2) : 0, ...common(pick(3)), fresh());
          else if (x < 0.7) l.splice(i, 1);
          else if (x < 0.8) l.splice(pick(l.length), 0, ...l.splice(i, 1));
          else if (x < 0.9 && l[i].words.length > 3) { const k = 1 + pick(l[i].words.length - 1); l.splice(i, 1, { words: l[i].words.slice(0, k) }, { words: l[i].words.slice(k) }); }
          else if (i + 1 < l.length) l.splice(i, 2, { words: [...l[i].words, ...l[i + 1].words] });
        }
        return l;
      };
      const html = (l: Para[]) => l.map((p) => `<p>${p.words.join(' ')}</p>`).join('');
      const [b, s, o] = [base, change(), change()].map(html);
      const merged = mergeHtml(...([b, s, o].map((x) => Buffer.from(x)) as [Buffer, Buffer, Buffer]));
      if (merged === null) { seen.refused += 1; continue; }
      const { suggestions } = merged;
      seen[suggestions.length > 0 ? 'suggested' : 'clean'] += 1;
      const text = merged.bytes.toString();
      const page = paragraphTexts(text);
      const label = `seed ${seed}\n base ${b}\n server ${s}\n offline ${o}\n page ${text}\n${suggestions.map((x) => `  ${x.kind} [${x.anchor.exact}] => [${x.proposed}]`).join('\n')}`;
      const [B, S, O, M] = [b, s, o, text].map(unique);
      const all = Array.from({ length: last }, (_, i) => `q${i + 1}`);
      for (const w of all) {
        assert.ok(M(w) <= 1, `${label}\n ${w} stands ${M(w)} times in the page`);
        if (S(w) && !B(w)) assert.equal(M(w), 1, `${label}\n the server's ${w} is not in the page`);
      }
      assert.equal(new Set(suggestions.map((x) => x.pIdx)).size, suggestions.length, `${label}\n two suggestions on one paragraph`);
      const orders = [suggestions, [...suggestions].reverse(), [...suggestions].sort(() => r() - 0.5)];
      for (const order of orders) {
        const { paragraphs, stranded } = acceptAll(page, order);
        const A = unique([...paragraphs, ...stranded.map((x) => x.proposed ?? '')].join('\n'));
        if (stranded.length > 0) seen.stranded += 1;
        const after = `${label}\n accepted: ${JSON.stringify(paragraphs)}, stranded ${stranded.length}`;
        for (const w of all) {
          if (O(w) && (!B(w) || S(w))) assert.ok(A(w) >= 1, `${after}\n ${w} is lost`);
          if (stranded.length === 0 && A(w) > 1) {
            assert.ok(B(w) && A(w) === 2, `${after}\n ${w} stands ${A(w)} times`);
            seen.keptTwice += 1;
          }
          if (S(w) && !B(w) && A(w) === 0) {
            seen.gaveWay += 1;
            const on = suggestions.find((x) => unique(x.anchor.exact)(w) > 0);
            const shared = on!.anchor.exact.split(' ').filter((x) => b.includes(x));
            assert.ok(on!.proposed !== undefined && shared.length > 0, `${after}\n ${w}, which the device never saw, is gone with its paragraph`);
          }
        }
      }
    }
    if (process.env.MERGE_PAGES) console.log(edits, JSON.stringify(seen));
    assert.ok(seen.clean > PAGES / 20 && seen.suggested > PAGES / 4 && seen.refused < PAGES / 50, JSON.stringify(seen));
    assert.ok(seen.stranded < PAGES / 50 && seen.keptTwice / 3 <= PAGES / 1000, JSON.stringify(seen));
  });
}
