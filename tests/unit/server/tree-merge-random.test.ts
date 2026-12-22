// Rule: over any run of saves, lost answers, repeats, restarts and other devices' writes, a
// device that follows port-plan/holiday-review/save-id.md never has a save applied twice, and
// a save that is answered as in holds both sides' changes exactly once. Checked on random
// one-word paragraphs from a small vocabulary, so repeats and changes that cancel are common.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ApiError } from '../../../server/errors.ts';
import type { SaveResult } from '../../../server/tree.ts';
import { type Hoard, openTestTree, tempHoard } from './hoard.ts';

const WORDS = [...'abcdefgh'];
const html = (list: string[]) => Buffer.from(list.map((w) => `<p>${w}</p>`).join(''));
const times = (list: string[], w: string) => list.filter((x) => x === w).length;

test('random saves with lost answers and typing meanwhile hold each change once, or are refused with nothing moved', async (t) => {
  const h = tempHoard(t);
  const seen = { plain: 0, merged: 0, refused: 0, repeats: 0, typedOn: 0 };
  // Four servers at once, each with its own library and state, to keep the run short.
  await Promise.all([1, 2, 3, 4].map((n) => seeds({ ...h, library: `library${n}`, state: `${h.state}${n}` }, n, seen)));
  assert.ok(Object.values(seen).every((n) => n > 60), JSON.stringify(seen));
});

async function seeds(h: Hoard, first: number, seen: Record<'plain' | 'merged' | 'refused' | 'repeats' | 'typedOn', number>): Promise<void> {
  let { tree } = await openTestTree(h);
  for (let seed = first; seed <= 600; seed += 4) {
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
      const save = { ifMatch: version, device: 'laptop', saveId: `s${seed}-${ids += 1}` };
      const send = (): Promise<SaveResult | ApiError> => tree.put(p, html(mine), save).catch((e) => { if (e instanceof ApiError && e.code === 'stale') return e; throw e; });
      const label = `seed ${seed} step ${step}: base ${start} server ${before} offline ${mine}`;

      let answer = await send();
      const after = file();
      if (answer instanceof ApiError) {
        seen.refused += 1;
        assert.deepEqual(after, before, `${label}: refused, yet the file moved`);
        break; // the device keeps its copy aside and starts again from the server's
      }
      seen[answer.merged ? 'merged' : 'plain'] += 1;
      // One side alone changed it, or both did: every word counts what each side added and took.
      for (const w of WORDS) assert.equal(times(after, w), answer.merged ? times(before, w) + times(mine, w) - times(start, w) : times(mine, w), `${label} gives ${after}: ${w}`);

      if (r() < 0.6) {
        // The answer is lost. Others write, often an older text; the server may restart; the save goes out again.
        if (r() < 0.7) await other(r() < 0.6 ? history[pick(history.length)] : mutate(file()));
        if (r() < 0.1) { await tree.close(); ({ tree } = await openTestTree(h)); }
        const between = file();
        answer = await send();
        seen.repeats += 1;
        assert.deepEqual(file(), between, `${label} then ${between}: sent again, it changed the file`);
        assert.ok(!(answer instanceof ApiError), `${label}: a save that is in was refused when sent again`);
      }
      history.push(mine);
      if (answer.merged && r() < 0.5) { text = mine; version = answer.sent; seen.typedOn += 1; } // typed on meanwhile
      else { text = file(); version = (await tree.read(p)).version; }
    }
  }
  await tree.close();
}
