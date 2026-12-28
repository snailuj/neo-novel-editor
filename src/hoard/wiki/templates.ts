// Templates in the window: "Insert a template", which lists the notes of templates/ (palette/choose.ts),
// and "Start from a template", under the title of a new note with nothing typed in it. What a template
// becomes is template-fill.ts, and where it goes in the note the editor's insertTemplate.
//
// An empty new note that was begun with no name is begun again (new-note.ts), under the template's
// name and the day, for a note is named as it is begun; the template is read first, so that one that
// can't be leaves the note there is. Everywhere else the template goes where the caret is.
import { key } from '../../librarian/links.ts';
import { typedMarks } from '../../librarian/typed-marks.ts';
import { LOCKED } from '../../note-editor/filled.ts';
import { isLeftOpen, type Refused } from '../../note-editor/insert-template.ts';
import { onPress } from '../../note-editor/press.ts';
import type { HtmlEditor } from '../../note-editor/index.ts';
import type { Choosing } from '../../palette/choose.ts';
import type { NamesAnswer, NameRow } from '../names/types.ts';
import { isoDay } from '../pages/file-name.ts';
import { isUnread } from '../pages/identity.ts';
import { t, why } from '../say.ts';
import { ToSay } from './new-note.ts';
import { headingOf, typedOver } from './note-start.ts';
import type { ShownPage, startWikiPane } from './pane.ts';
import { templateFor } from './template-fill.ts';

type Pane = Pick<ReturnType<typeof startWikiPane>, 'onShown' | 'root' | 'shown' | 'start'>;
interface Notes {
  editor(): HtmlEditor | null;
  say(text: string): void;
  /** The line under the title (note-panel.ts), empty for a note with no file. */
  line: HTMLElement;
}

const FOLDER = 'templates';
const TELL_FOR = 8000;

const REFUSED: Record<Refused, () => string> = {
  html: () => t('Show the note\'s live preview first.'),
  reading: () => t('This note is only being read.'),
  composing: () => t('Finish the word you are typing first. Nothing went in.'),
  open: () => t('Nothing went in: something in the template has no end, a comment say, and would take in your own words. Mend the template\'s HTML first.'),
  'open-note': () => t('Nothing went in: something in this note has no end, a comment say. Edit HTML is behind the dots.'),
  nothing: () => t('Nothing went in: the template adds nothing here.'),
  name: () => `${t('Nothing went in.')} ${LOCKED.name}`,
  heading: () => `${t('Nothing went in.')} ${LOCKED.heading}`,
  blocks: () => `${t('Nothing went in.')} ${LOCKED.blocks}`,
};

let insert = () => {};
/** "Insert a template", as the command runs it. */
export const pickTemplate = () => { insert(); };

export function startTemplates(neo: NeoApiV7, pane: Pane, { editor, say, line }: Notes) {
  const tell = (text: string) => {
    const app = window as unknown as { toast?(text: string, ms: number): void };
    if (app.toast) app.toast(text, TELL_FOR);
    else say(text);
  };
  const names = async (): Promise<readonly NameRow[]> => ((await neo.invoke('pages.names', {})) as NamesAnswer).rows ?? [];
  /** A template's file; where it can't be read, it fails with all there is to say of that. */
  const source = async (row: NameRow): Promise<string> => {
    try {
      const got = (await neo.invoke('pages.read', { id: row.id })) as { html: string } | null;
      if (!got) throw new Error(t('it is no longer there'));
      return got.html;
    } catch (err) {
      console.warn('hoard: templates:', row.id, err);
      throw new ToSay(t('“{name}” could not be read, so nothing went in: {why}.', { name: row.title, why: why(err) }));
    }
  };
  /** A note with no file, and nothing typed over what it began with. */
  const untouched = (page: ShownPage | null) => !!page?.unmade && !page.unmade.gone && !isUnread(page.id) && !typedOver(page.html, editor()?.getSettled() ?? page.html);

  /** Puts a template's file in the note shown, filled for it. */
  function put(row: NameRow, html: string) {
    const [page, at] = [pane.shown()!, editor()!];
    const { from, to } = at.view.state.selection.main;
    // a suggestion's signs stay together, as under a paste
    if (typedMarks(at.getDoc()).some((m) => m.start < to && from < m.end)) {
      tell(t('Put the caret outside the suggestion first. Nothing went in.'));
      return;
    }
    const refused = at.insertTemplate(templateFor(html, { from: row.id, to: page.id, title: headingOf(at.getDoc()) || page.title, now: new Date() }));
    if (refused) tell(REFUSED[refused]());
    else drop();
  }

  async function intoShown(row: NameRow, page: ShownPage, at: HtmlEditor) {
    let html: string;
    try {
      html = await source(row);
    } catch (err) {
      tell((err as ToSay).message);
      return;
    }
    if (editor() !== at || pane.shown()?.id !== page.id) {
      tell(t('The note changed, so “{name}” did not go in.', { name: row.title }));
      return;
    }
    put(row, html);
    at.focus();
  }

  /** The note begun again under the template's name and the day, with the template in it. */
  function beginAs(row: NameRow, page: ShownPage): Promise<void> {
    const day = `${row.title} ${isoDay(new Date())}`;
    return pane.start({
      title: day,
      folder: page.id.slice(0, page.id.lastIndexOf('/')),
      async from() {
        const [html, taken] = await Promise.all([source(row), names()]);
        // no note is begun for one that will not go in
        if (isLeftOpen(templateFor(html, { from: row.id, to: page.id, title: day, now: new Date() }))) throw new ToSay(REFUSED.open());
        const used = new Set(taken.filter(({ id }) => !isUnread(id)).flatMap(({ title, aliases }) => [title, ...aliases]).map(key));
        let title = day;
        for (let n = 2; used.has(key(title)); n++) title = `${day} ${n}`;
        return {
          title,
          put() {
            if (untouched(pane.shown())) put(row, html);
            else tell(t('The note changed, so “{name}” did not go in.', { name: row.title }));
          },
        };
      },
    });
  }

  const choosing = (): Choosing => ({
    id: 'templates', box: 'template-choose', name: t('Insert a template'),
    words: {
      reading: t('Reading the templates…'), slow: t('Reading the templates is taking a while.'),
      failed: (reason) => t('The templates did not load: {why}.', { why: reason }),
      none: t('There are no templates yet.'), unmatched: t('No template has those letters. Try fewer.'),
      waiting: t('The best match goes in as soon as the list is here.'), enter: t('Insert'),
    },
    read: async () => (await names()).filter(({ id }) => id.startsWith(`${FOLDER}/`)),
    place: ({ folder }) => folder.split('/').slice(1).join(' / '),
    pick(row) {
      const [page, at] = [pane.shown(), editor()];
      if (!page || !at) return tell(t('Put the caret in a note first.'));
      if (untouched(page) && !page.unmade!.name) return beginAs(row, page);
      return intoShown(row, page, at);
    },
    last: {
      words: t('Make a new template'),
      run: () => pane.start({ folder: FOLDER }),
    },
  });
  insert = () => { window.NeoPalette?.choose(choosing()); };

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
    insert();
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
