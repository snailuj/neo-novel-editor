// Putting a template into a note: its properties into the head and its body at a place in the text,
// as one step, so one undo takes all of it out. The template's bytes go in as they are, but for its
// line ends, which are the note's: not through the paste sanitiser, which drops tick boxes and comments.
//
// Rules:
// - Blocks-Stay-Blocks: nothing of a template takes a heading's tag or joins its words;
// - Nothing-Is-Swallowed: what the template leaves open is closed before it goes in, and so is what
//   the note leaves open before the place. What no end tag closes, a comment say, is refused;
// - Joins-Only-What-Was-Picked: a template held for a place whose empty block is gone or filled goes
//   in as whole blocks there, and joins no words beside it (apartNow);
// - Filled-Tables-Stay-Whole: between the librarian's two markers nothing goes in but a cell's words.

import { isolateHistory } from '@codemirror/commands';
import type { EditorState, StateEffect, TransactionSpec } from '@codemirror/state';
import { propertyTags } from '../librarian/html-note.ts';
import { placeForNew } from '../librarian/note-props.ts';
import { placeOf, type Place } from './cell-state.ts';
import { chain } from './chain.ts';
import { deleteRange, landing, newLineOver, type Edit } from './edits.ts';
import { filledRegion, type Lock } from './filled.ts';
import { inert, type HeldPlace } from './held-place.ts';
import { lineBreak } from './markup.ts';
import { parseCell, parseModel, type Elem, type Model, type Range } from './model.ts';
import { endTagsFor } from './open-tags.ts';
import { insertBlocks, intoBlock, splitter, tail, type Splice } from './paste.ts';
import { applyChanges, Patch, type Change } from './patch.ts';
import { modelField, revealed, throughCell, trusted } from './state.ts';
import { isBlank, nextUnit, prevUnit, runAt, snap } from './units.ts';

export interface TemplateProperty { name: string; sub: string; tag: string }
export interface Template { body: string; props: TemplateProperty[] }

/**
 * Why a template does not go in: the raw HTML shows, the note is only being read, a word is being
 * composed or a link typed, the cell at the place is locked (which way), it has nothing to add, or
 * no end tag closes what the template leaves open, or the note.
 */
export type Refused = 'html' | 'reading' | 'composing' | 'linking' | Lock | 'nothing' | 'open' | 'open-note';

/** The body in the pieces a split takes, and its words where it is one plain paragraph. */
interface Body { splice: Splice; words: string | null }

function readBody(body: string): Body {
  const open = '<body>';
  const source = open + body;
  const kids = parseModel(source).root.children;
  const inner = (e: Elem) => source.slice(e.openTo, e.closeFrom);
  // a "<" at the end of the words would make a tag of the word it is put before
  const plain = (e: Elem | undefined): e is Elem => !!e && e.tag === 'p' && e.closed && !Object.keys(e.attrs).length && !/^\s*$|<$/.test(inner(e));
  const [first, end] = [kids[0], kids.at(-1)];
  const head = plain(first) && first.from === open.length ? first : null;
  const last = plain(end) && end.to === source.length && end !== head ? end : null;
  const middle = source.slice(head ? head.to : open.length, last ? last.from : source.length)
    .replace(/^[ \t]*(?:\r?\n)+/, '').replace(/(?:\r?\n)[ \t\r\n]*$/, '');
  return {
    splice: { all: body, middle, above: last ? middle : body, below: head ? middle : body, head: head ? inner(head) : '', last: last ? inner(last) : '' },
    words: head?.to === source.length ? inner(head) : null,
  };
}

/** The body in loose words, or where no block holds the place: where it stands. */
function among(model: Model, at: number, inBlock: boolean, all: string): Edit {
  const run = runAt(model, at);
  const patch = new Patch(model.source);
  const cut = run ? splitter(model, run, at) : { at, close: '', open: '' };
  // an empty body has no line of its own to take
  const lead = !inBlock && run && model.source[cut.at - 1] === '>' ? lineBreak(model, model.root) : '';
  patch.insert(cut.at, cut.close + lead + all + cut.open);
  return { changes: patch.changes(), cursor: cut.at + cut.close.length + lead.length + all.length - tail(all) };
}

/** The body after the whole of a block, or of a stretch of the note. */
function after(model: Model, { from, to }: Range, all: string): Edit {
  const below = lineBreak(model, { from }) + all;
  return { changes: [{ from: to, to, insert: below }], cursor: to + below.length - tail(below) };
}

const insteadOf = ({ from, to }: Elem, all: string): Edit => ({ changes: [{ from, to, insert: all }], cursor: from + all.length - tail(all) });

const isHeading = (elem: Elem): boolean => /^h[1-6]$/.test(elem.tag);
/** Whether a block has nothing that would be lost with it: an id, an anchor or a comment is something. */
const isEmpty = (model: Model, block: Elem): boolean =>
  !Object.keys(block.attrs).length && /^(?:\s|&nbsp;|<br\s*\/?>)*$/i.test(model.source.slice(block.openTo, block.closeFrom));

/** The body at a place in a top-level paragraph or heading: instead of an empty one, in a paragraph as paste splits one, else after it. */
function within(model: Model, block: Elem, at: number, { splice, words }: Body): Edit {
  // words leave the empty title of a new note for the writer to fill
  if (isEmpty(model, block) && !(block.tag === 'h1' && words !== null)) return insteadOf(block, splice.all);
  const pos = snap(model, at, -1);
  const run = runAt(model, pos);
  const splits = !isHeading(block) && run?.block === block && (prevUnit(model, run, pos) ?? nextUnit(model, run, pos));
  return splits ? intoBlock(model, run, pos, splice) : after(model, block, splice.all);
}

/** Whether what a place was held in is no longer there to take the template: gone, or no more the empty block it was. */
function apartNow(state: EditorState, { from, to, began }: HeldPlace): boolean {
  const model = state.field(modelField);
  if (from < to) return false;
  if (inert(model, from)) return !placeOf(state, from, to);
  const run = runAt(model, from);
  const block = run && !(run.block === model.root && isBlank(model, run)) ? run.block : null;
  if (began === 'nowhere') return !!block || landing(model, from) !== from;
  if (!run || !block) return true;
  if (began === 'empty') return block.parent !== model.root || !isBlank(model, run);
  return began === 'empty-inside' && (block.parent === model.root || !!prevUnit(model, run, from));
}

/** The body as blocks of its own at a place: before the block it begins, or else after the one it is in. */
function apart(model: Model, at: number, top: Elem | undefined, all: string): Edit {
  if (!top) {
    const { source, body } = model;
    const nl = lineBreak(model, model.root);
    const lead = source[at - 1] === '\n' ? '' : nl;
    const insert = lead + all + (at === body.to || /^\r?\n/.test(source.slice(at, at + 2)) ? '' : nl);
    return { changes: [{ from: at, to: at, insert }], cursor: at + lead.length + all.length - tail(all) };
  }
  const isBegun = top.tag === 'table' || model.runs.some((run) => run.from >= top.from && (nextUnit(model, run, run.from)?.from ?? at) < at);
  if (isBegun) return after(model, top, all);
  return { changes: [{ from: top.from, to: top.from, insert: all + lineBreak(model, top) }], cursor: top.from + all.length - tail(all) };
}

/** A body of blocks at a place: in a top-level paragraph, else after the block the place is in. Null where the note leaves something open before it that no end tag closes. */
function placed(model: Model, aimed: number, body: Body, shown: Range | null, isApart = false, closed = false): Edit | null {
  const { all } = body.splice;
  const region = filledRegion(model, aimed);
  if (region) return after(model, region, all);
  const holding = (pos: number) => model.root.children.find((e) => e.from < pos && pos < e.to);
  // a place between two blocks has no line of its own, and stands for the text beside it; one in
  // a table has no text of the note's there either, so it is looked for as it stands
  const at = isApart || holding(aimed) ? aimed : landing(model, aimed);
  const before = model.root.children.findLast((e) => e.from < at);
  if (before && !before.closed && !closed) return closing(model, before, (next) => placed(next, at, body, shown, isApart, true));
  return isApart ? apart(model, at, holding(at), all) : beside(model, at, holding(at), body, shown);
}

/** The body where a place stands: in loose words, in a paragraph or heading, or after a block of any other kind. */
function beside(model: Model, at: number, top: Elem | undefined, body: Body, shown: Range | null): Edit {
  const { all } = body.splice;
  if (!top || runAt(model, at)?.block === model.root) return among(model, at, !!top, all);
  const isShown = shown && shown.from <= at && at <= shown.to;
  return (top.tag === 'p' || isHeading(top)) && !isShown ? within(model, top, at, body) : after(model, top, all);
}

/** What `then` does once a block has the end tags it lacks. */
function closing(model: Model, { from, to }: Elem, then: (next: Model) => Edit | null): Edit | null {
  const insert = endTagsFor(model.source.slice(from, to));
  if (insert === null) return null;
  const first: Edit = { changes: insert ? [{ from: to, to, insert }] : [], cursor: to };
  const second = then(model.read(applyChanges(model.source, first.changes)));
  return second && chain(model, first, second);
}

/** Whether words at a place join the words there: not in a heading, nor between the markers of a filled table. */
function joins(model: Model, at: number): boolean {
  if (filledRegion(model, at)) return false;
  const run = runAt(model, snap(model, landing(model, at), -1));
  return !run || !isHeading(run.block);
}

/** The body at a place, over what is chosen there, which goes as it does under a paste. */
function spread(state: EditorState, { from, to }: Range, body: Body, held?: HeldPlace): Edit | null {
  const model = state.field(modelField);
  if (held && apartNow(state, held)) return placed(model, from, body, null, true);
  const put = (now: Model, at: number, shown: Range | null) => (body.words !== null && joins(now, at)
    ? insertBlocks(now, at, at, [{ tag: 'p', html: body.words }]) : placed(now, at, body, shown));
  // a table's cells are a grid, so what is chosen among them stays
  if (from === to || placeOf(state, from, to)) return put(model, from, state.field(revealed));
  const cleared = newLineOver(model, from, to) ?? deleteRange(model, from, to, true);
  const second = put(model.read(applyChanges(model.source, cleared.changes)), cleared.cursor, null);
  return second && chain(model, cleared, second);
}

/** Words in a table cell, held to the cell and kept on its one line. */
function inCell(state: EditorState, { from, to }: Range, place: Place, words: string): Edit {
  const cell = parseCell(state.field(modelField).source.slice(place.from, place.to));
  const edit = insertBlocks(cell, from - place.from, to - place.from, [{ tag: 'p', html: words.replace(/\s*\r?\n\s*/g, ' ') }]);
  return {
    changes: edit.changes.map((c) => ({ from: c.from + place.from, to: c.to + place.from, insert: c.insert })),
    cursor: edit.cursor + place.from,
  };
}

/** The properties the note has none of, as one insertion in its head; a property it has keeps its value. */
function headChange(source: string, props: readonly TemplateProperty[], eol: string): Change | null {
  const held = [...propertyTags(source)];
  const adds = props.filter((p) => !held.some((h) => h.name === p.name && (!h.sub || !p.sub || h.sub === p.sub)));
  if (!adds.length) return null;
  const at = placeForNew(source);
  const lead = at && source[at - 1] !== '\n' ? eol : '';
  const trail = /^\r?\n/.test(source.slice(at, at + 2)) ? '' : eol;
  return { from: at, to: at, insert: lead + adds.map((p) => p.tag).join(eol) + trail };
}

/** A template with its line ends the note's, and all of its body closed. Null where it cannot be. */
function whole({ body, props }: Template, eol: string): Template | null {
  const ends = endTagsFor(body);
  const inEol = (text: string) => text.replace(/\r\n|\n/g, eol);
  return ends === null ? null : { body: inEol(body) + ends, props: props.map((p) => ({ ...p, tag: inEol(p.tag) })) };
}

/** Whether no end tag closes what a template leaves open, so that it goes in no note. */
export const isLeftOpen = ({ body }: Template): boolean => endTagsFor(body) === null;

/** The change to the note's words: in a cell, at the place as a paste of words, or as blocks; null for a template with none. */
function bodyEdit(state: EditorState, at: Range, body: string, held?: HeldPlace): Edit | Refused | null {
  if (!body) return null;
  const read = readBody(body);
  const cell = read.words === null ? null : placeOf(state, at.from, at.to);
  if (cell?.lock) return cell.lock;
  return cell ? inCell(state, at, cell, read.words!) : spread(state, at, read, held) ?? 'open-note';
}

/** The word to a cell's own check that a change to nothing but the cell is NEO's. */
function passes(state: EditorState, at: Range, { changes }: Edit): StateEffect<number>[] {
  const cell = placeOf(state, at.from, at.to);
  return cell && changes.every((c) => c.from >= cell.from && c.to <= cell.to) ? [throughCell.of(cell.from)] : [];
}

/** The one step that puts a template in the note at a place held for it, or else where the caret is; or why none does. */
export function templateSpec(state: EditorState, template: Template, held?: HeldPlace): TransactionSpec | Refused {
  const { source } = state.field(modelField);
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const at = held ?? state.selection.main;
  const written = whole(template, eol);
  if (written === null) return 'open';
  const edit = bodyEdit(state, at, written.body, held);
  if (typeof edit === 'string') return edit;
  const head = headChange(source, written.props, eol);
  if (!edit && !head) return 'nothing';
  const changes = state.changes([...(head ? [head] : []), ...(edit?.changes ?? [])]);
  return {
    changes,
    // a writer who has gone on is left at their own words
    selection: held?.left || !edit ? state.selection.map(changes, 1) : { anchor: edit.cursor + (head?.insert.length ?? 0) },
    // the cell's own check refuses a change outside the cell, which new properties are
    effects: edit && !head ? passes(state, at, edit) : [],
    // no userEvent, so that what guards typing (the title above the note, among it) leaves the
    // head alone; this is how the properties panel writes too
    annotations: [trusted.of(true), isolateHistory.of('full')],
    scrollIntoView: !held?.left,
  };
}
