// Text composed in Chrome on Android, whose last changes CodeMirror reads only with the next
// frame. None is lost or moved by a composition that begins or is settled before that.

import { describe, expect, it, until } from './kit.ts';

const userAgent = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
// CodeMirror and the editor look at the browser once, as they load
Object.defineProperty(globalThis, "navigator", { value: { userAgent, vendor: "Google Inc.", platform: "Linux armv8l", maxTouchPoints: 5 }, configurable: true });
const { mount, press, select } = await import('./mount.ts');
const { composed } = await import('../../../src/note-editor/state.ts');

const A = '<a href="k.html">';

/** What the browser waits for after telling of an event. */
const soon = () => new Promise<void>((resolve) => { setImmediate(resolve); });

it("a Backspace just before a word is composed is in the note as that begins", async () => {
  const editor = mount(`<p>by ${A}Quay</a> now</p>`);
  const { view } = editor;
  select(editor, `<p>by ${A}Quay`.length);
  press(editor, "Backspace", { keyCode: 8 });
  const text = view.contentDOM.querySelector(".hne-link")!.firstChild as Text;
  text.data = "Qua";
  document.getSelection()!.collapse(text, text.length);
  view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
  await soon();
  expect(editor.getDoc()).toBe(`<p>by ${A}Qua</a> now</p>`);
  // and has not ended it
  expect(view.state.field(composed)?.stood).toBeTruthy();
});

describe("what an input method leaves as it ends", () => {
  const CASES: [string, string, string][] = [
    ["put right", "Quai", `by ${A}Quai</a> now`],
    ["made longer", "Quayside", `by ${A}Quay</a>side now`],
    ["taken out", "", "by  now"],
  ];
  /** The word composed over, and then changed in the page in the same breath as the end. */
  const compose = async (last: string) => {
    const editor = mount(`<p>by ${A}Quay</a> now</p>`);
    const { view } = editor;
    const from = editor.getDoc().indexOf("Quay");
    const [a, b] = [view.domAtPos(from), view.domAtPos(from + "Quay".length)];
    document.getSelection()!.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    await soon();
    const text = view.contentDOM.querySelector(".hne-link")!.firstChild as Text;
    text.data = last;
    document.getSelection()!.collapse(text, last.length);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: last }));
    return editor;
  };
  for (const [name, last, gives] of CASES) {
    it(`a link's word ${name}`, async () => {
      const editor = await compose(last);
      await until(() => expect(editor.getDoc()).toBe(`<p>${gives}</p>`));
    });
  }

  // Enter is held back by CodeMirror, and other keys are not
  for (const [key, keyCode] of [["Enter", 13], ["Unidentified", 229]] as const) {
    it(`and a key at once takes none of it away: ${key}`, async () => {
      const editor = await compose("Quays");
      press(editor, key, { keyCode });
      await until(() => expect(editor.getDoc()).toContain(`${A}Quay</a>s`));
    });
  }
});
