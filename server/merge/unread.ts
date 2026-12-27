// A card closed because "the page reads like this already" was closed by what one device
// showed. That page may be the device's own from before the clash, with the server's copy
// still on its way, and then the words would leave the page with their card shut. So the
// server closes such a card only when its own copy of the page reads as the card asks.
import type { Mark } from '../../src/generated/hoard-marks-v1.js';
import { hasSwap } from '../../src/hoard/marks/swap.ts';
import { marksIn, marksText, pageOfMarks } from './marks.ts';

/**
 * A device's marks file with each card it closed that way since `before` open again, where `read`
 * does not give a page that has the card's paragraphs; the same buffer when there is none. It is
 * asked of what the device sent, before any merge, so another side's answer to the card stands.
 */
export async function keepUnread(p: string, sent: Buffer, before: Buffer | null, read: (page: string) => Promise<Buffer | null>): Promise<Buffer> {
  const data = marksIn(sent);
  if (data === null) return sent;
  const old = new Map((marksIn(before)?.marks ?? []).map((m) => [m.id, m.history.length]));
  let opened = false;
  const marks: Mark[] = [];
  for (const m of data.marks) {
    const last = m.history.at(-1);
    const page = last?.on !== undefined && m.history.length > (old.get(m.id) ?? 0) ? await read(pageOfMarks(p, last.on)) : undefined;
    if (page === undefined || (page !== null && hasSwap(page.toString('utf8'), m))) { marks.push(m); continue; }
    opened = true;
    const history = m.history.slice(0, -1);
    marks.push({ ...m, state: history.at(-1)?.state ?? 'open', history });
  }
  return opened ? marksText({ ...data, marks }) : sent;
}
