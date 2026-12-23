// Puts the offline side of a clash in the page's own marks sidecar, as suggestions the
// writer accepts or withdraws. The sidecar sits at the path src/hoard/marks/store.ts reads.
import { createHash } from 'node:crypto';
import type { HoardMarksV1, Mark } from '../../src/generated/hoard-marks-v1.js';
import { validateHoardMarksV1 } from '../../src/generated/validators.cjs';
import { newMark } from '../../src/hoard/marks/model.ts';
import type { Suggestion } from './html.ts';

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
