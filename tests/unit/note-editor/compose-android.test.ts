// Text composed in Chrome on Android, whose last changes CodeMirror reads only with the next
// frame. Whatever is left in the page as the composing ends is in the note after it is settled.

import { describe, expect, it, until } from './kit.ts';

const userAgent = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
// CodeMirror and the editor look at the browser once, as they load
Object.defineProperty(globalThis, "navigator", { value: { userAgent, vendor: "Google Inc.", platform: "Linux armv8l", maxTouchPoints: 5 }, configurable: true });
const { mount, press } = await import('./mount.ts');

const A = '<a href="k.html">';

describe("what an input method leaves as it ends", () => {
  const CASES: [string, string, string][] = [
    ["put right", "Quai", `by ${A}Quai</a> now`],
    ["made longer", "Quayside", `by ${A}Quay</a>side now`],
    ["taken out", "", "by  now"],
  ];
  /** The word composed over, and then changed in the page in the same breath as the end. */
  const compose = (last: string) => {
    const editor = mount(`<p>by ${A}Quay</a> now</p>`);
    const { view } = editor;
    const from = editor.getDoc().indexOf("Quay");
    const [a, b] = [view.domAtPos(from), view.domAtPos(from + "Quay".length)];
    document.getSelection()!.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    const text = view.contentDOM.querySelector(".hne-link")!.firstChild as Text;
    text.data = last;
    document.getSelection()!.collapse(text, last.length);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: last }));
    return editor;
  };
  for (const [name, last, gives] of CASES) {
    it(`a link's word ${name}`, async () => {
      const editor = compose(last);
      await until(() => expect(editor.getDoc()).toBe(`<p>${gives}</p>`));
    });
  }

  // Enter is held back by CodeMirror, and other keys are not
  for (const [key, keyCode] of [["Enter", 13], ["Unidentified", 229]] as const) {
    it(`and a key at once takes none of it away: ${key}`, async () => {
      const editor = compose("Quays");
      press(editor, key, { keyCode });
      await until(() => expect(editor.getDoc()).toContain(`${A}Quay</a>s`));
    });
  }
});
