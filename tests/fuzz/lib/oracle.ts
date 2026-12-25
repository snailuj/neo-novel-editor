// The oracle: a ledger of the words the devices wrote and knowingly removed, and two checks
// over plain path-to-bytes trees. It reads no engine or server code, so a fault there cannot
// hide itself here.

export type Files = Map<string, Buffer>;

/** `w`, the writer, a counter and one letter. The letter ends it, so no word is a prefix of another. */
const WORD = /w[ABCO]\d+[a-z]/g;
/** The other writer's words, who works in a clone of the server's remote. */
const isOthers = (word: string) => word.startsWith('wO');

export const wordsIn = (text: string): string[] => text.match(WORD) ?? [];

export interface Ledger {
  /** Every word any device wrote, with the file it was written to. */
  written: Map<string, string>;
  /** Words no device owes any more: as many instances were taken out as ever stood. */
  removed: Set<string>;
  /** How many more times than once a word was made to stand, by copying it. */
  copies: Map<string, number>;
  /** Of those, the ones that went again and may not come back. They count in `copies` still, by which a word is known to be taken out. */
  spent: Map<string, number>;
  /** Words the remote's writer copied: one may stand in the remote alone, as long as the server has not merged it. */
  copiedInOrigin: Set<string>;
  /** How many instances of a word were taken out of a copy, over all writes. */
  removals: Map<string, number>;
  /** Words that went from one chapter to another: `written` names where each is now. */
  moved: Set<string>;
  /** The files each word was taken out of since the last settle, unless it was put back. */
  removedFrom: Map<string, Set<string>>;
}

export const newLedger = (): Ledger => ({ written: new Map(), removed: new Set(), copies: new Map(), spent: new Map(), copiedInOrigin: new Set(), removals: new Map(), moved: new Set(), removedFrom: new Map() });

function counted(text: string | null): Map<string, number> {
  const out = new Map<string, number>();
  for (const word of wordsIn(text ?? '')) out.set(word, (out.get(word) ?? 0) + 1);
  return out;
}

/** `less` instances of `word` were taken out of `p`. */
function takeOut(ledger: Ledger, p: string, word: string, less: number): void {
  ledger.removals.set(word, (ledger.removals.get(word) ?? 0) + less);
  ledger.removedFrom.set(word, (ledger.removedFrom.get(word) ?? new Set()).add(p));
}

/** New words are written; more instances of an old one are copies. */
function noteAdded(ledger: Ledger, p: string, had: Map<string, number>, has: Map<string, number>, who: string): void {
  for (const [word, n] of has) {
    const before = had.get(word) ?? 0;
    if (!before && !ledger.written.has(word)) ledger.written.set(word, p);
    if (!before || n <= before) continue;
    ledger.copies.set(word, (ledger.copies.get(word) ?? 0) + n - before);
    if (who === 'O') ledger.copiedInOrigin.add(word);
  }
}

function noteTaken(ledger: Ledger, p: string, had: Map<string, number>, has: Map<string, number>): void {
  for (const [word, n] of had) {
    const left = has.get(word) ?? 0;
    // one of several instances counts only for a word a device copied: else the rest are a fault
    if (left === 0 || (left < n && ledger.copies.has(word))) takeOut(ledger, p, word, n - left);
  }
}

/** A word that was taken out, now written where the writer had none, undoes as many removals. */
function notePutBack(ledger: Ledger, had: Map<string, number>, has: Map<string, number>): void {
  for (const [word, n] of has) {
    const out = ledger.removals.get(word) ?? 0;
    if (out === 0 || had.has(word)) continue;
    ledger.removals.set(word, Math.max(0, out - n));
    ledger.removedFrom.delete(word);
  }
}

/**
 * One local write of `p` by `who`, from the device's text before it to its text after it (null: no file).
 * `back`: the writer put the file back, so every word in it is, whether or not the old file was still there.
 */
export function note(ledger: Ledger, p: string, before: string | null, after: string | null, who = '', back = false): void {
  const had = counted(before);
  const has = counted(after);
  noteAdded(ledger, p, had, has, who);
  notePutBack(ledger, back ? new Map() : had, has);
  noteTaken(ledger, p, had, has);
  for (const word of new Set([...had.keys(), ...has.keys()])) {
    if ((ledger.removals.get(word) ?? 0) > (ledger.copies.get(word) ?? 0)) ledger.removed.add(word);
    else ledger.removed.delete(word);
  }
}

/** A writer's words go to `p` from where they were: they are owed there from now on, and taken out of nothing. */
export function moveWords(ledger: Ledger, words: Iterable<string>, p: string): void {
  for (const word of words) {
    if (!ledger.written.has(word) || ledger.written.get(word) === p) continue;
    ledger.written.set(word, p);
    ledger.moved.add(word);
  }
}

/** A second copy of these words was made on purpose, on a page of its own. */
export function copyWords(ledger: Ledger, words: Iterable<string>): void {
  for (const word of words) ledger.copies.set(word, (ledger.copies.get(word) ?? 0) + 1);
}

/** `n` of the copies made of a word are gone. */
export function spendCopy(ledger: Ledger, word: string, n: number): void {
  ledger.spent.set(word, (ledger.spent.get(word) ?? 0) + n);
}
/** How often a word may stand. */
const mostOf = ({ copies, spent }: Ledger, word: string): number => 1 + (copies.get(word) ?? 0) - (spent.get(word) ?? 0);

/** A writer puts a chapter back with `text`, whose words may stand in the book's other chapters too, `elsewhere`: the one more this makes of each is the writer's doing, and nothing beyond that. */
export function putBackBeside(ledger: Ledger, text: string, elsewhere: string): void {
  const others = counted(elsewhere);
  for (const [word, n] of counted(text)) {
    const there = others.get(word) ?? 0;
    const beyond = there ? Math.min(n, there + n - mostOf(ledger, word)) : 0;
    if (beyond > 0) ledger.copies.set(word, (ledger.copies.get(word) ?? 0) + beyond);
  }
}

/**
 * Every device has seen every write, and `server` is what stands. A word that was taken out more
 * than once is out as if once, so putting it back once owes it again. A copy that no longer
 * stands anywhere counts as taken out, so the word is out once those that do stand are.
 */
export function settleLedger(ledger: Ledger, server: Files): void {
  ledger.removedFrom.clear();
  for (const word of ledger.removed) ledger.removals.set(word, (ledger.copies.get(word) ?? 0) + 1);
  // a sidecar's quote of a word is no instance of it
  const standing = counted([...server].filter(([p]) => !p.startsWith('.neo/')).map(([, bytes]) => bytes.toString('utf8')).join('\n'));
  for (const [word, copies] of ledger.copies) {
    const stands = standing.get(word) ?? 0;
    if (stands > 0 && !ledger.removed.has(word)) ledger.removals.set(word, Math.max(ledger.removals.get(word) ?? 0, copies + 1 - stands));
  }
}

/** Words that were taken out of a list while a page held them too: the ones a listed chapter still has, now that every device has seen every write, are owed there. */
export function owedOnPages(ledger: Ledger, words: Set<string>, server: Files): void {
  if (!words.size) return;
  const inBooks = inListedChapters(tallyWords(server), server);
  for (const word of words) if (ledger.removed.has(word) && inBooks.has(word)) note(ledger, ledger.written.get(word)!, null, word, '', true);
  words.clear();
}

export interface Counts {
  written: number; removed: number;
  onPage: number; keptOnServer: number; keptOnDeviceOnly: number; lost: number;
  /** Words the other writer wrote or copied that only the server's remote holds: not merged into the server. */
  keptInOrigin: number;
  /** Of keptOnServer: words whose only server copy is the text a mark quotes, not anything kept for the author. */
  anchorOnly: number;
  /** Words that stand on their page more than once, removed ones included. */
  duplicatedOnPage: number;
}

/** `over`: it stands once on more than one page. `excess`: how many times too many it stands, when more than once. */
export interface Owed { token: string; path: string; over?: true; excess?: number }
/** `duplicated` is not a loss, and fails a history all the same: a merge doubled a word. */
export interface Verdict {
  counts: Counts; lost: Owed[]; duplicated: Owed[];
  /** The words counted in keptOnDeviceOnly. */
  deviceOnly: string[];
}

const union = (trees: Files[]): Set<string> => new Set(trees.flatMap((tree) => [...tree.values()].flatMap((b) => wordsIn(b.toString('utf8')))));

/** A sidecar without the fields named; a file that is not JSON stays as it is. */
function without(p: string, text: string, fields: readonly string[]): string {
  if (!p.startsWith('.neo/')) return text;
  try {
    return JSON.stringify(JSON.parse(text), (key, value) => (fields.includes(key) ? undefined : value)) ?? '';
  } catch {
    return text;
  }
}

/** The server's words, leaving out the sidecar fields named. */
const serverWords = (server: Files, fields: readonly string[]) =>
  new Set([...server].flatMap(([p, b]) => wordsIn(without(p, b.toString('utf8'), fields))));

/** How often each word stands in each server file. */
function tallyWords(server: Files): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const [p, bytes] of server) {
    const here = new Map<string, number>();
    for (const word of wordsIn(bytes.toString('utf8'))) here.set(word, (here.get(word) ?? 0) + 1);
    out.set(p, here);
  }
  return out;
}

/** How often each word stands in the chapters the books list, taken together. */
function inListedChapters(pages: Map<string, Map<string, number>>, server: Files): Map<string, number> {
  const out = new Map<string, number>();
  for (const [book, chapters] of booksIn(server)) {
    const order = orderIn(server.get(`${book}/book.json`)) ?? [];
    for (const id of chapters.filter((c) => order.includes(c))) {
      for (const [word, n] of pages.get(`${book}/chapters/${id}.html`)!) out.set(word, (out.get(word) ?? 0) + n);
    }
  }
  return out;
}

/** The word, if it stands too often: on its page by `here`, in all by `excess`. */
const tooMany = (token: string, path: string, here: number, excess: number): Owed[] =>
  excess > 0 ? [{ token, path, ...(here > 0 ? {} : { over: true as const }), ...(excess > 1 ? { excess } : {}) }] : [];

/** A word owed on a page stands in Darlings no more often than devices made it stand: an undo the disk refused leaves one entry there. */
const overInDarlings = (pages: Map<string, Map<string, number>>, word: string, most: number): Owed[] =>
  [...pages].filter(([p]) => p.endsWith('/darlings.json')).flatMap(([p, here]) => tooMany(word, p, 1, (here.get(word) ?? 0) - most));

/** `alone`: words one device by itself sent to Darlings with their chapter, so they stand there and on no page. */
export function classify(ledger: Ledger, server: Files, kept: Files[], origin: Files = new Map(), alone: ReadonlySet<string> = new Set()): Verdict {
  const pages = tallyWords(server);
  // the text before and after a mark's quote only places it: no author would find a word there
  const anywhere = serverWords(server, ['prefix', 'suffix']);
  const unquotedWords = serverWords(server, ['anchor']);
  const onDevice = union(kept);
  const onRemote = union([origin]);
  // out of a remote not merged yet, no word is lost
  const inOrigin = (word: string) => onRemote.has(word) && (isOthers(word) || ledger.copiedInOrigin.has(word));
  const inBooks = ledger.moved.size ? inListedChapters(pages, server) : new Map<string, number>();
  // a word that changed chapters may have been left behind in the one it came from
  const standing = (word: string, times: number) => (alone.has(word) ? times + (inBooks.get(word) ?? 0) : ledger.moved.has(word) ? Math.max(times, inBooks.get(word) ?? 0) : times);
  const counts: Counts = { written: ledger.written.size, removed: ledger.removed.size, onPage: 0, keptOnServer: 0, keptOnDeviceOnly: 0, lost: 0, keptInOrigin: 0, anchorOnly: 0, duplicatedOnPage: 0 };
  const lost: Owed[] = [];
  const duplicated: Owed[] = [];
  const deviceOnly: string[] = [];
  for (const [word, p] of ledger.written) {
    const times = pages.get(p)?.get(word) ?? 0;
    // a removed word may come back, as a merge can bring it, but never more often than devices made it stand
    const most = mostOf(ledger, word);
    const over = tooMany(word, p, times - most, standing(word, times) - most);
    duplicated.push(...(over.length ? over : overInDarlings(pages, word, most)));
    if (ledger.removed.has(word)) continue;
    if (times > 0) {
      counts.onPage += 1;
    } else if (anywhere.has(word)) {
      counts.keptOnServer += 1;
      if (!unquotedWords.has(word)) counts.anchorOnly += 1;
    } else if (inOrigin(word)) {
      counts.keptInOrigin += 1;
    } else if (onDevice.has(word)) {
      counts.keptOnDeviceOnly += 1;
      deviceOnly.push(word);
    } else {
      counts.lost += 1;
      lost.push({ token: word, path: p });
    }
  }
  counts.duplicatedOnPage = duplicated.length;
  return { counts, lost, duplicated, deviceOnly };
}

/**
 * Words still owed that the server holds only in chapters their book does not list, and no device
 * keeps aside: they left the book though their file stays. `path` is that chapter.
 */
export function hiddenWords(ledger: Ledger, server: Files, kept: Files[]): Owed[] {
  const inHidden = new Map<string, string>();
  const elsewhere = union(kept);
  for (const [p, bytes] of server) {
    const [, book, chapter] = IN_BOOK.exec(p) ?? [];
    const order = chapter ? orderIn(server.get(`${book}/book.json`)) : null;
    const words = wordsIn(without(p, bytes.toString('utf8'), ['prefix', 'suffix']));
    if (order && !order.includes(chapter)) for (const word of words) inHidden.set(word, p);
    else for (const word of words) elsewhere.add(word);
  }
  return [...inHidden].filter(([word]) => ledger.written.has(word) && !ledger.removed.has(word) && !elsewhere.has(word)).map(([token, path]) => ({ token, path }));
}

/** Where each device's copy differs from the server's: paths first as the server has them, then extras. */
export function divergences(server: Files, devices: Record<string, Files>): string[] {
  const out: string[] = [];
  for (const [name, copy] of Object.entries(devices)) {
    for (const [p, bytes] of server) {
      const mine = copy.get(p);
      if (mine === undefined) out.push(`${name} lacks ${p}, which the server has`);
      else if (!mine.equals(bytes)) out.push(`${name} differs from the server at ${p}`);
    }
    for (const p of copy.keys()) if (!server.has(p)) out.push(`${name} has ${p}, which the server lacks`);
  }
  return out;
}

export type ListFaultName = 'Unlisted-Chapter' | 'Missing-Chapter' | 'Chapter-Listed-Twice' | 'Unreadable-Book';
/** `chapter` is '' for a book whose list cannot be read. */
export interface ListFault { name: ListFaultName; book: string; chapter: string }

const IN_BOOK = /^([^./][^/]*)\/(?:book\.json|chapters\/([^/]+)\.html)$/;

/** Each book's chapter files; a folder is a book once it holds a book.json or a chapter. */
function booksIn(server: Files): Map<string, string[]> {
  const books = new Map<string, string[]>();
  for (const p of server.keys()) {
    const [, book, chapter] = IN_BOOK.exec(p) ?? [];
    if (book) books.set(book, [...(books.get(book) ?? []), ...(chapter ? [chapter] : [])]);
  }
  return books;
}

/** The chapters a book's list names as taken out. */
export function removedIn(server: Files, book: string): string[] {
  try {
    const { removedChapters } = JSON.parse(server.get(`${book}/book.json`)!.toString('utf8')) as { removedChapters?: unknown };
    return Array.isArray(removedChapters) ? removedChapters.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

/** Whether a book on the server lists this chapter. */
export const isListed = (server: Files, book: string, id: string): boolean => orderIn(server.get(`${book}/book.json`))?.includes(id) ?? false;

/** The chapterOrder of a book.json; null when there is none to read. */
function orderIn(bytes: Buffer | undefined): string[] | null {
  try {
    const order = (JSON.parse(bytes!.toString('utf8')) as { chapterOrder?: unknown }).chapterOrder;
    return Array.isArray(order) && order.every((id) => typeof id === 'string') ? order : null;
  } catch { return null; }
}

function faultsOf(book: string, chapters: string[], order: string[] | null): ListFault[] {
  if (order === null) return [{ name: 'Unreadable-Book', book, chapter: '' }];
  const fault = (name: ListFaultName) => (chapter: string): ListFault => ({ name, book, chapter });
  return [
    ...chapters.filter((id) => !order.includes(id)).map(fault('Unlisted-Chapter')),
    ...[...new Set(order)].filter((id) => !chapters.includes(id)).map(fault('Missing-Chapter')),
    ...[...new Set(order.filter((id, i) => order.indexOf(id) !== i))].map(fault('Chapter-Listed-Twice')),
  ];
}

/** Where a book's chapter files and its chapterOrder disagree. */
export const listFaults = (server: Files): ListFault[] =>
  [...booksIn(server)].flatMap(([book, chapters]) => faultsOf(book, chapters, orderIn(server.get(`${book}/book.json`))));
