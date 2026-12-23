// Rule: whatever the two sides did, the merged page holds every server change, holds nothing
// twice that no side doubled, and once the writer accepts every suggestion each word the offline
// side put in is there too and none is there more often than the two sides made it -- or the
// merge is refused. Checked on every small list of paragraphs and on random longer ones. It
// counts words and knows nothing of how the merge finds changes; merge-accept-random.test.ts
// does the same for paragraphs of prose.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeHtml } from '../../../server/merge/html.ts';
import { paragraphTexts } from '../../../src/hoard/html.ts';
import { anchorAt, anchorPoint, locate } from '../../../src/hoard/marks/anchor.ts';
import { acceptAll } from './accept.ts';

const html = (list: readonly string[]) => list.map((w) => (w.startsWith('#') ? `<h2>${w}</h2>` : w.startsWith('/') ? `<p><i>${w.slice(1)}</i></p>` : `<p>${w}</p>`)).join('');
const plain = (list: readonly string[]) => list.map((w) => w.replace(/^\//, '').trim());
const words = (list: readonly string[]) => list.flatMap((l) => l.split(/\s+/).filter((w) => w !== ''));
const count = (list: readonly string[]) => { const m = new Map<string, number>(); for (const x of list) m.set(x, (m.get(x) ?? 0) + 1); return (x: string) => m.get(x) ?? 0; };

interface Seen { clean: number; suggested: number; refused: number }

function check(base: string[], server: string[], offline: string[], seen: Seen): void {
  const label = `base ${base} | server ${server} | offline ${offline}`;
  const r = mergeHtml(...[base, server, offline].map((l) => Buffer.from(html(l))) as [Buffer, Buffer, Buffer]);
  if (r === null) { seen.refused += 1; assert.ok([...base, ...server, ...offline].some((w) => /^[#/]/.test(w)) || !server.length, `${label}: plain words refused`); return; }
  seen[r.suggestions.length > 0 ? 'suggested' : 'clean'] += 1;
  const text = r.bytes.toString();
  const merged = [...text.matchAll(/<(p|h2)>(?:<i>)?(.*?)(?:<\/i>)?<\/\1>/g)].map((m) => m[2]);
  const paragraphs = paragraphTexts(text);
  const all = `${label} gives ${merged} and ${JSON.stringify(r.suggestions.map((x) => [x.kind, x.anchor.exact, x.proposed]))}`;
  const [B, S, O, M] = [plain(base), plain(server), plain(offline), merged].map(count);
  for (const w of new Set(plain([...base, ...server, ...offline]).filter((x) => x !== ''))) {
    const [b, s, o, m] = [B(w), S(w), O(w), M(w)];
    // The page: the server's count, moved only by an offline change to a paragraph the server left alone.
    assert.ok(m === s || (s === b && m >= Math.min(b, o) && m <= Math.max(b, o)), `${all}: ${w} stands ${m} times`);
  }
  for (const x of r.suggestions) {
    const at = locate(paragraphs, x.anchor);
    assert.ok(at !== null && at.pIdx === x.pIdx && at.off === x.anchor.off, `${all}: ${x.kind} on ${x.pIdx} is found at ${JSON.stringify(at)}`);
    assert.deepEqual(x.anchor, x.kind === 'insertion' ? anchorPoint(paragraphs, x.anchor) : anchorAt(paragraphs, { ...x.anchor, len: 0 }), all);
  }
  assert.equal(new Set(r.suggestions.map((x) => x.pIdx)).size, r.suggestions.length, `${all}: two suggestions on one paragraph`);
  // The page once every suggestion is accepted.
  const taken = acceptAll(paragraphs, r.suggestions);
  // Among one-letter paragraphs an insertion can lose its place once its neighbours change; its card still holds the words.
  assert.ok(taken.stranded.every((x) => x.kind === 'insertion'), all);
  const headings = [...text.matchAll(/<h2>(.*?)<\/h2>/g)].map((m) => m[1]);
  const T = count(words([...taken.paragraphs, ...taken.stranded.map((x) => x.proposed ?? ''), ...headings.filter((h) => !paragraphs.includes(h))]));
  const [Bw, Sw, Ow] = [plain(base), plain(server), plain(offline)].map((l) => count(words(l)));
  for (const w of new Set(words(plain([...base, ...server, ...offline])))) {
    const [b, s, o, n] = [Bw(w), Sw(w), Ow(w), T(w)];
    const accepted = `${all}: once accepted, ${w} stands ${n} times in ${taken.paragraphs}`;
    assert.ok(n <= Math.max(b, s, o, s + o - b), accepted);
    if (o > b) assert.ok(n >= o - b + Math.min(b, s), accepted);
    if (s > b) assert.ok(n >= s - b + Math.min(b, o), accepted);
  }
  for (const w of new Set(plain(base).filter((x) => x !== ''))) {
    if (Ow(w) === 0 && Bw(w) === 1 && Sw(w) === 1 && S(w) === 1) assert.equal(T(w), 0, `${all}: the offline side took out ${w}, and nothing says so`);
  }
}

function lists(alphabet: string[], max: number): string[][] {
  let last: string[][] = [[]];
  const out: string[][] = [[]];
  for (let n = 0; n < max; n += 1) { last = last.flatMap((l) => alphabet.map((c) => [...l, c])); out.push(...last); }
  return out;
}

test('on every small page', () => {
  const seen: Seen = { clean: 0, suggested: 0, refused: 0 };
  const all = lists(['a', 'b', 'c'], 3);
  for (const b of all) for (const s of all) for (const o of all) check(b, s, o, seen);
  assert.ok(seen.suggested > 10000 && seen.clean > 2000, JSON.stringify(seen));
});

test('on random pages with edits, moves, copies, empty lines, headings and italics', () => {
  const seen: Seen = { clean: 0, suggested: 0, refused: 0 };
  for (let seed = 1; seed <= 20000; seed += 1) {
    let state = seed;
    const r = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
    const pick = (n: number) => Math.floor(r() * n);
    const words = [...'abcdefghijklmn'];
    const mutate = (list: string[], fresh: string) => {
      const l = [...list];
      for (let n = pick(4); n > 0; n -= 1) {
        const i = pick(l.length);
        switch (l.length === 0 ? 0 : pick(8)) {
          case 0: l.splice(pick(l.length + 1), 0, `${fresh}${pick(3)}`); break;
          case 1: l.splice(i, 1); break;
          case 2: l.splice(pick(l.length), 0, ...l.splice(i, 1)); break;
          case 3: l.splice(pick(l.length + 1), 0, l[i]); break;
          case 4: l[i] = `${l[i].replace(/^\//, '')} ${fresh}`.trim(); break;
          case 5: l.splice(pick(l.length + 1), 0, words[pick(words.length)]); break;
          case 6: if (r() < 0.3) l.splice(i, 0, ''); break;
          default: if (r() < 0.2 && !/^[#/]/.test(l[i]) && l[i] !== '') l[i] = `/${l[i]}`;
        }
      }
      return l;
    };
    const base = Array.from({ length: pick(9) }, () => `${r() < 0.05 ? '#' : ''}${words[pick(words.length)]}`);
    const shared = r() < 0.2 ? mutate(base, 'both') : base;
    check(base, mutate(shared, 'server'), mutate(shared, 'offline'), seen);
  }
  assert.ok(seen.clean > 3000 && seen.suggested > 3000 && seen.refused > 100, JSON.stringify(seen));
});
