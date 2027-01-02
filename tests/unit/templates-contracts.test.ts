// A template is a note to whoever opens or edits it: every request about a page takes a template's
// id, but for the two readers that leave blanks out.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

/** The librarian's companion and the Ripple read notes, and a template is not one. */
const READERS_OF_NOTES = new Set(['hoard-companion-read-v1.json', 'hoard-ripple-ask-v1.json', 'ripple-ruling-v1.json']);
const DIRS = ['schemas', 'schemas/ipc'];

/** Each list of trees a schema holds, as an enum or as a pattern's choice. */
function treeLists(node: unknown): string[][] {
  if (!node || typeof node !== 'object') return [];
  const { enum: listed, pattern } = node as { enum?: unknown; pattern?: unknown };
  const choice = typeof pattern === 'string' ? /^\^\(([a-z|]+)\)\//.exec(pattern)?.[1]?.split('|') : undefined;
  const here = [Array.isArray(listed) ? listed as string[] : null, choice ?? null].filter((l): l is string[] => !!l?.includes('writing'));
  return [...here, ...Object.values(node).flatMap(treeLists)];
}

const schemas = DIRS.flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => path.join(dir, f)))
  .map((file) => ({ file, lists: treeLists(JSON.parse(readFileSync(file, 'utf8'))) }))
  .filter(({ lists }) => lists.length);

describe('the trees a request takes', () => {
  it('has templates wherever a page is made, opened or edited', () => {
    const taking = schemas.filter(({ file }) => !READERS_OF_NOTES.has(path.basename(file)));
    assert.ok(taking.length > 8, `only ${taking.length} schemas name the trees`);
    for (const { file, lists } of taking) {
      for (const list of lists) assert.ok(list.includes('templates'), `${file} takes no template: ${list.join(', ')}`);
    }
  });

  it('has none where only notes are read', () => {
    const readers = schemas.filter(({ file }) => READERS_OF_NOTES.has(path.basename(file)));
    assert.equal(readers.length, 3);
    for (const { file, lists } of readers) assert.ok(lists.every((list) => !list.includes('templates')), file);
  });
});
