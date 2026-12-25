// Rule Told-Findings-Name-Served-Files-Alone: of what hoard's tools print, a device is told a
// line for each finding about a served file, in the rule's own words, and how many others there
// are. No name or word of another file is in it, whatever form the line has.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { othersLine, toldOf } from '../../../server/findings.ts';

const serves = (name: string) => name.startsWith('lore/');

// each as hoard prints it, by what may be told of it
const LINES: Record<string, string | null> = {
  'lore/a.md:12: BD3 wrapped paragraph (one paragraph = one line)': 'lore/a.md:12: BD3 wrapped paragraph',
  'lore/a.md: GC2 human span changed in a librarian commit': 'lore/a.md: GC2 human span changed in a librarian commit',
  "lore/a.md: LK2 basename 'secret' collides with private/secret.md (case-insensitive)": 'lore/a.md: LK2 basename',
  'lore/a.md:3: QV1 quotation not found in [[Secret plans]]: "secret words"': 'lore/a.md:3: QV1 quotation not found in',
  // a page's name can be plain words, with nothing round it
  'lore/a.html: GC13 is not what the converter makes of secret plans.md': 'lore/a.html: GC13 is not what the converter makes of',
  'lore/a.html: missing (src /vault/secret.md)': 'lore/a.html: missing',
  'GC9 author bytes changed outside a suggestion mark: lore/a.md (secret words)': 'lore/a.md: GC9 author bytes changed outside a suggestion mark',
  'GC7 librarian commit must be authored as Secret <secret@example.invalid>': 'GC7 librarian commit must be authored as',
  'GC9 author bytes changed outside a suggestion mark: private/secret.md (secret words)': null,
  'private/secret.md: GC2 human span changed in a librarian commit': null,
  'private/secret.md:4: QV5 quotation is not at line 4': null,
  'secret words in no form known here': null,
};

for (const [line, may] of Object.entries(LINES)) {
  test(`Told-Findings-Name-Served-Files-Alone: ${line}`, () => {
    const told = toldOf([line], serves);
    assert.deepEqual(told, { lines: may === null ? [] : [may], others: may === null ? 1 : 0 });
    assert.doesNotMatch(told.lines.join(), /secret/i);
  });
}

test('Told-Findings-Name-Served-Files-Alone: the others are counted in words, and none is said of none', () => {
  assert.deepEqual(othersLine({ lines: [], others: 0 }), []);
  assert.match(othersLine({ lines: [], others: 1 })[0]!, /^1 finding about/);
  assert.match(othersLine({ lines: [], others: 2 })[0]!, /^2 findings about/);
});
