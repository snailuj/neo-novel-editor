import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createUnsaved } from '../../../src/store/index.ts';

// Rule: each keep is a new file named for its book and chapter, so no keep replaces another,
// even two in one millisecond, and two books' chapters of one id never share a name. The
// app's own folder (main.js, when the library refuses the keep) uses this too.
test('kept copies carry the book and chapter, and two in one millisecond are two files', (t) => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-unsaved-')), 'Unsaved');
  const unsaved = createUnsaved({ dir, log: () => {} });
  t.mock.method(Date.prototype, 'toISOString', () => '2026-01-01T00:00:00.000Z');
  const files = [
    unsaved.keep('book-one', 'c1', '<p>first</p>'),
    unsaved.keep('book-one', 'c1', '<p>second</p>'),
    unsaved.keep('book-two', 'c1', '<p>third</p>'),
  ];
  assert.equal(new Set(files).size, 3, 'three files');
  assert.deepEqual(files.map((f) => fs.readFileSync(f, 'utf8')), ['<p>first</p>', '<p>second</p>', '<p>third</p>']);
  assert.match(path.basename(files[0]), /^book-one-c1-/);
  assert.match(path.basename(files[2]), /^book-two-c1-/);
  assert.throws(() => unsaved.keep('../out', 'c1', 'x'), (err: { code?: string }) => err.code === 'bad_name');
});

// Rule: the same words of one chapter or list are in one file however often they are kept,
// for as long as that file is there. Words whose file is gone are written again.
test('the same words kept again are the file already made, or a new one once it is gone', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-unsaved-')), 'Unsaved');
  const unsaved = createUnsaved({ dir, log: () => {} });
  const first = unsaved.keep('book-one', 'c1', '<p>first</p>');
  const other = unsaved.keep('book-one', 'c1', '<p>second</p>');
  assert.equal(unsaved.keep('book-one', 'c1', '<p>first</p>'), first, 'not only the newest copy counts');
  assert.equal(unsaved.keep('book-one', 'c1', '<p>second</p>'), other);
  assert.equal(fs.readdirSync(dir).length, 2, 'and nothing was written');
  for (const [book, name] of [['book-two', 'c1'], ['book-one', 'c2']]) {
    assert.notEqual(unsaved.keep(book, name, '<p>first</p>'), first, `${book}/${name} has words of its own`);
  }
  fs.rmSync(first);
  const again = unsaved.keep('book-one', 'c1', '<p>first</p>');
  assert.equal(fs.readFileSync(again, 'utf8'), '<p>first</p>', 'its file gone, the words are written again');
  unsaved.landed('book-one', 'c1', '<p>first</p>');
  assert.equal(fs.existsSync(again), false, 'and the new file goes once they are saved');
  assert.ok(fs.existsSync(other));
});

// A list's page holds only what its file lacks, so one list can need another page
test('the same list kept again with another page is a new file', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-unsaved-')), 'Unsaved');
  const unsaved = createUnsaved({ dir, log: () => {} });
  const first = unsaved.keep('book-one', 'darlings', 'one entry', '[1,2]');
  const more = unsaved.keep('book-one', 'darlings', 'both entries', '[1,2]');
  assert.notEqual(more, first);
  assert.equal(fs.readFileSync(more, 'utf8'), 'both entries');
  assert.equal(unsaved.keep('book-one', 'darlings', 'both entries', '[1,2]'), more);
});
