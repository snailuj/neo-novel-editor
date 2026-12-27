// The project page a book made from a page belongs to, by the page's own `project` property.
import { noteProperties } from '../../librarian/html-note.ts';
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
  const names = [property].flat().filter((name) => typeof name === 'string').map((name) => fold(name.trim()));
  const wanted = new Set(names.flatMap((name) => [`projects/${name}.html`, `projects/${name}-(project).html`]));
  const found = pages.filter((page) => wanted.has(fold(page.id)));
  return found.length === 1 ? found[0]!.id : undefined;
}
