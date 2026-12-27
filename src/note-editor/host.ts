// The editor knows nothing about vaults or files. Everything it needs from
// outside comes through this.

import { Facet } from '@codemirror/state';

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

/** True for hrefs that name another site or a scheme, which are never "missing notes". */
const isExternal = (href: string): boolean => /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href);

export const isMissing = (host: NoteHost, href: string): boolean => !isExternal(href) && !host.linkExists(href);
