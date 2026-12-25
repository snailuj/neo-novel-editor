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
