// The notes' parts besides the page itself, named here once: the Pages tab (its button, its filter,
// its rows and the field that renames one), the divider beside the page column, and the small menus
// any of them, or the page's toolbar, opened. The keyboard there is not in the book, nor on the
// page, so what acts on the text the writer is in (page-undo.ts) asks this first.

interface MenuItem { label: string; value: string; disabled?: boolean }
// NEO's own small menu (app/core.js), a global of the window: resolves with the value chosen, or null
declare function popMenu(x: number, y: number, items: readonly (MenuItem | '-')[], o?: { from?: Element | null }): Promise<string | null>;

/** The notes' menus, and what each was opened from. */
const menus = new WeakMap<Element, Element | null>();

/** NEO's small menu opened by the notes: while it is up it is one of their parts. */
export function notesMenu(...args: Parameters<typeof popMenu>): Promise<string | null> {
  const chosen = popMenu(...args);
  // drawn at once, straight into the body, and one at a time
  const menu = document.querySelector('.pop-menu');
  if (menu) menus.set(menu, args[3]?.from ?? null);
  return chosen;
}

export interface NotesParts {
  /** Whether any of the parts holds this. */
  holds(node: Element | null): boolean;
  /** Whether the Pages tab does, or the menu of one of its rows. */
  inList(node: Element | null): boolean;
  /**
   * What has the keyboard, if it is in one of the parts; what was pressed there (the list, for
   * anything in the Pages tab), if nothing has had it since, as a row pressed gives the keyboard up (app/startup.js).
   */
  keyboard(): Element | null;
  /** What in them takes typing. */
  fields(): HTMLElement[];
}

/** `at.list` is what the tree of pages stands in, a tab's panel; `at.column` what the page does. Both are read as they are needed. */
export function notesParts(at: { readonly column: HTMLElement; readonly list: HTMLElement }): NotesParts {
  const inList = (node: Element | null): boolean => {
    if (!node) return false;
    const menu = node.closest('.pop-menu');
    if (menu) return inList(menus.get(menu) ?? null);
    const tab = document.getElementById(at.list.getAttribute('aria-labelledby') ?? '');
    return at.list.contains(node) || !!tab?.contains(node);
  };
  // what holds the column holds its divider too
  const beside = (node: Element) => !!at.column.parentElement?.contains(node) && !at.column.contains(node);
  const holds = (node: Element | null) => !!node && (menus.has(node.closest('.pop-menu') ?? node) || inList(node) || beside(node));

  let pressed: Element | null = null;
  window.addEventListener('pointerdown', ({ target }) => {
    // not the row itself, which may be drawn again for the press
    if (target instanceof Element && holds(target)) pressed = inList(target) ? at.list : target;
    else pressed = null;
  }, true);
  window.addEventListener('focusin', (e) => { if (e.target instanceof Element && !holds(e.target)) pressed = null; }, true);
  return {
    holds,
    inList,
    keyboard: () => {
      const has = document.activeElement;
      return has === document.body ? pressed : has && holds(has) ? has : null;
    },
    fields: () => [...at.list.querySelectorAll<HTMLElement>('input, textarea')],
  };
}
