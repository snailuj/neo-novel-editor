// A chapter whose file does not come for ten minutes. Each step reaches the state it is there for and
// ends clean, by the ledger alone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean } from './lib/play.ts';
import { stepLate } from './lib/steps-late.ts';

const limit = { timeout: 180_000 };

// ---- a file that does not come ----

test('a chapter whose file does not come for ten minutes is blank and open; the file comes after that', limit, () =>
  clean((run) => stepLate(run, { then: 'comes', typed: false }), 'filesCameLate'));
test('the same, with words typed in the blank chapter before the file comes', limit, () =>
  clean((run) => stepLate(run, { then: 'comes', typed: true }), 'filesNeverCame'));
test('a chapter whose file is lost for good is blank and open after ten minutes', limit, () =>
  clean(async (run) => { await stepLate(run, { then: 'lost' }); assert.equal(run.events.filesLost, 1); }, 'filesNeverCame'));
