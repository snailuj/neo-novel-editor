// A whole book made elsewhere (makeBook), as every store that saves one checks it and lists
// it. Pocket's page is plain JavaScript and keeps its own copy (pocket/www/pocket-bridge.js).
import { StoreError, type BookDraft, type BookMeta } from './types.ts';

// These become file names and attributes. Lower case only, so no disk takes two for one.
const CHAPTER = /^ch-[a-z0-9-]+$/;
const STICKY = /^s-[a-z0-9-]+$/;

// by its tag, since a draft may come from another window's realm
const isRecord = (v: unknown): v is Record<string, unknown> => Object.prototype.toString.call(v) === '[object Object]';
const isWords = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** Every chapter the order names once, and no other. */
function wholeChapters(order: unknown, chapters: Record<string, unknown>): order is string[] {
  if (!Array.isArray(order) || !order.length || new Set(order).size !== order.length) return false;
  return order.every((id) => typeof id === 'string' && CHAPTER.test(id) && typeof chapters[id] === 'string') && Object.keys(chapters).length === order.length;
}

/** Strings, each kept under a chapter's id. */
const byChapter = (v: unknown, order: readonly string[]) => isRecord(v) && Object.entries(v).every(([id, said]) => order.includes(id) && typeof said === 'string');

const isSticky = (v: unknown, order: readonly string[]) => isRecord(v) && typeof v.id === 'string' && STICKY.test(v.id) && order.includes(v.chapterId as string);

function wholeMeta(meta: Record<string, unknown>, order: readonly string[]): boolean {
  const { title, hub, tabNames, chapterTitles, chapterKinds } = meta;
  return isWords(title) && byChapter(chapterTitles, order) && byChapter(chapterKinds, order)
    && (hub === undefined || isWords(hub))
    && (tabNames === undefined || (isRecord(tabNames) && isWords(tabNames.notes) && isWords(tabNames.outline)));
}

/** A draft comes from a window: all of it is checked before anything is written. */
export function checkDraft(draft: BookDraft): void {
  const { meta, chapters, stickies } = isRecord(draft) ? (draft as Record<string, unknown>) : {};
  const whole = isRecord(meta) && isRecord(chapters) && wholeChapters(meta.chapterOrder, chapters)
    && wholeMeta(meta, meta.chapterOrder) && Array.isArray(stickies) && stickies.every((s) => isSticky(s, meta.chapterOrder as string[]));
  if (!whole) throw new StoreError('unreadable', 'That book could not be made');
}

/** The book.json of a checked draft. */
export function draftMeta({ meta }: BookDraft, id: string, anonymous: string): BookMeta {
  const now = new Date().toISOString();
  return {
    id,
    title: meta.title,
    subtitle: '',
    series: '',
    author: meta.author?.trim() ? meta.author : anonymous,
    wordGoal: meta.wordGoal || 0,
    created: now,
    modified: now,
    chapterOrder: meta.chapterOrder,
    chapterTitles: meta.chapterTitles,
    chapterKinds: meta.chapterKinds,
    wordCount: meta.wordCount,
    madeFrom: meta.madeFrom,
    ...(meta.hub !== undefined && { hub: meta.hub }),
    tabNames: meta.tabNames ?? { notes: 'Notes', outline: 'Outline' },
  };
}
