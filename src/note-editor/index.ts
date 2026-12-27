// The editor a page or plugin mounts.

import { defaultKeymap, history, historyKeymap, standardKeymap } from '@codemirror/commands';
import { html } from '@codemirror/lang-html';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { Compartment, EditorSelection, EditorState, Prec, Transaction, type ChangeSpec, type Extension } from '@codemirror/state';
import { drawSelection, EditorView, keymap } from '@codemirror/view';
import { clipboard } from './clipboard.ts';
import { activeCommands, runCommand } from './commands.ts';
import { decorations } from './decorate.ts';
import { editFilter } from './filter.ts';
import { noteHost, type NoteHost, type NoteRef } from './host.ts';
import { liveKeys } from './keymap.ts';
import { links, linkState } from './links.ts';
import { shortcuts } from './shortcuts.ts';
import { modelField, pending, revealed, trusted } from './state.ts';
import { theme } from './theme.ts';
import { snap } from './units.ts';

export type { NoteHost, NoteRef };
export type Mode = "live" | "source";
export type CommandName =
  | "bold" | "italic" | "strike" | "code" | "link" | "paragraph" | "heading1" | "heading2" | "heading3"
  | "bulletList" | "numberedList" | "taskList" | "quote" | "rule" | "undo" | "redo";

export interface EditorOptions {
  doc: string;
  host: NoteHost;
  mode?: Mode;
  readOnly?: boolean;
  /** The text box's name for assistive technology. */
  label?: string;
  onChange?(doc: string): void;
  onSelectionChange?(): void;
  extensions?: Extension[];
}

export interface HtmlEditor {
  view: EditorView;
  getDoc(): string;
  /** Opens another note: a new history, the cursor at its first text. */
  setDoc(doc: string): void;
  /** Takes in a change made to this note's file elsewhere, keeping the cursor and the undo history. */
  update(doc: string): void;
  getMode(): Mode;
  setMode(mode: Mode): void;
  setReadOnly(on: boolean): void;
  run(command: CommandName): boolean;
  /** Commands that apply at the cursor now, for toolbar state. */
  active(): Set<CommandName>;
  focus(): void;
  /** Puts the cursor at an offset in the file, or in the first text after it when that is a tag, and brings it to the top. */
  goTo(offset: number): void;
  destroy(): void;
}

const live: Extension = [
  modelField,
  revealed,
  pending,
  decorations,
  editFilter,
  shortcuts,
  links,
  clipboard,
  Prec.high(liveKeys),
  keymap.of(standardKeymap),
  EditorView.editorAttributes.of({ class: "hne-editor hne-live" }),
  EditorView.contentAttributes.of({ spellcheck: "true", autocorrect: "on", autocapitalize: "sentences" }),
];

/** The page's own colours, so HTML view reads as well in the dark as live mode does. */
const markup = HighlightStyle.define([
  { tag: [tags.tagName, tags.angleBracket], color: "var(--hne-accent, #0969da)" },
  { tag: [tags.attributeName, tags.comment, tags.documentMeta, tags.processingInstruction], color: "var(--hne-muted, #6e7781)" },
  { tag: [tags.attributeValue, tags.string, tags.character], fontStyle: "italic" },
]);

const source: Extension = [
  html(),
  syntaxHighlighting(markup),
  // Esc is the page's in both views, words selected or not
  keymap.of(defaultKeymap.filter(({ key }) => key !== "Escape")),
  EditorView.editorAttributes.of({ class: "hne-editor hne-source" }),
];

const locked = (on: boolean): Extension => [EditorState.readOnly.of(on), EditorView.editable.of(!on)];

/** Where a note opens: at the start of its first text. */
function firstText(state: EditorState): number {
  return state.field(modelField, false)?.runs[0]?.from ?? 0;
}

/** The one span where two texts differ. */
function difference(was: string, now: string): ChangeSpec | null {
  if (was === now) return null;
  const most = Math.min(was.length, now.length);
  let from = 0;
  while (from < most && was[from] === now[from]) from++;
  let tail = 0;
  while (tail < most - from && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  return { from, to: was.length - tail, insert: now.slice(from, now.length - tail) };
}

export function createHtmlEditor(parent: HTMLElement, options: EditorOptions): HtmlEditor {
  let mode: Mode = options.mode ?? "live";
  let readOnly = options.readOnly ?? false;
  const modes = new Compartment();
  const locks = new Compartment();

  const newState = (doc: string): EditorState => {
    const state = EditorState.create({
      doc,
      extensions: [
        // Only "\n" splits lines, so a "\r" stays in the text and every byte survives.
        EditorState.lineSeparator.of("\n"),
        history(),
        drawSelection(),
        EditorView.lineWrapping,
        noteHost.of(options.host),
        theme,
        linkState,
        EditorView.contentAttributes.of({ "aria-label": options.label ?? "Note" }),
        locks.of(locked(readOnly)),
        modes.of(mode === "live" ? live : source),
        keymap.of(historyKeymap),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) options.onChange?.(update.state.sliceDoc());
          if (update.selectionSet) options.onSelectionChange?.();
        }),
        options.extensions ?? [],
      ],
    });
    return state.update({ selection: EditorSelection.cursor(firstText(state)) }).state;
  };

  const view = new EditorView({ state: newState(options.doc), parent });

  return {
    view,
    getDoc: () => view.state.sliceDoc(),
    setDoc(doc) {
      // A new state, so undo cannot reach back into the previous note.
      view.setState(newState(doc));
    },
    update(doc) {
      const changes = difference(view.state.sliceDoc(), doc);
      if (changes) view.dispatch({ changes, annotations: [trusted.of(true), Transaction.addToHistory.of(false)] });
    },
    getMode: () => mode,
    setMode(next) {
      if (next === mode) return;
      mode = next;
      view.dispatch({ effects: modes.reconfigure(mode === "live" ? live : source) });
      if (mode === "source") return;
      // a caret left in a tag comes out where the words are
      const model = view.state.field(modelField);
      const { anchor, head } = view.state.selection.main;
      view.dispatch({ selection: EditorSelection.single(snap(model, anchor, 1), snap(model, head, 1)) });
    },
    setReadOnly(on) {
      readOnly = on;
      view.dispatch({ effects: locks.reconfigure(locked(on)) });
    },
    run: (command) => runCommand(view, command),
    active: () => activeCommands(view),
    focus: () => view.focus(),
    goTo(offset) {
      const runs = view.state.field(modelField, false)?.runs ?? [];
      const run = runs.find((r) => r.to >= offset) ?? runs.at(-1);
      const at = run ? Math.min(Math.max(offset, run.from), run.to) : Math.min(offset, view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(at) });
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "start" }) });
    },
    destroy: () => view.destroy(),
  };
}
