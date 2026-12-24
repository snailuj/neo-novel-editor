// What a suggestion came to ask for after a device answered it. The writer types on at one
// device while they accept or reject the suggestion at another, so by the time the answer
// arrives the mark may hold words the writer never saw when they gave it.
import { paragraphs, blocks, read, sameWords, Unkeepable, wordsOf, type Block } from './page.ts';
import { fits, isBefore, quoteWords, runAt, wordsBeside, type Ask } from './pending.ts';
import { suggestion, type Suggestion } from './html.ts';
import { mergeWordLists } from './words.ts';

export type Made = Omit<Suggestion, 'replaces'>;

/**
 * What `now` asks for beyond `was`, the same mark's ask as it stood when it was answered: on
 * the paragraph as the answer leaves it, null when it asks for nothing more. Where the page
 * no longer shows what they were about it is all of `now`, so nothing it asks for is lost.
 */
export function askedSince(page: Buffer | null, was: Ask, now: Ask, accepted: boolean): Made | null {
  const all = { kind: now.kind as Suggestion['kind'], pIdx: now.anchor.pIdx, anchor: now.anchor, ...(now.proposed === undefined ? {} : { proposed: now.proposed }) };
  const first = wordsOf(was.proposed ?? '');
  if (page === null || first.length === 0) return all; // with no words `was` took the paragraph out
  try {
    const more = since(blocks(page.toString('latin1')).map(read), was, first, now, accepted);
    return more === undefined ? all : more;
  } catch (e) {
    if (e instanceof Unkeepable) return all;
    throw e;
  }
}

function since(list: readonly Block[], was: Ask, first: readonly string[], now: Ask, accepted: boolean): Made | null | undefined {
  const { page, starts } = paragraphs(list);
  const blockAt = new Map(list.flatMap((b, i) => (b.plain ? [[starts[i], b] as const] : [])));
  const insertion = was.anchor.exact === '';

  // The page may have the words already: the page a device sends and its marks file land in either order.
  const seen = whereTaken(blockAt, was, first);
  const place = seen?.near ? undefined : fits(page, was)?.pIdx ?? fits(page, now)?.pIdx;
  const taken = place === undefined ? seen : undefined;
  const at = taken?.pIdx ?? place ?? (insertion ? besideWords(blockAt, was) : undefined) ?? -1;
  const block = blockAt.get(at);
  if (block === undefined) return undefined;
  const asked = wordsOf(now.proposed ?? '');
  // Asked of another paragraph by now, it stays there, without the words that were answered.
  const other = fits(page, now)?.pIdx;
  const [k, elsewhere] = [runAt(asked, first), other === undefined || other === at ? undefined : blockAt.get(other)];
  if (elsewhere !== undefined && k !== -1) {
    const rest = asked.toSpliced(k, first.length);
    return suggestion(page, other!, elsewhere, now.anchor.exact === '' ? withWords(now, elsewhere.words, rest) : rest);
  }
  // The paragraph without the first ask and with it.
  const quote = quoteWords(was.anchor.exact, block.words, first);
  const before = taken === undefined ? block.words : insertion ? taken.without : quote;
  const after = insertion ? withWords(was, before, first) : mergeWordLists(quote, before, first);

  const on = (words: readonly string[]) => (now.anchor.exact === '' ? withWords(now, words, asked) : mergeWordLists(quoteWords(now.anchor.exact, words, asked), words, asked));
  // How the answer leaves the paragraph, as text and as words.
  const joins = accepted && taken === undefined;
  const text = !joins ? page[at] : !insertion ? after.join(' ') : isBefore(was.anchor) ? `${was.proposed}${page[at]}` : `${page[at]}${was.proposed}`;
  const words = joins ? after : block.words;
  // The later ask may have been made on the page with the first one in it already.
  const madeOnIt = taken !== undefined && fits(page, now)?.pIdx === at && (now.anchor.exact === '' || now.anchor.exact === page[at]);
  const wanted = madeOnIt ? on(words) : mergeWordLists(after, words, on(before));
  if (sameWords(words, wanted)) return null;
  return suggestion(page.map((t, i) => (i === at ? text : t)), at, { ...block, words: [...words] }, wanted);
}

const withWords = (ask: Ask, words: readonly string[], more: readonly string[]): string[] => (isBefore(ask.anchor) ? [...more, ...words] : [...words, ...more]);

/** The nearest paragraph that ends, or begins, with the words an insertion was put beside. */
function besideWords(blockAt: ReadonlyMap<number, Block>, { anchor }: Ask): number | undefined {
  const beside = wordsBeside(anchor);
  if (beside.length === 0) return undefined;
  const near = [...blockAt].filter(([, { words }]) => sameWords(isBefore(anchor) ? words.slice(0, beside.length) : words.slice(-beside.length), beside));
  return near.sort(([p], [q]) => Math.abs(p - anchor.pIdx) - Math.abs(q - anchor.pIdx))[0]?.[0];
}

/** The paragraph that has an accepted ask in it, and its words up to there; the one with the anchor's words beside them, else the nearest with the words. */
function whereTaken(blockAt: ReadonlyMap<number, Block>, ask: Ask, proposed: readonly string[]): { pIdx: number; without: string[]; near: boolean } | undefined {
  const before = isBefore(ask.anchor);
  const beside = wordsBeside(ask.anchor);
  const n = proposed.length;
  let best: { pIdx: number; without: string[]; near: boolean; far: number } | undefined;
  for (const [pIdx, { words }] of blockAt) {
    const far = Math.abs(pIdx - ask.anchor.pIdx);
    if (ask.anchor.exact !== '') {
      if (sameWords(words, proposed) && (best === undefined || far < best.far)) best = { pIdx, without: [], near: true, far };
      continue;
    }
    for (let k = words.indexOf(proposed[0]); k !== -1; k = words.indexOf(proposed[0], k + 1)) {
      if (!sameWords(words.slice(k, k + n), proposed)) continue;
      const [rest, next] = before ? [words.slice(k + n), words.slice(k + n, k + n + beside.length)] : [words.slice(0, k), words.slice(Math.max(0, k - beside.length), k)];
      const near = beside.length === 0 ? rest.length === 0 : sameWords(next, beside);
      if (best === undefined || Number(near) > Number(best.near) || (near === best.near && far < best.far)) best = { pIdx, without: rest, near, far };
    }
  }
  return best;
}
