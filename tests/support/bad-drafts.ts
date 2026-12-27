import type { BookDraft } from '../../src/store/types.ts';

/** Ways a draft of a book (makeBook) is no whole book, each from a good one that has the chapters ch-a and ch-b. */
export function badDrafts(good: BookDraft): [string, unknown][] {
  const meta = (change: object, rest: object = {}) => ({ ...good, ...rest, meta: { ...good.meta, ...change } });
  const lone = (id: string) => meta({ chapterOrder: [id], chapterTitles: {}, chapterKinds: {} }, { chapters: { [id]: '<p>a</p>' }, stickies: [] });
  const sticky = (change: object) => ({ ...good, stickies: [{ id: 's-1', chapterId: 'ch-a', text: '', resolved: false, ...change }] });
  return [
    ['nothing', null],
    ['no meta', { ...good, meta: undefined }],
    ['no chapters', { ...good, chapters: undefined }],
    ['chapters as a list', { ...good, chapters: ['<p>a</p>', '<p>b</p>'] }],
    ['no order', meta({ chapterOrder: undefined })],
    ['an empty book', meta({ chapterOrder: [], chapterTitles: {}, chapterKinds: {} }, { chapters: {}, stickies: [] })],
    ['an id with no chapter', meta({ chapterOrder: ['ch-b', 'ch-a', 'ch-c'] })],
    ['a chapter with no id', meta({ chapterOrder: ['ch-b'], chapterTitles: {} }, { stickies: [] })],
    ['an id twice', meta({ chapterOrder: ['ch-b', 'ch-b'], chapterTitles: {} }, { stickies: [] })],
    ['a chapter that is no string', { ...good, chapters: { ...good.chapters, 'ch-a': 3 } }],
    ...['CH-A', 'ch-A', 'ch-', 'ch-a.b', 'ch-a/b', 'ch-a\n', '../x', 'x', 'ch-\u00e9'].map((id): [string, unknown] => [`the chapter id ${JSON.stringify(id)}`, lone(id)]),
    ...['S-1', 's-', 's-"', '1', undefined].map((id): [string, unknown] => [`the sticky id ${JSON.stringify(id)}`, sticky({ id })]),
    ['no stickies', { ...good, stickies: undefined }],
    ['a sticky of no chapter', sticky({ chapterId: 'ch-z' })],
    ['a sticky that is nothing', { ...good, stickies: [null] }],
    ['a blank title', meta({ title: '   ' })],
    ['a title that is no string', meta({ title: 7 })],
    ...['chapterTitles', 'chapterKinds'].flatMap((key): [string, unknown][] => [
      [`no ${key}`, meta({ [key]: undefined })],
      [`${key} as a list`, meta({ [key]: [] })],
      [`${key} as a map`, meta({ [key]: new Map([['ch-a', 'x']]) })],
      [`${key} of a chapter that is not there`, meta({ [key]: { 'ch-z': 'part' } })],
      [`${key} that are no strings`, meta({ [key]: { 'ch-a': 1 } })],
    ]),
    ['a hub that is no page', meta({ hub: 7 })],
    ['a blank hub', meta({ hub: ' ' })],
    ['one tab name', meta({ tabNames: { notes: 'Notes' } })],
    ['tab names that are no strings', meta({ tabNames: { notes: 'Notes', outline: 2 } })],
  ];
}
