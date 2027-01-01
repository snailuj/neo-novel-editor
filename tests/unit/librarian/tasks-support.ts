// A library holding the two task notes, and the librarian run on it at a set instant.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { main } from '../../../src/librarian/cli.ts';
import { setTaskDeps } from '../../../src/librarian/cli-tasks.ts';

export const BACKLOG = 'projects/Task Backlog.html';
export const DONE = 'projects/Tasks Done.html';
export const BOX = '<input type="checkbox">';
export const TICKED = '<input type="checkbox" checked>';

/** An item on its line. */
export const li = (words: string, tail = '', box = BOX) => `<li>${box} ${words}${tail ? ` <code>${tail}</code>` : ''}</li>`;

/** An item with lines under it. */
export const parent = (words: string, tail: string, lines: string[], box = BOX) =>
  [`<li>${box} ${words}${tail ? ` <code>${tail}</code>` : ''}`, '<ul>', ...lines, '</ul></li>'];

function page(title: string, sections: Record<string, string[]>): string {
  const body = Object.entries(sections).flatMap(([heading, items]) => [`<h2>${heading}</h2>`, `<p>What ${heading} is for.</p>`, '<ul>', ...items, '</ul>']);
  return ['<!doctype html>', '<meta charset="utf-8">', `<title>${title}</title>`, '<body>', `<h1>${title}</h1>`, ...body, '</body>', ''].join('\n');
}

export const backlog = (sections: { New?: string[]; Creating?: string[]; Hands?: string[] } = {}) =>
  page('Task Backlog', { New: [], Creating: [], Hands: [], ...sections });
export const doneNote = (sections: { Done?: string[]; Retired?: string[] } = {}) => page('Tasks Done', { Done: [], Retired: [], ...sections });

/** Noon on 5 March 2027 in New Zealand. */
export const NOON = '2027-03-04T23:00:00Z';

export function tasksVault(t: TestContext, tasks: string | null = backlog(), done: string | null = doneNote()) {
  const root = mkdtempSync(path.join(tmpdir(), 'tasks-'));
  let now = NOON;
  const before = setTaskDeps({ now: () => new Date(now) });
  t.after(() => {
    setTaskDeps(before);
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(path.join(root, 'projects'));
  const write = (rel: string, text: string) => writeFileSync(path.join(root, rel), text);
  if (tasks !== null) write(BACKLOG, tasks);
  if (done !== null) write(DONE, done);
  const run = (...argv: string[]) => {
    let out = '';
    let err = '';
    const code = main(['tasks', ...argv, '--vault', root], { stdout: (s) => { out += s; }, stderr: (s) => { err += s; }, env: {}, cwd: root });
    return { code, out, err };
  };
  const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
  return {
    root, run, write, read,
    tasks: () => read(BACKLOG),
    done: () => read(DONE),
    at: (instant: string) => { now = instant; },
  };
}
