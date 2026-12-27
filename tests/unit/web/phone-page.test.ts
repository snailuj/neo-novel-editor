import assert from 'node:assert/strict';
import test from 'node:test';
import { installBack } from '../../../src/web/back.ts';
import { coveredHeight, watchKeyboard } from '../../../src/web/keyboard.ts';

test('the keyboard covers what the visible page is short of, and a zoomed page or a bar is not a keyboard', () => {
  assert.equal(coveredHeight(800, { height: 450, offsetTop: 0, scale: 1 }), 350);
  assert.equal(coveredHeight(800, { height: 450, offsetTop: 120, scale: 1 }), 230);
  assert.equal(coveredHeight(800, { height: 740, offsetTop: 0, scale: 1 }), 0);
  assert.equal(coveredHeight(800, { height: 400, offsetTop: 0, scale: 2 }), 0);
});

test('the keyboard coming and going sets --kb and tells whoever listens, once each way', () => {
  const view = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 });
  const set: string[] = [];
  const heard: string[] = [];
  const keyboard = watchKeyboard(view, { clientHeight: 800, style: { setProperty: (name: string, value: string) => set.push(`${name}:${value}`) } });
  for (const name of ['keyboardWillShow', 'keyboardDidShow', 'keyboardWillHide', 'keyboardDidHide'] as const) {
    keyboard.addListener(name, (info) => heard.push(`${name} ${info.keyboardHeight}`));
  }
  const change = (height: number) => { view.height = height; view.dispatchEvent(new Event('resize')); };
  change(500);
  change(480);
  view.offsetTop = 20;
  view.dispatchEvent(new Event('scroll'));
  view.offsetTop = 0;
  change(800);
  assert.deepEqual(heard, ['keyboardWillShow 300', 'keyboardDidShow 300', 'keyboardWillHide 0', 'keyboardDidHide 0']);
  assert.deepEqual(set, ['--kb:300px', '--kb:320px', '--kb:300px', '--kb:0px']);
});

/** A browser's history as far as Back and pushState go. */
function browser() {
  const win = new EventTarget() as EventTarget & { history: any; left: boolean };
  const stack: unknown[] = ['before', null];
  win.left = false;
  win.history = {
    get state() { return stack.at(-1); },
    pushState: (state: unknown) => { stack.push(state); },
    back: () => back(),
  };
  const back = () => {
    stack.pop();
    if (stack.length < 2) win.left = true;
    else win.dispatchEvent(new Event('popstate'));
  };
  return { win, stack, back, touch: () => win.dispatchEvent(new Event('pointerdown')) };
}

test('Back closes what is open and stays on the page, and with nothing open it leaves', () => {
  const { win, stack, back, touch } = browser();
  const open = ['a book', 'a pane'];
  installBack(win, () => open.pop() !== undefined);
  touch();
  touch();
  assert.equal(stack.length, 3, 'one entry to go back from, however often the page is touched');
  back();
  assert.deepEqual([open, win.left], [['a book'], false]);
  back();
  assert.deepEqual([open, win.left], [[], false]);
  touch();
  back();
  assert.equal(win.left, true);
});
