// The suggestions typed in a note, drawn on the lines the page column shows: words asked for,
// words that would go, highlighted words and comments, with the signs and attributes that
// hold them hidden. Only the pane's own lines are wrapped, and no text is added or taken
// out, so a line's textContent, which comments are placed by, is what it was; the note's
// file is never read back from here.
import { typedMarks, typedPieces, type TypedMark, type TypedPiece } from '../../librarian/typed-marks.ts';

const PARTS: Record<TypedPiece['part'], { tag: 'span' | 'del' | 'ins' | 'mark'; className: string }> = {
  sign: { tag: 'span', className: 'hoard-typed hoard-typed-sign' },
  was: { tag: 'del', className: 'hoard-typed' },
  now: { tag: 'ins', className: 'hoard-typed' },
  mark: { tag: 'mark', className: 'hoard-typed' },
  note: { tag: 'span', className: 'hoard-typed hoard-typed-aside' },
};

/** A fragment's text as the window reads it, which is how the pane's lines were drawn. Nothing in it runs or loads. */
export function readText(html: string): string {
  if (!/[<&]/.test(html)) return html;
  const inert = document.createElement('template');
  inert.innerHTML = html;
  return inert.content.textContent ?? '';
}

/** Wraps len characters of the line's text from off, each stretch of text in a wrapper of its own. */
function wrap(line: Element, off: number, len: number, wrapper: () => HTMLElement): void {
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  let at = 0;
  for (const node of nodes) {
    const size = node.data.length;
    const [from, to] = [Math.max(off - at, 0), Math.min(off + len - at, size)];
    at += size;
    if (from >= to) continue;
    if (to < size) node.splitText(to);
    const words = from ? node.splitText(from) : node;
    const around = wrapper();
    words.replaceWith(around);
    around.append(words);
  }
}

/** Marks a line a suggestion would add whole, and gives a new list item its bullet. */
function markAdded(line: HTMLElement, mark: TypedMark, pieces: readonly TypedPiece[]): void {
  if (mark.kind !== 'insertion' || mark.of === 'words') return;
  if (pieces.reduce((n, p) => n + p.len, 0) !== line.textContent?.length) return;
  line.classList.add('hoard-typed-added');
  if (mark.of !== 'item' || line.classList.contains('wiki-li')) return;
  line.classList.add('wiki-li');
  line.dataset['depth'] = '0';
  const number = /(\d+)[.)]\s+$/.exec(line.textContent.slice(0, pieces.find((p) => p.part === 'now')?.off))?.[1];
  if (number) line.dataset['n'] = number;
}

/** Draws the typed suggestions of a note on its lines, one for each of its blocks. */
export function drawTyped(lines: readonly HTMLElement[], html: string): void {
  const marks = typedMarks(html);
  if (!marks.length) return;
  const byLine = Map.groupBy(typedPieces(html, marks, readText), (p) => p.line);
  for (const [i, pieces] of byLine) {
    const line = lines[i];
    const text = line?.textContent ?? '';
    if (!line || !pieces.every((p) => text.startsWith(p.text, p.off))) {
      console.warn('hoard: typed suggestions: a line reads otherwise than its file, so its suggestions are not drawn', { line: i });
      continue;
    }
    for (const [n, own] of Map.groupBy(pieces, (p) => p.mark)) markAdded(line, marks[n]!, own);
    for (const { off, len, part, mark } of pieces) {
      wrap(line, off, len, () => {
        const around = document.createElement(PARTS[part].tag);
        around.className = PARTS[part].className;
        around.dataset['typed'] = String(mark);
        return around;
      });
    }
  }
}
