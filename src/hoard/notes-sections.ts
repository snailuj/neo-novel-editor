// The plugin's sections on the Notes screen, which with no book open has no pane beside the writing
// to show them in. The bar at the foot of the list's side chooses what is over it: the list of notes,
// or a section, which is the pane's own element, lent to the screen while it shows. So what a section
// says is the same in both places, and a run that goes on is still told of. The desktop's window and
// the page the server sends to a phone both run this.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
//   event                      Notes                      a section
//   its own button             no-op                      no-op, but it reads again
//   another button             that section, read again   that one; the first goes back to the pane
//   Search Library…            Search, with the keyboard  the same: in Search the words are chosen,
//                              in its field and the words to be typed over
//                              chosen in the note in it
//   Run Ripple, or Ripple      Ripple, which says what    the same
//     This Page                it does; the keyboard
//                              stays where it is
//   a note opens from it       the note                   the note, and what was pressed is marked; the
//                                                         section stays, and the way back has its name
//   All notes, Esc, Back       the list, on the row       the section, on what opened the note, or
//     in the note                                         where it was left
//   F6                         to the other side, where   the same
//                              it was left
//   Esc in it                  as the list has it         closes nothing; in Search's field and in
//                                                         Tags' the browser empties it, and what it
//                                                         had found or left out goes or comes
//   Back                       leaves, as before          Notes
//   "Show in the list"         the list, on the row       Notes, on the row
//   a book or the shelf shows  -                          back to the pane; Notes, when the screen returns
//   a tag pressed, in Tags     Search, with that tag in   the same; from Tags, a note beside it
//     (tags/window.ts) or      its field and the notes    stays, and Tags is come back to as it
//     in a note                that have it               was left
//   Go to, on a phone alone    "Go to a note or book" comes up over either (palette/go-to.ts)
// On the shelf Search Library… chooses Notes first, and Run Ripple says what it did in a box of the
// system's. With a book open each command shows its section beside it. Where the note hides the
// list's side, as on a phone, a command turns back to it. Which one shows is not kept over a restart.
// Each choice is undone by another button of the bar, and nothing here waits for an answer.
export interface NotesScreen {
  isOpen(): boolean;
  /** Whether the note hides the list's side. */
  onlyPage(): boolean;
  /** Turns to the list's side and puts the keyboard there. */
  back(): void;
  on(name: 'open' | 'close' | 'list' | 'page', fn: () => void): unknown;
}

export interface Section {
  id: string;
  /** It is come back to where it was scrolled; one that does not starts at its top. */
  keeps?: boolean;
  /** Its button in the bar was pressed. */
  read(): Promise<unknown>;
}

/** The note beside the list. */
export interface NoteShown {
  /** The one last asked for, which may still be opening. */
  asked(): string | null;
  onShown(fn: (page: { id: string } | null) => void): void;
}

export function startSections({ notes, note, sections }: { notes: NotesScreen; note: NoteShown; sections: Section[] }) {
  const by = (id: string) => document.getElementById(id)!;
  const [list, place, bar, pane] = [by('notes-list'), by('notes-section'), by('notes-tabs'), by('side-pane')];
  /** The section lent to the screen. */
  let shown: { id: string; element: HTMLElement; next: Node | null } | null = null;
  /** Where each section was scrolled, told as it goes: once out of sight it can't be asked. */
  const scrolled = new Map<string, number>();
  place.addEventListener('scroll', () => { if (shown) scrolled.set(shown.id, place.scrollTop); });

  // ---- what opened the note shown: marked as the list marks its row, for the eye and for Esc
  let page: string | null = null;
  let pressed: HTMLElement | null = null;
  let opener: { page: string | null; button: HTMLElement } | null = null;
  const opened = () => {
    if (page === null) return null;
    if (opener?.page === page && place.contains(opener.button)) return opener.button;
    // the section was drawn again since, as Ripple's is after each answer
    return [...place.querySelectorAll<HTMLElement>('[data-page]')].find((el) => el.dataset['page'] === page) ?? null;
  };
  const mark = () => {
    const now = opened();
    for (const old of place.querySelectorAll('[aria-current]')) if (old !== now) old.removeAttribute('aria-current');
    now?.setAttribute('aria-current', 'page');
  };
  place.addEventListener('click', ({ target }) => { pressed = (target as Element).closest('button'); }, true);
  place.addEventListener('click', () => { pressed = null; });
  notes.on('page', () => { if (pressed) opener = { page: note.asked(), button: pressed }; });
  note.onShown((now) => { page = now?.id ?? null; mark(); });
  new MutationObserver(mark).observe(place, { childList: true, subtree: true });

  function giveBack(): void {
    if (!shown) return;
    for (const marked of shown.element.querySelectorAll('[aria-current]')) marked.removeAttribute('aria-current');
    pane.insertBefore(shown.element, shown.next);
    shown = null;
  }

  function dress(id: string): void {
    for (const button of bar.querySelectorAll('button')) {
      if (button.dataset['section'] === id) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    // the way back from a note that has the window to itself, which only a phone has
    const names = document.querySelectorAll<HTMLElement>('#notes-all [data-back]');
    names.forEach((name, i) => { name.hidden = (i === 0) === !!shown; });
    if (names[1]) names[1].textContent = shown?.element.querySelector('.plugin-side-title')!.textContent ?? '';
  }

  /** The section, or with '' the list. False while there is no such section. */
  function choose(id: string): boolean {
    if ((shown?.id ?? '') === id) return true;
    const element = id ? pane.querySelector<HTMLElement>(`.plugin-side[data-pane="${id}"]`) : null;
    if (id && !element) return false; // the plugin is still starting
    const had = [list, place].some((side) => side.contains(document.activeElement));
    giveBack();
    if (element) {
      shown = { id, element, next: element.nextSibling };
      place.append(element);
    }
    list.hidden = !!shown;
    place.hidden = !shown;
    // once it is laid out, or there is nothing to scroll
    place.scrollTop = (sections.find((s) => s.id === id)?.keeps && scrolled.get(id)) || 0;
    dress(id);
    mark();
    if (had && notes.isOpen()) notes.back();
    return true;
  }

  // at once, for a phone brings its keyboard up only for a press; the desktop has Ctrl+O and no such button
  document.getElementById('notes-go')?.addEventListener('click', () => { window.NeoPalette?.goTo(); });
  bar.addEventListener('click', ({ target }) => {
    const id = (target as Element).closest('button')?.dataset['section'];
    if (id === undefined || !choose(id)) return;
    sections.find((s) => s.id === id)?.read().catch((err: unknown) => console.error(`${id} did not read`, err));
  });
  notes.on('list', () => { choose(''); });
  notes.on('close', () => { choose(''); });
  bar.hidden = false;

  return {
    /** A section over the list, for whoever fills it; false where the pane beside a book is its place. */
    show(id: string): boolean {
      if (!notes.isOpen() || !sections.some((s) => s.id === id) || !choose(id)) return false;
      if (notes.onlyPage()) notes.back();
      return true;
    },
    /** Back from a section to the notes; false when none shows. */
    close(): boolean {
      if (!shown || !notes.isOpen()) return false;
      return choose('');
    },
  };
}

/** The plugin's API with each side section's show() leading to where the section is: over the list, else its pane. */
export function whereShown<Api extends NeoApiV4>(neo: Api, show: (id: string) => boolean): Api {
  const addPane = (spec: Parameters<Api['addPane']>[0]) => {
    const pane = neo.addPane(spec);
    return { ...pane, show: () => show(spec.id) || pane.show() };
  };
  return { ...neo, addPane };
}
