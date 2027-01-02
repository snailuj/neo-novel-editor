// The shapes the note finder passes about. Kept apart from the code that fills them, so
// the window half can name them without taking in anything that reads the disk.

import type { Near } from './slips.ts';

export type LinkKind = 'href' | 'typed' | 'topic';

/** One link as its own note states it, before asking whether anything is there. A note has one entry per link, a repeated one included. */
export interface ReadLink {
  kind: LinkKind;
  /** An address as written, or the name between the brackets. */
  name: string;
  /**
   * Where an address leads, written as a page id is; null for a link by name. It is resolved
   * exactly: only the note with this very id answers it.
   */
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
  /** Every property as noteValues gives it. */
  values: Record<string, string[]>;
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
  /** Null until they are counted, which the page list does not do. */
  words: number | null;
  /**
   * When it last changed, in milliseconds since the epoch: by the library's history once that is read
   * (pages/lately.ts), where 0 is longer ago than was read; else by the file's own date.
   */
  mtime: number;
}

/** A note with fewer words than this, its title left out, is only started. */
export const WRITTEN = 40;

/** Whether a note is only started. One whose words are not counted yet is not said to be. */
export const isStarted = ({ words }: Pick<NameRow, 'words'>): boolean => words !== null && words < WRITTEN;

export interface Names {
  revision: number;
  rows: NameRow[];
}

/** What pages.names answers: no rows when `since` names the revision that still holds. */
export type NamesAnswer = Names | { revision: number; rows?: undefined };

export interface Backlink {
  id: string;
  title: string;
  folder: string;
  /** The note names this one as a topic. */
  topic: boolean;
  sentences: { text: string; at: [number, number] }[];
}

/** For each property, the values notes hold and how many notes hold each: the most used first, then by text. */
export type UsedValues = Record<string, { value: string; count: number }[]>;

/** What pages.tags answers: each tag as most notes write it, and how many notes a search for it finds. */
export type TagUse = UsedValues[string][number];

/** What pages.properties answers: what a note may carry, and what the notes do carry. */
export interface KnownProperties {
  /** The property names the library's scheme knows. */
  keys: string[];
  /** The values of each property that has a set list of them. */
  fixed: Record<string, string[]>;
  used: UsedValues;
}

/**
 * A name that links use and no note answers to, by title, in any tree. An address that
 * leads nowhere while a note of its name exists is left out: it is a wrong address, and a
 * new note would not mend it.
 */
export interface DeadName {
  /** As the first link to it writes it, without a page's extension. */
  name: string;
  count: number;
  /** The ids of the notes that use it. */
  notes: string[];
  /** It reads as an image, a PDF, a sound or a film, which is a file to add and no note to write. */
  file: boolean;
  /** The first note whose words use it, with as much of the sentence as a row holds; no words where it is a topic alone. */
  used: Used;
  /** The notes it is probably a slip of: more than one where they are equally near. */
  near: Near[];
  /** What a note for it is begun with: an address that waits for one names its folder too. */
  start: { title: string; folder?: string };
}

export interface Used { id: string; title: string; words: { text: string; at: [number, number] } | null }

/** What pages.dead-names answers: no names when `since` names the revision that still holds. */
export interface DeadNames { revision: number; names: DeadName[] }
export type DeadNamesAnswer = DeadNames | { revision: number; names?: undefined };
