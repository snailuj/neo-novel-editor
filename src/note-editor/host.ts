// The editor knows nothing about vaults or files. Everything it needs from
// outside comes through this.

import { Facet, type EditorState, type Extension } from '@codemirror/state';

export interface NoteRef {
  title: string;
  href: string;
  detail?: string;
}

export interface NoteHost {
  /** A displayable URL for an img src as written in the note, or null if missing. */
  resourceUrl(src: string): string | null;
  linkExists(href: string): boolean;
  openLink(href: string, newTab: boolean): void;
  /** Whether a note goes by this name, as a typed [[link]] asks for it. */
  nameExists(name: string): boolean;
  openName(name: string, newTab: boolean): void;
  /** Notes to offer after "[[" or in the link command; href is what to write in this note. */
  suggestNotes(query: string): NoteRef[] | Promise<NoteRef[]>;
}

const NOWHERE: NoteHost = { resourceUrl: () => null, linkExists: () => true, openLink: () => {}, nameExists: () => true, openName: () => {}, suggestNotes: () => [] };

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

/** True for hrefs that name another site or a scheme, which are never "missing notes". */
const isExternal = (href: string): boolean => /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href);

/** How a link is drawn, wherever it stands: what it leads to is what a press on it opens. */
export function linkLook(host: NoteHost, to: { href: string } | { name: string }): { class: string; attributes: Record<string, string> } {
  const named = "name" in to;
  const missing = named ? !host.nameExists(to.name) : !isExternal(to.href) && !host.linkExists(to.href);
  const title = named ? to.name : to.href;
  return { class: missing ? "hne-link hne-link-missing" : "hne-link", attributes: { [named ? "data-name" : "data-href"]: title, title } };
}
