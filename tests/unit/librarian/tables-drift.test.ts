// Rule: a note a hub lists that would be in one of its tables but for the hub's own value is
// named once, with the command that adds the value; no other listed link is named.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteMarkdown } from '../../../src/librarian/html-note.ts';
import { DEFAULT_SCHEME, HOARD_LAYOUT } from '../../../src/librarian/scheme.ts';
import { unshownEntries } from '../../../src/librarian/tables/drift.ts';

const html = (props: Record<string, string>, ...body: string[]) => ['<!doctype html>', ...Object.entries(props).map(([k, v]) => `<meta name="${k}" content="${v}">`), '<body>', ...body, '</body>', ''].join('\n');
const region = (key: string) => `<!-- hoard-table\nwhere:\n  ${key}: self\n  type: writing\ncolumns: [page]\n-->\n<!-- /hoard-table -->`;
const hub = (...body: string[]) => html({ type: 'project', project: 'tide', setting: 'bay' }, ...body);
const list = (...items: string[]) => ['<ul>', ...items.map((i) => `<li>${i}</li>`), '</ul>'].join('\n');
const link = (name: string, shown = name) => `<a href="../writing/${encodeURIComponent(name)}.html">${shown}</a>`;
const writing = (project: string, setting = 'x') => html({ type: 'writing', project, setting }, '<p>Salt.</p>');
const HUB = 'projects/Tide.html';
const BASE = {
  'writing/Shown.html': writing('tide'), 'writing/Missed.html': writing('kelp'), 'writing/By Sea (old).html': writing('kelp'),
  'lore/Some-Lore.html': html({ type: 'lore' }, '<p>Silt.</p>'),
};

function entries(files: Record<string, string>): string[] {
  const all: Record<string, string> = { ...BASE, ...files };
  return unshownEntries({
    notes: Object.entries(all).map(([rel, text]) => [rel, noteMarkdown(text)] as const), attachments: [],
    layout: HOARD_LAYOUT, scheme: DEFAULT_SCHEME, read: (rel) => all[rel]!,
  });
}

test('only the listed note that misses the hub\'s value is named, linked or typed', () => {
  const got = entries({
    [HUB]: hub(region('project'), list(`${link('Shown')} -- in the table`, `${link('Missed', 'the missed one')} -- listed`, '[[Some-Lore|lore]]', '[[Nowhere]]', `see ${link('Missed')}`),
      list('[[by sea (old)#top]]')),
  });
  assert.deepEqual(got, [
    "projects/Tide.html:15: [[Missed]] is listed here but no table on this page shows it, because its `project` does not name `tide`; `librarian setkey --append writing/Missed.html project tide` adds it",
    "projects/Tide.html:21: [[by sea (old)]] is listed here but no table on this page shows it, because its `project` does not name `tide`; `librarian setkey --append 'writing/By Sea (old).html' project tide` adds it",
  ]);
});

test('a note any table of the hub shows is not named, nor is anything on a hub with no table', () => {
  assert.deepEqual(entries({ [HUB]: hub(region('project'), region('setting'), list(link('Shown'))) }), []);
  assert.deepEqual(entries({ [HUB]: hub(list(link('Missed'))) }), []);
  assert.deepEqual(entries({ 'lore/Tide.html': hub(region('project'), list(link('Missed'))) }), []);
});

test('a link in a footer section or a quotation is no entry', () => {
  for (const title of ['Filing', 'PROVENANCE', 'Gaps', 'Attested in']) {
    assert.deepEqual(entries({ [HUB]: hub(region('project'), `<h2>${title}</h2>`, '<h3>Sub</h3>', list(link('Missed'))) }), [], title);
    assert.equal(entries({ [HUB]: hub(region('project'), `<h2>${title}</h2>`, '<h2>Cast</h2>', list(link('Missed'))) }).length, 1, title);
  }
  assert.deepEqual(entries({ [HUB]: hub(region('project'), `<blockquote>\n${list(link('Missed'))}\n</blockquote>`) }), []);
});

test('an entry whose opening link leads to no note is not named by a link further along it', () => {
  const chart = '<a href="../writing/material/Chart.canvas">Chart.canvas</a>';
  for (const opening of [chart, '[[Chart.canvas]]', '[[Nowhere]]']) {
    assert.deepEqual(entries({ [HUB]: hub(region('project'), list(`${opening} -- the chart of ${link('Missed')}`)) }), [], opening);
  }
});
