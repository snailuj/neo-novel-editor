// Places in the lines the page column draws, told by line and by offset in the line's text, so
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

/** A point, the line breaks before it in its line, and the block that line is ('' for a line with no id), which is told apart when lines come before it. */
interface End extends Point { block: string; breaks: number }
interface Ends { anchor: End; focus: End }

const blockOf = (line: Element | undefined) => line?.getAttribute('data-block') ?? '';

/** The selection's two ends in the pane's page, or null while the writer is not in it. */
export function selectionIn(body: HTMLElement): Ends | null {
  const sel = getSelection();
  if (document.activeElement !== body || !sel?.anchorNode || !sel.focusNode) return null;
  const lines = [...body.children];
  const end = (node: Node, offset: number): End | null => {
    const at = pointIn(lines, node, offset);
    if (!at) return null;
    const line = lines[at.pIdx]!;
    const here = document.createRange();
    here.setStart(node, offset);
    const breaks = [...line.querySelectorAll('br')].filter((br) => here.comparePoint(br, 0) < 0).length;
    return { ...at, breaks, block: blockOf(line) };
  };
  const anchor = end(sel.anchorNode, sel.anchorOffset);
  const focus = end(sel.focusNode, sel.focusOffset);
  return anchor && focus && { anchor, focus };
}

/** The selection put back on the lines as they now are; at a line's end where it is shorter. */
export function selectAgain(body: HTMLElement, at: Ends) {
  const lines = [...body.children];
  const end = ({ pIdx, off, block, breaks }: End): [Node, number] | null => {
    const same = blockOf(lines[pIdx]) === block ? undefined : lines.find((line) => blockOf(line) === block);
    const line = same ?? lines[pIdx];
    if (!line) return null;
    const range = rangeIn(line, off, 0);
    // the offset ends one line and starts the next: past the break between, as it was
    const br = breaks ? line.querySelectorAll('br')[breaks - 1] : undefined;
    if (br && range && range.comparePoint(br, 0) > 0) range.setStartAfter(br);
    return range ? [range.startContainer, range.startOffset] : [line, line.childNodes.length];
  };
  const anchor = end(at.anchor);
  const focus = end(at.focus);
  if (!anchor || !focus) return;
  body.focus({ preventScroll: true });
  getSelection()?.setBaseAndExtent(...anchor, ...focus);
}
