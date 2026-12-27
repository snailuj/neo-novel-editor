// An ordinary HTML note as its editor shows it, past what the editor knows of itself: the
// suggestions typed in it are drawn as what they ask for, with the signs and attributes that
// hold them hidden (typed-marks.ts); a typed [[link]] is followed like any other; a callout
// says its kind; and a heading that says again what the page's own title says is not shown.
//
// Rules:
// - A-Suggestion-Stays-Whole: an edit of the writer's leaves each suggestion as one that can
//   be accepted or declined, or takes it out signs and all. An edit that can do neither, such
//   as a new paragraph begun inside one, is not made, and the writer is told;
// - One-Press-One-Letter: the caret passes hidden signs with the letter beside them, and never
//   stands in one;
// - in the raw HTML, and in a table's own HTML, all of it is text like the rest.
import { EditorSelection, EditorState, Prec, RangeSet, StateEffect, StateField, Transaction, type Extension, type Range, type TransactionSpec } from '@codemirror/state';
import { Decoration, EditorView, keymap, type DecorationSet } from '@codemirror/view';
import { decode, textOf } from '../../librarian/html-note.ts';
import { partsOf, typedMarks, typedWords, type Part, type TypedMark } from '../../librarian/typed-marks.ts';
import { chain } from '../../note-editor/chain.ts';
import { backspace, deleteForward, deleteRange, type Edit } from '../../note-editor/edits.ts';
import { parseModel, type Elem, type Model } from '../../note-editor/model.ts';
import { moveLeft, moveRight } from '../../note-editor/motion.ts';
import { applyChanges } from '../../note-editor/patch.ts';
import { inSource, modelField, trusted } from '../../note-editor/state.ts';
import { GapWidget, TextWidget } from '../../note-editor/widgets.ts';
import { linksIn } from '../wiki/links.ts';
import type { Span } from './note-places.ts';

export const PARTS: Record<Part, { tagName: 'span' | 'del' | 'ins' | 'mark'; class: string }> = {
  sign: { tagName: 'span', class: 'hoard-typed hoard-typed-sign' },
  was: { tagName: 'del', class: 'hoard-typed' },
  now: { tagName: 'ins', class: 'hoard-typed' },
  mark: { tagName: 'mark', class: 'hoard-typed' },
  note: { tagName: 'span', class: 'hoard-typed hoard-typed-aside' },
};

interface Shown {
  /** The suggestions of the note, in order, and their signs. */
  marks: readonly Span[];
  signs: readonly Span[];
  /** What is hidden or said of a line, before what the editor draws. */
  deco: DecorationSet;
  /** What a suggestion's words and a typed link are drawn as, after it, so that a letter the editor draws for an entity is among them. */
  words: DecorationSet;
  atomic: RangeSet<Decoration>;
  /** Where the note goes on after a heading that only says its title; 0 when that is shown. */
  first: number;
}

const NONE: Shown = { marks: [], signs: [], deco: Decoration.none, words: Decoration.none, atomic: RangeSet.empty, first: 0 };
const hidden = Decoration.replace({});
const apart = Decoration.replace({ widget: new TextWidget('', 'hoard-typed-apart') });

/** The page's title, which the page says above the note. */
export const titled = StateEffect.define<string>();
const titleField = StateField.define<string>({
  create: () => '',
  update: (title, tr) => tr.effects.find((e) => e.is(titled))?.value ?? title,
});

const inWords = (html: string) => textOf(html).replace(/\s+/g, ' ').trim();

/** Where the note goes on after its own first heading, when that only says the page's title; 0 when it says more, or is all there is. */
function afterTitle({ runs, blocks, source }: Model, title: string): number {
  const [heading, next] = runs;
  if (!title || heading?.block.tag !== 'h1' || inWords(source.slice(heading.from, heading.to)) !== inWords(title)) return 0;
  const block = blocks[0]?.from ?? Infinity;
  // an empty line of the editor's starts on the tag before it
  const run = next ? next.task?.from ?? (next.from === next.to ? next.from - 1 : next.from) : Infinity;
  const first = Math.min(run, block);
  return first === Infinity || first < heading.from ? 0 : first;
}

const within = (outer: Span, inner: Span) => outer.from <= inner.from && inner.to <= outer.to;
const meets = (a: Span, b: Span) => a.from < b.to && a.to > b.from;

/** The lines a suggestion would add whole, and the bullet of one that is to be an item of a list. */
function addedLines(model: Model, mark: TypedMark): Range<Decoration>[] {
  if (mark.kind !== 'insertion' || mark.of === 'words') return [];
  const { source } = model;
  const lines = model.runs.filter((run) => run.to <= mark.end && run.to > mark.start && !(run.from < mark.start && inWords(source.slice(run.from, mark.start))));
  return lines.map((run) => {
    const bullet = mark.of === 'item' && run.block.tag !== 'li' ? /(\d+)[.)]\s+$/.exec(source.slice(mark.start, partsOf(source, mark)[1]!.span[0])) : undefined;
    const item = bullet === undefined ? '' : ` hne-item ${bullet ? 'hne-number' : 'hne-bullet'}`;
    return Decoration.line({ class: `hoard-typed-added${item}`, attributes: bullet ? { 'data-number': bullet[1]! } : {} }).range(run.task?.from ?? run.from);
  });
}

const shownParts = (model: Model, mark: TypedMark) => partsOf(model.source, mark).filter(({ span }) => span[0] < span[1]);

/** A suggestion's signs out of sight. Words that stand for others, and a comment on them, keep clear of what they follow. */
const typedSigns = (model: Model, mark: TypedMark): Range<Decoration>[] => shownParts(model, mark).filter(({ part }) => part === 'sign')
  .map(({ span }) => ((span[1] === mark.now?.[0] && mark.was) || span[1] === mark.note?.[0] ? apart : hidden).range(...span));

const typedParts = (model: Model, mark: TypedMark): Range<Decoration>[] => shownParts(model, mark).filter(({ part }) => part !== 'sign')
  .map(({ part, span }) => Decoration.mark({ ...PARTS[part], inclusive: true }).range(...span));

function typedLinks({ source, runs }: Model): Range<Decoration>[] {
  if (!source.includes('[[')) return [];
  return runs.filter((run) => !run.pre).flatMap((run) => linksIn([source.slice(run.from, run.to)]).map(({ off, len, target }) => Decoration
    .mark({ class: 'hne-link', attributes: { 'data-href': `[[${decode(target)}]]` } }).range(run.from + off, run.from + off + len)));
}

/** The lines of each callout; the first says its kind. */
function callouts({ runs }: Model): Range<Decoration>[] {
  let last: Elem | undefined;
  return runs.flatMap((run) => {
    let at: Elem | null = run.block;
    while (at && !(at.tag === 'blockquote' && at.attrs['data-callout'])) at = at.parent;
    if (!at) return [];
    const attributes: Record<string, string> = at === last ? {} : { 'data-callout': at.attrs['data-callout']! };
    last = at;
    return Decoration.line({ class: 'hoard-callout', attributes }).range(run.task?.from ?? run.from);
  });
}

function read(state: EditorState, titleHides: boolean): Shown {
  const model = state.field(modelField, false);
  if (!model) return NONE;
  const all = typedMarks(model.source).map((mark) => ({ mark, from: mark.start, to: mark.end }));
  const drawn = all.filter((m) => !model.blocks.some((block) => meets(block, m)));
  const first = titleHides ? afterTitle(model, state.field(titleField)) : 0;
  const [links, lines] = [typedLinks(model), callouts(model)];
  if (!all.length && !first && !links.length && !lines.length) return NONE;
  const signs = drawn.flatMap(({ mark }) => partsOf(model.source, mark))
    .flatMap(({ part, span: [from, to] }) => (part === 'sign' && from < to ? [{ from, to }] : []));
  const atomic = signs.map(({ from, to }) => hidden.range(from, to));
  const title = first ? [Decoration.replace({ widget: new GapWidget(), block: true, inclusiveStart: true, inclusiveEnd: model.blocks[0]?.from === first }).range(0, first)] : [];
  return {
    marks: all.map(({ from, to }) => ({ from, to })), signs, first,
    deco: Decoration.set([...title, ...lines, ...drawn.flatMap(({ mark }) => [...addedLines(model, mark), ...typedSigns(model, mark)])], true),
    words: Decoration.set([...links, ...drawn.flatMap(({ mark }) => typedParts(model, mark))], true),
    atomic: RangeSet.of([...title, ...atomic], true),
  };
}

interface Raw extends Span { insert: string }
function changesOf(tr: Transaction): Raw[] {
  const out: Raw[] = [];
  tr.changes.iterChanges((from, to, _a, _b, insert) => out.push({ from, to, insert: insert.sliceString(0, insert.length, '\n') }));
  return out;
}

const isTyping = (tr: Transaction) => tr.isUserEvent('input') || tr.isUserEvent('delete') || tr.isUserEvent('move');

/** Whether a change is plain letters that no sign, tag or link could be made or broken by, so that what is drawn only moves. */
const isPlain = (tr: Transaction, { signs }: Shown) => changesOf(tr).every(({ from, to, insert }) => /^[\p{L}\p{N} .,;'"]*$/u.test(insert + tr.startState.sliceDoc(from, to))
  && !signs.some((sign) => sign.from < to && sign.to > from));

function moved(was: Shown, { changes }: Transaction): Shown {
  const move = ({ from, to }: Span) => ({ from: changes.mapPos(from, 1), to: changes.mapPos(to, -1) });
  return { marks: was.marks.map(move), signs: was.signs.map(move), deco: was.deco.map(changes), words: was.words.map(changes), atomic: was.atomic.map(changes), first: was.first && changes.mapPos(was.first, -1) };
}

const isLive = (state: EditorState) => !!state.field(modelField, false);

export const shownField = StateField.define<Shown>({
  create: (state) => read(state, true),
  update(was, tr) {
    const retitled = tr.effects.some((e) => e.is(titled));
    const live = isLive(tr.state);
    if (!tr.docChanged && !retitled && live === isLive(tr.startState)) return was;
    // a line begun or emptied is drawn from another place
    const sameLines = live && isLive(tr.startState) && tr.state.field(modelField).edited;
    if (sameLines && !retitled && isPlain(tr, was)) return moved(was, tr);
    // a heading the writer is typing does not go from under the caret as it comes to say the title
    return read(tr.state, !!was.first || retitled || !tr.docChanged || !isTyping(tr));
  },
  provide: (field) => [
    Prec.highest(EditorView.decorations.from(field, (v) => v.deco)),
    Prec.lowest(EditorView.decorations.from(field, (v) => v.words)),
    EditorView.atomicRanges.of((view) => view.state.field(field, false)?.atomic ?? RangeSet.empty),
  ],
});

/** The signs a place stands in, those right beside each other as one; null when it stands in none. */
function signsAt(signs: readonly Span[], pos: number): Span | null {
  let [from, to] = [pos, pos];
  for (let grown = true; grown;) {
    const next = signs.filter((s) => s.from <= to && s.to >= from);
    const [a, b] = [Math.min(from, ...next.map((s) => s.from)), Math.max(to, ...next.map((s) => s.to))];
    grown = a < from || b > to;
    [from, to] = [a, b];
  }
  return from < pos && pos < to ? { from, to } : null;
}

/** The selection of a move with neither end in a hidden sign or in the title: an arrow takes the next letter with it. */
function keptOut(tr: Transaction, { signs, first }: Shown, model: Model): Transaction | readonly [Transaction, TransactionSpec] {
  const { anchor, head } = tr.newSelection.main;
  const was = tr.startState.selection.main.head;
  const out = (pos: number, byArrow: boolean): number => {
    if (pos < first) return first;
    const sign = signsAt(signs, pos);
    if (!sign) return pos;
    if (!byArrow) return pos - sign.from < sign.to - pos ? sign.from : sign.to;
    const next = pos > was ? moveRight(model, sign.to) : moveLeft(model, sign.from);
    // with no letter past them, the caret stays
    return next === sign.to || next === sign.from ? was : Math.max(first, next);
  };
  const to = out(head, head === moveRight(model, was) || head === moveLeft(model, was));
  const from = anchor === head ? to : out(anchor, false);
  return from === anchor && to === head ? tr : [tr, { selection: EditorSelection.single(from, to), sequential: true }];
}

const afterEdit = (model: Model, edit: Edit) => parseModel(applyChanges(model.source, edit.changes));

/** The stretch deleted but for the signs of each suggestion it takes only a part of. */
function deletedAround(model: Model, { marks, signs }: Shown, all: Span): Edit {
  const kept = signs.filter((s) => meets(s, all) && !marks.some((m) => within(all, m) && within(m, s)));
  const pieces = kept.reduce<Span[]>((left, sign) => left.flatMap((p) => (meets(p, sign)
    ? [{ from: p.from, to: sign.from }, { from: sign.to, to: p.to }].filter((s) => s.from < s.to) : [p])), [all]);
  // the last first, so that the places of the others stand
  return pieces.reduceRight<Edit>((edit, p) => chain(model, edit, deleteRange(afterEdit(model, edit), p.from, p.to)), { changes: [], cursor: all.from });
}

/** The edit, and with it each suggestion it left with no words. */
function withEmptied(model: Model, edit: Edit): Edit {
  const known = new Set(typedMarks(model.source).map((m) => m.raw));
  const next = afterEdit(model, edit);
  const empty = typedMarks(next.source).filter((m) => !known.has(m.raw) && !Object.values(typedWords(next.source, m)).join(''));
  return empty.reduceRight<Edit>((e, m) => chain(model, e, deleteRange(afterEdit(model, e), m.start, m.end)), edit);
}

/** A delete that takes only hidden signs, made of the letter past them that the writer sees. */
function pastSigns(model: Model, { signs }: Shown, all: Span, forward: boolean): Edit | null {
  const sign = signsAt(signs, all.from + 1);
  if (!sign || !within(sign, all)) return null;
  return forward ? deleteForward(model, sign.to) : backspace(model, sign.from);
}

/** The signs in a note that belong to no suggestion. */
const strays = (html: string) => typedMarks(html).reduceRight((text, m) => text.slice(0, m.start) + text.slice(m.end), html).match(/\{|\}/g)?.length ?? 0;

const spec = (edit: Edit, tr: Transaction): TransactionSpec => ({
  changes: edit.changes, selection: { anchor: edit.cursor }, userEvent: tr.annotation(Transaction.userEvent), scrollIntoView: true, annotations: trusted.of(true),
});

/** The writer's delete, as one that leaves suggestions whole; null when it is that already. */
function guardedDelete(tr: Transaction, model: Model, shown: Shown, raw: readonly Raw[]): Edit | null {
  const { from, to } = tr.startState.selection.main;
  const touched = (all: Span) => shown.marks.some((m) => meets(m, all));
  if (from < to) return touched({ from, to }) ? withEmptied(model, deletedAround(model, shown, { from, to })) : null;
  const [only, more] = raw;
  // a line joined to the one before it moves its suggestions as they are
  if (!only || more || only.insert || !touched(only)) return null;
  return withEmptied(model, pastSigns(model, shown, only, tr.isUserEvent('delete.forward')) ?? deletedAround(model, shown, only));
}

/** Whether what an edit puts in or takes out could leave a sign without its other half. */
function cuts(tr: Transaction, { marks, signs }: Shown, raw: readonly Raw[]): boolean {
  const near = raw.some((c) => signs.some((s) => meets(s, c)) || marks.some((m) => c.insert.includes('<') && m.from < c.from && c.to < m.to));
  return near && strays(tr.newDoc.toString()) > strays(tr.startState.sliceDoc());
}

function guard(tr: Transaction, tell: (why: 'split') => void): Transaction | TransactionSpec | readonly TransactionSpec[] {
  const shown = tr.startState.field(shownField, false);
  const model = tr.startState.field(modelField, false);
  if (!shown || !model || !(shown.marks.length || shown.first)) return tr;
  if (!tr.docChanged) return tr.selection ? keptOut(tr, shown, model) : tr;
  if (!isTyping(tr) || inSource(tr.startState)) return tr;
  const raw = changesOf(tr);
  const edit = tr.isUserEvent('delete') ? guardedDelete(tr, model, shown, raw) : null;
  if ((edit?.changes ?? raw).some((c) => c.from < shown.first)) return [];
  if (edit) return edit.changes.length ? spec(edit, tr) : [];
  if (!cuts(tr, shown, raw)) return tr;
  tell('split');
  return [];
}

/** Words selected across a suggestion's end go before what is put in their place, as a delete of their own. */
function clearFirst(view: EditorView): false {
  const { from, to } = view.state.selection.main;
  const shown = view.state.field(shownField, false);
  if (from < to && !view.state.readOnly && shown?.marks.some((m) => meets(m, { from, to }))) view.dispatch({ changes: { from, to }, userEvent: 'delete.selection' });
  return false;
}

/** `title`: what the page is called. `tell`: an edit was not made, and why. */
export const noteSigns = (title: string, tell: (why: 'split') => void): Extension => [
  titleField.init(() => title), shownField, Prec.high(EditorState.transactionFilter.of((tr) => guard(tr, tell))),
  Prec.highest([
    keymap.of([{ key: 'Enter', run: clearFirst, shift: clearFirst }]),
    // an address pasted over words makes a link of them
    EditorView.domEventHandlers({ paste: (event, view) => !/^\s*(?:https?:|mailto:)\S+\s*$/i.test(event.clipboardData?.getData('text/plain') ?? '') && clearFirst(view) }),
    EditorView.inputHandler.of((view, from, to, insert) => {
      const doc = view.state.doc;
      if (from === to) return false;
      clearFirst(view);
      if (view.state.doc === doc) return false;
      const at = view.state.selection.main.head;
      view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, userEvent: 'input.type' });
      return true;
    }),
  ]),
];
