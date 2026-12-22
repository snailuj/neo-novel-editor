// The oracle for marks: each mark and reply once across the server's sidecars, and a reply on
// the mark it was written for.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyMarks, markViolations, newMarkLedger } from './lib/marks.ts';

const mark = (...bodies: string[]) => ({ thread: bodies.map((body) => ({ body })) });
const sidecar = (...marks: ReturnType<typeof mark>[]) => Buffer.from(JSON.stringify({ version: 1, marks }));
const C1 = '.neo/book-a/chapters/c1.json';
const C2 = '.neo/book-a/chapters/c2.json';
const newSeen = () => ({ violations: [] as string[], lost: new Set<string>(), duplicated: new Set<string>() });

function ledgerOf(marks: string[], replies: [string, string][] = []) {
  const ledger = newMarkLedger();
  for (const token of marks) ledger.marks.set(token, C1);
  for (const [token, meant] of replies) ledger.replies.set(token, { meant, path: C1 });
  return ledger;
}

test('marks and replies that each stand once, the reply on its mark, pass', () => {
  const ledger = ledgerOf(['mA1b', 'mB2c'], [['rA3d', 'mA1b']]);
  const server = new Map([[C1, sidecar(mark('note mA1b', 're rA3d'))], [C2, sidecar(mark('note mB2c'))]]);
  const verdict = classifyMarks(ledger, server, []);
  assert.deepEqual([verdict.lost, verdict.doubled, verdict.wrong], [[], [], []]);
  assert.deepEqual(verdict.counts, { marks: 2, replies: 1, keptAside: 0 });
});

test('a mark or reply twice over, in one sidecar or two, is doubled', () => {
  const ledger = ledgerOf(['mA1b', 'mB2c'], [['rA3d', 'mA1b']]);
  const server = new Map([
    [C1, sidecar(mark('note mA1b', 're rA3d', 're rA3d'), mark('note mB2c'))],
    [C2, sidecar(mark('note mB2c'))],
  ]);
  assert.deepEqual(classifyMarks(ledger, server, []).doubled, [{ token: 'mB2c', path: C1 }, { token: 'rA3d', path: C1 }]);
});

test('one missing from the sidecars is lost, unless the server or a device still keeps it', () => {
  const ledger = ledgerOf(['mA1b', 'mA2c', 'mA3d'], [['rA4f', 'mA1b']]);
  const server = new Map([[C1, sidecar()], ['.neo/sync-report.json', Buffer.from('{"kept":"note mA2c"}')]]);
  const kept = [new Map([['t/.neo/book-a/chapters/c1.json', sidecar(mark('note mA3d'))]])];
  const verdict = classifyMarks(ledger, server, kept);
  assert.deepEqual(verdict.lost, [{ token: 'mA1b', path: C1 }, { token: 'rA4f', path: C1 }]);
  assert.equal(verdict.counts.keptAside, 2);
});

test('a reply on another mark is named with the mark it was written for', () => {
  const ledger = ledgerOf(['mA1b', 'mB2c'], [['rA3d', 'mA1b']]);
  const server = new Map([[C1, sidecar(mark('note mA1b'), mark('note mB2c', 're rA3d'))]]);
  assert.deepEqual(classifyMarks(ledger, server, []).wrong, [{ reply: 'rA3d', meant: 'mA1b', path: C1 }]);
});

test('each mark failure is a violation of its class, said once', () => {
  const found = newSeen();
  const verdict = {
    lost: [{ token: 'mA1b', path: C1 }], doubled: [{ token: 'mB2c', path: C1 }], wrong: [{ reply: 'rA3d', meant: 'mA1b', path: C1 }],
    counts: { marks: 2, replies: 1, keptAside: 0 },
  };
  markViolations(found, 4, verdict);
  markViolations(found, 6, verdict);
  assert.deepEqual(found.violations, [
    `Lost-Marks step 4: mA1b, made in ${C1}`,
    `Doubled-Marks step 4: mB2c stands more than once, first in ${C1}`,
    `Reply-On-Wrong-Mark step 4: rA3d, written for mA1b, sits on another mark in ${C1}`,
  ]);
});
