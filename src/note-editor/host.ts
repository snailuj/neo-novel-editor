// The editor knows nothing about vaults or files. Everything it needs from
// outside comes through this.

import { Facet, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';

export interface NoteRef {
  title: string;
  /** What to write in this note to link to it. */
  href: string;
  detail?: string;
  /** There is little in it yet. */
  started?: boolean;
  /** A page that a link can lead to and no list offers (a template). */
  unlisted?: boolean;
}

/** A note found by a name it goes by. */
export interface NoteHit extends NoteRef {
  /** The other name that was found, when it was not the title. */
  alias?: string;
  /** Which letters of the name were typed, as [from, to) pairs. */
  ranges?: readonly (readonly [number, number])[];
}

export interface NoteHost {
  /** A displayable URL for an img src as written in the note, or null if missing. */
  resourceUrl(src: string): string | null;
  linkExists(href: string): boolean;
  openLink(href: string, newTab: boolean): void;
  /** The note a name stands for, as a typed [[link]] asks for it: by its title, or by another name that only it has. */
  noteNamed(name: string): NoteHit | null;
  /** False while notes are known by their titles alone: a name that finds none may yet be another name of one. */
  namesKnown?(): boolean;
  /** The note at an address, whatever heading the address goes on to. */
  noteAt(href: string): NoteRef | null;
  openName(name: string, newTab: boolean): void;
  /** Notes to offer for a name being typed, best first; for none, those opened lately. */
  suggestNotes(query: string): readonly NoteHit[];
  /** Notes are being offered: a host whose list may be old reads it again, and says so with notesChanged(). */
  readNotes?(): void;
  /** Says something to the writer. */
  tell?(text: string): void;
}

const NOWHERE: NoteHost = {
  resourceUrl: () => null, linkExists: () => true, openLink: () => {}, noteNamed: (title) => ({ title, href: title }), noteAt: () => null, openName: () => {}, suggestNotes: () => [],
};

export const noteHost = Facet.define<NoteHost, NoteHost>({ combine: (values) => values[0] ?? NOWHERE });

/** What a page adds to the editor of the table cell with the caret, as `extensions` are what it adds to the note's. */
export const inCells = Facet.define<Extension>();

/**
 * What a page does to words drawn out of the editor's reach, from their source. In a table's cell the
 * links typed as [[Name]] are drawn already. In a block shown whole they are not, and its `host` is given.
 */
export const dressing = Facet.define<(words: Element | DocumentFragment, source: string, host: NoteHost | null) => void>();

/** The stretches of a text that a page hides, past what the editor hides itself. */
export const outOfSight = Facet.define<(state: EditorState) => readonly { from: number; to: number }[]>();

/** The host's notes are not what they were. */
export const notesChanged = StateEffect.define<null>();

/** How many times they have changed, for what is drawn of them to tell. */
export const notesSeen = StateField.define<number>({
  create: () => 0,
  update: (seen, tr) => (tr.effects.some((e) => e.is(notesChanged)) ? seen + 1 : seen),
});

/** True for hrefs that name another site or a scheme, which are never "missing notes". */
const isExternal = (href: string): boolean => /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href);

/** Whether a name that finds no note has none. */
export const isUnused = (host: NoteHost): boolean => host.namesKnown?.() ?? true;

/** What a link leads to, when that is not simply a note with something in it. */
type Kind = "started" | "missing" | "web";

/** What is said of each, to a screen reader and to a pointer resting on the link. */
const SAYS: Record<Kind, string> = { started: "only started", missing: "no note yet", web: "web page" };

function kindOf(host: NoteHost, to: { href: string } | { name: string }): Kind | null {
  if ("href" in to) {
    if (/^(?:https?:|\/\/)/i.test(to.href)) return "web";
    if (isExternal(to.href)) return null;
    if (!host.linkExists(to.href)) return "missing";
  }
  const note = "href" in to ? host.noteAt(to.href) : host.noteNamed(to.name);
  if (!note) return "name" in to && isUnused(host) ? "missing" : null;
  return note.started ? "started" : null;
}

/** On the last thing shown of a link to a page of the web, which an arrow follows. */
export const ARROW = "hne-link-arrow";

export interface LinkLook {
  class: string;
  attributes: Record<string, string>;
  /** Whether an arrow follows its last word. */
  arrow: boolean;
}

/** How a link is drawn, wherever it stands: what it leads to is what a press on it opens. */
export function linkLook(host: NoteHost, to: { href: string } | { name: string }): LinkLook {
  const kind = kindOf(host, to);
  const says = kind && SAYS[kind];
  return {
    class: kind ? `hne-link hne-link-${kind}` : "hne-link",
    attributes: { ...("name" in to ? { "data-name": to.name } : { "data-href": to.href }), role: "link", ...(says && { "aria-description": says, title: says }) },
    arrow: kind === "web",
  };
}

/** What there is to say of a note besides its name. */
export const factsOf = ({ detail, started }: NoteRef): string => [detail, started && SAYS.started].filter(Boolean).join(", ");
