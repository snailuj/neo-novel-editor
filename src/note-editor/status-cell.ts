// The draft status in a row of a table the librarian fills in (filled.ts). It is chosen and not
// typed: the cell holds a button, and what stands on that and what a press does are the page's,
// which knows the note the row is about. Without a page that gives one, the cell is typed into.

import { Facet, type EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { Filled } from './filled.ts';
import type { Cell, Grid } from './grid.ts';
import { onPress, printed } from './press.ts';

export interface StatusLook {
  /** The note's page, '' for a row that leads to none. */
  id: string;
  /** What the button is called when it is read out: whose status, and which. */
  label: string;
  /** What to say of a status that is not on the list, '' for one that is. */
  odd: string;
  /** Why it cannot be changed, '' where it can. */
  fixed: string;
}

export interface StatusCells {
  /** `name` is what stands in the row's cell of page names, `words` the status. */
  look(name: string, words: string): StatusLook;
  /** The button was pressed. */
  press(view: EditorView, button: HTMLElement): void;
  /** What to say under a table with this many rows, '' for nothing. */
  foot(state: EditorState, filled: Filled, rows: number): string;
}

export const statusCells = Facet.define<StatusCells, StatusCells | null>({ combine: (pages) => pages[0] ?? null });

/** On whatever the page puts in a table to choose in, which is no row or cell of it and keeps the keyboard. */
export const CHOOSING = "hne-choosing";

/** Where a cell stands: in which table, and what fills that in. */
export interface Stands {
  grid: Grid;
  cell: Cell;
  filled: Filled | null;
}

export function lookOf(page: StatusCells, { grid, cell, filled }: Stands): StatusLook {
  const named = grid.cells[grid.at[cell.row]![filled!.page]!]!;
  return page.look(grid.source.slice(named.from, named.to), cell.text.trim());
}

export const buttonIn = (cell: Element): HTMLElement | null => cell.querySelector<HTMLElement>(":scope > .hne-choice");

function newButton(view: EditorView, cell: Element): HTMLElement {
  const { ownerDocument: document } = cell;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "hne-choice";
  button.append(...["hne-choice-words", "hne-choice-odd", "hne-choice-sign"].map((name) => {
    const part = document.createElement("span");
    part.className = name;
    return part;
  }));
  button.lastElementChild!.setAttribute("aria-hidden", "true");
  onPress(button, () => view.state.facet(statusCells)?.press(view, button));
  cell.replaceChildren(button);
  return button;
}

/** Draws a status cell. Its button stays the one it is, and the keyboard with it, as what it says changes. */
export function drawChoice(view: EditorView, page: StatusCells, el: HTMLElement, at: Stands): void {
  const { id, label, odd, fixed } = lookOf(page, at);
  const button = buttonIn(el) ?? newButton(view, el);
  const parts = [at.cell.text.trim(), odd && ` ${odd}`, fixed ? "" : "\u25be"];
  parts.forEach((words, i) => { if (button.children[i]!.textContent !== words) button.children[i]!.textContent = words; });
  button.dataset["page"] = id;
  button.title = fixed;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-disabled", String(!!fixed));
  // in a note that is typed in, the caret goes from cell to cell and takes the keyboard with it
  button.tabIndex = view.state.readOnly ? 0 : -1;
  if (fixed) button.removeAttribute("aria-haspopup");
  else button.setAttribute("aria-haspopup", "listbox");
  if (!button.hasAttribute("aria-expanded")) button.setAttribute("aria-expanded", "false");
}

/**
 * Whether a key is the button's and not the table's. The browser makes a press of Enter and Space, but for
 * one held down. A letter does nothing: the keyboard can be here as a writer goes on with a sentence, and
 * that is not to be a status.
 */
export function takesKey(event: KeyboardEvent): boolean {
  const target = event.target as Element;
  if (target.closest(`.${CHOOSING}`)) return true;
  const button = target.closest<HTMLElement>(".hne-choice");
  if (!button) return false;
  const presses = event.key === " " || (event.key === "Enter" && !event.ctrlKey && !event.metaKey);
  if (presses ? event.repeat : printed(event)) event.preventDefault();
  return presses || printed(event);
}
