// Changes of one file on two devices, made so that the server merges them or refuses them: it
// merges a stale save only where an unchanged block, list item or key stands between the two
// sides' changes (save-id.md).
import { editUnit, unitHolding, type ClashHow, type Edit, type Mint } from './content.ts';
import { wordsIn } from './oracle.ts';
import type { Rng } from './rng.ts';

/** `apart` merges; `same` (one unit) and `beside` (the unit next to it) touch, and are refused. */
export type Meet = 'apart' | 'same' | 'beside';
/** One side's change of a copy of the file both started from. */
export type Change = (before: string, how: ClashHow, mint: Mint) => Edit;

/** How many distinct paragraphs, lines or tags a roomy file ends with. */
export const ROOM = 10;
const KEYS = ['title', 'note', 'blurb'] as const;

type Fields = Record<string, unknown> & { tags?: string[] };
const jsonText = (value: Fields) => `${JSON.stringify(value, null, 2)}\n`;
const fresh = (mint: Mint) => Array.from({ length: ROOM }, () => mint());

/** `before` with ROOM new units at its end; a JSON file also gets the keys it lacks. */
export function makeRoom(p: string, before: string, mint: Mint): Edit {
  const name = `add ${ROOM} units at the end`;
  if (p.endsWith('.json')) {
    const data = JSON.parse(before) as Fields;
    for (const key of KEYS) data[key] ??= mint();
    data.tags = [...(data.tags ?? []), ...fresh(mint)];
    return { name, after: jsonText(data) };
  }
  const units = fresh(mint).map((word) => `${word} ${mint()}`);
  const added = p.endsWith('.html') ? units.map((u) => `<p>${u}</p>`).join('') : units.map((u) => `${u}\n`).join('');
  return { name, after: before + added };
}

/** The text of each of the last units of a page or a text file that are plain, whole units. */
function endUnits(p: string, text: string): string[] {
  if (!p.endsWith('.html')) return text.split('\n').filter(Boolean);
  const end = /(?:<p>[^<]*<\/p>)*$/.exec(text)![0];
  return [...end.matchAll(/<p>([^<]*)<\/p>/g)].map((m) => m[1]);
}

/** Whether each of `units` holds a word and stands nowhere else in `text`: the merge refuses a repeat. */
const distinct = (units: string[], text: string) => units.every((u) => wordsIn(u).length > 0 && text.split(wordsIn(u)[0]).length === 2);

/** A word of each of the last ROOM units; null when the file does not end in that many distinct ones. */
export function tailOf(p: string, text: string): string[] | null {
  let units: string[];
  if (p.endsWith('.json')) {
    const data = JSON.parse(text) as Fields;
    if (KEYS.some((k) => !(k in data))) return null;
    units = data.tags ?? [];
  } else units = endUnits(p, text);
  const last = units.slice(-ROOM);
  return last.length === ROOM && distinct(last, text) ? last.map((u) => wordsIn(u)[0]) : null;
}

/**
 * A change of a tag list at the tag holding `word`: a new tag put in ahead of it, or it taken
 * out. No tag is reworded, as the app rewords no item of its lists: the device would keep both.
 */
const tagChange = (word: string): Change => (before, how, mint) => {
  const data = JSON.parse(before) as Fields;
  const at = data.tags!.findIndex((t) => wordsIn(t).includes(word));
  if (how === 'delete') data.tags!.splice(at, 1);
  else data.tags!.splice(at, 0, mint());
  return { name: `${how === 'delete' ? 'remove' : 'insert'} list item ${at}`, after: jsonText(data) };
};

/** A change of the unit holding `word`, on a page, in a text file or in a tag list. */
export const changeAt = (rng: Rng, p: string, word: string): Change => (p.endsWith('.json')
  ? tagChange(word)
  : (before, how, mint) => editUnit(rng, p, before, unitHolding(p, before, word), how, mint));

/** A change of the `at`th of the three keys, which `tailOf` asks a JSON file to have. */
const keyChange = (rng: Rng, p: string, at: number): Change => (before, how, mint) => editUnit(rng, p, before, at, how, mint);

/**
 * Two places of the tail that meet as asked. Never the first: the server holds it in one block
 * with what comes before, and deleting it would draw the second into that block.
 */
export function places(rng: Rng, meet: Meet): [number, number] {
  const i = 1 + rng.int(ROOM - 3);
  if (meet === 'same') return [i, i];
  return [i, meet === 'beside' ? i + 1 : i + 2 + rng.int(ROOM - 2 - i)];
}

/** Changes for two copies of a roomy file, in no order of place; in a JSON file, of keys or of tags. */
export function twoChanges(rng: Rng, p: string, text: string, meet: Meet): [Change, Change] {
  const tail = tailOf(p, text);
  if (!tail) throw new Error(`harness: ${p} has no room for changes that are ${meet}`);
  let made: [Change, Change];
  if (p.endsWith('.json') && rng.chance(0.5)) {
    const key = rng.int(KEYS.length);
    const other = meet === 'apart' ? (key + 1 + rng.int(KEYS.length - 1)) % KEYS.length : key;
    made = [keyChange(rng, p, key), keyChange(rng, p, other)];
  } else {
    const [i, j] = places(rng, meet);
    // two tags put in ahead of neighbours stand apart, so a tag list has no neighbouring change
    made = [changeAt(rng, p, tail[i]), changeAt(rng, p, tail[p.endsWith('.json') && meet === 'beside' ? i : j])];
  }
  return rng.chance(0.5) ? made : [made[1], made[0]];
}
