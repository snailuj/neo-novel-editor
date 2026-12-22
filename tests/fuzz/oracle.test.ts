// The oracle's own rules, on hand-made trees: what counts as lost, kept and converged.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classify, divergences, newLedger, note, type Files } from './lib/oracle.ts';

const files = (of: Record<string, string>): Files => new Map(Object.entries(of).map(([p, text]) => [p, Buffer.from(text)]));

test('a word is written when a write puts it in and removed only when that write took it out', () => {
  const ledger = newLedger();
  note(ledger, 'notes.md', null, 'wA1q wA2r\n');
  note(ledger, 'notes.md', 'wA1q wA2r wB7z\n', 'wA2r wA3s\n');
  assert.deepEqual([...ledger.written], [['wA1q', 'notes.md'], ['wA2r', 'notes.md'], ['wA3s', 'notes.md']]);
  assert.deepEqual([...ledger.removed].sort(), ['wA1q', 'wB7z']);
  note(ledger, 'wiki/H.html', '<p>wA4t</p>', null);
  assert.deepEqual([...ledger.removed].sort(), ['wA1q', 'wA4t', 'wB7z'], 'deleting a file removes its words');
});

test('each word still owed is on its page, kept on the server, kept on a device, or lost', () => {
  const ledger = newLedger();
  note(ledger, 'notes.md', null, 'wA1q wA2r wA3s wA4t wA5u wA11q');
  note(ledger, 'notes.md', 'wA5u', '');
  const server = files({ 'notes.md': 'wA1q wA11q', 'other.md': 'wA2r' });
  const kept = [files({}), files({ '.neo-sync/clashes/t/notes.md': 'wA3s' })];
  const verdict = classify(ledger, server, kept);
  assert.deepEqual(verdict.counts, {
    written: 6, removed: 1, onPage: 2, keptOnServer: 1, keptOnDeviceOnly: 1, lost: 1, anchorOnly: 0, duplicatedOnPage: 0, keptInOrigin: 0,
  });
  assert.deepEqual(verdict.lost, [{ token: 'wA4t', path: 'notes.md' }]);
});

test('a word quoted only in a mark anchor is counted apart from one kept as a proposal', () => {
  const ledger = newLedger();
  note(ledger, 'book-a/chapters/c1.html', null, '<p>wA1q wA2r wA3s</p>');
  const mark = { marks: [{ anchor: { exact: 'wA1q', prefix: '', suffix: ' wA2r' }, proposed: 'wA2r' }] };
  const verdict = classify(ledger, files({ 'book-a/chapters/c1.html': '<p>wA3s wA3s</p>', '.neo/book-a/chapters/c1.json': JSON.stringify(mark) }), []);
  assert.equal(verdict.counts.keptOnServer, 2);
  assert.equal(verdict.counts.anchorOnly, 1);
  assert.equal(verdict.counts.duplicatedOnPage, 1);
  assert.deepEqual(verdict.duplicated, [{ token: 'wA3s', path: 'book-a/chapters/c1.html' }]);
  assert.equal(verdict.counts.lost, 0);
});

test('copies converge only with the same paths and the same bytes', () => {
  const server = files({ 'a.md': 'one', 'b.md': 'two' });
  assert.deepEqual(divergences(server, { A: files({ 'a.md': 'one', 'b.md': 'two' }) }), []);
  assert.deepEqual(divergences(server, { A: files({ 'a.md': 'one', 'b.md': 'two ' }), B: files({ 'a.md': 'one', 'c.md': '' }) }), [
    'A differs from the server at b.md',
    'B lacks b.md, which the server has',
    'B has c.md, which the server lacks',
  ]);
});
