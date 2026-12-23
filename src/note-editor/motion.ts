// Cursor movement by visible things. Plain arrow keys would spend presses on
// hidden tags, and typing at a word's end should keep its formatting, so the
// cursor rests just after the last thing seen.

import type { Model } from './model.ts';
import { nextUnit, prevUnit, runAfter, runAt, runBefore } from './units.ts';

export function moveRight(model: Model, pos: number): number {
  const run = runAt(model, pos);
  const unit = run && nextUnit(model, run, pos);
  if (unit) return unit.to;
  return runAfter(model, run ? run.to + 1 : pos)?.from ?? pos;
}

export function moveLeft(model: Model, pos: number): number {
  const run = runAt(model, pos);
  const unit = run && prevUnit(model, run, pos);
  if (run && unit) return prevUnit(model, run, unit.from)?.to ?? run.from;
  const before = runBefore(model, run ? run.from - 1 : pos);
  if (!before) return pos;
  return prevUnit(model, before, before.to)?.to ?? before.from;
}
