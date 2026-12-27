// What the window that turns a page into a book says about the rows, the total and the changes.
// Pure: the counts are picks.ts's.
import { t } from '../say.ts';
import type { Changes, ShownRow, View } from './picks.ts';

export function rowTitle(row: Pick<ShownRow, 'title' | 'untitled'>): string {
  if (row.title !== null) return row.title.trim() || t('Untitled');
  if (row.untitled === 'page') return t('The whole page');
  return row.untitled === 'before' ? t('Words before the first chapter') : t('Words with no chapter heading');
}

/** Why a row cannot be ticked, in plain words; '' for one that can. */
export function refusalOf(row: Pick<ShownRow, 'refused' | 'box'>): string {
  if (!row.refused) return row.box === 'never' ? t('No chapter here can go in a book') : '';
  switch (row.refused.why) {
    case 'table': return t('Has a table');
    case 'picture': return t('Has a picture');
    case 'mark': return t('Has suggestions you haven’t answered');
    case 'unknown': return t('Has <{tag}>, which a chapter can’t hold', { tag: row.refused.what });
  }
}

/** The line by the buttons, and whether a book can be made: what is missing, where one cannot. */
export function totalOf(view: View, title: string): { ready: boolean; lines: string[] } {
  const { chapters, parts, words, left } = view.totals;
  const some = view.rows.some((r) => r.kind === 'chapter' && r.box !== 'never');
  if (!chapters) return { ready: false, lines: [some ? t('Tick at least one chapter to make a book.') : t('Nothing on this page can go in a book.')] };
  const n = { chapters: t('{n} chapters', { n: chapters }), parts: t('{n} parts', { n: parts }), words: t('{n} words', { n: words }) };
  const total = parts ? t('{chapters} in {parts}, {words}.', n) : t('{chapters}, {words}.', n);
  if (!title.trim()) return { ready: false, lines: [total, t('Give the book a title to make it.')] };
  return { ready: true, lines: left ? [total, t('{n} chapters stay on the page only.', { n: left })] : [total] };
}

/** What is not in the book as it is on the page, a line for each kind. */
export function changesIn(changes: Changes): string[] {
  const lines: [number, () => string][] = [
    [changes.headings, () => t('{n} smaller headings become flags in the text. They don’t print.', { n: changes.headings })],
    [changes.callouts, () => t('{n} callouts become flags in the text. They don’t print.', { n: changes.callouts })],
    [changes.links, () => t('{n} links become plain words.', { n: changes.links })],
    [changes.lists, () => (changes.numbered
      ? t('{n} lists become lines that start with a bullet or a number.', { n: changes.lists })
      : t('{n} lists become lines that start with a bullet.', { n: changes.lists }))],
    [changes.footnotes, () => t('{n} footnotes become NEO’s own footnotes.', { n: changes.footnotes })],
  ];
  return lines.filter(([n]) => n > 0).map(([, say]) => say());
}
