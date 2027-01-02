// A table on screen: real rows and cells, and a strip of room under it for what can be done
// to it. The cell with the caret holds a small editor (cells.ts), so a change to the source
// is drawn around that cell and never through it.

import { WidgetType, type EditorView, type Rect } from '@codemirror/view';
import { cellEditors, enterCell, gridOf, placeField, typedInto, wordsIn, type Place } from './cell-state.ts';
import { BARRED, lockOf, type Filled } from './filled.ts';
import { readGrid, type Cell, type Grid } from './grid.ts';
import { dressing, noteHost } from './host.ts';
import { DRAWN, goIn, linkAt, openDrawn } from './links.ts';
import { parseCell, type Elem, type Range } from './model.ts';
import { PHONE } from './phone.ts';
import { dropRest, onDrag, onPress, printed } from './press.ts';
import { renderInert } from './render.ts';
import { barred, offers, type Act, type Bar } from './shape.ts';
import { modelField, revealed } from './state.ts';
import { buttonIn, CHOOSING, drawChoice, statusCells } from './status-cell.ts';
import { showSource } from './widgets.ts';
import { keepRoom } from './table-room.ts';
import { WIKI } from './wiki.ts';

/** The cell with the caret in it, by the box of its table, the way into its editor, and where in the note the words in that begin. */
export const seated = new WeakMap<HTMLElement, { cell: HTMLElement; typed(): { view: EditorView; from: number } | null; caret(): Rect | null; press(event: MouseEvent): void; act(act: Act, byKey: boolean): void }>();

const isCell = (node: Element): node is HTMLElement => node.tagName === "TD" || node.tagName === "TH";

/** A table's own cells in the order of its source, without those of a table inside one, or of a row the page put in to choose from. */
const cellsIn = (table: Element): HTMLElement[] =>
  [...table.children].flatMap((group) => [...group.children].flatMap((row) => (row.classList.contains(CHOOSING) ? [] : [...row.children].filter(isCell))));

export const cellsOf = (box: HTMLElement): HTMLElement[] => cellsIn(box.querySelector("table")!);

/** A day as the librarian writes it, which reads as one word and is not broken over lines. */
const DAY = /^\s*\d{4}-\d\d-\d\d\s*$/;

/** Draws source that is not typed into, with the links typed as [[Name]] in some cells of it. */
function draw(view: EditorView, source: string, cells: readonly Range[]): DocumentFragment {
  const names = new Map<number, string>();
  let [out, at] = ["", 0];
  const put = (from: number, to: number, tag: string) => {
    out += source.slice(at, from) + tag;
    at = to;
  };
  for (const cell of cells) {
    const content = source.slice(cell.from, cell.to);
    if (!content.includes(WIKI)) continue;
    for (const link of parseCell(content).elements.filter((e) => e.tag === WIKI)) {
      put(cell.from + link.from, cell.from + link.openTo, "");
      names.set(out.length, link.attrs["name"]!);
      out += "<a>";
      put(cell.from + link.closeFrom, cell.from + link.to, "</a>");
    }
  }
  return renderInert(view.dom.ownerDocument, out + source.slice(at), view.state.facet(noteHost), names);
}

/** What the page makes of a cell's words. */
const dress = (view: EditorView, cell: Element, content: string): void => view.state.facet(dressing).forEach((fn) => fn(cell, content, null));

/** Puts a cell's words on screen. */
export const fillCell = (el: HTMLElement, content: string, view: EditorView): void => {
  el.replaceChildren(draw(view, content, [{ from: 0, to: content.length }]));
  dress(view, el, content);
};

/** Everything in a table's source but what its cells hold. */
function frameOf(source: string, { cells }: Grid): string {
  const ends = [0, ...cells.map((c) => c.to)];
  return [...cells.map((c, i) => source.slice(ends[i], c.from)), source.slice(ends.at(-1))].join("\n");
}

const button = (document: Document, className: string, text: string): HTMLButtonElement => {
  const el = document.createElement("button");
  el.type = "button";
  el.className = className;
  el.textContent = text;
  return el;
};

/** The strip's buttons for rows and columns, and what one is called where its words are short. Remove table stands where the one it is there for would. The last two wait behind the "...", and in a narrow table those that take out too (theme.ts). */
export const ACTS: readonly [Act, string, string?][] = [
  ["row-below", "+ Row", "Add a row below"],
  ["column-after", "+ Column", "Add a column after"],
  ["remove-row", "Remove row"],
  ["remove-table", "Remove table"],
  ["remove-column", "Remove column"],
  ["row-above", "Add a row above"],
  ["column-before", "Add a column before"],
];

/** A key pressed again within this many milliseconds, when its first press has taken the strip away, was meant for the button and not for the text. */
const AGAIN = 500;

/** What is in the way of an act at the caret's cell, or null. */
export const inTheWay = ({ grid, cell, filled }: Place, act: Act): Bar | "filled" | null => (filled ? "filled" : barred(grid, cell, act));

/** Whether a button is out of sight, also where it waits behind the "..." for want of room (theme.ts). */
const unseen = (el: HTMLElement): boolean => !!el.hidden || el.ownerDocument.defaultView!.getComputedStyle(el).display === "none";

/** Shows the buttons with a use in the caret's cell, or none where this table does not have it, and turns off those that cannot work there. Gives the reasons. The keyboard of one that goes stays with the strip, where Enter presses nothing. */
export function showActs(box: HTMLElement, place: Place | null): string[] {
  const open = box.querySelector(".hne-table-more")!.getAttribute("aria-expanded") === "true";
  return [...new Set([...box.querySelectorAll<HTMLElement>(".hne-table-act")].map((el, i) => {
    const [act] = ACTS[i]!;
    const bar = place && inTheWay(place, act);
    // a browser can take the keyboard off as it hides one
    const held = el === el.ownerDocument.activeElement;
    el.hidden = !place || !offers(place.grid, place.cell, act) || (i > 4 && !open);
    el.setAttribute("aria-disabled", String(!!bar));
    if (held && unseen(el)) place ? el.parentElement!.focus() : el.blur();
    return bar && !unseen(el) ? BARRED[bar] : "";
  }))];
}

/** Shows or hides what the "..." under a table holds. */
export function openMore(box: HTMLElement, open: boolean): void {
  box.querySelector(".hne-table-more")!.setAttribute("aria-expanded", String(open));
  box.querySelector<HTMLElement>(".hne-block-edit")!.hidden = !open;
}

/** From the strip back to the caret's cell, or to the text while no cell has it. */
export function leaveStrip(view: EditorView, box: HTMLElement): void {
  openMore(box, false);
  view.dispatch({ effects: enterCell.of(null), scrollIntoView: true });
}

/** What the strip says of the caret's cell, read out when it changes, and again when it is news. */
export function say(box: HTMLElement, words: string, news = false): void {
  const line = box.querySelector(".hne-table-say")!;
  if (news || line.textContent !== words) line.textContent = words;
}

export class TableWidget extends WidgetType {
  readonly source: string;
  readonly filled: Filled | null;
  readonly grid: Grid;
  private readonly seen: number;
  private readonly readOnly: boolean;

  /** `seen` tells one list of notes from the next (host.ts): links lead elsewhere then. */
  constructor(source: string, filled: Filled | null, seen: number, readOnly: boolean) {
    super();
    this.source = source;
    this.filled = filled;
    this.seen = seen;
    this.readOnly = readOnly;
    this.grid = readGrid(source)!;
  }

  override eq(other: TableWidget): boolean {
    return other.source === this.source && other.filled === this.filled && other.seen === this.seen && other.readOnly === this.readOnly;
  }

  private content = (cell: Cell): string => this.source.slice(cell.from, cell.to);

  private table(view: EditorView): HTMLElement {
    const table = draw(view, this.source, this.grid.cells).querySelector("table")!;
    for (const [i, cell] of cellsIn(table).entries()) dress(view, cell, this.content(this.grid.cells[i]!));
    return table;
  }

  private strip(view: EditorView, box: HTMLElement): HTMLElement {
    const { ownerDocument: document } = view.dom;
    const strip = document.createElement("div");
    strip.className = "hne-table-strip";
    strip.setAttribute("role", "toolbar");
    strip.setAttribute("aria-label", "This table");
    strip.tabIndex = -1;
    const more = button(document, "hne-table-more", "\u22ef");
    more.setAttribute("aria-label", "More for this table");
    onPress(more, () => {
      openMore(box, more.getAttribute("aria-expanded") !== "true");
      // what it holds goes by the caret's cell (cells.ts)
      view.dispatch({});
    });
    const acts = ACTS.map(([act, words, name]) => {
      const el = button(document, "hne-table-act", words);
      if (name) el.setAttribute("aria-label", name);
      onPress(el, ({ detail }) => seated.get(box)?.act(act, detail === 0));
      return el;
    });
    const edit = button(document, "hne-block-edit", "Edit HTML");
    onPress(edit, () => {
      const drawn = shownIn(view, box);
      if (drawn) showSource(view, drawn.table.from, drawn.table.to - drawn.table.from);
    });
    const line = document.createElement("span");
    line.className = "hne-table-say";
    line.setAttribute("role", "status");
    strip.append(...acts.slice(0, 5), more, ...acts.slice(5), edit, line);
    // the caret stays in its cell while these are pressed
    strip.addEventListener("mousedown", (event) => event.preventDefault());
    onPress(strip, ({ detail, target }) => {
      // a click by a key has no count
      dropRest(view, detail || strip.isConnected ? 0 : AGAIN);
      if (detail === 0 || target === more) strip.scrollIntoView({ block: "nearest" });
    });
    strip.addEventListener("keydown", (event) => {
      const { key } = event;
      if (key === "Escape") event.preventDefault();
      // a letter, or a key that begins one, is typed where the keyboard is by then
      else if (key === " " || !(printed(event) || /^(Dead|Process)$/.test(key))) return;
      leaveStrip(view, box);
    });
    return strip;
  }

  toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    const box = document.createElement("div");
    box.className = "hne-table";
    box.contentEditable = "false";
    const frame = box.appendChild(document.createElement("div"));
    frame.className = "hne-table-frame";
    frame.append(this.table(view));
    box.append(this.strip(view, box));
    this.markLocks(box, view);
    openMore(box, false);
    showActs(box, null);
    keepRoom(view, box);
    frame.addEventListener("mousedown", (event) => press(view, box, event));
    for (const type of ["click", "auxclick"] as const) frame.addEventListener(type, (event) => follow(view, box, event));
    return box;
  }

  private markLocks(box: HTMLElement, view: EditorView): void {
    const { grid, filled } = this;
    const page = view.state.facet(statusCells);
    const locks = grid.cells.map((cell) => lockOf(cell, filled, grid, page !== null));
    box.classList.toggle("hne-table-wordy", filled !== null || locks.some(Boolean));
    for (const [i, el] of cellsOf(box).entries()) {
      const cell = grid.cells[i]!;
      el.classList.toggle("hne-cell-locked", locks[i] === "name" || locks[i] === "heading");
      el.classList.toggle("hne-cell-day", filled !== null && DAY.test(this.content(cell)));
      if (locks[i] !== "choice") buttonIn(el) && fillCell(el, this.content(cell), view);
      // one still typed into is given its button as that ends (cells.ts)
      else if (!el.querySelector(".cm-editor")) drawChoice(view, page!, el, { grid, cell, filled });
    }
    const words = page && filled && filled.status >= 0 ? page.foot(view.state, filled, grid.at.length - 1) : "";
    const foot = box.querySelector(".hne-table-foot") ?? box.insertBefore(document.createElement("p"), box.lastElementChild);
    foot.className = "hne-table-foot";
    foot.textContent = words;
  }

  override updateDOM(box: HTMLElement, view: EditorView, was: TableWidget): boolean {
    if (!(was instanceof TableWidget)) return false;
    const held = seated.get(box)?.cell;
    const place = view.state.field(placeField);
    // rows can move without the frame telling, and the caret's cell with them
    const stayed = !held || place?.grid !== this.grid || cellsOf(box)[place.cell.index] === held;
    if (stayed && frameOf(this.source, this.grid) === frameOf(was.source, was.grid)) this.redraw(box, view, was, held);
    else if (held && place?.grid !== this.grid) return false;
    // the strip stays, and with it the button that a key has pressed
    else if (!held || !this.redrawAround(box, view, held, place!.cell)) box.querySelector("table")!.replaceWith(this.table(view));
    this.markLocks(box, view);
    return true;
  }

  /** Draws the cells that changed, but for the one being typed into. */
  private redraw(box: HTMLElement, view: EditorView, was: TableWidget, held: HTMLElement | undefined): void {
    const cells = cellsOf(box);
    for (const [i, cell] of this.grid.cells.entries()) {
      if (cells[i] !== held && !buttonIn(cells[i]!) && (this.seen !== was.seen || this.content(cell) !== was.content(was.grid.cells[i]!))) fillCell(cells[i]!, this.content(cell), view);
    }
  }

  /** Draws every row and cell afresh around the one being typed into, which never leaves the page, or not where the caret's cell has another tag now. */
  private redrawAround(box: HTMLElement, view: EditorView, held: HTMLElement, { index }: Cell): boolean {
    const fresh = cellsIn(this.table(view))[index]!;
    if (fresh.tagName !== held.tagName) return false;
    graft(held, fresh, box.querySelector("table")!);
    return true;
  }

  /** Where the caret is, so the note scrolls to the cell and not to the table's top. */
  override coordsAt(box: HTMLElement): Rect | null {
    return seated.get(box)?.caret() ?? null;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

/** Swaps everything around a kept element, up to `top`, for what stands around its new self. */
function graft(kept: Element, fresh: Element, top: Element): void {
  for (let old = kept, now = fresh; ; old = old.parentElement!, now = now.parentElement!) {
    for (const { name } of [...old.attributes]) if (name !== "class" && name !== "tabindex") old.removeAttribute(name);
    for (const { name, value } of [...now.attributes]) old.setAttribute(name, value);
    if (old === top) return;
    while (old.previousSibling) old.previousSibling.remove();
    while (old.nextSibling) old.nextSibling.remove();
    const [before, after] = [[] as Node[], [] as Node[]];
    for (let n = now.previousSibling; n; n = n.previousSibling) before.unshift(n);
    for (let n = now.nextSibling; n; n = n.nextSibling) after.push(n);
    old.before(...before);
    old.after(...after);
  }
}

interface Drawn {
  table: Elem;
  grid: Grid;
}

/** The table a box shows, as the note has it now. */
export function shownIn(view: EditorView, box: HTMLElement): Drawn | null {
  const from = view.posAtDOM(box);
  const model = view.state.field(modelField);
  const table = model.blocks.find((b) => b.from === from && b.tag === "table");
  const grid = table && gridOf(model, table);
  return grid ? { table, grid } : null;
}

/** Where a table of the note is on screen, or null while it is scrolled out of what is drawn. */
export const tableBox = (view: EditorView, table: Range): HTMLElement | null =>
  [...view.contentDOM.querySelectorAll<HTMLElement>(".hne-table")].find((box) => view.posAtDOM(box) === table.from) ?? null;

const typingIn = (box: HTMLElement, node: Node): boolean => !!seated.get(box)?.cell.querySelector(".cm-editor")?.contains(node);

/** The caret goes to the start of a cell's words. */
function enter(view: EditorView, { table }: Drawn, cell: Cell): void {
  const from = table.from + cell.from;
  const words = wordsIn(view.state.sliceDoc(from, table.from + cell.to));
  view.dispatch({ selection: { anchor: from + words.from }, effects: enterCell.of(null), userEvent: "select" });
}

/** Gives the keyboard to a button in a cell, and the caret with it where the table is typed in. */
export function toButton(view: EditorView, button: HTMLElement): void {
  const box = button.closest<HTMLElement>(".hne-table")!;
  const drawn = shownIn(view, box);
  const cell = drawn?.grid.cells[cellsOf(box).findIndex((el) => el.contains(button))];
  if (drawn && cell && typedInto(view.state, drawn.table)) enter(view, drawn, cell);
  else button.focus({ preventScroll: true });
}

/** A press puts the caret in the cell where it landed. One on a link waits, and follows it unless it drags. */
function press(view: EditorView, box: HTMLElement, event: MouseEvent): void {
  const target = event.target as Element;
  if (typingIn(box, target) || event.button > 2 || target.closest(`.${CHOOSING}`)) return;
  if (linkAt(target) && event.button < 2) {
    event.preventDefault();
    if (!event.button) onDrag(view, event, () => goTo(view, box, event));
  } else goTo(view, box, event);
}

function goTo(view: EditorView, box: HTMLElement, event: MouseEvent): void {
  const target = event.target as Element;
  const drawn = shownIn(view, box);
  const cell = drawn?.grid.cells[cellsOf(box).findIndex((el) => el.contains(target))];
  if (!drawn || !cell || event.button === 1 || !typedInto(view.state, drawn.table)) return;
  event.preventDefault();
  const open = view.state.field(revealed);
  enter(view, drawn, cell);
  seated.get(box)?.press(event);
  // a table shown as HTML has shut, and moved the text under the pointer
  if (open && !view.state.field(revealed)) dropRest(view);
}

function follow(view: EditorView, box: HTMLElement, event: MouseEvent): void {
  const link = linkAt(event.target);
  if (!link || event.button > 1 || typingIn(box, event.target as Node)) return;
  event.preventDefault();
  const newTab = event.ctrlKey || event.metaKey || event.button === 1;
  if (!newTab && !PHONE) intoLink(view, box, link, event);
  openDrawn(view, link, newTab);
}

/** The caret goes in the cell of a link that was clicked, and there in the link, as it does in the text. */
function intoLink(view: EditorView, box: HTMLElement, link: Element, { clientX: x, clientY: y }: MouseEvent): void {
  const drawn = shownIn(view, box);
  const at = cellsOf(box).findIndex((el) => el.contains(link));
  const cell = drawn?.grid.cells[at];
  if (!drawn || !cell || !typedInto(view.state, drawn.table)) return;
  const nth = [...cellsOf(box)[at]!.querySelectorAll(DRAWN)].indexOf(link);
  enter(view, drawn, cell);
  const typed = cellEditors.get(view);
  const now = typed?.contentDOM.querySelectorAll(DRAWN)[nth];
  if (now) goIn(typed!, now, typed!.posAtCoords({ x, y }, false));
}
