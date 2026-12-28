// The hub of hub-book.mjs with a table the librarian filled in from five pieces, and what
// `librarian tables` makes of the files as they are, run with the real code over copies of them.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { noteMarkdown } from '../../src/librarian/html-note.ts';
import { DEFAULT_SCHEME, HOARD_LAYOUT } from '../../src/librarian/scheme.ts';
import { refresh } from '../../src/librarian/tables/refresh.ts';
import { HUB, NOTES, meta, noteOf } from './hub-book.mjs';

export const RINGS = 'writing/Twelve iron rings.html';
export const CHAIN = 'writing/The chain goes up.html';
export const BAR = 'writing/What the bar keeps.html';
export const piece = (title, status, day, body = '<p>Salt on the rope.</p>') => noteOf(title, [
  meta('type', 'writing'), meta('project', 'Low Water'), ...(status ? [meta('draft_status', status)] : []), meta('modified', day),
], body);

export const REGION = '<!-- hoard-table\nwhere: {project: Low Water, type: writing}\ncolumns: [page, draft_status, modified]\nsort: draft_status\n-->\n\n<!-- /hoard-table -->';
export const hubWith = (...body) => noteOf('Low Water', [meta('type', 'project'), meta('stage', 'adult'), meta('setting', 'Harbour town'), meta('pipeline.state', 'With Tern Press'), meta('created', '2026-08-14')],
  ['<p>The one about the chain across the harbour mouth, and what the bar gives back when the tide goes out.</p>', ...body].join('\n'));

/** The notes as a run of `librarian tables` leaves them; `git` is what the last commit holds, or null for none. Also what it said. */
export function tables(notes, git = null) {
  const after = { ...notes };
  const said = refresh({
    notes: Object.entries(notes).filter(([id]) => /\.(html|md)$/.test(id)).map(([rel, text]) => [rel, rel.endsWith('.md') ? text : noteMarkdown(text)]),
    attachments: [], layout: HOARD_LAYOUT, scheme: DEFAULT_SCHEME, today: '2026-12-28', check: false,
    io: { read: (rel) => after[rel], write: (rel, text) => { after[rel] = text; }, writable: () => {}, committed: (rel, digest) => (git?.[rel]?.includes(digest) ? git[rel] : null) },
  });
  return { after, said };
}

/** The vault with the hub's table filled in. `more` are notes besides; `body` what else the hub says. */
export function filledVault({ more = {}, body = ['<h2>Pieces</h2>', REGION, '<h2>Notes for this book</h2>', '<p>The bells come later.</p>'] } = {}) {
  return tables({
    ...NOTES, [HUB]: hubWith(...body),
    [BAR]: piece('What the bar keeps', 'pantsing', '2026-11-24'),
    'writing/The boy at the windlass.html': piece('The boy at the windlass', 'downdraft', '2026-11-29'),
    [CHAIN]: piece('The chain goes up', 'updraft', '2026-12-28'),
    [RINGS]: piece('Twelve iron rings', 'revising', '2026-11-30'),
    'writing/A letter to the pilot.html': piece('A letter to the pilot', 'submitted', '2026-11-28'),
    ...more,
  }).after;
}

export const diskOf = (library, notes) => Object.fromEntries(Object.keys(notes).map((id) => [id, readFileSync(path.join(library, ...id.split('/')), 'utf8')]));
export const statusIn = (html) => /<meta name="draft_status" content="([^"]*)">/.exec(html)?.[1] ?? '';

/** What must be so of the files after any run of statuses changed and taken back: a run of the librarian asks and refuses nothing, and puts no status back. */
export function clean(library, notes) {
  const now = diskOf(library, notes);
  for (const [what, git] of [['with git', notes], ['with none', null]]) {
    const { after, said } = tables(now, git);
    expect(said, what).toEqual({ lines: [], dirty: false });
    expect(after[HUB], what).not.toMatch(/ pending -->|<blockquote/);
    for (const id of Object.keys(notes)) if (id !== HUB) expect(after[id], `${what}: ${id}`).toBe(now[id]);
  }
}
