// Rule: everything a script can know about an inbox note is said before a model reads it,
// the same for a Markdown capture and an HTML one; a note no model could act on is held,
// and no credential's value is ever repeated.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildView, dossier, hold, mediaProblem, parseMarker, topWall } from '../../../src/librarian/inbox/facts.ts';
import { noteMarkdown } from '../../../src/librarian/html-note.ts';
import { DEFAULT_SCHEME, HOARD_LAYOUT } from '../../../src/librarian/scheme.ts';

const html = (body: string, head = '') => `<!doctype html>\n<meta charset="utf-8">\n<title>n</title>\n${head}<body>\n${body}\n</body>\n`;
const SECRET = `api_key: ${'a1B2'.repeat(6)}`;
const noMedia = () => assert.fail('no media to look for');

test('a ready note with a credential is held by line, never by value', () => {
  for (const [rel, text, at] of [['inbox/k.md', `Keys\n${SECRET}\n`, 2], ['inbox/k.html', html(`<p>Keys</p>\n<p>${SECRET}</p>`), 6],
    // the value shows only once the tags are read
    ['inbox/b.html', html(`<p><b>api_key</b>: ${'a1B2'.repeat(6)}</p>`), 5]] as const) {
    const got = hold(rel, 'ready', () => text, noMedia)!;
    assert.equal(got[0], 'held', rel);
    assert.equal(got[1], `credential-shaped string on line ${at}; needs the author`, rel);
  }
});

test('a note with no words is empty, and only a ready note or marker is judged', () => {
  for (const [rel, text] of [['inbox/a.md', '  \n\n'], ['inbox/a.html', html('<p> </p>')], ['inbox/b.html', html('')]] as const) {
    assert.deepEqual(hold(rel, 'ready', () => text, noMedia), ['empty', 'no content yet'], rel);
  }
  for (const [rel, text] of [['inbox/a.md', 'tide\n'], ['inbox/a.html', html('<p>tide</p>')], ['inbox/c.html', html('<audio src="memo.m4a"></audio>')]] as const) {
    assert.equal(hold(rel, 'ready', () => text, noMedia), null, rel);
  }
  assert.equal(hold('inbox/a.md', 'settling', () => SECRET, noMedia), null);
  assert.equal(hold('inbox/a.md', 'kept', () => '', noMedia), null);
  assert.equal(hold('inbox/photo.jpg', 'ready', () => assert.fail('a picture is not read'), noMedia), null);
  const unreadable = hold('inbox/a.md', 'ready', () => { throw new Error('bad byte'); }, noMedia);
  assert.deepEqual(unreadable, ['held', 'unreadable: bad byte']);
});

const MARKER = '- file: /store/memo.m4a\n- size: 5 bytes\n- sha256: abc\n';

test('a media marker is held unless the file it names is here, whole', () => {
  const here = { isFile: () => true, size: () => 5, sha: () => 'abc' };
  const problem = (change: object) => (f: ReturnType<typeof parseMarker>) => mediaProblem(f, { ...here, ...change });
  assert.deepEqual(parseMarker(MARKER), { file: '/store/memo.m4a', size: '5', sha256: 'abc' });
  assert.equal(hold('inbox/media-arrived-m.md', 'media-marker', () => MARKER, problem({})), null);
  for (const [change, why] of [
    [{ isFile: () => false }, 'media file not on this host: /store/memo.m4a'], [{ size: () => 6 }, "media size 6 differs from the marker's 5"],
    [{ sha: () => 'abd' }, "media sha256 differs from the marker's"],
  ] as const) {
    assert.deepEqual(hold('inbox/media-arrived-m.md', 'media-marker', () => MARKER, problem(change)), ['held', why]);
  }
  assert.deepEqual(hold('inbox/media-arrived-m.md', 'media-marker', () => '- file: /x\n', problem({})), ['held', 'marker lacks a file, size or sha256 line']);
});

test('the tag wall at the top of a Markdown body is the run the gate admits', () => {
  assert.deepEqual(topWall('inbox/a.md', '# T\n\nType:: #atom\nTags: #a #b\n\nProse.\n')?.lines, [3, 4]);
  assert.deepEqual(topWall('inbox/a.md', 'Type:: x\n\n[[A]] [[B]]\nProse\n')?.lines, [1, 3]);
  assert.equal(topWall('inbox/a.md', 'Prose first.\nType:: x\n'), null);
  assert.equal(topWall('inbox/a.md', '## Not an H1\nType:: x\n'), null);
});

test('the tag wall of an HTML body is whole blocks after any heading, on lines of their own', () => {
  const page = html('<h1>Wall</h1>\n\n<p>Type:: #atom<br>\nTopics:: <a href="../lore/Tides.html">Tides</a></p>\n\n<p>#a #b</p>\n\n<p>Prose.</p>\n<p>Type:: late</p>');
  const wall = topWall('inbox/a.html', page)!;
  assert.deepEqual(wall.lines, [7, 10]);
  assert.equal(page.slice(wall.start, wall.end), '<p>Type:: #atom<br>\nTopics:: <a href="../lore/Tides.html">Tides</a></p>\n\n<p>#a #b</p>\n');
  assert.equal(wall.alone, true);
  // one block with prose in it is no part of a wall, nor is a list, a quotation or a picture
  for (const body of ['<p>Type:: x<br>\nThe tide rose and fell.</p>', '<ul>\n<li>Type:: x</li>\n</ul>', '<blockquote>\n<p>Type:: x</p>\n</blockquote>',
    '<p>#a<br><img src="x.png"></p>', '<p>Prose.</p>\n<p>Type:: x</p>', '<h2>Type:: x</h2>']) {
    assert.equal(topWall('inbox/a.html', html(body)), null, body);
  }
  assert.equal(topWall('inbox/a.html', html('<p>Type:: x</p><p>Prose on the same line.</p>'))!.alone, false);
  // a rule or a comment between two wall paragraphs ends the run
  for (const gap of ['<hr>', '<!-- kept -->']) {
    const parted = html(`<p>#a #b</p>\n${gap}\n<p>#c</p>`);
    const first = topWall('inbox/a.html', parted)!;
    assert.equal(parted.slice(first.start, first.end), '<p>#a #b</p>\n', gap);
  }
});

const meta = (name: string, value: string) => `<meta name="${name}" content="${value}">\n`;
const NOTE = html([
  '<h1>My Note</h1>',
  '<p>Links <a href="../lore/Tideways.html">Tideways</a>, [[Sluices]] and [[Nowhere]].</p>',
  '<p><img src="../seen.jpg"> <img src="../lost.jpg"> <img src="photo.jpg"> <img src="https://example.org/x.png"> ![[drop.png]]</p>',
].join('\n'), meta('status', 'draft') + meta('type', 'writing') + meta('settle_hours', '0') + meta('aliases', 'The Old Harbour'));

function view(extra: Record<string, string> = {}) {
  const notes = {
    'lore/Tideways.html': html('<p>x</p>', meta('type', 'subject')),
    'lore/Waiting.md': '---\ntype: lore\n---\nSee [[My Note]] and [[the-old harbour]].\n',
    'lore/Alias-Holder.md': '---\ntype: subject\naliases: [Sluices]\n---\nx\n',
    'writing/quay/Copy.html': html('<p>Same body.</p>', meta('type', 'writing')),
    'inbox/My-Note.html': NOTE,
    'inbox/Copy.html': html('<p>Same body.</p>'),
    'inbox/Points-At-Me.html': html('<p>See <a href="My-Note.html">it</a>.</p>'),
    ...extra,
  };
  return buildView({
    notes: Object.entries(notes).map(([rel, text]) => [rel, rel.endsWith('.html') ? noteMarkdown(text) : text] as const),
    attachments: ['inbox/photo.jpg'],
    files: [...Object.keys(notes), 'inbox/photo.jpg', 'seen.jpg', '_tasks/drop.png', 'a chart.png'],
    records: [{ src: 'inbox/Copy.html', dest: 'writing/x.html', method: 'verbatim', src_sha256: 'other' }],
    scheme: DEFAULT_SCHEME, layout: HOARD_LAYOUT,
    raw: (rel) => (notes as Record<string, string>)[rel]!,
  });
}

const sheet = (rel: string, text: string) => dossier(view(), rel, { bytes: 7, sha256: 'sha', authors: ['Ann'], text }) as Record<string, any>;

test('a page that shows or links a file by its address is linking it', () => {
  const shows = html('<p><a href="../../seen.jpg">seen</a> <img src="photo%2Ejpg"> <img src="../../gone.jpg"> <img src="../../a%20chart.png?v=2"></p>');
  const built = view({ 'writing/quay/Shows.html': shows });
  const linking = (rel: string) => dossier(built, rel, { bytes: 7, sha256: 'sha', authors: [], text: null })['linked_from'];
  assert.deepEqual(linking('seen.jpg'), ['inbox/My-Note.html', 'writing/quay/Shows.html']);
  // the same address from a deeper folder is another file
  assert.deepEqual(linking('inbox/photo.jpg'), ['inbox/My-Note.html']);
  assert.deepEqual(linking('gone.jpg'), []);
  assert.deepEqual(linking('a chart.png'), ['writing/quay/Shows.html']);
});

test('an HTML note gets the whole fact sheet', () => {
  const got = sheet('inbox/My-Note.html', NOTE);
  assert.deepEqual(Object.keys(got), ['bytes', 'sha256', 'commit_authors', 'manifest', 'basename_taken_by', 'linked_from', 'kind', 'lines',
    'secret_lines', 'frontmatter', 'top_wall_lines', 'librarian_callout', 'h1', 'same_body_as', 'links', 'embeds', 'waiting_links']);
  assert.deepEqual([got.bytes, got.sha256, got.commit_authors, got.manifest, got.kind], [7, 'sha', ['Ann'], 'not ingested', 'note']);
  assert.deepEqual(got.linked_from, ['inbox/Points-At-Me.html']);
  assert.deepEqual(sheet('lore/Tideways.html', NOTE).linked_from, ['inbox/My-Note.html']);
  assert.deepEqual(got.frontmatter, { present: true, parses: true, keys: ['status', 'type', 'settle_hours', 'aliases'], outside_vocabulary: ['status'] });
  assert.deepEqual([got.h1, got.lines, got.librarian_callout, got.top_wall_lines, got.secret_lines], ['My Note', NOTE.split('\n').length - 1, false, null, []]);
  assert.deepEqual(got.links, {
    resolved: { Tideways: 'lore/Tideways.html', 'photo.jpg': 'inbox/photo.jpg' }, alias_only: { Sluices: 'lore/Alias-Holder.md' }, dangling: ['Nowhere'],
  });
  assert.deepEqual(got.embeds, { unfiled: { 'drop.png': ['_tasks/drop.png'], '../seen.jpg': ['seen.jpg'] }, missing: ['../lost.jpg'] });
  assert.deepEqual(got.waiting_links, [
    { targets: ['My Note'], linked_from: ['lore/Waiting.md'] }, { targets: ['the-old harbour'], linked_from: ['lore/Waiting.md'] },
  ]);
});

test('a taken name, the same words and the manifest answer are found', () => {
  const got = sheet('inbox/Copy.html', html('<p>Same body.</p>'));
  assert.deepEqual(got.basename_taken_by, ['writing/quay/Copy.html']);
  assert.deepEqual(got.same_body_as, ['writing/quay/Copy.html']);
  assert.equal(got.manifest, 'changed');
  assert.deepEqual(got.frontmatter, { present: false, parses: true });
});

test('a marker, a picture and a broken property block get their own sheets', () => {
  assert.deepEqual(sheet('inbox/media-arrived-m.md', MARKER).media, { file: '/store/memo.m4a', size: '5', sha256: 'abc' });
  const picture = dossier(view(), 'inbox/photo.jpg', { bytes: 1, sha256: 's', authors: [], text: null }) as Record<string, unknown>;
  assert.equal(picture['kind'], 'attachment');
  assert.equal(picture['lines'], undefined);
  const broken = sheet('inbox/broken.md', '---\na: [\n---\nx\n');
  assert.deepEqual([broken.frontmatter.present, broken.frontmatter.parses], [true, false]);
  assert.match(broken.frontmatter.error, /malformed frontmatter/);
});
