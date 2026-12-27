// Rule: the changes between two texts, applied to the first, make the second, and none of
// them covers a line, a word or a tag both texts have in the same order.

import { describe, expect, it } from './kit.ts';
import { applyChanges, differences, differencesRound } from '../../../src/note-editor/patch.ts';

describe('where two texts differ', () => {
  it('leaves the lines between two changes out', () => {
    expect(differences("a\nb\nc\n", "x\nb\ny\n")).toEqual([{ from: 0, to: 1, insert: "x" }, { from: 4, to: 5, insert: "y" }]);
    expect(differences("one two\nb\nc", "one 2\nb\nc\nd")).toEqual([{ from: 4, to: 7, insert: "2" }, { from: 11, to: 11, insert: "\nd" }]);
    expect(differences("a\nb\n", "a\nb\n")).toEqual([]);
    expect(differences("", "a")).toEqual([{ from: 0, to: 0, insert: "a" }]);
  });

  it('leaves the words and tags between two changes in a line out, and cuts no tag in two', () => {
    expect(differences("<p>She met the guild and went.</p>", "<p>He met the guild and stayed.</p>")).toEqual([{ from: 3, to: 6, insert: "He" }, { from: 25, to: 29, insert: "stayed" }]);
    expect(differences("a <b>c</b> d", "a <i>c</i> e")).toEqual([{ from: 2, to: 5, insert: "<i>" }, { from: 6, to: 10, insert: "</i>" }, { from: 11, to: 12, insert: "e" }]);
    // too long to hold every word against every other
    const long = Array.from({ length: 3000 }, (_, i) => `the ${i}`).join(" ");
    expect(differences(`one ${long} two`, `1 ${long} 2`).map((c) => c.insert)).toEqual(["1", "2"]);
  });

  it('makes the second text of the first, whatever they are', () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    // few different lines, so that they repeat, and breaks at either end, doubled and with a "\r"
    const PIECES = ["a", "b", "c", " ", "<b>", "</b>", "&amp;", "\n", "\n", "\n\n", "\r\n", "a\n", "b\r\n"];
    const pieces = () => Array.from({ length: next(12) }, () => PIECES[next(PIECES.length)]!);
    /** The same text again but for a piece or two. */
    const edited = (was: string[]) => was.flatMap((p) => (next(5) ? [p] : [[], [p, p], [PIECES[next(PIECES.length)]!]][next(3)]!));
    let several = 0;
    const seen = { "from an empty text": 0, "to an empty text": 0, "a first line break changed": 0, "a last line break changed": 0 };
    for (let i = 0; i < 4000; i++) {
      const first = pieces();
      const [was, now] = [first.join(""), (i % 2 ? edited(first) : pieces()).join("")];
      if (!was && now) seen["from an empty text"]++;
      if (was && !now) seen["to an empty text"]++;
      if (was.startsWith("\n") && !now.startsWith("\n")) seen["a first line break changed"]++;
      if (was.endsWith("\n") && !now.endsWith("\n")) seen["a last line break changed"]++;
      const changes = differences(was, now);
      expect([was, now, applyChanges(was, changes)]).toEqual([was, now, now]);
      if (changes.length > 1) several++;
    }
    expect(several).toBeGreaterThan(200);
    for (const [what, times] of Object.entries(seen)) expect([what, times > 20]).toEqual([what, true]);
  });

  it('takes two long texts with nothing in common as one change, and soon', () => {
    const [was, now] = ["a\n".repeat(5000), "b\n".repeat(5000)];
    const start = performance.now();
    expect(differences(was, now).length).toBe(1);
    expect(performance.now() - start).toBeLessThan(200);
  });

  it('says nothing of the text at the caret, however many changes there are on either side of it', () => {
    const [was, now] = ["a\nword\nb\nword\nc\nd\n", "x\na\nword\ny\nword\nc\nz\n"];
    // the second "word" is the caret's, though the first is as good a match for it
    const [at, to] = [was.indexOf("word\nc") + 2, now.indexOf("word\nc") + 2];
    const changes = differencesRound(was, now, at, to);
    expect(applyChanges(was, changes)).toBe(now);
    expect(changes).toEqual([{ from: 0, to: 0, insert: "x\n" }, { from: 7, to: 8, insert: "y" }, { from: 16, to: 17, insert: "z" }]);
    // a line like the caret's own that comes in above it, and one that comes in below
    expect(differencesRound("word\n", "word\nword\n", 2, 7)).toEqual([{ from: 0, to: 0, insert: "word\n" }]);
    expect(differencesRound("word\n", "word\nword\n", 2, 2)).toEqual([{ from: 5, to: 5, insert: "word\n" }]);
    // of the places a change can be put, the one furthest from the caret
    expect(differencesRound("a\nword\nb\n", "a\na\nword\nb\nb\n", 4, 6)).toEqual([{ from: 0, to: 0, insert: "a\n" }, { from: 9, to: 9, insert: "b\n" }]);
  });
});
