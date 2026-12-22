// Rule: a filing changes where a note is and what its head says, and no byte from <body>
// on but the addresses that have to change to lead where they led; what the old head or
// tag wall said is kept in the new head; a filing that cannot do that is refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteMarkdown, noteProperties } from '../../../src/librarian/html-note.ts';
import { type FilingProbe, Refused, checkRoundTrip, planFiling } from '../../../src/librarian/inbox/filer.ts';
import { DEFAULT_SCHEME, HOARD_LAYOUT, type Scheme } from '../../../src/librarian/scheme.ts';

const NOW = new Date('2026-12-04T12:00:00Z');
const DOC = '<!doctype html>\n<meta charset="utf-8">\n<title>old-name</title>\n';
const html = (body: string, head = '') => `${DOC}${head}<body>\n${body}\n</body>\n`;
const META = '<meta name="status" content="draft">\n<meta name="provenance.author" content="Ann &amp; Co">\n<link rel="topic" href="../lore/Tides.html">\n';
const PROSE = [
  '<h1>Harbour log</h1>',
  '<p>The <a href="../lore/Tides.html#spring">tide</a> turned, see <a href="old-name.html#top">above</a> and <a href="other.html">other</a>.</p>',
  '<p><img src="../lore/gate%20map.png"> <a href="https://example.org/a.html">out</a> [[Nowhere]]</p>',
].join('\n\n');
const WRITING = { type: 'writing', draft_status: 'pantsing', role: ['writer'], provenance: { author: 'Ann' } };

interface Vault {
  note?: string;
  rel?: string;
  files?: Record<string, string>;
  records?: object[];
  scheme?: Partial<Scheme>;
  uncommitted?: boolean;
}

const BASE: Record<string, string> = {
  'lore/Tides.html': html('<p>x</p>', '<meta name="type" content="subject">\n'),
  'inbox/other.html': html('<p>x</p>'),
};

function plan({ note = html(PROSE, META), rel = 'inbox/old-name.html', files = {}, records = [], scheme, uncommitted }: Vault = {},
  dest = 'writing/quay/New Name.html', fields: unknown = WRITING) {
  const all: Record<string, string> = { ...BASE, [rel]: note, ...files };
  const probe: FilingProbe = {
    isFile: (p) => Object.hasOwn(all, p),
    exists: (p) => Object.hasOwn(all, p),
    read: (p) => all[p] ?? assert.fail(`read ${p}`),
    sha: () => 'the sha',
    uncommitted: () => !!uncommitted,
    created: () => '2025-03-09',
    vault: () => ({
      notes: Object.entries(all).filter(([p]) => /\.(md|html)$/.test(p)).map(([p, t]) => [p, p.endsWith('.html') ? noteMarkdown(t) : t] as const),
      attachments: [], files: Object.keys(all), records: records as never,
      scheme: { ...DEFAULT_SCHEME, ...scheme }, layout: HOARD_LAYOUT, raw: (p) => all[p]!,
    }),
  };
  return planFiling(probe, { path: rel, dest, fields, now: NOW });
}

const bodyOf = (text: string) => text.slice(text.indexOf('<body>'));

test('the body keeps every byte but the addresses, which lead where they led', () => {
  const got = plan();
  assert.equal(bodyOf(got.text), bodyOf(html(PROSE))
    .replace('../lore/Tides.html#spring', '../../lore/Tides.html#spring')
    .replace('old-name.html#top', 'New%20Name.html#top')
    .replace('"other.html"', '"../../inbox/other.html"')
    .replace('../lore/gate%20map.png', '../../lore/gate%20map.png'));
  assert.deepEqual([got.path, got.dest, got.src_sha256, got.lint, got.lint_fails], ['inbox/old-name.html', 'writing/quay/New Name.html', 'the sha', [], false]);
});

test('a note filed beside where it was keeps its body to the byte', () => {
  const note = html('<p>The <a href="../lore/Tides.html">tide</a> turned.</p>');
  assert.equal(bodyOf(plan({ note }, 'sources/old-name.html', { type: 'source' }).text), bodyOf(note));
});

test('the new head is written in hoard\'s order, with what was computed', () => {
  const got = plan({}, 'writing/quay/New Name.html', {
    ...WRITING, format: 'log', tags: ['tide', 'gate'], topics: ['[[Tides]]', '[[Nowhere]]'], project: 'quay', aliases: [],
    pipeline: { state: 'idea', venue: 'none' }, provenance: { url: 'https://example.org/?a=1&b=2', author: ['Ann', 'Bo'] },
  });
  const head = got.text.slice(0, got.text.indexOf('<meta name="provenance.legacy_frontmatter"'));
  assert.equal(head, [
    '<!doctype html>', '<meta charset="utf-8">', '<title>New Name</title>',
    '<meta name="type" content="writing">', '<meta name="project" content="quay">', '<meta name="draft_status" content="pantsing">',
    '<meta name="pipeline.state" content="idea">', '<meta name="pipeline.venue" content="none">',
    '<meta name="created" content="2025-03-09">', '<meta name="role" content="writer">',
    '<link rel="topic" href="../../lore/Tides.html">', '<meta name="topics" content="[[Nowhere]]">',
    '<meta name="tags" content="tide">', '<meta name="tags" content="gate">', '<meta name="aliases" content="old-name">',
    '<meta name="format" content="log">',
    '<meta name="provenance.origin" content="inbox/old-name.html">', '<meta name="provenance.ingested" content="2026-12-04">',
    '<meta name="provenance.method" content="verbatim">', '<meta name="provenance.url" content="https://example.org/?a=1&amp;b=2">',
    '<meta name="provenance.author" content="Ann, Bo">', '',
  ].join('\n'));
  assert.equal(got.created, '2025-03-09');
  assert.equal(plan({}, 'writing/a.html', { ...WRITING, created: '2001-02-03' }).created, '2001-02-03');
});

test('the old head\'s property tags are kept whole, byte for byte, in the legacy value', () => {
  for (const eol of ['\n', '\r\n']) {
    const got = plan({ note: html(PROSE, META).replaceAll('\n', eol) });
    const legacy = (noteProperties(got.text)['provenance'] as Record<string, string>)['legacy_frontmatter'];
    assert.equal(legacy, META.trimEnd().replaceAll('\n', eol));
    assert.equal(got.legacy_moved, true);
    assert.ok(got.text.startsWith(`<!doctype html>${eol}<meta charset="utf-8">${eol}`));
  }
  const plain = plan({ note: html(PROSE) });
  assert.equal(plain.legacy_moved, false);
  assert.doesNotMatch(plain.text, /legacy_frontmatter/);
});

test('a tag wall at the top of the body moves into the legacy value when the head has nothing', () => {
  const wall = '<p>Type:: #type/atom<br>\nTopics:: <a href="../lore/Tides.html">Tides</a></p>\n\n<p>#a #b</p>';
  const got = plan({ note: html(`<h1>Log</h1>\n\n${wall}\n\n<p>Prose.</p>`) });
  assert.equal((noteProperties(got.text)['provenance'] as Record<string, string>)['legacy_frontmatter'], wall);
  assert.equal(bodyOf(got.text), '<body>\n<h1>Log</h1>\n\n<p>Prose.</p>\n</body>\n');
});

const legacyOf = (text: string) => (noteProperties(text)['provenance'] as Record<string, string>)['legacy_frontmatter'] ?? null;

test('no filing drops a title of the note\'s own: it is kept with the old head', () => {
  const retitled = (note: string, title: string) => note.replace('<title>old-name</title>', `<title>${title}</title>`);
  // said by the file's name, old or new, or by the first heading, it is kept already
  for (const title of ['old-name', 'New Name', ' Harbour log ']) {
    const got = plan({ note: retitled(html(PROSE), title) });
    assert.equal(legacyOf(got.text), null, title);
    assert.match(got.text, /<title>New Name<\/title>/);
  }
  const own = '<title>Ebb &amp; flow</title>';
  const bare = plan({ note: retitled(html(PROSE), 'Ebb &amp; flow') });
  assert.equal(legacyOf(bare.text), own);
  assert.match(bare.text, /<title>New Name<\/title>/);
  assert.equal(bare.legacy_moved, true);
  const headed = plan({ note: retitled(html(PROSE, META), 'Ebb &amp; flow') });
  assert.equal(legacyOf(headed.text), `${own}\n${META.trimEnd()}`);
  assert.equal(bodyOf(headed.text), bodyOf(plan().text));
  assert.throws(() => plan({ note: retitled(html('<p>Type:: x</p>\n<p>y</p>'), 'Ebb') }),
    (err: Error) => err instanceof Refused && /inbox\/old-name\.html: line 3: .*title of its own and a tag wall.*by hand/.test(err.message));
});

// The commit gate refuses a filing whose legacy value is not what it took from the note, so none is planned.
const KEPT = '<meta name="provenance.legacy_frontmatter" content="status: draft&#10;tags: [a &amp; b]">\n';

test('a head that holds an old legacy value and nothing else keeps that value unchanged', () => {
  for (const eol of ['\n', '\r\n']) {
    const got = plan({ note: html(PROSE, KEPT).replaceAll('\n', eol) });
    assert.equal(legacyOf(got.text), 'status: draft\ntags: [a & b]', eol);
    assert.equal(got.legacy_moved, true);
  }
});

test('no filing adds to an old legacy value or drops what stands beside it: it is refused with the line', () => {
  for (const note of [
    html(PROSE, `${KEPT}<meta name="settle_hours" content="0">\n`),
    html(PROSE, KEPT).replace('<title>old-name</title>', '<title>Ebb and flow</title>'),
    html(PROSE, `${KEPT}${KEPT}`),
  ]) {
    assert.throws(() => plan({ note }),
      (err: Error) => err instanceof Refused && /inbox\/old-name\.html: line 4: .*legacy_frontmatter.*by hand/.test(err.message), note);
  }
});

test('a wall is moved only where the commit gate takes it as one: else it is refused with the line', () => {
  for (const wall of [
    '<p><strong>Status::</strong> draft</p>',
    '<p>Type:: x</p>\n<p><em>#a</em></p>',
    '<p><span class="t">#a</span></p>',
  ]) {
    assert.throws(() => plan({ note: html(`<h1>Log</h1>\n${wall}\n<p>Prose.</p>`) }),
      (err: Error) => err instanceof Refused && /inbox\/old-name\.html: line 6: .*commit gate.*by hand/.test(err.message), wall);
  }
  // something between the heading and the wall
  assert.throws(() => plan({ note: html('<h1>Log</h1>\n<hr>\n<p>#a</p>\n<p>Prose.</p>') }), /line 7: .*commit gate/);
});

test('what a wall takes out of the body is what the legacy value holds, but for newlines at its ends', () => {
  const wall = '<p>Type:: x<br>\n#a <a href="../lore/Tides.html">Tides</a></p>';
  for (const [after, held] of [
    ['\n\n', wall],
    ['\n   \n', `${wall}\n   `],
    ['\n\n \t\n\n', `${wall}\n\n \t`],
  ] as const) {
    for (const eol of ['\n', '\r\n']) {
      const got = plan({ note: html(`<h1>Log</h1>\n${wall}${after}<p>Prose.</p>`).replaceAll('\n', eol) });
      assert.equal(legacyOf(got.text), held.replaceAll('\n', eol), JSON.stringify([after, eol]));
      assert.equal(bodyOf(got.text), '<body>\n<h1>Log</h1>\n<p>Prose.</p>\n</body>\n'.replaceAll('\n', eol));
    }
  }
});

test('the old name becomes an alias unless the key is the same or another page holds it', () => {
  assert.deepEqual(plan().aliases_added, ['old-name']);
  assert.deepEqual(plan({}, 'writing/Old-Name.html').aliases_added, []);
  assert.deepEqual(plan({}, 'writing/New.html', { ...WRITING, aliases: ['old-name'] }).aliases_added, []);
  const held = plan({ files: { 'lore/old-name.html': html('<p>x</p>') } });
  assert.deepEqual(held.aliases_added, []);
  assert.doesNotMatch(held.text, /name="aliases"/);
});

test('pages that link the note are listed, with their addresses corrected and nothing else', () => {
  const linker = html('<p>See <a href="../inbox/old-name.html">the log</a>.</p>');
  const files = {
    'lore/Linker.html': linker,
    'sources/Typed.md': '---\ntype: source\n---\nSee [[old-name]].\n',
    'lore/Unrelated.html': html('<p><a href="../inbox/other.html">old-name</a></p>'),
  };
  const got = plan({ files });
  assert.deepEqual(got.relink_needed, ['lore/Linker.html', 'sources/Typed.md']);
  assert.deepEqual([...got.readdressed.keys()], ['lore/Linker.html']);
  assert.equal(got.readdressed.get('lore/Linker.html')!.text, linker.replace('../inbox/old-name.html', '../writing/quay/New%20Name.html'));
  assert.equal(got.readdressed.get('lore/Linker.html')!.typed, false);
  // moved under its own name, only the address is wrong
  const same = plan({ files }, 'writing/old-name.html');
  assert.deepEqual(same.relink_needed, ['lore/Linker.html']);
  const both = plan({ files: { 'lore/Both.html': html('<p><a href="../inbox/old-name.html">x</a> [[old-name]]</p>') } });
  assert.equal(both.readdressed.get('lore/Both.html')!.typed, true);
});

const refusals: [string, Vault, string, unknown, RegExp][] = [
  ['a path outside the inbox', { rel: 'lore/x.html' }, 'writing/n.html', WRITING, /'lore\/x.html' is not an inbox path/],
  ['a media marker', { rel: 'inbox/media-arrived-x.html' }, 'writing/n.html', WRITING, /media marker is filed by ingesting/],
  ['a Markdown note', { rel: 'inbox/n.md', note: 'x\n' }, 'writing/n.html', WRITING, /is Markdown: convert it first.*librarian convert-html --apply.*commit/s],
  ['a picture', { rel: 'inbox/p.jpg' }, 'writing/n.html', WRITING, /only HTML notes are filed/],
  ['a fragment', { note: '<p>x</p>' }, 'writing/n.html', WRITING, /not an HTML note/],
  ['a credential', { note: html(`<p>password: ${'q7'.repeat(8)}</p>`) }, 'writing/n.html', WRITING, /credential-shaped string on line 5/],
  ['no words', { note: html('') }, 'writing/n.html', WRITING, /is empty/],
  ['bytes already in the manifest', { records: [{ src: 'inbox/old-name.html', src_sha256: 'the sha', dest: 'a', method: 'verbatim' }] }, 'writing/n.html', WRITING, /already ingested with these bytes/],
  ['other bytes in the manifest', { records: [{ src: 'inbox/old-name.html', src_sha256: 'x', dest: 'a', method: 'verbatim' }] }, 'writing/n.html', WRITING, /ingested before with other bytes/],
  ['uncommitted words', { uncommitted: true }, 'writing/n.html', WRITING, /uncommitted/],
  ['a place nobody files to', {}, 'Daily/n.html', WRITING, /must be a .html path under sources\/, writing\/, lore\/, projects\//],
  ['the inbox again', {}, 'inbox/n.html', WRITING, /must be a .html path/],
  ['a Markdown name', {}, 'writing/n.md', WRITING, /must be a .html path/],
  ['a way out', {}, 'writing/../n.html', WRITING, /must be a .html path/],
  ['a folder no check reads', {}, 'sources/_originals/n.html', WRITING, /must be a .html path/],
  ['a page that is there', {}, 'lore/Tides.html', WRITING, /lore\/Tides.html already exists/],
  ['a name that is taken', {}, 'writing/Tides.html', WRITING, /basename 'Tides' is taken by lore\/Tides.html \(lint LK2\)/],
  ['fields that are no object', {}, 'writing/n.html', ['type'], /fields must be a JSON object/],
  ['a key outside the vocabulary', {}, 'writing/n.html', { ...WRITING, status: 'x' }, /not the caller's to set: status/],
  ['a computed key', {}, 'writing/n.html', { ...WRITING, modified: '2026-01-01' }, /not the caller's to set: modified/],
  ['an unknown type', {}, 'writing/n.html', { ...WRITING, type: 'note' }, /type must be one of/],
  ['a status off the ladder', {}, 'writing/n.html', { ...WRITING, draft_status: 'done' }, /draft_status 'done' is not on the ladder/],
  ['a role the scheme lacks', { scheme: { roles: ['writer'] } }, 'writing/n.html', { ...WRITING, role: ['chef'] }, /role must be a list drawn from writer/],
  ['a list that is not one', {}, 'writing/n.html', { ...WRITING, tags: 'tide' }, /tags must be a list of strings/],
  ['a topic that is no link', {}, 'writing/n.html', { ...WRITING, topics: ['Tides'] }, /topic 'Tides' is not a wikilink/],
  ['a stage off a project', {}, 'writing/n.html', { ...WRITING, stage: 'baby' }, /stage is for project pages only/],
  ['provenance that is computed', {}, 'writing/n.html', { ...WRITING, provenance: { origin: 'x' } }, /provenance may carry only/],
  ['a value on two lines', {}, 'writing/n.html', { ...WRITING, format: 'a\nb' }, /format does not fit on one line/],
  ['a value of the wrong shape', {}, 'writing/n.html', { ...WRITING, format: { a: 1 } }, /format/],
  ['head and wall both', { note: html('<p>Type:: x</p>\n<p>y</p>', META) }, 'writing/n.html', WRITING, /both properties in its head and a tag wall/],
  ['a filing already made', { note: html(PROSE, '<meta name="provenance.legacy_frontmatter" content="a">\n<meta name="provenance.origin" content="b">\n') }, 'writing/n.html', WRITING, /filed before/],
  ['a head with more than properties', { note: html(PROSE, '<style>p { color: red }</style>\n') }, 'writing/n.html', WRITING, /head holds more than properties/],
  ['a comment in the head', { note: html(PROSE, '<!-- keep me -->\n') }, 'writing/n.html', WRITING, /head holds more than properties/],
  ['no body tag', { note: `${DOC}<p>words</p>\n` }, 'writing/n.html', WRITING, /<body> tag on a line of its own/],
  ['a head and body on one line', { note: `${DOC}<meta name="type" content="x"><body>\n<p>words</p>\n` }, 'writing/n.html', WRITING, /<body> tag on a line of its own/],
  ['a wall on a line it shares', { note: html('<p>Type:: x</p><p>prose</p>') }, 'writing/n.html', WRITING, /tag wall .*not on lines of its own/],
];

test('each thing that cannot be filed is refused, with why', () => {
  for (const [what, vault, dest, fields, why] of refusals) {
    assert.throws(() => plan(vault, dest, fields), (err: Error) => err instanceof Refused && why.test(err.message), what);
  }
});

test('the refusals come in hoard\'s order: a secret before the manifest, the place before the fields', () => {
  const secret = html(`<p>password: ${'q7'.repeat(8)}</p>`);
  const records = [{ src: 'inbox/old-name.html', src_sha256: 'the sha', dest: 'a', method: 'verbatim' }];
  assert.throws(() => plan({ note: secret, records }, 'Daily/n.html', 3), /credential/);
  assert.throws(() => plan({ records }, 'Daily/n.html', 3), /already ingested/);
  assert.throws(() => plan({}, 'Daily/n.html', 3), /must be a .html path/);
  assert.throws(() => plan({}, 'writing/Tides.html', 3), /fields must be/);
});

test('any role does where the scheme names none, and lint judges the page as it would be', () => {
  assert.equal(plan({ scheme: { roles: [] } }, 'writing/n.html', { ...WRITING, role: ['chef'] }).lint_fails, false);
  const lore = plan({}, 'lore/n.html', { type: 'lore' });
  assert.equal(lore.lint_fails, true);
  assert.ok(lore.lint.some((f) => f.includes('FM10')), lore.lint.join('\n'));
});

test('a filing links no topic that two pages answer to, nor one that is no note', () => {
  const files = { 'lore/Gate.html': html('<p>x</p>'), 'writing/Gate.html': html('<p>y</p>') };
  const got = plan({ files }, 'writing/quay/New Name.html', { ...WRITING, topics: ['[[Gate]]', '[[Tides]]'] });
  assert.ok(got.text.includes('<meta name="topics" content="[[Gate]]">\n<link rel="topic" href="../../lore/Tides.html">'), got.text);
  // the note being filed is leaving the inbox, so it contests no name
  const own = plan({ files: { 'lore/old-name.html': html('<p>x</p>') } }, 'writing/quay/New Name.html', { ...WRITING, topics: ['[[old-name]]'] });
  assert.ok(own.text.includes('<link rel="topic" href="../../lore/old-name.html">'), own.text);
});

test('no filed page differs from its note from <body> on but in its addresses', () => {
  const note = html('<p><a href="../lore/Tides.html">The tide</a> turned.</p>\n<p>It went out.</p>');
  const filing = { rel: 'inbox/old-name.html', dest: 'writing/quay/New Name.html' };
  const page = plan({ note }).text;
  checkRoundTrip(page, filing, { value: null, text: note });
  for (const [was, now] of [['went out', 'went in'], ['Tides.html', 'Ebb.html'], ['<p>It went out.</p>', '']] as const) {
    assert.throws(() => checkRoundTrip(page.replace(was, now), filing, { value: null, text: note }),
      (err: Error) => err instanceof Refused && /^inbox\/old-name\.html: line \d+: .*would not keep the body.*by hand/.test(err.message), was);
  }
});

test('a filing that would change a word of the body does not happen', () => {
  // with no title in its head, the picture's is the first title the note has
  const picture = '<p><svg><title>old-name</title></svg> The harbour.</p>';
  const note = `<!doctype html>\n<meta charset="utf-8">\n<body>\n<p>One.</p>\n${picture}\n</body>\n`;
  let text: string;
  try {
    text = plan({ note }).text;
  } catch (err) {
    assert.ok(err instanceof Refused, String(err));
    assert.match(err.message, /^inbox\/old-name\.html: line 5: /);
    return;
  }
  assert.ok(text.includes(picture), text);
});
