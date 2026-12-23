// Rule: a three-way merge of two lists applies both sides' changes only where an unchanged
// item stands between them and no item was changed by both. Everything else is a clash.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { merge3, mergeLists } from '../../../server/merge/sequence.ts';

const id = (s: string) => s;
/** The merged list as a string, or null when it is refused. */
const run = (b: string, s: string, o: string) => mergeLists([...b], [...s], [...o], id)?.join('') ?? null;

test('one side unchanged gives the other side', () => {
  assert.equal(run('abcd', 'abcd', 'abcd'), 'abcd');
  assert.equal(run('abcd', 'aXcd', 'abcd'), 'aXcd');
  assert.equal(run('abcd', 'abcd', 'dda'), 'dda');
});

test('changes with an unchanged item between them both land', () => {
  assert.equal(run('abcd', 'Xbcd', 'abYd'), 'XbYd');
  assert.equal(run('abcd', 'bcd', 'abcdE'), 'bcdE');
  assert.equal(run('abc', 'aXbc', 'abYc'), 'aXbYc');
  assert.equal(run('abcde', 'bacde', 'abced'), 'baced', 'a move on each side, apart from each other');
});

test('changes that overlap, meet at an edge or are the same change are refused', () => {
  assert.equal(run('abcd', 'aXcd', 'aYcd'), null, 'one item edited on both sides');
  assert.equal(run('abcd', 'aXcd', 'abYd'), null, 'neighbours');
  assert.equal(run('abcd', 'acd', 'aYcd'), null, 'deleted against edited');
  assert.equal(run('abcd', 'aXbcd', 'aYbcd'), null, 'two inserts at one point');
  assert.equal(run('abcd', 'aXcd', 'aYbcd'), null, 'an insert beside an edit');
  assert.equal(run('abcd', 'aXcd', 'aXcdE'), null, 'one change made on both sides');
  assert.equal(run('', 'X', 'Y'), null, 'nothing unchanged to stand between');
});

test('an item both sides added, took out or moved is a clash, however far apart; one only one side changed is not', () => {
  assert.equal(run('*a*bcd', 'a*bcd', '*abcd'), null, 'each side deletes another of two scene breaks');
  assert.equal(run('*ab*', 'ab*', '*ab'), null, 'each side deletes one of two, and both would go');
  assert.equal(run('abcde', 'Xabcde', 'abcdeX'), null, 'the same new item added at two places');
  assert.equal(run('abcdef', 'bacdef', 'bcdefa'), null, 'one item moved to two places');
  assert.equal(run('a*bcd', 'a*b*cd', 'X*bcd'), 'X*b*cd', 'a second scene break from one side');
  assert.equal(run('*a*bcd', 'a*bcd', '*a*bcX'), 'a*bcX', 'one of two scene breaks deleted by one side');
});

test('items that say the same are judged by the given text, not the key', () => {
  const words = (x: string) => x.toLowerCase();
  assert.equal(merge3(['p', 'q', 'r'], ['A', 'p', 'q', 'r'], ['p', 'q', 'r', 'a'], id, { text: words }).clashes.length, 1);
});

test('a clash leaves the other offline changes in, takes the rest of a move with it, and says where each side stands', () => {
  const m = merge3([...'abcdefgh'], [...'aBcdefgh'], [...'aXcdeFgh'], id);
  assert.equal(m.merged.join(''), 'aBcdeFgh');
  assert.deepEqual(m.clashes, [{ start: 1, end: 2, items: ['X'], at: 1, near: [{ start: 1, end: 2, items: ['B'], at: 1 }] }]);
  assert.deepEqual([m.place, m.placeOfServer], [[0, -1, 2, 3, 4, -1, 6, 7], [0, 1, 2, 3, 4, -1, 6, 7]]);
  const moved = merge3([...'abcdefgh'], [...'aBcdefgh'], [...'acdefgbh'], id);
  assert.equal(moved.merged.join(''), 'aBcdefgh', 'b was edited by the server and moved offline: it must not stand twice');
  assert.equal(moved.clashes.length, 2);
});

/** Every list of up to `max` items of `alphabet`. */
function lists(alphabet: string, max: number): string[] {
  let last = [''];
  const out = [''];
  for (let n = 0; n < max; n += 1) { last = last.flatMap((l) => [...alphabet].map((c) => l + c)); out.push(...last); }
  return out;
}
const times = (list: string, x: string) => list.split(x).length - 1;

/** What a merge must hold: each side's additions and deletions counted once, whichever side is called the server. */
function check(b: string, s: string, o: string): boolean {
  const r = run(b, s, o);
  const label = `base ${b} server ${s} offline ${o} gives ${r}`;
  assert.equal(run(b, o, s), r, `the sides are treated alike: ${label}`);
  if (r === null) return false;
  for (const x of new Set(b + s + o)) assert.equal(times(r, x), times(s, x) + times(o, x) - times(b, x), `${x}: ${label}`);
  return true;
}

test('on every small list, a merge holds each side\'s changes exactly once', () => {
  const all = lists('abc', 3);
  let merged = 0;
  for (const b of all) for (const s of all) for (const o of all) if (s !== b && o !== b && s !== o && check(b, s, o)) merged += 1;
  assert.ok(merged > 50, `${merged} merged`);
});

test('on random longer lists with repeats, moves and shared changes, a merge holds each side\'s changes exactly once', () => {
  let merged = 0;
  let refused = 0;
  for (let seed = 1; seed <= 30000; seed += 1) {
    let state = seed;
    const r = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
    const pick = (n: number) => Math.floor(r() * n);
    const mutate = (list: string, changes: number) => {
      const out = [...list];
      for (let n = 0; n < changes; n += 1) {
        const i = pick(out.length + 1);
        const roll = r();
        if (roll < 0.4) out.splice(i, 0, 'abcdefghijklmnop'[pick(16)]);
        else if (roll < 0.7) out.splice(i, 1);
        else out.splice(pick(out.length + 1), 0, ...out.splice(i, 1));
      }
      return out.join('');
    };
    const base = Array.from({ length: pick(9) }, () => 'abcdefghijklmnop'[pick(16)]).join('');
    const shared = r() < 0.3 ? mutate(base, 1) : base;
    if (check(base, mutate(shared, pick(3)), mutate(shared, pick(3)))) merged += 1; else refused += 1;
  }
  assert.ok(merged > 3000 && refused > 3000, `${merged} merged, ${refused} refused`);
});

test('two lists too far apart to diff are one change, in bounded memory', () => {
  // A child process, so its peak memory is its own and the measurement is not this runner's.
  const script = `
    const { mergeLists } = await import(${JSON.stringify(new URL('../../../server/merge/sequence.ts', import.meta.url).href)});
    const n = 15000;
    const base = Array.from({ length: n }, (_, i) => 'b' + i);
    const server = Array.from({ length: n }, (_, i) => 's' + i);
    const offline = [...base, 'end'];
    const merged = mergeLists(base, server, offline, (x) => x);
    process.stdout.write(JSON.stringify({ refused: merged === null, rssMb: Math.round(process.resourceUsage().maxRSS / 1024) }));
  `;
  const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
  assert.equal(out.refused, true);
  assert.ok(out.rssMb < 200, `peak ${out.rssMb} MB`);
});
