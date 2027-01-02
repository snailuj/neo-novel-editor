// A library holding the two task notes and whatever else a test writes, and `tasks sweep` run on it.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { setTaskDeps } from '../../../src/librarian/cli-tasks.ts';
import { settleTyped, typedMarks } from '../../../src/librarian/typed-marks.ts';
import { writeAtomic } from '../../../src/librarian/vault-fs.ts';
import { NOON, backlog, doneNote, tasksVault } from './tasks-support.ts';

export const page = (...body: string[]) => ['<!doctype html>', '<meta charset="utf-8">', '<title>Note</title>', '<body>', ...body, '</body>', ''].join('\n');

export const OPEN = '{author="Crispus" date="2027-03-05"--';

/** The note with every card in it answered, as the app settles them. */
export function settled(html: string, verdict: 'accept' | 'decline'): string {
  let out = html;
  for (let marks = typedMarks(out); marks.length; marks = typedMarks(out)) {
    const got = settleTyped(out, marks[0]!, verdict);
    assert.ok('html' in got, JSON.stringify(got));
    out = got.html;
  }
  return out;
}

export function sweepVault(t: TestContext, files: Record<string, string | Buffer> = {}, tasks = backlog(), done = doneNote()) {
  const v = tasksVault(t, tasks, done);
  const put = (rel: string, text: string | Buffer) => {
    mkdirSync(path.dirname(path.join(v.root, rel)), { recursive: true });
    writeFileSync(path.join(v.root, rel), text);
  };
  for (const [rel, text] of Object.entries(files)) put(rel, text);
  /** Every file of the library and its bytes. */
  const all = (): Record<string, string> => Object.fromEntries((readdirSync(v.root, { recursive: true, withFileTypes: true }))
    .filter((d) => d.isFile())
    .map((d) => path.relative(v.root, path.join(d.parentPath, d.name)))
    .sort()
    .map((rel) => [rel, readFileSync(path.join(v.root, rel), 'latin1')]));
  const sweep = (...argv: string[]) => v.run('sweep', ...argv);
  /** A sweep whose nth write fails, as a run that is killed there would leave the library. */
  const sweepFailing = (nth: number) => {
    let writes = 0;
    const before = setTaskDeps({
      write: (root, rel, text) => {
        if (++writes === nth) throw new Error('disk full');
        writeAtomic(root, rel, text);
      },
    });
    const got = sweep();
    setTaskDeps(before);
    setTaskDeps({ now: () => new Date(NOON) });
    return { ...got, writes };
  };
  return { ...v, put, all, sweep, sweepFailing };
}

/** Each task line of a note, its ID as `ID`. */
export const taskLines = (note: string): string[] =>
  note.split('\n').filter((l) => /<li>|<\/li>|<ul>|<\/ul>/.test(l)).map((l) => l.replace(/ [a-z0-9]{5}<\/code>/, ' ID</code>'));
