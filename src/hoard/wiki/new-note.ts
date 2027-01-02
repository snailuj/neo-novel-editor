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
//   Going to another page, by whatever way, is going on elsewhere from the press on (letGo).
//
//   What was typed and is in no note shown goes in a file of its own, and they are told which. One that
//   cannot be made is kept with the other words that have no file (note-edit.ts), and offered there at once.
//   The same asked for again while the writer waits is the same note.
//   (1) with nothing typed there is none; that is said where they had been told to wait.
//
//   One begun from a template (templates.ts) has that read first. Where it does not read, no note is
//   begun, and what is said is why; the rest is as for one that does not open. Told that it is being
//   read, the writer is told how that ended too, wherever they are by then.
import { EditorView } from '@codemirror/view';
import type { Kept, Step } from '../../palette/kept-words.ts';
import { escapeHtml } from '../../librarian/html-note.ts';
import { parseId } from '../pages/identity.ts';
import { t, why } from '../say.ts';
import { sayingWhenSlow } from '../slow.ts';
import { namedBy, startOf, type StartAsk, type Unmade } from './note-start.ts';
import { typeAhead, type Ahead, type Around } from './typed-ahead.ts';

/** A note asked for (start in pane.ts). */
export interface Ask extends StartAsk {
  /** Read before anything is begun: the name the note gets, and what is put in it before what was typed. `unshown`: what is to be said where the writer goes elsewhere before the note shows. */
  from?(): Promise<{ title: string; put(): void; unshown?: string | undefined }>;
}

/** Its message is all there is to say to the writer. */
export class ToSay extends Error {}

interface Host extends Around {
  /** Shows it, its caret in place and without the keyboard, and gives its id; null when the writer has gone elsewhere. It fails where the note does not open. */
  show(ask: StartAsk, ahead: Ahead): Promise<string | null>;
  /** Gives the note shown the keyboard. */
  focus(): void;
  /** Whether a note goes by this name, for one that goes to `to`, a folder with its slash. */
  taken(title: string, to: string): boolean;
  /** There is a new file. */
  made(id: string): void;
  /** Words that have no file kept and offered; whether a restart finds them. */
  keep(id: string, draft: { base: string; typed: string; unmade: Unmade }): boolean;
  root: HTMLElement;
}

const TELL_FOR = 8000;
/** At the foot of the window, wherever the writer is (app/core.js). */
const tell = (text: string) => { (window as unknown as { toast?(text: string, ms: number): void }).toast?.(text, TELL_FOR); };

/** Words with single spaces between are typed at once, for each change draws the note anew; any other sign may make something of what is before it. */
const AT_ONCE = /[\p{L}\p{M}\p{N}]+(?: [\p{L}\p{M}\p{N}]+)*|[\s\S]/gu;

/** As if typed and pasted there now: a line at each Enter, a link where one is typed, and the caret where it was in the field. */
function typeOn(root: HTMLElement, steps: readonly Step[]) {
  const editor = root.querySelector<HTMLElement>('.hoard-note-editor .cm-editor');
  const view = editor && EditorView.findFromDOM(editor);
  if (!view || view.state.readOnly) return false;
  const began = performance.now();
  const chosen: { anchor?: number; head?: number } = {};
  const type = (text: string) => {
    const tr = view.state.update({ ...view.state.replaceSelection(text), userEvent: 'input.type' });
    for (const end of ['anchor', 'head'] as const) if (chosen[end] !== undefined) chosen[end] = tr.changes.mapPos(chosen[end], -1);
    view.dispatch(tr);
  };
  const paste = ({ text, html }: { text: string; html: string }) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    if (html) clipboardData.setData('text/html', html);
    view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  };
  for (const step of steps) {
    if (typeof step === 'string') chosen[step] = view.state.selection.main.head;
    else if ('pasted' in step) paste(step.pasted);
    else for (const [text] of step.typed.matchAll(AT_ONCE)) type(text);
  }
  const { anchor = 0, head = anchor } = chosen;
  if (view.state.selection.main.head !== head || head !== anchor) view.dispatch({ selection: { anchor, head } });
  view.dispatch({ scrollIntoView: true });
  performance.measure('new-note.typed-on', { start: began });
  return true;
}

/** A note of the words: by the name asked for where that is free, and else by its first line. */
function noteOf(ask: StartAsk, text: string, isTaken: Host['taken']) {
  const folder = ask.folder ?? 'inbox';
  const taken = (title: string) => isTaken(title, `${folder}/`);
  const lines = text.trim().split('\n');
  const asked = ask.title?.trim();
  const heading = asked && !taken(asked) ? asked : lines.shift()!;
  const { html: base } = startOf({ type: ask.type }, taken);
  const { title, html } = namedBy(base.replace('<h1></h1>', () => `<h1>${escapeHtml(heading)}</h1>`)
    .replace('<p></p>', () => (lines.length ? lines : ['']).map((line) => `<p>${escapeHtml(line)}</p>`).join('\n')), taken);
  return { id: `${folder}/${title}.html`, title, base, html };
}

export function newNotes(neo: Pick<NeoApiV7, 'invoke'>, host: Host) {
  let now: { ask: Ask; ahead: Ahead; done: Promise<string | null> } | null = null;

  /** What was typed for a note that did not show, in a file of its own. `failure`: why it did not, where it failed. */
  async function putAside(ask: StartAsk, text: string, failure: unknown): Promise<string | null> {
    const { id, title, base, html } = noteOf(ask, text, host.taken);
    const { tree, path } = parseId(id);
    try {
      await neo.invoke('pages.create', { tree, path, html });
      host.made(id);
      const where = t('What you typed is in a new note, “{title}”, in {folder}.', { title, folder: id.split('/').slice(0, -1).join(' / ') });
      if (failure instanceof ToSay) tell(`${failure.message} ${where}`);
      else tell(failure ? t('The note did not open: {why}. What you typed is in a new note, “{title}”.', { why: why(failure), title }) : where);
      return id;
    } catch (err) {
      console.warn('hoard: new note: what was typed for one that did not show was not put in a file', err);
      const isKept = host.keep(id, { base, typed: html, unmade: { name: '' } });
      const lost = isKept ? t('The new note, “{title}”, was not made: {why}. What you typed is kept. Choose Open it, beside your notes, to go on with it.', { title, why: why(err) })
        : t('The new note, “{title}”, was not made: {why}. What you typed is only in this window, so keep it open. Choose Open it, beside your notes, to go on with it.', { title, why: why(err) });
      tell(failure instanceof ToSay ? `${failure.message} ${lost}` : lost);
      return null;
    }
  }

  async function run(ask: Ask, ahead: Ahead): Promise<string | null> {
    let toldToWait = false;
    let failure: unknown = null;
    let first: Awaited<ReturnType<NonNullable<Ask['from']>>> | undefined;
    const show = async () => {
      first = await ask.from?.();
      return host.show(first ? { ...ask, title: first.title } : ask, ahead);
    };
    try {
      const shown = await sayingWhenSlow(show(), () => {
        toldToWait = ahead.waiting();
        if (toldToWait) tell(t('The note is taking a while to show. What you type goes in it.'));
      });
      if (shown) {
        first?.put();
        const typed = !!ahead.text() && typeOn(host.root, ahead.steps());
        if (ahead.waiting()) host.focus();
        if (typed || !ahead.text()) return shown;
      } else if (first?.unshown) failure = new ToSay(first.unshown);
    } catch (err) {
      console.warn('hoard: new note: it did not open', err);
      failure = err;
      if (ahead.waiting()) ahead.back();
    } finally {
      ahead.end();
    }
    if (ahead.text().trim()) return putAside(ask, ahead.text(), failure);
    if (failure) tell(failure instanceof ToSay ? failure.message : t('The note did not open: {why}.', { why: why(failure) }));
    else if (toldToWait) tell(t('No new note was started, as you went on in another text.'));
    return null;
  }

  /** `kept`: what was typed for it already. Gives the id of the note that came of it, or null. */
  const start = (ask: Ask = {}, kept?: Kept): Promise<string | null> => {
    if (!kept?.field.value && now?.ahead.waiting() && now.ask.title === ask.title && now.ask.folder === ask.folder) {
      now.ahead.hold();
      return now.done;
    }
    letGo(true); // one hold on the keyboard at a time, or the earlier takes it back once this ends
    const ahead = typeAhead(ask.title || t('New note'), host, kept);
    const mine = { ask, ahead, done: run(ask, ahead).finally(() => { if (now === mine) now = null; }) };
    now = mine;
    return mine.done;
  };
  /** The writer has gone to another page: the note awaited, if one is, has what they typed till now and no more. `back`: they go to where they were before it. Says whether one was. */
  const letGo = (back = false) => {
    const waited = !!now?.ahead.waiting();
    if (waited && back) now?.ahead.back();
    now?.ahead.end();
    return waited;
  };
  return { start, letGo };
}
