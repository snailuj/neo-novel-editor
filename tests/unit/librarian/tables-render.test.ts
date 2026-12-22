// Rule: the generated table is, byte for byte, what the converter from Markdown makes of the
// same table, and reading it back gives the values it was made from, however it is laid out.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { parseTable, readCell } from '../../../src/librarian/tables/read-table.ts';
import { cellHtml, headerText, parseCallout, renderCallout, renderTable, valueText } from '../../../src/librarian/tables/render.ts';
import { PyDate } from '../../../src/librarian/py.ts';

const PAGES: Record<string, string> = {
  'tide gate (north, old)': 'lore/Tide Gate (North, old).html',
  "pilot's-stair": "lore/Pilot's-Stair.html",
  'ebb & flow': 'writing/Ebb & Flow.html',
};
const link = { path: 'projects/harbour.html', find: (name: string) => PAGES[name.toLowerCase()] ?? null };
const cell = (value: unknown) => cellHtml(valueText(value), link);

test('a table is written as the converter writes it: links by address, commas plain, words escaped', () => {
  const header = ['page', 'draft_status', 'wg-word-goal', 'topics'].map(headerText);
  const rows = [
    [cell('[[Tide Gate (North, old)]]'), cell('a < b & c > "d"'), cell('a | b `c`'), cell(["[[Pilot's-Stair]]", '[[Nobody Yet]]'])],
    [cell('[[Tide Gate (North, old)|Tide Gate]]'), cell('[[Ebb & Flow]]'), cell(500), cell("[[Pilot's-Stair|the stair]]")],
    [cell("[[Pilot's-Stair]]"), cell(null), cell(''), cell('[[Tide Gate (North, old)#The sill]]')],
  ];
  // copied from a run of the converter over the same Markdown table
  assert.equal(renderTable(header, rows), [
    '<table>', '<thead>', '<tr><th>Page</th><th>Draft status</th><th>Wg word goal</th><th>Topics</th></tr>', '</thead>', '<tbody>',
    '<tr><td><a href="../lore/Tide%20Gate%20(North,%20old).html">Tide Gate (North, old)</a></td><td>a &lt; b &amp; c &gt; "d"</td><td>a | b `c`</td><td><a href="../lore/Pilot\'s-Stair.html">Pilot\'s-Stair</a>, [[Nobody Yet]]</td></tr>',
    '<tr><td><a href="../lore/Tide%20Gate%20(North,%20old).html">Tide Gate</a></td><td><a href="../writing/Ebb%20%26%20Flow.html">Ebb &amp; Flow</a></td><td>500</td><td><a href="../lore/Pilot\'s-Stair.html">the stair</a></td></tr>',
    '<tr><td><a href="../lore/Pilot\'s-Stair.html">Pilot\'s-Stair</a></td><td></td><td></td><td><a href="../lore/Tide%20Gate%20(North,%20old).html#The%20sill">Tide Gate (North, old)#The sill</a></td></tr>',
    '</tbody>', '</table>',
  ].join('\n'));
  assert.equal(renderTable(['Page'], []), '<table>\n<thead>\n<tr><th>Page</th></tr>\n</thead>\n</table>');
});

test('a value becomes one line of words: lists joined, dates as written, maps as hoard prints them', () => {
  const day = new PyDate('2026-03-09');
  const cases: [unknown, string][] = [
    [undefined, ''], [null, ''], ['  two \n  tides ', 'two tides'], [day, '2026-03-09'], [true, 'true'], [7, '7'],
    [['a', day, null, 'b'], 'a, 2026-03-09, , b'], [{ state: 'sent', round: 2 }, "{'state': 'sent', 'round': 2}"],
    // as Python's isoformat() writes a time
    [new PyDate('2026-03-09 10:04:00'), '2026-03-09T10:04:00'],
  ];
  for (const [value, text] of cases) assert.equal(valueText(value), text);
});

test('a value written into a cell reads back as it was', () => {
  for (const value of ['salt & "brine" <b>', "a < b > c's", 'high | low `tide` \\ flat', '&amp; literally', '[[Tide Gate (North, old)]]', "[[Pilot's-Stair|the stair]]",
    '[[Nobody Yet]]', "[[Ebb & Flow]], [[Nobody|x & y]], slack", '']) {
    assert.equal(readCell(cell(value)), value, value);
  }
});

const PLAIN = { header: ['Page', 'Draft status'], rows: [['<a href="x.html">x</a>', 'draft & more'], ['[[y]]', '']] };

test('a table laid out another way reads as the same table', () => {
  const written = renderTable(PLAIN.header, PLAIN.rows);
  for (const block of [
    written,
    '<table class="t">\n  <tr><th>Page</th><th>Draft status</th></tr>\n  <tr>\n    <td data-n="1"><a href="x.html">x</a></td>\n    <td>draft &amp; more</td>\n  </tr>\n  <tr><td>[[y]]</td><td></td></tr>\n</table>',
    '<!-- sorted -->\n<table><colgroup><col></colgroup><tbody><tr><th>Page<th>Draft status<tr><td><a href="x.html">x</a><td>draft &amp; more<tr><td>[[y]]<td></tbody></table>',
  ]) {
    const got = parseTable(block);
    assert.ok('table' in got, block);
    assert.deepEqual(got.table.header.map(readCell), ['Page', 'Draft status']);
    assert.deepEqual(got.table.rows.map((row) => row.map(readCell)), [['[[x]]', 'draft & more'], ['[[y]]', '']]);
  }
  assert.equal(readCell('<p>low</p>\n<p>water&nbsp; mark<br>\nnow</p>'), 'low water mark now');
  // the editor may break a line with no space beside the tag
  assert.equal(readCell('<p>low</p><p>water<br>mark</p>'), 'low water mark');
  assert.ok('table' in parseTable(renderTable(['Page'], [])));
});

test('a block that is not one whole table is not read, whatever else it holds', () => {
  const table = renderTable(PLAIN.header, PLAIN.rows);
  for (const [block, why] of [
    ['<p>Notes.</p>', /not a table/], [`My notes\n${table}`, /not a table/], [`${table}\n<p>Keep this.</p>`, /beside the table/],
    [`${table}\n<table></table>`, /beside the table/], [table.replace('<tbody>', '<tbody>\nstray words'), /beside the table/],
    [table.replace('<thead>', '<caption>Gates</caption>\n<thead>'), /beside the table/], ['<table></table>', /no header row/],
    [table.replace('<td></td></tr>', '</tr>'), /has 1 cells but the header has 2/],
    ['<table><tr><th>Page</th></tr>', /not closed/],
    [`${table}\n\n<blockquote data-callout="warning">\n<p class="callout-title">Mind the step</p>\n</blockquote>`, /beside the table/],
    [`${table}\n${renderCallout(['x'], [])}\n<p>after</p>`, /beside the table/],
  ] as const) {
    const got = parseTable(block);
    assert.ok('problem' in got, block);
    assert.match(got.problem, why, block);
  }
});

test('the refusal callout is written as the converter writes one, and gives the vault values back', () => {
  const callout = renderCallout(['the `sort` names `x<y`'], [
    { page: 'Tide Gate (North, old)', key: 'draft_status', value: 'a `<b>`', old: 'slack & low', reason: 'CONFLICT: the note\'s `draft_status` moved' },
    { page: 'x', key: 'topics', value: ['[[a]]', 'b'], old: '', reason: 'r' },
  ]);
  const lines = [
    '<p class="callout-title">Table changes not applied</p>',
    '<p>the <code>sort</code> names <code>x&lt;y</code></p>',
    '<p><code>[[Tide Gate (North, old)]]</code> <code>draft_status</code>: your value <code>a `&lt;b&gt;`</code> was not written; the vault still holds <code>slack &amp; low</code> (CONFLICT: the note\'s <code>draft_status</code> moved). Fix the note and rerun <code>librarian tables</code>, or edit the cell back.</p>',
    '<p><code>[[x]]</code> <code>topics</code>: your value <code>[[a]], b</code> was not written; the vault still holds <code></code> (r). Fix the note and rerun <code>librarian tables</code>, or edit the cell back.</p>',
  ];
  // the stamp is of the callout's own lines, so a run knows it again without git
  const stamp = createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 8);
  assert.equal(callout, [`<blockquote data-callout="warning" data-stamp="${stamp}">`, ...lines, '</blockquote>'].join('\n'));
  assert.equal(renderCallout([], []), '');
  const blind = renderCallout([], [{ page: 'y', key: 'type', value: 'v', old: 'w', reason: 'UNCLASSIFIABLE: no earlier write of this region' }]);
  assert.deepEqual(parseCallout(`<table></table>\n\n${callout}\n${blind}`), [
    { target: 'Tide Gate (North, old)', key: 'draft_status', value: 'a `<b>`', old: 'slack & low', unattributed: false },
    { target: 'x', key: 'topics', value: '[[a]], b', old: '', unattributed: false },
    { target: 'y', key: 'type', value: 'v', old: 'w', unattributed: true },
  ]);
  assert.deepEqual(parseCallout('<table></table>'), []);
  const table = renderTable(PLAIN.header, PLAIN.rows);
  const got = parseTable(`${table}\n\n${callout}`);
  assert.ok('table' in got);
  assert.equal(got.table.rows.length, 2);
});
