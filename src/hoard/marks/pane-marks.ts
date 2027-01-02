// Marks in the page column: the stored page shown beside the book (wiki/..., lore/...)
// carries its comments and suggestions, drawn on its lines and listed under it, so a page
// looked up can be talked over without leaving the manuscript. They are kept by the page's
// id (marks.* with {page}, in .neo/marks/<tree>/<path>.json). From here the writer comments
// on words selected in the page, replies, resolves and reopens, and on the librarian's
// pages suggests a change, which the librarian reviews as it does in the book
// (review/flow.ts). A change the pane makes is worked out on a copy of the page
// (wiki/edit.ts) and written whole by the main half (pages.edit), only while the file is
// as the pane read it. Typing in the page itself (wiki/pane-edit.ts) is saved through the
// same writer as a patch of blocks, as the writer's, and then handed to the librarian to
// read (saved); on the librarian's pages it opens the suggest composer here.
//
// Suggestions typed in an ordinary HTML note itself are another thing: they are the note's
// text, and have cards of their own above these (typed-cards.ts).
//
// The lines are the pane's own, or an ordinary HTML note's in its editor (wiki/note-edit.ts),
// so the marks are drawn with CSS highlights of the plugin's own (hoard-pane-*), not the
// host's, which mark the open book only. In a note, coming to marked words shows their card,
// and a card's quote goes back to its words. Nothing
// here moves the focus out of the manuscript: only a click or a key in the pane does.
import type { Mark, MarkState } from '../../generated/hoard-marks-v1.js';
import { isHtmlNote } from '../../librarian/html-note.ts';
import type { Settled } from '../../librarian/typed-marks.ts';
import { paragraphHtml } from '../html.ts';
import { parseId, titleOf } from '../pages/identity.ts';
import { claim, submitKey } from '../keys.ts';
import { reviewFlow } from '../review/flow.ts';
import { t, why as reason } from '../say.ts';
import { sayingWhenSlow } from '../slow.ts';
import { editPage, patchBlocks, type NowBlock, type Spot } from '../wiki/edit.ts';
import { noteCommands } from '../wiki/note-commands.ts';
import { startNoteEdit, type NoteMade, type NoteSaved, type NoteView } from '../wiki/note-edit.ts';
import { merge } from '../wiki/note-merge.ts';
import type { Unmade } from '../wiki/note-start.ts';
import type { NotesParts } from '../wiki/notes-parts.ts';
import { lift } from '../wiki/page-undo.ts';
import { startPaneEdit } from '../wiki/pane-edit.ts';
import { whoseIs, type ShownPage, type Whose } from '../wiki/pane.ts';
import type { Listed } from '../wiki/tree.ts';
import type { Place } from '../wiki/places.ts';
import { pointIn, rangeIn } from '../wiki/points.ts';
import { anchorAt, anchorPoint, locate } from './anchor.ts';
import { isSuggestion } from './model.ts';
import { changeNote } from './note-change.ts';
import { noteTexts, readText, spanOf } from './note-places.ts';
import type { Chosen } from './note-words.ts';
import { startPinned } from './pinned.ts';
import { aim, isSwap, pageLetters, swapIn } from './swap.ts';
import { startTypedCards, type TypedChange } from './typed-cards.ts';
import { unsentReplies, unsentWords, type Asking } from './unsent.ts';
import { drawChapter, label, NAMES, orderForList, type Drawn } from './view.ts';

interface Pane {
  readonly place: Place;
  seen(): boolean;
  parts: NotesParts;
  listStatus: HTMLElement;
  root: HTMLDivElement;
  body: HTMLDivElement;
  shown(): ShownPage | null;
  open(id: string): Promise<void>;
  go(target: string, missing: () => void): Promise<void>;
  moves(): number;
  start(ask: { title?: string; folder?: string }): Promise<void>;
  named(from: string, to: string): void;
  filed(id: string, html: string, unmade?: Unmade): void;
  offer(notes: readonly { id: string; words: string; shown: boolean }[]): void;
  alsoOver(rows: HTMLElement): void;
  library(): readonly Listed[];
  noteView(view: NoteView): void;
  head(control: HTMLElement): void;
  reload(): Promise<void>;
  took(html: string): void;
  onShown(fn: (page: ShownPage | null) => void): void;
  beforeLeave(fn: () => Promise<void>): void;
  onRenamed(fn: (from: string, to: string) => void): void;
  held(): Promise<void>;
}
interface Pages { get(target: string): string | undefined }
interface Composing { kind: 'comment' | 'suggestion'; anchor: Omit<Mark['anchor'], 'commit'> }
type Written = { ok: true } | { ok: false; reason: 'missing' | 'stale' | 'owned' | 'held' } | { ok: false; reason: 'refused'; findings: { message: string }[] };
/** A page the writer's own typing changed, for the librarian to read. */
export interface PageSaved { page: string; before: string; after: string }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const button = (className: string, text: string) => {
  const b = el('button', className, text);
  b.type = 'button';
  return b;
};

const when = (at: string) => new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const who = (w: string) => (w === 'librarian' ? 'Librarian' : 'You');
const clip = (text: string, n = 140) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
const SENDING = 'Sending…';
const NOT_YET = () => t('A note takes comments once it is made.');
const oneLine = (text: string) => text.replace(/\r\n|\r|\n/g, ' ');

export function startPaneMarks(neo: NeoApiV9, pane: Pane, o: { vault: string; pages: () => Pages; saved?: (change: PageSaved) => void; typedChanged?: () => void; openTag?: (tag: string) => void }) {
  let page: ShownPage | null = null;
  let marks: Mark[] = [];
  let unreadable = false;
  let drawn: Drawn | null = null;
  let composing: Composing | null = null;
  // the librarian's pages among those shown, read with the page
  let librarians = new Set<string>();
  // whose the page shown is has been read: until it is, typing could be an edit of the
  // librarian's page that should have been a suggestion, so nothing is written
  let ownerKnown = false;
  // a list read that started before the file last answered is dropped
  let generation = 0;
  // what is being sent: the page it is about, which keeps its id through a rename, and its mark if it has one
  const sending = new Set<{ from: ShownPage; mark?: string }>();
  // a card drawn again has its own reply in its box
  const replies = unsentReplies(o.vault);
  // the page whose comments have been read: the cards in the list are its, and until its own have
  // been read nothing says that the page shown has none
  let heard: string | null = null;

  const section = el('div', 'hoard-pane-marks');
  const head = el('div', 'hoard-pane-marks-head');
  const heading = el('h4', 'hoard-pane-marks-title', 'Comments on this page');
  const addButton = button('hoard-pane-add', 'Comment on selection');
  const suggestButton = button('hoard-pane-suggest', 'Suggest change');
  suggestButton.hidden = true;
  head.append(heading, addButton, suggestButton);
  const alert = el('p', 'hoard-alert');
  alert.setAttribute('role', 'alert');
  const status = el('p', 'hoard-status');
  status.setAttribute('role', 'status');
  const composer = el('div', 'sticky hoard-pane-composer');
  const composerQuote = el('div', 's-ch');
  const composerLabel = el('label', 'hoard-label', 'Comment on these words (Ctrl+Enter adds it, Esc cancels)');
  const composerText = el('textarea');
  composerText.id = 'hoard-pane-compose-text';
  composerLabel.htmlFor = composerText.id;
  const composerActions = el('div', 's-actions');
  const composeAdd = button('', 'Add comment');
  const composeCancel = button('', 'Cancel');
  composerActions.append(composeAdd, el('span', 's-sep', '·'), composeCancel);
  composer.append(composerQuote, composerLabel, composerText, composerActions);
  composer.hidden = true;
  const suggester = el('div', 'sticky hoard-pane-composer hoard-pane-suggester');
  const suggesterQuote = el('div', 's-ch');
  const changeLabel = el('label', 'hoard-label', 'Your change (Enter suggests it, Esc cancels)');
  const changeText = el('textarea');
  changeText.id = 'hoard-pane-suggest-text';
  changeText.rows = 2;
  changeLabel.htmlFor = changeText.id;
  const whyLabel = el('label', 'hoard-label', 'Why (optional)');
  const whyText = el('textarea');
  whyText.id = 'hoard-pane-suggest-note';
  whyText.rows = 2;
  whyLabel.htmlFor = whyText.id;
  const suggesterActions = el('div', 's-actions');
  const suggestAdd = button('', 'Suggest');
  const suggestCancel = button('', 'Cancel');
  suggesterActions.append(suggestAdd, el('span', 's-sep', '·'), suggestCancel);
  suggester.append(suggesterQuote, changeLabel, changeText, whyLabel, whyText, suggesterActions);
  suggester.hidden = true;
  const list = el('div', 'hoard-list');
  const empty = el('p', 'stickies-empty hoard-empty', 'No comments on this page. Select some of its words, then choose Comment on selection.');
  const again = button('hoard-again', 'Try again');
  again.hidden = true;
  section.append(head, alert, status, again, composer, suggester, list, empty);
  section.hidden = true;
  pane.root.append(section);

  const lines = () => [...pane.body.querySelectorAll<HTMLElement>(':scope > p')];
  const isNote = () => !!page && isHtmlNote(page.html);
  /** An ordinary HTML note's text as the writer has it now. */
  const noteNow = () => notes.text() ?? page!.html;
  /** The same as its file is to have it, which is what a card is about and a change is made to. */
  const noteSettled = () => notes.settled() ?? page!.html;
  const paragraphs = (note = noteSettled) => (isNote() ? noteTexts(note(), readText) : lines().map((line) => line.textContent ?? ''));
  const lettersNow = (note = noteSettled) => pageLetters(isNote() ? paragraphHtml(note()) : lines().map((line) => line.innerHTML));

  // ---- drawing ---------------------------------------------------------------------
  const paint = () => {
    if (isNote()) {
      const html = noteNow();
      notes.place(NAMES.flatMap((name) => (drawn?.places[name] ?? []).flatMap((p) => {
        const span = spanOf(html, p, readText);
        return span && span.from < span.to ? [{ ...span, name, id: drawn!.whose.get(p)! }] : [];
      })));
      return;
    }
    const all = lines();
    for (const name of NAMES) {
      const key = `hoard-pane-${name}`;
      const ranges = (drawn?.places[name] ?? []).map((p) => (all[p.pIdx] ? rangeIn(all[p.pIdx], p.off, p.len) : null)).filter((r): r is Range => !!r);
      if (ranges.length) CSS.highlights.set(key, new Highlight(...ranges));
      else CSS.highlights.delete(key);
    }
  };

  const card = (mark: Mark, stale: boolean): HTMLDivElement => {
    const root = el('div', 'sticky hoard-mark');
    root.dataset.mark = mark.id;
    // the keyboard's place once a choice has drawn the card again
    root.tabIndex = -1;
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', label(mark));
    const closed = mark.state !== 'open' && mark.state !== 'flagged';
    root.classList.toggle('stale', stale);
    root.classList.toggle('resolved', closed);
    root.classList.toggle('waiting', isSuggestion(mark.kind) && !closed);
    const quoted = `${stale ? 'Not found: ' : ''}${label(mark)}${closed ? ` · ${mark.state}` : mark.state === 'flagged' ? ' · flagged' : ''}`;
    if (isNote() && !stale) {
      const quote = button('s-ch hoard-quote', quoted);
      quote.title = t('Go to these words');
      quote.addEventListener('click', () => { notes.showWords({ mark: mark.id }); });
      root.append(quote);
    } else root.append(el('div', 's-ch hoard-quote', quoted));
    root.append(el('p', 'hoard-note', flow.cardNote(mark, page!.id)));
    const thread = el('div', 'hoard-thread');
    for (const entry of mark.thread) {
      const p = el('p', 'hoard-entry');
      p.append(el('span', 'hoard-who', `${who(entry.who)} · ${when(entry.at)}`), el('span', 'hoard-body', entry.body));
      thread.append(p);
    }
    root.append(thread);
    const reply = el('textarea', 'hoard-reply');
    reply.id = `hoard-pane-reply-${mark.id}`;
    const replyLabel = el('label', 'hoard-label', 'Answer (Ctrl+Enter sends it)');
    replyLabel.htmlFor = reply.id;
    const actions = el('div', 's-actions');
    reply.value = replies.get(mark.id);
    reply.dataset.action = 'reply';
    reply.addEventListener('input', () => replies.keep(mark.id, reply.value));
    const act = (text: string, run?: (from: ShownPage) => Promise<void>) => {
      const b = button('', text);
      b.dataset.action = text;
      b.addEventListener('click', () => { press(mark.id, run); });
      if (actions.childElementCount) actions.append(el('span', 's-sep', '·'));
      actions.append(b);
    };
    act('Reply');
    reply.addEventListener('keydown', (e) => { if (submitKey(e)) { claim(e); press(mark.id); } });
    if (!isSuggestion(mark.kind)) {
      const state = mark.state === 'resolved' ? 'open' : 'resolved';
      act(state === 'open' ? 'Reopen' : 'Resolve', (from) => stateTo(from, mark.id, state));
    }
    for (const action of flow.cardActions(mark, page!.id)) act(action.label, action.run);
    root.append(replyLabel, reply, actions);
    return root;
  };

  const cardOf = (id: string | undefined) => (id ? list.querySelector<HTMLElement>(`[data-mark="${CSS.escape(id)}"]`) : null);

  /** The cards drawn again by `draw`, with the keyboard on the same control as before, or on its card where that has gone. */
  const keepingKeys = (draw: () => void) => {
    const at = document.activeElement;
    const held = at instanceof HTMLElement && list.contains(at) ? at : null;
    const caret = held instanceof HTMLTextAreaElement ? [held.selectionStart, held.selectionEnd] as const : null;
    draw();
    if (!held) return;
    const now = cardOf(held.closest<HTMLElement>('.hoard-mark')?.dataset.mark);
    const to = now?.querySelector<HTMLElement>(`[data-action="${held.dataset.action ?? ''}"]`) ?? now;
    to?.focus({ preventScroll: true });
    if (caret && to instanceof HTMLTextAreaElement) to.setSelectionRange(...caret);
  };

  let shownCards = '';
  // the words of the note the writer is at, if they have a card
  let chosen: Chosen | null = null;
  const scroller = () => pane.root.closest<HTMLElement>('.hoard-col-scroll');
  // both may stand over the text at once, what was said on top of the card
  const pinned = startPinned(scroller, () => {
    // its height, and the room under it (style.css)
    const card = pinned.over();
    section.style.setProperty('--hoard-foot', card ? `${card.offsetHeight + 12}px` : '0px');
    notes.clear();
  });
  const said = startPinned(scroller, () => { notes.clear(); });
  const chosenCard = () => (!chosen ? null : 'mark' in chosen ? cardOf(chosen.mark) : typed.card(chosen.typed));
  /** The card of the words the writer is at, marked and in sight. */
  function showChosen() {
    const at = chosenCard();
    for (const root of section.querySelectorAll('.hoard-mark.active')) {
      root.classList.remove('active');
      root.removeAttribute('aria-current');
    }
    at?.classList.add('active');
    at?.setAttribute('aria-current', 'true');
    pinned.set(at);
  }
  /** Said to a writer who may be far up a long note. */
  function say(line: HTMLElement, text: string) {
    line.textContent = text;
    said.set(text ? line : null);
  }

  // A redraw rebuilds the cards, so it waits while the writer is typing in one, but for what
  // they asked for there, and for another page.
  const render = (asked = false) => {
    // with no page, the words given back of one that has gone are still said
    section.hidden = !page && !alert.textContent;
    head.hidden = !page || !!page.unmade;
    section.classList.toggle('bare', head.hidden);
    if (!page) {
      list.replaceChildren();
      shownCards = '';
      empty.hidden = true;
      return;
    }
    alert.textContent = unreadable ? 'This page\'s comments file could not be read, so it is left untouched. neo-errors.log names the file; fix or remove it, then open the page again.' : alert.textContent;
    addButton.disabled = unreadable;
    if (!asked && heard === page.id && list.contains(document.activeElement) && (document.activeElement as HTMLElement).tagName === 'TEXTAREA') return;
    const d = drawn;
    const ordered = d ? orderForList(marks, d) : marks;
    const cards = ordered.map((m) => card(m, d ? d.stale.includes(m.id) : false));
    const now = cards.map((c) => c.outerHTML).join('');
    // the same cards stay, so that a save made as the writer presses one does not take it away
    if (asked || now !== shownCards) keepingKeys(() => list.replaceChildren(...cards));
    shownCards = now;
    showChosen();
    showSending();
    empty.hidden = ordered.length > 0 || heard !== page.id || unreadable;
  };

  const redraw = (asked = false) => {
    drawn = page ? drawChapter(page.id, marks, { paragraphs: () => paragraphs(noteNow), letters: () => lettersNow(noteNow) }) : null;
    paint();
    render(asked);
  };

  const load = async () => {
    const asked = ++generation;
    if (!page || page.unmade) { marks = []; heard = null; redraw(); return; }
    const forPage = page;
    const wanted = () => page === forPage && asked === generation;
    try {
      const read = await sayingWhenSlow(neo.invoke('marks.list', { page: forPage.id }), () => {
        if (!wanted()) return;
        status.textContent = 'The comments are taking a while to read.';
        again.hidden = false;
      }) as Mark[];
      if (!wanted()) return;
      marks = read;
      unreadable = false;
      heard = forPage.id;
      letGoOfFound();
      if (!again.hidden) alert.textContent = status.textContent = '';
    } catch (err) {
      if (!wanted()) return;
      console.warn('hoard: pane marks: the page\'s comments did not read', err);
      marks = [];
      unreadable = true;
      status.textContent = '';
    }
    again.hidden = !unreadable;
    redraw();
  };
  again.addEventListener('click', () => { load(); });

  /** Words sent as NEO closed go from their boxes where the page's file has them. */
  function letGoOfFound() {
    if (page && !isSending(page.id) && unsent.found(page.id, marks)) stopComposing();
    for (const mark of marks) if (!isSending(mark.id)) replies.found(mark);
  }

  // ---- what a card's controls do ---------------------------------------------------
  /** The page's marks as the file now holds them, once it has answered. */
  function took(forPage: string, answer: { marks: Mark[] }, done: string) {
    if (page?.id !== forPage) return;
    generation++;
    marks = answer.marks;
    alert.textContent = '';
    status.textContent = done;
  }

  /** The reply in a card's box sent, if there is one; what is typed meanwhile stays there. */
  async function sendReply(from: ShownPage, id: string) {
    const typed = replies.get(id);
    const body = typed.trim();
    if (!body) return;
    replies.sending(id, typed, marks.find((m) => m.id === id)?.thread ?? []);
    let answer: { marks: Mark[] };
    try {
      answer = await neo.invoke('marks.reply', { page: from.id, markId: id, body }) as typeof answer;
    } catch (err) {
      replies.unsent(id);
      throw err;
    }
    replies.sent(id, typed);
    took(from.id, answer, 'Reply added.');
  }

  /** `from`: the page the mark is on, which may have been left or renamed while its answer was sent. */
  async function stateTo(from: ShownPage, id: string, state: MarkState) {
    try {
      // a rename or move under way gives the page its new id first
      await pane.held();
      const answer = await neo.invoke('marks.state', { page: from.id, markId: id, state }) as { marks: Mark[] };
      took(from.id, answer, 'Done.');
    } catch (err) {
      failed(from, 'It was not changed', reason(err), 'The list now shows the page\'s comments as the file holds them.');
      await load();
    }
  }

  /** Said of something about `from` that did not go through: with `here` on that page, by its name on another. */
  function failed(from: ShownPage, what: string, why: string, here: string) {
    failure = page?.id === from.id ? `${what}: ${why}. ${here}` : `${what} on “${from.title}”: ${why}. Open that page to try again.`;
    say(alert, failure);
  }
  // what failed last, as it was said, which is no longer so once it is sent again and goes through
  let failure = '';

  // One thing at a time from each card, and from the box of each page, whatever page is shown meanwhile:
  // until its answer comes it is not sent again, and the buttons beside it say so.
  async function once(shown: ShownPage, run: (from: ShownPage) => Promise<void>, mark?: string): Promise<boolean> {
    if (isSending(mark ?? shown.id)) return false;
    // its own copy, which onRenamed keeps up with the page's id
    const at = { from: { ...shown }, mark };
    sending.add(at);
    showSending();
    try {
      await run(at.from);
    } finally {
      sending.delete(at);
      showSending();
    }
    return true;
  }
  /** `key`: a mark's id, or a page's for what a box about the page holds. */
  const isSending = (key: string) => [...sending].some(({ from, mark }) => (mark ?? from.id) === key);
  function showSending() {
    const mark = (b: HTMLElement, on: boolean, text: string) => {
      b.setAttribute('aria-disabled', String(on));
      if (b.textContent !== text) b.textContent = text;
    };
    const boxed = !!page && isSending(page.id);
    mark(composeAdd, boxed, boxed ? SENDING : 'Add comment');
    mark(suggestAdd, boxed, boxed ? SENDING : 'Suggest');
    for (const root of list.querySelectorAll<HTMLElement>('.hoard-mark')) {
      const id = root.dataset.mark!;
      const on = isSending(id);
      for (const b of root.querySelectorAll<HTMLElement>('button[data-action]')) mark(b, on, on && b.dataset.action === 'Reply' && replies.get(id).trim() ? SENDING : b.dataset.action!);
    }
  }

  // A control of a card. The reply in the card's box goes first, and while it cannot be saved it
  // stays there and nothing else is done.
  async function press(id: string, run?: (from: ShownPage) => Promise<void>) {
    if (!page) return;
    const over = pinned.over()?.dataset.mark === id;
    const done = await once(page, async (from) => {
      let sent = false;
      try {
        await sendReply(from, id);
        sent = true;
        await run?.(from);
      } catch (err) {
        failed(from, sent ? 'It was not changed' : 'Your reply was not saved', reason(err), sent ? 'Try again.' : `It is still in its box${run ? ', and nothing else was done' : ''}; try again.`);
        await load();
      }
    }, id);
    if (!done) return;
    redraw(true);
    const at = document.activeElement;
    if (!at || !list.contains(at)) return;
    // done with, the card is back in the list, and the writer in the text they chose it from
    if (over && !pinned.over()) notes.focus();
    else at.scrollIntoView({ block: 'nearest' });
  }

  // ---- changing the page -----------------------------------------------------------
  // Each answer of pages.edit that is not a write, in words the writer can act on.
  const REFUSED: Record<string, string> = {
    missing: 'the page is no longer there; it may have been moved or removed outside NEO',
    stale: 'the page had changed since the pane showed it, so it is shown again as it is now',
    owned: 'the page is not the librarian\'s, so only you can change it',
    held: 'the library is busy with another change; try again in a moment',
    words: 'the words had changed',
  };
  const refusal = (written: Exclude<Written, { ok: true }>) => (written.reason === 'refused'
    ? `the library check refused it: ${written.findings.map((f) => f.message).join(' ')}`
    : REFUSED[written.reason] ?? written.reason);

  // Why the pane cannot write the shown page now, or null.
  const cannotWrite = (): string | null => {
    if (!page) return 'no page is shown';
    if (page.unmade) return 'this note has no file';
    if (!ownerKnown) return 'whose page it is is still being read; try again in a moment';
    return null;
  };

  const edit = (id: string, before: string, after: string, as: 'librarian' | 'author') => neo.invoke('pages.edit', { page: id, before, after, as }) as Promise<Written>;

  const UNSAVED = 'what you typed in this note is not saved yet, and it goes first';

  // The page written with one change, as whose it is; resolves with why not, or null. `at` is asked
  // for once what was typed is saved, for that may have moved it.
  const write = (id: string, at: () => Spot | null, expected: string, text: string, as: 'librarian' | 'author') => rewrite(id, (html) => {
    const spot = at();
    return spot && editPage(html, spot, expected, text);
  }, as);
  async function rewrite(id: string, change: (html: string) => string | null, as: 'librarian' | 'author'): Promise<string | null> {
    // what is being typed in a note goes first, so the change is made to the note as it stands
    await notes.flush();
    if (notes.unsaved(id)) return UNSAVED;
    const why = cannotWrite();
    if (why) return why;
    const shown = page!;
    if (shown.id !== id) return 'another page is shown';
    const after = change(shown.html);
    if (after === null) return REFUSED.words;
    const written = await edit(id, shown.html, after, as);
    if (written.ok || written.reason === 'stale') await pane.reload();
    if (written.ok) {
      if (as === 'author') o.saved?.({ page: id, before: shown.html, after });
      return null;
    }
    return refusal(written);
  }

  // The writer's typing saved as a patch of blocks (patchBlocks), without drawing the page
  // again under the caret: the page's HTML as the pane knows it takes the change. When
  // another device changed the page meanwhile, the patch is made again on the page as it
  // is now, if the blocks the writer touched still read as they did, and the page is shown
  // again once the round of saves is done (settle). A change from elsewhere is never
  // written over.
  let readAgain = false;
  // The page as its lines show it: a save that takes in a change made elsewhere puts it in
  // the page's HTML, and the lines are without it until the page is shown again.
  let inLines = '';
  async function saveBlocks(id: string, now: NowBlock[]): Promise<string | null> {
    const why = cannotWrite();
    if (why) return why;
    const shown = page!;
    if (shown.id !== id) return 'another page is shown';
    let before = shown.html;
    const mine = patchBlocks(inLines, now);
    if (mine === null) return 'the page\'s paragraphs could not be told apart in its file, so the pane does not write it';
    const CHANGED = 'a paragraph you changed was changed elsewhere meanwhile, so the page is shown as it is now';
    let after = patchBlocks(before, now, inLines);
    if (after === null) return CHANGED;
    let written = await edit(id, before, after, 'author');
    if (!written.ok && written.reason === 'stale') {
      readAgain = true;
      const fresh = await neo.invoke('pages.read', { id }) as { html: string } | null;
      if (!fresh) return REFUSED.missing;
      after = patchBlocks(fresh.html, now, inLines);
      if (after === null) return CHANGED;
      before = fresh.html;
      written = await edit(id, before, after, 'author');
    }
    if (!written.ok) return refusal(written);
    if (page === shown) {
      shown.html = after;
      inLines = mine;
    }
    o.saved?.({ page: id, before, after });
    return null;
  }

  // What the writer typed in an ordinary HTML note, saved whole while the file is as it was
  // read; one changed elsewhere meanwhile takes both changes, or is handed back to choose.
  async function saveNote(id: string, before: string, after: string): Promise<NoteSaved> {
    let from = before;
    let to = after;
    let written = await edit(id, from, to, 'author');
    if (!written.ok && written.reason === 'stale') {
      const fresh = await neo.invoke('pages.read', { id }) as { html: string } | null;
      if (!fresh) return { gone: true };
      const both = merge(before, after, fresh.html);
      if (both === null) return { conflict: fresh.html };
      from = fresh.html;
      to = both;
      written = from === to ? { ok: true } : await edit(id, from, to, 'author');
    }
    if (!written.ok) return written.reason === 'missing' ? { gone: true } : { why: refusal(written) };
    wrote(id, from, to);
    return { html: to };
  }

  // The first save of a note that had no file. One that is there already holds these words, sent
  // before with no answer, or somebody else's, which nothing writes over.
  async function createNote(id: string, html: string): Promise<NoteMade> {
    const { tree, path } = parseId(id);
    try {
      await neo.invoke('pages.create', { tree, path, html });
    } catch (err) {
      const there = await neo.invoke('pages.read', { id }).catch(() => null) as { html: string } | null;
      if (there && there.html !== html) return { found: there.html };
      if (!there) {
        const why = reason(err);
        console.warn('hoard: pane marks: a note was not made', id, err);
        return { why: /the server does not serve it$/.test(why) ? t('the server does not share the {folder} folder', { folder: tree }) : why };
      }
    }
    o.saved?.({ page: id, before: '', after: html });
    return { html };
  }

  // The note shown has a file now, or has one no longer: its comments are read, or are gone from the page.
  function filed(id: string, html: string, unmade?: Unmade) {
    if (page?.id !== id || !page.unmade === !unmade) return;
    page = { ...page, html, unmade };
    inLines = html;
    pane.filed(id, html, unmade);
    redraw();
    if (!unmade) owners(page, whoseIs(neo, id));
    load();
  }

  // The note's file has just gone from one text to the other, as the writer's.
  function wrote(id: string, from: string, to: string) {
    if (page?.id === id && page.html !== to) {
      page.html = to;
      inLines = to;
      pane.took(to);
      typed.draw();
    }
    if (from !== to) o.saved?.({ page: id, before: from, after: to });
  }

  // A suggestion typed in an ordinary HTML note settled or put back, as the writer's.
  async function changeTyped(id: string, change: (html: string) => Settled): Promise<TypedChange> {
    // what was typed a moment before goes first, so the change is made to the note as it stands
    await notes.flush();
    const why = cannotWrite() ?? (page!.id === id ? null : 'another page is shown') ?? (notes.unsaved(id) ? UNSAVED : null);
    if (why) return { why, moved: false };
    const done = await changeNote<Written>({
      read: async () => (await neo.invoke('pages.read', { id }) as { html: string } | null)?.html ?? null,
      write: (before, after) => edit(id, before, after, 'author'),
    }, page!.html, change);
    if ('to' in done) {
      wrote(id, done.from, done.to);
      if (page?.id === id) notes.took(done.to);
    }
    if (!('unwritten' in done)) return done;
    const { moved, unwritten } = done;
    if (!unwritten || unwritten.ok) return { moved, why: REFUSED.missing! };
    return { moved, why: unwritten.reason === 'stale' ? 'the note was being changed somewhere else at the same time' : refusal(unwritten) };
  }

  const typed = startTypedCards(neo, pane, {
    page: () => page,
    change: changeTyped,
    showWords: (typed) => { notes.showWords({ typed }); },
    isOver: (root) => !!root && pinned.over() === root,
    goOn: (line) => {
      notes.focus();
      pinned.set(line);
    },
    changed: () => o.typedChanged?.(),
  });
  section.prepend(typed.element);

  const flow = reviewFlow(neo, o.pages, {
    bookId: () => null,
    target: (key) => ({ page: key }),
    paragraphs: (id) => (page?.id === id ? paragraphs() : null),
    marksOf: (id) => (page?.id === id ? marks : []),
    isLibrarians: (id) => librarians.has(id),
    applyAsLibrarian: (id, at, expected, text) => write(id, () => at, expected, text, 'librarian'),
    stands: (id, mark) => {
      if (page?.id !== id) return null;
      if (isSwap(mark)) return aim(lettersNow(), mark)?.how ?? null;
      return locate(paragraphs(), mark.anchor) ? 'same' : null;
    },
    standsOn: (id) => id,
    saved: () => notes.flush(),
    addsAt: 'at the end of the page',
    applyAsWriter: async (id, mark) => {
      if (isSwap(mark)) return rewrite(id, (html) => swapIn(html, mark), 'author');
      return write(id, () => locate(paragraphs(), mark.anchor), mark.anchor.exact, mark.proposed ?? '', 'author');
    },
    add: async (id, mark) => (isSwap(mark) ? rewrite(id, (html) => swapIn(html, mark, true), 'author') : REFUSED.words!),
    fresh: load,
    settle: (id, answer) => {
      if (page?.id !== id) return;
      generation++;
      marks = answer.marks;
      redraw();
    },
    tell: (text) => { status.textContent = text; },
    warn: (text) => { alert.textContent = text; },
    relist: () => { load(); },
  });

  // ---- commenting on and suggesting for a selection ---------------------------------
  const unsent = unsentWords(o.vault, [composerText, changeText, whyText], () => (page && composing
    ? { page: page.id, ...composing, quote: (composing.kind === 'comment' ? composerQuote : suggesterQuote).textContent ?? '' }
    : null));
  // What is half written about the page shown, back in its box
  const pickUp = () => {
    const waiting = page ? unsent.pickUp(page.id) : null;
    if (!waiting) return;
    composing = { kind: waiting.kind, anchor: waiting.anchor };
    const mine = waiting.kind === 'comment';
    (mine ? composerQuote : suggesterQuote).textContent = waiting.quote;
    (mine ? composer : suggester).hidden = false;
  };
  // Cancelled, so nothing waits for that page
  const doneComposing = (about: string | undefined) => {
    if (about) unsent.drop(about);
    if (page?.id === about) stopComposing();
  };
  const stopComposing = () => {
    composing = null;
    composer.hidden = true;
    composerText.value = '';
    suggester.hidden = true;
    changeText.value = '';
    whyText.value = '';
    // the engine could bring these words back in whatever is written in the boxes next
    for (const box of [composer, suggester]) {
      const at = document.activeElement;
      if (at instanceof HTMLElement && box.contains(at)) at.blur();
      lift(box);
    }
  };

  // The selection in the page, as one paragraph's span, or why there is none.
  function selected(): Spot | string {
    const inNote = isNote() ? notes.selected() : null;
    if (inNote === 'several') return 'Select words within one paragraph of the page.';
    if (inNote === 'none') return 'Select some words in the page above first.';
    if (inNote) return inNote;
    const sel = getSelection();
    const all = lines();
    const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    const start = range ? pointIn(all, range.startContainer, range.startOffset) : null;
    const end = range ? pointIn(all, range.endContainer, range.endOffset) : null;
    if (!start || !end) return 'Select some words in the page above first.';
    if (start.pIdx !== end.pIdx) return 'Select words within one paragraph of the page.';
    return { pIdx: start.pIdx, off: start.off, len: end.off - start.off };
  }

  function suggestChange(typed?: string) {
    if (!page) return;
    if (composing) { (composing.kind === 'comment' ? composerText : changeText).focus(); return; }
    if (!librarians.has(page.id)) {
      alert.textContent = 'This page is yours, so there is nobody to review a suggestion.';
      return;
    }
    const why = cannotWrite();
    if (why) { alert.textContent = `A change cannot be suggested here: ${why}.`; return; }
    const span = selected();
    if (typeof span === 'string') { alert.textContent = `${span} Then choose Suggest change.`; return; }
    const { commit: _c, ...anchor } = span.len > 0 ? anchorAt(paragraphs(), span) : anchorPoint(paragraphs(), span);
    composing = { kind: 'suggestion', anchor };
    suggesterQuote.textContent = anchor.exact
      ? `Change “${clip(anchor.exact)}”`
      : `Add words at “…${clip(anchor.prefix.split('\n').pop() ?? '', 40)}”`;
    changeText.value = typed ?? anchor.exact;
    suggester.hidden = false;
    alert.textContent = '';
    changeText.focus();
    changeText.setSelectionRange(changeText.value.length, changeText.value.length);
  }

  async function submitSuggestion() {
    if (!composing || composing.kind !== 'suggestion' || !page) return;
    const { anchor } = composing;
    const proposed = oneLine(changeText.value);
    const body = whyText.value.trim() || undefined;
    const kind = anchor.exact === '' ? 'insertion' : proposed === '' ? 'deletion' : 'substitution';
    if (kind === 'insertion' && proposed === '') { status.textContent = 'Type the words to add, or Esc to cancel.'; return; }
    if (proposed === anchor.exact) { status.textContent = 'That is what the page already says. Change it, or Esc to cancel.'; return; }
    await sendNew({ kind, ...(kind === 'deletion' ? {} : { proposed }), ...(body ? { body } : {}) });
  }

  function commentOnSelection() {
    if (!page) return;
    if (page.unmade) { status.textContent = NOT_YET(); return; }
    if (composing) { (composing.kind === 'comment' ? composerText : changeText).focus(); return; }
    const span = selected();
    if (typeof span === 'string' && span.includes('one paragraph')) {
      alert.textContent = `A comment lies inside one paragraph. ${span}`;
      return;
    }
    if (typeof span === 'string' || !span.len) {
      alert.textContent = 'Select some words in the page above, then choose Comment on selection.';
      return;
    }
    const { commit: _c, ...anchor } = anchorAt(paragraphs(), span);
    composing = { kind: 'comment', anchor };
    composerQuote.textContent = `On “${clip(anchor.exact)}”`;
    composer.hidden = false;
    alert.textContent = '';
    composerText.focus();
  }

  async function submit() {
    const body = composerText.value.trim();
    if (composing?.kind === 'comment' && body) await sendNew({ kind: 'comment', body });
  }

  // What is in the page's box sent. By the page's id: a writer who left and came back meanwhile has
  // the same page, shown anew, and its box, which holds it until the answer comes.
  async function sendNew(request: Asking) {
    if (!page || !composing) return;
    const { anchor } = composing;
    await once(page, async (from) => {
      const typed = unsent.keep();
      // with its marks not read yet, one just like it could be an old one
      if (heard === from.id) unsent.sending(from.id, request, typed, marks);
      const isComment = request.kind === 'comment';
      let answer: { id: string; marks: Mark[] };
      try {
        answer = await neo.invoke('marks.add', { page: from.id, ...request, anchor }) as typeof answer;
      } catch (err) {
        unsent.unsent(from.id);
        failed(from, `Your ${isComment ? 'comment' : 'suggestion'} was not saved`, reason(err), composing?.anchor === anchor ? `It is still in the box; ${isComment ? 'add' : 'suggest'} it again.` : 'Try again.');
        return;
      }
      if (unsent.sent(from.id, anchor, typed)) stopComposing();
      if (isComment) status.textContent = 'Comment added.';
      if (page?.id !== from.id) return;
      if (alert.textContent === failure) alert.textContent = '';
      generation++;
      marks = answer.marks;
      redraw();
      if (!isComment) await flow.review(from.id, answer.id);
    });
  }

  // keep the page's selection when the button is pressed
  addButton.addEventListener('mousedown', (e) => e.preventDefault());
  addButton.addEventListener('click', commentOnSelection);
  composeAdd.addEventListener('click', () => { submit(); });
  composeCancel.addEventListener('click', () => { doneComposing(page?.id); });
  composerText.addEventListener('keydown', (e) => { if (submitKey(e)) { claim(e); submit(); } });
  suggestButton.addEventListener('mousedown', (e) => e.preventDefault());
  suggestButton.addEventListener('click', () => suggestChange());
  suggestAdd.addEventListener('click', () => { submitSuggestion(); });
  suggestCancel.addEventListener('click', () => { doneComposing(page?.id); });
  for (const box of [changeText, whyText]) {
    box.addEventListener('keydown', (e) => {
      // Enter sends from the words, Ctrl+Enter from the note
      if (e.key === 'Enter' && (box === changeText ? !e.shiftKey : submitKey(e))) { claim(e); submitSuggestion(); }
    });
  }
  // An Esc in the page column puts the writer back on the book's caret once the plugin has
  // had it (the column's own listener); seen here first, from the window, it also stops
  // composing, and NEO still goes back to the book
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing && composing && e.target instanceof Node && (composer.contains(e.target) || suggester.contains(e.target))) doneComposing(page?.id);
  }, true);

  // A failure leaves the page the writer's, which nothing changes.
  function ownedBy(id: string, whose: Whose) {
    librarians = new Set('librarian' in whose && whose.librarian ? [id] : []);
    ownerKnown = true;
  }

  // What is offered on the page, by whose it is.
  function drawOwner(id: string, whose: Whose) {
    if ('why' in whose) alert.textContent = `Whose page this is could not be read: ${whose.why}. It is treated as yours; open it again to read it again.`;
    suggestButton.hidden = !librarians.has(id);
    render();
  }

  // Whose the page is, for one that was drawn before that was known.
  async function owners(forPage: ShownPage, asking: Promise<Whose>) {
    const whose = await asking;
    if (page !== forPage) return;
    ownedBy(forPage.id, whose);
    editing.refresh();
    notes.refresh();
    drawOwner(forPage.id, whose);
  }

  const warn = (text: string) => { alert.textContent = text; };
  const unwarn = (text: string) => { if (alert.textContent === text) warn(''); };
  const editing = startPaneEdit(neo, pane, {
    page: () => page,
    cannotWrite,
    isLibrarians: (id) => librarians.has(id),
    suggest: (typed) => suggestChange(typed),
    inLines: () => inLines,
    saveBlocks,
    keepTyped: (id, lines, refused) => notes.keepTyped(id, lines, refused),
    redraw: () => redraw(),
    settle: async (lines) => {
      notes.saved(lines);
      if (readAgain) {
        readAgain = false;
        await pane.reload();
      } else {
        redraw();
      }
    },
    reload: () => pane.reload(),
    tell: (text) => { status.textContent = text; },
    warn, unwarn,
    status,
  });

  const notes = startNoteEdit(neo, pane, {
    vault: o.vault,
    openTag: o.openTag,
    page: () => page,
    isLibrarians: (id) => librarians.has(id),
    ownerAwaited: () => !ownerKnown && page?.whose instanceof Promise,
    save: saveNote,
    create: createNote,
    filed,
    changed: () => { if (isNote()) redraw(); },
    chose: (at) => {
      chosen = at;
      showChosen();
    },
    toCard: () => {
      const at = pinned.over() ?? chosenCard();
      const to = at?.matches('.hoard-mark') ? at : at?.querySelector('button');
      to?.focus();
      return !!to;
    },
    covered: () => (said.over() ?? pinned.over())?.getBoundingClientRect().top ?? null,
    tell: (text) => { say(status, text); },
    warn: (text) => { say(alert, text); },
  });

  window.NeoPalette?.add(noteCommands({
    editor: notes.editor, setRaw: notes.setRaw, properties: notes.properties,
    comment: { blocked: () => (page?.unmade ? NOT_YET() : page && addButton.checkVisibility() ? null : t('Open a note first.')), run: commentOnSelection },
    suggest: { blocked: () => (page && suggestButton.checkVisibility() ? null : t('Open one of the librarian\'s pages first.')), run: () => { suggestChange(); } },
  }), { 'plugin:hoard.toggle-comments': 'CmdOrCtrl+Shift+M' });

  // The tree renamed or moved a page: the one shown keeps its marks and typing under its new id.
  pane.onRenamed((from, to) => {
    if (librarians.delete(from)) librarians.add(to);
    editing.renamed(from, to);
    notes.renamed(from, to);
    typed.renamed(from, to);
    unsent.renamed(from, to);
    for (const at of sending) if (at.from.id === from) at.from.id = to;
    if (page?.id === from) Object.assign(page, { id: to, title: titleOf(to) });
  });

  pane.onShown((shown) => {
    const samePage = !!shown && page?.id === shown.id;
    page = shown;
    inLines = shown?.html ?? '';
    readAgain = false;
    if (!samePage) {
      ownerKnown = false;
      // the last page's cards are not drawn under this one while its own are read
      heard = null;
      marks = [];
      unreadable = false;
      again.hidden = true;
      drawn = null;
      // the last page's warning goes before this one gives its own
      alert.textContent = '';
      // now, for a box typed in keeps its card from any later drawing of its own page
      render();
    }
    const whose = shown?.whose;
    const awaited = whose instanceof Promise;
    // before the page is drawn, for the line above its text says whose it is
    if (whose && !awaited) ownedBy(shown!.id, whose);
    editing.shown();
    notes.shown();
    typed.shown();
    // the same page drawn again leaves what the writer is typing about it in its box
    if (!samePage) {
      stopComposing();
      pickUp();
      showSending();
    }
    // a page shown again after a change keeps what the writer was just told
    if (!samePage) {
      status.textContent = '';
    }
    // drawn again while the answer is awaited, it is still whose it was
    suggestButton.hidden = !(awaited && ownerKnown && librarians.has(shown!.id));
    if (awaited) owners(shown!, whose);
    else if (whose) drawOwner(shown!.id, whose);
    load();
  });

  return {
    commentOnSelection,
    suggestChange,
    /** The page's HTML with one change made, as the pane makes it (wiki/edit.ts). */
    editPage,
    /** What was typed in the page, saved now. */
    flush: async () => { await editing.flush(); await notes.flush(); },
    /** Whether a note has words that are still not in its file after a flush. */
    unsaved: (id: string) => notes.unsaved(id),
    /** The phone's page has lost its server, or has it again (src/web/bridge.ts). */
    offline: notes.offline,
    stored: notes.stored,
    /** What changes above a note's text, with the text left where it is while it is typed in. */
    still: notes.still,
    /** The editor of the note shown; null while none is, or while the page shown is one of NEO's own. */
    editor: notes.editor,
    reload: load,
    /** A note opened with the focus on the first suggestion typed in it. */
    openSuggestions: typed.openAt,
    /** For tests and the console. */
    state: () => structuredClone({ page: page && { id: page.id }, marks, stale: drawn?.stale ?? [], editing: editing.state(), note: notes.state(), typed: typed.state() }),
  };
}
