// Rule: a run leaves every table showing what the notes hold, writes a cell the writer
// changed into its note once, and never writes over words it cannot account for.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { noteMarkdown } from '../../../src/librarian/html-note.ts';
import { captureLogs } from '../../../src/librarian/log.ts';
import { DEFAULT_SCHEME, HOARD_LAYOUT } from '../../../src/librarian/scheme.ts';
import { refresh } from '../../../src/librarian/tables/refresh.ts';

const sha = (block: string) => createHash('sha256').update(block).digest('hex').slice(0, 8);
const SPEC = 'where:\n  project: self\n  type: writing\ncolumns: [page, draft_status, topics]\nsort: draft_status';

const region = (block = '', stamp = '', spec = SPEC) => `<!-- hoard-table\n${spec}\n-->\n\n${block}${block ? '\n' : ''}<!-- /hoard-table${stamp ? ` ${stamp}` : ''} -->`;
const html = (props: Record<string, string>, ...body: string[]) => ['<!doctype html>', ...Object.entries(props).map(([k, v]) => `<meta name="${k}" content="${v}">`), '<body>', ...body, '</body>', ''].join('\n');
const hub = (...body: string[]) => html({ type: 'project', project: 'tide' }, ...body);
const piece = (status: string, more: Record<string, string> = {}) => html({ type: 'writing', project: 'tide', draft_status: status, ...more }, '<p>Salt.</p>');

const row = (name: string, status: string, topics = '', shown = name) => `<tr><td><a href="../writing/${name.replaceAll(' ', '%20')}.html">${shown}</a></td><td>${status}</td><td>${topics}</td></tr>`;
const table = (...rows: string[]) => ['<table>', '<thead>', '<tr><th>Page</th><th>Draft status</th><th>Topics</th></tr>', '</thead>', ...(rows.length ? ['<tbody>', ...rows, '</tbody>'] : []), '</table>'].join('\n');
const stamped = (block: string) => region(block, sha(block));

/** A library held in memory, with `commit` for git's part. */
function library(files: Record<string, string>) {
  const disk = new Map(Object.entries(files));
  let saved = new Map<string, string>();
  const get = (rel: string) => disk.get(rel)!;
  const io = {
    read: get,
    write: (rel: string, text: string) => { disk.set(rel, text); },
    writable: () => {},
    committed: (rel: string, digest: string) => (saved.get(rel)?.includes(digest) ? saved.get(rel)! : null),
  };
  return {
    disk, get, io,
    commit: () => { saved = new Map(disk); },
    edit: (rel: string, from: string, to: string) => {
      assert.ok(get(rel).includes(from), `${rel} holds ${from}`);
      disk.set(rel, get(rel).replace(from, to));
    },
    run(check = false, over = io) {
      const notes = [...disk].map(([rel, text]) => [rel, rel.endsWith('.html') ? noteMarkdown(text) : text] as const);
      return refresh({ notes, attachments: [], layout: HOARD_LAYOUT, scheme: DEFAULT_SCHEME, today: '2026-04-05', check, io: over });
    },
  };
}

const HUB = 'projects/Tide.html';
const OTHER = 'projects/Flats.html';
const EBB = 'writing/Ebb.html';
const WEIR = 'writing/Weir.html';
const blockOf = (text: string) => /-->\n\n([\s\S]*?)\n<!-- \/hoard-table/.exec(text)![1]!;

/** Two hubs filled with the same two pieces, and committed. */
function filled() {
  const lib = library({
    [HUB]: hub('<h1>Tide</h1>', region()), [OTHER]: hub(region()),
    [EBB]: piece('updraft'), [WEIR]: piece('pantsing'), 'lore/Sluice.html': html({ type: 'lore' }),
  });
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  lib.commit();
  return lib;
}

test('an empty region is filled and stamped, and a second run changes nothing', () => {
  const lib = library({ [HUB]: hub(region(), '<p>After.</p>'), [EBB]: piece('updraft'), [WEIR]: piece('pantsing') });
  const block = table(row('Weir', 'pantsing'), row('Ebb', 'updraft'));
  assert.equal(lib.run(true).dirty, true);
  assert.match(lib.run(true).lines.join(), /^projects\/Tide\.html:5: STALE/);
  assert.equal(lib.get(HUB), hub(region(), '<p>After.</p>'));
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.equal(lib.get(HUB), hub(stamped(block), '<p>After.</p>'));
  assert.deepEqual(lib.run(true), { lines: [], dirty: false });
  assert.equal(lib.get(EBB), piece('updraft'));
  // an untouched table follows its notes, though git has never held it
  lib.disk.set(EBB, piece('revising'));
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.equal(blockOf(lib.get(HUB)), table(row('Weir', 'pantsing'), row('Ebb', 'revising')));
});

test('a hub and a piece with no words of their own are still read for their properties', () => {
  const wordless = html({ type: 'writing', project: 'tide', draft_status: 'updraft' });
  const lib = library({ [HUB]: hub(region()), [EBB]: wordless });
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.equal(blockOf(lib.get(HUB)), table(row('Ebb', 'updraft')));
});

test('Windows line ends stay, and the stamp is that of the same table with any', () => {
  const crlf = (s: string) => s.replaceAll('\n', '\r\n');
  const lib = library({ [HUB]: crlf(hub('<p>Tides é.</p>', region())), [WEIR]: piece('pantsing') });
  lib.run();
  assert.equal(lib.get(HUB), crlf(hub('<p>Tides é.</p>', stamped(table(row('Weir', 'pantsing'))))));
});

test('a converted table, stamped over its Markdown, is restamped in silence', () => {
  const block = table(row('Weir', 'pantsing'));
  const lib = library({ [HUB]: hub(region(block, '3f2a1b7c')), [WEIR]: piece('pantsing') });
  assert.match(lib.run(true).lines.join(), /STALE/);
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.equal(lib.get(HUB), hub(stamped(block)));
  // with no page column there is nothing to reconcile by, and nothing to say either
  const spec = 'where:\n  project: self\n  type: writing\ncolumns: [draft_status]';
  const bare = '<table>\n<thead>\n<tr><th>Draft status</th></tr>\n</thead>\n<tbody>\n<tr><td>pantsing</td></tr>\n</tbody>\n</table>';
  const other = library({ [HUB]: hub(region(bare, '3f2a1b7c', spec)), [WEIR]: piece('pantsing') });
  assert.deepEqual(other.run(), { lines: [], dirty: false });
  assert.equal(other.get(HUB), hub(region(bare, sha(bare), spec)));
});

test('a row is the page its link leads to, though another page has the same name', () => {
  const lib = library({ [HUB]: hub(region()), 'writing/Gate.html': piece('updraft'), 'lore/Gate.html': piece('pantsing') });
  lib.run();
  lib.commit();
  lib.edit(HUB, '<td>pantsing</td>', '<td>revising</td>');
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.match(lib.get('lore/Gate.html'), /<meta name="draft_status" content="revising">/);
  assert.equal(lib.get('writing/Gate.html'), piece('updraft'));
});

test('a page link keeps a short form of the name, and not a name the page no longer has', () => {
  const long = 'Neap (Northern Sound)';
  const lib = library({ [HUB]: hub(stamped(table(row(long, 'x', '', 'Neap')))), [`writing/${long}.html`]: piece('updraft') });
  lib.run();
  assert.equal(blockOf(lib.get(HUB)), table(row(long, 'updraft', '', 'Neap')));
  for (const stale of ['Spring', 'Neap Sound Northern', '']) {
    const again = library({ [HUB]: hub(stamped(table(row(long, 'x', '', stale)))), [`writing/${long}.html`]: piece('updraft') });
    again.run();
    assert.equal(blockOf(again.get(HUB)), table(row(long, 'updraft')), stale);
  }
});

test('a changed cell is written to its note once, and every table showing it follows', () => {
  const lib = filled();
  lib.edit(HUB, '<td>pantsing</td>', '<td>revising</td>');
  const before = new Map(lib.disk);
  assert.deepEqual(lib.run(true).lines.filter((l) => l.includes('->')), ['writing/Weir.html: draft_status: pantsing -> revising']);
  assert.equal(lib.run(true).dirty, true);
  assert.deepEqual(lib.disk, before);
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.match(lib.get(WEIR), /<meta name="draft_status" content="revising">/);
  assert.match(lib.get(WEIR), /<meta name="modified" content="2026-04-05">/);
  const after = table(row('Ebb', 'updraft'), row('Weir', 'revising'));
  assert.equal(lib.get(OTHER), hub(stamped(after)));
  assert.equal(blockOf(lib.get(HUB)), after);
  assert.equal(lib.get(EBB), before.get(EBB));
  const settled = new Map(lib.disk);
  assert.deepEqual(lib.run(true), { lines: [], dirty: false });
  lib.run();
  assert.deepEqual(lib.disk, settled);
});

test('topics typed into a cell become the note\'s, a page as a link to it', () => {
  const lib = filled();
  lib.edit(HUB, '<td></td></tr>\n</tbody>', '<td>[[sluice]], [[Nobody &amp; co]]</td></tr>\n</tbody>');
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.match(lib.get(EBB), /<link rel="topic" href="\.\.\/lore\/Sluice\.html">\n<meta name="topics" content="\[\[Nobody &amp; co\]\]">/);
  const sluice = '<a href="../lore/Sluice.html">Sluice</a>, [[Nobody &amp; co]]';
  assert.equal(blockOf(lib.get(OTHER)), table(row('Weir', 'pantsing'), row('Ebb', 'updraft', sluice)));
  assert.deepEqual(lib.run(true), { lines: [], dirty: false });
});

const CALLOUT = '\n\n<blockquote data-callout="warning" data-stamp="';

test('a refused cell stays as typed, under a callout, until the note or the cell is put right', () => {
  const lib = filled();
  lib.edit(HUB, '<td>pantsing</td>', '<td></td>');
  const first = lib.run();
  assert.equal(first.dirty, true);
  assert.match(first.lines.join(), /^projects\/Tide\.html:6: UNCLASSIFIABLE: the cell was cleared/);
  assert.ok(lib.get(HUB).includes(`</table>${CALLOUT}`));
  assert.ok(lib.get(HUB).includes('<code>[[Weir]]</code> <code>draft_status</code>: your value <code></code> was not written; the vault still holds <code>pantsing</code>'));
  assert.ok(lib.get(HUB).includes(`<!-- /hoard-table ${sha(blockOf(lib.get(HUB)))} pending -->`));
  assert.equal(lib.get(WEIR), piece('pantsing'));
  assert.ok(!lib.get(OTHER).includes('callout'));
  lib.commit();
  const held = lib.get(HUB);
  assert.equal(lib.run().dirty, true);
  assert.equal(lib.get(HUB), held);
  lib.edit(HUB, held.slice(held.indexOf(CALLOUT), held.indexOf('\n<!-- /hoard-table')), '');
  lib.run();
  assert.equal(lib.get(HUB), held);
});

test('a refused edit lands, with no retyping, once what stopped it is gone', () => {
  const markdown = '---\ntype: writing\nproject: tide\ndraft_status: pantsing\n---\nSalt.\n';
  const md = (status: string) => `<tr><td><a href="../writing/Weir.md">Weir</a></td><td>${status}</td><td></td></tr>`;
  const lib = library({ [HUB]: hub('<h1>Tide</h1>', region()), 'writing/Weir.md': markdown });
  lib.run();
  lib.commit();
  assert.equal(blockOf(lib.get(HUB)), table(md('pantsing')));
  lib.edit(HUB, '<td>pantsing</td>', '<td>revising</td>');
  const refused = lib.run();
  assert.match(refused.lines.join(), /writing\/Weir\.md: Not written: the file is not an HTML note/);
  assert.equal(blockOf(lib.get(HUB)).split('\n\n')[0], table(md('revising')));
  lib.commit();
  lib.disk.delete('writing/Weir.md');
  lib.disk.set(WEIR, piece('pantsing'));
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.match(lib.get(WEIR), /content="revising"/);
  assert.equal(blockOf(lib.get(HUB)), table(row('Weir', 'revising')));
});

test('two tables asking two things of one note write neither, and both say so', () => {
  const lib = filled();
  lib.edit(HUB, '<td>pantsing</td>', '<td>revising</td>');
  lib.edit(OTHER, '<td>pantsing</td>', '<td>revised</td>');
  const got = lib.run();
  assert.match(got.lines.join(), /CONFLICT -- `writing\/Weir\.html`'s `draft_status`/);
  assert.equal(lib.get(WEIR), piece('pantsing'));
  assert.match(blockOf(lib.get(HUB)), /<td>revising<\/td>[\s\S]*data-callout="warning"/);
  assert.match(blockOf(lib.get(OTHER)), /<td>revised<\/td>[\s\S]*data-callout="warning"/);
});

test('a cell is not written where the last run\'s table cannot be had from git', () => {
  const block = table(row('Weir', 'revising'));
  const markdown = `<!-- hoard-table\n${SPEC}\n-->\n\n| Page | Draft status | Topics |\n| --- | --- | --- |\n| [[Weir]] | revising |  |\n<!-- /hoard-table 3f2a1b7c -->\n`;
  // not committed; committed as Markdown; committed with the writer's change already in it
  for (const committed of [null, markdown, hub(region(block, '3f2a1b7c'))]) {
    const lib = library({ [HUB]: hub(region(block, '3f2a1b7c')), [WEIR]: piece('pantsing') });
    const got = captureLogs(() => lib.run(false, { ...lib.io, committed: () => committed }));
    assert.match(got.result.lines.join(), /no earlier write of this region could be recovered/);
    assert.equal(lib.get(WEIR), piece('pantsing'));
    assert.match(blockOf(lib.get(HUB)), /<td>revising<\/td>/);
    assert.ok(got.records.some((r) => /3f2a1b7c/.test(r.message)));
  }
});

test('a cell no run could attribute is never taken as an edit later, until the writer changes it', () => {
  // a converted table that is behind its note: the vault says updraft, the cell an older word
  const lib = library({ [HUB]: hub('<h1>Tide</h1>', region(table(row('Weir', 'pantsing')), '3f2a1b7c')), [WEIR]: piece('updraft') });
  assert.match(lib.run().lines.join(), /no earlier write/);
  const held = lib.get(HUB);
  lib.commit();
  assert.match(lib.run().lines.join(), /no earlier write/);
  assert.equal(lib.get(HUB), held);
  assert.equal(lib.get(WEIR), piece('updraft'));
  lib.edit(HUB, '<td>pantsing</td>', '<td>revising</td>');
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.match(lib.get(WEIR), /content="revising"/);
});

test('words beside a table, a row added and a row removed leave the region as it is', () => {
  for (const [from, to, why] of [
    ['</table>', '</table>\n<p>My note.</p>', /beside the table/],
    ['</tbody>', `${row('Ebb', 'x')}\n</tbody>`, /two rows/],
    ['</tbody>', '<tr><td>[[Gone]]</td><td></td><td></td></tr>\n</tbody>', /UNRESOLVABLE: the row for `Gone`/],
    [`${row('Ebb', 'updraft')}\n`, '', /removed by hand/],
  ] as const) {
    const lib = filled();
    lib.edit(HUB, from, to);
    const held = lib.get(HUB);
    const got = lib.run();
    assert.equal(got.dirty, true);
    assert.match(got.lines.join(), why);
    assert.equal(lib.get(HUB), held);
  }
});

test('a spec that will not read is said in the page, unless a table stands there', () => {
  const lib = library({ [HUB]: hub(region('', '', 'where: {type: lore}')), [OTHER]: hub(region(table(), '3f2a1b7c', 'where: {type: lore}')) });
  const got = lib.run();
  assert.equal(got.lines.length, 2);
  assert.match(lib.get(HUB), /<p class="callout-title">Table changes not applied<\/p>\n<p>spec has no <code>columns<\/code> key/);
  assert.equal(lib.get(OTHER), hub(region(table(), '3f2a1b7c', 'where: {type: lore}')));
  const settled = lib.get(HUB);
  lib.run();
  assert.equal(lib.get(HUB), settled);
});

test('a marker where no table may be is said, and Markdown must be converted first', () => {
  const marked = `${region()}\n`;
  const lib = library({
    'lore/Old.md': marked, 'writing/Log.html': html({}, region()), 'sources/Scan.md': marked,
    'sources/Quoted.md': `\`\`\`\n${marked}\`\`\`\n`, 'writing/Quoted.html': html({}, '<pre><code>&lt;!-- hoard-table --&gt;</code></pre>'),
    [HUB]: hub(`<blockquote data-callout="human">\n${region()}\n</blockquote>`),
  });
  const held = new Map(lib.disk);
  const got = lib.run();
  assert.deepEqual(got.lines.map((l) => l.split(': ')[0]).sort(), ['lore/Old.md', 'projects/Tide.html:6', 'sources/Scan.md', 'writing/Log.html']);
  assert.match(got.lines.find((l) => l.startsWith('lore/'))!, /convert it to an HTML note first/);
  assert.match(got.lines.find((l) => l.startsWith('writing/'))!, /only `lore\/` and `projects\/`/);
  assert.match(got.lines.find((l) => l.startsWith('projects/'))!, /human callout/);
  assert.deepEqual(lib.disk, held);
});

test('a page or a note changed under the run is not written', () => {
  for (const [changed, why] of [[HUB, /projects\/Tide\.html: the page changed/], [WEIR, /writing\/Weir\.html: Not written: the note changed/]] as const) {
    const lib = filled();
    lib.edit(HUB, '<td>pantsing</td>', '<td>revising</td>');
    let reads = 0;
    const got = lib.run(false, { ...lib.io, read: (rel) => (rel === changed && ++reads > 1 ? `${lib.get(rel)}<!-- synced -->\n` : lib.get(rel)) });
    assert.match(got.lines.join('\n'), why);
    if (changed === HUB) assert.ok(!lib.get(HUB).includes(`hoard-table ${sha(table(row('Ebb', 'updraft'), row('Weir', 'revising')))}`));
    else assert.equal(lib.get(WEIR), piece('pantsing'));
    assert.ok(reads > 1);
  }
});

test('a hub that is also a row keeps both its new property and its new table', () => {
  const spec = 'where:\n  project: self\ncolumns: [page, stage]';
  const lib = library({ [HUB]: html({ type: 'project', project: 'tide', stage: 'baby' }, region('', '', spec)) });
  lib.run();
  lib.commit();
  lib.edit(HUB, '<td>baby</td>', '<td>child</td>');
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.match(lib.get(HUB), /content="child"[\s\S]*<td>child<\/td>/);
  assert.deepEqual(lib.run(true), { lines: [], dirty: false });
});

// ---- what a run may write over -------------------------------------------------------------

const PLAIN_SPEC = 'where:\n  project: self\n  type: writing\ncolumns: [page, draft_status, tags]\nsort: page';
const tagged = (status: string, ...tags: string[]) => ['<!doctype html>', '<meta name="type" content="writing">', '<meta name="project" content="tide">',
  `<meta name="draft_status" content="${status}">`, ...tags.map((t) => `<meta name="tags" content="${t}">`), '<body>', '<p>Salt.</p>', '</body>', ''].join('\n');

/** One hub of one piece, filled and committed. */
function harbour() {
  const lib = library({ [HUB]: hub('<h1>Tide</h1>', region('', '', PLAIN_SPEC)), [EBB]: tagged('updraft', 'salt'), 'lore/Sluice.html': html({ type: 'lore' }) });
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  lib.commit();
  return lib;
}

test('a table whose headings are not the spec\'s, in its order, is neither read nor written', () => {
  const lib = harbour();
  lib.edit(HUB, '<th>Draft status</th><th>Tags</th>', '<th>Tags</th><th>Draft status</th>');
  lib.edit(HUB, '<td>updraft</td><td>salt</td>', '<td>salt</td><td>updraft</td>');
  const held = new Map(lib.disk);
  const got = lib.run();
  assert.equal(got.dirty, true);
  assert.match(got.lines.join(), /^projects\/Tide\.html:6: .*line 16 .*`Tags`.*`Draft status`/);
  assert.deepEqual(lib.disk, held);
});

const ROW = '<tr><td><a href="../writing/Ebb.html">Ebb</a></td><td>updraft</td><td>salt</td></tr>';

test('no run removes words or markup in a table that it did not write and no note holds', () => {
  for (const [from, to, quoted] of [
    ['>Ebb</a></td>', '>Ebb</a> -- ask Ada about the ending</td>', 'ask Ada about the ending'],
    ['>Ebb</a></td>', '>Ebb, the long one</a></td>', 'Ebb, the long one'],
    ['<a href="../writing/Ebb.html">', '<a href="../writing/Ebb.html" title="ask Ada">', 'title="ask Ada"'],
    ['>salt</td>', '>salt <img src="../map.png"></td>', '<img src="../map.png">'],
    ['>salt</td>', '><a href="https://example.org/salt">salt</a></td>', 'https://example.org/salt'],
    ['>salt</td>', '><a href="../lore/Gone.html">salt</a></td>', '../lore/Gone.html'],
    ['>salt</td>', '>salt<!-- Ada: check this word --></td>', 'Ada: check this word'],
    ['>salt</td>', '><em>salt</em></td>', '<em>salt</em>'],
    ['>salt</td>', '><s>brine</s> salt</td>', '<s>brine</s> salt'],
    ['<tbody>', '<tbody>\n<!-- Ada: sorted by hand -->', 'Ada: sorted by hand'],
    ['<table>', '<table data-note="ask Ada">', 'data-note="ask Ada"'],
    ['<tr><td>', '<tr title="ask Ada"><td>', 'title="ask Ada"'],
    ['<th>Tags</th>', '<th>Tags (ask Ada)</th>', 'Tags (ask Ada)'],
    ['<th>Tags</th>', '<th><em>Tags</em></th>', '<em>Tags</em>'],
  ] as const) {
    const lib = harbour();
    lib.edit(HUB, from, to);
    const held = new Map(lib.disk);
    const got = lib.run();
    assert.equal(got.dirty, true, to);
    assert.equal(got.lines.length, 1, got.lines.join('\n'));
    assert.match(got.lines[0]!, /^projects\/Tide\.html:6: UNPLACEABLE: line \d+/, to);
    assert.ok(got.lines[0]!.includes(quoted), `${got.lines[0]} quotes ${quoted}`);
    assert.deepEqual(lib.disk, held, to);
  }
});

test('a finding names the line of what it cannot place', () => {
  for (const [from, to, line] of [
    ['<td>updraft</td><td>salt</td>', '<td>updraft</td><td><b>salt</b></td>', 19],
    ['<td>updraft</td><td>salt</td>', '<td>updraft</td>\n<td><b>salt</b></td>', 20],
    ['<tbody>', '<tbody>\n\n<!-- Ada -->', 20],
  ] as const) {
    const lib = harbour();
    lib.edit(HUB, from, to);
    assert.match(lib.run().lines.join(), new RegExp(`: line ${line} `), to);
  }
});

test('words added under a refusal stay, whether in its callout or after it', () => {
  for (const [from, to] of [
    ['</p>\n</blockquote>', '</p>\n<p>Ask Ada first.</p>\n</blockquote>'],
    ['edit the cell back.</p>', 'edit the cell back. Ask Ada first.</p>'],
    ['(UNCLASSIFIABLE', '(Ask Ada first. UNCLASSIFIABLE'],
  ] as const) {
    const lib = harbour();
    lib.edit(HUB, '<td>updraft</td>', '<td></td>');
    lib.run();
    lib.commit();
    lib.edit(HUB, from, to);
    const held = new Map(lib.disk);
    const got = lib.run();
    assert.match(got.lines.join(), /UNPLACEABLE: line \d+: the block quote under the table holds .*Ask Ada first/, to);
    assert.deepEqual(lib.disk, held, to);
  }
});

/** A hub whose one cell and note were both changed since git's copy, so a callout stands under it that git has never held. */
function contested() {
  const lib = harbour();
  lib.edit(HUB, '<td>updraft</td>', '<td>revising</td>');
  lib.edit(EBB, 'content="updraft"', 'content="revised"');
  const first = lib.run();
  assert.match(first.lines.join(), /CONFLICT/);
  return lib;
}

test('doing what a callout says ends it, though git holds no copy of that callout', () => {
  // set the cell to match the note, or the note to match the cell
  for (const [rel, from, to, value] of [
    [HUB, '<td>revising</td>', '<td>revised</td>', 'revised'],
    [EBB, 'content="revised"', 'content="revising"', 'revising'],
  ] as const) {
    const lib = contested();
    lib.edit(rel, from, to);
    assert.deepEqual(lib.run(), { lines: [], dirty: false }, to);
    assert.ok(!lib.get(HUB).includes('<blockquote'), to);
    assert.ok(lib.get(HUB).includes(`<td>${value}</td><td>salt</td>`), to);
    assert.ok(lib.get(EBB).includes(`content="${value}"`), to);
  }
});

test('no run removes a word added to a callout that git holds no copy of', () => {
  for (const [from, to] of [
    ['</p>\n</blockquote>', '</p>\n<p>Ask Ada first.</p>\n</blockquote>'],
    ['</blockquote>', 'Ask Ada first.\n</blockquote>'],
    ['edit the cell back.</p>', 'edit the cell back. Ask Ada first.</p>'],
    // inside the reason a run gave, and inside a value it quoted
    ['(CONFLICT', '(Ask Ada first. CONFLICT'],
    ['the vault still holds <code>revised', 'the vault still holds <code>Ask Ada first revised'],
  ] as const) {
    const lib = contested();
    lib.edit(HUB, from, to);
    lib.edit(HUB, '<td>revising</td>', '<td>revised</td>');
    const held = new Map(lib.disk);
    const got = lib.run();
    assert.match(got.lines.join(), /UNPLACEABLE: line \d+: the block quote under the table holds .*Ask Ada first.*delete the block quote/, to);
    assert.deepEqual(lib.disk, held, to);
  }
});

test('words, line breaks and links the writer would make are still read from a changed cell', () => {
  for (const [from, to, held] of [
    ['<td>salt</td>', '<td>salt, tide</td>', /content="salt">\n<meta name="tags" content="tide"/],
    ['<td>salt</td>', '<td><p>salt, spring<br>\ntide</p></td>', /content="spring tide"/],
    ['<td>salt</td>', '<td>salt, [[Sluice]]</td>', /content="\[\[Sluice\]\]"/],
    ['<td>salt</td>', '<td>salt, <a href="../lore/Sluice.html">the sluice</a></td>', /content="\[\[Sluice\|the sluice\]\]"/],
    ['<td>salt</td>', '<td>salt, <a href="../lore/Sluice.html#Lower%20gate">Sluice#Lower gate</a></td>', /content="\[\[Sluice#Lower gate\]\]"/],
    ['</tr>\n</tbody>', '</tr>\n  </tbody>\n', /content="salt"/],
    ['<a href="../writing/Ebb.html">Ebb</a>', '[[Ebb]]', /content="salt"/],
  ] as const) {
    const lib = harbour();
    lib.edit(HUB, from, to);
    assert.deepEqual(lib.run(), { lines: [], dirty: false }, to);
    assert.match(lib.get(EBB), held, to);
    assert.deepEqual(lib.run(true), { lines: [], dirty: false }, to);
  }
});

test('a page renamed and its address rewritten still has its old words replaced, not refused', () => {
  const lib = harbour();
  lib.disk.set(WEIR, lib.get(EBB));
  lib.disk.delete(EBB);
  lib.edit(HUB, 'href="../writing/Ebb.html"', 'href="../writing/Weir.html"');
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.ok(lib.get(HUB).includes(ROW.replace('writing/Ebb.html">Ebb', 'writing/Weir.html">Weir')));
});

const piece2 = (...body: string[]) => ['<!doctype html>', ...body, '<body>', '<p>Salt.</p>', '</body>', ''].join('\n');
const meta = (name: string, value: string) => `<meta name="${name}" content="${value}">`;

test('a refused value is never dropped with its row: the table stays and the value is said', () => {
  const spec = 'where:\n  project: self\n  type: writing\ncolumns: [page, project, created]';
  const lib = library({ [HUB]: hub(region('', '', spec)), [EBB]: piece2(meta('type', 'writing'), meta('project', 'tide'), meta('created', '2025-12-30')) });
  lib.run();
  lib.commit();
  lib.edit(HUB, '<td>tide</td><td>2025-12-30</td>', '<td>marsh</td><td>2025-12-30 (night)</td>');
  const table = blockOf(lib.get(HUB));
  const got = lib.run();
  assert.match(got.lines.join('\n'), /projects\/Tide\.html:5: `writing\/Ebb\.html`'s `created` value `2025-12-30 \(night\)` was not written \(.*is a date.*the table is left as it is/);
  assert.equal(blockOf(lib.get(HUB)), table);
  assert.match(lib.get(EBB), /content="marsh"/);
  // and no later run drops it
  lib.run();
  assert.equal(blockOf(lib.get(HUB)), table);
});

test('a day typed for `modified` is not written over by the date of another write', () => {
  const spec = 'where:\n  project: self\ncolumns: [page, modified, stage]';
  const lib = library({ [HUB]: hub(region('', '', spec)), [EBB]: piece2(meta('project', 'tide'), meta('stage', 'baby')) });
  lib.run();
  lib.commit();
  lib.edit(HUB, '<td></td><td>baby</td>', '<td>last spring</td><td>child</td>');
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.match(lib.get(EBB), /content="last spring"/);
  assert.match(lib.get(EBB), /content="child"/);
});

const ONE = 'lore/Harbour.html';
const TWO = 'writing/w/Harbour.html';
const linkTag = (to: string) => `<link rel="topic" href="${to}">`;

/** A row note whose topic is one of two pages called Harbour, the one a name alone would not find. */
function harbours() {
  const lib = library({
    [HUB]: hub(region()), [ONE]: html({ type: 'lore' }), [TWO]: html({ type: 'lore' }), 'lore/Gate.html': html({ type: 'lore' }), 'writing/w/Gate.html': html({ type: 'lore' }),
    [EBB]: piece2(meta('type', 'writing'), meta('project', 'tide'), meta('draft_status', 'updraft'), linkTag('w/Harbour.html')),
  });
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  lib.commit();
  return lib;
}

test('a topic is linked by the address its note holds, whatever other pages have its name', () => {
  const lib = harbours();
  const shown = '<a href="../writing/w/Harbour.html">Harbour</a>';
  assert.equal(blockOf(lib.get(HUB)), table(row('Ebb', 'updraft', shown)));
  lib.edit(HUB, `${shown}</td>`, `${shown}, [[Gate]]</td>`);
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.ok(lib.get(EBB).includes(`${linkTag('w/Harbour.html')}\n${meta('topics', '[[Gate]]')}`), lib.get(EBB));
  // a name two pages contest is a link to neither
  assert.equal(blockOf(lib.get(HUB)), table(row('Ebb', 'updraft', `${shown}, [[Gate]]`)));
});

test('a changed cell that links the other page of a held name is not silently pointed back', () => {
  const lib = harbours();
  lib.edit(HUB, '../writing/w/Harbour.html', '../lore/Harbour.html');
  const held = new Map(lib.disk);
  assert.match(lib.run().lines.join(), /UNPLACEABLE: line \d+ holds `<a href="\.\.\/lore\/Harbour\.html">Harbour<\/a>`/);
  assert.deepEqual(lib.disk, held);
});

test('a note that links two pages of one name has each shown by its own address, in its order', () => {
  const lib = harbours();
  lib.disk.set(EBB, lib.get(EBB).replace(linkTag('w/Harbour.html'), `${linkTag('w/Harbour.html')}\n${linkTag('../lore/Harbour.html')}`));
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  const both = '<a href="../writing/w/Harbour.html">Harbour</a>, <a href="../lore/Harbour.html">Harbour</a>';
  assert.equal(blockOf(lib.get(HUB)), table(row('Ebb', 'updraft', both)));
});

test('a row typed by a name two pages have is written to neither', () => {
  const lib = library({ [HUB]: hub(region()), 'writing/Gate.html': piece('updraft'), 'lore/Gate.html': html({ type: 'lore' }) });
  lib.run();
  lib.commit();
  lib.edit(HUB, '<a href="../writing/Gate.html">Gate</a></td><td>updraft', '[[Gate]]</td><td>revising');
  const held = new Map(lib.disk);
  assert.equal(lib.run().dirty, true);
  assert.deepEqual(lib.disk, held);
});

test('a page link typed over with another row\'s words is not taken for the run\'s own', () => {
  const lib = filled();
  lib.edit(HUB, '>Ebb</a>', '>Weir</a>');
  const held = new Map(lib.disk);
  assert.match(lib.run().lines.join(), /UNPLACEABLE: line \d+ holds `<a href="\.\.\/writing\/Ebb\.html">Weir<\/a>`/);
  assert.deepEqual(lib.disk, held);
});

const LINKED = '<a href="../lore/Sluice.html">Sluice</a>';

/** A hub of one piece whose topic is a page, filled and committed. */
function topical(...topics: string[]) {
  const piece = ['<!doctype html>', '<meta name="type" content="writing">', '<meta name="project" content="tide">', '<meta name="draft_status" content="updraft">',
    ...topics, '<body>', '<p>Salt.</p>', '</body>', ''].join('\n');
  const lib = library({ [HUB]: hub(region()), [EBB]: piece, 'lore/Sluice.html': html({ type: 'lore' }) });
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  lib.commit();
  return lib;
}

test('no run gives a topic words of its own: the cell that asks stays, the note keeps its link, and the words are named', () => {
  for (const [from, to, named] of [
    ['>Sluice</a>', '>The Sluice</a>', '[[Sluice|The Sluice]]'],
    ['>Sluice</a>', '>sluice</a>', '[[Sluice|sluice]]'],
    ['>Sluice</a>', '></a>', '[[Sluice|]]'],
    [LINKED, `${LINKED}, [[Nobody|that one]]`, '[[Nobody|that one]]'],
  ] as const) {
    const lib = topical('<link rel="topic" href="../lore/Sluice.html">');
    assert.ok(lib.get(HUB).includes(`<td>${LINKED}</td>`));
    lib.edit(HUB, from, to);
    const held = new Map(lib.disk);
    const got = lib.run();
    assert.equal(got.lines.length, 1, got.lines.join('\n'));
    assert.ok(got.lines[0]!.startsWith('projects/Tide.html:5: UNPLACEABLE: line 18 '), got.lines[0]);
    assert.ok(got.lines[0]!.includes(`\`${named}\``), `${got.lines[0]} names ${named}`);
    assert.deepEqual(lib.disk, held, to);
  }
});

test('a link in a cell is taken only as often as a run would make it, and the region stays else', () => {
  const link = '<a href="../lore/Sluice.html">Sluice</a>';
  // after a `!` the same words would not be made a link again
  const lib = topical('<link rel="topic" href="../lore/Sluice.html">');
  lib.edit(HUB, `<td>${link}</td>`, `<td>${link} !${link}</td>`);
  const held = new Map(lib.disk);
  const got = lib.run();
  assert.equal(got.lines.length, 1, got.lines.join('\n'));
  assert.match(got.lines[0]!, /^projects\/Tide\.html:5: UNPLACEABLE: line 18 /);
  assert.deepEqual(lib.disk, held);
});

test('a topic the note already holds with words stands in the way of no other', () => {
  const lib = topical('<meta name="topics" content="[[Sluice|the old one]]">');
  lib.edit(HUB, '>the old one</a>', '>the old one</a>, [[Nobody]]');
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.ok(lib.get(EBB).includes('<meta name="topics" content="[[Sluice|the old one]]">\n<meta name="topics" content="[[Nobody]]">'), lib.get(EBB));
});

test('a topic changed in a table is shown as its note will hold it, by the same run', () => {
  const spring = (side: string) => `<a href="../lore/${side}/Spring.html">Spring</a>`;
  const note = ['<!doctype html>', '<meta name="type" content="writing">', '<meta name="project" content="tide">', '<meta name="draft_status" content="updraft">',
    '<link rel="topic" href="../lore/neaps/Spring.html">', '<body>', '<p>Salt.</p>', '</body>', ''].join('\n');
  const lib = library({ [HUB]: hub(region()), [EBB]: note, 'lore/neaps/Spring.html': html({ type: 'lore' }), 'lore/tides/Spring.html': html({ type: 'lore' }) });
  lib.run();
  lib.commit();
  lib.edit(HUB, spring('neaps'), '[[lore/tides/Spring]]');
  assert.deepEqual(lib.run(), { lines: [], dirty: false });
  assert.ok(lib.get(EBB).includes('<link rel="topic" href="../lore/tides/Spring.html">'), lib.get(EBB));
  assert.equal(blockOf(lib.get(HUB)), table(row('Ebb', 'updraft', spring('tides'))));
  assert.deepEqual(lib.run(true), { lines: [], dirty: false });
});
