// Templates in the window: "Insert a template", which lists the notes of templates/ (palette/choose.ts),
// and "Start from a template", under the title of a new note with nothing typed in it. What a template
// becomes is template-fill.ts, and where it goes in the note the editor's insertTemplate.
//
// An empty new note that was begun with no name is begun again (new-note.ts), under the template's
// name and the day, for a note is named as it is begun; the template is read first, so that one that
// can't be leaves the note there is. Not one begun with a type: a book waits for its hub. Everywhere
// else the template goes where the caret was when it was picked, however long the read takes: what
// the writer has done since stays theirs (held-place.ts).
//
// One-At-A-Time: while a template is on its way into the note shown, or a note is being begun for one,
// another picked goes nowhere, and the writer is told. One that has failed, or was picked in a note
// the writer has gone from, is in no one's way.
import { key } from '../../librarian/links.ts';
import { noteValues } from '../../librarian/note-values.ts';
import { typedMarks } from '../../librarian/typed-marks.ts';
import { LOCKED } from '../../note-editor/filled.ts';
import { editorAtCaret } from '../../note-editor/cell-state.ts';
import { isLeftOpen, type Refused } from '../../note-editor/insert-template.ts';
import { onPress } from '../../note-editor/press.ts';
import type { HeldPlace, HtmlEditor } from '../../note-editor/index.ts';
import type { NoteChoice } from '../../palette/choose-list.ts';
import type { NamesAnswer, NameRow } from '../names/types.ts';
import { isoDay } from '../pages/file-name.ts';
import { isUnread, titleOf } from '../pages/identity.ts';
import { t, why } from '../say.ts';
import { sayingWhenSlow } from '../slow.ts';
import { ToSay } from './new-note.ts';
import { headingOf, typedOver } from './note-start.ts';
import type { ShownPage, startWikiPane } from './pane.ts';
import { templateFor } from './template-fill.ts';
import { isNowhere } from './typed-ahead.ts';

type Pane = Pick<ReturnType<typeof startWikiPane>, 'letGo' | 'onShown' | 'root' | 'shown' | 'start'>;
interface Notes {
  editor(): HtmlEditor | null;
  say(text: string): void;
  /** The line under the title (note-panel.ts), empty for a note with no file. */
  line: HTMLElement;
}

const FOLDER = 'templates';
const TELL_FOR = 8000;
/** How long a template may take to read before the writer is told that it is on its way. */
const SLOW_MS = 500;
const COMPOSING_MS = 100;

const REFUSED: Record<Refused, () => string> = {
  html: () => t('Show the note\'s live preview first.'),
  reading: () => t('This note is only being read.'),
  composing: () => t('Finish the word you are typing first. Nothing went in.'),
  linking: () => t('Finish the link you are typing first. Nothing went in.'),
  open: () => t('Nothing went in: something in the template has no end, a comment say, and would take in your own words. Mend the template\'s HTML first.'),
  'open-note': () => t('Nothing went in: something in this note has no end, a comment say. Edit HTML is behind the dots.'),
  nothing: () => t('Nothing went in: the template adds nothing here.'),
  name: () => `${t('Nothing went in.')} ${LOCKED.name}`,
  heading: () => `${t('Nothing went in.')} ${LOCKED.heading}`,
  blocks: () => `${t('Nothing went in.')} ${LOCKED.blocks}`,
  choice: () => `${t('Nothing went in.')} ${LOCKED.choice}`,
};

/** Whether the keyboard is in the note or nowhere, and not in another text the writer has gone to. */
const isFree = (at: HtmlEditor) => isNowhere(document.activeElement) || at.view.dom.contains(document.activeElement);

/** A template picked. */
type Picked = Pick<NameRow, 'id' | 'title'>;

let insert = async () => {};
/** "Insert a template", as the command runs it: done once the template is in, or none is to go in. */
export const pickTemplate = (): Promise<void> => insert();

export function startTemplates(neo: NeoApiV7, pane: Pane, { editor, say, line }: Notes) {
  const tell = (text: string) => {
    const app = window as unknown as { toast?(text: string, ms: number): void };
    if (app.toast) app.toast(text, TELL_FOR);
    else say(text);
  };
  const names = async (): Promise<readonly NameRow[]> => ((await neo.invoke('pages.names', {})) as NamesAnswer).rows ?? [];
  /** A template's file; where it can't be read, it fails with all there is to say of that. `slow` is what is said of one that is long on its way. */
  const source = async (row: Picked, slow: () => void): Promise<string> => {
    try {
      const got = (await sayingWhenSlow(neo.invoke('pages.read', { id: row.id }), slow, SLOW_MS)) as { html: string } | null;
      if (!got) throw new Error(t('it is no longer there'));
      return got.html;
    } catch (err) {
      console.warn('hoard: templates:', row.id, err);
      throw new ToSay(t('“{name}” could not be read, so nothing went in: {why}.', { name: row.title, why: why(err) }));
    }
  };
  /** A note with no file, and nothing typed over what it began with. */
  const untouched = (page: ShownPage | null) => !!page?.unmade && !page.unmade.gone && !isUnread(page.id) && !typedOver(page.html, editor()?.getSettled() ?? page.html);

  /** Puts a template's file in the note shown, filled for it, at the place held or where the caret is. Whether it went in. */
  function put(row: Picked, html: string, place?: HeldPlace): boolean {
    const [page, at] = [pane.shown()!, editor()!];
    const { from, to } = place ?? at.view.state.selection.main;
    // a suggestion's signs stay together, as under a paste
    if (typedMarks(at.getDoc()).some((m) => m.start < to && from < m.end)) {
      tell(t('Put the caret outside the suggestion first. Nothing went in.'));
      return false;
    }
    const title = headingOf(at.getDoc()) || page.title;
    const refused = at.insertTemplate(templateFor(html, { from: row.id, to: page.id, title, now: new Date() }), place);
    if (refused) tell(REFUSED[refused]());
    else drop();
    return !refused;
  }

  /** The template on its way, if one is. `still`: it can go in yet. `told`: the writer was told of it, so they are told how it ended. */
  interface Coming { name: string; still(): boolean; told: boolean }
  let coming: Coming | null = null;
  async function oneAtATime(name: string, still: () => boolean, work: (mine: Coming) => Promise<void>) {
    // a note awaited for one that the writer went on from is not to show over the next
    if (coming) pane.letGo();
    const mine: Coming = { name, still, told: false };
    coming = mine;
    try {
      await work(mine);
    } finally {
      if (coming === mine) coming = null;
    }
  }

  const changed = (row: Picked) => t('The note changed, so “{name}” did not go in.', { name: row.title });

  function intoShown(row: Picked, at: HtmlEditor): Promise<void> {
    const place = at.holdPlace();
    // a note shown has an editor of its own; its id is another once it is named
    const still = () => editor() === at && !!pane.shown() && !place.lost;
    return oneAtATime(row.title, still, (mine) => readInto(row, at, place, mine));
  }

  async function readInto(row: Picked, at: HtmlEditor, place: HeldPlace, mine: Coming) {
    const { still } = mine;
    try {
      const html = await source(row, () => {
        // one told of already, as a second was picked, keeps what was said of that
        if (!still() || mine.told) return;
        mine.told = true;
        tell(t('Reading “{name}”… It goes in where you picked it. You can keep typing.', { name: row.title }));
      });
      // a word being composed is let end: the writer went on typing, as they were told they could
      while (still() && place.left && editorAtCaret(at.view).compositionStarted) await new Promise((resolve) => { setTimeout(resolve, COMPOSING_MS); });
      if (!still()) {
        tell(changed(row));
        return;
      }
      if (put(row, html, place) && mine.told) tell(t('“{name}” is in the note.', { name: row.title }));
      if (isFree(at)) at.focus();
    } catch (err) {
      if (!(err instanceof ToSay)) throw err;
      tell(err.message);
    } finally {
      place.release();
    }
  }

  /** The note begun again under the template's name and the day, with the template in it. */
  function beginAs(row: Picked, page: ShownPage, mine: Coming): Promise<void> {
    const day = `${row.title} ${isoDay(new Date())}`;
    return pane.start({
      title: day,
      folder: page.id.slice(0, page.id.lastIndexOf('/')),
      async from() {
        const slow = () => {
          if (mine.told) return;
          mine.told = true;
          tell(t('Reading “{name}”… What you type goes after it.', { name: row.title }));
        };
        const [html, taken] = await Promise.all([source(row, slow), names()]);
        // no note is begun for one that will not go in
        if (isLeftOpen(templateFor(html, { from: row.id, to: page.id, title: day, now: new Date() }))) throw new ToSay(REFUSED.open());
        const used = new Set(taken.filter(({ id }) => !isUnread(id)).flatMap(({ title, aliases }) => [title, ...aliases]).map(key));
        let title = day;
        for (let n = 2; used.has(key(title)); n++) title = `${day} ${n}`;
        return {
          title,
          get unshown() { return mine.told ? changed(row) : undefined; },
          put() {
            if (!untouched(pane.shown())) tell(changed(row));
            else if (put(row, html) && mine.told) tell(t('“{name}” is in the note.', { name: row.title }));
          },
        };
      },
    });
  }

  /** The template picked goes in the note shown, or one is begun for it. */
  function use(row: Picked): Promise<void> | void {
    const [page, at] = [pane.shown(), editor()];
    if (!page || !at) return tell(t('Put the caret in a note first.'));
    if (coming?.still()) {
      coming.told = true;
      return tell(t('“{name}” is still on its way in. Pick again once it is in.', { name: coming.name }));
    }
    if (untouched(page) && !page.unmade!.name && !noteValues(page.html)['type']) {
      const still = () => editor() === at && untouched(pane.shown()) && !at.view.dom.contains(document.activeElement);
      return oneAtATime(row.title, still, (mine) => beginAs(row, page, mine));
    }
    return intoShown(row, at);
  }

  const choice = (): NoteChoice => ({
    name: t('Insert a template'),
    rows: {
      // each folder as it is inside theirs
      read: async () => (await names()).filter(({ id }) => id.startsWith(`${FOLDER}/`)).map((row) => ({ ...row, folder: row.folder.split('/').slice(1).join('/') })),
      reading: t('Reading the templates…'), slow: t('Reading the templates is taking a while.'),
      failed: (reason) => t('The templates did not load: {why}.', { why: reason }),
      waiting: t('The best match goes in as soon as the list is here.'),
    },
    first: null, hub: null, make: { words: t('Make a new template'), place: '' },
    misses: 'nothing',
    words: { none: t('There are no templates yet.'), unmatched: t('No template has those letters. Try fewer.'), enter: t('Insert'), make: t('Make a new template') },
  });
  insert = async () => {
    const chosen = await window.NeoPalette?.chooseNote(choice());
    if (!chosen) return;
    if (chosen.id === null) await pane.start({ folder: FOLDER });
    else await use({ id: chosen.id, title: titleOf(chosen.id) });
  };

  // ---- on an empty new note ----
  let watching: MutationObserver | undefined;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'hoard-template-start';
  button.textContent = t('Start from a template');
  // the caret stays in the note, where the picker puts it back
  button.addEventListener('mousedown', (e) => { e.preventDefault(); });
  onPress(button, () => {
    if (editor()?.getMode() === 'source') {
      tell(t('Show the note\'s live preview first.'));
      return;
    }
    editor()?.focus();
    insert().catch((err: unknown) => {
      console.warn('hoard: templates: one picked did not go in', err);
      tell(t('That did not work: {why}. Try again.', { why: why(err) }));
    });
  });
  function drop() {
    watching?.disconnect();
    button.remove(); // the line keeps its room, so the words being typed do not move
  }
  pane.onShown((page) => {
    drop();
    if (!editor() || !untouched(page)) return;
    line.append(button);
    watching = new MutationObserver(() => { if (!untouched(page)) drop(); });
    watching.observe(pane.root, { subtree: true, childList: true, characterData: true });
  });
}
