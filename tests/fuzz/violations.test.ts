// What a settle point's verdict becomes: one violation per word per history, under its class,
// and the counts per class over many histories.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classify, newLedger, note } from './lib/oracle.ts';
import { classCounts, wordViolations } from './lib/violations.ts';

const newSeen = () => ({ violations: [] as string[], lost: new Set<string>(), duplicated: new Set<string>() });
const page = (text: string) => new Map([['notes.md', Buffer.from(text)]]);

test('a doubled word fails the history as a lost one does, each said once', () => {
  const ledger = newLedger();
  note(ledger, 'notes.md', null, 'wA1q wA2r wA3s');
  const found = newSeen();
  const verdict = classify(ledger, page('wA1q wA1q wA3s'), []);
  wordViolations(found, 7, verdict);
  wordViolations(found, 9, verdict);
  assert.deepEqual(found.violations, [
    'Lost-Words step 7: wA2r, written to notes.md',
    'Doubled-Words step 7: wA1q stands twice on notes.md',
  ]);
  const clean = newSeen();
  wordViolations(clean, 7, classify(ledger, page('wA1q wA2r wA3s'), []));
  assert.deepEqual(clean.violations, []);
});

test('a word a device removed may come back once, but not twice', () => {
  const ledger = newLedger();
  note(ledger, 'notes.md', null, 'wA1q wA2r');
  note(ledger, 'notes.md', 'wA1q wA2r', 'wA2r');
  assert.deepEqual(classify(ledger, page('wA1q wA2r'), []).duplicated, []);
  assert.deepEqual(classify(ledger, page('wA2r'), []).lost, []);
  assert.deepEqual(classify(ledger, page('wA1q wA1q wA2r'), []).duplicated, [{ token: 'wA1q', path: 'notes.md' }]);
});

test('classes are counted by the histories that show them and by violations', () => {
  const results = [
    { violations: ['Lost-Words step 1: a', 'Lost-Words step 2: b', 'Diverged step 2: c'] },
    { violations: ['Lost-Words step 3: d'] },
    { violations: [] },
  ];
  assert.deepEqual(classCounts(results), { 'Lost-Words': { seeds: 2, violations: 3 }, Diverged: { seeds: 1, violations: 1 } });
});
