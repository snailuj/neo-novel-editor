// Rule: whatever the offline side changed is in the merged text, in a suggestion, or the
// merge is refused (counted unanchored, which the server answers 412). Checked on random
// small paragraph lists, where both sides edit, add, drop, move, copy and restyle paragraphs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blocks, mergeHtml } from '../../../server/merge/html.ts';
import { merge3 } from '../../../server/merge/sequence.ts';

const LETTERS = ['A', 'B', 'C', 'D', 'E'];
const para = (word: string, italic: boolean) => (italic ? `<p><i>${word}</i></p>` : `<p>${word}</p>`);
const word = (html: string) => html.replace(/<[^>]*>/g, '');

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One or two random changes: new words, a new paragraph, a drop, a swap, a copy, or italic toggled. */
function mutate(list: string[], r: () => number): string[] {
  const out = [...list];
  const pick = (n: number) => Math.floor(r() * n);
  const fresh = () => para(`${LETTERS[pick(LETTERS.length)]}${pick(3)}`, false);
  for (let n = 1 + pick(2); n > 0; n -= 1) {
    const i = pick(out.length + 1);
    switch (pick(6)) {
      case 0: if (out.length) out[Math.min(i, out.length - 1)] = fresh(); break;
      case 1: out.splice(i, 0, fresh()); break;
      case 2: if (out.length > 1) out.splice(Math.min(i, out.length - 1), 1); break;
      case 3: if (out.length > 1) { const a = pick(out.length); const b = pick(out.length); [out[a], out[b]] = [out[b], out[a]]; } break;
      case 4: if (out.length) out.splice(i, 0, out[pick(out.length)]); break;
      default: if (out.length) { const j = Math.min(i, out.length - 1); out[j] = para(word(out[j]), !out[j].includes('<i>')); }
    }
  }
  return out;
}

const counts = (words: string[]) => words.reduce((m, w) => m.set(w, (m.get(w) ?? 0) + 1), new Map<string, number>());
const isSubsequence = (small: string[], big: string[]) => { let i = 0; for (const x of big) if (i < small.length && x === small[i]) i += 1; return i === small.length; };
/**
 * The server side already made every change the offline side made here: what the offline side
 * added is there, what it dropped is gone, and if it reordered paragraphs the server still
 * holds, the server holds them in that order too.
 */
function serverHasIt(base: string[], server: string[], offline: string[]): boolean {
  const [b, s, o] = [base, server, offline].map(counts);
  for (const [h, n] of o) if (n > (b.get(h) ?? 0) && (s.get(h) ?? 0) < n) return false;
  for (const [h, n] of b) if (n > (o.get(h) ?? 0) && (s.get(h) ?? 0) > (o.get(h) ?? 0)) return false;
  // A new order of paragraphs the server removed is moot: nothing of it is left to move.
  const left = new Map([...b].map(([h, n]) => [h, Math.min(n, s.get(h) ?? 0)]));
  const kept = offline.filter((h) => { const n = left.get(h) ?? 0; if (n === 0) return false; left.set(h, n - 1); return true; });
  return isSubsequence(kept, base) || isSubsequence(kept, server);
}

test('on random paragraph lists, no offline change is dropped without a suggestion or a refusal', () => {
  const seeds = 3000;
  let clashes = 0;
  for (let seed = 1; seed <= seeds; seed += 1) {
    const r = rng(seed);
    const base = Array.from({ length: 1 + Math.floor(r() * 4) }, () => para(LETTERS[Math.floor(r() * LETTERS.length)], false));
    const server = mutate(base, r);
    const offline = mutate(base, r);
    const label = `seed ${seed}: base ${base.join('')} server ${server.join('')} offline ${offline.join('')}`;
    const result = mergeHtml(Buffer.from(base.join('')), Buffer.from(server.join('')), Buffer.from(offline.join('')));
    if (result.unanchored > 0) continue;
    const pieces = merge3(base, server, offline, (b) => b);
    const changedClash = pieces.some((p) => p.kind === 'clash' && p.offline.join('') !== p.base.join('') && !serverHasIt(p.base, p.server, p.offline));
    if (changedClash) {
      clashes += 1;
      assert.ok(result.suggestions.length > 0, `${label}: a clashing offline change was answered merged with nothing kept`);
    }
    // In a clash the server's paragraphs stand, so a paragraph the offline side added there
    // (beyond the base's copies) must be proposed, unless the server's side already holds it
    // besides the base copies it kept. Paragraphs count whole, markup included; a proposal
    // carries words only, so it counts for any paragraph of its words. Clean pieces apply the
    // offline side by construction (merge-sequence tests).
    const proposed = counts(result.suggestions.flatMap((x) => (x.proposed ? [x.proposed] : [])));
    for (const p of pieces) {
      if (p.kind !== 'clash') continue;
      const [b, s, o] = [p.base, p.server, p.offline].map(counts);
      for (const [h, n] of o) {
        const added = n - (b.get(h) ?? 0);
        if (added <= 0) continue;
        const need = added + Math.min(b.get(h) ?? 0, s.get(h) ?? 0);
        assert.ok((s.get(h) ?? 0) + (proposed.get(word(h)) ?? 0) >= need, `${label}: the offline side added ${h}, and it is neither in the text nor proposed`);
      }
    }
  }
  assert.ok(clashes > 200, `the random lists reached a changed clash often enough: ${clashes} of ${seeds}`);
});
