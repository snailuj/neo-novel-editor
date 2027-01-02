// Plain defaults, every colour and face from a custom property so a page can
// restyle the editor without knowing its internals.

import { EditorView } from '@codemirror/view';

const text = "var(--hne-text, #1f2328)";
const muted = "var(--hne-muted, #6e7781)";
const accent = "var(--hne-accent, #0969da)";
const codeBg = "var(--hne-code-bg, #f6f8fa)";
const border = "var(--hne-border, #d0d7de)";
const mono = "var(--hne-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)";

/** Small words on a tint, where the muted colour alone is too faint. */
const mutedOnTint = `color-mix(in srgb, ${text} 45%, ${muted})`;

/** How code and small letters look, in the text and in a cell at rest alike. */
const looks = {
  code: { fontFamily: mono, fontSize: "0.9em", backgroundColor: codeBg, borderRadius: "3px", padding: "0.1em 0.25em" },
  sub: { verticalAlign: "sub", fontSize: "0.8em" },
  sup: { verticalAlign: "super", fontSize: "0.8em" },
  small: { fontSize: "0.85em" },
};

const short = "linear-gradient(currentColor, currentColor)";

/**
 * An arrow up and to the right in the room after a link's last letter: two short lines, and a long one from corner to corner.
 * It is painted and is no letter, so no line breaks before it, and there is nothing to read out, copy or select.
 */
const arrow = {
  paddingInlineEnd: "0.75em",
  backgroundImage: `${short}, ${short}, linear-gradient(to bottom right, transparent calc(50% - 0.055em), currentColor calc(50% - 0.045em), currentColor calc(50% + 0.045em), transparent calc(50% + 0.055em))`,
  backgroundRepeat: "no-repeat",
  backgroundSize: "0.36em 0.1em, 0.1em 0.36em, 0.46em 0.46em",
};
/** Where each line of it stands, from the end of that room. */
const arrowAt = (end: "left" | "right", [across, down, long]: readonly [number, number, number]): string =>
  `${end} ${across}em top calc(50% - 0.19em), ${end} ${down}em top calc(50% - 0.06em), ${end} ${long}em top 50%`;

/** The room under the table that is typed in: the buttons' words in the middle of a button's height, and under them, in type this small, the lines there can be of what the strip has to say. */
const room = (em: number): string => `calc(var(--hne-press, 44px) / 2 + ${em} * (0.9em + 1.3em * var(--hne-table-said)))`;

/** A table and the cell being typed in: rules between the rows, a ring around the cell, and room under it for its buttons. */
const table = {
  // the room is the next line's until the keyboard is in the table (table-room.ts)
  // the text around it breaks long words anywhere, which would squeeze a column to a letter
  ".hne-table": { "--hne-table-said": "1", position: "relative", paddingBlockEnd: "16px", whiteSpace: "normal", overflowWrap: "break-word", wordBreak: "normal" },
  ".hne-table.hne-table-open": { paddingBlockEnd: room(0.8) },
  // a cell that is locked says more of itself
  ".hne-table-wordy": { "--hne-table-said": "2" },
  ".hne-table table": { borderCollapse: "collapse", width: "100%", fontVariantNumeric: "tabular-nums lining-nums" },
  // a table too wide for the page scrolls by itself, and does not widen the text's lines
  // it starts where the text does, and what it clips 6px before that, where the ring round a first cell stands
  ".hne-table-frame": { boxSizing: "border-box", overflowX: "auto", width: "0", minWidth: "calc(100% + 6px)", marginInlineStart: "-6px", paddingInlineStart: "6px" },
  // a row of blank cells is one line high too, so no row moves as the caret comes or goes
  ".hne-table td, .hne-table th": { boxSizing: "content-box", height: "1lh", padding: "4px 8px", verticalAlign: "top", textAlign: "start", cursor: "text" },
  // the line under a last line break shows without the caret too, for the same reason
  ".hne-table :is(td, th):has(> br:last-child)::after": { content: "'\\200b'" },
  // its first words stand under the text's
  ".hne-table tr > :first-child": { paddingInlineStart: "0" },
  ".hne-table td": { borderBlockStart: `1px solid ${border}` },
  ".hne-table th": { fontWeight: "inherit" },
  ".hne-table thead th": { fontSize: "0.85em", fontWeight: "400", color: muted, padding: "4px 8px" },
  ".hne-table code, .hne-table kbd, .hne-table samp": looks.code,
  ".hne-table sub": looks.sub,
  ".hne-table sup": looks.sup,
  ".hne-table small": looks.small,
  // a list's bullets stand inside its cell, as far in as the text's own
  ".hne-table ul, .hne-table ol": { margin: "0", paddingInlineStart: "1.6em" },
  ".hne-table caption": { color: muted, fontSize: "0.9em" },
  ".hne-table .hne-cell-locked": { cursor: "default" },
  ".hne-table:focus-within .hne-cell-on": { outline: `2px solid ${accent}`, outlineOffset: "-2px", borderRadius: "3px" },
  // a first cell's is clear of its letters
  ".hne-table:focus-within .hne-cell-on:first-child": { position: "relative", outlineColor: "transparent" },
  ".hne-table:focus-within .hne-cell-on:first-child::before": { content: "''", position: "absolute", inset: "0 0 0 -6px", outline: `2px solid ${accent}`, outlineOffset: "-2px", borderRadius: "3px", pointerEvents: "none" },
  ".hne-table .hne-cell-day": { whiteSpace: "nowrap" },
  // a draft status to choose: its button is as large as the cell, and a finger's width high
  ".hne-table tr:has(> td > .hne-choice) > td": { height: "32px", verticalAlign: "middle" },
  ".hne-table td:has(> .hne-choice)": { position: "relative" },
  ".hne-choice": { minHeight: "32px", padding: "0", font: "inherit", color: "inherit", textAlign: "start", background: "none", border: "none", cursor: "pointer" },
  ".hne-choice[hidden]": { display: "none" },
  ".hne-choice::after": { content: "''", position: "absolute", inset: "0" },
  ".hne-choice:hover .hne-choice-words": { color: accent },
  ".hne-choice[aria-disabled=true]": { cursor: "default", "& .hne-choice-words": { color: "inherit" } },
  // a cell with the caret has its own ring
  ".hne-choice:focus-visible": { outline: "none" },
  ".hne-cell-on > .hne-choice:focus-visible::after": { outline: "none" },
  ".hne-choice:focus-visible::after": { outline: `2px solid ${accent}`, outlineOffset: "-2px", borderRadius: "3px" },
  ".hne-choice-sign": { marginInlineStart: "8px", fontSize: "0.7em", color: muted },
  ".hne-choice-odd": { fontSize: "0.85em", color: muted },
  // what fills the table in is said in the room of the strip, and is out of its way while that shows
  ".hne-table:has(> .hne-table-foot:not(:empty))": { paddingBlockEnd: "8px" },
  ".hne-table-open:has(> .hne-table-foot:not(:empty))": { paddingBlockEnd: "0" },
  ".hne-table-open > .hne-table-foot": { minHeight: room(0.8) },
  ".hne-table-foot": { boxSizing: "border-box", margin: "0", padding: "8px 0", fontSize: "0.8em", lineHeight: "1.4", color: muted, borderBlockStart: `1px solid ${border}` },
  ".hne-table-foot:empty": { display: "none" },
  ".hne-table:focus-within > .hne-table-foot": { visibility: "hidden" },
  // on a status the strip has nothing to offer, and what the foot says is what is asked
  ".hne-table:has(.hne-choice:focus, .hne-choosing :focus)": {
    "& > .hne-table-foot": { visibility: "visible" },
    "& .hne-table-strip": { opacity: "0", pointerEvents: "none" },
  },
  // only read: a thinner, broken line, and no caret
  ".hne-table:focus-within .hne-cell-read": { outline: `1px dashed ${muted}`, outlineOffset: "-2px" },
  "&.hne-cell .cm-scroller": { overflow: "visible", lineHeight: "inherit" },
  // `pre-wrap` breaks lines where the resting cell does, so words stay put when it is clicked
  "&.hne-cell .cm-content": { padding: "0", whiteSpace: "pre-wrap", overflowWrap: "break-word", wordBreak: "normal" },
  "&.hne-cell .cm-line": { padding: "0" },
  ".hne-cell-read .cm-cursorLayer": { display: "none" },
  "&.hne-in-cell > .cm-scroller > .cm-selectionLayer": { display: "none" },
  // the room is kept for it, and what the dots open lies over the text below, so nothing moves
  ".hne-table-strip": { position: "absolute", top: `calc(100% - ${room(1)})`, insetInline: "0", zIndex: "1", display: "flex", alignItems: "center", alignContent: "start", flexWrap: "wrap", minHeight: room(1), fontSize: "0.8em", lineHeight: "1.3", color: muted, backgroundColor: "var(--hne-tooltip-bg, var(--hne-bg, Canvas))", opacity: "0", containerType: "inline-size", readingFlow: "flex-visual" },
  // a rule parts it from the text it lies over
  ".hne-table-strip:has([aria-expanded=true])": { borderBlockEnd: `1px solid ${border}` },
  ".hne-table:focus-within .hne-table-strip": { opacity: "1" },
  ".hne-table:not(:focus-within) .hne-table-strip": { pointerEvents: "none" },
  ".hne-table-strip button": { position: "relative", minHeight: "var(--hne-press, 44px)", minWidth: "44px", padding: "0 clamp(5px, 5cqi - 14px, 8px)", font: "inherit", color: "inherit", background: "none", border: "none", borderRadius: "4px", cursor: "pointer" },
  ".hne-table-act:nth-child(-n+2), .hne-table-strip button:not([aria-disabled=true]):hover": { color: accent },
  // a short rule between adding and removing
  ".hne-table-act:nth-child(2)": { marginInlineEnd: "4px", paddingInlineEnd: "12px", background: `linear-gradient(${border} 0 0) right / 1px 18px no-repeat` },
  ".hne-table-strip [aria-disabled=true]": { opacity: "0.5", cursor: "default" },
  ".hne-table-strip button:focus-visible": { outline: "none" },
  // the ring keeps to the button's words, clear of what is said under them
  ".hne-table-strip:focus-visible, .hne-table-strip button:focus-visible::after": { outline: `2px solid ${accent}`, outlineOffset: "-2px", borderRadius: "4px" },
  ".hne-table-strip button::after": { content: "''", position: "absolute", inset: "calc(50% - 0.9em) 0" },
  ".hne-table-strip .hne-block-edit": { textDecoration: "underline", textUnderlineOffset: "3px" },
  ".hne-table-strip [hidden]": { display: "none" },
  // cut short at the end of its room until the dots are pressed, and in no press's way
  ".hne-table-say": { position: "absolute", top: "calc(var(--hne-press, 44px) / 2 + 0.9em)", insetInline: "0", display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: "var(--hne-table-said)", overflow: "hidden", pointerEvents: "none" },
  ".hne-table-more[aria-expanded=true] ~ .hne-table-say:not(:empty)": { position: "static", display: "block", flex: "1 1 100%", padding: "0 0 0.9em" },
  // its words stand under the text's first letters
  ".hne-table-strip > :first-child": { paddingInlineStart: "0", textAlign: "start" },
  ".hne-table-strip > :first-child::after": { insetInlineStart: "-6px" },
  // too narrow for them all: those that take out wait behind the dots, which stay where they are
  "@container (max-width: 29em)": {
    ".hne-table-act:nth-child(n+3), .hne-block-edit, .hne-table-say": { order: "1" },
    ".hne-table-act:nth-child(2)": { marginInlineEnd: "0", paddingInlineEnd: "clamp(5px, 5cqi - 14px, 8px)", background: "none" },
    ".hne-table-act:has(~ .hne-table-more[aria-expanded=false])": { "&:nth-child(n+3)": { display: "none" } },
  },
  // a finger needs more room than a pointer
  "@media (pointer: coarse)": {
    ".hne-table td, .hne-table th, .hne-table thead th": { paddingBlock: "12px" },
    ".hne-table tr:has(> td > .hne-choice) > td": { height: "44px", paddingBlock: "4px" },
    ".hne-choice": { minHeight: "44px" },
  },
};

/** A link being typed, and what hangs under a link (chooser.ts). */
const linking = {
  ".hne-draft": { backgroundColor: `color-mix(in srgb, ${accent} 18%, transparent)`, borderRadius: "3px", boxDecorationBreak: "clone", WebkitBoxDecorationBreak: "clone" },
  ".hne-draft-sign": { color: mutedOnTint },
  // as wide as its words, wherever it starts, and no wider than the note
  ".hne-hanging": { boxSizing: "border-box", inlineSize: "max-content", maxInlineSize: "100%", fontSize: "14px", lineHeight: "1.35", textAlign: "start", whiteSpace: "normal", overflowWrap: "anywhere", cursor: "default", boxShadow: "0 6px 24px rgba(0, 0, 0, 0.22)" },
  // the hairline round a box in the text is too faint for one that lies over it
  ".cm-tooltip.hne-hanging.hne-hanging": { borderColor: muted },
  ".hne-hanging kbd": { font: "inherit", fontSize: "12px", color: text, border: `1px solid ${border}`, borderRadius: "4px", padding: "0 5px" },
  ".hne-chooser": { display: "flex", flexDirection: "column", inlineSize: "26rem" },
  ".hne-rows": { position: "relative", flex: "0 1 auto", minBlockSize: "0", maxBlockSize: "min(270px, 40vh)", overflowY: "auto", overscrollBehavior: "contain", listStyle: "none", margin: "0", padding: "0" },
  ".hne-row": { boxSizing: "border-box", display: "flex", flexDirection: "column", justifyContent: "center", minBlockSize: "48px", padding: "4px 12px 4px 13px", borderInlineStart: "3px solid transparent", cursor: "pointer" },
  ".hne-row:hover": { backgroundColor: codeBg },
  ".hne-row[aria-selected=true]": { backgroundColor: "var(--hne-raised, #eaeef2)", borderInlineStartColor: accent },
  ".hne-row-hit": { fontWeight: "700", textDecoration: "underline", textDecorationColor: accent, textDecorationThickness: "2px", textUnderlineOffset: "3px" },
  ".hne-row-detail": { color: muted, fontSize: "12px" },
  ".hne-row[aria-selected=true] .hne-row-detail": { color: mutedOnTint },
  ".hne-row-none:not(:first-child)": { borderBlockStart: `1px solid ${border}` },
  ".hne-keys": { flex: "none", display: "flex", flexWrap: "wrap", gap: "4px 12px", margin: "0", padding: "7px 13px", borderBlockStart: `1px solid ${border}` },
  ".hne-key": { color: muted, fontSize: "12px", whiteSpace: "nowrap" },
  ".hne-strip": { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "2px 14px", minBlockSize: "44px", paddingInline: "12px" },
  // without the keyboard in the note no caret is in a link
  "&.hne-editor:not(:focus-within) .hne-link-strip": { visibility: "hidden" },
  ".hne-strip-lead": { paddingBlock: "6px", fontWeight: "600" },
  ".hne-why": { flex: "none", margin: "0", padding: "8px 13px", borderBlockStart: `1px solid ${border}` },
  // in lines as wide as the strip already is
  ".hne-strip .hne-why": { inlineSize: "0", minInlineSize: "100%", paddingInline: "0" },
  ".hne-why:empty": { display: "none" },
  ".hne-quiet": { color: muted, fontWeight: "400" },
  ".hne-strip-buttons": { display: "flex", flexWrap: "wrap", marginInline: "-8px" },
  ".hne-strip-button": { display: "inline-flex", alignItems: "center", gap: "6px", minBlockSize: "44px", minInlineSize: "44px", paddingInline: "8px", font: "inherit", color: accent, background: "none", border: "none", borderRadius: "4px", cursor: "pointer" },
  ".hne-strip-button:hover": { textDecoration: "underline" },
  ".hne-strip-button:focus-visible": { outline: `2px solid ${accent}`, outlineOffset: "-3px" },
  ".hne-strip-button[hidden]": { display: "none" },
};

/** Lines whose words stand clear of their edges. */
const PADDED = ":is(.hne-p, .hne-h1, .hne-h2, .hne-h3)";

export const theme = EditorView.baseTheme({
  ...table,
  ...linking,
  "&": { color: text, backgroundColor: "var(--hne-bg, transparent)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--hne-font, system-ui, sans-serif)", lineHeight: "1.6" },
  "&.hne-source .cm-scroller": { fontFamily: mono },
  // a line that cannot wrap, in a box that scrolls sideways, makes the rest of the note no wider
  ".cm-content": { caretColor: text, minInlineSize: "0" },
  ".cm-cursor": { borderLeftColor: text },
  // to CodeMirror a cell is a box in the note's text, where the browser's selection shows over the one it draws
  "&.hne-cell .cm-content:focus .cm-line::selection, &.hne-cell .cm-content:focus .cm-line ::selection": { backgroundColor: "transparent !important" },
  // CodeMirror's own is a light one, whatever the page is
  "&light.cm-editor .cm-selectionBackground, &light.cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": { background: "var(--hne-selection, #d7d4f0)" },
  // two classes each, to come before CodeMirror's own whichever of the two a page loads last
  ".cm-tooltip.hne-hanging, .cm-tooltip.cm-tooltip-autocomplete": { color: text, backgroundColor: "var(--hne-tooltip-bg, var(--hne-bg, Canvas))", border: `1px solid ${border}`, borderRadius: "6px", overflow: "hidden" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: "inherit", maxHeight: "16em" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "0.4em 0.8em", color: text },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": { color: "var(--hne-on-accent, #fff)", backgroundColor: accent },
  ".cm-completionDetail": { color: "inherit", opacity: "0.75", fontStyle: "normal", marginLeft: "0.8em" },
  ".hne-head": { borderBottom: `1px solid ${border}`, padding: "0 6px 0.5em", marginBottom: "0.5em", color: muted, fontSize: "0.85em", userSelect: "none" },
  ".hne-title": { fontWeight: "600", marginRight: "1.5em", color: text },
  ".hne-prop": { marginRight: "1.5em" },
  ".hne-prop-name": { opacity: "0.75" },
  ".hne-line.hne-p, .hne-line.hne-h1, .hne-line.hne-h2, .hne-line.hne-h3": { paddingTop: "0.25em", paddingBottom: "0.25em" },
  ".hne-h1": { fontSize: "1.8em", fontWeight: "700", lineHeight: "1.3" },
  ".hne-h2": { fontSize: "1.45em", fontWeight: "700", lineHeight: "1.3" },
  ".hne-h3": { fontSize: "1.2em", fontWeight: "600" },
  ".hne-h4, .hne-h5, .hne-h6": { fontWeight: "600" },
  ".hne-line.hne-quote": { borderLeft: `3px solid ${border}`, paddingLeft: "1em", color: muted },
  ".hne-line.hne-item": { paddingLeft: "calc(var(--hne-depth, 1) * 1.6em)", position: "relative" },
  ".hne-line.hne-bullet::before, .hne-line.hne-number::before": {
    position: "absolute",
    left: "calc(var(--hne-depth, 1) * 1.6em - 1.6em)",
    width: "1.3em",
    textAlign: "right",
    color: muted,
    pointerEvents: "none",
  },
  ".hne-line.hne-bullet::before": { content: '"\\2022"' },
  ".hne-line.hne-number::before": { content: 'attr(data-number) "."' },
  // it starts where the text does, and its words where the other items' do: by the text's em, whatever size a page gives its fields
  ".hne-task": { boxSizing: "border-box", width: "16px", height: "16px", margin: "0", marginLeft: "-1.6em", marginRight: "calc(1.6em - 16px)", fontSize: "inherit !important", lineHeight: "inherit", verticalAlign: "-0.15em", position: "relative", cursor: "pointer", touchAction: "manipulation" },
  ".hne-task:disabled": { cursor: "default" },
  // room to press round a box, which takes none in the line; a finger's ends where the words begin
  "@media not (pointer: coarse)": {
    ".hne-task-item > .hne-task:first-of-type:enabled::before": { content: '""', position: "absolute", inset: "-4px" },
  },
  "@media (pointer: coarse)": {
    // the key is the table's too, and the later of two alike replaces the earlier
    ...table["@media (pointer: coarse)"],
    // a task's own box only, which has an empty indent before it: one in running text has words there
    ".hne-task-item > .hne-task:first-of-type:enabled::before": { content: '""', position: "absolute", top: "50%", insetInlineEnd: "calc(16px - 1.6em)", width: "44px", height: "1lh", zIndex: "1", transform: "translateY(-50%)" },
    // between paragraphs and headings, whose padding parts their words from it, it takes the height a finger wants
    [`${PADDED} + .hne-gap + .hne-task-item:not(:has(+ .hne-gap + :not(${PADDED}))) > .hne-task:first-of-type:enabled::before`]: { height: "44px" },
  },
  ".hne-line.hne-pre, .hne-line.hne-source-block": { fontFamily: mono, backgroundColor: codeBg, fontSize: "0.9em" },
  ".hne-line.hne-caption": { color: muted, fontSize: "0.9em", textAlign: "center" },
  ".hne-strong": { fontWeight: "700" },
  ".hne-em": { fontStyle: "italic" },
  ".hne-strike": { textDecoration: "line-through" },
  ".hne-underline": { textDecoration: "underline" },
  ".hne-code": looks.code,
  ".hne-sub": looks.sub,
  ".hne-sup": looks.sup,
  ".hne-small": looks.small,
  // the line's style tells the looks apart, as the colours are near each other; its size is the letters' own in bold too
  ".hne-link": { color: accent, textDecoration: "underline solid 1px", textUnderlineOffset: "0.22em", cursor: "pointer" },
  ".hne-link-started": { textDecoration: "underline dotted 2px" },
  ".hne-link-missing": { color: muted, textDecoration: "underline dashed 1px" },
  // on another ground than the paper either colour can be too faint
  "mark .hne-link": { color: "inherit" },
  // a plain <mark> has the browser's black on yellow, and a line below the yellow would be black on a dark paper
  "mark:not([class]) .hne-link": { textUnderlineOffset: "0.08em" },
  ".hne-link-arrow": { ...arrow, backgroundPosition: arrowAt("right", [0.12, 0.12, 0.14]) },
  ".hne-link-arrow:dir(rtl)": { backgroundPosition: arrowAt("left", [0.24, 0.5, 0.12]) },
  ".hne-hr hr": { border: "none", borderTop: `1px solid ${border}`, margin: "12px 0" },
  ".hne-hr": { padding: "1px 0" },
  ".hne-img": { maxWidth: "100%", verticalAlign: "bottom" },
  ".hne-img-missing, .hne-inert": { color: muted, border: `1px dashed ${border}`, borderRadius: "3px", padding: "0 0.3em", fontFamily: mono, fontSize: "0.85em" },
  ".hne-block": { position: "relative", border: `1px solid ${border}`, borderRadius: "4px", margin: "0 6px", padding: "0.5em", overflow: "auto" },
  ".hne-block table": { borderCollapse: "collapse" },
  ".hne-block td, .hne-block th": { border: `1px solid ${border}`, padding: "0.2em 0.6em" },
  // a row of its own, so that it lies over none of the words
  ".hne-block > .hne-block-edit": { display: "block", marginInlineStart: "auto", marginBlockEnd: "0.25em" },
  ".hne-block-edit": {
    font: "inherit",
    fontSize: "0.75em",
    color: muted,
    background: codeBg,
    border: `1px solid ${border}`,
    borderRadius: "3px",
    cursor: "pointer",
  },
});
