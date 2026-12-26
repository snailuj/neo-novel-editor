import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vaultName } from '../../src/hoard/vault.ts';

// Rule: a library has one name on this computer for as long as its words may wait, wherever its folder is
// moved, and no two libraries that are both there have the same one.

function places(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'neo-test-'));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); });
  const at = (name: string) => path.join(dir, name);
  mkdirSync(at('One'));
  return { at, name: (library: string) => vaultName(at('vaults.json'), at(library)) };
}

test('a library keeps its name each time it is opened, and a copy of it has another', (t) => {
  const { at, name } = places(t);
  const one = name('One');
  assert.match(one, /^[0-9a-f-]{36}$/);
  assert.equal(name('One'), one);
  cpSync(at('One'), at('Two'), { recursive: true });
  const two = name('Two');
  assert.notEqual(two, one);
  assert.equal(name('One'), one);
  assert.equal(name('Two'), two);
});

test('a library whose folder was moved keeps its name, and one opened for the first time beside it does not take it', (t) => {
  const { at, name } = places(t);
  const one = name('One');
  renameSync(at('One'), at('Moved'));
  assert.equal(name('Moved'), one);
  mkdirSync(at('New'));
  assert.notEqual(name('New'), one);
});
