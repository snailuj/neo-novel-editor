import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { harness } from './support.ts';

// Rules for chapters. A read that fails says so with a typed error and never answers ''
// (an empty answer that is saved back wipes the chapter). A write never goes over words it
// has not seen: another device's text is handed back first, and a placeholder is never
// replaced.

test('a chapter round-trips, its stamp is mtime and size, and deleting is idempotent', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello', author: 'Ada' });
  const html = '<p>Once upon a time</p>';
  assert.equal(await h.store.writeChapter(book.id, 'c1', html), true);
  assert.equal(await h.store.readChapter(book.id, 'c1'), html);
  const st = fs.statSync(h.at(book.id, 'chapters', 'c1.html'));
  assert.deepEqual(await h.store.chapterStamps(book.id), { c1: st.mtimeMs + ':' + st.size });
  assert.equal(await h.store.deleteChapter(book.id, 'c1'), true);
  assert.equal(fs.existsSync(h.at(book.id, 'chapters', 'c1.html')), false);
  assert.equal(await h.store.deleteChapter(book.id, 'c1'), true);
  assert.deepEqual(await h.store.chapterStamps(book.id), {});
});

test('stamps cover chapter files only, and a book with no chapters folder has none', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  h.write([book.id, 'chapters', 'c1.html'], 'x');
  h.write([book.id, 'chapters', 'c1.html.tmp'], 'x');
  h.write([book.id, 'chapters', 'notes.txt'], 'x');
  assert.deepEqual(Object.keys(await h.store.chapterStamps(book.id)), ['c1']);
  fs.rmSync(h.at(book.id, 'chapters'), { recursive: true });
  assert.deepEqual(await h.store.chapterStamps(book.id), {});
  assert.deepEqual(await h.store.chapterStamps('..'), {});
});

test('a chapter with no file is not_found, never an empty string', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  await assert.rejects(h.store.readChapter(book.id, 'c1'), { code: 'not_found', message: /^\[store:not_found\] .*ENOENT/ });
});

test('a chapter the disk cannot read is unreadable, and an empty chapter reads as empty', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  fs.mkdirSync(h.at(book.id, 'chapters', 'c1.html'));
  await assert.rejects(h.store.readChapter(book.id, 'c1'), { code: 'unreadable' });
  h.write([book.id, 'chapters', 'c2.html'], '');
  assert.equal(await h.store.readChapter(book.id, 'c2'), '');
});

test('a chapter in iCloud is waited for and read; one that never comes is cloud_only, not empty', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  const file = h.at(book.id, 'chapters', 'c1.html');
  h.write([book.id, 'chapters', 'c1.html'], 'placeholder');
  h.away.add(file);
  h.arrive.set(file, '<p>The harbor was empty.</p>');
  const answer = h.store.readChapter(book.id, 'c1');
  assert.equal(await answer, '<p>The harbor was empty.</p>');
  assert.ok(h.asked.includes(file));

  h.away.add(file);
  h.arrive.clear();
  await assert.rejects(h.store.readChapter(book.id, 'c1'), { code: 'cloud_only' });
});

test('a save never goes over a chapter still in iCloud: it fails, asks for the file, and leaves it', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  const file = h.at(book.id, 'chapters', 'c1.html');
  h.write([book.id, 'chapters', 'c1.html'], 'placeholder');
  h.away.add(file);
  await assert.rejects(h.store.writeChapter(book.id, 'c1', '<p>new</p>', ''), { code: 'cloud_only' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'placeholder');
  assert.deepEqual(h.asked, [file]);
});

test('a chapter save makes the chapters folder when it is missing and leaves no .tmp behind', async () => {
  const h = harness();
  h.write([ 'book-x', 'book.json'], '{}');
  await h.store.writeChapter('book-x', 'c1', '<p>one</p>');
  await h.store.writeChapter('book-x', 'c1', '<p>two</p>');
  assert.deepEqual(fs.readdirSync(h.at('book-x', 'chapters')), ['c1.html']);
  assert.equal(await h.store.readChapter('book-x', 'c1'), '<p>two</p>');
});

// A write whose `expected` is not the disk's current text is refused and the disk text
// handed back, whatever the change was.
test('the disk text is handed back, and left alone, when another device changed it', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  await h.store.writeChapter(book.id, 'c1', '<p>red blue</p>');
  const remote = '<p><b>blue</b> red</p>';
  h.write([book.id, 'chapters', 'c1.html'], remote);
  assert.deepEqual(await h.store.writeChapter(book.id, 'c1', '<p>red blue green</p>', '<p>red blue</p>'), { conflict: remote });
  assert.equal(h.read(book.id, 'chapters', 'c1.html'), remote);
  assert.match(h.logs.join('\n'), /conflict: .*c1.* another device/);
});

test('formatting-only and reorder changes on disk are conflicts too', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  const base = '<p>red blue</p>';
  for (const remote of ['<p><i>red</i> blue</p>', '<p>blue red</p>']) {
    await h.store.writeChapter(book.id, 'c1', base);
    h.write([book.id, 'chapters', 'c1.html'], remote);
    assert.deepEqual(await h.store.writeChapter(book.id, 'c1', '<p>red blue green</p>', base), { conflict: remote }, remote);
  }
});

test('a remote deletion is not restored by a stale save that holds the surviving words', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  const base = '<p>red blue green</p>';
  await h.store.writeChapter(book.id, 'c1', base);
  h.write([book.id, 'chapters', 'c1.html'], '<p>red blue</p>');
  assert.deepEqual(await h.store.writeChapter(book.id, 'c1', base, base), { conflict: '<p>red blue</p>' });
  assert.equal(h.read(book.id, 'chapters', 'c1.html'), '<p>red blue</p>');
});

test('a repeated-word change is a conflict', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  await h.store.writeChapter(book.id, 'c1', '<p>red red blue</p>');
  h.write([book.id, 'chapters', 'c1.html'], '<p>red blue</p>');
  assert.deepEqual(await h.store.writeChapter(book.id, 'c1', '<p>red red blue red</p>', '<p>red red blue</p>'), { conflict: '<p>red blue</p>' });
});

test('an identical or retried write makes no twin', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  const remote = '<p><b>blue</b> red</p>';
  await h.store.writeChapter(book.id, 'c1', '<p>red blue</p>');
  h.write([book.id, 'chapters', 'c1.html'], remote);
  assert.equal(await h.store.writeChapter(book.id, 'c1', remote, '<p>red blue</p>'), true, 'the disk already holds what is written');
  h.write([book.id, 'chapters', 'c1.html'], remote);
  assert.deepEqual(await h.store.writeChapter(book.id, 'c1', '<p>red blue green</p>', '<p>red blue</p>'), { conflict: remote });
  assert.equal(await h.store.writeChapter(book.id, 'c1', '<p>red blue green</p>', remote), true, 'the retry is based on what is now on disk');
  assert.equal(await h.store.readChapter(book.id, 'c1'), '<p>red blue green</p>');
});

test('a disk chapter with no words is not a conflict, and a write that names no expected text is not checked', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  h.write([book.id, 'chapters', 'c1.html'], '<p><br></p>');
  assert.equal(await h.store.writeChapter(book.id, 'c1', '<p>new</p>', '<p>old</p>'), true);
  h.write([book.id, 'chapters', 'c1.html'], '<p>other device</p>');
  assert.equal(await h.store.writeChapter(book.id, 'c1', '<p>blind</p>'), true);
});

test('a first save of a chapter with an expected text finds nothing to keep', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  assert.equal(await h.store.writeChapter(book.id, 'c-new', '<p>one</p>', ''), true);
});

// Rule: a save checks the file it would replace; a file that is there but cannot be read
// (locked, busy) stops the save with a typed error, and only a file that is not there is
// written without a check.
test('a save over a chapter file that cannot be read is refused, and the file stays as it was', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  const file = h.at(book.id, 'chapters', 'c1.html');
  assert.equal(await h.store.writeChapter(book.id, 'c1', '<p>first</p>', ''), true, 'a chapter with no file yet is written');
  fs.writeFileSync(file, '<p>words another device wrote</p>');
  const real = fs.readFileSync;
  (fs as { readFileSync: unknown }).readFileSync = (p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (p === file) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    return (real as (...a: unknown[]) => unknown)(p, ...rest);
  };
  try {
    await assert.rejects(h.store.writeChapter(book.id, 'c1', '<p>typed here</p>', '<p>first</p>'), (err: { code?: string }) => err.code === 'unreadable');
  } finally {
    (fs as { readFileSync: unknown }).readFileSync = real;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), '<p>words another device wrote</p>', 'nothing was written over it');
});

// Rule: words kept because their save was refused land whole in the library's Unsaved folder,
// in a new file each time, so a later keep never replaces an earlier one.
test('keepUnsaved writes the words to a new file in Unsaved each time', async (t) => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  // two keeps in the same millisecond, as a window closing with two refused chapters makes
  t.mock.method(Date.prototype, 'toISOString', () => '2026-01-01T00:00:00.000Z');
  const first = await h.store.keepUnsaved(book.id, 'c1', '<p>first try</p>');
  const second = await h.store.keepUnsaved(book.id, 'c1', '<p>second try</p>');
  assert.notEqual(first, second);
  for (const [file, html] of [[first, '<p>first try</p>'], [second, '<p>second try</p>']]) {
    assert.ok(file!.startsWith(h.at('Unsaved') + path.sep), file!);
    assert.equal(fs.readFileSync(file!, 'utf8'), html);
  }
  await assert.rejects(h.store.keepUnsaved('../out', 'c1', 'x'), (err: { code?: string }) => err.code === 'bad_name');
});

// Rule: a kept copy holds only words the chapter file lacks. Words already in the file are not
// copied, and a copy whose words then land in the file goes; a copy of other words stays.
test('keepUnsaved copies nothing the chapter file already holds, and a copy goes once its words land', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  await h.store.writeChapter(book.id, 'c1', '<p>on disk</p>');
  assert.equal(await h.store.keepUnsaved(book.id, 'c1', '<p>on disk</p>'), null, 'already saved: nothing kept');
  assert.equal(fs.existsSync(h.at('Unsaved')), false);
  const landing = await h.store.keepUnsaved(book.id, 'c1', '<p>on their way</p>');
  const other = await h.store.keepUnsaved(book.id, 'c1', '<p>never saved</p>');
  assert.ok(fs.existsSync(landing!) && fs.existsSync(other!), 'baseline: both copies are there');
  await h.store.writeChapter(book.id, 'c1', '<p>on their way</p>');
  assert.equal(fs.existsSync(landing!), false, 'the copy whose words landed goes');
  assert.equal(fs.readFileSync(other!, 'utf8'), '<p>never saved</p>', 'the other stays');
});

// Rule: dropUnsaved removes a copy this process wrote with keepUnsaved and nothing else.
// Every other path, in the Unsaved folder or out of it, stays and is logged.
test('dropUnsaved removes only a copy this process wrote', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  const mine = (await h.store.keepUnsaved(book.id, 'c1', '<p>mine</p>'))!;
  const stays = (await h.store.keepUnsaved(book.id, 'c2', '<p>stays</p>'))!;
  // a copy an earlier run left, the book's own chapter, and a file outside the library
  h.write(['Unsaved', 'earlier-run.html'], '<p>earlier</p>');
  await h.store.writeChapter(book.id, 'c1', '<p>chapter</p>');
  const outside = path.join(path.dirname(h.dir), path.basename(h.dir) + '-outside.html');
  fs.writeFileSync(outside, '<p>outside</p>');
  try {
    const others = [h.at('Unsaved', 'earlier-run.html'), h.at(book.id, 'chapters', 'c1.html'), outside, path.join(h.dir, 'Unsaved', '..', book.id, 'book.json')];
    for (const file of others) {
      assert.equal(await h.store.dropUnsaved(file), false, `${file} is not ours to remove`);
      assert.ok(fs.existsSync(file), `${file} stays`);
    }
    assert.equal(h.logs.filter((l) => l.includes('not removed')).length, others.length, 'each refusal is logged');
    assert.equal(await h.store.dropUnsaved(mine), true);
    assert.equal(fs.existsSync(mine), false, 'our own copy goes');
    assert.equal(fs.readFileSync(stays, 'utf8'), '<p>stays</p>', 'the other copy stays');
    assert.equal(await h.store.dropUnsaved(mine), true, 'a copy already gone needs nothing more');
    assert.equal(h.logs.filter((l) => l.includes('not removed')).length, others.length, 'and is no refusal');
  } finally { fs.rmSync(outside, { force: true }); }
});

// Rule: what is kept of a list (Darlings, the sticky notes) is every entry whose words the
// list on disk lacks, readable as it stands, and nothing when there are no such words.
test('keepUnsavedList copies only entries with words the list on disk lacks', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  const old = { id: 'd-1', html: '<p>Old line.</p>', text: 'Old line.', chapterId: 'c1', chapterLabel: 'One' };
  await h.store.writeJSON(book.id, 'darlings', [old]);
  const fresh = { id: 'd-2', html: '<p><em>New</em> line.</p>', text: 'New line.', chapterLabel: 'Two <& more>' };
  const note = { id: 's-1', chapterId: 'c1', text: 'a <b> & c\nsecond', resolved: false };

  const file = (await h.store.keepUnsavedList(book.id, 'darlings', [fresh, old, note]))!;
  assert.ok(file.startsWith(h.at('Unsaved') + path.sep), file);
  assert.match(path.basename(file), new RegExp(`^${book.id}-darlings-.*\\.html$`));
  const page = fs.readFileSync(file, 'utf8');
  assert.ok(page.includes('<meta charset="utf-8">'), page);
  assert.ok(page.includes('<p><em>New</em> line.</p>'), 'html as it is');
  assert.ok(page.includes('Two &lt;&amp; more&gt;'), 'its label, escaped');
  assert.ok(page.includes('a &lt;b&gt; &amp; c\nsecond'), 'plain text, escaped, its lines kept');
  assert.ok(!page.includes('Old line.'), 'what the file holds is not copied');

  const none = [
    ['the same list', [old]],
    ['a deletion', []],
    ['a moved chapter and a resolved flag', [{ ...old, chapterId: 'c9', resolved: true }]],
    ['an entry with no words', [old, { id: 's-2', chapterId: 'c1', text: '  ' }]],
  ] as const;
  for (const [what, list] of none) assert.equal(await h.store.keepUnsavedList(book.id, 'darlings', list as never), null, what);
  assert.equal(fs.readdirSync(h.at('Unsaved')).length, 1);

  const changed = (await h.store.keepUnsavedList(book.id, 'darlings', [{ ...old, html: '<p>Old line, longer.</p>' }]))!;
  assert.ok(fs.readFileSync(changed, 'utf8').includes('Old line, longer.'), 'an entry with other words is copied');

  // no list on disk, or one that cannot be read: every entry is new
  await h.store.writeJSON(book.id, 'stickies', [note]);
  fs.writeFileSync(h.at(book.id, 'stickies.json'), '{ cut off');
  for (const name of ['stickies', 'never-written']) {
    const all = (await h.store.keepUnsavedList(book.id, name, [{ ...note, text: 'still here' }]))!;
    assert.ok(fs.readFileSync(all, 'utf8').includes('still here'), name);
  }
});

test('a list copy goes once exactly its data is written, and stays for any other', async () => {
  const h = harness();
  const book = await h.store.createBook({ title: 'Hello' });
  const one = [{ id: 's-1', text: 'one' }];
  const two = [{ id: 's-1', text: 'two' }];
  const first = (await h.store.keepUnsavedList(book.id, 'stickies', one))!;
  const second = (await h.store.keepUnsavedList(book.id, 'stickies', two))!;
  await h.store.writeJSON(book.id, 'darlings', one);
  assert.ok(fs.existsSync(first), 'another list');
  await h.store.writeJSON(book.id, 'stickies', two);
  assert.equal(fs.existsSync(second), false, 'the copy of what was written goes');
  assert.ok(fs.existsSync(first), 'the other stays');
});
