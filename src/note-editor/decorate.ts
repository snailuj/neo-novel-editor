// Live mode's picture of the source: markup hidden or swapped for what it
// means. A StateField, because only a field may replace line breaks and make
// block decorations.

import { RangeSet, StateField, type EditorState, type Extension, type Range as Ranged, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet, type WidgetType } from '@codemirror/view';
import { filledIn } from './filled.ts';
import { readGrid } from './grid.ts';
import { ARROW, linkLook, noteHost, notesSeen, outOfSight, type LinkLook, type NoteHost } from './host.ts';
import { isBare, type Elem, type Model, type Run } from './model.ts';
import { composed, composing, mayTick, modelField, revealed, showsSource } from './state.ts';
import { pieces, prevUnit } from './units.ts';
import { WIKI } from './wiki.ts';
import { TableWidget } from './table-widget.ts';
import { BlockWidget, BreakWidget, CheckboxWidget, entityWidget, GapWidget, HeadWidget, InlineWidget, TextWidget } from './widgets.ts';

interface Picture {
  deco: DecorationSet;
  /** What the cursor steps over as one thing. */
  atomic: DecorationSet;
  /** Only moved along since something being composed made, broke or renamed a typed link. */
  behind?: boolean;
}

interface Build {
  model: Model;
  source: string;
  host: NoteHost;
  seen: number;
  readOnly: boolean;
  ticks: boolean;
  /** What the page hides of the text. */
  away: readonly { from: number; to: number }[];
  deco: Ranged<Decoration>[];
  atomic: Ranged<Decoration>[];
}

function buildOf(state: EditorState): Build {
  const model = state.field(modelField);
  const away = state.facet(outOfSight).flatMap((spans) => spans(state));
  return { model, source: model.source, host: state.facet(noteHost), seen: state.field(notesSeen), readOnly: state.readOnly, ticks: mayTick(state), away, deco: [], atomic: [] };
}

const hidden = Decoration.replace({});

function swap(build: Build, from: number, to: number, deco: Decoration): void {
  if (to <= from) return;
  build.deco.push(deco.range(from, to));
  build.atomic.push(deco.range(from, to));
}

const MARKS: Record<string, string> = {
  strong: "hne-strong", b: "hne-strong", em: "hne-em", i: "hne-em", code: "hne-code", kbd: "hne-code", samp: "hne-code",
  s: "hne-strike", del: "hne-strike", strike: "hne-strike", u: "hne-underline", ins: "hne-underline", mark: "hne-mark",
  sub: "hne-sub", sup: "hne-sup", small: "hne-small",
};

/** Inclusive, or a widget at either end of the words, such as a character reference's, would be drawn outside it. */
const over = (spec: { class: string; attributes?: Record<string, string> }): Decoration => Decoration.mark({ ...spec, inclusive: true });

function lookOf(elem: Elem, host: NoteHost): LinkLook | null {
  if (elem.tag === WIKI) return linkLook(host, { name: elem.attrs["name"]! });
  const href = elem.attrs["href"];
  return elem.tag === "a" && href !== undefined ? linkLook(host, { href }) : null;
}

/**
 * The arrow after a link's last word. A line break or a space after that word would put the arrow alone on a
 * line. It goes on the last stretch that nothing parts, or there would be one for each part.
 */
function drawArrow({ model, source, away, deco }: Build, run: Run, link: Elem): void {
  let last = prevUnit(model, run, link.closeFrom);
  while (last && last.from >= link.openTo) {
    const { from, to } = last;
    const sign = away.find((s) => s.from < to && to <= s.to);
    if (!sign && !/^(?:\s+|<w?br\b.*)$/is.test(source.slice(from, to))) {
      const parted = [...run.inlines.flatMap((e) => [e.closeFrom > to ? e.openTo : e.from, e.to]), ...away.map((s) => s.to)].filter((at) => at <= from);
      deco.push(over({ class: ARROW }).range(Math.max(link.openTo, ...parted), to));
      return;
    }
    last = prevUnit(model, run, sign ? sign.from : from);
  }
}

function drawInline(build: Build, run: Run, elem: Elem): void {
  const look = lookOf(elem, build.host);
  const name = look?.class ?? MARKS[elem.tag];
  if (!name) return;
  build.deco.push(over({ class: name, ...(look && { attributes: look.attributes }) }).range(elem.openTo, elem.closeFrom));
  if (look?.arrow) drawArrow(build, run, elem);
}

/** The checkbox holding a position, looked up when it is clicked. */
const checkboxAt = (model: Model, pos: number): Elem | undefined =>
  model.elements.find((e) => e.tag === "input" && e.from <= pos && pos < e.to);

function checkbox({ ticks, source }: Build, input: Elem): Decoration {
  const end = source.indexOf("\n", input.to);
  const task = `${input.from}:${source.slice(input.to, end < 0 ? source.length : end)}`;
  return Decoration.replace({ widget: new CheckboxWidget("checked" in input.attrs, ticks, task, checkboxAt, (v) => v.state.field(modelField)) });
}

function drawPieces(build: Build, run: Run): void {
  for (const piece of pieces(build.model, run)) {
    const text = build.source.slice(piece.from, piece.to);
    if (piece.kind === "tag" || piece.kind === "hidden") swap(build, piece.from, piece.to, hidden);
    else if (piece.kind === "entity") swap(build, piece.from, piece.to, Decoration.replace({ widget: entityWidget(text) }));
    else if (piece.kind === "space") swap(build, piece.from, piece.to, Decoration.replace({ widget: new TextWidget(" ", "hne-space") }));
    else if (piece.kind === "break") swap(build, piece.from, piece.from + 1, hidden);
    else drawAtom(build, piece.elem!);
  }
}

function drawAtom(build: Build, elem: Elem): void {
  if (elem.tag === "br") swap(build, elem.from, elem.to, Decoration.replace({ widget: new BreakWidget() }));
  else if (elem.tag === "wbr") swap(build, elem.from, elem.to, hidden);
  else if (elem.tag === "input" && elem.attrs["type"]?.toLowerCase() === "checkbox") swap(build, elem.from, elem.to, checkbox(build, elem));
  else swap(build, elem.from, elem.to, Decoration.replace({ widget: new InlineWidget(build.source.slice(elem.from, elem.to)) }));
}

function ancestors(elem: Elem): Elem[] {
  const out: Elem[] = [];
  for (let e = elem.parent; e; e = e.parent) out.push(e);
  return out;
}

/** Class and attributes of the line a run is shown on. */
function lineFor(run: Run): Decoration {
  const block = run.block;
  const around = ancestors(block);
  const classes = [`hne-line hne-${isBare(block) ? "p" : block.tag === "figcaption" ? "caption" : block.tag}`];
  const attributes: Record<string, string> = {};
  const quotes = around.filter((e) => e.tag === "blockquote").length + (block.tag === "blockquote" ? 1 : 0);
  if (quotes) classes.push("hne-quote");
  const li = block.tag === "li" ? block : around.find((e) => e.tag === "li");
  if (li) {
    const depth = around.filter((e) => e.tag === "ul" || e.tag === "ol").length;
    attributes["style"] = `--hne-depth:${Math.max(1, depth)}`;
    classes.push("hne-item");
    const first = block === li && li.parent && run.from === firstContent(run);
    if (first) {
      if (run.task) classes.push("hne-task-item");
      else if (li.parent!.tag === "ol") {
        classes.push("hne-number");
        const index = li.parent!.children.filter((c) => c.tag === "li").indexOf(li);
        attributes["data-number"] = String(Number(li.parent!.attrs["start"] ?? 1) + index);
      } else classes.push("hne-bullet");
    }
  }
  return Decoration.line({ class: classes.join(" "), attributes });
}

/** Where a block's own first run starts, to tell it from a run after a nested list. */
function firstContent(run: Run): number {
  const nested = run.block.children.find((c) => c.role === "flow" || c.role === "block" || c.role === "text");
  return nested && nested.from < run.from ? -1 : run.from;
}

/**
 * Where a run's line starts. CodeMirror cannot measure an empty line between
 * two block widgets, so an empty run's line also takes the last character of
 * the open tag before it, hidden.
 */
function lineStart(run: Run): number {
  const start = run.task ? run.task.from : run.from;
  return start === run.to && start > 0 ? start - 1 : start;
}

function drawRun(build: Build, run: Run): void {
  const start = lineStart(run);
  if (!run.task && start < run.from && run.from === run.to) build.deco.push(hidden.range(start, run.from));
  const line = lineFor(run);
  build.deco.push(line.range(start));
  if (run.pre) {
    for (let i = build.source.indexOf("\n", run.from); i >= 0 && i < run.to; i = build.source.indexOf("\n", i + 1)) {
      build.deco.push(line.range(i + 1));
    }
  }
  if (run.task) swap(build, run.task.from, run.from, checkbox(build, run.task));
  for (const elem of run.inlines) {
    if (elem.role !== "inline" || elem.isVoid || elem.closeFrom <= elem.openTo) continue;
    drawInline(build, run, elem);
  }
  drawPieces(build, run);
}

interface Item {
  from: number;
  to: number;
  run?: Run;
  block?: Elem;
}

function drawGap(build: Build, from: number, before: Item | null, after: Item | null): void {
  const to = !after ? build.source.length : after.run ? lineStart(after.run) : after.from;
  if (to <= from) return;
  const widget = before === null && from === 0 ? new HeadWidget(build.model.title, build.model.meta) : new GapWidget();
  // Exclusive where a run touches, so the cursor can sit at the run's edge.
  const gap = Decoration.replace({ widget, block: true, inclusiveStart: !before?.run, inclusiveEnd: !after?.run });
  build.deco.push(gap.range(from, to));
  // The cursor steps to where the text starts, past any tag character the next line hides.
  build.atomic.push(gap.range(from, after ? after.from : to));
}

/** A revealed block shows as lines of source. */
function drawSource(build: Build, item: Item): void {
  const line = Decoration.line({ class: "hne-line hne-source-block" });
  build.deco.push(line.range(item.from));
  for (let i = build.source.indexOf("\n", item.from); i >= 0 && i < item.to; i = build.source.indexOf("\n", i + 1)) {
    build.deco.push(line.range(i + 1));
  }
}

function blockWidget({ model, seen, readOnly }: Build, block: Elem): WidgetType {
  const source = model.source.slice(block.from, block.to);
  const table = block.tag === "table" && readGrid(source) !== null;
  return table ? new TableWidget(source, filledIn(model, block), seen, readOnly) : new BlockWidget(source, block.tag, seen);
}

function drawBlock(build: Build, block: Elem): void {
  swap(build, block.from, block.to, Decoration.replace({ widget: blockWidget(build, block), block: true }));
}

function picture(state: EditorState): Picture {
  const model = state.field(modelField);
  const build = buildOf(state);
  const items: Item[] = [
    ...model.runs.map((run) => ({ from: run.task ? run.task.from : run.from, to: run.to, run })),
    ...model.blocks.map((block) => ({ from: block.from, to: block.to, block })),
  ].sort((a, b) => a.from - b.from || a.to - b.to);
  let at = 0;
  let before: Item | null = null;
  for (const item of items) {
    if (item.from < at) continue;
    const shownAsSource = item.block && showsSource(state, item.block);
    if (shownAsSource) item.run = { from: item.from, to: item.to, block: item.block!, pre: true, task: null, inlines: [] };
    drawGap(build, at, before, item);
    if (shownAsSource) drawSource(build, item);
    else if (item.run) drawRun(build, item.run);
    else drawBlock(build, item.block!);
    before = item;
    at = item.to;
  }
  drawGap(build, at, before, null);
  return { deco: Decoration.set(build.deco, true), atomic: Decoration.set(build.atomic, true) };
}

/** The picture with just one run or table drawn again; everything else only moves. */
function redraw(value: Picture, tr: Transaction, start: number, end: number, draw: (build: Build) => void): Picture {
  const build = buildOf(tr.state);
  draw(build);
  const update = (set: DecorationSet, add: Ranged<Decoration>[]) =>
    set.map(tr.changes).update({ filterFrom: start, filterTo: end, filter: (from, to) => from < start || to > end, add, sort: true });
  return { deco: update(value.deco, build.deco), atomic: update(value.atomic, build.atomic) };
}

/** True when a change is to text being composed beside a link, and holds no markup. */
function composes(tr: Transaction): boolean {
  if (!composing(tr) || !tr.startState.field(composed, false)?.stood || !tr.state.field(composed)) return false;
  let plain = true;
  tr.changes.iterChanges((from, to, _a, _b, insert) => { plain &&= !/[<\n]|&lt;/.test(tr.startState.sliceDoc(from, to) + insert.toString()); });
  return plain;
}

/** Whether something other than the text and the notes it links to changes what is drawn. */
const turned = ({ startState, state }: Transaction): boolean =>
  startState.field(revealed, false) !== state.field(revealed, false) || startState.facet(noteHost) !== state.facet(noteHost) || startState.readOnly !== state.readOnly || mayTick(startState) !== mayTick(state);

/** Whether the notes that links lead to are not what they were. */
const relisted = ({ startState, state }: Transaction): boolean => startState.field(notesSeen, false) !== state.field(notesSeen);

/** Whether to leave the links as they are drawn: drawing one anew would end the composing. They are drawn when that is done. */
function waits(value: Picture, tr: Transaction): boolean {
  if (!tr.docChanged) return relisted(tr) && tr.state.field(composed) !== null;
  return composes(tr) && (value.behind === true || !tr.state.field(modelField).edited);
}

const pictureField = StateField.define<Picture>({
  create: picture,
  update(value, tr) {
    const same = !turned(tr);
    if (same && waits(value, tr)) return { deco: value.deco.map(tr.changes), atomic: value.atomic.map(tr.changes), behind: true };
    const anew = !same || relisted(tr);
    if (!tr.docChanged && !anew && !(value.behind && !tr.state.field(composed))) return value;
    if (anew || value.behind) return picture(tr.state);
    const { edited, editedTable } = tr.state.field(modelField);
    if (edited) return redraw(value, tr, lineStart(edited), edited.to, (build) => drawRun(build, edited));
    if (editedTable) return redraw(value, tr, editedTable.from, editedTable.to, (build) => drawBlock(build, editedTable));
    return picture(tr.state);
  },
  provide: (field) => [
    EditorView.decorations.from(field, (v) => v.deco),
    EditorView.atomicRanges.of((view) => view.state.field(field, false)?.atomic ?? RangeSet.empty),
  ],
});

export const decorations: Extension = [notesSeen, pictureField];

/** The two sets on screen, for checking one way of building them against another. */
export const pictureOf = (state: EditorState): DecorationSet[] => {
  const value = state.field(pictureField);
  return [value.deco, value.atomic];
};
