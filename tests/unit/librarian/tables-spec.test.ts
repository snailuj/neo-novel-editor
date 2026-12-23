// Rule: a table region is what lies between its two marker comments, and one that cannot
// be read is reported and never guessed at.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findRegions } from '../../../src/librarian/tables/spec.ts';

const VOCABULARY = ['type', 'project', 'setting', 'draft_status'];
const SPEC = 'where:\n  project: self\n  type: writing\ncolumns: [page, draft_status]\nsort: draft_status';
const open = (spec = SPEC) => `<!-- hoard-table\n${spec}\n-->`;
const find = (html: string) => findRegions(html, VOCABULARY);
const block = (html: string) => find(html).regions.map((r) => html.slice(r.start, r.end));

test('a region gives its spec, its line, its stamp and the block without the blank line', () => {
  const html = `<body>\n<p>Tides.</p>\n${open()}\n\n<table>\n</table>\n<!-- /hoard-table 3f2a1b7c pending -->\n</body>\n`;
  const { regions, findings } = find(html);
  assert.deepEqual(findings, []);
  assert.equal(regions.length, 1);
  const [r] = regions;
  assert.deepEqual([r!.line, r!.digest, r!.pending], [3, '3f2a1b7c', true]);
  assert.deepEqual(r!.spec, { where: { project: 'self', type: 'writing' }, columns: ['page', 'draft_status'], sort: 'draft_status' });
  assert.deepEqual(block(html), ['<table>\n</table>']);
});

test('the block is the same with Windows line ends, with no blank line, and with nothing in it', () => {
  assert.deepEqual(block(`${open()}\r\n\r\n<table>\r\n</table>\r\n<!-- /hoard-table -->`.replace(/(?<!\r)\n/g, '\r\n')), ['<table>\r\n</table>']);
  assert.deepEqual(block(`${open()}\n<table></table>\n<!-- /hoard-table -->`), ['<table></table>']);
  assert.deepEqual(block(`${open()}\n<!-- /hoard-table -->`), ['']);
  assert.deepEqual(block(`${open()}\n\n<!-- /hoard-table -->`), ['']);
  assert.equal(find(`${open()}\n<!-- /hoard-table -->`).regions[0]!.digest, null);
});

test('words about a marker are no marker: escaped in code, inside a script, inside an attribute', () => {
  for (const html of [
    '<pre><code>&lt;!-- hoard-table\nwhere:\n--&gt;</code></pre>',
    `<script>const s = "${'<!-- hoard-table'} x -->";</script>`,
    '<p title="<!-- hoard-table -->">Gates.</p>',
    '<!-- hoard-tables are listed elsewhere -->',
  ]) assert.deepEqual(find(html), { regions: [], findings: [] }, html);
});

test('a region in a callout of the writer\'s own is skipped and said; other callouts are serviced', () => {
  const inside = (kind: string) => `<blockquote data-callout="${kind}">\n<blockquote>\n<p>a</p>\n</blockquote>\n${open()}\n<!-- /hoard-table -->\n</blockquote>\n`;
  for (const kind of ['human', 'Human']) {
    const got = find(inside(kind));
    assert.equal(got.regions.length, 0);
    assert.deepEqual(got.findings.map((f) => f.line), [5]);
    assert.match(got.findings[0]!.message, /inside a human callout/);
  }
  assert.equal(find(inside('librarian')).regions.length, 1);
  const after = `<blockquote data-callout="human">\n<p>mine</p>\n</blockquote>\n${open()}\n<!-- /hoard-table -->`;
  assert.equal(find(after).regions.length, 1);
});

test('a marker that cannot be read is reported at its line, and the next region still found', () => {
  const good = `${open()}\n<!-- /hoard-table -->`;
  for (const [bad, why] of [
    [`${open()}\n<table></table>`, /unclosed/],
    [`${open()}\n<!-- /hoard-table pending 3f2a1b7c -->\n${good}`, /token `3f2a1b7c`/],
    [`${open()}\n<!-- /hoard-table 3F2A1B7C -->\n${good}`, /token `3F2A1B7C`/],
  ] as const) {
    const got = find(`<p>x</p>\n${bad}`);
    assert.deepEqual(got.findings.map((f) => f.line), [2], bad);
    assert.match(got.findings[0]!.message, why);
    assert.equal(got.regions.length, bad.includes(good) ? 1 : 0);
  }
});

test('a spec that does not say what to show is reported and gives no spec, but the region stays', () => {
  for (const [spec, why] of [
    ['where: [a', /not valid YAML/], ['- a', /not a YAML mapping/], ['columns: [page]', /no `where`/], ['where: {type: lore}', /no `columns`/],
    ['where: lore\ncolumns: [page]', /`where` is not a mapping/], ['where: {page: x}\ncolumns: [page]', /reserved `page`/],
    ['where: {type: [a]}\ncolumns: [page]', /`type` is not a scalar/], ['where: {type: }\ncolumns: [page]', /`type` is not a scalar/],
    ['where: {type: lore}\ncolumns: page', /not a list of keys/], ['where: {type: lore}\ncolumns: []', /is empty/],
    ['where: {type: lore}\ncolumns: [page, mood]', /`mood`, which is not in/], ['where: {type: lore}\ncolumns: [page]\nsort: [a]', /`sort` is not a column name/],
    ['where: {type: lore}\ncolumns: [page]\nsort: type', /`sort` names `type`/],
  ] as const) {
    const got = find(`${open(spec)}\n<!-- /hoard-table -->`);
    assert.equal(got.regions.length, 1, spec);
    assert.equal(got.regions[0]!.spec, null, spec);
    assert.equal(got.findings.length, 1, spec);
    assert.match(got.findings[0]!.message, why);
  }
});
