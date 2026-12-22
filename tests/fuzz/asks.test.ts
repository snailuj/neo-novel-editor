// The question put to the server is answered by what it does, so it is checked against its source.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { needsIds, needsMerges, server } from './lib/asks.ts';

test('the server is found to merge when it has the merges, and tests are skipped with a reason only when not', () => {
  const there = existsSync(new URL('../../server/merge/html.ts', import.meta.url));
  assert.deepEqual(server, { merges: there, hearsIds: there });
  for (const { skip } of [needsMerges, needsIds]) assert.equal(skip === false, there, String(skip));
});
