// Rules for which note a name that leads nowhere was probably meant for (names/slips.ts):
// - Near-By-Letters: up to 4 letters none may differ, up to 7 one, and from 8 two; a swap of two
//   neighbours is one, and capitals, accents and curly quotes are none;
// - Numbers-Tell-Names-Apart: names that differ in a number, in the digits of any script, Roman or
//   words, or in a word of one letter, are never each other's slip; a number misspelt is no number;
// - Any-Name-Of-The-Note: its title, the title without its closing bracket, and its other names;
// - Nearest-Only-And-All-Of-Them: the nearest note is given, and every one that is as near.
// Every name here is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slipsAmong } from '../../src/hoard/names/slips.ts';

const note = (title: string, ...aliases: string[]) => ({ id: `lore/${title}.html`, title, aliases });
const near = (name: string, ...titles: string[]) => slipsAmong(titles.map((title) => note(title)))(name).map((n) => n.title);

test('a name is a slip by how many letters differ, the fewer the shorter it is', () => {
  const rows: [name: string, title: string, slip: boolean][] = [
    ['Ferry Toll', 'Ferry Tolls', true],
    ['Fery Tols', 'Ferry Tolls', true],
    ['Fery Tol', 'Ferry Tolls', false],
    ['Lantren Guild', 'Lantern Guild', true], // a swap is one
    ['Latnren Guild', 'Lantern Guild', true], // and two are two
    ['Harbor', 'Harbour', true],
    ['Harbr', 'Harbour', false], // two letters, and only five in the name
    ['Marle', 'Marel', true],
    ['Mare', 'Marel', false], // four letters
    ['Reed', 'Reef', false],
    ['Rowan Vale', 'Rowan Wake', true],
    ['Kelp Treaty', 'Kelp Trust', false],
    ['Kelp Treaty', 'Ferry Tolls', false],
  ];
  for (const [name, title, slip] of rows) {
    assert.deepEqual(near(name, title), slip ? [title] : [], `${name} for ${title}`);
    assert.deepEqual(near(title, name), slip ? [name] : [], `${title} for ${name}`);
  }
});

test('capitals, accents, spaces and quotes are no letters that differ, whatever the length', () => {
  for (const [name, title] of [['Zoë', 'Zoe'], ['CAFÉ', 'Café'], ['Marel’s Oar', 'Marel\'s Oar'], ['Tide  Tables', 'Tide tables'], ['Ferry Tóll', 'Ferry Tolls']] as const) {
    assert.deepEqual(near(name, title), [title], name);
  }
  // signs that make another letter, and not the same one accented
  assert.deepEqual(near('कि', 'का'), []);
});

test('names that differ in a number are not slips, however it is written', () => {
  for (const [a, b] of [
    ['Chapter 2', 'Chapter 3'], ['Chapter 2', 'Chapter 22'], ['Night Ferry 2', 'Night Ferry'], ['1874 Storm', '1875 Storm'], ['Quay9 Log', 'Quay8 Log'],
    ['Low Water II', 'Low Water III'], ['Low Water iv', 'Low Water vi'], ['Low Water I', 'Low Water'],
    ['Nine Bells', 'Five Bells'], ['The Two Lamps', 'The Ten Lamps'], ['First Quay', 'Fifth Quay'],
    ['Net Room A', 'Net Room B'], ['Appendix C', 'Appendix'],
  ] as const) {
    assert.deepEqual([near(a, b), near(b, a)], [[], []], `${a} and ${b}`);
  }
  for (const [a, b] of [
    ['Chapter Sixteen', 'Chapter Fifteen'], ['The Sixty Lamps', 'The Fifty Lamps'], ['Night Seventy', 'Night Seventeen'], ['Chapter Twenty-One', 'Chapter Twenty-Two'],
    ['The Sixtieth Tide', 'The Fiftieth Tide'], ['Chapter Thirteenth', 'Chapter Thirtieth'], ['Low Water XL', 'Low Water XLI'],
    ['Chapter \u0663', 'Chapter \u0664'], ['Chapter \u0968', 'Chapter \u0969'], ['Chapter \u0661\u0662', 'Chapter \u0661\u0663'], ['Quay\u06f1 Log', 'Quay\u06f2 Log'],
    ['Version A (Time and Bell)', 'Version B (Time and Bell)'], ['Plan A of the Quay', 'Plan B of the Quay'], ['2 Bells Ring', '3 Bels Ring'],
    ['Plan A Quayside', 'Plan B Quay side'], ['The Million Lamps', 'The Billion Lamps'], ['The Millionth Tide', 'The Billionth Tide'],
    ['時と鐘の物語第一章', '時と鐘の物語第二章'], ['時と鐘の物語第十章', '時と鐘の物語第十一章'],
  ] as const) {
    assert.deepEqual([near(a, b), near(b, a)], [[], []], `${a} and ${b}`);
  }
  // a misspelt number is a slip of the number, and one letter more than a word is a slip of the word
  for (const [a, b] of [['Chapter Sixten', 'Chapter Sixteen'], ['Chapter Tow', 'Chapter Two'], ['The Fivty Lamps', 'The Fifty Lamps'], ['The Lamp of Guild', 'The Lamp of a Guild'], ['Net Room Ab', 'Net Room A']] as const) {
    assert.deepEqual(near(a, b), [b], `${a} for ${b}`);
  }
  // the same number, and a letter that differs elsewhere
  for (const [a, b] of [['Chaptre 2', 'Chapter 2'], ['Low Watr III', 'Low Water III'], ['Nine Bels', 'Nine Bells'], ['Net Roon B', 'Net Room B'], ['Civic Lamp', 'Civil Lamp'], ['Marels Oar', 'Marel\'s Oar'],
    ['Plan A Quayside', 'Plan A Quay side'], ['The Milion Lamps', 'The Million Lamps'], ['時と鐘の物語第一章', '時と鈴の物語第一章']] as const) {
    assert.deepEqual(near(a, b), [b], `${a} for ${b}`);
  }
});

test('a note is found by its title, the title without its bracket and its other names', () => {
  const find = slipsAmong([note('Lantern Guild (Tidewake)', 'The Lamp Society'), note('Kelp')]);
  for (const name of ['Lantern Gild (Tidewake)', 'Lantern Gild', 'Lantern Guild', 'The Lamp Socety']) {
    assert.deepEqual(find(name), [{ id: 'lore/Lantern Guild (Tidewake).html', title: 'Lantern Guild (Tidewake)' }], name);
  }
  assert.deepEqual(find('The Lamp'), []);
});

test('the nearest note is given alone, and notes equally near all are, in the order they came', () => {
  assert.deepEqual(near('Ferry Toll', 'Ferry Rolls', 'Ferry Tolls'), ['Ferry Tolls']);
  assert.deepEqual(near('Ferry Bolls', 'Ferry Tolls', 'Ferry Rolls'), ['Ferry Tolls', 'Ferry Rolls']);
  // near by two of its names is one note
  assert.deepEqual(slipsAmong([note('Ferry Tolls', 'Ferry Rolls')])('Ferry Bolls').length, 1);
});

/** Letters added, dropped, changed or swapped with a neighbour, worked out the plain way. */
function apart(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? j ? 0 : i : j)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  }
  return d[a.length]![b.length]!;
}

test('among many names it finds what counting every letter of every pair finds', () => {
  let seed = 7;
  const pick = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    const mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % n;
  };
  // letters that no number is made of, and few enough that names fall near each other
  const word = () => Array.from({ length: 3 + pick(8) }, () => 'abeg'[pick(4)]).join('');
  const titles = [...new Set(Array.from({ length: 400 }, word))];
  const find = slipsAmong(titles.map((title) => note(title)));
  const found = { none: 0, one: 0, more: 0 };
  for (let i = 0; i < 800; i++) {
    const name = word();
    if (titles.includes(name)) continue;
    const by = titles.map((title) => {
      const short = Math.min(name.length, title.length);
      const n = apart(name, title);
      return n <= (short < 5 ? 0 : short < 8 ? 1 : 2) ? n : Infinity;
    });
    const least = Math.min(...by);
    const expected = least === Infinity ? [] : titles.filter((_, k) => by[k] === least);
    assert.deepEqual(find(name).map((n) => n.title), expected, name);
    found[expected.length > 1 ? 'more' : expected.length ? 'one' : 'none']++;
  }
  assert.ok(found.none > 20 && found.one > 20 && found.more > 20, JSON.stringify(found));
});
