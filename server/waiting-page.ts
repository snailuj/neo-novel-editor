// What the tray reads out of scribe's text.txt, and the page Keep makes of it, which has
// the head and shape of the phone's quick note.
import { createHash } from 'node:crypto';
import { DEFAULT_SCHEME, schemeFrom, type Scheme } from '../src/librarian/scheme.ts';
import { shortId } from '../src/scribe/store.ts';
import { escapeText, fileName, linesOf, page, stamped } from '../src/web/capture-page.ts';
import { SCHEME_FILE } from './history/gate.ts';
import type { Log } from './log.ts';
import type { Recorded } from './waiting-store.ts';

/** `text` is what comes before the last line of three hyphens, `remarks` the non-empty lines after it. */
export function transcriptOf(whole: string | null): { text: string | null; remarks: string[] } {
  if (whole === null) return { text: null, remarks: [] };
  const lines = whole.split(/\r?\n/);
  const cut = lines.lastIndexOf('---');
  const [before, after] = cut === -1 ? [lines, []] : [lines.slice(0, cut), lines.slice(cut + 1)];
  return { text: before.join('\n').replace(/\n+$/, ''), remarks: after.filter((line) => line.trim() !== '') };
}

/** The `provenance` keys the library's scheme knows; all the tray's own where it names no scheme. */
export async function knownProvenance(read: (p: string) => Promise<Buffer | null>, log: Log): Promise<readonly string[]> {
  const text = await read(SCHEME_FILE);
  let scheme: Scheme = DEFAULT_SCHEME;
  if (text !== null) {
    try {
      scheme = schemeFrom(JSON.parse(text.toString('utf8')), SCHEME_FILE);
    } catch {
      log('warn', 'waiting.scheme_unreadable', { path: SCHEME_FILE });
      return [];
    }
  }
  return scheme.vocabulary.includes('provenance') ? scheme.provenanceKeys : [];
}

/** A blank line parts paragraphs, and a single break stays a break. */
function paragraphsOf(text: string): string[] {
  const paragraphs: string[][] = [[]];
  for (const line of linesOf(text)) {
    if (line === '') paragraphs.push([]);
    else paragraphs.at(-1)!.push(escapeText(line));
  }
  return paragraphs.filter((lines) => lines.length > 0).map((lines) => `<p>${lines.join('<br>')}</p>`);
}

const oneLine = (title: string) => title.replace(/\s+/g, ' ').trim();

/** Tells the words of one Keep from another's. Spaces that the page does not hold make no difference. */
export const wordsKey = (title: string, text: string): string =>
  createHash('sha256').update(JSON.stringify([oneLine(title), ...paragraphsOf(text)])).digest('hex');

/** The page for `item`, dated as the item is. Its last line names the item, so no two items make the same bytes. */
export function pageFor({ id, kind, modified }: Recorded, title: string, text: string, known: readonly string[]): { name: string; html: string } {
  const made = new Date(modified);
  const name = fileName(title, made);
  const metas = [['origin', `scribe:${shortId(id)}`], ['converter', kind === 'photo' ? 'claude' : 'whisper.cpp']]
    .filter(([key]) => known.includes(key))
    .map(([key, value]) => `<meta name="provenance.${key}" content="${value}">\n`)
    .join('');
  const shell = page(oneLine(title) || name, paragraphsOf(text), made);
  return { name, html: stamped(shell.replace('\n<body>\n', `\n${metas}<body>\n`), id) };
}
