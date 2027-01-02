// What stands in for markup on screen.

import { EditorView, WidgetType } from '@codemirror/view';
import { noteHost } from './host.ts';
import { linkAt } from './links.ts';
import type { Elem, Model } from './model.ts';
import { onPress } from './press.ts';
import { decodeEntity, drawBlock, renderInert } from './render.ts';
import { mayTick, reveal, ticksOnly, trusted } from './state.ts';

export class HeadWidget extends WidgetType {
  readonly title: string | null;
  readonly meta: [string, string][];

  constructor(title: string | null, meta: [string, string][]) {
    super();
    this.title = title;
    this.meta = meta;
  }

  override eq(other: HeadWidget): boolean {
    return other.title === this.title && JSON.stringify(other.meta) === JSON.stringify(this.meta);
  }

  toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    const box = document.createElement("div");
    if (this.title === null && this.meta.length === 0) {
      box.className = "hne-gap";
      return box;
    }
    box.className = "hne-head";
    box.contentEditable = "false";
    const add = (parent: HTMLElement, className: string, text: string) => {
      const span = parent.appendChild(document.createElement("span"));
      span.className = className;
      span.textContent = text;
      return span;
    };
    add(box, "hne-title", this.title ?? "");
    for (const [name, content] of this.meta) {
      const prop = add(box, "hne-prop", "");
      add(prop, "hne-prop-name", name);
      prop.append(" ");
      add(prop, "hne-prop-value", content);
    }
    return box;
  }
}

/** Markup between blocks takes no room. */
export class GapWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = view.dom.ownerDocument.createElement("div");
    box.className = "hne-gap";
    return box;
  }

  override get estimatedHeight(): number {
    return 0;
  }
}

export class TextWidget extends WidgetType {
  readonly text: string;
  readonly className: string;

  constructor(text: string, className: string) {
    super();
    this.text = text;
    this.className = className;
  }

  override eq(other: TextWidget): boolean {
    return other.text === this.text && other.className === this.className;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = view.dom.ownerDocument.createElement("span");
    span.className = this.className;
    span.textContent = this.text;
    return span;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

export const entityWidget = (reference: string): TextWidget => new TextWidget(decodeEntity(reference), "hne-entity");

export class BreakWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    return view.dom.ownerDocument.createElement("br");
  }

  override get lineBreaks(): number {
    return 1;
  }
}

/** An image, or an inline element the editor shows but does not edit. */
export class InlineWidget extends WidgetType {
  readonly source: string;

  constructor(source: string) {
    super();
    this.source = source;
  }

  override eq(other: InlineWidget): boolean {
    return other.source === this.source;
  }

  toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    const span = document.createElement("span");
    span.className = "hne-atom";
    span.append(renderInert(document, this.source, view.state.facet(noteHost)));
    return span;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** Adds or removes the checked attribute, leaving the rest of the tag alone. */
export function toggleChecked(view: EditorView, input: Elem): void {
  const at = input.attrRanges["checked"];
  const source = view.state.sliceDoc(input.from, input.to);
  const change = at
    ? { from: /\s/.test(view.state.sliceDoc(at.from - 1, at.from)) ? at.from - 1 : at.from, to: at.to }
    : { from: input.to - (source.endsWith("/>") ? 2 : 1), insert: " checked" };
  view.dispatch({ changes: change, userEvent: "input.checkbox", annotations: trusted.of(true) });
}

const within = (rects: DOMRectList, x: number, y: number): boolean => [...rects].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);

/**
 * The writing that a finger came down on, where the browser gave its tap to a box near by: it moves a tap to the
 * nearest thing that takes one, and says where it moved it to, not where the finger was.
 */
function writingUnder(view: EditorView, box: Element, x: number, y: number): Node | null {
  if (within(box.getClientRects(), x, y)) return null;
  const doc = view.dom.ownerDocument;
  const walk = doc.createTreeWalker(view.contentDOM, 4 /* NodeFilter.SHOW_TEXT */);
  const range = doc.createRange();
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const words = node.textContent!;
    // a space by a box is no writing; of nothing but spaces this makes an empty range
    range.setStart(node, words.length - words.trimStart().length);
    range.setEnd(node, words.trimEnd().length);
    if (within(range.getClientRects(), x, y)) return node;
  }
  return null;
}

/** The tail a task is filed by: code that ends in an id of five letters or figures, or of six in older ones. */
const TAIL = /(^|\s)[a-z0-9]{5,6}$/;

/** A task's words, which name its box: its line without the tail that may stand at the end. */
function taskName(line: Element | null): string {
  const words = line?.textContent?.trim() ?? "";
  const code = [...(line?.querySelectorAll(".hne-code") ?? [])].at(-1)?.textContent?.trim() ?? "";
  return (TAIL.test(code) && words.endsWith(code) ? words.slice(0, -code.length).trimEnd() : words) || "Done";
}

export class CheckboxWidget extends WidgetType {
  readonly checked: boolean;
  readonly ticks: boolean;
  /** What its line says, by which one box is told from another: drawn for the wrong one, it would keep that one's name. Not where it stands, which a widget moved along by typing no longer knows. */
  readonly task: string;
  readonly find: (model: Model, pos: number) => Elem | undefined;
  readonly modelOf: (view: EditorView) => Model;

  constructor(checked: boolean, ticks: boolean, task: string, find: (model: Model, pos: number) => Elem | undefined, modelOf: (view: EditorView) => Model) {
    super();
    this.checked = checked;
    this.ticks = ticks;
    this.task = task;
    this.find = find;
    this.modelOf = modelOf;
  }

  override eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked && other.ticks === this.ticks && other.task === this.task;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = view.dom.ownerDocument.createElement("input");
    box.type = "checkbox";
    box.className = "hne-task";
    box.addEventListener("mousedown", (event) => event.preventDefault());
    // where the finger or the pointer came down, which no browser moves
    let down: { x: number; y: number } | null = null;
    box.addEventListener("pointerdown", (event) => { down = { x: event.clientX, y: event.clientY }; });
    box.addEventListener("click", (event) => {
      // a key's click and a program's have no count, and are meant for the box
      const words = event.detail && down ? writingUnder(view, box, down.x, down.y) : null;
      down = null;
      if (words) {
        event.preventDefault();
        const link = linkAt(words) as HTMLElement | null;
        if (link) {
          event.stopPropagation();
          link.click();
        }
        return;
      }
      // a tap that ticks in a note that is read says nothing of its words to the page (the cards that go by a tap)
      if (view.state.facet(ticksOnly)) event.stopPropagation();
      const input = mayTick(view.state) ? this.find(this.modelOf(view), view.posAtDOM(box)) : undefined;
      // the browser has ticked it already, which stands only where the note follows
      if (input) toggleChecked(view, input);
      else event.preventDefault();
    });
    this.updateDOM(box);
    return box;
  }

  /** The same box drawn anew, so that the keyboard stays on the one it ticked. */
  override updateDOM(box: HTMLElement): boolean {
    const input = box as HTMLInputElement;
    input.checked = this.checked;
    input.disabled = !this.ticks;
    // The words beside it are drawn after the box is.
    queueMicrotask(() => input.setAttribute("aria-label", taskName(input.closest(".cm-line"))));
    return true;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

/** Swaps a block for its lines of HTML, which take the caret where it stands in them. */
export function showSource(view: EditorView, from: number, length: number): void {
  const { head } = view.state.selection.main;
  const inside = from < head && head < from + length;
  view.dispatch({ effects: reveal.of({ from, to: from + length }), selection: { anchor: inside ? head : from }, scrollIntoView: true });
  view.focus();
}

export class BlockWidget extends WidgetType {
  readonly source: string;
  readonly tag: string;
  private readonly seen: number;

  /** `seen` tells one list of notes from the next (host.ts): links lead elsewhere then. */
  constructor(source: string, tag: string, seen: number) {
    super();
    this.source = source;
    this.tag = tag;
    this.seen = seen;
  }

  override eq(other: BlockWidget): boolean {
    return other.source === this.source && other.seen === this.seen;
  }

  toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    const box = document.createElement("div");
    box.contentEditable = "false";
    if (this.tag === "hr") {
      box.className = "hne-hr";
      box.appendChild(document.createElement("hr"));
      return box;
    }
    box.className = "hne-block";
    const button = box.appendChild(document.createElement("button"));
    button.type = "button";
    button.className = "hne-block-edit";
    button.textContent = "Edit HTML";
    onPress(button, () => showSource(view, view.posAtDOM(box), this.source.length));
    const words = drawBlock(view, this.source);
    for (const link of words.querySelectorAll<HTMLElement>("[data-href], [data-name]")) link.tabIndex = 0;
    box.appendChild(words);
    return box;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}
