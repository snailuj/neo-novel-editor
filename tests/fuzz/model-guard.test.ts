// The window model is a copy of the app's code by hand: this says when the original has moved on.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { COPIED, drifted, functionSource } from './lib/model-guard.ts';

const real = (p: string): string => fs.readFileSync(path.join(import.meta.dirname, '../..', p), 'utf8');
/** The app with one line of one file changed. */
const edited = (file: string, from: string, to: string) => (p: string): string => {
  if (p !== file) return real(p);
  assert.ok(real(p).includes(from), `${file} holds the line this edit changes`);
  return real(p).replace(from, to);
};

test('the app functions the window model copies are the ones it was written after', () => {
  assert.deepEqual(drifted(COPIED), []);
});

test('each of them turns the check red when its code changes, and names itself and the model code', () => {
  for (const { app, name, model } of COPIED) {
    const source = functionSource(real(app), name)!;
    const cut = source.lastIndexOf(';');
    const found = drifted(COPIED, edited(app, source, `${source.slice(0, cut)}; changed()${source.slice(cut)}`));
    assert.equal(found.length, 1, `${name}: ${found.join('\n')}`);
    assert.match(found[0], new RegExp(`^${name} in ${app} changed.*${model.split(' ')[1]} in tests/fuzz/${model.split(' ')[0]}`));
  }
});

test('a comment or an indent is no change, and a function renamed on either side is told', () => {
  assert.deepEqual(drifted(COPIED, edited('app/undo.js', 'async function structuralUndo(fromRedo) {\n', 'async function structuralUndo(fromRedo) {\n    // another comment\n\n')), []);
  assert.match(drifted(COPIED, edited('app/undo.js', 'async function structuralUndo(', 'async function undoStructure(')).join('\n'), /^app\/undo.js has no function structuralUndo/);
  assert.match(drifted(COPIED, edited('tests/fuzz/lib/window.ts', 'async function turnBack(', 'async function goBack(')).join('\n'), /^tests\/fuzz\/lib\/window.ts has no turnBack/);
});
