// An ordinary HTML note as its editor shows it, past what the editor knows of itself: the
// suggestions typed in it are drawn as what they ask for, with the signs and attributes that
// hold them hidden (typed-marks.ts); a callout says its kind; and a heading that says again what the page's own title says is not shown.
//
// Rules:
// - A-Suggestion-Stays-Whole: an edit of the writer's leaves each suggestion as one that can
//   be accepted or declined, or takes it out signs and all. An edit that can do neither, such
//   as a new paragraph begun inside one, is not made, and the writer is told;
// - One-Press-One-Letter: the caret passes hidden signs with the letter beside them, and never
//   stands in one;
// - A-Cell-Is-No-Different: the words of a table's cell are held to the same, in the cell's own
//   editor (note-editor/cells.ts), and drawn the same while no caret is in it;
// - in the raw HTML, and in a table's own HTML, all of it is text like the rest.
import { ChangeSet, EditorSelection, EditorState, Prec, RangeSet, StateEffect, StateField, Transaction, type Extension, type Range, type TransactionSpec } from '@codemirror/state';
import { Decoration, EditorView, keymap, type DecorationSet } from '@codemirror/view';
import { decode, textOf } from '../../librarian/html-note.ts';
import { partsOf, settleTyped, typedMarks, typedWords, type Part, type TypedMark } from '../../librarian/typed-marks.ts';
import { chain, changeList } from '../../note-editor/chain.ts';
import { copying } from '../../note-editor/clipboard.ts';
import { backspace, deleteForward, deleteRange, type Edit } from '../../note-editor/edits.ts';
import type { Elem, Model } from '../../note-editor/model.ts';
import { draftField, setDraft } from '../../note-editor/draft.ts';
import { typing } from '../../note-editor/draft-edits.ts';
import { dressing, inCells, linkLook, outOfSight, type NoteHost } from '../../note-editor/host.ts';
import { moveLeft, moveRight } from '../../note-editor/motion.ts';
import { lineBreak } from '../../note-editor/markup.ts';
import { applyChanges, type Change } from '../../note-editor/patch.ts';
import { sanitise, textBlocks } from '../../note-editor/sanitise.ts';
import { inSource, modelField, reshape, throughCell, trusted } from '../../note-editor/state.ts';
import { GapWidget, TextWidget } from '../../note-editor/widgets.ts';
import { linksIn } from '../wiki/links.ts';
import { lettersBefore, type Span } from './note-places.ts';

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
  /** What a suggestion's words are drawn as, after it, so that a letter the editor draws for an entity is among them. */
  words: DecorationSet;
  atomic: RangeSet<Decoration>;
  /** Where the note goes on after a heading that only says its title, and where that heading ends; 0 when it is shown. */
  first: number;
  headed: number;
}

const NONE: Shown = { marks: [], signs: [], deco: Decoration.none, words: Decoration.none, atomic: RangeSet.empty, first: 0, headed: 0 };
const hidden = Decoration.replace({});
const APART = 'hoard-typed-apart';
const apart = Decoration.replace({ widget: new TextWidget('', APART) });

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
  const first = Math.min(next?.from ?? Infinity, blocks[0]?.from ?? Infinity);
  return first === Infinity || first < heading.from ? 0 : first;
}

/** Where the note's own first heading ends, when it only says the page's title; 0 when it says more. */
const titleEnds = (model: Model, title: string): number => afterTitle(model, title) && model.runs[0]!.block.to;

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

/** Whether a sign parts two of a suggestion's words: those that stand for others, and a comment on them, keep clear of what they follow. */
const parts = (mark: TypedMark, end: number) => (end === mark.now?.[0] && !!mark.was) || end === mark.note?.[0];

/** A suggestion's signs out of sight. */
const typedSigns = (model: Model, mark: TypedMark): Range<Decoration>[] => shownParts(model, mark).filter(({ part }) => part === 'sign')
  .map(({ span }) => (parts(mark, span[1]) ? apart : hidden).range(...span));

const typedParts = (model: Model, mark: TypedMark): Range<Decoration>[] => shownParts(model, mark).filter(({ part }) => part !== 'sign')
  .map(({ part, span }) => Decoration.mark({ ...PARTS[part], inclusive: true }).range(...span));

/** Wraps the letters from `off` to `end` of some words, each stretch of text in a wrapper of its own. */
function wrap(words: Node, off: number, end: number, tagName: string, attributes: Record<string, string>): HTMLElement[] {
  const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  const out: HTMLElement[] = [];
  let at = 0;
  for (const node of nodes) {
    const size = node.data.length;
    const [from, to] = [Math.max(off - at, 0), Math.min(end - at, size)];
    at += size;
    if (from >= to) continue;
    if (to < size) node.splitText(to);
    const own = from ? node.splitText(from) : node;
    const around = document.createElement(tagName);
    for (const [name, value] of Object.entries(attributes)) around.setAttribute(name, value);
    own.replaceWith(around);
    around.append(own);
    out.push(around);
  }
  return out;
}

/** The suggestions typed in words that no editor draws, drawn as in the text, and with a host the links typed in them. */
function dress(words: Node, source: string, host: NoteHost | null): void {
  const off = (byte: number) => lettersBefore(source, byte, !host);
  for (const { off: at, len, target } of host ? linksIn([source]) : []) {
    const { class: name, attributes } = linkLook(host!, { name: decode(target) });
    wrap(words, off(at), off(at + len), 'span', { class: name, ...attributes });
  }
  for (const { mark, part, span } of typedMarks(source).flatMap((mark) => partsOf(source, mark).map((p) => ({ mark, ...p })))) {
    const [first] = wrap(words, off(span[0]), off(span[1]), PARTS[part].tagName, { class: PARTS[part].class });
    if (part !== 'sign' || !parts(mark, span[1])) continue;
    const gap = document.createElement('span');
    gap.className = APART;
    first?.before(gap);
  }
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
  const lines = callouts(model);
  if (!all.length && !first && !lines.length) return NONE;
  const signs = drawn.flatMap(({ mark }) => partsOf(model.source, mark))
    .flatMap(({ part, span: [from, to] }) => (part === 'sign' && from < to ? [{ from, to }] : []));
  const atomic = signs.map(({ from, to }) => hidden.range(from, to));
  const next = model.runs[1];
  // a checkbox is on the line of its words, and an empty line of the editor's starts on the tag before it
  const upTo = next?.from === first ? next.task?.from ?? (next.from === next.to ? first - 1 : first) : first;
  const title = first ? [Decoration.replace({ widget: new GapWidget(), block: true, inclusiveStart: true, inclusiveEnd: next?.from !== first }).range(0, upTo)] : [];
  return {
    marks: all.map(({ from, to }) => ({ from, to })), signs, first, headed: titleHides ? titleEnds(model, state.field(titleField)) : 0,
    deco: Decoration.set([...title, ...lines, ...drawn.flatMap(({ mark }) => [...addedLines(model, mark), ...typedSigns(model, mark)])], true),
    words: Decoration.set(drawn.flatMap(({ mark }) => typedParts(model, mark)), true),
    atomic: RangeSet.of([...title, ...atomic], true),
  };
}

const isTyping = (tr: Transaction) => tr.isUserEvent('input') || tr.isUserEvent('delete') || tr.isUserEvent('move');

/** Whether a change is plain letters that no sign, tag or link could be made or broken by, so that what is drawn only moves. */
const isPlain = (tr: Transaction, { signs }: Shown) => changeList(tr.changes).every(({ from, to, insert }) => /^[\p{L}\p{N} .,;'"]*$/u.test(insert + tr.startState.sliceDoc(from, to))
  && !signs.some((sign) => sign.from < to && sign.to > from));

function moved(was: Shown, { changes }: Transaction): Shown {
  const move = ({ from, to }: Span) => ({ from: changes.mapPos(from, 1), to: changes.mapPos(to, -1) });
  return { marks: was.marks.map(move), signs: was.signs.map(move), deco: was.deco.map(changes), words: was.words.map(changes), atomic: was.atomic.map(changes), first: was.first && changes.mapPos(was.first, -1), headed: was.headed };
}

const isLive = (state: EditorState) => !!state.field(modelField, false);

export const shownField = StateField.define<Shown>({
  create: (state) => read(state, true),
  update(was, tr) {
    const retitled = tr.effects.some((e) => e.is(titled));
    const live = isLive(tr.state);
    if (!tr.docChanged && !retitled && live === isLive(tr.startState)) return was;
    // a line begun or emptied is drawn from another place
    const next = live && isLive(tr.startState) && tr.state.field(modelField);
    const sameLines = next && (next.edited ?? next.editedTable);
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

/** Where the heading ends that the page does not show, as it only says the title; 0 when there is none. The raw HTML shows it, and it says no more there. */
export const titleHeading = (state: EditorState, model: Model): number =>
  isLive(state) ? state.field(shownField, false)?.headed ?? 0 : titleEnds(model, state.field(titleField, false) ?? '');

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

/** The words selected, clear of the hidden signs beside them, which stand at the same place on the screen. */
function tight({ signs }: Shown, { from, to }: Span): Span {
  const start = signs.reduce((at, s) => (s.from <= at && at <= s.to ? s.to : at), from);
  const end = signs.reduceRight((at, s) => (s.from <= at && at <= s.to ? s.from : at), to);
  return { from: Math.min(start, end), to: end };
}

/** A selection as the writer sees it: a suggestion with all its words in it is in it signs and all, and any other sign beside its ends is not. */
function whole(shown: Shown, sel: Span): Span {
  const seen = tight(shown, sel);
  const held = shown.marks.filter((m) => {
    const words = tight(shown, m);
    return within(seen, words) && words.from < words.to;
  });
  return { from: Math.min(seen.from, ...held.map((m) => m.from)), to: Math.max(seen.to, ...held.map((m) => m.to)) };
}

/** The words of a stretch of the note, clear of the signs beside them. */
export const wordsOf = (state: EditorState, span: Span): Span => (span.from < span.to ? tight(state.field(shownField), span) : span);

/** The selection of a move with neither end in a hidden sign or in the title: an arrow takes the next letter with it. */
function keptOut(tr: Transaction, shown: Shown, model: Model): Transaction | readonly [Transaction, TransactionSpec] {
  const { signs, first } = shown;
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
  const sel = from === to ? { from, to } : whole(shown, { from: Math.min(from, to), to: Math.max(from, to) });
  const [start, end] = from <= to ? [sel.from, sel.to] : [sel.to, sel.from];
  return start === anchor && end === head ? tr : [tr, { selection: EditorSelection.single(start, end), sequential: true }];
}

const afterEdit = (model: Model, edit: Edit) => model.read(applyChanges(model.source, edit.changes));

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
  const sign = signsAt(signs, forward ? all.from + 1 : all.to - 1);
  if (!sign || !within(sign, all)) return null;
  return forward ? deleteForward(model, sign.to) : backspace(model, sign.from);
}

/** The signs in a note that belong to no suggestion. */
const strays = (html: string) => typedMarks(html).reduceRight((text, m) => text.slice(0, m.start) + text.slice(m.end), html).match(/\{|\}/g)?.length ?? 0;

const spec = (edit: Edit, tr: Transaction): TransactionSpec => ({
  changes: edit.changes, selection: { anchor: edit.cursor }, userEvent: tr.annotation(Transaction.userEvent), scrollIntoView: true, annotations: trusted.of(true),
});

/** The writer's delete, as one that leaves suggestions whole; null when it is that already. */
function guardedDelete(tr: Transaction, model: Model, shown: Shown, raw: readonly Change[]): Edit | null {
  const { from, to } = tr.startState.selection.main;
  const touched = (all: Span) => shown.marks.some((m) => meets(m, all));
  if (from < to) return touched({ from, to }) ? withEmptied(model, deletedAround(model, shown, { from, to })) : null;
  const all = { from: raw[0]!.from, to: raw.at(-1)!.to };
  // a line joined to the one before it moves its suggestions as they are; the tags a delete leaves standing in one are no line's
  if (raw.some((c) => c.insert) || !touched(all) || !model.runs.some((run) => within(run, all))) return null;
  return withEmptied(model, pastSigns(model, shown, all, tr.isUserEvent('delete.forward')) ?? deletedAround(model, shown, all));
}

/** Whether a suggestion cannot be accepted, or cannot be declined. */
const isStuck = (html: string, mark: TypedMark) => (['accept', 'decline'] as const).some((verdict) => 'why' in settleTyped(html, mark, verdict));
/** How many of the suggestions these places are in the midst of are so. */
const stuckAt = (html: string, places: readonly Span[]) => typedMarks(html).filter((m) => places.some((p) => m.start < p.to && p.from < m.end && !(p.from <= m.start && m.end <= p.to)) && isStuck(html, m)).length;

/** Whether an edit would leave a sign without its other half, or tags that pair up with none in a suggestion's words. */
function cuts(tr: Transaction, { marks, signs }: Shown, raw: readonly Change[]): boolean {
  const tagged = raw.some((c) => c.insert.includes('<') || tr.startState.sliceDoc(c.from, c.to).includes('<'));
  const all = { from: raw[0]!.from, to: raw.at(-1)!.to };
  if (!raw.some((c) => signs.some((s) => meets(s, c))) && !(tagged && marks.some((m) => m.from < all.to && all.from < m.to))) return false;
  const [was, now] = [tr.startState.sliceDoc(), tr.newDoc.toString()];
  const put: Span[] = [];
  tr.changes.iterChanges((_a, _b, from, to) => put.push({ from, to }));
  return strays(now) > strays(was) || (tagged && stuckAt(now, put) > stuckAt(was, raw));
}

/** Whether an edit begins a link round words with a part of a suggestion in them, or of its words, which the link would cut in two once it is finished. */
function linksPart(tr: Transaction): boolean {
  const draft = tr.effects.find((e) => e.is(setDraft))?.value;
  if (draft?.origin.kind !== 'words' || tr.startState.field(draftField, false)) return false;
  const { doc } = tr.startState;
  const [now, { from, to }] = [tr.newDoc.toString(), draft];
  const link = `<a href="">${now.slice(draft.bar! + 1, to)}</a>`;
  return stuckAt(now.slice(0, from) + link + now.slice(to), [{ from, to: from + link.length }]) > stuckAt(doc.toString(), [tr.startState.selection.main]);
}

/** Why an edit was not made: it would cut a suggestion in two, or format it so that it could not be settled, or change the heading that is not shown. */
export type Refused = 'split' | 'format' | 'title';

/** An edit that reaches the heading not shown: a key that goes back from the first line has nothing before it, and another is not made. */
function offTitle(tr: Transaction, model: Model, { signs }: Shown, tell: (why: Refused) => void): TransactionSpec | readonly TransactionSpec[] {
  const { empty, head } = tr.startState.selection.main;
  if (!empty || !tr.isUserEvent('delete.backward')) {
    tell('title');
    return [];
  }
  const start = signs.reduceRight((at, s) => (s.to === at ? s.from : at), head);
  const edit = backspace({ ...model, runs: model.runs.slice(1) }, start);
  return edit.changes.length ? spec(edit, tr) : [];
}

/** The writer's edit as it may be made: suggestions whole or gone, and the heading not shown left alone. */
function guardEdit(tr: Transaction, model: Model, shown: Shown, tell: (why: Refused) => void): Transaction | TransactionSpec | readonly TransactionSpec[] {
  const raw = changeList(tr.changes);
  const edit = tr.isUserEvent('delete') ? guardedDelete(tr, model, shown, raw) : null;
  const caret = edit?.cursor ?? tr.newSelection.main.head;
  if (caret < shown.headed || (edit?.changes ?? raw).some((c) => c.from < shown.headed)) return offTitle(tr, model, shown, tell);
  if (edit) return edit.changes.length ? spec(edit, tr) : [];
  if (linksPart(tr)) {
    tell('format');
    // what the writer types on is a note's name, and goes in place of no words
    return { selection: { anchor: tr.startState.selection.main.to } };
  }
  if (!cuts(tr, shown, raw)) return tr;
  tell(tr.isUserEvent('input.format') || tr.isUserEvent('input.complete') ? 'format' : 'split');
  return [];
}

function guard(tr: Transaction, tell: (why: Refused) => void): Transaction | TransactionSpec | readonly TransactionSpec[] {
  const shown = tr.startState.field(shownField, false);
  const model = tr.startState.field(modelField, false);
  if (!shown || !model || !(shown.marks.length || shown.first)) return tr;
  // done in a cell, where it was held to this, or to a whole row or column
  if (tr.effects.some((e) => e.is(throughCell) || e.is(reshape))) return tr;
  if (!tr.docChanged) return tr.selection ? keptOut(tr, shown, model) : tr;
  return isTyping(tr) && !inSource(tr.startState) ? guardEdit(tr, model, shown, tell) : tr;
}

/** Whether what is pasted begins a line of its own. */
function hasLines(data: DataTransfer | null): boolean {
  const html = data?.getData('text/html');
  const [first, more] = html ? sanitise(html) : textBlocks(data?.getData('text/plain') ?? '');
  return !!more || (!!first && first.tag !== 'p');
}

/**
 * Words selected across a suggestion's end go before what is put in their place, as a delete of
 * their own. True when nothing is to be put there, as it would begin a line in what is left of one.
 */
function clearFirst(view: EditorView, lines: boolean, tell: (why: Refused) => void): boolean {
  const { from, to } = view.state.selection.main;
  const shown = view.state.field(shownField, false);
  if (from === to || view.state.readOnly || !shown?.marks.some((m) => meets(m, { from, to }))) return false;
  const tr = view.state.update({ changes: { from, to }, userEvent: 'delete.selection' });
  const at = tr.newSelection.main.head;
  if (lines && typedMarks(tr.newDoc.toString()).some((m) => m.start < at && at < m.end)) {
    tell('split');
    return true;
  }
  view.dispatch(tr);
  return false;
}

/** A line made for the caret above a table, or another block, that the note begins with under its title: nothing else that is shown could hold what is put there. */
function lineAbove(view: EditorView): void {
  const { state } = view;
  const { empty, head } = state.selection.main;
  const block = state.field(modelField, false)?.blocks.find((b) => b.from === head);
  if (!block || !empty || head !== state.field(shownField).first || state.readOnly || inSource(state)) return;
  view.dispatch({ changes: { from: head, insert: `<p></p>${lineBreak(state.field(modelField), block)}` }, selection: { anchor: head + 3 }, userEvent: 'input.type', annotations: trusted.of(true) });
}

/** What is copied: a suggestion's signs only with all of it, and none of them where the words are to be read. */
function toCopy(model: Model, sel: Span, asRead: boolean): { model: Model; sel: Span } {
  const signs = typedMarks(model.source).filter((m) => m.start < sel.to && sel.from < m.end && (asRead || !(sel.from <= m.start && m.end <= sel.to)))
    .flatMap((m) => partsOf(model.source, m)).flatMap(({ part, span: [from, to] }) => (part === 'sign' && from < to ? [{ from, to, insert: '' }] : []));
  if (!signs.length) return { model, sel };
  const gone = ChangeSet.of(signs, model.source.length);
  return { model: model.read(applyChanges(model.source, signs)), sel: { from: gone.mapPos(sel.from), to: gone.mapPos(sel.to) } };
}

/** `title`: what the page is called. `tell`: an edit was not made, and why. */
export function noteSigns(title: string, tell: (why: Refused) => void): Extension {
  const signs = signsOf(tell);
  return [titleField.init(() => title), signs, inCells.of([titleField, signs]), dressing.of(dress)];
}

const signsOf = (tell: (why: Refused) => void): Extension => [
  shownField, outOfSight.of((state) => state.field(shownField, false)?.signs ?? []), copying.of(toCopy), Prec.high(EditorState.transactionFilter.of((tr) => guard(tr, tell))),
  Prec.highest([
    keymap.of([{ key: 'Enter', run: (view) => clearFirst(view, true, tell), shift: (view) => clearFirst(view, false, tell) }]),
    // an address pasted over words makes a link of them
    EditorView.domEventHandlers({ paste: (event, view) => {
      const text = event.clipboardData?.getData('text/plain') ?? '';
      if (text || event.clipboardData?.getData('text/html')) lineAbove(view);
      return !/^\s*(?:https?:|mailto:)\S+\s*$/i.test(text) && clearFirst(view, hasLines(event.clipboardData), tell);
    } }),
    // words composed there have no place to be put in after they are begun
    EditorView.domEventObservers({ compositionstart: (_event, view) => { lineAbove(view); } }),
    EditorView.inputHandler.of((view, from, to, insert) => {
      const doc = view.state.doc;
      if (from === to) lineAbove(view);
      // a [ makes a link of the words where it can, and replaces none
      else if (insert !== '[' || !typing(view.state, { from, to }, insert)) clearFirst(view, false, tell);
      if (view.state.doc === doc) return false;
      const at = view.state.selection.main.head;
      view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, userEvent: 'input.type' });
      return true;
    }),
  ]),
];
