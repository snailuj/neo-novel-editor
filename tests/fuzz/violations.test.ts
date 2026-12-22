// What a settle point's verdict becomes: one violation per word per history, under its class,
// and the counts per class over many histories.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classify, newLedger, note } from './lib/oracle.ts';
import { classCounts, classOf, hiddenViolations, proposedDeletions, wordViolations } from './lib/violations.ts';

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

test('a word doubled where the merge only proposes deleting one copy has a class of its own', () => {
  const seen = { violations: [] as string[], lost: new Set<string>(), duplicated: new Set<string>() };
  const verdict = { counts: {} as never, lost: [], deviceOnly: [], duplicated: [{ token: 'wA1b', path: 'wiki/H.html' }, { token: 'wA2c', path: 'wiki/H.html' }] };
  const marks = { marks: [
    { id: 'm-merge-1', kind: 'deletion', anchor: { exact: 'wA1b wA3d' } },
    { id: 'm-merge-2', kind: 'substitution', anchor: { exact: 'wA2c' } },
    { id: 'm-file-3', kind: 'deletion', anchor: { exact: 'wA2c' } },
  ] };
  const server = new Map([['.neo/marks/wiki/H.html.json', Buffer.from(JSON.stringify(marks))], ['.neo/sync-report.json', Buffer.from('{}')]]);
  wordViolations(seen, 4, verdict, proposedDeletions(server));
  assert.deepEqual(seen.violations.map(classOf), ['Doubled-With-Deletion-Proposed', 'Doubled-Words']);
});

test('a hidden word is told of once, with the chapter that holds it', () => {
  const found = { violations: [] as string[], hidden: new Set<string>() };
  const owed = [{ token: 'wA1q', path: 'book-a/chapters/c2.html' }];
  hiddenViolations(found, 3, owed);
  hiddenViolations(found, 5, owed);
  assert.deepEqual(found.violations, ['Hidden-Words step 3: wA1q is only in book-a/chapters/c2.html, which no list names']);
  hiddenViolations({ violations: [], hidden: new Set() }, 3, []);
});
