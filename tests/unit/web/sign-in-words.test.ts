// Two states that look the same and answer a press differently cannot be told apart, so each has words of its own,
// and every one that is not open says what to do next. Only Quick note has an unlocking with nobody else asked (`alone`).
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Now, Problem } from '../../../src/web/sign-in-gate.ts';
import { cardWords, type Kind } from '../../../src/web/sign-in-words.ts';

const t = (text: string, vars: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, key) => vars[key]!);
const CHECK: (Problem | null)[] = [null, 'stopped', 'refused', 'no-answer', 'fault', 'back', 'no-lock'];
const ADD: (Problem | null)[] = [null, 'stopped', 'bad-code', 'refused', 'no-answer', 'fault', 'no-lock', 'known'];
const states: Now[] = [
  ...CHECK.map((problem) => ({ at: 'covered', problem, alone: false }) as const),
  { at: 'covered', problem: null, alone: true },
  ...ADD.map((problem) => ({ at: 'not-added', problem, alone: false }) as const),
  { at: 'looking', problem: null, alone: false }, { at: 'checking', problem: null, alone: false }, { at: 'adding', problem: null, alone: false },
  { at: 'no-passkeys', problem: 'address', alone: false }, { at: 'no-passkeys', problem: 'browser', alone: false },
];

for (const kind of ['page', 'notes'] as Kind[]) {
  test(`on the ${kind === 'page' ? 'cover' : 'panel over the notes'} every state reads differently, and has one button or says why there is none`, () => {
    const said = states.filter((now) => kind === 'notes' || !now.alone).map((now) => ({ now, words: cardWords(t, now, kind) }));
    const all = said.map(({ words }) => JSON.stringify(words));
    assert.equal(new Set(all).size, all.length);
    for (const { now, words } of said) {
      const quiet = now.at === 'looking' || now.at === 'no-passkeys';
      assert.equal(words.button === '', quiet, now.at);
      assert.ok(words.heading, now.at);
      assert.equal(words.wrong === '', now.problem === null || now.at === 'no-passkeys', `${now.at} ${now.problem}`);
      const line = [words.heading, ...words.lines, words.wrong, words.button].join(' ');
      assert.doesNotMatch(line, /[\u2013\u2014{}]|undefined|ceremony|session|token|WebAuthn/, line);
    }
  });
}

test('a failed check has the button it had before, and a passkey is named once, where a device is added', () => {
  const buttons = new Set(CHECK.map((problem) => cardWords(t, { at: 'covered', problem, alone: false }, 'page').button));
  assert.deepEqual([...buttons], ['Unlock']);
  const named = states.filter((now) => /passkey/i.test(JSON.stringify(cardWords(t, now, 'page'))));
  assert.deepEqual([...new Set(named.map((now) => now.at))], ['not-added', 'adding']);
});

test('a device not added yet is told of both places that make a code: a device with its screen, and the computer', () => {
  for (const kind of ['page', 'notes'] as Kind[]) {
    for (const now of states.filter(({ at }) => at === 'not-added' || at === 'adding')) {
      const { lines } = cardWords(t, now, kind);
      assert.equal(lines.filter((line) => /already opens Neohoard.*Devices.*Add a device/.test(line)).length, 1, `${kind} ${now.problem}`);
      // the command stands right under the last line
      assert.match(lines.at(-1)!, /computer.*run this command/, `${kind} ${now.problem}`);
    }
    for (const now of states.filter(({ at }) => at === 'covered')) assert.doesNotMatch(cardWords(t, now, kind).lines.join(' '), /Add a device|run this command/);
  }
  // and what goes wrong sends nobody to the computer alone
  for (const problem of ['bad-code', 'known'] as Problem[]) {
    const { wrong } = cardWords(t, { at: 'not-added', problem, alone: false }, 'page');
    assert.ok(!/the command/.test(wrong) && (!/computer/.test(wrong) || /another device/.test(wrong)), wrong);
  }
});
