// A book's hub, the note under projects/ that keeps its facts: the one a page's own `project`
// property names, what a new one is called, and what the row above the pages says of it. Pure.
import { noteProperties } from '../../librarian/html-note.ts';
import { key } from '../../librarian/links.ts';
import { linkedName } from '../pages/file-name.ts';
import { titleOf } from '../pages/identity.ts';
import { t } from '../say.ts';
import type { Listed } from '../wiki/tree.ts';

const fold = (text: string) => text.normalize('NFC').toLowerCase();

/** The id of the one project page the property names; undefined for none, or for more than one. */
export function hubOf(html: string, pages: readonly Pick<Listed, 'id'>[]): string | undefined {
  let property: unknown;
  try {
    property = noteProperties(html)['project'];
  } catch (err) {
    console.warn('hoard: book: the page\'s properties do not read, so its book has no project page', err);
    return undefined;
  }
  return named([property].flat().filter((name) => typeof name === 'string'), pages);
}

/** The one project page these names lead to, with or without its suffix. */
function named(names: readonly string[], pages: readonly Pick<Listed, 'id'>[]): string | undefined {
  const wanted = new Set(names.map((name) => fold(name.trim())).flatMap((name) => [`projects/${name}.html`, `projects/${name}-(project).html`]));
  const found = pages.filter((page) => wanted.has(fold(page.id)));
  return found.length === 1 ? found[0]!.id : undefined;
}

/** The hub a book most likely has: the one the page it was made from names, or else the one with its title. `html` is null for a book made from no page. */
export function guessOf({ html, title }: { html: string | null; title: string }, pages: readonly Pick<Listed, 'id'>[]): { id: string; by: 'page' | 'title' } | null {
  const ofPage = html === null ? undefined : hubOf(html, pages);
  if (ofPage) return { id: ofPage, by: 'page' };
  const ofTitle = named([title], pages);
  return ofTitle ? { id: ofTitle, by: 'title' } : null;
}

/** What a new hub is called: the book's title, or that and what it is where another note has the name; '' for a book with no title. */
export function hubName(book: string, pages: readonly Pick<Listed, 'id'>[]): string {
  const title = book.trim();
  if (!title) return '';
  const taken = new Set(pages.map(({ id }) => key(titleOf(id))));
  const free = (name: string) => !taken.has(key(linkedName(name)));
  if (free(title)) return title;
  let name = `${title}-(project)`;
  for (let n = 2; !free(name); n++) name = `${title}-(project) ${n}`;
  return name;
}

export interface HubRow {
  state: 'none' | 'here' | 'gone' | 'begun';
  /** The page id the row is about. */
  id: string | null;
  name: string;
  /** The line under the name. */
  words: string;
}

/** What the row says of the hub `hub` names. `pages`: the library's page ids, or null until they are read. `begun`: a hub started for the book, which has no file yet. */
export function hubRow({ hub, pages, begun }: { hub: string | undefined; pages: ReadonlySet<string> | null; begun: string | null }): HubRow {
  if (begun) return { state: 'begun', id: begun, name: titleOf(begun), words: t('This book’s hub, once it is made') };
  if (!hub) return { state: 'none', id: null, name: t('Choose this book’s hub'), words: '' };
  if (pages && !pages.has(hub)) return { state: 'gone', id: hub, name: titleOf(hub), words: t('This book’s hub is gone. Choose another.') };
  return { state: 'here', id: hub, name: titleOf(hub), words: t('This book’s hub') };
}
