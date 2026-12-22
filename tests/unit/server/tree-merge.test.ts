// Rule: a write against a stale base on an HTML or JSON file never loses the offline
// words and never undoes a server change: everything the offline side changed is in the
// merged file, a mark or the sync report, or the write is refused as stale and nothing
// moves. Repeating a merged write changes nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { validateHoardMarksV1 } from '../../../src/generated/validators.cjs';
import { openTestTree, refused, tempHoard, type Hoard } from './hoard.ts';
import { clientFor, startServer } from './support.ts';

const NEW = { ifNoneMatch: '*' } as const;
const CH = 'book-b1/chapters/c1.html';
const base = '<p>One.</p><p>Two.</p><p>Three.</p><p>Four.</p>';
const onDisk = (h: Hoard, p: string) => readFileSync(path.join(h.repo, 'library', p), 'utf8');
const blob = (repo: string, text: string) => execFileSync('git', ['hash-object', '--no-filters', '--stdin'], { cwd: repo, input: text }).toString().trim();

async function twoSides(h: Hoard, p: string, baseText: string, serverText: string) {
  const { tree, lines } = await openTestTree(h);
  const v0 = (await tree.put(p, Buffer.from(baseText), NEW)).version;
  await tree.put(p, Buffer.from(serverText), { ifMatch: v0 });
  return { tree, lines, v0 };
}

test('offline edits to other paragraphs merge into the server copy with nothing kept aside', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h, CH, base, '<p>One.</p><p>Two, server.</p><p>Three.</p><p>Four.</p>');
  const r = await tree.put(CH, Buffer.from('<p>One.</p><p>Two.</p><p>Three, offline.</p><p>Four.</p>'), { ifMatch: v0 });
  const merged = '<p>One.</p><p>Two, server.</p><p>Three, offline.</p><p>Four.</p>';
  assert.deepEqual(r, { version: blob(h.repo, merged), seq: 3, merged: true, kept: [] });
  assert.equal(onDisk(h, CH), merged);
  assert.equal(existsSync(path.join(h.repo, 'library/.neo')), false, 'a clean merge writes no marks and no report');
  await tree.close();
});

test('a same-paragraph clash keeps the server words and files the offline ones as a suggestion and in the report', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h, CH, base, '<p>One.</p><p>Two, server.</p><p>Three.</p><p>Four.</p>');
  const r = await tree.put(CH, Buffer.from('<p>One.</p><p>Two, offline.</p><p>Three.</p><p>Four.</p>'), { ifMatch: v0, device: 'laptop' });
  assert.equal(onDisk(h, CH), '<p>One.</p><p>Two, server.</p><p>Three.</p><p>Four.</p>');
  assert.equal(r.merged, true);
  const marksPath = '.neo/book-b1/chapters/c1.json';
  const marks = JSON.parse(onDisk(h, marksPath));
  assert.ok(validateHoardMarksV1(marks));
  assert.deepEqual(marks.marks.map((m: any) => [m.kind, m.anchor.exact, m.proposed]), [['substitution', 'Two, server.', 'Two, offline.']]);
  assert.deepEqual(r.kept, [{ kind: 'suggestion', marks: marksPath, id: marks.marks[0].id, pIdx: 1 }]);
  const report = JSON.parse(onDisk(h, '.neo/sync-report.json'));
  assert.deepEqual(report.entries.map((e: any) => [e.path, e.device, e.kept]), [[CH, 'laptop', r.kept]]);
  // The chapter's version did not move, so the feed lists only the two side files after seq 2.
  assert.deepEqual(tree.changes(2, 500).changes.map((c) => c.path).sort(), ['.neo/book-b1/chapters/c1.json', '.neo/sync-report.json']);
  await tree.close();
});

test('repeating a merged write changes no file and no seq', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h, CH, base, '<p>One.</p><p>Two, server.</p><p>Three.</p><p>Four.</p>');
  const offline = Buffer.from('<p>One.</p><p>Two, offline.</p><p>Three.</p><p>Four, offline.</p>');
  const first = await tree.put(CH, offline, { ifMatch: v0, device: 'laptop' });
  const files = ['book-b1/chapters/c1.html', '.neo/book-b1/chapters/c1.json', '.neo/sync-report.json'].map((p) => onDisk(h, p));
  const again = await tree.put(CH, offline, { ifMatch: v0, device: 'laptop' });
  assert.deepEqual(again, first);
  assert.deepEqual(['book-b1/chapters/c1.html', '.neo/book-b1/chapters/c1.json', '.neo/sync-report.json'].map((p) => onDisk(h, p)), files);
  await tree.close();
});

test('book.json merges by key, and a same-key clash keeps the server value and reports the offline one', async (t) => {
  const h = tempHoard(t);
  const p = 'book-b1/book.json';
  const json = (v: unknown) => JSON.stringify(v, null, 2);
  const { tree, v0 } = await twoSides(h, p, json({ title: 'T', chapterOrder: ['c1'], subtitle: 'S' }), json({ title: 'T, server', chapterOrder: ['c1', 'c2'], subtitle: 'S' }));
  const r = await tree.put(p, Buffer.from(json({ title: 'T, offline', chapterOrder: ['c1', 'c3'], subtitle: 'S, offline' })), { ifMatch: v0 });
  assert.equal(onDisk(h, p), json({ title: 'T, server', chapterOrder: ['c1', 'c2', 'c3'], subtitle: 'S, offline' }));
  assert.deepEqual(r.kept, [{ kind: 'value', key: ['title'], server: 'T, server', offline: 'T, offline' }]);
  assert.deepEqual(JSON.parse(onDisk(h, '.neo/sync-report.json')).entries[0].kept, r.kept);
  await tree.close();
});

test('what cannot be merged or kept stays refused as stale, and no file moves', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h, CH, base, '<p>Two, server.</p><p>Three.</p><p>Four.</p>');
  const seq = tree.currentSeq();
  // A base the object store never held.
  await refused(tree.put(CH, Buffer.from('<p>x</p>'), { ifMatch: 'f'.repeat(40) }), 'stale', 412);
  // A clash whose suggestion would need a sidecar that does not read as the schema says.
  await tree.put('.neo/book-b1/chapters/c1.json', Buffer.from('{"broken":'), NEW);
  await refused(tree.put(CH, Buffer.from('<p>One, offline.</p><p>Two.</p><p>Three.</p><p>Four.</p>'), { ifMatch: v0 }), 'stale', 412);
  assert.equal(onDisk(h, '.neo/book-b1/chapters/c1.json'), '{"broken":');
  // A clash on a page with no marks sidecar (a notes page).
  const notes = await twoSides(tempHoard(t), 'book-b1/notes.html', base, '<p>One, server.</p><p>Two.</p><p>Three.</p><p>Four.</p>');
  await refused(notes.tree.put('book-b1/notes.html', Buffer.from('<p>One, offline.</p><p>Two.</p><p>Three.</p><p>Four.</p>'), { ifMatch: notes.v0 }), 'stale', 412);
  await notes.tree.close();
  // A clash with no paragraph left anywhere to hang a suggestion on.
  const emptied = await twoSides(tempHoard(t), CH, '<p>Only.</p>', '');
  await refused(emptied.tree.put(CH, Buffer.from('<p>Only, offline.</p>'), { ifMatch: emptied.v0 }), 'stale', 412);
  assert.ok(emptied.lines.some((l) => l.msg === 'merge.refused' && l.unanchored === 1));
  await emptied.tree.close();
  assert.equal(onDisk(h, CH), '<p>Two, server.</p><p>Three.</p><p>Four.</p>');
  assert.equal(existsSync(path.join(h.repo, 'library/.neo/sync-report.json')), false);
  assert.equal(seq + 1, tree.currentSeq(), 'only the broken sidecar was written');
  await tree.close();
});

test('JSON that does not parse on any side stays refused as stale', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h, 'library.json', '{"a":1}', '{"a":2}');
  await refused(tree.put('library.json', Buffer.from('{"a":'), { ifMatch: v0 }), 'stale', 412);
  await tree.close();
});

test('over HTTP a merged PUT answers 200 with merged, kept and the new ETag, and names the device in the mark', async (t) => {
  const h = tempHoard(t);
  const { server } = await startServer(t, h);
  const c = clientFor(server, 'desk-2');
  const v0 = (await c.put(CH, base, { 'If-None-Match': '*' })).json.version;
  await c.put(CH, '<p>One.</p><p>Two, server.</p><p>Three.</p><p>Four.</p>', { 'If-Match': `"${v0}"` });
  const r = await c.put(CH, '<p>One.</p><p>Two, offline.</p><p>Three.</p><p>Four, offline.</p>', { 'If-Match': `"${v0}"` });
  assert.equal(r.status, 200);
  assert.equal(r.json.merged, true);
  assert.equal(r.headers.etag, `"${r.json.version}"`);
  assert.equal(r.json.kept.length, 1);
  const marks = JSON.parse((await c.get('.neo/book-b1/chapters/c1.json')).body.toString());
  assert.match(marks.marks[0].thread[0].body, /desk-2/);
  assert.equal((await c.get(CH)).body.toString(), '<p>One.</p><p>Two, server.</p><p>Three.</p><p>Four, offline.</p>');
  // A file type that does not merge still answers 412 stale.
  const t0 = (await c.put('notes.txt', 'a', { 'If-None-Match': '*' })).json.version;
  await c.put('notes.txt', 'b', { 'If-Match': `"${t0}"` });
  const stale = await c.put('notes.txt', 'c', { 'If-Match': `"${t0}"` });
  assert.equal(stale.status, 412);
  assert.equal(stale.json.code, 'stale');
});

test('a clashing offline edit to a heading is refused as stale, never answered merged with nothing kept', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h, CH, '<h2>Title</h2><p>One.</p>', '<h2>Title, server</h2><p>One.</p>');
  await refused(tree.put(CH, Buffer.from('<h2>Title, offline</h2><p>One.</p>'), { ifMatch: v0 }), 'stale', 412);
  assert.equal(onDisk(h, CH), '<h2>Title, server</h2><p>One.</p>');
  await tree.close();
});

test('a retried write whose paragraph insert met the server\'s at one point adds no paragraph twice', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h, CH, '<p>One.</p><p>Two.</p>', '<p>One.</p><p>Server new.</p><p>Two.</p>');
  const offline = Buffer.from('<p>One.</p><p>Offline new.</p><p>Two.</p>');
  const first = await tree.put(CH, offline, { ifMatch: v0 });
  assert.equal(onDisk(h, CH), '<p>One.</p><p>Server new.</p><p>Offline new.</p><p>Two.</p>');
  assert.deepEqual(await tree.put(CH, offline, { ifMatch: v0 }), first);
  assert.equal(onDisk(h, CH), '<p>One.</p><p>Server new.</p><p>Offline new.</p><p>Two.</p>');
  await tree.close();
});

// Rule: one offline write (the same bytes against the same base) is merged at most once,
// whatever was written since and across a restart, so a retry after a lost answer never
// applies the offline changes twice.
test('a retry after another device wrote over the merge answers merged and changes nothing', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h, CH, '<p>One.</p><p>Two.</p>', '<p>One.</p><p>X.</p><p>Two.</p>');
  const offline = Buffer.from('<p>One.</p><p>Y.</p><p>Two.</p>');
  const first = await tree.put(CH, offline, { ifMatch: v0 });
  assert.equal(onDisk(h, CH), '<p>One.</p><p>X.</p><p>Y.</p><p>Two.</p>');
  const later = await tree.put(CH, Buffer.from('<p>One.</p><p>X.</p><p>Y.</p><p>Z.</p><p>Two.</p>'), { ifMatch: first.version });
  const seq = tree.currentSeq();
  const again = await tree.put(CH, offline, { ifMatch: v0 });
  assert.deepEqual(again, { version: later.version, seq, merged: true, kept: [] });
  assert.equal(onDisk(h, CH), '<p>One.</p><p>X.</p><p>Y.</p><p>Z.</p><p>Two.</p>');
  assert.equal(tree.currentSeq(), seq);
  await tree.close();
});

test('a retry after a restart still merges nothing twice, and a different offline write from the same base still merges', async (t) => {
  const h = tempHoard(t);
  const { tree, v0 } = await twoSides(h, CH, '<p>One.</p><p>Two.</p>', '<p>One.</p><p>X.</p><p>Two.</p>');
  const offline = Buffer.from('<p>One.</p><p>Y.</p><p>Two.</p>');
  const first = await tree.put(CH, offline, { ifMatch: v0 });
  await tree.put(CH, Buffer.from('<p>One.</p><p>X.</p><p>Y.</p><p>Z.</p><p>Two.</p>'), { ifMatch: first.version });
  await tree.close();
  const { tree: reopened } = await openTestTree(h);
  const again = await reopened.put(CH, offline, { ifMatch: v0 });
  assert.equal(again.merged, true);
  assert.equal(onDisk(h, CH), '<p>One.</p><p>X.</p><p>Y.</p><p>Z.</p><p>Two.</p>');
  await reopened.put(CH, Buffer.from('<p>One.</p><p>Two.</p><p>W.</p>'), { ifMatch: v0 });
  assert.equal(onDisk(h, CH), '<p>One.</p><p>X.</p><p>Y.</p><p>Z.</p><p>Two.</p><p>W.</p>');
  await reopened.close();
});
