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
