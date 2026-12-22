// The composite step about a reply lost between two inserts that sit side by side.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsMerges } from './lib/asks.ts';
import { newRun, type Run } from './lib/run.ts';
import { stepInsert, type InsertStep } from './lib/steps-insert.ts';

/** The step run on a fresh world, clean; its step list and the server's copy of the file. */
async function inserted(seed: number, o: InsertStep & { path: string }) {
  const run: Run = await newRun(seed);
  try {
    await stepInsert(run, o);
    assert.deepEqual(run.found.violations, [], run.steps.join('\n'));
    const server = (await run.world.serverFiles()).get(o.path)!.toString('utf8');
    const said = run.steps.join('\n');
    // the words of the two inserts, as the step list names them
    const added = [...said.matchAll(/([AB]): insert (?:block|li|list item)[^\]]*\+(w[AB]\d+[a-z])\]/g)].map((m) => ({ who: m[1], word: m[2] }));
    const kept = run.world.keptCopies().map((c) => c.text).join('\n');
    return { said, server, added, kept, tally: run.world.tally };
  } finally { await run.world.close(); }
}

const times = (text: string, word: string) => text.split(word).length - 1;

for (const path of ['wiki/Harbour.html', 'library.json']) {
  test(`an insert whose reply was lost and one beside it both stand once in ${path}`, async () => {
    for (const lose of ['drop-after', 'crash-after'] as const) {
      const out = await inserted(4, { path, lose, edge: 'none', blind: false, again: false });
      assert.equal(out.tally.dropAfter + out.tally.crashAfter, 1, lose);
      assert.match(out.said, new RegExp(`the reply to its put lost \\(${lose}\\)`));
      assert.equal(/\[[AB] crashed\]/.test(out.said), lose === 'crash-after');
      const [first, second] = out.added.slice(-2);
      assert.match(out.said, new RegExp(`\\[${second.who} has ${first.word}\\]`), 'it pulled the first insert');
      assert.notEqual(first.who, second.who, 'one from each device');
      assert.deepEqual([times(out.server, first.word), times(out.server, second.word)], [1, 1], out.server);
      assert.equal(Math.abs(out.server.indexOf(first.word) - out.server.indexOf(second.word)) < 24, true, `side by side: ${out.server}`);
    }
  });
}

const PAGE = 'wiki/Harbour.html';
/** The word the other device's change of a neighbouring paragraph put in, ahead of the lost send. */
const edgeWord = (said: string) => /\[[AB]: append to [^\]]*?\+(w[AB]\d+[a-z])[^\]]*\]\n2\. [AB] tick/.exec(said)![1];
/** The first device's insert, and the other's. */
const inserts = (added: { who: string; word: string }[]) => added.slice(-2).map((a) => a.word);

test('with the other device\'s change apart from it, the send whose reply is lost is a merged one', needsMerges, async () => {
  const out = await inserted(4, { path: PAGE, lose: 'drop-after', edge: 'apart', blind: false, again: false });
  assert.deepEqual([out.tally.dropAfter, out.tally.lostMerged, out.tally.mergeRefused], [1, 1, 0], out.said);
  assert.ok(out.tally.serverMerged >= 1, out.said);
  for (const word of [edgeWord(out.said), ...inserts(out.added)]) assert.equal(times(out.server, word), 1, `${word}: ${out.server}`);
});

test('with the other device\'s change touching it, the send is refused and the insert kept aside', needsMerges, async () => {
  const out = await inserted(4, { path: PAGE, lose: 'drop-after', edge: 'touching', blind: false, again: false });
  assert.deepEqual([out.tally.dropAfter, out.tally.lostMerged, out.tally.serverMerged], [1, 0, 0], out.said);
  assert.ok(out.tally.mergeRefused >= 1, out.said);
  const [mine, theirs] = inserts(out.added);
  assert.deepEqual([times(out.server, edgeWord(out.said)), times(out.server, mine), times(out.server, theirs)], [1, 0, 1], out.server);
  assert.equal(times(out.kept, mine), 1, out.kept);
});

test('the other device can insert, apart, without having seen the first insert: both merge', needsMerges, async () => {
  const out = await inserted(4, { path: PAGE, lose: 'drop-after', edge: 'none', blind: true, gap: 'apart', again: false });
  assert.match(out.said, /without seeing it/);
  assert.match(out.said, /\[[AB] has not seen w[AB]\d+[a-z]\]/);
  assert.deepEqual([out.tally.serverMerged, out.tally.mergeRefused], [1, 0], out.said);
  for (const word of inserts(out.added)) assert.equal(times(out.server, word), 1, out.server);
});

test('an unseen insert into the same gap is refused, and kept aside', needsMerges, async () => {
  const out = await inserted(4, { path: PAGE, lose: 'drop-after', edge: 'none', blind: true, gap: 'same', again: false });
  assert.deepEqual([out.tally.serverMerged, out.tally.mergeRefused], [0, 1], out.said);
  const [mine, theirs] = inserts(out.added);
  assert.deepEqual([times(out.server, mine), times(out.server, theirs), times(out.kept, theirs)], [1, 0, 1], out.server);
});
