// A check run by a path that leads there through a link must still run: a command that does
// nothing and exits 0 reads as a pass.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../../../src', import.meta.url));

function run(t: TestContext, src: string) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'neo-cli-entry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = src || path.join(dir, 'linked');
  if (!src) symlinkSync(SRC, at, 'junction');
  return spawnSync(process.execPath, [path.join(at, 'librarian', 'cli.ts'), 'no-such-command'], { encoding: 'utf8' });
}

test('the librarian answers when it is run by its own path', (t) => {
  assert.notEqual(run(t, SRC).status, 0);
});

test('the librarian answers when it is run through a linked folder', (t) => {
  assert.notEqual(run(t, '').status, 0);
});
