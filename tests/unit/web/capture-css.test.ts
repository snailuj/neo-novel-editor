// The capture page's styles as text: what holds for every rule, whichever state the page is in.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.resolve(import.meta.dirname, '../../..');
const css = fs.readFileSync(path.join(root, 'web/capture.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const html = fs.readFileSync(path.join(root, 'web/capture.html'), 'utf8');

/** The body of the block that starts with these words, brackets counted. */
function block(start: string, from = css): string {
  const at = from.indexOf(start);
  assert.notEqual(at, -1, `no ${start}`);
  const open = from.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < from.length; i++) {
    if (from[i] === '{') depth++;
    if (from[i] === '}' && --depth === 0) return from.slice(open + 1, i);
  }
  throw new Error(`${start} is never closed`);
}

const tokens = (body: string) => Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
const night = block('@media (prefers-color-scheme: dark)');
const light = tokens(block(':root'));
const themes = { light, dark: { ...light, ...tokens(block(':root', night)) } };

function brightness(hex: string): number {
  assert.match(hex, /^#[0-9a-f]{6}$/);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [low, high] = [brightness(a), brightness(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

test('contrast is measured as WCAG measures it', () => {
  assert.equal(contrast('#000000', '#ffffff'), 21);
  assert.equal(contrast('#767676', '#ffffff').toFixed(2), '4.54');
  assert.equal(contrast('#777777', '#ffffff').toFixed(2), '4.48');
});

test('by day and by night, words reach 4.5 to 1 on what is behind them, and the edge of a control 3 to 1', () => {
  const words = [['ink', 'bg'], ['ink', 'sheet'], ['muted', 'bg'], ['muted', 'sheet'], ['accent', 'bg'], ['wrong', 'bg'], ['on-gold', 'gold'], ['sheet', 'accent']];
  const edges = [['edge', 'bg'], ['edge', 'sheet'], ['accent', 'bg'], ['accent', 'sheet']];
  const faint = Object.entries(themes).flatMap(([theme, set]) => [...words.map((pair) => ({ pair, least: 4.5 })), ...edges.map((pair) => ({ pair, least: 3 }))]
    .map(({ pair: [a, b], least }) => ({ theme, a, b, least, is: contrast(set[a], set[b]) })).filter(({ is, least }) => is < least));
  assert.deepEqual(faint, []);
});

test('every colour is a token, and every colour that is not gold has one for the night', () => {
  const rules = css.replace(night, '').replace(block(':root'), '');
  assert.deepEqual(rules.match(/#[0-9a-f]{3,8}\b(?=[^{}]*[;}])|\b(?:rgb|hsl|oklch)a?\([^)]*\)/gi) ?? [], []);
  const coloured = Object.keys(light).filter((name) => light[name].startsWith('#'));
  assert.deepEqual(coloured.filter((name) => !(name in tokens(night))), ['gold', 'on-gold']);
});

test('the bar round the page is the colour of the page', () => {
  const bars = Object.fromEntries([...html.matchAll(/theme-color" media="\(prefers-color-scheme: (\w+)\)" content="(#\w+)"/g)].map(([, theme, colour]) => [theme, colour]));
  assert.deepEqual(bars, { light: themes.light.bg, dark: themes.dark.bg });
});

test('nothing moves for someone who asked for less motion', () => {
  const moving = block('@media (prefers-reduced-motion: no-preference)');
  const moves = /\b(?:transition|animation|scroll-behavior)\b[^;]*;|@keyframes/g;
  assert.ok((moving.match(moves) ?? []).length >= 3);
  assert.deepEqual(css.replace(moving, '').match(moves) ?? [], []);
});

test('no rule names left or right, so the page turns round with its language', () => {
  assert.deepEqual(css.match(/(?:^|[;{\s])(?:(?:margin|padding|border|inset)-)?(?:left|right)\s*:[^;]*;|text-align:\s*(?:left|right)/g) ?? [], []);
});

test('nothing drops the mark that shows where the keyboard is without another in its place', () => {
  const dropped = [...css.matchAll(/([^{}]+)\{[^{}]*outline:\s*none[^{}]*\}/g)].map(([, selector]) => selector.trim());
  // the box is drawn round by the sheet it fills, and the title takes focus but is not a control
  assert.deepEqual(dropped, ['#title:focus-visible', '#text']);
  assert.match(block('#sheet:focus-within'), /outline: 1px solid/);
});
