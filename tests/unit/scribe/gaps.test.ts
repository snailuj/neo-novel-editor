import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasWords, quietStretches, stuckRuns } from '../../../src/scribe/gaps.ts';

const at = (from: number, to: number, text = 'words') => ({ from: from * 1000, to: to * 1000, text });
const spans = (list: { from: number; to: number }[]) => list.map(({ from, to }) => [from / 1000, to / 1000]);

test('a stretch of 20 s or more with no words is found at the start, between words and at the end', () => {
  assert.deepEqual(spans(quietStretches([at(20, 25), at(45, 50), at(69.999, 80)], 100_000)), [[0, 20], [25, 45], [80, 100]]);
  assert.deepEqual(spans(quietStretches([at(19.999, 25), at(44.999, 50)], 69_999)), []);
  assert.deepEqual(spans(quietStretches([], 20_000)), [[0, 20]]);
  assert.deepEqual(spans(quietStretches([], 19_999)), []);
});

test('segments that overlap or arrive out of order do not make a gap', () => {
  assert.deepEqual(spans(quietStretches([at(40, 45), at(0, 60), at(50, 55), at(75, 90)], 90_000)), []);
});

test("Whisper's note that there was no speech is not words", () => {
  for (const text of ['[BLANK_AUDIO]', '(wind blowing)', '*music*', '[Music] [Applause]', '♪ ♪', '...']) assert.equal(hasWords(text), false, text);
  for (const text of ['yes', '42', 'Kia ora (laughs)', '[inaudible] perhaps', 'ā']) assert.equal(hasWords(text), true, text);
  assert.deepEqual(spans(quietStretches([at(0, 5), at(5, 35, '[BLANK_AUDIO]'), at(35, 40)], 40_000)), [[5, 35]]);
});

test('a line repeated 4 or more times in a row is a place Whisper may have got stuck', () => {
  const lines = (...texts: string[]) => texts.map((text, i) => at(i * 10, i * 10 + 8, text));
  assert.deepEqual(stuckRuns(lines('a', 'so', 'so', 'so', 'b')), []);
  assert.deepEqual(spans(stuckRuns(lines('a', 'so', 'so', 'so', 'so', 'b'))), [[10, 48]]);
  assert.deepEqual(spans(stuckRuns(lines('so', 'so', 'so', 'so', 'so', 'b', 'on', 'on', 'on', 'on'))), [[0, 48], [60, 98]]);
  assert.deepEqual(stuckRuns(lines('so', 'so', 'b', 'so', 'so')), []);
  assert.deepEqual(stuckRuns(lines('[BLANK_AUDIO]', '[BLANK_AUDIO]', '[BLANK_AUDIO]', '[BLANK_AUDIO]')), []);
});

// sixteen words, as long as the phrase a real model got stuck on
const PHRASE = 'and then we walked down to the river and sat there until it got quite dark';

/** One segment for each count, 3 s each, holding that many of the words in order. */
function cut(words: string, ...counts: number[]) {
  const all = words.split(' ');
  assert.equal(counts.reduce((sum, n) => sum + n, 0), all.length, 'the counts use every word');
  return counts.map((n, i) => at(i * 3, i * 3 + 3, all.splice(0, n).join(' ')));
}
const times = (n: number, words: string) => Array<string>(n).fill(words).join(' ');

test('a phrase said 4 times is found, though its repeats are spread unevenly over the segments', () => {
  const stuck = cut(`so here it is ${times(4, PHRASE)} then home again`, 4, 7, 20, 3, 25, 9, 3);
  assert.deepEqual(spans(stuckRuns(stuck)), [[3, 18]]);
  assert.deepEqual(stuckRuns(cut(`so here it is ${times(3, PHRASE)} then home again`, 4, 7, 20, 3, 18, 3)), []);
});

test('a part repeat on the end belongs to the run', () => {
  const stuck = cut(`${times(4, PHRASE)} and then we stopped`, 64, 3, 1);
  assert.deepEqual(spans(stuckRuns(stuck)), [[0, 6]]);
});

test('repeats are compared without capitals or punctuation', () => {
  const stuck = [at(0, 6, "I don't know, really."), at(6, 12, 'i dont know really I Don’t'), at(12, 18, '"Know" -- REALLY? I don\'t know... really!')];
  assert.deepEqual(spans(stuckRuns(stuck)), [[0, 18]]);
});

test('a phrase of 40 words is found and one of 41 is not', () => {
  const phrase = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
  assert.deepEqual(spans(stuckRuns(cut(times(4, phrase(40)), 70, 90))), [[0, 6]]);
  assert.deepEqual(stuckRuns(cut(times(4, phrase(41)), 74, 90)), []);
});

test("Whisper's notes among the repeats are passed over", () => {
  const stuck = [at(0, 6, 'keep the kettle on keep the kettle on'), at(6, 9, '[BLANK_AUDIO]'), at(9, 15, 'keep the kettle (coughs) on'), at(15, 18, '*music* keep the kettle on')];
  assert.deepEqual(spans(stuckRuns(stuck)), [[0, 18]]);
});

test('runs that share a segment are one place to check, and runs apart are two', () => {
  const one = [at(0, 9, 'red green red green red green red green'), at(9, 18, 'red green blue jay blue jay blue jay'), at(18, 27, 'blue jay')];
  assert.deepEqual(spans(stuckRuns(one)), [[0, 27]]);
  const two = [at(0, 9, 'red green red green red green red green'), at(9, 18, 'blue jay blue jay blue jay blue jay')];
  assert.deepEqual(spans(stuckRuns(two)), [[0, 9], [9, 18]]);
  // the longer phrase comes first, and short runs inside a long one do not cut it up
  assert.deepEqual(spans(stuckRuns(cut(`${times(4, 'one two three')} ${times(8, 'no')}`, 12, 8))), [[0, 3], [3, 6]]);
  assert.deepEqual(spans(stuckRuns(cut(times(4, `${times(8, 'no')} stop`), 9, 9, 9, 9))), [[0, 12]]);
});

test('a short run is ordinary speech unless it holds 8 words or lasts 10 s', () => {
  assert.deepEqual(stuckRuns([at(2, 4, 'No, no, no, no.')]), []);
  assert.deepEqual(stuckRuns([at(2, 4, times(7, 'no'))]), []);
  assert.deepEqual(spans(stuckRuns([at(2, 4, times(8, 'no'))])), [[2, 4]]);
  assert.deepEqual(spans(stuckRuns([at(2, 4, times(4, 'you know'))])), [[2, 4]]);
  assert.deepEqual(stuckRuns([at(2, 11.999, 'no no no no')]), []);
  assert.deepEqual(spans(stuckRuns([at(2, 12, 'no no no no')])), [[2, 12]]);
});

test('how long a run lasts is its own share of its segments, not the whole of them', () => {
  // 40 s of speech: 4 words of 16 are 10 s of it, and 4 words of 17 are less
  assert.deepEqual(spans(stuckRuns([at(0, 40, 'a b c d e f no no no no g h i j k l')])), [[0, 40]]);
  assert.deepEqual(stuckRuns([at(0, 40, 'a b c d e f no no no no g h i j k l m')]), []);
  // across two segments: 2 s of the first and 10 s of the second, then 1 s and 8 s
  assert.deepEqual(spans(stuckRuns([at(0, 4, 'a b no no'), at(4, 24, 'no no c d')])), [[0, 24]]);
  assert.deepEqual(stuckRuns([at(0, 2, 'a b no no'), at(2, 18, 'no no c d')]), []);
});

test('3 hours of speech, about 30,000 words, is checked in well under a second', () => {
  // 2,000 segments of 15 words, 5.4 s each
  const hours = (word: (n: number) => string) =>
    Array.from({ length: 2000 }, (_, i) => at(i * 5.4, (i + 1) * 5.4, Array.from({ length: 15 }, (_, k) => word(i * 15 + k)).join(' ')));
  const phrase = PHRASE.split(' ');
  const speech = [
    { segments: hours((n) => `w${(n * 7919) % 30_011}`), stuck: [] },
    { segments: hours((n) => phrase[n % phrase.length]), stuck: [[0, 10_800]] },
    { segments: hours(() => 'no'), stuck: [[0, 10_800]] },
  ];
  for (const { segments, stuck } of speech) {
    const begun = performance.now();
    const found = stuckRuns(segments);
    const took = performance.now() - begun;
    assert.deepEqual(spans(found), stuck);
    // a few tens of milliseconds as a rule; the room is for a slow or busy machine
    assert.ok(took < 1000, `took ${took.toFixed()} ms`);
  }
});
