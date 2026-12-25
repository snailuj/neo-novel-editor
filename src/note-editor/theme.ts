// Plain defaults, every colour and face from a custom property so a page can
// restyle the editor without knowing its internals.

import { EditorView } from '@codemirror/view';

const text = "var(--hne-text, #1f2328)";
const muted = "var(--hne-muted, #6e7781)";
const accent = "var(--hne-accent, #0969da)";
const codeBg = "var(--hne-code-bg, #f6f8fa)";
const border = "var(--hne-border, #d0d7de)";
const mono = "var(--hne-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)";

export const theme = EditorView.baseTheme({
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
  ".hne-code": { fontFamily: mono, fontSize: "0.9em", backgroundColor: codeBg, borderRadius: "3px", padding: "0.1em 0.25em" },
  ".hne-sub": { verticalAlign: "sub", fontSize: "0.8em" },
  ".hne-sup": { verticalAlign: "super", fontSize: "0.8em" },
  ".hne-small": { fontSize: "0.85em" },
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
