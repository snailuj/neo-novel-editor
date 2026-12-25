// Places in the lines the Wiki pane draws, told by line and by offset in the line's text, so
// that they outlast the lines being drawn again.

export interface Point { pIdx: number; off: number }

/** The range of a line's text from off to off + len, counted as textContent counts. */
export function rangeIn(line: Element, off: number, len: number): Range | null {
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let at = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const n = node.textContent?.length ?? 0;
    if (!started && off <= at + n) { range.setStart(node, off - at); started = true; }
    if (started && off + len <= at + n) { range.setEnd(node, off + len - at); return range; }
    at += n;
  }
  return null;
}

/** Where a point of the selection falls: its line and offset in that line's text. */
export function pointIn(lines: Element[], node: Node, offset: number): Point | null {
  const pIdx = lines.findIndex((line) => line.contains(node));
  if (pIdx === -1) return null;
  const before = document.createRange();
  before.setStart(lines[pIdx], 0);
  before.setEnd(node, offset);
  return { pIdx, off: before.toString().length };
}

/** The selection's two ends in the pane's page, or null while the writer is not in it. */
export function selectionIn(body: HTMLElement): { anchor: Point; focus: Point } | null {
  const sel = getSelection();
  if (document.activeElement !== body || !sel?.anchorNode || !sel.focusNode) return null;
  const lines = [...body.children];
  const anchor = pointIn(lines, sel.anchorNode, sel.anchorOffset);
  const focus = pointIn(lines, sel.focusNode, sel.focusOffset);
  return anchor && focus && { anchor, focus };
}

/** The selection put back on the lines as they now are; at a line's end where it is shorter. */
export function selectAgain(body: HTMLElement, at: { anchor: Point; focus: Point }) {
  const end = ({ pIdx, off }: Point): [Node, number] | null => {
    const line = body.children[pIdx];
    if (!line) return null;
    const range = rangeIn(line, off, 0);
    return range ? [range.startContainer, range.startOffset] : [line, line.childNodes.length];
  };
  const anchor = end(at.anchor);
  const focus = end(at.focus);
  if (!anchor || !focus) return;
  body.focus({ preventScroll: true });
  getSelection()?.setBaseAndExtent(...anchor, ...focus);
}
