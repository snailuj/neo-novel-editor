// What hangs under a link: the list of notes while its name is typed, one line while its words
// are, and once it is finished where it leads, with its buttons. The focus stays in the text,
// and the text box tells a screen reader which row the keys would choose. For a link in a table
// it is the cell's editor that has this, not the note's.

import { Prec, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, getTooltip, repositionTooltips, showTooltip, tooltips, type Rect, type Tooltip, type TooltipView } from '@codemirror/view';
import { outsideCells, placeField } from './cell-state.ts';
import { currentLink, rowOf, whyNot } from './draft-edits.ts';
import { describe, draftField, highlighted, leadsTo, readDraft, rowsOf, wordsFor, type Row } from './draft.ts';
import { factsOf, isUnused, noteHost, notesSeen, type NoteHit, type NoteHost } from './host.ts';
import { choose, openHere, removeHere, startLink } from './links.ts';
import { held } from './mend.ts';
import { PHONE } from './phone.ts';
import { dropRest, onPress } from './press.ts';
import { modelField } from './state.ts';

const LIST = "hne-link-list";
const optionId = (index: number): string => `hne-link-option-${index}`;

const MAC = /Mac|iP(?:hone|ad|od)/.test(globalThis.navigator?.platform ?? "");
const chord = (key: string): string => (MAC ? `\u2318${key}` : `Ctrl+${key}`);

function make<K extends keyof HTMLElementTagNameMap>(parent: Element, tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const el = parent.appendChild(parent.ownerDocument.createElement(tag));
  if (className) el.className = className;
  el.textContent = text;
  return el;
}

/** A key and what it does. */
function legend(parent: Element, key: string, does: string): void {
  const pair = make(parent, "span", "hne-key");
  make(pair, "kbd", "", key);
  pair.append(` ${does}`);
}

/** The box of something that hangs. A press on it leaves the caret and the focus in the text. */
function boxOf(view: EditorView, className: string): HTMLElement {
  const dom = view.dom.ownerDocument.createElement("div");
  dom.className = `hne-hanging ${className}`;
  dom.addEventListener("mousedown", (event) => event.preventDefault());
  return dom;
}

/** Where a box says why the link cannot be finished, which a screen reader hears as it comes. */
function whyIn(view: EditorView, parent: Element): () => void {
  const why = make(parent, "p", "hne-why");
  if (!parent.hasAttribute("role")) why.setAttribute("role", "status");
  return () => {
    const said = view.state.field(whyNot);
    if (why.textContent === said) return;
    why.textContent = said;
    // the box has another size now, and so another place
    repositionTooltips(view);
  };
}

// ---- the list ----------------------------------------------------------------------------

/** A name with the letters that were typed picked out. */
function marked(parent: Element, name: string, ranges: NoteHit["ranges"] = []): void {
  let at = 0;
  for (const [from, to] of ranges) {
    parent.append(name.slice(at, from));
    make(parent, "b", "hne-row-hit", name.slice(from, to));
    at = to;
  }
  parent.append(name.slice(at));
}

const isMail = (href: string): boolean => /^mailto:/i.test(href);

function fillRow(li: Element, row: Row): void {
  const name = make(li, "span", "hne-row-name");
  const detail = make(li, "span", "hne-row-detail");
  const say = (main: string, side: string) => { name.append(main); detail.append(side); };
  switch (row.kind) {
    case "note": {
      const { title, alias, ranges } = row.note;
      const facts = factsOf(row.note);
      marked(name, title, alias === undefined ? ranges : []);
      if (alias !== undefined) {
        detail.append("Also called ");
        marked(detail, alias, ranges);
        detail.append(facts && ", ");
      }
      detail.append(facts);
      break;
    }
    case "web": return isMail(row.href) ? say(`Email ${row.shown}`, "Opens in your mail program") : say(`Web page ${row.shown}`, "Opens in the browser");
    case "none": return say(`Link to "${row.name}"`, "No note yet");
    case "unlink": return say("Remove this link", "The words stay");
  }
}

function listView(view: EditorView): TooltipView {
  const dom = boxOf(view, "hne-chooser");
  const ul = make(dom, "ul", "hne-rows");
  ul.id = LIST;
  ul.setAttribute("role", "listbox");
  ul.setAttribute("aria-label", "Notes to link to");
  const sayWhy = whyIn(view, dom);
  const keys = make(dom, "p", "hne-keys");
  for (const [key, does] of [["Enter", "link"], ["Tab", "complete"], ["|", "other words"], ["Esc", "cancel"]] as const) legend(keys, key, does);

  let rows: readonly Row[] = [];
  const draw = () => {
    if (readDraft(view.state)?.part !== "name") return;
    sayWhy();
    rows = rowsOf(view.state);
    const on = highlighted(view.state);
    ul.replaceChildren();
    rows.forEach((row, i) => {
      const li = make(ul, "li", `hne-row hne-row-${row.kind}`);
      li.id = optionId(i);
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(i === on));
      fillRow(li, row);
    });
    // only the list scrolls: scrollIntoView() would move the page as well
    const li = ul.children[on] as HTMLElement | undefined;
    if (li) ul.scrollTop = Math.min(li.offsetTop, Math.max(ul.scrollTop, li.offsetTop + li.offsetHeight - ul.clientHeight));
  };
  onPress(ul, (event) => {
    const li = (event.target as Element).closest("li");
    const row = li && rows[[...ul.children].indexOf(li)];
    if (row) choose(view, row);
  });
  draw();
  return { ...hung(view, dom, draw), mount: () => { draw(); view.state.facet(noteHost).readNotes?.(); } };
}

// ---- the line under the words, and a finished link's strip -------------------------------

function wordsView(view: EditorView): TooltipView {
  const dom = boxOf(view, "hne-strip hne-words-strip");
  dom.setAttribute("role", "status");
  const lead = make(dom, "span", "hne-strip-lead");
  legend(dom, "Enter", "to finish");
  const sayWhy = whyIn(view, dom);
  const draw = () => {
    sayWhy();
    const r = readDraft(view.state);
    const row = r?.part === "words" ? leadsTo(view.state, r) : null;
    if (!r || !row) return;
    lead.replaceChildren();
    make(lead, "span", "hne-quiet", "Leads to ");
    lead.append(describe(row));
    if (!r.words.trim() && row.kind !== "unlink") make(lead, "span", "hne-quiet", `, shown as "${wordsFor(row)}"`);
  };
  draw();
  return hung(view, dom, draw);
}

/** What there is to say of where a link leads, besides its name. */
function restOf(host: NoteHost, row: Row): string {
  if (row.kind === "note") return factsOf(row.note);
  if (row.kind === "none") return isUnused(host) ? "no note yet" : "";
  return row.kind === "web" && /^https?:/i.test(row.href) ? "a web page" : "";
}

function linkView(view: EditorView): TooltipView {
  const dom = boxOf(view, "hne-strip hne-link-strip");
  dom.setAttribute("role", "group");
  dom.setAttribute("aria-label", "This link");
  const lead = make(dom, "span", "hne-strip-lead");
  const buttons = make(dom, "span", "hne-strip-buttons");
  const button = (label: string, key: string, answer: () => void) => {
    const el = make(buttons, "button", "hne-strip-button", label);
    el.type = "button";
    if (key) make(el, "kbd", "", key);
    onPress(el, answer);
    return el;
  };
  /** The caret goes back to the text, which gets none of what is left of the press. */
  const change = (run: (view: EditorView) => boolean) => () => {
    dropRest(view);
    view.focus();
    run(view);
  };
  button("Open", chord("Enter"), () => { openHere(view); });
  const changes = [button("Edit", chord("K"), change(startLink)), button("Remove link", "", change(removeHere))];
  dom.addEventListener("keydown", (event) => { if (event.key === "Escape" && fromStrip(view)) event.preventDefault(); });
  const draw = () => {
    const { state } = view;
    const link = currentLink(state);
    if (!link) return;
    const row = rowOf(state, link);
    const facts = restOf(state.facet(noteHost), row);
    lead.replaceChildren();
    make(lead, "span", "hne-quiet", "Leads to ");
    lead.append(row.kind === "none" ? row.name : describe(row));
    if (facts) make(lead, "span", "hne-quiet", `, ${facts}`);
    for (const el of changes) el.hidden = state.readOnly;
  };
  draw();
  return hung(view, dom, draw);
}

/** The strip under a finished link, when there is one. */
function stripOf(view: EditorView): HTMLElement | null {
  const tip = view.state.facet(showTooltip).find((t) => t?.create === linkView);
  return tip ? (getTooltip(view, tip)?.dom ?? null) : null;
}

function toStrip(view: EditorView): boolean {
  const first = stripOf(view)?.querySelector("button");
  first?.focus();
  return !!first;
}

function fromStrip(view: EditorView): boolean {
  const on = stripOf(view)?.contains(view.dom.ownerDocument.activeElement) ?? false;
  if (on) view.focus();
  return on;
}

// ---- which one hangs, and where ----------------------------------------------------------

function hangs(state: EditorState): Tooltip | null {
  // a cell's own editor has it
  if (state.field(placeField, false)) return null;
  const r = readDraft(state);
  if (r) return r.part === "outside" ? null : { pos: r.draft.from, end: r.draft.to, create: r.part === "name" ? listView : wordsView };
  const link = currentLink(state);
  return link && { pos: link.from, end: link.closeFrom, create: linkView };
}

/** What that goes by. */
const CHANGES = [draftField, placeField, modelField, held, "selection", "doc"] as const;

/** Below or above all the lines of a link, in line with its start. */
function round(view: EditorView, { pos, end = pos }: Tooltip): Rect | null {
  const start = view.coordsAtPos(pos, 1);
  if (!start) return null;
  const last = view.coordsAtPos(end, -1) ?? start;
  return { left: start.left, right: start.left, top: Math.min(start.top, last.top), bottom: Math.max(start.bottom, last.bottom) };
}

const hung = (view: EditorView, dom: HTMLElement, draw: () => void): TooltipView => ({
  dom,
  offset: { x: 0, y: 4 },
  update: ({ transactions }) => { if (transactions.length) draw(); },
  // with no place on the screen it is not shown
  getCoords: () => {
    const tip = hangs(view.state);
    return (tip && round(view, tip)) as Rect;
  },
});

/** How far what hangs stays from the edges of its room, in pixels. */
const MARGIN = 8;

/** The part of the window that nothing round the note cuts off, its scroll bars left out. All that hangs has to stay in it. */
function roomRound(view: EditorView): Rect {
  const { documentElement, defaultView } = view.dom.ownerDocument;
  const room = { left: 0, top: 0, right: documentElement.clientWidth, bottom: documentElement.clientHeight };
  const note = view.dom.parentElement?.closest(".hne-editor") ?? view.dom;
  for (let el = note.parentElement; el && el !== documentElement; el = el.parentElement) {
    if (defaultView!.getComputedStyle(el).overflowY === "visible") continue;
    const box = el.getBoundingClientRect();
    const scale = box.width / el.offsetWidth || 1;
    const [left, top] = [box.left + el.clientLeft * scale, box.top + el.clientTop * scale];
    room.left = Math.max(room.left, left);
    room.top = Math.max(room.top, top);
    room.right = Math.min(room.right, left + el.clientWidth * scale);
    room.bottom = Math.min(room.bottom, top + el.clientHeight * scale);
  }
  return { left: room.left + MARGIN, top: room.top + MARGIN, right: room.right - MARGIN, bottom: room.bottom - MARGIN };
}

const SAID = { "aria-autocomplete": "list", "aria-haspopup": "listbox", "aria-controls": LIST };

/** Tells a screen reader that there is a list, and which row the keys would choose. */
const said = EditorView.contentAttributes.compute([...CHANGES, notesSeen], (state): Record<string, string> =>
  hangs(state)?.create === listView ? { ...SAID, ...(rowsOf(state).length && { "aria-activedescendant": optionId(highlighted(state)) }) } : {});

const tinted = Decoration.mark({ class: "hne-draft" });
const sign = Decoration.mark({ class: "hne-draft-sign" });

/** The draft as one piece, with its signs quieter than what is typed. */
const tint = EditorView.decorations.compute([draftField, "doc"], (state) => {
  const draft = state.field(draftField);
  if (!draft) return Decoration.none;
  const { from, bar, to, marker } = draft;
  return Decoration.set([tinted.range(from, to), sign.range(from, from + marker), ...(bar === null ? [] : [sign.range(bar, bar + 1)])], true);
});

/** For the note, and for the editor in a table's cell. It goes before that one's own keys. */
export const chooser: Extension = PHONE ? [] : [
  showTooltip.compute(CHANGES, hangs),
  said,
  // marks of a lower precedence go round the others
  Prec.low(tint),
  tooltips({ tooltipSpace: roomRound }),
  Prec.highest(outsideCells([{ key: "Tab", run: toStrip }, { key: "Escape", run: fromStrip }])),
];

/** Has what hangs in a cell drawn outside its table, which scrolls sideways and would cut it off. */
export const hungFrom = (note: EditorView): Extension => tooltips({ parent: note.dom });
