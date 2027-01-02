// What the note editor's tests run on: a page to draw in, set up before CodeMirror is
// loaded (it looks at the browser once, as it loads), and node's own runner behind the few
// calls the tests make. Imported first by every test here.
import { expect as assertion } from '@playwright/test';
import { JSDOM } from 'jsdom';
import { afterEach, describe, it as test, mock } from 'node:test';

const { window } = new JSDOM('<!doctype html><body></body>', { url: 'https://note.test/', pretendToBeVisual: true });
const page = window as unknown as Record<string, unknown>;
const scope = globalThis as unknown as Record<string, unknown>;
for (const name of Object.getOwnPropertyNames(window)) {
  if (name in scope && !['navigator', 'Event', 'EventTarget', 'KeyboardEvent', 'CustomEvent'].includes(name)) continue;
  Object.defineProperty(globalThis, name, { value: page[name], configurable: true, writable: true });
}
scope['window'] = window;
// the browser NEO brings, on whatever machine: jsdom's own reads as Safari, which CodeMirror treats apart
const BROWSER = { platform: 'Linux x86_64', vendor: 'Google Inc.', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36' };
for (const [name, value] of Object.entries(BROWSER)) Object.defineProperty(window.navigator, name, { value, configurable: true });
// jsdom does no layout, which CodeMirror asks for when it measures
window.Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
window.Range.prototype.getBoundingClientRect = () => new window.DOMRect() as DOMRect;
window.Element.prototype.scrollIntoView = () => {};

/** `it`, and a test for each row of a table, `%s` or `%j` in its name being the row's first value. */
export const it = Object.assign((name: string, fn: () => void | Promise<void>) => test(name, fn), {
  each: <Row extends readonly string[]>(rows: readonly Row[]) => (name: string, fn: (...row: Row) => void | Promise<void>) => {
    for (const row of rows) test(name.replace(/%[sj]/, JSON.stringify(row[0])), () => fn(...row));
  },
});

/** Tries `check` until it holds, for as long as a slow, busy machine needs. */
export async function until(check: () => void): Promise<void> {
  const end = Date.now() + 20_000;
  for (;;) {
    try {
      check();
      return;
    } catch (err) {
      if (Date.now() > end) throw err;
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
  }
}

export const expect = assertion;
export { afterEach, describe, mock };
