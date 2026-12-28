// Presses as Chromium tells of them on other keyboards than the US one: what is typed (`key`) and
// where the key is (`code`), and the names a press goes by in NEO, the letter's own before the
// place's. The names are written by hand, from each keyboard's own chart.

export interface LayoutPress { layout: string; keys: string; key: string; code: string; names: string[] }
const on = (layout: string, rows: [keys: string, key: string, code: string, ...names: string[]][]): LayoutPress[] =>
  rows.map(([keys, key, code, ...names]) => ({ layout, keys, key, code, names }));

export const LAYOUTS: readonly LayoutPress[] = [
  ...on('US', [
    ['Ctrl+S', 's', 'KeyS', 'CmdOrCtrl+S'], ['Ctrl+;', ';', 'Semicolon', 'CmdOrCtrl+;'], ['Ctrl+Shift+-', '_', 'Minus', 'CmdOrCtrl+Shift+Minus'],
    ['Ctrl+Shift+/', '?', 'Slash', 'CmdOrCtrl+Shift+/'], ['Ctrl+Shift+7', '&', 'Digit7', 'CmdOrCtrl+Shift+7'],
  ]),
  ...on('German', [
    ['Ctrl+Z', 'z', 'KeyY', 'CmdOrCtrl+Z'], ['Ctrl+Shift+-', '_', 'Slash', 'CmdOrCtrl+Shift+Minus'], ['Ctrl+-', '-', 'Slash', 'CmdOrCtrl+Minus'],
    ['Ctrl+Shift+7', '/', 'Digit7', 'CmdOrCtrl+Shift+/', 'CmdOrCtrl+Shift+7'], ['Ctrl+Shift+,', ';', 'Comma', 'CmdOrCtrl+Shift+;'],
    ['Ctrl+Shift+.', ':', 'Period', 'CmdOrCtrl+Shift+.'], ['Ctrl+Shift+8', '(', 'Digit8', 'CmdOrCtrl+Shift+8'],
    ['Ctrl+Ö', 'ö', 'Semicolon', 'CmdOrCtrl+Ö', 'CmdOrCtrl+;'], ['Ctrl+Shift+Ö', 'Ö', 'Semicolon', 'CmdOrCtrl+Shift+Ö', 'CmdOrCtrl+Shift+;'], ['Ctrl+ß', 'ß', 'Minus', 'CmdOrCtrl+ß'],
  ]),
  ...on('French', [
    ['Ctrl+A', 'a', 'KeyQ', 'CmdOrCtrl+A'], ['Ctrl+M', 'm', 'Semicolon', 'CmdOrCtrl+M', 'CmdOrCtrl+;'], ['Ctrl+,', ',', 'KeyM', 'CmdOrCtrl+,'],
    ['Ctrl+;', ';', 'Comma', 'CmdOrCtrl+;'], ['Ctrl+2', 'é', 'Digit2', 'CmdOrCtrl+2'], ['Ctrl+-', '-', 'Digit6', 'CmdOrCtrl+Minus', 'CmdOrCtrl+6'],
  ]),
  ...on('Dvorak', [
    ['Ctrl+S', 's', 'Semicolon', 'CmdOrCtrl+S', 'CmdOrCtrl+;'], ['Ctrl+;', ';', 'KeyZ', 'CmdOrCtrl+;'], ['Ctrl+,', ',', 'KeyW', 'CmdOrCtrl+,'], ['Ctrl+.', '.', 'KeyE', 'CmdOrCtrl+.'],
    ['Ctrl+H', 'h', 'KeyJ', 'CmdOrCtrl+H'], ['Ctrl+Shift+Z', 'Z', 'Slash', 'CmdOrCtrl+Shift+Z'],
  ]),
];

/** That press, as an event has it. */
export function pressOn(layout: string, keys: string) {
  const row = LAYOUTS.find((one) => one.layout === layout && one.keys === keys);
  if (!row) throw new Error(`no ${keys} of the ${layout} keyboard here`);
  const held = keys.split(/\+(?=.)/).slice(0, -1);
  return { key: row.key, code: row.code, ctrlKey: held.includes('Ctrl'), altKey: held.includes('Alt'), shiftKey: held.includes('Shift'), metaKey: false, getModifierState: () => false };
}
