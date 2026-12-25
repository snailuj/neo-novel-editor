// A few random histories, to show the generator runs to the end, repeats itself from a seed
// and reaches the states the oracle is there for. Whether they lose words is the runner's to say.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { server } from './lib/asks.ts';
import { EVENT_KINDS, runHistory, type Result } from './sync-history.ts';

const results: Result[] = [];

test('seeds 9 to 13 run to their final settle, and between them reach clashes and crashes', async () => {
  for (let seed = 9; seed <= 13; seed += 1) results.push(await runHistory(seed));
  for (const r of results) {
    const settles = r.steps.filter((s) => / settle$/.test(s)).length;
    // the last composite step writes several lines, so a history may end past the 80 it aims under
    assert.ok(r.steps.length >= 30 && r.steps.length <= 100, `seed ${r.seed} has ${r.steps.length} steps`);
    assert.ok(settles >= 2, `seed ${r.seed} has ${settles} settle points`);
    assert.match(r.steps.at(-1)!, / settle$/, `seed ${r.seed}: ${r.violations.join('; ')}`);
    assert.ok(r.counts.written > 0 && r.counts.onPage > 0, `seed ${r.seed} wrote nothing that stayed`);
    assert.equal(r.ok, r.violations.length === 0);
    assert.deepEqual(Object.keys(r.events).sort(), [...EVENT_KINDS].sort(), 'the summary knows every event');
    assert.ok(Object.values(r.drawn).reduce((a, b) => a + b, 0) > 0, 'the steps drawn are counted');
  }
  const total = (key: keyof Result['events']) => results.reduce((n, r) => n + r.events[key], 0);
  assert.equal(total('merged') > 0, server.merges, 'stale sends are merged by a server that merges, and only by one');
  assert.ok(total('stale') > 0, 'no stale send was refused');
  assert.ok(total('crashes') > 0, 'no history crashed a device');
  assert.ok(total('chapterAdds') > 0 && total('chapterDeletes') > 0, 'no device changed a book\'s chapters');
  assert.ok(['addsWhileMoved', 'deletesOfEdited', 'deletesAfterLostSave', 'lostListAnswers', 'restoresAfterLostList', 'undoneAdds', 'earlyRestores', 'deletesDuringSend'].some((k) => total(k as keyof Result['events']) > 0), 'no two changes of one list met');
  assert.ok(total('windowSaves') > 0 && total('waits') > 0, 'no window saved, or no time passed');
  assert.ok(total('walled') > 0, 'no send met a wall');
  assert.ok(total('crashesWithLockedCopy') + total('crashesWithUnsavedCopy') > 0, 'no device stopped before its index was saved');
});

test('a seed gives the same steps each time, and another seed gives others', async () => {
  const again = await runHistory(results[2].seed);
  assert.deepEqual(again.steps, results[2].steps);
  assert.deepEqual(again.counts, results[2].counts);
  assert.notDeepEqual(results[1].steps, results[2].steps);
});
