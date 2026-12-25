// Rule: the changes between two texts, applied to the first, make the second, and none of
// them covers a line both texts have in the same order.

import { describe, expect, it } from './kit.ts';
import { applyChanges, differences } from '../../../src/note-editor/patch.ts';

describe('where two texts differ', () => {
  it('leaves the lines between two changes out', () => {
    expect(differences("a\nb\nc\n", "x\nb\ny\n")).toEqual([{ from: 0, to: 1, insert: "x" }, { from: 4, to: 5, insert: "y" }]);
    expect(differences("one two\nb\nc", "one 2\nb\nc\nd")).toEqual([{ from: 4, to: 7, insert: "2" }, { from: 11, to: 11, insert: "\nd" }]);
    expect(differences("a\nb\n", "a\nb\n")).toEqual([]);
    expect(differences("", "a")).toEqual([{ from: 0, to: 0, insert: "a" }]);
  });

  it('makes the second text of the first, whatever they are', () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const text = () => Array.from({ length: next(12) }, () => "abc"[next(3)]! + (next(3) ? "\n" : "")).join("");
    let several = 0;
    for (let i = 0; i < 2000; i++) {
      const [was, now] = [text(), text()];
      const changes = differences(was, now);
      expect([was, now, applyChanges(was, changes)]).toEqual([was, now, now]);
      if (changes.length > 1) several++;
    }
    expect(several).toBeGreaterThan(200);
  });

  it('takes two long texts with nothing in common as one change, and soon', () => {
    const [was, now] = ["a\n".repeat(5000), "b\n".repeat(5000)];
    const start = performance.now();
    expect(differences(was, now).length).toBe(1);
    expect(performance.now() - start).toBeLessThan(200);
  });
});
