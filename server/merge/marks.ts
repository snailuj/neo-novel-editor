// Puts the offline side of a clash in the page's own marks sidecar, as suggestions the
// writer accepts or withdraws. The sidecar sits at the path src/hoard/marks/store.ts reads.
import { createHash } from 'node:crypto';
import type { HoardMarksV1, Mark } from '../../src/generated/hoard-marks-v1.js';
import { validateHoardMarksV1 } from '../../src/generated/validators.cjs';
import { newMark } from '../../src/hoard/marks/model.ts';
import type { Suggestion } from './html.ts';
import type { Json } from './json.ts';

/** The marks sidecar of a chapter, wiki page or sources page, or null for a file that has none. */
export function marksPathFor(p: string): string | null {
  const chapter = /^(book-[^/]+)\/chapters\/([^/]+)\.html$/.exec(p);
  if (chapter) return `.neo/${chapter[1]}/chapters/${chapter[2]}.json`;
  if (/^(?:wiki|sources)\/.+\.html$/.test(p)) return `.neo/marks/${p}.json`;
  return null;
}

export const isMarksPath = (p: string): boolean => /^\.neo\/(?:book-[^/]+\/chapters\/[^/]+|marks\/(?:wiki|sources)\/.+\.html)\.json$/.test(p);

export const NO_MARKS = '{"version":1,"marks":[]}';

/** `id` is the id of the save (Idempotency-Key). */
export interface SuggestionContext { path: string; id: string; device: string; head: string | null; at: string }

/**
 * The sidecar with these suggestions after its marks, and each one's mark id; null when the
 * sidecar there, or the one it would become, does not read as the schema says.
 *
 * A mark's id comes from the save and from what is proposed, never from where it lands. The
 * sidecar is written before the page, so a save sent again after a crash between the two may
 * meet a page that has changed: it must add what is new then, and nothing twice.
 */
export function addSuggestions(sidecar: Buffer | null, suggestions: Suggestion[], ctx: SuggestionContext): { bytes: Buffer; ids: string[] } | null {
  let data: HoardMarksV1;
  try {
    data = JSON.parse(sidecar?.toString('utf8') ?? NO_MARKS);
  } catch {
    return null;
  }
  if (!validateHoardMarksV1(data)) return null;
  const have = new Set(data.marks.map((m) => m.id));
  const on = ctx.device === '' ? '' : ` on ${ctx.device.slice(0, 100)}`;
  const added: Mark[] = [];
  const ids: string[] = [];
  const seen = new Map<string, number>();
  for (const s of suggestions) {
    const what = JSON.stringify([ctx.path, ctx.id, s.kind, s.kind === 'deletion' ? s.anchor.exact : s.proposed?.trim()]);
    const nth = (seen.get(what) ?? 0) + 1; // the same words proposed twice are two marks
    seen.set(what, nth);
    const id = `m-merge-${createHash('sha256').update(`${nth} ${what}`).digest('hex').slice(0, 24)}`;
    ids.push(id);
    if (have.has(id)) continue;
    added.push(newMark({
      id, kind: s.kind, anchor: { ...s.anchor, commit: ctx.head }, proposed: s.proposed, who: 'author', at: ctx.at,
      body: `Kept from an edit${on} that clashed with a newer copy.`,
    }));
  }
  if (added.length === 0 && sidecar !== null) return { bytes: sidecar, ids };
  const out: HoardMarksV1 = { ...data, marks: [...data.marks, ...added] };
  return validateHoardMarksV1(out) ? { bytes: Buffer.from(`${JSON.stringify(out, null, 2)}\n`), ids } : null;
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
