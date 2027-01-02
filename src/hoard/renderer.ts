// hoard's window half. When it activates it pings the main half through neo.invoke, the
// health check that both halves are up: a wrong answer, or none, rejects activate, and
// the host logs it and takes the plugin away. Only once the check has passed does it
// offer window.hoard.ping, the same check for a test or the console.
//
// For the library's history it tells the main half when the caret moves into another
// chapter and when a book closes, so each asks for a commit once the last save lands,
// and it runs Keep Library History from the Plugins menu.
//
// The writer's comments are drawn on the page and listed in a Comments section beside
// the manuscript (marks/window.ts), which needs API 3's side sections, where a suggestion's
// card has Accept and Reject (review/chapters.ts). The wiki
// (wiki/window.ts) imports pages and follows links into API 7's page column, which shows
// stored pages, listed on a Pages tab of the left pane. The column edits the stored page
// shown in place (wiki/pane-edit.ts) and carries the page's marks (marks/pane-marks.ts). Search (search/window.ts) looks through every book and the wiki
// from a Search section beside the book. The librarian reads each chapter the writer
// leaves and comments on the wiki pages its new words name (companion/window.ts). Ripple
// (ripple/window.ts) lists what waits for its judge, the judge's proposals to rule on and
// the notes that have suggestions typed in them, whose cards are in the column
// (marks/typed-cards.ts). With no book open, the same list and page fill the Notes screen
// (wiki/places.ts), and the Tags, Search and Ripple sections stand over that list, one at a time
// (notes-sections.ts). A page of the writer's own can be turned into a book (book/window.ts), which
// needs API 8. A book has a hub, the note that keeps its facts (book/hub-row.ts), which needs API 9.
import { dropRest } from '../note-editor/press.ts';
import { chooseHub } from './book/choose-hub.ts';
import { startHubRow } from './book/hub-row.ts';
import { startMadeLine } from './book/made.ts';
import { startBookWindow } from './book/window.ts';
import { startCompanion } from './companion/window.ts';
import { startPaneMarks } from './marks/pane-marks.ts';
import { startMarks } from './marks/window.ts';
import { startSections, whereShown, type NotesScreen } from './notes-sections.ts';
import { reviewChapters } from './review/chapters.ts';
import { startRipple } from './ripple/window.ts';
import { startSearch } from './search/window.ts';
import { startTags } from './tags/window.ts';
import { startGoTo } from './wiki/go-to.ts';
import { startTemplates } from './wiki/templates.ts';
import { startNotePanel } from './wiki/note-panel.ts';
import type { Listed } from './wiki/tree.ts';
import { startWiki } from './wiki/window.ts';

NeoPlugins.register({
  id: 'hoard',
  apiVersion: 9,
  async activate(neo) {
    const ping = (payload: unknown) => neo.invoke('ping', payload);
    const sent = { n: 1 };
    const answer = await ping(sent);
    if (JSON.stringify(answer) !== JSON.stringify(sent)) {
      throw new Error(`hoard's main half answered ping ${JSON.stringify(sent)} with ${JSON.stringify(answer)}`);
    }

    // words not saved yet are kept under the library's name (vault.ts); without it they are still kept
    const vault = await neo.invoke('vault').catch((err: unknown) => {
      console.warn('hoard: the library\'s name on this computer did not read', err);
      return 'unnamed';
    }) as string;

    let chapter: string | null = null;
    const checkpoint = async (reason: 'chapter-switch' | 'book-close') => { await neo.invoke('git.checkpoint', { reason }); };
    neo.on('selection', ({ place }) => {
      if (!place) return;
      const was = chapter;
      chapter = place.chId;
      if (was && was !== place.chId) return checkpoint('chapter-switch');
    });
    neo.on('book-open', () => { chapter = null; });
    neo.on('book-close', () => {
      chapter = null;
      return checkpoint('book-close');
    });
    neo.addCommand('keep-history', async () => { await neo.invoke('git.keep-history'); });
    neo.addCommand('check-findings', async () => { await neo.invoke('git.findings'); });

    const blame = (bookId: string, chId: string) => neo.invoke('git.blame', { bookId, chId });
    const gitStatus = () => neo.invoke('git.status');
    const marks = startMarks(neo, { follow: (target) => { wiki.follow(target); } });
    reviewChapters(neo, marks);
    const wiki = startWiki(neo, vault);
    // with no book open their place is over the list of notes, where the bar at its foot leads too
    const inSections = whereShown(neo, (id) => sections.show(id));
    const search = startSearch(inSections, { open: (id, at) => wiki.pane.open(id, at) });
    // pressed in the list of tags, which has no place beside a book, or among a note's properties
    const openTag = (value: string) => {
      search.openFilter({ property: 'tags', value });
      dropRest({ dom: document.body }); // Enter held would go on in Search's field, and open the first note found
    };
    const tags = startTags(neo, { open: openTag });
    const companion = startCompanion(neo, { marks, pages: () => neo.invoke('pages.list') as Promise<Listed[]> });
    const paneMarks = startPaneMarks(neo, wiki.pane, {
      vault,
      pages: wiki.links,
      saved: (change) => {
        panel.saved(change.page);
        tags.saved();
        return companion.pageSaved(change, () => { paneMarks.reload(); });
      },
      typedChanged: () => { ripple.drawNotes(); },
      openTag,
    });
    // after the page's own editing, so that a note shown has its editor by the time it is told of
    const panel = startNotePanel(neo, wiki.pane, { editor: paneMarks.editor });
    const ripple = startRipple(inSections, { currentPage: () => wiki.pane.currentPage(), openNote: (id) => paneMarks.openSuggestions(id) });
    startGoTo(neo, wiki.pane);
    startTemplates(neo, wiki.pane, { editor: paneMarks.editor, say: wiki.say, line: panel.line });
    const sections = startSections({
      notes: (window as unknown as { NeoNotes: NotesScreen }).NeoNotes,
      note: { asked: () => wiki.pane.place.trail.current, onShown: wiki.pane.onShown },
      sections: [
        { id: 'tags', keeps: true, read: tags.read },
        // on a phone the field brings the keyboard up over the results that are there
        { id: 'search', read: async () => {
          if (!search.field.value || matchMedia('(pointer: fine)').matches) { search.field.focus(); search.field.select(); }
          await search.run();
        } },
        { id: 'ripple', read: () => ripple.draw() },
      ],
    });
    const line = startMadeLine(neo, wiki.pane, wiki.say);
    const book = startBookWindow(neo, { pane: wiki.pane, typed: paneMarks, say: wiki.say, madeFrom: line.madeFrom, made: () => line.ask() });
    const hub = startHubRow(neo, { pane: wiki.pane, choose: chooseHub(neo, wiki.pane) });
    Object.defineProperty(window, 'hoard', { value: Object.freeze({ ping, blame, gitStatus, marks, wiki, paneMarks, search, companion, ripple, sections, book, hub, panel }) });
  },
});
