// The composite step about a reply lost between two inserts that sit side by side.
import assert from 'node:assert/strict';
import { test } from 'node:test';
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
    return { said, server, added, tally: run.world.tally };
  } finally { await run.world.close(); }
}

const times = (text: string, word: string) => text.split(word).length - 1;

for (const path of ['wiki/Harbour.html', 'library.json']) {
  test(`an insert whose reply was lost and one beside it both stand once in ${path}`, async () => {
    for (const lose of ['drop-after', 'crash-after'] as const) {
      const out = await inserted(4, { path, lose, edge: false, blind: false, again: false });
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

test('at the edge of the other device\'s change the lost send was a merged one', async () => {
  const out = await inserted(4, { path: 'wiki/Harbour.html', lose: 'drop-after', edge: true, blind: false, again: false });
  assert.ok(out.tally.merged >= 1);
  assert.match(out.said, /\[[AB]: (?:append to|delete) [^\]]*\]\n2\. [AB] tick/, 'the other device changed a neighbour before the send');
  assert.equal(out.tally.dropAfter, 1);
});

test('the other device can insert without having seen the first insert', async () => {
  const out = await inserted(4, { path: 'wiki/Harbour.html', lose: 'drop-after', edge: false, blind: true, again: false });
  assert.match(out.said, /without seeing it/);
  assert.match(out.said, /\[[AB] has not seen w[AB]\d+[a-z]\]/);
  assert.ok(out.tally.merged >= 1, 'its send was stale and merged');
});
