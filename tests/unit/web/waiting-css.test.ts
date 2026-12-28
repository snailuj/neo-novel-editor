// The tray's own styles as text, on top of the quick note's: what holds in every state.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const css = read('web/waiting.css');

/** The tokens of every `:root` block, the night's over the day's in the second set. */
function themes(): Record<string, string>[] {
  const day: Record<string, string> = {};
  const night: Record<string, string> = {};
  for (const sheet of [read('web/capture.css'), css]) {
    for (const [, dark, body] of sheet.matchAll(/(prefers-color-scheme: dark\)\s*\{\s*)?:root\s*\{([^}]*)\}/g)) {
      for (const [, name, value] of body!.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)) (dark ? night : day)[name!] = value!;
    }
  }
  return [day, { ...day, ...night }];
}

function contrast(a: string, b: string): number {
  const bright = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
  const [low, high] = [bright(a), bright(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
}

test('by day and by night, words on a marked word reach 4.5 to 1', () => {
  const [day, night] = themes();
  assert.notEqual(day!.mark, night!.mark);
  for (const set of [day!, night!]) assert.ok(contrast(set.ink!, set.mark!) >= 4.5, `${set.ink} on ${set.mark}`);
});

test('every colour is a token', () => {
  const rules = css.replace(/(@media \(prefers-color-scheme: dark\)\s*\{\s*)?:root\s*\{[^}]*\}(\s*\})?/g, '');
  assert.deepEqual(rules.match(/#[0-9a-f]{3,8}\b(?=[^{}]*[;}])|\b(?:rgb|hsl|oklch)a?\([^)]*\)/gi) ?? [], []);
});

test('no rule names left or right, moves anything, or drops the keyboard\'s mark from a control', () => {
  assert.deepEqual(css.match(/(?:^|[;{\s])(?:(?:margin|padding|border|inset)-)?(?:left|right)\s*:[^;]*;|text-align:\s*(?:left|right)/g) ?? [], []);
  assert.deepEqual(css.match(/\b(?:transition|animation|scroll-behavior)\b[^;]*;|@keyframes/g) ?? [], []);
  // the heading takes the focus for a screen reader, and is not a control
  assert.deepEqual([...css.matchAll(/([^{}]+)\{[^{}]*outline:\s*none[^{}]*\}/g)].map(([, selector]) => selector!.trim()), ['#heading:focus-visible']);
});
