// A book's chapter order, moved about on two devices. The server never refuses a clash of it:
// where the moves are apart it takes both, and where they touch its own order stands and the
// other is written to the sync report (save-id.md). The judge reads plain files only.
import type { Files } from './oracle.ts';
import { change, fileOf, mintFor, readText, viaStore, type Run } from './run.ts';
import { rest } from './settle.ts';
import type { Device } from './world.ts';

/** Chapters no random edit touches, so each listed one keeps its page. */
const IDS = ['o1', 'o2', 'o3', 'o4', 'o5', 'o6'];

type Book = Record<string, unknown> & { chapterOrder?: string[]; removedChapters?: string[] };
const bookText = (book: Book) => `${JSON.stringify(book, null, 2)}\n`;

export const swapped = (ids: readonly string[], at: number): string[] => ids.map((id, i) => {
  if (i === at) return ids[at + 1];
  return i === at + 1 ? ids[at] : id;
});

/** Writes `order` as the chapter order of the book through the device's store. */
export async function setOrder(run: Run, d: Device, book: string, order: string[]): Promise<void> {
  const list = `${book}/book.json`;
  await d.sync.write([''], () => {
    change(run, fileOf(d, list), list, d.name, (before) => ({ name: 'order chapters', after: bookText({ ...JSON.parse(before!) as Book, chapterOrder: order }) }));
  });
}

/** A page for each of `ids` that has none. */
function writePages(run: Run, d: Device, book: string, ids: string[]): void {
  const mint = mintFor(run, d.name);
  for (const id of ids) {
    const page = `${book}/chapters/${id}.html`;
    if (readText(fileOf(d, page)) === null) change(run, fileOf(d, page), page, d.name, () => ({ name: 'add a chapter', after: `<p>${mint()}</p>` }));
  }
}

/** The book's chapter order, both devices at rest on it, with at least the six chapters above listed. */
export async function chaptered(run: Run, d: Device, book: string): Promise<string[]> {
  const list = `${book}/book.json`;
  await rest(run);
  if (readText(fileOf(d, list)) === null) await viaStore(run, d, list);
  const data = JSON.parse(readText(fileOf(d, list))!) as Book;
  const order = data.chapterOrder ?? [];
  const missing = IDS.filter((id) => !order.includes(id) && !data.removedChapters?.includes(id));
  if (missing.length === 0) return order;
  await d.sync.write([''], () => writePages(run, d, book, missing));
  await setOrder(run, d, book, [...order, ...missing]);
  await rest(run);
  return [...order, ...missing];
}

/** What the server made of two devices' moves: `stands` is to be the order, `dropped` in the sync report. */
export function droppedOrder(server: Files, book: string, stands: readonly string[], dropped: readonly string[] | null): string[] {
  const list = `${book}/book.json`;
  const has = (JSON.parse(server.get(list)?.toString('utf8') ?? '{}') as Book).chapterOrder ?? [];
  const out: string[] = [];
  if (has.join() !== stands.join()) out.push(`${book}'s chapters are ${has.join()} and not ${stands.join()}`);
  if (!dropped) return out;
  const report = JSON.parse(server.get('.neo/sync-report.json')?.toString('utf8') ?? '{"entries":[]}') as { entries: { path: string; kept: { key: string[]; offline: unknown }[] }[] };
  const held = report.entries.some((e) => e.path === list && e.kept.some((k) => k.key[0] === 'chapterOrder' && JSON.stringify(k.offline) === JSON.stringify(dropped)));
  if (!held) out.push(`${book}'s dropped order ${dropped.join()} is in no sync report`);
  return out;
}
