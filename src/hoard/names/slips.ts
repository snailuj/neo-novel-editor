// The note that a name leading nowhere was probably meant for. Pure.
import { plainName } from '../../note-editor/names.ts';

export interface Near { id: string; title: string }
type Note = Near & { aliases: readonly string[] };

const ONES = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen';
const TENS = '(?:twen|thir|for|fif|six|seven|eigh|nine)t';
const BIG = 'hundred|thousand|(?:m|b|tr)illion';
const ORDINAL = `first|second|third|fifth|eighth|ninth|twelfth|(?:${ONES}|${BIG})th|${TENS}ieth`;
const ROMAN = 'm{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})';
/** The digits of Chinese and Japanese, which stand among other letters with no space. */
const HAN = '零一二三四五六七八九十百千';
/** A word that is a number: digits of any script, Roman, or an English word. */
const NUMBER = new RegExp(`^(?:[\\p{N}${HAN}]+|${ROMAN}|(?:${TENS}y)?(?:${ONES}|${ORDINAL})|${TENS}y|zero|${BIG})$`, 'u');

/** A name's letters without what a writer may leave out: capitals, accents, curls. A mark that makes another letter, as in Hindi, stays. */
const lettersOf = (name: string): string[] => [...name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[‘’ʼ]/g, '\'').replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim()];

const WORD = new RegExp(`[\\p{N}${HAN}]+|(?:(?![${HAN}])[\\p{L}\\p{M}])+`, 'gu');
const wordsOf = (letters: readonly string[]): string[] => letters.join('').match(WORD) ?? [];
const isLetter = (word: string) => [...word].length === 1;
/** What numbers a name off from others like it: its numbers, and a letter that ends it. */
const numbersIn = (words: readonly string[]): string => words.filter((word, i) => NUMBER.test(word) || (i > 0 && i === words.length - 1 && isLetter(word))).join(' ');

/** Whether two names are told apart by a number, or by a word of one letter, and so are two names and no slip. */
function numberedApart(a: readonly string[], b: readonly string[]): boolean {
  const numbers = (word: string) => isLetter(word) || NUMBER.test(word);
  if (a.length === b.length) return a.some((word, i) => word !== b[i] && numbers(word) && numbers(b[i]!));
  const [one, other] = [a.filter(isLetter), b.filter(isLetter)];
  return numbersIn(a) !== numbersIn(b) || (one.length === other.length && one.some((letter, i) => letter !== other[i]));
}

/** How many letters may differ, by how many there are. */
const allowed = (letters: number): number => (letters < 5 ? 0 : letters < 8 ? 1 : 2);

/** How many letters are added, dropped, changed or swapped with a neighbour, or Infinity past `most`. Only pairs of places no further apart than that are looked at. */
function apart(a: readonly string[], b: readonly string[], most: number): number {
  let [last, row]: [number[], number[]] = [[], b.map((_, j) => j).concat(b.length)];
  for (let i = 1; i <= a.length; i++) {
    const next: number[] = [i];
    let least = i;
    for (let j = Math.max(1, i - most); j <= Math.min(b.length, i + most); j++) {
      const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? last[j - 2] ?? Infinity : Infinity;
      const kept = (row[j - 1] ?? Infinity) - (a[i - 1] === b[j - 1] ? 1 : 0);
      next[j] = 1 + Math.min(row[j] ?? Infinity, next[j - 1] ?? Infinity, kept, swapped);
      least = Math.min(least, next[j]!);
    }
    if (least > most) return Infinity;
    [last, row] = [row, next];
  }
  return row[b.length] ?? Infinity;
}

/** Which letters there are, and which more than once, a bit for each of 32 kinds. One letter that differs sets or clears two bits of each at the most. */
function kindsOf(letters: readonly string[]): [some: number, more: number] {
  let [some, more] = [0, 0];
  for (const letter of letters) {
    const bit = 1 << (letter.codePointAt(0)! & 31);
    more |= some & bit;
    some |= bit;
  }
  return [some, more];
}
/** How many bits are set, added up side by side: it is asked for every pair of names. */
function bitsIn(n: number): number {
  const twos = n - ((n >>> 1) & 0x55555555);
  const fours = (twos & 0x33333333) + ((twos >>> 2) & 0x33333333);
  return Math.imul((fours + (fours >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

/** Given a name that leads nowhere, the note it is probably a slip of: none, one, or each of those equally near. */
export function slipsAmong(notes: Iterable<Note>): (name: string) => Near[] {
  const byLength: { letters: string[]; kinds: [number, number]; n: number; note: Near }[][] = [];
  let n = 0;
  for (const { id, title, aliases } of notes) {
    n++;
    for (const letters of [title, plainName(title), ...aliases].map(lettersOf)) {
      (byLength[letters.length] ??= []).push({ letters, kinds: kindsOf(letters), n, note: { id, title } });
    }
  }
  return (name) => {
    const letters = lettersOf(name);
    const [some, more] = kindsOf(letters);
    const words = wordsOf(letters);
    const found = new Map<string, { near: number; n: number; note: Near }>();
    for (let length = Math.max(0, letters.length - 2); length <= letters.length + 2; length++) {
      const most = allowed(Math.min(length, letters.length));
      for (const other of Math.abs(length - letters.length) > most ? [] : byLength[length] ?? []) {
        if (bitsIn(some ^ other.kinds[0]) > 2 * most || bitsIn(more ^ other.kinds[1]) > 2 * most) continue;
        const near = apart(letters, other.letters, most);
        if (near > most || near >= (found.get(other.note.id)?.near ?? Infinity) || numberedApart(words, wordsOf(other.letters))) continue;
        found.set(other.note.id, { near, n: other.n, note: other.note });
      }
    }
    const least = Math.min(...[...found.values()].map(({ near }) => near));
    return [...found.values()].filter(({ near }) => near === least).sort((a, b) => a.n - b.n).map(({ note }) => note);
  };
}
