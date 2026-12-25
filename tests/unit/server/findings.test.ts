// Rule Told-Findings-Name-Served-Files-Alone: of what hoard's tools print, a device is told a
// line for each finding about a served file, in the rule's own words, and how many others there
// are. No name or word of another file is in it, whatever form the line has.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Discreet, toldError } from '../../../server/errors.ts';
import { othersLine, toldOf } from '../../../server/findings.ts';
import { GitError } from '../../../server/history/runner.ts';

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

test('an error of git\'s or the system\'s is told by what failed, and why where that names no file; the server\'s own is told as it is', async () => {
  const failed = (stderr: string) => toldError(new GitError('exit', ['-c', 'core.x=1', 'pull', '--rebase'], { exitCode: 1, stderr }));
  assert.match(failed('error: cannot lock private/secret.md'), /^git pull failed; the server's log/);
  assert.match(failed('ssh: Could not resolve hostname\nfatal: Could not resolve host: secret.invalid'), /^git pull failed \(Could not resolve host\)/);
  const missing = await readFile('/no/such/secret.md').then(() => null, (err: unknown) => err);
  assert.match(toldError(missing), /^the server could not open a file \(ENOENT\)/);
  assert.doesNotMatch([failed('private/secret.md'), toldError(missing), toldError(new Discreet('one file', 'private/secret.md'))].join(), /secret/);
  assert.equal(toldError(new Error('the clone has no branch checked out')), 'the clone has no branch checked out');
});
