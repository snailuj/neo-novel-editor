// Rule: a vault kept as ordinary HTML notes gets the findings the same vault gets as
// Markdown. One made-up page with a fault of each kind is checked both ways.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { main } from '../../../src/librarian/cli.ts';

function vault(t: TestContext, files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'html-vault-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}

function run(root: string, cmd: string): { code: number; lines: string[] } {
  let out = '';
  const code = main([cmd, '--vault', root], { stdout: (s) => { out += s; }, stderr: () => {}, env: {}, cwd: root });
  return { code, lines: out.split('\n').filter(Boolean) };
}

// the same finding whichever format it is about: extension and line number set aside
const same = (lines: string[]) => lines.map((l) => l.replace(/\.html\b/g, '.md').replace(/(\.md):\d+/g, '$1')).sort();

const MD = {
  'lore/Harbour.md': `---
type: lore
setting: tides
mood: grim
aliases: [The Quay]
provenance: {generator: some-model}
---
# Harbour

> [!librarian] An agent has contributed to this file.

The wall is timber — old timber.

- "Boats come in at noon" ([[Tide Table]] -- Bo)
- See [[Storm Gaet]] and [[The Gate]].
`,
  'lore/Storm Gate.md': '---\ntype: lore\nsetting: tides\naliases: [The Gate]\nprovenance: {generator: some-model}\n---\n# Storm Gate\n\nNo callout here.\n',
  'sources/Tide Table.md': '---\ntype: source\nprovenance: {author: Ada}\n---\n# Tide Table\n\nBoats come in at dawn.\n',
};
const HTML = {
  'lore/Harbour.html': `<!doctype html>
<title>Harbour</title>
<meta name="type" content="lore">
<meta name="setting" content="tides">
<meta name="mood" content="grim">
<meta name="aliases" content="The Quay">
<meta name="provenance.generator" content="some-model">
<body>
<h1>Harbour</h1>
<blockquote data-callout="librarian">An agent has contributed to this file.</blockquote>
<p>The wall is timber — old timber.</p>
<ul>
<li>"Boats come in at noon" (<a href="../sources/Tide%20Table.html">Tide Table</a> -- Bo)</li>
<li>See <a href="Storm%20Gaet.html">Storm Gaet</a> and <a href="The%20Gate.html">The Gate</a>.</li>
</ul>
`,
  'lore/Storm Gate.html': '<!doctype html>\n<meta name="type" content="lore">\n<meta name="setting" content="tides">\n<meta name="aliases" content="The Gate">\n<meta name="provenance.generator" content="some-model">\n<body>\n<h1>Storm Gate</h1>\n<p>No callout here.</p>\n',
  'sources/Tide Table.html': '<!doctype html>\n<meta name="type" content="source">\n<meta name="provenance.author" content="Ada">\n<body>\n<h1>Tide Table</h1>\n<p>Boats come in at dawn.</p>\n',
};

test('each check finds in HTML what it finds in Markdown', (t) => {
  const [md, html] = [vault(t, MD), vault(t, HTML)];
  const codes = { lint: ['FM3', 'BD2', 'CS1', 'LK1', 'AT3'], dangling: ['Storm Gaet'], quotes: ['QV1'] };
  for (const [cmd, wanted] of Object.entries(codes)) {
    const [a, b] = [run(md, cmd), run(html, cmd)];
    for (const code of wanted) assert.ok(a.lines.some((l) => l.includes(code)), `${cmd} finds ${code} in the Markdown:\n${a.lines.join('\n')}`);
    assert.deepEqual(same(b.lines), same(a.lines), cmd);
    assert.equal(b.code, a.code, cmd);
  }
});

test('a finding names the line of the HTML file it is about', (t) => {
  const { lines } = run(vault(t, HTML), 'lint');
  const n = HTML['lore/Harbour.html'].split('\n').findIndex((l) => l.includes('old timber')) + 1;
  assert.ok(lines.some((l) => l.startsWith(`lore/Harbour.html:${n}: BD2`)), lines.join('\n'));
});

test('a mended vault is clean', (t) => {
  const harbour = HTML['lore/Harbour.html'].replace('<meta name="mood" content="grim">\n', '').replace('—', '--')
    .replace('at noon', 'at dawn').replace('-- Bo', '-- Ada').replaceAll('Storm%20Gaet', 'Storm%20Gate').replaceAll('Storm Gaet', 'Storm Gate').replace('The%20Gate', 'Storm%20Gate');
  const gate = HTML['lore/Storm Gate.html'].replace('<p>', '<blockquote data-callout="librarian">An agent has contributed to this file.</blockquote>\n<p>');
  const root = vault(t, { ...HTML, 'lore/Harbour.html': harbour, 'lore/Storm Gate.html': gate });
  for (const cmd of ['lint', 'dangling', 'quotes']) assert.equal(run(root, cmd).code, 0, `${cmd}: ${run(root, cmd).lines.join('\n')}`);
});

test('an HTML file outside the note folders, or in a folder named with _, is not a note', (t) => {
  const page = '<!doctype html><meta name="mood" content="grim"><p>x</p>';
  const root = vault(t, { ...HTML, '_meta/tool/Harbour.html': page, 'sources/_originals/Harbour.html': page });
  assert.deepEqual(run(root, 'lint').lines.filter((l) => l.includes('_meta') || l.includes('_originals')), []);
});
