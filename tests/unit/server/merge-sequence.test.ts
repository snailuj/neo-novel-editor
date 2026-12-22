// Rule: a three-way merge of two lists keeps every change that only one side made, and
// reports a clash exactly where both sides changed the same base items to different things.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { merge3, type Piece } from '../../../server/merge/sequence.ts';

const id = (s: string) => s;
const run = (b: string, s: string, o: string) => merge3([...b], [...s], [...o], id);
/** The merged list, with each clash written as {server|offline}. */
function show(pieces: Piece<string>[]): string {
  return pieces.map((p) => (p.kind === 'ok' ? p.items.join('') : `{${p.server.join('')}|${p.offline.join('')}}`)).join('');
}

test('no change on either side gives the base back', () => {
  assert.equal(show(run('abcd', 'abcd', 'abcd')), 'abcd');
});

test('a change only one side made is taken', () => {
  assert.equal(show(run('abcd', 'aXcd', 'abcd')), 'aXcd');
  assert.equal(show(run('abcd', 'abcd', 'abYd')), 'abYd');
  assert.equal(show(run('abcd', 'abcd', 'acd')), 'acd');
  assert.equal(show(run('abcd', 'abcd', 'abcdE')), 'abcdE');
});

test('changes to different items merge, adjacent ones included', () => {
  assert.equal(show(run('abcd', 'aXcd', 'abYd')), 'aXYd');
  assert.equal(show(run('abcd', 'Xbcd', 'abcY')), 'XbcY');
  assert.equal(show(run('abcd', 'bcd', 'abcdE')), 'bcdE');
});

test('the same change on both sides is made once', () => {
  assert.equal(show(run('abcd', 'aXcd', 'aXcd')), 'aXcd');
  assert.equal(show(run('abcd', 'acd', 'acd')), 'acd');
});

test('different changes to the same item clash, with each side given whole', () => {
  const pieces = run('abcd', 'aXcd', 'aYcd');
  assert.equal(show(pieces), 'a{X|Y}cd');
  const clash = pieces.find((p) => p.kind === 'clash');
  assert.deepEqual(clash, { kind: 'clash', base: ['b'], server: ['X'], offline: ['Y'] });
});

test('a delete on one side and an edit on the other clash', () => {
  assert.equal(show(run('abcd', 'acd', 'aYcd')), 'a{|Y}cd');
  assert.equal(show(run('abcd', 'aXcd', 'acd')), 'a{X|}cd');
});

test('inserts at the same point keep both, the server first', () => {
  assert.equal(show(run('abcd', 'abXcd', 'abYcd')), 'abXYcd');
  assert.equal(show(run('', 'X', 'Y')), 'XY');
});

test('a retry of a merge whose inserts met at one point keeps each insert once', () => {
  // First merge: base ab, the server put X between, the offline side Y. Result aXYb.
  assert.equal(show(run('ab', 'aXb', 'aYb')), 'aXYb');
  // The answer is lost and the offline side sends aYb again against base ab: the server now holds aXYb.
  assert.equal(show(run('ab', 'aXYb', 'aYb')), 'aXYb');
  // Shared runs at either end of the two inserts count once too.
  assert.equal(show(run('ab', 'aPXQb', 'aPYQb')), 'aPXYQb');
  assert.equal(show(run('', 'XY', 'X')), 'XY');
});

test('an insert at the edge of the other side\'s change, already made by that side too, counts once', () => {
  // The first merge put Y before the server's X; merging the same offline side again must not add Y twice.
  assert.equal(show(run('abcd', 'aXcd', 'aYbcd')), 'aYXcd');
  assert.equal(show(run('abcd', 'aYXcd', 'aYbcd')), 'aYXcd');
  // The mirror: Y after the server's X.
  assert.equal(show(run('abcd', 'aXcd', 'abYcd')), 'aXYcd');
  assert.equal(show(run('abcd', 'aXYcd', 'abYcd')), 'aXYcd');
  // A later offline save that holds the same insert and one more change.
  assert.equal(show(run('abcde', 'aYXcde', 'aYbcdE')), 'aYXcdE');
});

test('a change both sides made counts once when the server also changed the item beside it', () => {
  // The first merge put a before x; then the server dropped x and the offline side added b after it.
  assert.equal(show(run('x', 'a', 'axb')), 'ab');
  // The mirror, and both sides dropping the item on their own side of the shared insert.
  assert.equal(show(run('x', 'axb', 'a')), 'ab');
  assert.equal(show(run('xy', 'ay', 'xa')), 'a');
  // Two inserts that share an item in the middle.
  assert.equal(show(run('', 'ca', 'ab')), 'cab');
  // Shared inserts in another order have no one answer: a clash, never both orders in a row.
  assert.equal(show(run('', 'ab', 'ba')), '{ab|ba}');
});

test('an insert just before or after an item the other side edits is no clash', () => {
  assert.equal(show(run('abcd', 'aXcd', 'aYbcd')), 'aYXcd');
  assert.equal(show(run('abcd', 'aXcd', 'abYcd')), 'aXYcd');
});

test('an insert inside a run the other side replaced is a clash', () => {
  assert.equal(show(run('abcd', 'aXd', 'abYcd')), 'a{X|bYc}d');
});

// A tiny seeded generator, so a failure names a case that can be run again.
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

test('random edits to two separate halves always merge to both edits', () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const r = rng(seed);
    const n = 4 + Math.floor(r() * 12);
    // Distinct items, so the diff has one right answer.
    const base = Array.from({ length: n }, (_, i) => `b${i}`);
    const cut = 1 + Math.floor(r() * (n - 2));
    const edit = (part: string[], tag: string) => {
      const out: string[] = [];
      part.forEach((item, i) => {
        const roll = r();
        if (roll < 0.15) return; // delete
        if (roll < 0.3) out.push(`${tag}${i}`); // replace
        else out.push(item);
        if (r() < 0.15) out.push(`${tag}+${i}`); // insert after
      });
      return out;
    };
    // A kept item between the halves stands for the gap that makes them separate.
    const left = base.slice(0, cut);
    const right = base.slice(cut + 1);
    const server = [...edit(left, 's'), base[cut], ...right];
    const offline = [...left, base[cut], ...edit(right, 'o')];
    const pieces = merge3(base, server, offline, id);
    assert.ok(pieces.every((p) => p.kind === 'ok'), `seed ${seed}: ${show(pieces)}`);
    assert.deepEqual(pieces.flatMap((p) => (p.kind === 'ok' ? p.items : [])), [...server.slice(0, server.length - right.length), ...offline.slice(left.length + 1)], `seed ${seed}`);
  }
});

test('whatever the edits, one unchanged side gives the other, and equal sides give that side', () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const r = rng(seed);
    const pick = () => Array.from({ length: Math.floor(r() * 10) }, () => 'abcde'[Math.floor(r() * 5)]);
    const base = pick();
    const side = pick();
    const flat = (pieces: Piece<string>[]) => pieces.flatMap((p) => (p.kind === 'ok' ? p.items : ['!']));
    assert.deepEqual(flat(merge3(base, side, base, id)), side, `seed ${seed} server`);
    assert.deepEqual(flat(merge3(base, base, side, id)), side, `seed ${seed} offline`);
    assert.deepEqual(flat(merge3(base, side, side, id)), side, `seed ${seed} both`);
  }
});

// Rule: the merged list holds everything either side added, and nothing one side added
// appears in it twice. The sides start from the base with some changes already shared, as they
// are when a merge reached one device and its answer was lost, then each edits on. Every item
// is distinct, so an item counts as added once however many sides hold it.
test('on random lists with shared changes, every added item is there and none is doubled', () => {
  let sharedAdds = 0;
  let clashes = 0;
  for (let seed = 1; seed <= 20000; seed += 1) {
    const r = rng(seed);
    const pick = (n: number) => Math.floor(r() * n);
    const mutate = (list: string[], tag: string, changes: number) => {
      const out = [...list];
      for (let n = 0; n < changes; n += 1) {
        const i = pick(out.length + 1);
        const roll = r();
        if (roll < 0.4) out.splice(i, 0, `${tag}${n}`);
        else if (i < out.length) out.splice(i, 1, ...(roll < 0.7 ? [`${tag}${n}`] : []));
      }
      return out;
    };
    const base = Array.from({ length: pick(5) }, (_, i) => `b${i}`);
    const shared = mutate(base, 'm', pick(4));
    const server = mutate(shared, 's', pick(4));
    const offline = mutate(shared, 'o', pick(4));
    const pieces = merge3(base, server, offline, id);
    const label = `seed ${seed}: [${base}] [${server}] [${offline}] gives ${JSON.stringify(pieces)}`;
    // In a clash the server's items stand and the offline ones are handed back to be kept aside.
    const text = pieces.flatMap((p) => (p.kind === 'ok' ? p.items : p.server));
    const aside = pieces.flatMap((p) => (p.kind === 'ok' ? [] : p.offline));
    assert.equal(new Set(text).size, text.length, `doubled, ${label}`);
    for (const x of [...server, ...offline]) {
      if (!base.includes(x)) assert.ok(text.includes(x) || aside.includes(x), `${x} is missing, ${label}`);
    }
    if (server.some((x) => !base.includes(x) && offline.includes(x))) sharedAdds += 1;
    if (aside.length > 0) clashes += 1;
  }
  assert.ok(sharedAdds > 2000 && clashes > 2000, `the lists reached both cases often enough: ${sharedAdds} shared adds, ${clashes} clashes`);
});

test('two lists too far apart to diff are one change, in bounded memory', () => {
  // A child process, so its peak memory is its own and the measurement is not this runner's.
  const script = `
    const { merge3 } = await import(${JSON.stringify(new URL('../../../server/merge/sequence.ts', import.meta.url).href)});
    const n = 15000;
    const base = Array.from({ length: n }, (_, i) => 'b' + i);
    const server = Array.from({ length: n }, (_, i) => 's' + i);
    const pieces = merge3(base, server, base, (x) => x);
    process.stdout.write(JSON.stringify({ ok: pieces.length === 1 && pieces[0].items[0] === 's0', rssMb: Math.round(process.resourceUsage().maxRSS / 1024) }));
  `;
  const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.ok(out.rssMb < 200, `peak ${out.rssMb} MB`);
});
