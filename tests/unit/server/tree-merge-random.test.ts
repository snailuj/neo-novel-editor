// Rule: over any run of saves, lost answers, repeats, restarts and other devices' writes, a
// device that follows port-plan/holiday-review/save-id.md never has a save applied twice, and
// a save that is answered as in holds both sides' changes exactly once, in the page or, where
// they clash, as suggestions in its marks. Checked on random
// one-word paragraphs from a small vocabulary, so repeats and changes that cancel are common.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import type { Mark } from '../../../src/generated/hoard-marks-v1.js';
import { type Hoard, openTestTree, tempHoard } from './hoard.ts';

// The restarts here are clean ones, so nothing needs to be flushed to the disk (tree-merge.test.ts stops the server mid-write).
const quick = (file: string, bytes: string | Uint8Array) => writeFile(file, bytes);
/** MERGE_SEEDS=3000 runs more of them. */
const SEEDS = Number(process.env.MERGE_SEEDS ?? 240);
const WORDS = [...'abcdefgh'];
const html = (list: string[]) => Buffer.from(list.map((w) => `<p>${w}</p>`).join(''));
const times = (list: string[], w: string) => list.filter((x) => x === w).length;

test('random saves with lost answers and typing meanwhile hold each change once, in the page or as suggestions', async (t) => {
  const h = tempHoard(t);
  const seen = { plain: 0, merged: 0, suggested: 0, repeats: 0, typedOn: 0 };
  // Four servers at once, each with its own library and state, to keep the run short.
  await Promise.all([1, 2, 3, 4].map((n) => seeds({ ...h, library: `library${n}`, state: `${h.state}${n}` }, n, seen)));
  assert.ok(Object.values(seen).every((n) => n > 40), JSON.stringify(seen));
});

async function seeds(h: Hoard, first: number, seen: Record<'plain' | 'merged' | 'suggested' | 'repeats' | 'typedOn', number>): Promise<void> {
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
    for (let step = 0; step < 3; step += 1) {
      const start = text;
      if (r() < 0.6) await other(mutate(file()));
      const mine = mutate(start);
      const before = file();
      const had = marks();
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
      const made = marks().slice(had.length);
      assert.deepEqual(marks().slice(0, had.length), had, `${label}: marks there before stay`);
      seen[made.length > 0 ? 'suggested' : answer.merged ? 'merged' : 'plain'] += 1;
      const proposed = made.flatMap((m) => (m.proposed ? [m.proposed.trim()] : []));
      for (const w of WORDS) {
        const [b, s, o, m] = [start, before, mine, after].map((l) => times(l, w));
        const all = `${label} gives ${after}, proposes ${proposed}: ${w}`;
        // With no clash every word counts what each side added and took.
        if (!answer.merged) assert.equal(m, o, all);
        else assert.ok(m === s || (s === b && m >= Math.min(b, o) && m <= Math.max(b, o)), all);
        if (o > b) assert.ok(m + times(proposed, w) >= o - b + Math.min(b, s), all);
      }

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
