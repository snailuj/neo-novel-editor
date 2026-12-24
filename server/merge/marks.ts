// Puts the offline side of a clash in the page's own marks sidecar, as suggestions the
// writer accepts or withdraws. The sidecar sits at the path src/hoard/marks/store.ts reads.
import { createHash } from 'node:crypto';
import type { HoardMarksV1, Mark } from '../../src/generated/hoard-marks-v1.js';
import { validateHoardMarksV1 } from '../../src/generated/validators.cjs';
import { newMark } from '../../src/hoard/marks/model.ts';
import { TREES } from '../../src/hoard/pages/identity.ts';
import type { Suggestion } from './html.ts';
import type { Json } from './json.ts';

const PAGE = `(?:${TREES.join('|')})\\/.+\\.html`;
const IS_PAGE = new RegExp(`^${PAGE}$`);
const IS_MARKS = new RegExp(`^\\.neo\\/(?:book-[^/]+\\/chapters\\/[^/]+|marks\\/${PAGE})\\.json$`);

/** The marks sidecar of a chapter or of a page in one of the library's trees, or null for a file that has none. */
export function marksPathFor(p: string): string | null {
  const chapter = /^(book-[^/]+)\/chapters\/([^/]+)\.html$/.exec(p);
  if (chapter) return `.neo/${chapter[1]}/chapters/${chapter[2]}.json`;
  if (IS_PAGE.test(p)) return `.neo/marks/${p}.json`;
  return null;
}

export const isMarksPath = (p: string): boolean => IS_MARKS.test(p);

/** The page whose marks these are; `chId` names the chapter of the book, which another one's marks may be about once theirs is gone. */
export const pageOfMarks = (p: string, chId: string): string => {
  const book = /^\.neo\/(book-[^/]+)\/chapters\//.exec(p);
  return book ? `${book[1]}/chapters/${chId}.html` : p.slice('.neo/marks/'.length, -'.json'.length);
};

export const NO_MARKS = '{"version":1,"marks":[]}';

/** `id` is the id of the save (Idempotency-Key). */
export interface SuggestionContext { path: string; id: string; device: string; head: string | null; at: string }
/** What a merge asks of the page's marks: see MergedPage. */
export interface MarkChanges { suggestions: Suggestion[]; settled: string[] }

/** An open mark waits for the writer. */
export const waits = (m: Mark) => m.state === 'open' || m.state === 'flagged';

export function marksIn(sidecar: Buffer | null): HoardMarksV1 | null {
  try {
    const data = JSON.parse(sidecar?.toString('utf8') ?? NO_MARKS);
    return validateHoardMarksV1(data) ? data : null;
  } catch {
    return null;
  }
}

export const marksText = (data: HoardMarksV1): Buffer => Buffer.from(`${JSON.stringify(data, null, 2)}\n`);

/** The id of the mark that holds what was asked for after mark `id` was answered; the `nth` when it was answered more than once. */
const laterId = (id: string, nth: number) => `m-merge-${createHash('sha256').update(JSON.stringify(['later', id, nth])).digest('hex').slice(0, 24)}`;

/** Those of these marks that are there, answered or not, and those that hold what one of them asked for after it was answered. */
export function heldMarks(sidecar: Buffer | null, ids: readonly string[]): Mark[] {
  const marks = marksIn(sidecar)?.marks ?? [];
  const there = new Set(marks.map((m) => m.id));
  const wanted = new Set(ids);
  for (const id of wanted) for (let nth = 0; there.has(laterId(id, nth)); nth += 1) wanted.add(laterId(id, nth)); // a Set grows while it is walked
  return marks.filter((m) => wanted.has(m.id));
}

/**
 * The sidecar with these suggestions in it, the id of each one's mark and the ids that are
 * new; null when the sidecar there, or the one it would become, does not read as the schema says.
 *
 * A suggestion that takes the place of older marks goes into the first of them, so what was
 * said about it stays. The others, and a mark that asks for nothing any more, are closed as
 * rejected and not taken out, since another device may be answering them.
 *
 * A new mark's id comes from the save. The sidecar is written before the page, so a save sent
 * again after a crash between the two finds the marks it made and writes them again, not more.
 */
export function addSuggestions(sidecar: Buffer | null, { suggestions, settled }: MarkChanges, ctx: SuggestionContext): { bytes: Buffer; ids: string[]; made: string[] } | null {
  const data = marksIn(sidecar);
  if (data === null) return null;
  const stem = `m-merge-${createHash('sha256').update(JSON.stringify([ctx.path, ctx.id])).digest('hex').slice(0, 24)}`;
  const on = ctx.device === '' ? '' : ` on ${ctx.device.slice(0, 100)}`;
  const marks = new Map(data.marks.map((m) => [m.id, m]));
  const close = (id: string) => {
    const m = marks.get(id);
    if (m && waits(m)) marks.set(id, { ...m, state: 'rejected', history: [...m.history, { state: 'rejected', who: 'author', at: ctx.at }] });
  };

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
    const { proposed: _before, swap: _was, ...old } = marks.get(id) ?? newMark({
      id, kind: s.kind, anchor, proposed: s.proposed, who: 'author', at: ctx.at,
      body: `Kept from an edit${on} that clashed with a newer copy.`,
    });
    marks.set(id, { ...old, kind: s.kind, anchor, ...(s.proposed === undefined ? {} : { proposed: s.proposed }), swap: s.swap });
    ids.push(id);
    if (first === undefined) made.push(id);
    ofThisSave.delete(id);
  }
  for (const id of [...settled, ...ofThisSave]) close(id);

  const out: HoardMarksV1 = { ...data, marks: [...marks.values()] };
  if (sidecar !== null && JSON.stringify(out) === JSON.stringify(data)) return { bytes: sidecar, ids, made };
  return validateHoardMarksV1(out) ? { bytes: marksText(out), ids, made } : null;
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
const made = (m: Mark) => JSON.stringify([m.kind, { ...m.anchor, commit: null }, m.proposed ?? null, m.swap ?? null, m.created.who, ownWords(m).map((e) => e.body)], (_k, v) => (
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
/** What a mark asks for. */
const askOf = ({ kind, anchor, proposed, swap }: Mark) => ({ kind, anchor, ...(proposed === undefined ? {} : { proposed }), ...(swap === undefined ? {} : { swap }) });
const withAsk = ({ proposed: _before, swap: _was, ...m }: Mark, from: Mark): Mark => ({ ...m, ...askOf(from) });
/** The words of that; where the mark stands, and what is on the page there by now, are no part of them. */
const wants = (m: Mark) => JSON.stringify([m.kind, ...(m.swap === undefined ? [m.anchor.exact, m.proposed] : m.swap.card)]);
const RANK: Partial<Record<Mark['state'], number>> = { accepted: 3, rejected: 2, resolved: 2, flagged: 1 };
const rank = (m: Mark) => RANK[m.state] ?? 0;

/**
 * The three sidecars with every mark whose state both sides changed settled on both, so that the
 * merge never has two answers, or an answer and other words, for one mark.
 *
 * - An answer stands over a mark that waits, and of two answers accepted stands, for the page
 *   has the words by then. Of two accepted the one with the words the mark had; else the
 *   server's.
 * - A suggestion keeps the words it had where it was answered. What it asks for on the other
 *   side by now, which the writer had not seen, becomes one of its own that waits.
 */
export function settleAnswers(sides: [Json, Json, Json], { head, at }: Pick<SuggestionContext, 'head' | 'at'>): [Json, Json, Json] {
  if (!sides.every((v) => validateHoardMarksV1(v))) return sides;
  const [base, server, offline] = sides as unknown as HoardMarksV1[];
  const inBase = new Map(base.marks.map((m) => [m.id, m]));
  const inOffline = new Map(offline.marks.map((m) => [m.id, m]));
  const known = new Set([...server.marks, ...offline.marks].map((m) => m.id));
  const settled = new Map<string, Mark>();
  const later: Mark[] = [];
  for (const s of server.marks) {
    const o = inOffline.get(s.id);
    if (o === undefined) continue;
    const b = inBase.get(s.id);
    const old = b?.history ?? [];
    const moved = (m: Mark) => !sameValue(m.history, old);
    // Both accepted: the writer answered the words it had before, and the other side has others.
    const mineIsOld = rank(s) === rank(o) && b !== undefined && wants(o) === wants(b) && wants(s) !== wants(b);
    const [by, other] = rank(o) > rank(s) || (mineIsOld && !waits(o)) ? [o, s] : [s, o];
    const twice = moved(s) && moved(o) && !sameValue(s.history, o.history);
    const unseen = waits(other) && !waits(by) && moved(by) && wants(by) !== wants(other);
    if (!twice && !unseen && (waits(other) || wants(s) === wants(o))) continue;
    const gained = (m: Mark) => m.history.slice(old.length); // a history only grows
    const mine = gained(by);
    const history = [...old, ...gained(other).filter((e) => !mine.some((x) => x.state === e.state && x.who === e.who)), ...mine];
    settled.set(s.id, { ...by, history });
    if (!unseen) continue;
    let nth = 0;
    while (known.has(laterId(s.id, nth))) nth += 1;
    const id = laterId(s.id, nth);
    known.add(id);
    const { kind, anchor, proposed, swap } = other;
    later.push({
      ...newMark({ id, kind, anchor: { ...anchor, commit: head }, proposed, who: 'author', at, body: `Typed after the suggestion before it was ${by.state}, and not seen when that was done.` }),
      ...(swap === undefined ? {} : { swap }),
    });
  }
  if (settled.size === 0) return sides;
  const settle = (data: HoardMarksV1) => ({ ...data, marks: [...data.marks.map((m) => { const x = settled.get(m.id); return x === undefined ? m : { ...withAsk(m, x), state: x.state, history: x.history }; }), ...later] });
  return [base, settle(server), settle(offline)] as unknown as [Json, Json, Json];
}
