// The shapes the note finder passes about. Kept apart from the code that fills them, so
// the window half can name them without taking in anything that reads the disk.

export type LinkKind = 'href' | 'typed' | 'topic';

/** One link as its own note states it, before asking whether anything is there. */
export interface ReadLink {
  kind: LinkKind;
  /** An address as written, or the name between the brackets. */
  name: string;
  /** Where an address leads, written as a page id is; null for a link by name. */
  path: string | null;
  shown: string;
  /** The sentence the link stands in; null for a topic, which stands in none. */
  sentence: string | null;
  /** Where the shown words are in the sentence, in UTF-16 units; null for a topic. */
  at: [number, number] | null;
}

/** What one read of a note gives. */
export interface ReadNote {
  title: string;
  /** The tree and folders the note is in. */
  folder: string;
  aliases: string[];
  words: number;
  links: ReadLink[];
}

export interface NoteLink extends ReadLink {
  /** The id of the note the link leads to; null when none does. */
  to: string | null;
}

export interface NoteFacts extends Omit<ReadNote, 'links'> {
  id: string;
  links: NoteLink[];
}

/** One note as the switcher and the link chooser list it. */
export interface NameRow {
  id: string;
  title: string;
  folder: string;
  aliases: string[];
  words: number;
  mtime: number;
}

export interface Names {
  revision: number;
  rows: NameRow[];
}

export interface Backlink {
  id: string;
  title: string;
  folder: string;
  /** The note names this one as a topic. */
  topic: boolean;
  sentences: { text: string; at: [number, number] }[];
}

export interface DeadName {
  /** As the first link to it writes it. */
  name: string;
  count: number;
  /** The ids of the notes that use it. */
  notes: string[];
  /** It reads as an image or a PDF, which is a file to add and no note to write. */
  file: boolean;
}
