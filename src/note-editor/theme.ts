// Plain defaults, every colour and face from a custom property so a page can
// restyle the editor without knowing its internals.

import { EditorView } from '@codemirror/view';

const text = "var(--hne-text, #1f2328)";
const muted = "var(--hne-muted, #6e7781)";
const accent = "var(--hne-accent, #0969da)";
const codeBg = "var(--hne-code-bg, #f6f8fa)";
const border = "var(--hne-border, #d0d7de)";
const mono = "var(--hne-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)";

/** How code and small letters look, in the text and in a cell at rest alike. */
const looks = {
  code: { fontFamily: mono, fontSize: "0.9em", backgroundColor: codeBg, borderRadius: "3px", padding: "0.1em 0.25em" },
  sub: { verticalAlign: "sub", fontSize: "0.8em" },
  sup: { verticalAlign: "super", fontSize: "0.8em" },
  small: { fontSize: "0.85em" },
};

/** A table and the cell being typed in: rules between the rows, a ring around the cell, and room under it for its buttons. */
const table = {
  // the text around it breaks long words anywhere, which would squeeze a column to a letter
  ".hne-table": { position: "relative", paddingBlockEnd: "44px", whiteSpace: "normal", overflowWrap: "break-word", wordBreak: "normal" },
  ".hne-table table": { borderCollapse: "collapse", width: "100%", fontVariantNumeric: "tabular-nums lining-nums" },
  // a table too wide for the page scrolls by itself, and does not widen the text's lines
  ".hne-table-frame": { overflowX: "auto", width: "0", minWidth: "100%" },
  ".hne-table td, .hne-table th": { padding: "4px 10px", verticalAlign: "top", textAlign: "start", cursor: "text" },
  // its first words stand under the text's
  ".hne-table tr > :first-child": { paddingInlineStart: "6px" },
  ".hne-table td": { borderBlockStart: `1px solid ${border}` },
  ".hne-table th": { fontWeight: "inherit" },
  ".hne-table thead th": { fontSize: "0.85em", fontWeight: "400", color: muted, padding: "6px 10px" },
  ".hne-table code, .hne-table kbd, .hne-table samp": looks.code,
  ".hne-table sub": looks.sub,
  ".hne-table sup": looks.sup,
  ".hne-table small": looks.small,
  // a list's bullets stand inside its cell, as far in as the text's own
  ".hne-table ul, .hne-table ol": { margin: "0", paddingInlineStart: "1.6em" },
  ".hne-table caption": { color: muted, fontSize: "0.9em" },
  ".hne-table .hne-cell-locked": { cursor: "default" },
  ".hne-table:focus-within .hne-cell-on": { outline: `2px solid ${accent}`, outlineOffset: "-2px", borderRadius: "3px" },
  // only read: a thinner, broken line, and no caret
  ".hne-table:focus-within .hne-cell-read": { outline: `1px dashed ${muted}`, outlineOffset: "-2px" },
  "&.hne-cell .cm-scroller": { overflow: "visible", lineHeight: "inherit" },
  // `pre-wrap` breaks lines where the resting cell does, so words stay put when it is clicked
  "&.hne-cell .cm-content": { padding: "0", whiteSpace: "pre-wrap", overflowWrap: "break-word", wordBreak: "normal" },
  "&.hne-cell .cm-line": { padding: "0" },
  ".hne-cell-read .cm-cursorLayer": { display: "none" },
  "&.hne-in-cell > .cm-scroller > .cm-selectionLayer": { display: "none" },
  // one line of room is kept for it, and what the dots open lies over the text below, so nothing moves
  ".hne-table-strip": { position: "absolute", top: "calc(100% - 44px)", insetInline: "0", zIndex: "1", display: "flex", alignItems: "center", flexWrap: "wrap", minHeight: "44px", fontSize: "0.8em", lineHeight: "1.3", color: muted, backgroundColor: "var(--hne-tooltip-bg, var(--hne-bg, Canvas))", overflow: "clip", opacity: "0", containerType: "inline-size", readingFlow: "flex-visual" },
  // where it takes more than that line, a rule parts it from the text it lies over
  ".hne-table-strip::after": { content: "''", position: "absolute", top: "calc(max(46px, 100%) - 1px)", insetInline: "0", borderBlockStart: `1px solid ${border}` },
  ".hne-table:focus-within .hne-table-strip": { opacity: "1" },
  ".hne-table:not(:focus-within) .hne-table-strip": { pointerEvents: "none" },
  ".hne-table-strip button": { minHeight: "44px", minWidth: "44px", padding: "0 clamp(5px, 5cqi - 14px, 8px)", font: "inherit", color: "inherit", background: "none", border: "none", borderRadius: "4px", cursor: "pointer" },
  ".hne-table-act:nth-child(-n+2), .hne-table-strip button:not([aria-disabled=true]):hover": { color: accent },
  // a short rule between adding and removing
  ".hne-table-act:nth-child(2)": { marginInlineEnd: "4px", paddingInlineEnd: "12px", background: `linear-gradient(${border} 0 0) right / 1px 18px no-repeat` },
  ".hne-table-strip [aria-disabled=true]": { opacity: "0.5", cursor: "default" },
  ".hne-table-strip button:focus-visible": { outline: `2px solid ${accent}`, outlineOffset: "-4px" },
  ".hne-table-strip .hne-block-edit": { position: "static", textDecoration: "underline", textUnderlineOffset: "3px" },
  ".hne-table-strip [hidden]": { display: "none" },
  ".hne-table-say:not(:empty)": { flex: "1 1 12em", padding: "4px 6px" },
  // its words stand under the text's first letters
  ".hne-table-strip > :first-child": { paddingInlineStart: "6px", textAlign: "start" },
  // too narrow for them all: those that take out wait behind the dots, which stay where they are,
  // and what there is to say has the rest of the line, cut short until the dots are pressed
  "@container (max-width: 29em)": {
    ".hne-table-act:nth-child(n+3), .hne-block-edit, .hne-table-say": { order: "1" },
    ".hne-table-act:nth-child(2)": { marginInlineEnd: "0", paddingInlineEnd: "clamp(5px, 5cqi - 14px, 8px)", background: "none" },
    ".hne-table-act:has(~ .hne-table-more[aria-expanded=false])": { "&:nth-child(n+3)": { display: "none" } },
    ".hne-table-more[aria-expanded=false] ~ .hne-table-say:not(:empty)": { flex: "1 1 0", minWidth: "0", padding: "0 6px", display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: "2", overflow: "hidden" },
  },
  // a finger needs more room than a pointer
  "@media (pointer: coarse)": { ".hne-table td, .hne-table th, .hne-table thead th": { paddingBlock: "9px" } },
};

export const theme = EditorView.baseTheme({
  ...table,
  "&": { color: text, backgroundColor: "var(--hne-bg, transparent)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--hne-font, system-ui, sans-serif)", lineHeight: "1.6" },
  "&.hne-source .cm-scroller": { fontFamily: mono },
  ".cm-content": { caretColor: text },
  ".cm-cursor": { borderLeftColor: text },
  ".cm-tooltip": { color: text, backgroundColor: "var(--hne-tooltip-bg, var(--hne-bg, Canvas))", border: `1px solid ${border}`, borderRadius: "6px", overflow: "hidden" },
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
  ".hne-task": { marginLeft: "-1.5em", marginRight: "0.45em", verticalAlign: "middle", cursor: "pointer" },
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
  ".hne-link": { color: accent, textDecoration: "underline", cursor: "pointer" },
  ".hne-link-missing": { opacity: "0.6", textDecorationStyle: "dashed" },
  ".hne-hr hr": { border: "none", borderTop: `1px solid ${border}`, margin: "0.75em 6px" },
  ".hne-hr": { padding: "1px 0" },
  ".hne-img": { maxWidth: "100%", verticalAlign: "bottom" },
  ".hne-img-missing, .hne-inert": { color: muted, border: `1px dashed ${border}`, borderRadius: "3px", padding: "0 0.3em", fontFamily: mono, fontSize: "0.85em" },
  ".hne-block": { position: "relative", border: `1px solid ${border}`, borderRadius: "4px", margin: "0 6px", padding: "0.5em", overflow: "auto" },
  ".hne-block table": { borderCollapse: "collapse" },
  ".hne-block td, .hne-block th": { border: `1px solid ${border}`, padding: "0.2em 0.6em" },
  ".hne-block-edit": {
    position: "absolute",
    top: "0.25em",
    right: "0.25em",
    font: "inherit",
    fontSize: "0.75em",
    color: muted,
    background: codeBg,
    border: `1px solid ${border}`,
    borderRadius: "3px",
    cursor: "pointer",
  },
});
