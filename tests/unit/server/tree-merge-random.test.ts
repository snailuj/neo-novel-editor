// Rule: a save sent again after a lost answer never changes the file again, whatever another
// device wrote in between, and whatever the first send could not put in the file is kept
// aside or refused. Checked on random saves of one-word paragraphs from a tiny vocabulary,
// so repeats, and changes that cancel out, are common.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ApiError } from '../../../server/errors.ts';
import type { PutResult } from '../../../server/tree.ts';
import { openTestTree, tempHoard } from './hoard.ts';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

test('a merged save sent again leaves the file as it stands, whatever was written since', async (t) => {
  const h = tempHoard(t);
  const { tree } = await openTestTree(h);
  const seen = { merged: 0, refused: 0, backToBase: 0 };
  for (let seed = 1; seed <= 500; seed += 1) {
    const r = rng(seed);
    const pick = (n: number) => Math.floor(r() * n);
    const mutate = (list: string[]) => {
      const out = [...list];
      for (let n = 1 + pick(2); n > 0; n -= 1) {
        const i = pick(out.length + 1);
        if (r() < 0.5) out.splice(i, 0, 'xyz'[pick(3)]); else out.splice(i, 1);
      }
      return out;
    };
    const html = (list: string[]) => Buffer.from(`<h2>T</h2>${list.map((w) => `<p>${w}</p>`).join('')}`);
    const p = `book-b1/chapters/r${seed}.html`;
    const onDisk = () => readFileSync(path.join(h.repo, 'library', p), 'utf8');
    const send = (bytes: Buffer, ifMatch: string): Promise<PutResult | ApiError> => tree.put(p, bytes, { ifMatch })
      .catch((e) => { if (e instanceof ApiError && e.code === 'stale') return e; throw e; });

    const base = Array.from({ length: 1 + pick(3) }, () => 'xyz'[pick(3)]);
    const v0 = (await tree.put(p, html(base), { ifNoneMatch: '*' })).version;
    const v1 = (await tree.put(p, html(mutate(base)), { ifMatch: v0 })).version;
    if (v1 === v0) continue; // the server side changed nothing, so the save below is no merge
    const before = onDisk();
    const offline = html(mutate(base));
    const first = await send(offline, v0);
    if (first instanceof ApiError) { seen.refused += 1; assert.equal(onDisk(), before, `seed ${seed}: refused, yet the file moved`); }
    else if (first.merged) seen.merged += 1;
    else continue; // both sides made the same file

    // Half the time another device writes in between, often putting the file back as the base was.
    if (r() < 0.5) {
      const now = (await tree.read(p)).version;
      await tree.put(p, html(r() < 0.5 ? base : mutate(base)), { ifMatch: now });
    }
    const between = onDisk();
    if (between === html(base).toString()) seen.backToBase += 1;
    if (between === offline.toString()) continue;
    const again = await send(offline, v0);
    if (first instanceof ApiError) continue; // never saved, so this is its first save: nothing to repeat
    assert.equal(onDisk(), between, `seed ${seed}: base ${html(base)} server ${before} offline ${offline} then ${between}: the second send changed the file (${JSON.stringify(again)})`);
  }
  assert.ok(seen.merged > 150 && seen.backToBase > 30, JSON.stringify(seen));
  await tree.close();
});
