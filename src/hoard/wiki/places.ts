// The two places the one page and the one tree of pages stand, one at a time: beside the book
// being written (the page column and the left pane's Pages tab), and on the Notes screen, which
// shows with no book open (the host's notes(), notes-screen.js). pane.ts moves the same elements
// between them, so a note is read, edited, saved and marked by the same code in both, and there is
// never a second editor on one file. Each place has its own trail of pages and its own place on the
// page, so a book opened does not carry a note along and closing it brings the note back.
import { t } from '../say.ts';
import { FRONT } from './front.ts';
import { PageHistory } from './history.ts';

export interface Place {
  /** Holds the page, and the keyboard after a click on one of the page's buttons. */
  readonly page: HTMLElement;
  /** Whether the page's side is in view. */
  shows(): boolean;
  /** Holds the tree. */
  readonly list: HTMLElement;
  /** The side of the window the tree is on, as far as it is the notes'. */
  readonly side: HTMLElement;
  /** Brings the page into view. */
  openPage(): void;
  /** Brings the tree into view. */
  openList(): void;
  /** Takes the page out of view; null where it stays. */
  readonly closePage: (() => void) | null;
  readonly trail: PageHistory;
  /** How far down its page the writer was when it last left. */
  scroll: number;
  /** What this place calls things. */
  readonly words: {
    /** With no page picked; the Notes screen has its front page then (front.ts). */
    empty: string;
    /** With none to pick. */
    none: string;
    actions: string;
    inList: string;
    /** Where a change made in the list was made (page-undo.ts). */
    inTheList: string;
    showInList(name: string): string;
    unread(why: string): string;
  };
}

export function besideBook(column: NeoColumn, tab: NeoPaneV5): Place {
  return {
    page: column.element,
    shows: () => column.isOpen(),
    list: tab.element,
    side: tab.element,
    openPage: () => { column.open(); },
    openList: () => { tab.show(); },
    closePage: () => { column.close(); },
    trail: new PageHistory(),
    scroll: 0,
    words: {
      empty: t('No page open. Pick one under Pages in the left pane, or Ctrl+click a [[link]] in your writing.'),
      none: t('No pages yet. Pages are files in your library’s folders, such as inbox, wiki and sources. Choose New note to start one in the inbox.'),
      actions: t('Rename, move or show in Pages'),
      inList: t('Show in Pages'),
      inTheList: 'in the Pages tab.',
      showInList: (name) => t('Show {name} in Pages', { name }),
      unread: (why) => t('The pages could not be read: {why}.', { why }),
    },
  };
}

export function onNotesScreen(notes: NeoNotesScreen): Place {
  const trail = new PageHistory();
  trail.visit(FRONT);
  return {
    page: notes.page,
    shows: () => notes.isOpen(),
    list: notes.list,
    side: notes.list.parentElement!,
    openPage: () => { notes.showPage(); },
    openList: () => { notes.showList(); },
    closePage: null,
    trail,
    scroll: 0,
    words: {
      empty: '',
      none: t('No notes yet. Notes live in your vault’s inbox, lore, projects, sources and writing folders. Choose New note to make one.'),
      actions: t('Rename, move or show in the list'),
      inList: t('Show in the list'),
      inTheList: 'in the list.',
      showInList: (name) => t('Show {name} in the list', { name }),
      unread: (why) => t('Your notes could not be read: {why}.', { why }),
    },
  };
}
