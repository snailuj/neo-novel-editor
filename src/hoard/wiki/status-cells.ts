// The draft status of a piece, changed from its row in a table the librarian fills in. The piece's
// own note is where the status is kept, so that is written first, and the row, with the day beside
// it and the table's stamp, only once the note has it (librarian/tables/follow.ts). The row's cell
// is a button (note-editor/status-cell.ts); the box and the tray it opens are choice-tray.ts's,
// the same ones a property opens.
//
//   a row is       | press, Enter, | a letter   | a word picked, | Esc     | Ctrl+Z          | the note changes
//                  | Space         |            | Enter or Tab   |         |                 | elsewhere
//   at rest        | opened        | nothing    | -              | NEO's   | the hub's       | shown at the next run
//                  |               |            |                |         |                 | of the librarian
//   open           | -             | typed      | saved, closed  | dropped | the box's, or   | -
//                  |               |            |                |         | the hub's       |
//   being saved    | opens once    | nothing    | -              | NEO's   | taken back once | words merged; a status
//                  | that is done  |            |                |         | it is saved     | wins, and is said
//                  | (1)           |            |                |         |                 |
//   not saved      | opened; why   | nothing    | -              | NEO's   | the hub's       | found as the window
//                  | is said again |            |                |         |                 | is come back to, or
//                  | if no word is |            |                |         |                 | by Try again: its row
//                  | picked        |            |                |         |                 | shows that, and is said
//   not saved, and | its hub is not in sight: said over the list, with Try again and a way to     | the same, over the
//   the hub left   | let it go, and by the table once the hub is back (status-wishes.ts)          | list
//   changed        | opened        | nothing    | -              | NEO's   | taken back      | stays, as an undo says
//   being taken    | opens once    | nothing    | -              | NEO's   | nothing more    | the same
//   back           | that is done  |            |                |         |                 |
//                  | (1)           |            |                |         |                 |
//   no web page    | why is said   | nothing    | -              | NEO's   | the hub's       | -
//
//   (1) for a writer who waits. One who has pressed anything since has gone on, and it stays shut.
//
// Rules:
// - Note-First: the row never says what the note's file does not. A write that fails leaves both
//   as they were, and says why with a way to try again;
// - Both-Or-Neither: a change is one step of the hub's history. Undone or redone, that step waits
//   while the note is written, and is taken only once it is;
// - Theirs-Stays: a status changed somewhere else since is not written over, by a change or by an
//   undo; the row then shows it. So a word picked in a row that was behind its note is not written:
//   it was picked over a status the note no longer has;
// - One-Button-One-Change: Undo and Try again by a table do to the one change they are shown for
//   what they say, in its note and its row, whatever was typed or picked since. The hub's history
//   goes a step only where that change is the next one in it (`release`), and Undo is not shown for
//   a word the note had already;
// - Writer-Stays-Put: what is done later moves neither the keyboard nor the caret. Undo and Try again
//   go with what they are said in, so a press on one takes the keyboard to its row there and then
//   (`acting`); a step the history takes once it is written leaves the caret in place (held-undo.ts);
//   and a box opens later only for a writer who has stayed (stayed.ts);
// - Unsaved-Words-Go-First: words typed in the piece that its file does not have are saved before;
// - Said-Where-It-Was-Done: what came of it stands by the table, and is heard;
// - Said-Until-Settled: a change or an undo that failed is said until its note has a status that settles
//   it, or the writer picks again or lets it go, wherever they are meanwhile. Asked for again with the
//   hub not shown, the note is written, and then the row in the hub's file, or by the librarian's next run.
import { invertedEffects, isolateHistory } from '@codemirror/commands';
import { StateEffect, Transaction, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView, runScopeHandlers, type ViewUpdate } from '@codemirror/view';
import { isHtmlNote, noteHref, noteProperties, pathFrom } from '../../librarian/html-note.ts';
import { headOf, moveProperty, propertyTag, type PropertyChange } from '../../librarian/note-props.ts';
import { DEFAULT_SCHEME } from '../../librarian/scheme.ts';
import { followNote } from '../../librarian/tables/follow.ts';
import { valueText } from '../../librarian/tables/render.ts';
import type { Filled } from '../../note-editor/filled.ts';
import { holdsUndo, type Held } from '../../note-editor/held-undo.ts';
import type { NoteHost } from '../../note-editor/host.ts';
import type { HtmlEditor } from '../../note-editor/index.ts';
import { applyChanges, differences, type Change } from '../../note-editor/patch.ts';
import { dropRest } from '../../note-editor/press.ts';
import { trusted } from '../../note-editor/state.ts';
import { CHOOSING, statusCells, type StatusLook } from '../../note-editor/status-cell.ts';
import { toButton } from '../../note-editor/table-widget.ts';
import type { KnownProperties } from '../names/types.ts';
import { isUnread, titleOf } from '../pages/identity.ts';
import { t, why } from '../say.ts';
import { pressOn, stayed } from '../stayed.ts';
import { button, drawTray, el, enterTray, light, trayFor, walks, whenLeft, type Tray } from './choice-tray.ts';
import type { NoteSaved } from './note-edit.ts';
import { today } from './note-properties.ts';
import { asksUndo, noteHistory } from './page-undo.ts';
import { edited, labelOf, offersFor, offList, own, rowsOf, settled, withField, type Row } from './property-rows.ts';
import { startWishes, type LineHow, type Spot, type Wish, type WishesOptions } from './status-wishes.ts';

export interface StatusCellsOptions {
  /** The editor's box, which the tables are in. */
  box: HTMLElement;
  /** The id of the note shown, also while its editor is being made. */
  from(): string | null;
  /** The note in the editor, or null; `waits` while the writer is to choose which text of it to keep. */
  note(): { id: string; editor: HtmlEditor; waits: boolean } | null;
  host: Pick<NoteHost, 'noteAt' | 'noteNamed'>;
  /** What the library's notes may carry, as last read, and the asking for it again. */
  known(): KnownProperties | null;
  load(): void;
  /** What a note's file holds, or null for one that is not there. */
  read(id: string): Promise<string | null>;
  save(id: string, before: string, after: string): Promise<NoteSaved>;
  /** Puts what was typed in a note, and is not in its file yet, there first. Why that could not be, or null. */
  settle(id: string): Promise<string | null>;
  /** Where the statuses not written yet are kept past a restart. */
  wishes: WishesOptions['store'];
  still(draw: () => void): void;
  tell(text: string): void;
}

const STATUS = 'draft_status';
/** How long a save may take before it is said that it goes on. */
const SLOW = 1000;
/** How soon Enter pressed again is still the press on a button that has gone, in milliseconds. */
const TWICE = 500;

/** One change of a piece's status, as the hub's history keeps it. */
interface Step { n: number; id: string; title: string; change: PropertyChange }
const stepped = StateEffect.define<Step>();
const stepIn = (tr: Transaction): Step | null => tr.effects.find((e) => e.is(stepped))?.value as Step ?? null;
/** The step that takes this one back. */
const reversed = (step: Step): Step => ({ ...step, change: { key: STATUS, from: step.change.to, to: step.change.from } });
const goesBack = (tr: Transaction) => tr.isUserEvent('undo') || tr.isUserEvent('redo');

const turned = invertedEffects.of((tr) => tr.effects.flatMap((e) => (e.is(stepped) ? [stepped.of(reversed(e.value))] : [])));

/** The row whose status is being chosen. `left`: the writer has pressed elsewhere, and it closes as they let go. */
interface Open extends Spot { tray: Tray; cell: HTMLElement; row: HTMLElement; left: boolean }

/** What is said by a table of one piece. */
interface Line { at: Spot; element: HTMLElement; undo: boolean }

/** What became of a write: the note's texts on both sides of it, or why it was not made and, where another's status stands in the way, the note with that. */
type Written = { before: string; after: string; now: string } | { why: string; theirs?: string; gone?: boolean };

/** Words put in the rows of a note by its history or beside it. The caret stays in its cell, which the editor would have to look for again. */
function put({ state }: EditorView, changes: readonly Change[], step: Step | null): TransactionSpec {
  const set = state.changes([...changes]);
  const { anchor, head } = state.selection.main;
  return {
    changes: set, selection: { anchor: set.mapPos(anchor, -1), head: set.mapPos(head, -1) }, effects: step ? [stepped.of(step)] : [],
    annotations: [trusted.of(true), step ? isolateHistory.of('full') : Transaction.addToHistory.of(false)],
  };
}

/** A reason as the end of a sentence that has its own full stop. The library check writes whole sentences. */
const unstopped = (reason: string) => reason.replace(/\.$/, '');

const statusOf = (html: string) => valueText(noteProperties(html)[STATUS]);
/** As a cell shows it. */
const oneLine = (words: string) => words.replace(/\s+/g, ' ').trim();
const MARKDOWN = /\.md$/i;

/** What a table says of itself: which notes it is filled in from. `held` is what the note it stands in says of itself, for `self`; one that says nothing of it takes none. */
export function footWords({ where }: Pick<Filled, 'where'>, rows: number, held: Record<string, unknown>, lang?: string): string {
  const nameOf = (key: string) => labelOf(key).toLowerCase();
  const waits = Object.keys(where).find((key) => where[key] === 'self' && !valueText(held[key]));
  if (waits && !rows) return t('No notes yet. This table goes by the {name} of this note, which is not set.', { name: nameOf(waits) });
  const each = Object.entries(where).map(([key, value]) => t('{name} is {value}', { name: nameOf(key), value: valueText(value === 'self' ? held[key] : value) }));
  if (!each.length) return '';
  const rule = new Intl.ListFormat(lang, { type: 'conjunction' }).format(each);
  if (!rows) return t('No notes yet. A note shows here when its {rule}.', { rule });
  return rows === 1 ? t('Filled in from 1 note whose {rule}. A draft status you change here changes in that note.', { rule })
    : t('Filled in from {n} notes whose {rule}. A draft status you change here changes in that note.', { n: rows, rule });
}

export function startStatusCells(o: StatusCellsOptions) {
  let shown: HtmlEditor | null = null;
  let open: Open | null = null;
  const lines = new Map<string, Line>();
  /** The pieces that are being written, each with whether the writer waits for its row to open, once that was pressed meanwhile. */
  const busy = new Map<string, { waits: () => boolean }>();
  /** Where notes renamed since have gone. */
  const moved = new Map<string, string>();
  let steps = 0;
  /** The one step the history may go by, its note being written, what that holds now, and whether it went. */
  let goes: { n: number; html: string; went: boolean } | null = null;
  /** The rows whose changes and undos are not done yet, and whether the hub was typed in since the last was asked for. */
  const waiting = new Set<Spot>();
  let typedSince = false;
  /** The change asked for last, if that is not done and is no undo; `back` once it is to be taken back as soon as it is made. */
  let latest: { back: boolean } | null = null;
  let queue: Promise<void> = Promise.resolve();
  /** The last undo was one of a status, and the note is not scrolled for it. */
  let still = false;

  // what is said by a table goes and comes with it, so it is heard from here
  const heard = el('p', 'hoard-note-said');
  heard.setAttribute('role', 'status');
  const alarm = el('p', 'hoard-note-said');
  alarm.setAttribute('role', 'alert');
  alarm.hidden = true;
  o.box.before(heard, alarm);

  const idNow = (id: string): string => (moved.has(id) ? idNow(moved.get(id)!) : id);
  const vocabulary = () => o.known()?.keys ?? DEFAULT_SCHEME.vocabulary;
  const inSightNow = () => o.box.checkVisibility({ visibilityProperty: true });
  /** Whether the table a row is in is here to say things by. One drawn anew, or in a text put in anew, is looked for. */
  function isHere(at: Spot): boolean {
    const note = o.note();
    if (note?.id !== at.hub || note.editor !== shown) return false;
    if (at.table < 0 || !buttonFor(tableAt(at.table), at.id)) at.table = tableOf(at.id) ?? at.table;
    return at.table >= 0;
  }
  const labelFor = (title: string) => t('Draft status of {title}', { title });

  const wishes = startWishes({
    store: o.wishes, read: o.read, still: o.still, statusOf: (html) => oneLine(statusOf(html)),
    isBusy: (id) => busy.has(id), isHere, inSight: inSightNow, say, unsay,
    again: ({ at, word, was }) => { change(at, word, was); },
    settledBy(wish, html, isOther) {
      unsay(wish.at.id);
      if (isOther) theirs(wish, html);
      else follow(wish.at, html, null);
    },
  });

  // ---- a row at rest --------------------------------------------------------------------

  /** The note that a cell of page names leads to. */
  function pieceIn(name: string): { id: string; title: string } {
    const cell = document.createElement('template');
    cell.innerHTML = name;
    const title = (cell.content.textContent ?? '').trim();
    const href = cell.content.querySelector('a[href]')?.getAttribute('href');
    const typed = /^\[\[([^\]|]+)/.exec(title)?.[1];
    const to = href ? o.host.noteAt(href) : typed ? o.host.noteNamed(typed) : null;
    // the notes there are to open have no Markdown files among them
    const file = noteHref(to?.href ?? href ?? '')?.file ?? '';
    const id = to || MARKDOWN.test(file) ? pathFrom(o.from() ?? '', file) : '';
    // a template is no note, and has no status
    return { id: isUnread(id) ? '' : id, title: typed ?? title };
  }

  function whyFixed(id: string, title: string): string {
    if (!id) return t('This row leads to no note, so there is no draft status to change.');
    if (id === o.from()) return t('This row is about the note it stands in. Change its draft status in its properties.');
    return MARKDOWN.test(id) ? t('{title} is a Markdown file, and NEO cannot change the draft status in one.', { title }) : '';
  }

  function look(name: string, words: string): StatusLook {
    const { id, title } = pieceIn(name);
    return {
      id, fixed: whyFixed(id, title),
      label: words ? t('Draft status of {title}, {status}', { title, status: words }) : t('Draft status of {title}, none', { title }),
      odd: offList(words, own(o.known()?.fixed, STATUS)) || (words && !own(o.known()?.fixed, STATUS)?.includes(words) && o.known()) ? t('not on the list') : '',
    };
  }

  const foot = (state: EditorState, filled: Filled, rows: number) => footWords(filled, rows, noteProperties(headOf(state.sliceDoc())), document.documentElement.lang || undefined);

  /** The tables on screen, and the one that begins at a place in the note. */
  const tables = () => [...o.box.querySelectorAll<HTMLElement>('.hne-table')];
  const tableAt = (from: number) => tables().find((at) => shown?.view.posAtDOM(at) === from) ?? null;
  const buttonFor = (table: HTMLElement | null, id: string) =>
    [...table?.querySelectorAll<HTMLElement>('.hne-choice') ?? []].find((at) => at.dataset['page'] === id) ?? null;
  const wordsOn = (at: HTMLElement | null) => at?.querySelector('.hne-choice-words')?.textContent ?? '';

  // ---- what is said ---------------------------------------------------------------------

  /** What a button that is said by a table does. It goes with its line, so the keyboard is on its row from the press on, and the rest of that press does not open it. */
  const acting = (at: Line['at'], act: () => void) => () => {
    const row = buttonFor(tableAt(at.table), at.id);
    if (row) {
      toButton(shown!.view, row);
      dropRest(shown!.view, TWICE);
    }
    act();
  };

  function lineFor(at: Spot, words: string, how: LineHow): Line {
    const act = how.act && button('hoard-status-act', how.act[0], acting(at, how.act[1]));
    const element = el('p', 'hoard-status-line', el('span', '', words), ...(act ? [act] : []));
    if (how.alert) element.dataset['alert'] = 'true';
    return { at, element, undo: !!how.undo };
  }

  /** A piece's line by its table, in place of what was said of it; `undo` where undoing it is the next thing Undo would do. */
  function say(at: Spot, words: string, how: LineHow = {}) {
    // only one change can be the last
    for (const [key, line] of lines) if (line.undo || !line.element.dataset['alert']) lines.delete(key);
    lines.set(at.id, lineFor(at, words, how));
    const region = how.alert ? alarm : heard;
    // the same words again are news too
    region.textContent = '';
    requestAnimationFrame(() => { region.textContent = words; });
    drawLines();
  }

  function unsay(id: string) {
    if (lines.delete(id)) drawLines();
  }

  /** Whether what is said has room beside the last line above the table, which is most often its heading. */
  function hasRoom(table: HTMLElement, said: HTMLElement): boolean {
    let above = table.previousElementSibling;
    while (above && !above.textContent) above = above.previousElementSibling;
    if (!above) return false;
    const words = document.createRange();
    words.selectNodeContents(above);
    const last = [...words.getClientRects()].at(-1);
    const edge = table.getBoundingClientRect();
    const rtl = getComputedStyle(table).direction === 'rtl';
    const free = last ? (rtl ? last.left - edge.left : edge.right - last.right) : edge.width;
    return [...said.children].reduce((most, line) => Math.max(most, line.scrollWidth), 0) + 16 <= free;
  }

  /** Each line put by its table, wherever that is drawn now. What is not settled has one again once its hub is back, or its row is shut with nothing picked. */
  function drawLines() {
    for (const { at, words, how } of wishes.lines()) if (!lines.has(at.id) && open?.id !== at.id) lines.set(at.id, lineFor(at, words, how));
    wishes.draw();
    // an alert is one only while its line stands
    alarm.hidden = ![...lines.values()].some(({ element }) => element.dataset['alert']);
    for (const table of tables()) {
      const mine = [...lines.values()].filter((line) => tableAt(line.at.table) === table);
      const there = table.querySelector<HTMLElement>(':scope > .hoard-status-said');
      if (!mine.length) { there?.remove(); continue; }
      const said = there ?? el('div', `hoard-status-said ${CHOOSING}`);
      if (!there) table.prepend(said);
      if (mine.length !== said.children.length || mine.some(({ element }, i) => said.children[i] !== element)) {
        // one that stays is not taken out, or the keyboard would go from its button
        for (const old of [...said.children]) if (!mine.some(({ element }) => element === old)) old.remove();
        mine.forEach(({ element }, i) => { if (said.children[i] !== element) said.insertBefore(element, said.children[i] ?? null); });
        said.classList.remove('beside');
        said.classList.toggle('beside', hasRoom(table, said));
      }
    }
    shown?.view.requestMeasure();
  }

  // ---- the row that is open -------------------------------------------------------------

  const inField = (at: unknown) => !!open && at instanceof Node && [open.cell, open.row].some((part) => part.contains(at));

  /** The row's property as its cell has it, for the tray. */
  function rowOf(words: string): Row {
    const held = words ? rowsOf(propertyTag(STATUS, words, { path: '' }), o.known()) : [];
    return withField(held, STATUS, o.known()).find(({ key }) => key === STATUS)!;
  }
  const wordsOf = ({ table, id }: Open) => wordsOn(buttonFor(tableAt(table), id));

  function draw() {
    const row = rowOf(wordsOf(open!));
    drawTray(open!.tray, row, o.known(), () => offersFor(row, open!.tray.typed, o.known(), () => []));
    shown!.view.requestMeasure();
  }

  /** The box put in the row's cell, and the tray under the row. False where the row is no more. */
  function mount({ table, id, cell, row }: Open): boolean {
    const at = buttonFor(tableAt(table), id);
    if (!at) return false;
    const [td, tr] = [at.closest('td')!, at.closest('tr')!];
    at.setAttribute('aria-expanded', 'true');
    td.append(cell);
    (row.firstElementChild as HTMLTableCellElement).colSpan = tr.cells.length;
    tr.after(row);
    return true;
  }

  function openRow(table: HTMLElement, at: HTMLElement) {
    const [id, title] = [at.dataset['page']!, titleOf(at.dataset['page']!)];
    const tray = trayFor({
      id: 'hoard-status', label: labelFor(title), goneTo: `.hoard-note-editor .hne-choice[data-page="${CSS.escape(id)}"]`,
      holds: () => wordsOf(made), typed: () => { draw(); }, pick: ({ value }) => { take(value); },
    });
    tray.input.setAttribute('aria-label', labelFor(title));
    const made: Open = {
      id, title, tray, hub: o.note()!.id, table: shown!.view.posAtDOM(table), left: false,
      cell: el('span', `hoard-status-box ${CHOOSING}`, tray.input),
      row: el('tr', `hoard-status-row ${CHOOSING}`, el('td', '', el('div', 'hoard-props', tray.tray))),
    };
    open = made;
    unsay(id);
    mount(made);
    draw();
    enterTray(tray, made.cell);
    o.load();
  }

  /** The open row closed, with nothing written; the keyboard goes to its button where it is asked to. */
  function shut(back: boolean) {
    const { table, id, cell, row } = open!;
    open = null;
    closed();
    const at = buttonFor(tableAt(table), id);
    at?.setAttribute('aria-expanded', 'false');
    cell.remove();
    row.remove();
    // it is there to be seen only now
    if (back) at?.focus({ preventScroll: true });
    shown?.view.requestMeasure();
  }

  /** The word picked, or typed, on its way into the piece's note, and the row closed. */
  function take(picked?: string, back = true) {
    const at = open!;
    const { typed, input } = at.tray;
    const word = picked ?? (typed === null ? null : settled(input.value, own(o.known()?.fixed, STATUS)));
    const was = wordsOf(at);
    shut(back);
    if (word === null) drawLines();
    else if (word !== was) change({ id: at.id, title: at.title, table: at.table, hub: at.hub }, word, was);
    else if (wishes.of(at.id)) wishes.settle(wishes.of(at.id)!);
  }

  const closed = whenLeft(o.box, inField, () => {
    const at = open;
    // drawn again round it, the box is put back within the same moment
    queueMicrotask(() => { if (open && open === at && !inField(document.activeElement)) take(undefined, false); });
  });

  window.addEventListener('pointerdown', ({ target }) => { if (open) open.left = !inField(target); }, true);

  function press(_view: EditorView, at: HTMLElement) {
    const [table, id] = [at.closest<HTMLElement>('.hne-table')!, at.dataset['page']!];
    if (open) take(undefined, false);
    const from = shown!.view.posAtDOM(table);
    const reason = at.title || (o.note()?.waits ? t('Choose which text of this note to keep first.') : '');
    if (reason) say({ id, title: '', table: from, hub: o.note()!.id }, reason);
    else if (busy.has(id)) busy.get(id)!.waits = stayed((e) => pressOn(at, e));
    else openRow(table, at);
  }

  // ---- the note, and then the row -------------------------------------------------------

  /** The piece's note written as `made` changes the text its file holds. One changed between the two is read again, and `made` again on that. */
  async function write(id: string, made: (html: string) => { html: string } | { why: string; theirs?: string }): Promise<Written> {
    const first = await o.settle(id);
    if (first !== null) return { why: first };
    for (let tries = 0; tries < 3; tries++) {
      const before = await o.read(id);
      if (before === null) return { why: t('its note is not there any more'), gone: true };
      if (!isHtmlNote(before)) return { why: t('its note is not an ordinary web page') };
      const next = made(before);
      if ('why' in next) return next;
      if (next.html === before) return { before, now: before, after: before };
      const saved = await o.save(id, before, next.html);
      if ('html' in saved) return { before, now: next.html, after: saved.html };
      if ('why' in saved) return saved;
    }
    return { why: t('its note was being changed somewhere else at the same time') };
  }

  /** The rows of a piece brought up to its note: in the editor, as a step of its history where there is one, or in the file of a hub that has been left. */
  function follow({ hub, id }: Spot, html: string, step: Step | null) {
    const note = o.note();
    if (note?.id !== hub) {
      behind(hub, id, html).catch((err: unknown) => { console.warn('hoard: page column: a table left did not follow its note', { hub, id }, err); });
      return;
    }
    const { view } = note.editor;
    const changes = rowsAfter(view.state.sliceDoc(), id, html);
    if (!changes.length && !step) return;
    view.dispatch(put(view, changes, step));
  }

  const rowsAfter = (hub: string, id: string, note: string, path = o.from()!) =>
    followNote(hub, { path, page: id, note, vocabulary: vocabulary(), pageAt: (cell) => pieceIn(cell).id || null });

  /** The librarian's next run would do the same, so a hub that cannot be written is left to it. */
  async function behind(hub: string, id: string, note: string) {
    if (await o.settle(hub) !== null) return;
    const before = await o.read(hub);
    if (before === null) return;
    const pageAt = (cell: string) => pathFrom(hub, noteHref(/href="([^"]*)"/.exec(cell)?.[1]?.replaceAll('&amp;', '&') ?? '')?.file ?? '');
    const after = applyChanges(before, followNote(before, { path: hub, page: id, note, vocabulary: vocabulary(), pageAt }));
    if (after !== before) await o.save(hub, before, after);
  }

  /** One piece of work on a piece, after those before it, and said if it is slow. */
  function inTurn(wish: Wish, work: () => Promise<void>, failed: (why: string) => void) {
    const { at } = wish;
    typedSince = false;
    waiting.add(at);
    const mine = busy.get(at.id) ?? { waits: () => false };
    busy.set(at.id, mine);
    const timer = setTimeout(() => { wishes.slow(wish); }, SLOW);
    queue = queue.then(work).catch((err: unknown) => {
      console.warn('hoard: page column: a draft status was not written', { id: at.id }, err);
      failed(why(err));
    }).finally(() => {
      clearTimeout(timer);
      waiting.delete(at);
      busy.delete(at.id);
      const button = mine.waits() && !open ? buttonFor(tableAt(at.table), at.id) : null;
      if (button) press(shown!.view, button);
    });
  }

  /** What came of one, by the table, or over the list where that is gone: a failure, and what was said there already. */
  function report({ at, said }: Wish, words: string, how?: LineHow) {
    const isBy = isHere(at);
    if (isBy) say(at, words, how);
    if ((how?.alert || said) && !(isBy && inSightNow())) wishes.tell(words);
  }

  /** Another's status stands in the way of the one picked. */
  function theirs(wish: Wish, html: string) {
    const [title, status] = [wish.at.title, oneLine(statusOf(html))];
    follow(wish.at, html, null);
    report(wish, status ? t('The draft status of {title} was not changed: it was changed to {status} somewhere else. The row shows that now, so pick again to change it.', { title, status })
      : t('The draft status of {title} was not changed: it was taken off somewhere else. The row shows that now, so pick again to change it.', { title }), { alert: true });
  }

  /** What a piece has now, with an Undo for the change that gave it that, where there was one. */
  function reportNow(wish: Wish, word: string, step: Step | null) {
    const { at } = wish;
    const words = word ? t('{title} is {status} now.', { title: at.title, status: word }) : t('{title} has no draft status now.', { title: at.title });
    report(wish, words, step ? { undo: true, act: [t('Undo'), () => { takeBack(reversed(step), 'undo', at); }] } : {});
  }

  /** The status changed to `word` in a row that said `was`. */
  function change(at: Spot, word: string, was: string) {
    const mine = { back: false };
    const wish = wishes.begin(at, word, was, () => { change(at, word, was); });
    const failed = (reason: string, gone?: boolean) => {
      if (latest === mine) latest = null;
      wishes.failed(wish, unstopped(reason), gone);
    };
    inTurn(wish, async () => {
      const { id, title } = at;
      const written = await write(id, (html) => {
        const status = oneLine(statusOf(html));
        if (status === word) return { html };
        if (status !== was) return { why: status, theirs: html };
        const { html: now, refused } = edited(html, STATUS, { set: word }, { today: today(), vocabulary: vocabulary(), path: id });
        return refused === null ? { html: now } : { why: refused };
      });
      if ('why' in written && written.theirs === undefined) { failed(written.why, written.gone); return; }
      if (latest === mine) latest = null;
      wishes.settle(wish);
      if ('why' in written) { theirs(wish, written.theirs!); return; }
      const { before, now, after } = written;
      const step = now === before ? null : { n: ++steps, id: at.id, title, change: { key: STATUS, from: headOf(before), to: headOf(now) } };
      follow(at, after, step);
      reportNow(wish, word, step);
      if (mine.back && step) setTimeout(() => { if (o.note()?.id === at.hub) takeBack(reversed(step), 'undo', at); });
    }, failed);
    // the keys of another note's writer are for that note
    if (o.note()?.id === at.hub) latest = mine;
  }

  // ---- taken back, and put back ----------------------------------------------------------

  /** What the writer's own keys ask for, whatever is next in the hub's history. */
  function history(command: 'undo' | 'redo') {
    const note = o.note();
    if (note) noteHistory(note.editor, command);
  }

  /** The note is not scrolled for a step whose row is here to be seen. */
  function holdStill() {
    still = true;
    requestAnimationFrame(() => requestAnimationFrame(() => { still = false; }));
  }

  /** Whether an undo or redo waits: one of a status until its note is written, and any while a change is on its way that nothing was typed after. The first goes with the caret left where the writer has it. */
  function holds(tr: Transaction): Held {
    const step = stepIn(tr);
    if (goes) {
      goes.went = step?.n === goes.n;
      return goes.went ? 'caret stays' : 'waits';
    }
    if (!typedSince && [...waiting].some(({ hub }) => hub === o.note()?.id)) {
      if (latest && tr.isUserEvent('undo')) latest.back = true;
      holdStill();
      return 'waits';
    }
    if (!step) return null;
    holdStill();
    takeBack(step, tr.isUserEvent('redo') ? 'redo' : 'undo');
    return 'waits';
  }
  /** The pieces whose status is being taken back or put back. */
  const taking = new Set<string>();

  /** Where the table with a piece in it begins now, or null where none is drawn. */
  const tableOf = (id: string): number | null => {
    const at = tables().find((table) => buttonFor(table, id));
    return at ? shown!.view.posAtDOM(at) : null;
  };

  /** The change a step stands for, made in the note and then in the row; `step` is as the history would take it now. */
  function takeBack(step: Step, way: 'undo' | 'redo', by?: Spot) {
    const id = idNow(step.id);
    if (taking.has(id)) return;
    const at = by ?? { id, title: step.title, table: tableOf(id) ?? lines.get(id)?.at.table ?? -1, hub: o.note()!.id };
    const { title } = at;
    const [was, wanted] = [step.change.from, step.change.to].map(statusOf) as [string, string];
    const wish = wishes.begin(at, oneLine(wanted), oneLine(was), () => { takeBack(step, way, at); });
    const failed = (reason: string, gone?: boolean) => {
      taking.delete(id);
      wishes.failed(wish, unstopped(reason), gone);
    };
    taking.add(id);
    latest = null;
    inTurn(wish, async () => {
      let kept = false;
      const done = await write(at.id, (html) => {
        const now = moveProperty(html, step.change);
        kept = now === null && statusOf(html) !== wanted;
        return { html: now ?? html };
      });
      if ('why' in done) { failed(done.why, done.gone); return; }
      taking.delete(id);
      wishes.settle(wish);
      const next = release(at, step, way, done);
      const back = kept ? t('The draft status of {title} was changed somewhere else since, so it stays as it is.', { title })
        : wanted ? t('{title} is {status} again.', { title, status: wanted }) : t('{title} has no draft status again.', { title });
      // an undo that did nothing is told wherever the writer is
      wish.said ||= kept;
      if (kept || way === 'undo') report(wish, back);
      else reportNow(wish, wanted, next);
      if (o.note()?.id === at.hub && !inSight(tableAt(at.table))) o.tell(back);
    }, failed);
  }

  /**
   * The note has the step's status, or another's, and the hub is brought up to it. The one place that moves the hub's
   * history: by this step where it is the next, and else not at all, as words were typed or statuses picked on top of
   * it. A change put back then is a new step. What an Undo would take back now, or null.
   */
  function release(at: Spot, step: Step, way: 'undo' | 'redo', { before, now, after }: { before: string; now: string; after: string }): Step | null {
    let went = false;
    if (o.note()?.id === at.hub) {
      goes = { n: step.n, html: after, went };
      holdStill();
      history(way);
      ({ went } = goes);
      goes = null;
    }
    const anew = !went && way === 'redo' && now !== before ? { ...step, n: ++steps } : null;
    follow(at, after, anew);
    return went ? step : anew;
  }

  function inSight(table: HTMLElement | null): boolean {
    const [mine, page] = [table, o.box.closest('.hoard-col-scroll') ?? document.body].map((at) => at?.getBoundingClientRect());
    return !!mine && mine.bottom > page!.top + 52 && mine.top < page!.bottom;
  }

  /** A step just taken by the history. Its letters may have moved since, so the text is put right by the text before it. */
  function judge({ transactions, state, view }: ViewUpdate) {
    const tr = goes && transactions.find((one) => goesBack(one) && stepIn(one)?.n === goes!.n);
    if (!tr) return;
    const was = tr.startState.sliceDoc();
    const want = applyChanges(was, rowsAfter(was, idNow(stepIn(tr)!.id), goes!.html));
    if (state.sliceDoc() !== want) view.dispatch(put(view, differences(state.sliceDoc(), want), null));
  }

  /** The tables move with the text above them, and so do the lines and the open row that stand by one. */
  function moveAlong(update: ViewUpdate) {
    const at = new Set([...waiting, ...wishes.spots(), ...[...lines.values()].map((line) => line.at), ...(open ? [open] : [])]);
    for (const one of at) if (one.table >= 0) one.table = update.changes.mapPos(one.table, 1);
  }

  /** Something else was typed, so the last step is no longer a status and no line's Undo is the next one back. */
  function typedOver() {
    typedSince = true;
    for (const [id, line] of lines) if (line.undo) lines.delete(id);
  }

  function followed(update: ViewUpdate) {
    if (update.view !== shown?.view) return;
    judge(update);
    const mine = update.transactions.some((tr) => stepIn(tr));
    const steppedOn = update.docChanged && update.transactions.some((tr) => tr.annotation(Transaction.addToHistory) !== false);
    if (steppedOn && !mine) typedOver();
    if (update.docChanged) moveAlong(update);
    if (lines.size || steppedOn || wishes.lines().length) drawLines();
    if (open && !open.cell.isConnected) putBack(open);
    else if (open && update.docChanged) draw();
  }

  /** The table was drawn again round the open row, and took the keyboard from its box. */
  function putBack(at: Open) {
    if (mount(at)) {
      draw();
      if (!at.left && document.activeElement === document.body) at.tray.input.focus({ preventScroll: true });
      return;
    }
    open = null;
    closed();
    if (at.tray.typed !== null) o.tell(t('The row of {title} has gone from the table, so “{word}” was not kept.', { title: at.title, word: at.tray.input.value }));
  }

  // ---- keys -------------------------------------------------------------------------------

  /** Tab: the word written, and on to the next cell; in a note that is only read, where the browser goes. */
  function onward(e: KeyboardEvent) {
    take(open!.tray.offers[open!.tray.lit]?.value);
    if (!shown!.view.state.readOnly && runScopeHandlers(shown!.view, e, 'editor')) e.preventDefault();
  }

  function answerTo(e: KeyboardEvent): (() => void) | null {
    const { tray } = open!;
    if (asksUndo(e) && tray.typed === null) return () => { shut(true); history(e.key.toLowerCase() === 'y' || e.shiftKey ? 'redo' : 'undo'); };
    if (e.ctrlKey || e.metaKey || e.altKey) return null;
    if (e.key === 'Escape') return () => { shut(true); };
    if (walks(tray, e.key)) return () => { light(tray, e.key); draw(); };
    return e.key === 'Enter' ? () => { take(tray.offers[tray.lit]?.value); } : null;
  }

  // From the window, before NEO's own keys, as in the properties.
  window.addEventListener('keydown', (e) => {
    if (!open || e.isComposing || !inField(e.target)) return;
    if (e.key === 'Tab' && !(e.ctrlKey || e.metaKey || e.altKey)) {
      e.stopPropagation();
      onward(e);
      return;
    }
    const answer = answerTo(e);
    if (!answer) return;
    e.preventDefault();
    e.stopPropagation();
    answer();
  }, true);

  const extension: Extension = [
    turned, statusCells.of({ look, press, foot }), holdsUndo.of(holds),
    EditorView.updateListener.of(followed), EditorView.scrollHandler.of(() => still),
  ];

  return {
    extension,
    /** The note shown may be another: what was said of the last one's tables goes with it. */
    refresh() {
      const editor = o.note()?.editor ?? null;
      if (editor === shown) return;
      shown = editor;
      // what waits still is of a table in a text that is no longer here
      for (const at of [...waiting, ...wishes.spots()]) at.table = -1;
      open = null;
      closed();
      lines.clear();
      alarm.textContent = '';
      drawLines();
    },
    /** What the library's notes may carry is read, which the open row may have been waiting for. */
    listed: () => { if (open) draw(); },
    /** The writer goes from the note: a word typed is written. */
    leave: () => { if (open) take(undefined, false); },
    still: () => still,
    /** The rows over the list that say what is not written yet, while its hub is not shown. */
    over: wishes.element,
    /** The notes may have changed, or gone; `id`: the writer has just changed this one. */
    look: wishes.look,
    /** Another window may have asked for something else. */
    follow: wishes.follow,
    renamed(from: string, to: string) {
      moved.set(from, to);
      moved.delete(to);
      for (const at of new Set([...waiting, ...wishes.spots(), ...[...lines.values()].map((line) => line.at), ...(open ? [open] : [])])) {
        if (at.hub === from) at.hub = to;
        if (at.id === from) Object.assign(at, { id: to, title: titleOf(to) });
      }
      const [line, work] = [lines.get(from), busy.get(from)];
      // what its line says of it has its old name
      if (line) lines.delete(from);
      if (work) { busy.delete(from); busy.set(to, work); }
      wishes.renamed(from);
    },
  };
}
