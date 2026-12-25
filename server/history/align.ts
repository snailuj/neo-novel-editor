// Puts blame lines against a file's paragraphs. The chapter driver gives each top-level
// block a line, and a list or a quotation holds several paragraphs in one; a note has a
// line for each tag its writer put on one. So a paragraph is matched to the lines its
// words sit on, never by counting lines.
import { pieces, textOf } from '../../src/hoard/html.ts';
import type { BlameLine } from './blame.ts';

/**
 * Each paragraph's blame, in order, as the committed file has them. One written over
 * several lines is credited to the first that is not the librarian's, so words the writer
 * touched are always the writer's.
 */
export function blameParagraphs<L extends BlameLine>(lines: readonly L[]): { text: string; line: L }[] {
  const html = lines.map((l) => l.html).join('\n');
  const starts: number[] = [];
  let at = 0;
  for (const l of lines) {
    starts.push(at);
    at += l.html.length + 1;
  }
  const found = pieces(html);
  let n = 0;
  return found.map(({ start, end, inner }) => {
    while (n + 1 < starts.length && starts[n + 1]! <= start) n++;
    let last = n;
    while (last + 1 < starts.length && starts[last + 1]! < end) last++;
    const over = lines.slice(n, last + 1);
    return { text: textOf(inner), line: over.find((l) => l.who !== 'librarian') ?? over[0]! };
  });
}

/**
 * The blame of each of the window's paragraphs, provided its text is the paragraph's text;
 * one that differs (written since the save, say) is credited to no one rather than to the
 * wrong person.
 */
export function alignBlame<L extends BlameLine>(lines: readonly L[], paragraphs: readonly string[]): (L | null)[] {
  const blamed = blameParagraphs(lines);
  return paragraphs.map((text, i) => (blamed[i]?.text === text ? blamed[i].line : null));
}
