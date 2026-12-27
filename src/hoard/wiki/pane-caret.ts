// The caret beside a locked piece of a page in the pane (a link, an image). The browser has
// no place for it between a piece and the edge of its line: Home, End and the arrows go
// past or into the piece, and Backspace there takes the wrong thing. So each piece has a
// guard on either side, an image of no width that the caret can stand beside. It holds no
// words and is never saved (pane-edit.ts written), and it is hidden where words stand beside
// the piece, which hold the caret themselves. A guard stays where it is put, since the
// browser's undo finds its place by the nodes that stood there.
const GUARD = 'hoard-wiki-guard';
// in a paragraph, since the page itself is locked until whose it is has been read
const PIECE = 'p [contenteditable="false"]:not(br)';

const isGuard = (node: Node | null | undefined): node is HTMLElement => node instanceof HTMLElement && node.classList.contains(GUARD);
const beside = (node: Node, after: boolean) => (after ? node.nextSibling : node.previousSibling);
const pieceOf = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>(PIECE) ?? null;

/** Whether no words stand beside a piece on that side: its line ends there, or a break or another piece comes next. */
function atEdge(piece: Element, after: boolean): boolean {
  const walk = document.createTreeWalker(piece.closest('p')!, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    (node) => (pieceOf(node.parentNode) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
  walk.currentNode = piece;
  for (let node = after ? walk.nextNode() : walk.previousNode(); node; node = after ? walk.nextNode() : walk.previousNode()) {
    if (node instanceof Element ? node.matches(`br, ${PIECE}`) : node.textContent) return node instanceof Element;
  }
  return true;
}

function newGuard(): HTMLElement {
  // with no source it loads nothing
  const guard = document.createElement('img');
  guard.className = GUARD;
  guard.alt = '';
  return guard;
}

function guardOf(piece: Element, after: boolean): HTMLElement {
  const there = beside(piece, after);
  if (isGuard(there)) return there;
  const guard = newGuard();
  if (after) piece.after(guard);
  else piece.before(guard);
  return guard;
}

/** The pieces' guards as the lines now stand. */
export function guardPieces(body: HTMLElement) {
  const wanted = new Set<HTMLElement>();
  for (const piece of body.querySelectorAll(PIECE)) {
    for (const after of [false, true]) {
      const guard = guardOf(piece, after);
      if (atEdge(piece, after)) wanted.add(guard);
    }
  }
  for (const guard of body.querySelectorAll<HTMLElement>(`.${GUARD}`)) {
    if (guard.hidden === wanted.has(guard)) guard.hidden = !guard.hidden;
  }
}

// NEO marks the document for the moment of a copy or a cut (app/typing-rules.js), and the
// style sheet does not draw the guards then, so they are not copied.
/** The guards drawn again after a copy, for a cut to take its words out or the next key to move by them, where that comes before NEO's own timer. */
export function drawGuards() {
  document.body.classList.remove('cap-copying');
}

/** A drag's words are taken before it is told of, so the guards are taken out of them. */
export function dragWithoutGuards(e: DragEvent) {
  const html = e.dataTransfer?.getData('text/html') ?? '';
  if (html.includes(GUARD)) e.dataTransfer!.setData('text/html', html.replace(new RegExp(`<img class="${GUARD}"[^>]*>`, 'g'), ''));
}

/** A guard put at one end of a range that stands at a line's edge, or null where words go on past it. */
function guardEnd(range: Range, after: boolean): HTMLElement | null {
  const [node, at] = after ? [range.endContainer, range.endOffset] : [range.startContainer, range.startOffset];
  const guard = newGuard();
  if (node instanceof Element) node.insertBefore(guard, node.childNodes[at] ?? null);
  else if (at === (after ? node.textContent!.length : 0)) node.parentNode!.insertBefore(guard, after ? node.nextSibling : node);
  if (guard.parentNode && atEdge(guard, after)) return guard;
  guard.remove();
  return null;
}

/** Guards at the edges of the line the selection fills, for words with a break in them to go in between: the browser would make a paragraph of each at an edge. The next guardPieces hides them. */
export function guardSelection(body: HTMLElement) {
  const sel = getSelection();
  if (!sel?.rangeCount) return;
  const range = sel.getRangeAt(0).cloneRange();
  if (!body.contains(range.commonAncestorContainer) || range.commonAncestorContainer === body) return;
  const last = guardEnd(range, true);
  if (last) range.setEndBefore(last);
  const first = guardEnd(range, false);
  if (first) range.setStartAfter(first);
  sel.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
}

/** The selection's moving end put beside a piece: outside its guard, where words are typed, or against the piece, which the next key then takes or passes. */
function stand(sel: Selection, piece: Node, after: boolean, against = false) {
  const guard = beside(piece, after);
  const by = !against && isGuard(guard) && !guard.hidden ? guard : piece;
  const at = [...by.parentNode!.childNodes].indexOf(by as ChildNode) + (after ? 1 : 0);
  if (sel.isCollapsed) sel.collapse(by.parentNode, at);
  else sel.extend(by.parentNode!, at);
}

/** Out of a piece to its nearer side, or from between it and its guard. */
function leavePiece(sel: Selection) {
  const node = sel.focusNode!;
  const inside = pieceOf(node);
  if (inside) {
    // some of its words selected, to copy
    if (!sel.isCollapsed && inside.contains(sel.anchorNode)) return;
    const before = document.createRange();
    before.setStart(inside, 0);
    before.setEnd(node, sel.focusOffset);
    stand(sel, inside, before.toString().length * 2 > inside.textContent!.length);
    return;
  }
  const [left, right] = [node.childNodes[sel.focusOffset - 1], node.childNodes[sel.focusOffset]];
  if (isGuard(left) && right && pieceOf(right) === right) stand(sel, right, false);
  else if (isGuard(right) && left && pieceOf(left) === left) stand(sel, left, true);
}

/** The piece that comes next that way with nothing but its guard before it, or null. */
function pieceNext(sel: Selection, forward: boolean): Node | null {
  const node = sel.focusNode!;
  const at = sel.focusOffset;
  const line = (node instanceof Element ? node : node.parentElement)?.closest('p');
  for (const guard of line?.querySelectorAll(`.${GUARD}:not([hidden])`) ?? []) {
    const piece = beside(guard, forward);
    if (!piece || pieceOf(piece) !== piece) continue;
    const between = document.createRange();
    between.setStart(node, at);
    if (forward) between.setEndBefore(guard);
    else { between.setEnd(node, at); between.setStartAfter(guard); }
    // a guard on the other side of the caret has moved the end that stood there
    const kept = forward ? [between.startContainer, between.startOffset] : [between.endContainer, between.endOffset];
    if (kept[0] !== node || kept[1] !== at || between.toString()) continue;
    if (!between.cloneContents().querySelector(`br, .${GUARD}:not([hidden]), ${PIECE}`)) return piece;
  }
  return null;
}

/** Before a key acts: the caret on the outer side of the piece it is in or against, and past the guard where the key takes or passes the piece. */
export function caretForKey(body: HTMLElement, e: KeyboardEvent) {
  const sel = getSelection();
  if (!sel?.focusNode || !body.contains(sel.focusNode)) return;
  leavePiece(sel);
  const deletes = e.key === 'Backspace' || e.key === 'Delete';
  if (e.altKey || !(deletes || e.key === 'ArrowLeft' || e.key === 'ArrowRight') || (!sel.isCollapsed && (deletes || !e.shiftKey))) return;
  const forward = e.key === 'Delete' || e.key === 'ArrowRight';
  const piece = pieceNext(sel, forward);
  if (piece) stand(sel, piece, !forward, true);
}

/** After a click on a piece: the caret on the side of the half clicked. */
export function caretForClick(body: HTMLElement, e: MouseEvent) {
  const piece = e.target instanceof Node ? pieceOf(e.target) : null;
  const sel = getSelection();
  // a link to a page opens it
  if (!sel || !piece || !body.contains(piece) || piece.localName === 'button' || e.detail !== 1 || e.shiftKey) return;
  // a link may be on more than one line
  const boxes = [...piece.getClientRects()];
  const row = Math.max(0, boxes.findIndex((box) => e.clientY <= box.bottom));
  const width = (rects: DOMRect[]) => rects.reduce((sum, box) => sum + box.width, 0);
  const behind = (width(boxes.slice(0, row)) + e.clientX - boxes[row]!.left) * 2 > width(boxes);
  sel.collapseToStart();
  stand(sel, piece, behind);
}
