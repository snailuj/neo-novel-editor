// A new note begun, by whatever way: New note, its command, "Go to a note or book" or a link. The
// page column shows it (start in pane.ts); this holds what is typed until it does (typed-ahead.ts).
//
//   it is on its way, and | the note shows      | it does not open       | 3 s pass
//   the writer waits      | what was typed is   | they are back where    | it is said
//                         |   in it, and the    |   they were, with why  |
//                         |   caret after that  |                        |
//   they went on in       | it is not shown (1) | the same, and nothing  | -
//     another text or note|                     |   moves them           |
//
//   What was typed and is in no note shown goes in a file of its own, and they are told which. One that
//   cannot be made is kept with the other words that have no file (note-edit.ts), and offered there.
//   The same asked for again while the writer waits is the same note.
//   (1) with nothing typed there is none; that is said where they had been told to wait.
import { EditorView } from '@codemirror/view';
import { escapeHtml } from '../../librarian/html-note.ts';
import { parseId } from '../pages/identity.ts';
import { t, why } from '../say.ts';
import { sayingWhenSlow } from '../slow.ts';
import { keptWords } from './note-edit.ts';
import { namedBy, startOf, type Unmade } from './note-start.ts';
import { typeAhead, type Ahead } from './typed-ahead.ts';

/** A note asked for (start in pane.ts). */
export interface Ask { title?: string; folder?: string }

interface Host {
  /** Shows it, its caret in place and without the keyboard; false when the writer has gone elsewhere. It fails where the note does not open. */
  show(ask: Ask, ahead: Ahead): Promise<boolean>;
  /** Gives the note shown the keyboard. */
  focus(): void;
  /** Whether a note goes by this name. */
  taken(title: string): boolean;
  /** There is a new file. */
  made(id: string): void;
  /** The library's name, which words are kept under (vault.ts). */
  vault: string;
  root: HTMLElement;
}

const TELL_FOR = 8000;
/** At the foot of the window, wherever the writer is (app/core.js). */
const tell = (text: string) => { (window as unknown as { toast?(text: string, ms: number): void }).toast?.(text, TELL_FOR); };

/** As if typed there now: a line at each Enter, and a link where one is typed. */
function typeOn(root: HTMLElement, text: string) {
  const editor = text && root.querySelector<HTMLElement>('.hoard-note-editor .cm-editor');
  const view = editor && EditorView.findFromDOM(editor);
  if (!view || view.state.readOnly) return false;
  for (const letter of text) view.dispatch({ ...view.state.replaceSelection(letter), userEvent: 'input.type', scrollIntoView: true });
  return true;
}

/** A note of the words: by the name asked for where that is free, and else by its first line. */
function noteOf(ask: Ask, text: string, taken: Host['taken']) {
  const lines = text.trim().split('\n');
  const asked = ask.title?.trim();
  const heading = asked && !taken(asked) ? asked : lines.shift()!;
  const { html: base } = startOf({}, taken);
  const { title, html } = namedBy(base.replace('<h1></h1>', () => `<h1>${escapeHtml(heading)}</h1>`)
    .replace('<p></p>', () => (lines.length ? lines : ['']).map((line) => `<p>${escapeHtml(line)}</p>`).join('\n')), taken);
  return { id: `${ask.folder ?? 'inbox'}/${title}.html`, title, base, html };
}

export function newNotes(neo: Pick<NeoApiV7, 'invoke'>, host: Host) {
  let now: { ask: Ask; ahead: Ahead; done: Promise<void> } | null = null;

  /** What was typed for a note that did not show, in a file of its own. `reason`: why it did not, where it failed. */
  async function putAside(ask: Ask, text: string, reason: string) {
    const { id, title, base, html } = noteOf(ask, text, host.taken);
    const { tree, path } = parseId(id);
    try {
      await neo.invoke('pages.create', { tree, path, html });
      host.made(id);
      tell(reason ? t('The note did not open: {why}. What you typed is in a new note, “{title}”.', { why: reason, title })
        : t('What you typed is in a new note, “{title}”, in {folder}.', { title, folder: id.split('/').slice(0, -1).join(' / ') }));
    } catch (err) {
      console.warn('hoard: new note: what was typed for one that did not show was not put in a file', err);
      keptWords<{ base: string; typed: string; unmade: Unmade }>('hoard-note-drafts', host.vault).keep(id, { base, typed: html, unmade: { name: '' } });
      tell(t('The new note, “{title}”, was not made: {why}. What you typed is kept, and is offered when NEO next opens.', { title, why: why(err) }));
    }
  }

  async function run(ask: Ask, ahead: Ahead) {
    let toldToWait = false;
    let reason = '';
    try {
      const shown = await sayingWhenSlow(host.show(ask, ahead), () => {
        toldToWait = ahead.waiting();
        if (toldToWait) tell(t('The note is taking a while to show. What you type goes in it.'));
      });
      if (shown) {
        const typed = typeOn(host.root, ahead.text());
        if (ahead.waiting()) host.focus();
        if (typed || !ahead.text()) return;
      }
    } catch (err) {
      console.warn('hoard: new note: it did not open', err);
      reason = why(err);
      if (ahead.waiting()) ahead.back();
    } finally {
      ahead.end();
    }
    if (ahead.text().trim()) await putAside(ask, ahead.text(), reason);
    else if (reason) tell(t('The note did not open: {why}.', { why: reason }));
    else if (toldToWait) tell(t('No new note was started, as you went on in another text.'));
  }

  return (ask: Ask = {}): Promise<void> => {
    if (now?.ahead.waiting() && now.ask.title === ask.title && now.ask.folder === ask.folder) {
      now.ahead.hold();
      return now.done;
    }
    const ahead = typeAhead(ask.title || t('New note'));
    const mine = { ask, ahead, done: run(ask, ahead).finally(() => { if (now === mine) now = null; }) };
    now = mine;
    return mine.done;
  };
}
