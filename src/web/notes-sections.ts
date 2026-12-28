// The plugin's sections on the Notes screen, which with no book open has no pane beside the writing
// to show them in. The bar at the foot of the list's side chooses what is over it: the list of notes,
// or a section, which is the pane's own element, lent to the screen while it shows. So what a section
// says is the same in both places, and a run that goes on is still told of.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
//   event                      Notes                      a section
//   its own button             no-op                      no-op, but it reads again
//   another button             that section, read again   that one; the first goes back to the pane
//   a note opens from it       the note                   the note; the way back is named for the section
//   All notes, Esc, Back       the list, on the row       the section, on what was pressed
//     in the note
//   Back                       leaves, as before          Notes
//   "Show in the list"         the list, on the row       Notes, on the row
//   a book or the shelf shows  -                          back to the pane; Notes, when the screen returns
//   Go to                      "Go to a note or book" comes up over either (palette/go-to.ts)
// Which one shows is not kept over a reload.
export interface NotesScreen {
  isOpen(): boolean;
  on(name: 'open' | 'close' | 'list', fn: () => void): unknown;
}

export interface Section { id: string; read(): Promise<unknown> }

export function installSections({ notes, sections }: { notes: NotesScreen; sections: Section[] }) {
  const by = (id: string) => document.getElementById(id)!;
  const [view, list, place, foot, back] = [by('notes-view'), by('notes-list'), by('notes-section'), by('notes-tabs'), by('notes-all')];
  const pane = by('side-pane');
  /** The section lent to the screen. */
  let shown: { id: string; element: HTMLElement; next: Node | null } | null = null;
  let left: HTMLElement | null = null;

  function choose(id: string): void {
    const element = shown?.id === id ? shown.element : pane.querySelector<HTMLElement>(`.plugin-side[data-pane="${id}"]`);
    if (id && !element) return; // the plugin is still starting
    if (shown && shown.id !== id) {
      pane.insertBefore(shown.element, shown.next);
      shown = null;
      left = null;
    }
    if (element && !shown) {
      shown = { id, element, next: element.nextSibling };
      place.append(element);
      place.scrollTop = 0;
    }
    list.hidden = !!shown;
    place.hidden = !shown;
    for (const button of foot.querySelectorAll('button')) {
      if (button.dataset.section === id) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    const [notesName, sectionName] = [...back.querySelectorAll<HTMLElement>('[data-back]')];
    notesName.hidden = !!shown;
    sectionName.hidden = !shown;
    sectionName.textContent = shown ? element!.querySelector('.plugin-side-title')!.textContent : '';
    if (shown) sections.find((s) => s.id === id)?.read().catch((err: unknown) => console.error(`${id} did not read`, err));
  }

  // at once, for a phone brings its keyboard up only for a press
  by('notes-go').addEventListener('click', () => { window.NeoPalette?.goTo(); });
  foot.addEventListener('click', ({ target }) => {
    const id = (target as Element).closest('button')?.dataset.section;
    if (id !== undefined && (id || shown)) choose(id);
  });
  place.addEventListener('focusout', ({ target }) => { left = target as HTMLElement; });
  // the way back from the note, whichever way it was taken: the list turned to is out of sight here
  new MutationObserver(() => {
    if (!shown || view.dataset.side !== 'list' || place.contains(document.activeElement)) return;
    (left && place.contains(left) ? left : place).focus({ preventScroll: true });
  }).observe(view, { attributes: true, attributeFilter: ['data-side'] });
  notes.on('list', () => choose(''));
  notes.on('close', () => choose(''));

  return {
    /** Back from a section to the notes; false when none shows. */
    close(): boolean {
      if (!shown || !notes.isOpen()) return false;
      choose('');
      return true;
    },
  };
}
