// Putting a template into a note: its properties into the head and its body where the caret is,
// as one step, so one undo takes all of it out. The template's bytes go in as they are: not
// through the paste sanitiser, which drops tick boxes and comments.

import { isolateHistory } from '@codemirror/commands';
import type { EditorState, TransactionSpec } from '@codemirror/state';
import { propertyTags } from '../librarian/html-note.ts';
import { placeForNew } from '../librarian/note-props.ts';
import { placeOf, type Place } from './cell-state.ts';
import { chain } from './chain.ts';
import { deleteRange, landing, newLineOver, type Edit } from './edits.ts';
import { ensureClosed, lineBreak } from './markup.ts';
import { parseCell, parseModel, type Elem, type Model, type Run } from './model.ts';
import type { Lock } from './filled.ts';
import { insertBlocks, intoBlock, splitter, tail, type Splice } from './paste.ts';
import { applyChanges, Patch, type Change } from './patch.ts';
import { modelField, revealed, throughCell, trusted } from './state.ts';
import { nextUnit, prevUnit, runAt, snap } from './units.ts';

export interface TemplateProperty { name: string; sub: string; tag: string }
export interface Template { body: string; props: TemplateProperty[] }

/** Why a template does not go in: the raw HTML shows, the note is only being read, a word is being composed, the caret's cell is locked (which way), or it has nothing to add. */
export type Refused = 'html' | 'reading' | 'composing' | Lock | 'nothing';

/** The body in the pieces a split takes, and its words where it is one plain paragraph. */
interface Body { splice: Splice; words: string | null }

function readBody(body: string): Body {
  const open = '<body>';
  const source = open + body;
  const kids = parseModel(source).root.children;
  const inner = (e: Elem) => source.slice(e.openTo, e.closeFrom);
  const plain = (e: Elem | undefined): e is Elem => !!e && e.tag === 'p' && e.closed && !Object.keys(e.attrs).length && inner(e).trim() !== '';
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

/** The body in loose words, or where no block holds the caret: where it stands. */
function among(model: Model, at: number, inBlock: boolean, all: string): Edit {
  const run = runAt(model, at);
  const patch = new Patch(model.source);
  const cut = run ? splitter(model, run, at) : { at, close: '', open: '' };
  // an empty body has no line of its own to take
  const lead = !inBlock && run && model.source[cut.at - 1] === '>' ? lineBreak(model, model.root) : '';
  patch.insert(cut.at, cut.close + lead + all + cut.open);
  return { changes: patch.changes(), cursor: cut.at + cut.close.length + lead.length + all.length - tail(all) };
}

/** The body in a top-level paragraph or heading: in its place when it is empty, else split as paste splits it. */
function within(model: Model, run: Run, pos: number, splice: Splice): Edit {
  if (prevUnit(model, run, pos) || nextUnit(model, run, pos)) return intoBlock(model, run, pos, splice);
  const { from, to } = run.block;
  const patch = new Patch(model.source);
  patch.delete(from, to);
  patch.insert(from, splice.all);
  return { changes: patch.changes(), cursor: from + splice.all.length - tail(splice.all) };
}

/** The body after the whole of a block. */
function after(model: Model, block: Elem, all: string): Edit {
  const patch = new Patch(model.source);
  ensureClosed(patch, block);
  const below = lineBreak(model, block) + all;
  patch.insert(block.to, below);
  return { changes: patch.changes(), cursor: patch.map(block.to, -1) + below.length - tail(below) };
}

/** A body of blocks where nothing is selected: into a top-level paragraph or heading, else after the block the caret is in. */
function placed(model: Model, aimed: number, splice: Splice, shown: { from: number; to: number } | null): Edit {
  const holding = (pos: number) => model.root.children.find((e) => e.from < pos && pos < e.to);
  // a caret between two blocks has no line of its own, and stands for the text beside it; one in
  // a table has no text of the note's there either, so it is looked for as it stands
  const at = holding(aimed) ? aimed : landing(model, aimed);
  const top = holding(at);
  if (!top || runAt(model, at)?.block === model.root) return among(model, at, !!top, splice.all);
  if (!/^(?:p|h[1-6])$/.test(top.tag) || (shown && shown.from <= at && at <= shown.to)) return after(model, top, splice.all);
  const pos = snap(model, at, -1);
  const run = runAt(model, pos);
  return run?.block === top ? within(model, run, pos, splice) : after(model, top, splice.all);
}

/** A selection goes as it does under a paste, and then the body goes where it was. */
function spread(state: EditorState, splice: Splice): Edit {
  const model = state.field(modelField);
  const { from, to } = state.selection.main;
  const shown = state.field(revealed);
  if (from === to) return placed(model, from, splice, shown);
  const cleared = newLineOver(model, from, to) ?? deleteRange(model, from, to, true);
  const next = model.read(applyChanges(model.source, cleared.changes));
  return chain(model, cleared, placed(next, cleared.cursor, splice, null));
}

/** Words in a table cell, held to the cell and kept on its one line. */
function inCell(state: EditorState, place: Place, words: string): Edit {
  const { from, to } = state.selection.main;
  const cell = parseCell(state.field(modelField).source.slice(place.from, place.to));
  const edit = insertBlocks(cell, from - place.from, to - place.from, [{ tag: 'p', html: words.replace(/\s*\r?\n\s*/g, ' ') }]);
  return {
    changes: edit.changes.map((c) => ({ from: c.from + place.from, to: c.to + place.from, insert: c.insert })),
    cursor: edit.cursor + place.from,
  };
}

/** The properties the note has none of, as one insertion in its head; a property it has keeps its value. */
function headChange(source: string, props: readonly TemplateProperty[]): Change | null {
  const held = [...propertyTags(source)];
  const adds = props.filter((p) => !held.some((h) => h.name === p.name && (!h.sub || !p.sub || h.sub === p.sub)));
  if (!adds.length) return null;
  const at = placeForNew(source);
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lead = at && source[at - 1] !== '\n' ? eol : '';
  const trail = /^\r?\n/.test(source.slice(at, at + 2)) ? '' : eol;
  return { from: at, to: at, insert: lead + adds.map((p) => p.tag).join(eol) + trail };
}

/** The change to the note's words: in a cell, at the caret as a paste of words, or as blocks; null for a template with none. */
function bodyEdit(state: EditorState, read: Body | null, cell: Place | null): Edit | null {
  if (!read) return null;
  if (read.words === null) return spread(state, read.splice);
  if (cell) return inCell(state, cell, read.words);
  const { from, to } = state.selection.main;
  return insertBlocks(state.field(modelField), from, to, [{ tag: 'p', html: read.words }]);
}

/** The one step that puts a template in the note, or why none does. */
export function templateSpec(state: EditorState, { body, props }: Template): TransactionSpec | Refused {
  const { from, to } = state.selection.main;
  const read = body ? readBody(body) : null;
  const words = read?.words ?? null;
  const cell = words === null ? null : placeOf(state, from, to);
  if (cell?.lock) return cell.lock;
  const edit = bodyEdit(state, read, cell);
  const head = headChange(state.field(modelField).source, props);
  if (!edit && !head) return 'nothing';
  return {
    changes: [...(head ? [head] : []), ...(edit?.changes ?? [])],
    selection: { anchor: (edit?.cursor ?? from) + (head?.insert.length ?? 0) },
    // the cell's own check refuses a change outside the cell, which new properties are
    effects: cell && !head ? throughCell.of(cell.from) : [],
    // no userEvent, so that what guards typing (the title above the note, among it) leaves the
    // head alone; this is how the properties panel writes too
    annotations: [trusted.of(true), isolateHistory.of('full')],
    scrollIntoView: true,
  };
}
