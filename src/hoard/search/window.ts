// The Search section beside the book. Plugins > Search Library… opens it with the focus
// in its field, holding the words selected on the page if there are some. A search runs
// once typing pauses, from two letters: the open book here, on its paragraphs as they
// stand (which can be ahead of its file), and every page and other book through the main
// half's worker, from their files. Results come in groups: one for each tree of pages (Wiki,
// Lore, Projects and so on, as TREES orders them), then the open book, then the other books
// by title, titles that hold the phrase first in each. With no book open, on the Notes
// screen, there is none to choose.
//
// A key and a value, such as draft_status:revising, asks about a page's properties
// (query.ts). Books have none, so a search with one leaves them out, the open book too;
// on This Book alone, where nothing has properties, all that is typed is words. The names
// and values that notes hold are offered as one is typed (offers.ts, offers-list.ts). A key
// whose value is being chosen is not searched for until the choosing is over.
//
// A result goes where it says. In the open book it selects the words. A page shows in the
// Wiki section beside the book, at the words (from the top, for a title or a property), so
// the writer keeps their place. Another book is opened at the words.
//
// Nothing here runs while the writer types in the manuscript.
import { fold, type Folded } from './fold.ts';
import type { KnownProperties } from '../names/types.ts';
import { searchOffers } from './offers-list.ts';
import { filterFor, parseQuery, saying, unquoted, type Query } from './query.ts';
import { searchChapters, type ChapterText, type Hit } from './scan.ts';
import type { BookGroup, Group, LibraryFound } from './library.ts';

const WAIT_MS = 250;
const MIN_LETTERS = 2;
const LIMIT = 200;
const CAP = 1000;
const MAX_FOLDS = 50_000;

type Scope = 'all' | 'pages' | 'book';

interface WikiSide {
  /** A page, by its id (`<tree>/<path>`), shown in the Wiki section, at a place on it. */
  open(id: string, at?: { pIdx: number; off: number; len: number }): Promise<unknown>;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const frames = (n: number) => new Promise<void>((resolve) => {
  const next = (left: number) => (left === 0 ? resolve() : requestAnimationFrame(() => next(left - 1)));
  next(n);
});

/** What a failed library search left unsearched, by scope. The book scope never asks the main half. */
export const notSearched = (s: 'all' | 'pages' | 'book', why: string) =>
  `Your pages${s === 'all' ? ' and other books' : ''} were not searched: ${why}. Search again to retry.`;

const count = (n: number) => n.toLocaleString('en');

const whereIs = (s: Scope) => (s === 'all' ? 'the library' : s === 'pages' ? 'your pages' : 'this book');

const PROMPT = 'Type words, or a property such as draft_status:revising.';

/** Why there is nothing to search for yet; null when there is. The two letters are of the words: a filter alone runs at once. */
export function notYet({ words, filters }: Query): string | null {
  if (words) return [...words].length < MIN_LETTERS ? 'Type two letters or more.' : null;
  return filters.length ? null : PROMPT;
}

/** What a search asks for. Books have no properties, so on this book all that is typed is words, and the filters in it are kept for the message alone. */
export function queryFor(s: Scope, text: string): Query {
  const query = parseQuery(text);
  return s === 'book' ? { words: unquoted(text), filters: query.filters } : query;
}

/** A property's name in plain words, such as pipeline state. */
export const plainName = (key: string) => key.replace(/[._-]+/g, ' ');

/** Words picked off the page as they are to be typed: in quotes where they would read as a filter. */
export const asWords = (text: string) => (parseQuery(text).filters.length && !/["“”]/.test(text) ? `"${text}"` : text);

// What to say of a search that found nothing: what was asked, or the keys no note has.
function nothing(s: Scope, { words, filters }: Query, unknown: readonly string[]): string {
  const missing = unknown.filter((key) => filters.some((f) => !f.not && f.name === key));
  if (missing.length) return `No note has a property called ${missing.map((key) => `“${key}”`).join(' or ')}. Put quotes round the words to look for them as typed.`;
  if (s === 'book' || !filters.length) {
    return `Nothing in ${whereIs(s)} has “${words}”.${filters.length ? ' Only notes have properties. Choose Pages or Everything to search them.' : ''}`;
  }
  return words ? `No note that matches ${saying(filters)} has “${words}”.` : `No note matches ${saying(filters)}.`;
}

// A turned filter whose key no note has holds for every note, which reads as if it had worked.
const leftIn = ({ filters }: Query, unknown: readonly string[]) => filters.filter((f) => f.not && unknown.includes(f.name))
  .map((f) => `No note has a property called “${f.name}”, so ${f.typed} left nothing out.`);

// How many matches there are, and how many of them are shown.
function counted(total: number, groups: readonly Group[], capped: boolean): string[] {
  const shown = groups.reduce((n, g) => n + g.hits.length, 0);
  const lines = [`${capped || total >= CAP ? `${count(CAP)} or more` : count(total)} match${total === 1 ? '' : 'es'} in ${groups.length} group${groups.length === 1 ? '' : 's'}.`];
  if (shown < total) lines.push(`The first ${count(shown)} are shown.`);
  return lines;
}

// The parts of the library the search could not read.
function unread({ cloud, unreadable }: LibraryFound): string[] {
  const lines: string[] = [];
  if (cloud) lines.push(`${count(cloud)} file${cloud === 1 ? ' is' : 's are'} in iCloud and not on this computer yet, so not searched.`);
  if (unreadable) lines.push(`${count(unreadable)} book${unreadable === 1 ? '' : 's'} could not be read.`);
  return lines;
}

/** What a search came to. Where a part of the library was not searched, it is not said to have nothing. */
export function outcome(s: Scope, query: Query, groups: Group[], found: LibraryFound | null, failed: string): string {
  const total = groups.reduce((n, g) => n + g.total, 0);
  const lines: string[] = [];
  if (total) lines.push(...counted(total, groups, !!found?.capped));
  else if (!failed) lines.push(nothing(s, query, found?.unknown ?? []));
  if (found) {
    lines.push(...leftIn(query, found.unknown));
    if (s === 'all' && query.filters.length) lines.push('Books have no properties, so only notes were searched.');
    lines.push(...unread(found));
  }
  if (failed && s !== 'book') lines.push(notSearched(s, failed));
  return lines.join(' ');
}

// The selection on the page, when it lies in one paragraph of the manuscript.
function selectedWords(): string {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return '';
  const range = sel.getRangeAt(0);
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const p = start?.closest('.chapter-body p');
  if (!p || !p.contains(range.endContainer)) return '';
  return asWords(sel.toString().trim().slice(0, 80));
}

export function startSearch(neo: NeoApiV4, wiki: WikiSide) {
  const pane = neo.addPane({ id: 'search', title: 'Search', side: true });
  const root = pane.element;
  root.classList.add('hoard-search');

  const form = el('form', 'hoard-search-form');
  form.setAttribute('role', 'search');
  const fieldId = 'hoard-search-field';
  const label = el('label', 'hoard-search-label', 'Search the library');
  label.htmlFor = fieldId;
  const field = el('input', 'hoard-search-field');
  field.id = fieldId;
  field.type = 'search';
  field.autocomplete = 'off';
  field.spellcheck = false;
  const scope = el('select', 'hoard-search-scope');
  scope.setAttribute('aria-label', 'Where to search');
  for (const [value, text] of [['all', 'Everything'], ['pages', 'Pages'], ['book', 'This Book']] as const) {
    const option = el('option', '', text);
    option.value = value;
    scope.append(option);
  }
  const thisBook = scope.options[2]!;
  const offer = (book: unknown) => {
    if (!book) thisBook.remove();
    else if (!thisBook.isConnected) scope.append(thisBook);
  };
  form.append(label, field, scope);
  const offers = searchOffers({ form, field, pause: WAIT_MS, known: () => neo.invoke('pages.properties') as Promise<KnownProperties>, settled: () => { if (field.value.trim() !== ran) later(); } });
  const status = el('p', 'hoard-status');
  status.setAttribute('role', 'status');
  const results = el('div', 'hoard-search-results');
  results.tabIndex = -1; // it takes the keyboard of a result that goes
  root.append(form, status, results);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;
  /** The text last searched for; null while there is nothing to search for. The same again would take the results from under the keyboard. */
  let ran: string | null = null;
  let first: (() => void) | null = null;

  // Each paragraph folded once while its words stay the same.
  const folds = new Map<string, Folded>();
  const foldOf = (chapter: ChapterText, pIdx: number) => {
    const text = chapter.paragraphs[pIdx]!;
    let f = folds.get(text);
    if (!f) {
      if (folds.size > MAX_FOLDS) folds.clear();
      f = fold(text);
      folds.set(text, f);
    }
    return f;
  };

  // The open book's group, from its paragraphs as they stand.
  const openGroup = (text: string): BookGroup | null => {
    const book = neo.book();
    if (!book) return null;
    const titles = (book['chapterTitles'] ?? {}) as Record<string, string>;
    const chapters: ChapterText[] = [];
    book.chapterOrder.forEach((chId, n) => {
      const chapter = neo.chapter(chId);
      if (!chapter) return;
      const title = titles[chId] ?? '';
      chapters.push({ bookId: book.id, chId, title, label: title || `Chapter ${n + 1}`, paragraphs: chapter.paragraphs });
    });
    const found = searchChapters(chapters, text, { limit: LIMIT, cap: CAP, foldOf });
    return found.total ? { bookId: book.id, bookTitle: book.title || 'This book', hits: found.hits, total: found.total } : null;
  };

  const go = async (hit: Hit) => {
    const at = hit.kind === 'title' ? { pIdx: 0, off: 0, len: 0 } : { pIdx: hit.pIdx, off: hit.off, len: hit.len };
    if ('page' in hit) {
      await wiki.open(hit.page, hit.kind === 'text' ? at : undefined);
      return;
    }
    const place = { chId: hit.chId, ...at };
    const book = neo.book();
    if (book && book.id === hit.bookId) {
      if (!neo.go(place)) status.textContent = 'Those words have changed since the search. Search again to find them.';
      return;
    }
    if (!(await neo.open(hit.bookId))) {
      status.textContent = 'That book could not be opened.';
      return;
    }
    // the book takes the writer back to where they last were a frame after it opens
    await frames(2);
    if (!neo.go(place)) status.textContent = 'Those words have changed since the search. Search again to find them.';
  };

  const hitButton = (hit: Hit) => {
    const b = el('button', 'hoard-search-hit');
    b.type = 'button';
    const where = 'page' in hit ? hit.title : hit.chapter;
    b.append(el('span', 'hoard-search-where', hit.kind === 'title' ? `${where} (title)` : where));
    const words = el('span', 'hoard-search-words');
    words.append(
      document.createTextNode(hit.before && hit.before.length < hit.off ? `…${hit.before}` : hit.before),
      el('mark', '', hit.match),
      document.createTextNode(hit.after),
    );
    if (hit.kind === 'property' && hit.property) words.prepend(`${plainName(hit.property)}: `);
    // a title shows itself, and a property hit with no value shows the title alone
    if (hit.kind === 'text' || (hit.kind === 'property' && hit.property)) b.append(words);
    b.addEventListener('click', () => { go(hit).catch((err: unknown) => { status.textContent = `That result could not be opened: ${String(err)}`; }); });
    return b;
  };

  const draw = (groups: Group[]) => {
    first = null;
    const had = results.contains(document.activeElement);
    results.replaceChildren(...groups.map((group) => {
      const section = el('section', 'hoard-search-group');
      const name = 'tree' in group ? group.title : `${group.bookTitle}${neo.book()?.id === group.bookId ? ' (open)' : ''}`;
      section.append(el('h4', 'hoard-search-book', `${name} · ${count(group.total)}`));
      const list = el('ul', 'hoard-search-list');
      for (const hit of group.hits) {
        const item = el('li');
        const b = hitButton(hit);
        first ??= () => b.click();
        item.append(b);
        list.append(item);
      }
      section.append(list);
      return section;
    }));
    if (had) results.focus({ preventScroll: true });
  };

  /** Nothing is searched for yet: what an older search found, or is still to find, is not what is typed. */
  const wait = (why: string) => {
    asked += 1;
    ran = null;
    draw([]);
    status.textContent = why;
  };

  const run = async (): Promise<void> => {
    clearTimeout(timer);
    const book = neo.book();
    offer(book);
    const text = field.value.trim();
    const s = scope.value as Scope;
    offers.follow(s !== 'book');
    const mine = ++asked;
    const query = queryFor(s, text);
    const waiting = notYet(query);
    if (waiting) {
      wait(waiting);
      return;
    }
    ran = text;
    // a book has no properties, so among everything a filter leaves the open one out as it does the rest
    const live = s === 'book' || (s === 'all' && !query.filters.length) ? openGroup(query.words) : null;
    let found: LibraryFound | null = null;
    let failed = '';
    if (s !== 'book') {
      status.textContent = 'Searching…';
      try {
        found = (await neo.invoke('search.query', {
          text, scope: s, open: book?.id ?? null, limit: Math.max(1, LIMIT - (live?.hits.length ?? 0)), cap: CAP,
        })) as LibraryFound;
      } catch (err) {
        failed = err instanceof Error ? err.message : String(err);
      }
    }
    if (mine !== asked) return;
    const others = found?.groups ?? [];
    const groups = [...others.filter((g) => 'tree' in g), ...(live ? [live] : []), ...others.filter((g) => 'bookId' in g)];
    draw(groups);
    status.textContent = outcome(s, query, groups, found, failed);
  };

  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (offers.waits()) wait('');
      else run();
    }, WAIT_MS);
  };
  field.addEventListener('input', later);
  scope.addEventListener('change', () => { run(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    offers.shut();
    await run();
    first?.();
  });
  field.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown') return;
    const b = results.querySelector<HTMLButtonElement>('.hoard-search-hit');
    if (!b) return;
    e.preventDefault();
    b.focus();
  });
  status.textContent = PROMPT;

  const open = (preset = '', typing = true) => {
    if (!pane.show()) return false;
    if (preset) field.value = preset;
    if (typing) {
      field.focus();
      field.select();
    }
    run(); // with no words it says what it searches, which differs with no book open
    return true;
  };

  // The same for the note on the Notes screen, when the words are on one line of it.
  const selectedInNote = () => {
    const sel = getSelection();
    if (!sel?.rangeCount || !document.getElementById('notes-page')?.contains(sel.getRangeAt(0).commonAncestorContainer)) return '';
    const words = sel.toString().trim();
    return words.includes('\n') ? '' : asWords(words.slice(0, 80));
  };

  // The section with this typed in it, from wherever the writer is.
  const show = (words: string, typing = true) => {
    if (open(words, typing)) return;
    // on the shelf neither place shows: go to the notes, unless a dialog asks something first
    if (!neo.book() && !document.querySelector('.modal-backdrop:not([hidden])')) (window as unknown as { NeoNotes?: { arrive(): void } }).NeoNotes?.arrive();
    if (!open(words, typing)) neo.status('Open a book to search.');
  };
  neo.addCommand('search-library', () => { show(selectedWords() || selectedInNote()); });
  /** The notes whose property has this whole value, such as those with one tag. Only pages have properties, so the search is of Pages. */
  const openFilter = (filter: { property: string; value: string }) => {
    scope.value = 'pages';
    // a phone's keyboard would come up over the notes that are found
    show(filterFor(filter), matchMedia('(pointer: fine)').matches);
  };

  return { open, openFilter, run, field, scope };
}
