// Puts the offline side of a clash in the page's own marks sidecar, as suggestions the
// writer accepts or withdraws. The sidecar sits at the path src/hoard/marks/store.ts reads.
import { createHash } from 'node:crypto';
import type { HoardMarksV1, Mark } from '../../src/generated/hoard-marks-v1.js';
import { validateHoardMarksV1 } from '../../src/generated/validators.cjs';
import { newMark } from '../../src/hoard/marks/model.ts';
import type { Suggestion } from './html.ts';
import type { Json } from './json.ts';
import type { Ask } from './pending.ts';
import { askedSince } from './since.ts';

/** The marks sidecar of a chapter, wiki page or sources page, or null for a file that has none. */
export function marksPathFor(p: string): string | null {
  const chapter = /^(book-[^/]+)\/chapters\/([^/]+)\.html$/.exec(p);
  if (chapter) return `.neo/${chapter[1]}/chapters/${chapter[2]}.json`;
  if (/^(?:wiki|sources)\/.+\.html$/.test(p)) return `.neo/marks/${p}.json`;
  return null;
}

export const isMarksPath = (p: string): boolean => /^\.neo\/(?:book-[^/]+\/chapters\/[^/]+|marks\/(?:wiki|sources)\/.+\.html)\.json$/.test(p);

/** The page a marks sidecar is for: marksPathFor the other way round. */
export function markedPathFor(p: string): string | null {
  const chapter = /^\.neo\/(book-[^/]+)\/chapters\/([^/]+)\.json$/.exec(p);
  if (chapter) return `${chapter[1]}/chapters/${chapter[2]}.html`;
  return /^\.neo\/marks\/((?:wiki|sources)\/.+\.html)\.json$/.exec(p)?.[1] ?? null;
}

export const NO_MARKS = '{"version":1,"marks":[]}';

/** `id` is the id of the save (Idempotency-Key). */
export interface SuggestionContext { path: string; id: string; device: string; head: string | null; at: string }
/** What a merge asks of the page's marks: see MergedPage. */
export interface MarkChanges { suggestions: Suggestion[]; settled: string[]; taken: string[] }

const waits = (m: Mark) => m.state === 'open' || m.state === 'flagged';

function readMarks(sidecar: Buffer | null): HoardMarksV1 | null {
  try {
    const data = JSON.parse(sidecar?.toString('utf8') ?? NO_MARKS);
    return validateHoardMarksV1(data) ? data : null;
  } catch {
    return null;
  }
}

/** The id of the mark that holds what was asked for after mark `id` was answered; the `nth` when it was answered more than once. */
const laterId = (id: string, nth: number) => `m-merge-${createHash('sha256').update(JSON.stringify(['later', id, nth])).digest('hex').slice(0, 24)}`;

/** Those of these marks that still wait for the writer or were accepted, for mergeHtml, and those that hold what one of them asked for after it was answered. */
export function heldMarks(sidecar: Buffer | null, ids: readonly string[]): Mark[] {
  const marks = readMarks(sidecar)?.marks ?? [];
  const there = new Set(marks.map((m) => m.id));
  const wanted = new Set(ids);
  for (const id of wanted) for (let nth = 0; there.has(laterId(id, nth)); nth += 1) wanted.add(laterId(id, nth)); // a Set grows while it is walked
  return marks.filter((m) => wanted.has(m.id) && (waits(m) || m.state === 'accepted'));
}

/**
 * The sidecar with these suggestions in it, the id of each one's mark and the ids that are
 * new; null when the sidecar there, or the one it would become, does not read as the schema says.
 *
 * A suggestion that takes the place of older marks goes into the first of them, so what was
 * said about it stays. The others, and a mark that asks for nothing any more, are closed as
 * rejected and not taken out, since another device may be answering them. One whose words the
 * page has by now was accepted, and is closed as that.
 *
 * A new mark's id comes from the save. The sidecar is written before the page, so a save sent
 * again after a crash between the two finds the marks it made and writes them again, not more.
 */
export function addSuggestions(sidecar: Buffer | null, { suggestions, settled, taken }: MarkChanges, ctx: SuggestionContext): { bytes: Buffer; ids: string[]; made: string[] } | null {
  const data = readMarks(sidecar);
  if (data === null) return null;
  const stem = `m-merge-${createHash('sha256').update(JSON.stringify([ctx.path, ctx.id])).digest('hex').slice(0, 24)}`;
  const on = ctx.device === '' ? '' : ` on ${ctx.device.slice(0, 100)}`;
  const marks = new Map(data.marks.map((m) => [m.id, m]));
  const close = (id: string, state: 'accepted' | 'rejected' = 'rejected') => {
    const m = marks.get(id);
    if (m && waits(m)) marks.set(id, { ...m, state, history: [...m.history, { state, who: 'author', at: ctx.at }] });
  };

  // Open again after an accept, it stays so: the page without its words is on its way.
  const undone = (id: string) => marks.get(id)?.history.at(-1)?.state === 'open';
  for (const id of taken) if (!undone(id)) close(id, 'accepted');
  const ofThisSave = new Set([...marks.values()].filter((m) => m.id.startsWith(`${stem}-`)).map((m) => m.id));
  const ids: string[] = [];
  const made: string[] = [];
  let nth = 0;
  const nextId = () => { for (;;) { nth += 1; const id = `${stem}-${nth}`; const m = marks.get(id); if (m === undefined || waits(m)) return id; } };
  for (const s of suggestions) {
    const [first, ...others] = s.replaces.filter((id) => marks.has(id));
    others.forEach((other) => close(other));
    const id = first ?? nextId();
    const anchor = { ...s.anchor, commit: ctx.head };
    const { proposed: _before, ...old } = marks.get(id) ?? newMark({
      id, kind: s.kind, anchor, proposed: s.proposed, who: 'author', at: ctx.at,
      body: `Kept from an edit${on} that clashed with a newer copy.`,
    });
    marks.set(id, { ...old, kind: s.kind, anchor, ...(s.proposed === undefined ? {} : { proposed: s.proposed }) });
    ids.push(id);
    if (first === undefined) made.push(id);
    ofThisSave.delete(id);
  }
  for (const id of [...settled, ...ofThisSave]) close(id);

  const out: HoardMarksV1 = { ...data, marks: [...marks.values()] };
  if (sidecar !== null && JSON.stringify(out) === JSON.stringify(data)) return { bytes: sidecar, ids, made };
  return validateHoardMarksV1(out) ? { bytes: Buffer.from(`${JSON.stringify(out, null, 2)}\n`), ids, made } : null;
}

/** `offline` with each entry the server also gained since `base` replaced by the server's copy of it, one for one. */
function joinEntries<T extends { at: string }>(base: T[], server: T[], offline: T[], key: (entry: T) => string): T[] {
  const old = new Set(base.map((e) => JSON.stringify(e)));
  const gained = (list: T[]) => list.filter((e) => !old.has(JSON.stringify(e)));
  const theirs = gained(server);
  return offline.map((e) => {
    const i = old.has(JSON.stringify(e)) ? -1 : theirs.findIndex((x) => key(x) === key(e));
    return i === -1 ? e : theirs.splice(i, 1)[0];
  });
}

/** A mark's own words: the thread entry it was made with, which newMark gives this id. */
const ownWords = (m: Mark) => m.thread.filter((e) => e.id === `${m.id}-0`);
/** What the writer did when they made the mark, without the ids, time and commit each run of it gives. */
const made = (m: Mark) => JSON.stringify([m.kind, { ...m.anchor, commit: null }, m.proposed ?? null, m.created.who, ownWords(m).map((e) => e.body)], (_k, v) => (
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

/**
 * The three sidecars with each act of the writer that is on both sides under two ids made one.
 * A librarian op made offline runs on the device and again on the server, and each run makes
 * its own ids and times. The device mostly takes the server's sidecar afterwards, but when it
 * has another change in the file it sends the file, and a merge by id would keep both.
 *
 * A mark both sides gained counts as one when its kind, place and words are the same, and then
 * what each side did to it since merges as for any mark. Marks that differ all stay.
 */
export function joinRepeats(sides: [Json, Json, Json]): [Json, Json, Json] {
  if (!sides.every((v) => validateHoardMarksV1(v))) return sides;
  const [base, server, offline] = sides as unknown as HoardMarksV1[];
  const [inBase, inServer, inOffline] = [base, server, offline].map((d) => new Map(d.marks.map((m) => [m.id, m])));
  const gained = server.marks.filter((m) => !inBase.has(m.id) && !inOffline.has(m.id));
  const born: Mark[] = [];
  const marks = offline.marks.map((o) => {
    let s = inServer.get(o.id);
    let b = inBase.get(o.id);
    let mine = o;
    if (!s && !b) {
      const i = gained.findIndex((m) => made(m) === made(o));
      if (i === -1) return o;
      [s] = gained.splice(i, 1);
      b = { ...s, state: 'open', thread: ownWords(s), history: [] };
      born.push(b);
      const own = new Set(ownWords(o));
      mine = { ...s, state: o.state, thread: [...ownWords(s), ...o.thread.filter((e) => !own.has(e))], history: o.history };
    }
    if (!s) return o;
    return {
      ...mine,
      thread: joinEntries(b?.thread ?? [], s.thread, mine.thread, (e) => JSON.stringify([e.who, e.body])),
      history: joinEntries(b?.history ?? [], s.history, mine.history, (e) => JSON.stringify([e.who, e.state])),
    };
  });
  return [{ ...base, marks: [...base.marks, ...born] }, server, { ...offline, marks }] as unknown as [Json, Json, Json];
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const askOf = (m: Mark): Ask => ({ kind: m.kind, anchor: m.anchor, ...(m.proposed === undefined ? {} : { proposed: m.proposed }) });
const withAsk = ({ proposed: _before, ...m }: Mark, { kind, anchor, proposed }: Mark): Mark => ({ ...m, kind, anchor, ...(proposed === undefined ? {} : { proposed }) });
/** What a mark asks for; where it stands and since which commit is no part of that. */
const wants = (m: Mark) => JSON.stringify([m.kind, m.anchor.exact, m.proposed?.trim()]);

/**
 * The three sidecars with every suggestion one side answered settled on both, so that the merge
 * never has two answers, or an answer and other words, for one mark.
 *
 * - An answer stands over a mark that waits. Of two answers accepted stands, for the page has
 *   the words by then; of two accepted the one with the words the mark had; else the server's.
 * - A mark keeps the words it had where it was answered. What was asked for on the other side
 *   meanwhile, which the writer had not seen, becomes a mark of its own that waits.
 *
 * `page` is the page the marks are on, as the server has it.
 */
export function settleAnswers(sides: [Json, Json, Json], page: Buffer | null, { head, at }: Pick<SuggestionContext, 'head' | 'at'>): [Json, Json, Json] {
  if (!sides.every((v) => validateHoardMarksV1(v))) return sides;
  const [base, server, offline] = sides as unknown as HoardMarksV1[];
  const inBase = new Map(base.marks.map((m) => [m.id, m]));
  const inOffline = new Map(offline.marks.map((m) => [m.id, m]));
  const known = new Set([...server.marks, ...offline.marks].map((m) => m.id));
  const settled = new Map<string, Mark>();
  const later: Mark[] = [];
  for (const s of server.marks) {
    const o = inOffline.get(s.id);
    if (o === undefined || (waits(s) && waits(o))) continue;
    const b = inBase.get(s.id);
    // Only one side did anything to it, or it was answered before and either side may have opened it again.
    if (b !== undefined && (!waits(b) || sameValue(s, b) || sameValue(o, b))) continue;
    // Whose answer stands: `by` gave it, `other` is the mark on the other side.
    const [yes, alsoYes] = [s.state === 'accepted', o.state === 'accepted'];
    // Both accepted: the writer answered the words it had before, and the merge that closed it had others.
    const byOffline = yes && alsoYes && b !== undefined && wants(o) === wants(b) && wants(s) !== wants(b);
    const byServer = waits(o) || (!waits(s) && !byOffline && (yes || !alsoYes));
    const [by, other] = byServer ? [s, o] : [o, s];
    const old = b?.history ?? [];
    const gained = (m: Mark) => m.history.filter((e) => !old.some((x) => sameValue(x, e)));
    const mine = gained(by);
    const history = [...old, ...gained(other).filter((e) => !mine.some((x) => x.state === e.state && x.who === e.who)), ...mine];
    settled.set(s.id, { ...by, history });
    if (!waits(other) || wants(by) === wants(other)) continue;
    const more = askedSince(page, askOf(by), askOf(other), by.state === 'accepted');
    if (more === null) continue;
    let nth = 0;
    while (known.has(laterId(s.id, nth))) nth += 1;
    const id = laterId(s.id, nth);
    known.add(id);
    later.push(newMark({
      id, kind: more.kind, anchor: { ...more.anchor, commit: head }, proposed: more.proposed, who: 'author', at,
      body: `Typed after the suggestion before it was ${by.state}, and not seen when that was done.`,
    }));
  }
  if (settled.size === 0) return sides;
  const settle = (data: HoardMarksV1) => ({ ...data, marks: [...data.marks.map((m) => { const x = settled.get(m.id); return x === undefined ? m : { ...withAsk(m, x), state: x.state, history: x.history }; }), ...later] });
  return [base, settle(server), settle(offline)] as unknown as [Json, Json, Json];
}
