// A note begun from a link that leads nowhere, or with no name yet: what it is called, what it holds
// before a word is typed, and what the line above it says. Pure. The page column shows it (start in
// pane.ts), and its file is made by the first save (note-edit.ts), so one left untouched leaves nothing.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
// The writer meets seven states. They are no list of their own in the code: each is what the note's
// session (note-edit.ts) holds already, so none can be out of step with the words.
//
//   Not started     `unmade`, and nothing typed over what it began with
//   Being made      `unmade`, with words; its file is asked for 0.8 s after the first of them
//   Not made        the same, and `failed`: asked for, and not made. The words are kept (keptWords)
//   Made elsewhere  `unmade`, and `conflict` is the text of a file made there meanwhile
//   Gone            `unmade.gone`: it had a file, which was deleted or moved
//   Only started    a note like any other, of fewer than 40 words
//   Written         the same with more, until it is next opened
//
// What each does with a key, a link, Back or a closed window is in note-edit.ts, beside the rest
// of what a note does with them.
import { escapeAttr, escapeHtml, markup, newNote, unitsOf } from '../../librarian/html-note.ts';
import { key } from '../../librarian/links.ts';
import { noteValues } from '../../librarian/note-values.ts';
import { WRITTEN } from '../names/types.ts';
import { datedName, isoDay, linkedName } from '../pages/file-name.ts';
import { titleOf } from '../pages/identity.ts';
import { count, t } from '../say.ts';

/** A note with no file. `name`: what it was asked for as, letter for letter, or '' for one begun with none, which its heading names. `gone`: it had a file once. */
export interface Unmade { name: string; gone?: true }

type Taken = (title: string) => boolean;

/** `name`, or with the first number that no note has it with. */
function free(name: string, taken: Taken): string {
  let title = name;
  for (let n = 2; taken(title); n++) title = `${name} ${n}`;
  return title;
}

const reached = (title: string, name: string) => key(title) === key(name);

/** What is asked of a note to begin: its `title` letter for letter, the folder it goes in, from the library's top, and its `type`, where it is to have one from the first. */
export interface StartAsk { title?: string; folder?: string; type?: string }

export function startOf({ title: asked = '', folder = 'inbox', type }: StartAsk, taken: Taken, now = new Date()) {
  const name = asked.normalize('NFC').trim();
  const title = free(name ? linkedName(name) || datedName(now) : t('New note'), taken);
  const old: [string, string][] = !name || reached(title, name) ? [] : [['aliases', name]];
  return { id: `${folder}/${title}.html`, title, html: newNote(name, [...(type ? [['type', type] as const] : []), ['created', isoDay(now)], ...old], ['<p></p>']), unmade: { name } as Unmade };
}

/** The first heading of a note, as it shows, so none in a comment; '' with no words in it. */
export function headingOf(html: string): string {
  let from: number | null = null;
  for (const { tag, closes, at, end } of markup(html)) {
    if (tag !== 'h1') continue;
    if (!closes) from ??= end;
    else if (from !== null) return unitsOf(html.slice(from, at)).text.replace(/\s+/g, ' ').trim();
  }
  return '';
}

/** What a note with no name yet is to be called, by the heading typed in it since, and its text with that in the head. */
export function namedBy(html: string, taken: Taken, now = new Date()): { title: string; html: string } {
  const name = headingOf(html);
  const title = free(linkedName(name) || datedName(now), taken);
  // a name another note has is not this one's as well
  const old = !name || reached(title, name) || taken(name) ? '' : `\n<meta name="aliases" content="${escapeAttr(name)}">`;
  return { title, html: name ? html.replace('<title></title>', () => `<title>${escapeHtml(name)}</title>${old}`) : html };
}

/** What there is in a note but for blank lines and empty blocks: its words, and what shows without any. */
const reads = (html: string) => html
  .replace(/<\/?(?!(?:img|hr|input|audio|video|object|embed|iframe|svg|table)\b)[a-z](?:[^>"']|"[^"]*"|'[^']*')*>/gi, '')
  .replace(/(?:\s|&nbsp;|\u200b)+/g, '');

/** A note's properties but for the day it was changed, which any of them moves. */
const says = (html: string) => JSON.stringify({ ...noteValues(html), modified: null });

/** Whether a word was typed in a note that began as `base`: a space or an empty line is nothing. */
export const wordsOver = (base: string, now: string): boolean => now !== base && reads(now) !== reads(base);

/** Whether a word was typed in it, or a property set. */
export const typedOver = (base: string, now: string): boolean => wordsOver(base, now) || (now !== base && says(now) !== says(base));

/** Why the note's file has another name than the note, or ''. */
function renamed(name: string, title: string): string {
  if (!name || title === name) return '';
  const signs = [...new Set(name.match(/[\\/:*?"<>|[\]#^`]/g))];
  return signs.length
    ? t('A file name can\'t hold {signs}, so the file is called {title}.', { signs: signs.join(t(' or ')), title })
    : t('Its file is called {title}.', { title });
}

export type StartState = '' | 'empty' | 'making' | 'failed' | 'twin' | 'gone' | 'short' | 'written';

/** The state a note is in, and the line above it that says so; '' for a note like any other. */
export function startLine(note: {
  id: string; title: string; unmade?: Unmade; typed: boolean; failed: boolean; kept: boolean; twin: boolean;
  /** Its words, while they are counted. */
  words: number | null;
}): { state: StartState; text: string } {
  const folder = note.id.split('/').slice(0, -1).join(' / ');
  const { unmade, words } = note;
  if (!unmade) {
    if (words === null) return { state: '', text: '' };
    return words < WRITTEN
      ? { state: 'short', text: t('In {folder}, only started: {n} of {whole} words.', { folder, n: count(words), whole: count(WRITTEN) }) }
      : { state: 'written', text: t('In {folder}, written: {n} words.', { folder, n: count(words) }) };
  }
  if (note.twin) return { state: 'twin', text: t('This note was made somewhere else while you were typing. Nothing has been written over. Choose which text to keep.') };
  if (unmade.gone) return { state: 'gone', text: t('This note was deleted or moved somewhere else. This is the last text NEO read, with anything you typed since. None of it is saved until you choose Save as a new note.') };
  if (note.failed) {
    return { state: 'failed', text: note.kept ? t('This note isn\'t made yet. What you typed is kept.') : t('This note isn\'t made yet, and what you typed is only in this window, so keep it open.') };
  }
  if (note.typed) return { state: 'making', text: t('Making this note in {folder}…', { folder }) };
  const why = renamed(unmade.name, note.title || titleOf(note.id));
  return { state: 'empty', text: [t('This note isn\'t made yet. Nothing is saved until you type, and then it goes in {folder}.', { folder }), why].filter(Boolean).join(' ') };
}
