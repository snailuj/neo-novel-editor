// Rule: over any run of saves, lost answers, repeats, restarts and other devices' writes, a
// device that follows port-plan/holiday-review/save-id.md never has a save applied twice, and
// a save that is answered as in holds both sides' changes exactly once, in the page or, where
// they clash, in what the page says once its suggestions are accepted. While the device types
// on, a later save changes the suggestions of the earlier ones and never adds a second on a
// paragraph. Checked on random one-word paragraphs from a small vocabulary, so repeats and
// changes that cancel are common.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import type { Mark } from '../../../src/generated/hoard-marks-v1.js';
import { acceptAll } from './accept.ts';
import { type Hoard, openTestTree, tempHoard } from './hoard.ts';

// The restarts here are clean ones, so nothing needs to be flushed to the disk (tree-merge.test.ts stops the server mid-write).
const quick = (file: string, bytes: string | Uint8Array) => writeFile(file, bytes);
/** MERGE_SEEDS=3000 runs more of them. */
const SEEDS = Number(process.env.MERGE_SEEDS ?? 240);
const WORDS = [...'abcdefgh'];
const html = (list: string[]) => Buffer.from(list.map((w) => `<p>${w}</p>`).join(''));
const words = (list: string[]) => list.flatMap((l) => l.split(/\s+/).filter((w) => w !== ''));
const times = (list: string[], w: string) => list.filter((x) => x === w).length;

test('random saves with lost answers and typing meanwhile hold each change once, in the page or as suggestions', async (t) => {
  const h = tempHoard(t);
  const seen = { plain: 0, merged: 0, suggested: 0, repeats: 0, typedOn: 0, chained: 0 };
  // Four servers at once, each with its own library and state, to keep the run short.
  await Promise.all([1, 2, 3, 4].map((n) => seeds({ ...h, library: `library${n}`, state: `${h.state}${n}` }, n, seen)));
  assert.ok(Object.values(seen).every((n) => n > 20), JSON.stringify(seen));
});

async function seeds(h: Hoard, first: number, seen: Record<'plain' | 'merged' | 'suggested' | 'repeats' | 'typedOn' | 'chained', number>): Promise<void> {
  let { tree } = await openTestTree(h, undefined, { writeFile: quick });
  for (let seed = first; seed <= SEEDS; seed += 4) {
    let state = seed;
    const r = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
    const pick = (n: number) => Math.floor(r() * n);
    const mutate = (list: string[]) => {
      const out = [...list];
      for (let n = 1 + pick(2); n > 0; n -= 1) {
        const i = pick(out.length + 1);
        if (r() < 0.6) out.splice(i, 0, WORDS[pick(WORDS.length)]); else out.splice(i, 1);
      }
      return out;
    };
    const p = `book-b1/chapters/r${seed}.html`;
    const file = () => [...readFileSync(path.join(h.repo, h.library, p), 'utf8').matchAll(/<p>(.)<\/p>/g)].map((m) => m[1]);
    const marks = (): Mark[] => { const m = path.join(h.repo, h.library, `.neo/book-b1/chapters/r${seed}.json`); return existsSync(m) ? JSON.parse(readFileSync(m, 'utf8')).marks : []; };
    let ids = 0;
    const other = async (list: string[]) => { await tree.put(p, html(list), { ifMatch: (await tree.read(p)).version }); };

    let text = Array.from({ length: 2 + pick(5) }, () => WORDS[pick(WORDS.length)]);
    let version = (await tree.put(p, html(text), { ifNoneMatch: '*' })).version;
    const history = [text];
    // For each page the device sent that the server merged, the marks that hold words of it.
    const heldFor = new Map<string, Set<string>>();
    const accepted = (page: string[], on: Mark[]) => { const all = acceptAll(page, on); return words([...all.paragraphs, ...all.stranded.map((x) => x.proposed ?? '')]); };
    for (let step = 0; step < 3; step += 1) {
      const start = text;
      if (r() < 0.6) await other(mutate(file()));
      const mine = mutate(start);
      const before = file();
      const had = marks();
      const held = heldFor.get(start.join()) ?? new Set<string>();
      const save = { ifMatch: version, device: 'laptop', saveId: `s${seed}-${ids += 1}` };
      const send = () => tree.put(p, html(mine), save);
      const label = `seed ${seed} step ${step}: base ${start} server ${before} offline ${mine}`;

      if (before.length === 0 && mine.length > 0) {
        // The other device emptied the page: no paragraph is left for a suggestion to sit on.
        await send().catch((e) => { assert.equal(e.code, 'stale', label); });
        assert.deepEqual(file(), start.length === 0 ? mine : before, label);
        break;
      }
      let answer = await send();
      const after = file();
      const now = marks();
      const theirs = (list: Mark[]) => list.filter((m) => had.some((x) => x.id === m.id) && !held.has(m.id));
      assert.deepEqual(theirs(now), theirs(had), `${label}: marks it did not make for this text stay`);
      const mineOf = (list: Mark[]) => list.filter((m) => m.state === 'open' && (held.has(m.id) || !had.some((x) => x.id === m.id)));
      const [waited, waits] = [had.filter((m) => m.state === 'open' && held.has(m.id)), mineOf(now)];
      // A save with no clash reads no marks, so a deletion whose paragraph was gone is left to the writer. It has no part in the count.
      const live = waits.filter((m) => m.kind !== 'deletion' || !waited.some((x) => x.id === m.id) || before.includes(m.anchor.exact));
      const old = new Set(had.map((m) => JSON.stringify(m)));
      const put = waits.filter((m) => !old.has(JSON.stringify(m)));
      assert.equal(new Set(put.map((m) => m.anchor.pIdx)).size, put.length, `${label} gives ${after}: two suggestions on one paragraph`);
      if (held.size > 0) seen.chained += 1;
      seen[waits.length > 0 ? 'suggested' : answer.merged ? 'merged' : 'plain'] += 1;
      const [asked, asks] = [accepted(before, waited), accepted(after, live)];
      for (const w of WORDS) {
        const [b, s, o, m, sa, ma] = [start, before, mine, after, asked, asks].map((l) => times(l, w));
        const all = `${label}, asked ${asked} gives ${after}, asks ${asks}: ${w} ${JSON.stringify([waited, waits].map((l) => l.map((x) => [x.kind, x.anchor, x.proposed])))}`;
        // With no clash every word counts what each side added and took.
        if (!answer.merged) assert.equal(m, o, all);
        else if (waited.length === 0) assert.ok(m === s || (s === b && m >= Math.min(b, o) && m <= Math.max(b, o)), all);
        else assert.ok(m >= Math.min(s, o) && m <= Math.max(b, s, o, s + o - b), all);
        if (o > b) assert.ok(ma >= o - b + Math.min(b, sa), all);
        if (sa > b) assert.ok(ma >= sa - b + Math.min(b, o), all);
        assert.ok(ma <= Math.max(b, sa, o, sa + o - b), all);
      }

      heldFor.set(mine.join(), new Set(answer.merged ? waits.map((m) => m.id) : []));

      if (r() < 0.6) {
        // The answer is lost. Others write, often an older text; the server may restart; the save goes out again.
        if (r() < 0.7) await other(r() < 0.6 ? history[pick(history.length)] : mutate(file()));
        if (r() < 0.1) { await tree.close(); ({ tree } = await openTestTree(h, undefined, { writeFile: quick })); }
        const between = file();
        const marked = marks();
        answer = await send();
        seen.repeats += 1;
        assert.deepEqual(file(), between, `${label} then ${between}: sent again, it changed the file`);
        assert.deepEqual(marks(), marked, `${label}: sent again, it made its suggestions again`);
      }
      history.push(mine);
      if (answer.merged && r() < 0.5) { text = mine; version = answer.sent; seen.typedOn += 1; } // typed on meanwhile
      else { text = file(); version = (await tree.read(p)).version; }
    }
  }
  await tree.close();
}
