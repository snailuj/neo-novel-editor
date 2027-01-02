// Where the writer is, and back there, exactly: the focus, the caret and what was chosen.
import type { Here as KeyPlace } from './keys.ts';
import type { Spot } from './sources.ts';

const app = window as unknown as { NeoSplit?: { contains(node: Node | null): boolean }; popMenu?: { close?: (() => void) | null } };

/** The menus at the caret go, as for a press elsewhere. What had the keyboard before has it again. */
export function closeMenus() {
  app.popMenu?.close?.();
  document.querySelector('.spell-menu')?.remove();
}

/** What has the keyboard, whatever the page is told of it. */
export const focused = () => Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement')!.get!.call(document) as Element | null;

const isField = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.selectionStart !== null);

const IDS = ['data-id', 'data-shelf-id', 'data-book-id'];
/** An element, or the one drawn in its place since: the same part of the same book, chapter or shelf, or what it names itself for when it is gone (data-gone-to, a selector). */
function asDrawnNow(el: HTMLElement): HTMLElement | null {
  if (el.isConnected) return el;
  for (const name of IDS) {
    const whole = el.closest(`[${name}]`);
    if (!whole) continue;
    const same = `[${name}="${CSS.escape(whole.getAttribute(name)!)}"]`;
    const found = document.querySelector<HTMLElement>(whole === el ? same : `${same} ${[el.localName, ...el.classList].map((part) => CSS.escape(part)).join('.')}`);
    if (found) return found;
  }
  const { goneTo } = el.dataset;
  return goneTo ? document.querySelector<HTMLElement>(goneTo) : null;
}

/** How many letters of `el` stand before a place in it. */
function lettersTo(el: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.setEnd(node, offset);
  return range.toString().length;
}
function atLetter(el: HTMLElement, letters: number): [Node, number] {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let last: Node = el;
  for (let text = walk.nextNode(); text; text = walk.nextNode()) {
    const { length } = text as Text;
    if (letters <= length) return [text, letters];
    letters -= length;
    last = text;
  }
  return [last, last === el ? 0 : (last as Text).length];
}

export function placeOf(node: Node | null): KeyPlace {
  const element = node instanceof Element ? node : node?.parentElement ?? null;
  if (element?.closest('#chapters .chapter-body')) return 'words';
  return element?.closest('#notes-page') || app.NeoSplit?.contains(element) ? 'note' : 'elsewhere';
}

export function spotNow(): Spot {
  const active = focused();
  const element = active instanceof HTMLElement && active !== document.body ? active : null;
  const field = isField(element);
  return {
    element,
    typing: field ? !element.readOnly && !element.disabled : !!element?.isContentEditable,
    chosen: field ? element.selectionStart !== element.selectionEnd : !getSelection()!.isCollapsed,
    inChapter: placeOf(getSelection()!.anchorNode) === 'words',
    styled: !!element?.isContentEditable && document.queryCommandEnabled('bold'),
  };
}

export interface Here { spot: Spot; back(): void }
export function hereNow(): Here {
  const spot = spotNow();
  const { element } = spot;
  const field = isField(element);
  const selection = getSelection()!;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  const inside = !field && element?.isContentEditable && element.contains(anchorNode) && element.contains(focusNode);
  const letters = inside ? [lettersTo(element, anchorNode!, anchorOffset), lettersTo(element, focusNode!, focusOffset)] as const : null;
  return {
    spot,
    back() {
      const to = element && asDrawnNow(element);
      to?.focus({ preventScroll: true });
      if (field) return; // it keeps its own caret
      if (to === element && anchorNode?.isConnected && focusNode?.isConnected) selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
      // drawn again, or its words put in anew as they were saved
      else if (to && letters) selection.setBaseAndExtent(...atLetter(to, letters[0]), ...atLetter(to, letters[1]));
      else selection.removeAllRanges();
    },
  };
}
